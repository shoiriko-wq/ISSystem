/**
 * 天気予報の地域表示の実ブラウザ検証（.env → config.weather → API → UI ラベル追従）
 *
 * 検証項目:
 *  1. サーバー GET /api/news/weather は設定地域（config.weather の location・lat・lon・areaCode）を応答に載せる
 *  2. モーダルの地域表示要素（週間予報見出し・警報見出し・気象庁リンクとそのラベル・レーダーリンク）が
 *     実在し、初期表示はサーバー設定値（テンプレ東京）と一致する
 *  3. 天気応答をフェイク（location=テスト地域・areaCode=990000・lat=34.7・lon=135.5）へ差し替えると、
 *     見出し・気象庁リンク URL・レーダーリンク URL・ウィジェット title がフェイク値へ差し替わる
 *     （UI がサーバー応答値を追従し、東京をハードコードしていないことの証明）
 *  4. 応答の warning / disaster が無いときは地域名入りのフォールバック文言になる（東京ではない）
 *  5. fetch を元へ戻すと表示はサーバー設定地域（API 実値）へ戻る
 *  6. ヘッダー天気ウィジェット枠（#weather-widget-btn）は枠線あり・角丸6px以上（寸法回帰）
 *  7. コンソール JS エラー 0
 *
 * 必要環境: ISSystem サーバー稼働（https://127.0.0.1:3443）・puppeteer-core と Chrome/Chromium
 * 実行: npm run test:ui:weather （データは作らない。fetch スタブは最後に元へ戻す）
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { closeDatabase } from '../config/database.js';
import config from '../config/default.js';
import puppeteer from 'puppeteer-core';
import './no-proxy.mjs';
import { disableTlsSessionCache } from './tls-compat.mjs';

disableTlsSessionCache();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const CA = fs.readFileSync(path.join(ROOT, 'certs', 'issystem-ca.crt'), 'utf8');
const USER = process.env.UI_USER || 'T2026001';
const PASS = process.env.UI_PASS || 'password123';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
const check = (name, ok, detail = null) => {
  if (!ok) failures.push(name);
  console.log(`  ${ok ? 'PASS' : 'FAIL'} - ${name}${detail !== null ? ` -> ${JSON.stringify(detail)}` : ''}`);
};

const W = config.weather;

function api(pathname, { method = 'GET', body, token } = {}) {
  const u = new URL(BASE + pathname);
  const headers = {
    'Content-Type': 'application/json',
    ...(body ? { 'Content-Length': String(Buffer.byteLength(JSON.stringify(body))) } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method, headers, ca: [CA] },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
          catch (e) { reject(e); }
        });
      }
    );
    req.on('error', reject);
    if (body) req.end(JSON.stringify(body));
    else req.end();
  });
}

// ===== サーバー実測: 応答は設定地域を載せる =====
const loginRes = await api('/api/auth/login', { method: 'POST', body: { staff_code: USER, password: PASS } });
const token = loginRes.token;
const apiWeather = await api('/api/news/weather?refresh=true', { token });
const aw = apiWeather.weather;
check('1: GET /api/news/weather は設定地域を応答に載せる（location・lat・lon・areaCode = config.weather）',
  aw && aw.location === W.locationName && aw.lat === W.lat && aw.lon === W.lon && aw.areaCode === W.areaCode,
  { location: aw?.location, lat: aw?.lat, lon: aw?.lon, areaCode: aw?.areaCode, config: W });

// ===== 実ブラウザ検証 =====
const jsErrors = [];
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new', ignoreHTTPSErrors: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'],
});
const page = await browser.newPage();
page.on('pageerror', (e) => jsErrors.push(e.message));
await page.setViewport({ width: 1280, height: 900 });
await page.goto(BASE + '/', { waitUntil: 'networkidle2' });
await page.type('#login-userid', USER);
await page.type('#login-password', PASS);
await page.evaluate(() => window.handleLoginClick());
await page.waitForSelector('#app-container:not(.hidden)', { timeout: 10000 });
await page.evaluate(() => document.querySelector('a[data-tab="dashboard"]').click());
await sleep(1800);

const snap = () => page.evaluate(() => {
  const g = (id) => document.getElementById(id);
  const txt = (id) => (g(id) ? g(id).textContent.replace(/\s+/g, ' ').trim() : null);
  const href = (id) => (g(id) ? g(id).getAttribute('href') : null);
  return {
    ids: ['weather-forecast-heading', 'warning-location-heading', 'jma-forecast-link',
      'jma-forecast-label', 'jma-radar-link', 'weather-widget-btn', 'weather-widget'].every((id) => !!g(id)),
    forecastHeading: txt('weather-forecast-heading'),
    warningHeading: txt('warning-location-heading'),
    forecastLabel: txt('jma-forecast-label'),
    forecastHref: href('jma-forecast-link'),
    radarHref: href('jma-radar-link'),
    warningText: txt('warning-content-text'),
    disasterText: txt('disaster-content-text'),
    widgetTitle: g('weather-widget-btn') ? g('weather-widget-btn').title : null,
  };
});

const first = await snap();
const expFirst = {
  forecastHeading: `週間天気予報 (${W.locationName})`,
  warningHeading: `${W.locationName}の警報・注意報`,
  forecastLabel: `気象庁 ${W.locationName}の天気・警報`,
  forecastHref: `https://www.jma.go.jp/bosai/forecast/#area_type=class5s&area_code=${aw.areaCode}`,
  radarHref: `https://www.jma.go.jp/bosai/map.html#5/${W.lat}/${W.lon}/&elem=radar`,
  widgetTitle: `クリックして${W.locationName}の週間予報・防災情報を見る`,
};
check('2: 地域表示要素が実在し、初期表示はサーバー設定値と一致（見出し・リンクURL・ウィジェット title）',
  first.ids && first.forecastHeading === expFirst.forecastHeading &&
  first.warningHeading === expFirst.warningHeading &&
  first.forecastLabel === expFirst.forecastLabel &&
  first.forecastHref === expFirst.forecastHref &&
  first.radarHref === expFirst.radarHref &&
  first.widgetTitle === expFirst.widgetTitle,
  { first, expFirst });

// ===== フェイク応答（東京と違う地域）で UI がサーバー応答値へ追従するか =====
const STUB = {
  location: 'テスト地域',
  areaCode: '990000',
  lat: 34.7,
  lon: 135.5,
  updatedAt: new Date().toISOString(),
  forecasts: [
    { dateLabel: '1日(月)', isToday: true, rawDate: '2026-01-01', weather: '晴れ', tempMax: 20, tempMin: 12, pop: '10%', icon: 'sun' },
    { dateLabel: '2日(火)', isToday: false, rawDate: '2026-01-02', weather: 'くもり', tempMax: 18, tempMin: 10, pop: '30%', icon: 'cloud' },
  ],
  currentTemp: 18,
  warning: null,
  disaster: null,
};

await page.evaluate((stub) => {
  const orig = window.fetch;
  window.__origFetch = orig;
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : ((input && input.url) || '');
    if (url.includes('/news/weather')) {
      return Promise.resolve(new Response(JSON.stringify({
        success: true, cached: true, lastFetchedAt: new Date().toISOString(), weather: stub,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return orig(input, init);
  };
}, STUB);

await page.click('#weather-widget-btn');
await sleep(900);

const stubbed = await snap();
check('3: フェイク応答で見出し・気象庁リンクURL・レーダーURL・ウィジェット title が応答値へ差し替わる',
  stubbed.forecastHeading === '週間天気予報 (テスト地域)' &&
  stubbed.warningHeading === 'テスト地域の警報・注意報' &&
  stubbed.forecastLabel === '気象庁 テスト地域の天気・警報' &&
  stubbed.forecastHref.includes('area_code=990000') &&
  stubbed.radarHref.includes('34.7/135.5') &&
  stubbed.widgetTitle.includes('テスト地域'),
  stubbed);

check('4: 応答に warning / disaster が無いときは地域名入りのフォールバック文言（東京ではない）',
  stubbed.warningText === '現在、テスト地域周辺に特段の警報・注意報は発令されていません。' &&
  stubbed.disasterText === '現在、テスト地域に影響を与える台風や大規模地震の発生情報はありません。',
  { warningText: stubbed.warningText, disasterText: stubbed.disasterText });

// ===== fetch を元へ戻して設定地域へ復帰（モーダルを閉じてから天気枠を再クリックして再取得） =====
await page.evaluate(() => { window.fetch = window.__origFetch; });
await page.evaluate(() => {
  const closeBtn = document.querySelector('#weather-detail-modal .modal-close');
  if (closeBtn) closeBtn.click();
});
await sleep(200);
await page.click('#weather-widget-btn');
await sleep(900);
const restored = await snap();
check('5: fetch 復帰後は表示はサーバー設定地域（API 実値）へ戻る',
  restored.forecastHeading === expFirst.forecastHeading &&
  restored.forecastLabel === expFirst.forecastLabel &&
  restored.forecastHref === expFirst.forecastHref &&
  restored.radarHref === expFirst.radarHref &&
  restored.widgetTitle === expFirst.widgetTitle,
  restored);

const frame = await page.evaluate(() => {
  const el = document.getElementById('weather-widget-btn');
  if (!el) return null;
  const cs = getComputedStyle(el);
  return { borderWidth: parseFloat(cs.borderTopWidth), radius: parseFloat(cs.borderTopLeftRadius) };
});
check('6: ヘッダー天気ウィジェット枠は枠線1px以上・角丸6px以上（寸法回帰）',
  frame && frame.borderWidth >= 1 && frame.radius >= 6, frame);

check('7: コンソール JS エラー 0', jsErrors.length === 0, jsErrors.slice(0, 5));

await page.screenshot({ path: path.join(ROOT, 'scripts', 'output', 'weather-location.png') });

await browser.close();
await closeDatabase();

console.log(failures.length ? `\nFAIL (${failures.length}): ${failures.join(', ')}` : '\nすべての検証 passed');
process.exit(failures.length ? 1 : 0);


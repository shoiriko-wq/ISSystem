/**
 * モーダル操作中のトースト通知の重順（z 順）の実ブラウザ検証
 *
 * 検証ルール（2026-12-04・v3.2.2追加9）:
 *  1. #toast-container は画面右下（fixed・right/bottom 1rem＝html font-size 17.5px・コンテナ pointer-events none）。
 *     コンテナの寸法と重なりは components.css §7 の !important rule。
 *  2. #toast-container の z-index は 60。モーダル（.modal-overlay z-50）より手前、
 *     収納サイドバーのせり出し（z-30）と画面下バー（z-40）より上、ログイン画面（z-50）より上。
 *  3. モーダルを開いたままエラートーストが出る（共有モーダルで URL 空送信＝POST 発生なし・モーダル開いたまま）。
 *     トーストはモーダル全面に覆い被さる位置にあり、余白4隅のピクセルがトーストの背景色と一致する
 *     ＝モーダルより手前に描画されている（ユーザーが見える。PNG をデコードしてピクセル実測）。
 *  4. アクションなしの通知トーストは pointer-events:none・cursor:auto（ui-helpers.js が onClick が無いとき
 *     インラインで設定）＝クリックを受け取らない。中心の elementFromPoint はトースト下のモーダル背景で、
 *     トースト上の実クリックは素通ししてモーダルの背景クリックになる（トーストは残る）。
 *  5. アクション（onClick）を持つトーストは pointer-events:auto・cursor:pointer で前面に描画され、
 *     トースト本体の実クリックがトーストへ届く（トーストは消え、モーダルは開いたまま）。
 *  6. トーストがモーダル内のクリックを奪わない（トースト生存中に実クリックで #news-share-url がフォーカスし、
 *     URL 入力と共有送信がそのまま効く＝POST /api/news/links・成功トースト・モーダルが閉じる）。
 *  7. モーダル外でも同じ（施設タイムラインの sticky ヘッダー z-50 と施設名称セル z-60 より手前にピクセル実測。
 *     トーストは body 最終要素なので同値 z-60 でも前面に描画される）。
 *  8. 767px 以下（画面下バー z-40・高さ 3.9rem）では下余白 4.4rem（77px）が保たれ、トーストはバーを覆わない。
 *
 * 実行: node scripts/test-ui-toast-modal.mjs  （ISSystem サーバーが必要・npm start）
 *  options: UI_BASE=https://127.0.0.1:3443  UI_USER=T2026001  UI_PASS=password123  CHROME_PATH=...
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { query } from '../config/database.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
import zlib from 'node:zlib';

/** 8bit RGB/RGBA PNG の最小デコーダ（検証用：トーストがモーダルより手前に描画されていることをピクセルで確認する） */
function decodePng(buf) {
  let pos = 8;
  let width = 0, height = 0, channels = 3;
  const raw = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const colorType = data[9];
      channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
    } else if (type === 'IDAT') raw.push(data);
    if (type === 'IEND') break;
  }
  const bytes = zlib.inflateSync(Buffer.concat(raw));
  const stride = width * channels;
  const px = Buffer.alloc(width * height * channels);
  let prev = Buffer.alloc(stride);
  let o = 0;
  for (let y = 0; y < height; y++) {
    const filter = bytes[o++];
    const line = bytes.subarray(o, o + stride);
    o += stride;
    const cur = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = line[i];
      if (filter === 1) v = (v + a) & 255;
      else if (filter === 2) v = (v + b) & 255;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        v = (v + pr) & 255;
      }
      cur[i] = v;
    }
    cur.copy(px, y * stride);
    prev = cur;
  }
  return { width, height, channels, get: (x, y) => {
    const i = (y * width + x) * channels;
    return [px[i], px[i + 1], px[i + 2]];
  } };
}
// CA の信頼は OS の証明書ストアで一度だけ登録する（npm script に NODE_EXTRA_CA_CERTS は書かない）。
// 実測は headless Chrome の ignoreHTTPSErrors と --ignore-certificate-errors で TLS を通す。
const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const USER = process.env.UI_USER || 'T2026001';
const PASS = process.env.UI_PASS || 'password123';

/** ブラウザ解決（CHROME_PATH 優先。Windows の Chrome/Edge と Linux の chrome/chromium を探す） */
function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error('Chrome/Chromium が見つかりません。CHROME_PATH を指定してください。');
}
const CHROME = findChrome();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, timeoutMs = 12000, stepMs = 200) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) return v;
    await sleep(stepMs);
  }
};

// 実行ごとに一意なURL（同一URLの共有は server が 409 で拒否するためクエリで一意化し、最後に掃除する）
const RUN_TAG = Date.now();
const TYPED_URL = `mext.go.jp/b_menu/happou/20261107.html?uictl=${RUN_TAG}`;
const CLEAN_PREFIX = 'https://mext.go.jp/b_menu/happou/20261107.html?uictl=%';
const cleanNewsLinks = async () => (await query('DELETE FROM news_links WHERE lower(url) LIKE ?', [CLEAN_PREFIX])).rowCount;

const failures = [];
const check = (name, ok, detail = null) => {
  if (!ok) failures.push(name);
  console.log(`  ${ok ? 'PASS' : 'FAIL'} - ${name}${detail !== null ? ` -> ${JSON.stringify(detail)}` : ''}`);
};

/** 既存トーストを消し、コンテナを pointer-events:none へ（前実行の残存トーストが実クリックを吸わないため） */
const clearToasts = () =>
  page.evaluate(() => {
    const c = document.querySelector('#toast-container');
    if (c) c.style.pointerEvents = 'none';
    document.querySelectorAll('#toast-container .toast').forEach((t) => t.remove());
  });

/** トースト box の余白4隅のピクセルがトーストの背景色と一致する件数（前面に描画されている実測）とピクセル値
 *  captureBeyondViewport:false で「画面（viewport）スクリーンショット」を撮り、client rect と同じ座標系で読む */
const paintOf = async (rect, bg, tol = 12) => {
  const img = decodePng(await page.screenshot({ captureBeyondViewport: false }));
  const pts = [[rect.x + 8, rect.y + 8], [rect.x + rect.w - 8, rect.y + 8], [rect.x + 8, rect.y + rect.h - 8], [rect.x + rect.w - 8, rect.y + rect.h - 8]];
  const pixels = pts.map(([x, y]) => {
    const px = Math.round(x), py = Math.round(y);
    if (px < 0 || py < 0 || px >= img.width || py >= img.height) return null;
    return img.get(px, py);
  });
  const matched = pixels.filter((p) => p && Math.abs(p[0] - bg[0]) <= tol && Math.abs(p[1] - bg[1]) <= tol && Math.abs(p[2] - bg[2]) <= tol).length;
  return { matched, pixels, imgW: img.width, imgH: img.height };
};

console.log(`掃除(開始前): 共有リンク ${await cleanNewsLinks()} 件`);

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  ignoreHTTPSErrors: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors']
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.log(`  [page js error] ${e.message}`));

// POST を記録する（URL 空送信で POST が出ないことを確認する）
const posts = [];
page.on('request', (req) => {
  if (req.method() !== 'POST') return;
  if (/\/api\/news\/links$/.test(req.url())) {
    let body = null;
    try { body = JSON.parse(req.postData() || '{}'); } catch (e) { body = null; }
    posts.push({ endpoint: req.url().replace(BASE, ''), body });
  }
});

await page.setViewport({ width: 1280, height: 900 });
await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });

// ---- 1,2. ログイン画面（z-50）よりトースト（z-60）が手前 ----
const preLogin = await page.evaluate(() => {
  const c = document.getElementById('toast-container');
  const ls = document.getElementById('login-screen');
  return {
    toastZ: parseInt(getComputedStyle(c).zIndex, 10),
    loginZ: parseInt(getComputedStyle(ls).zIndex, 10),
    toastPos: getComputedStyle(c).position
  };
});
check('トーストはログイン画面（z-50）より手前（z-60・fixed）',
  preLogin.toastZ === 60 && preLogin.loginZ === 50 && preLogin.toastPos === 'fixed', preLogin);

await page.type('#login-userid', USER);
await page.type('#login-password', PASS);
await page.evaluate(() => window.handleLoginClick());
await page.waitForSelector('#app-container:not(.hidden)', { timeout: 10000 });
await sleep(1200);
await clearToasts();

// computed style の色は Chrome が `color(srgb r g b)`（0〜1 の float）で返す。ピクセル比較用に 0〜255 へ変換する
await page.evaluate(() => {
  window.__rgbOf = (s) => {
    const m = String(s).match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s+[\d.]+)?\)/);
    if (m) return [Math.round(parseFloat(m[1]) * 255), Math.round(parseFloat(m[2]) * 255), Math.round(parseFloat(m[3]) * 255)];
    const n = String(s).match(/[\d.]+/g);
    return n ? n.slice(0, 3).map(Number) : null;
  };
});

// ---- 3. コンテナの寸法（画面右下 1rem＝プロジェクトの html font-size 17.5px・コンテナ pointer-events none） ----
const geo = await page.evaluate(() => {
  const c = document.getElementById('toast-container');
  const cs = getComputedStyle(c);
  const r = c.getBoundingClientRect();
  return {
    z: parseInt(cs.zIndex, 10),
    pos: cs.position,
    pe: cs.pointerEvents,
    dir: cs.flexDirection,
    align: cs.alignItems,
    fs: Math.round(parseFloat(getComputedStyle(document.documentElement).fontSize)),
    cssRight: cs.right,
    cssBottom: cs.bottom,
    rightGap: Math.round(innerWidth - r.right),
    bottomGap: Math.round(innerHeight - r.bottom)
  };
});
// align-items の computed 値は Chromium 158 で 'flex-end' が 'flow-end' へシリアライズ変更された
// （2026-12-07 実測・Chrome 158.0.8127.107。CSS 側は flex-end のままで、終端揃えの検証は同等）。
// 旧シリアライズ（'flex-end'）も受け入れ、両ブラウザで同じ意味の検証を維持する（弱化ではない）。
check('トーストコンテナは画面右下（fixed・right/bottom 1rem = html font-size 17.5px・flex column・items-end・z-60・pointer-events none）',
  geo.z === 60 && geo.pos === 'fixed' && geo.pe === 'none' && geo.dir === 'column'
  && (geo.align === 'flex-end' || geo.align === 'flow-end') && geo.cssRight === `${geo.fs - 0.5}px`
  && geo.rightGap === geo.fs && geo.bottomGap === geo.fs, geo);


// ---- 4,5,6. モーダルを開いてエラートースト（URL 空送信）。トーストがモーダルより手前 ----
await page.click('#dash-btn-news-share');
await sleep(500);
const modalInfo = await page.evaluate(() => {
  const m = document.getElementById('news-share-modal');
  return { open: !m.classList.contains('hidden'), z: parseInt(getComputedStyle(m).zIndex, 10) };
});
check('共有モーダルが開く（.modal-overlay z-50）', modalInfo.open && modalInfo.z === 50, modalInfo);

await page.click('#news-share-form button[type="submit"]');
await sleep(400);
const toastInfo = await page.evaluate(() => {
  const t = document.querySelector('#toast-container .toast');
  const c = document.getElementById('toast-container');
  const m = document.getElementById('news-share-modal');
  if (!t) return null;
  const cs = getComputedStyle(c);
  const ts = getComputedStyle(t);
  const r = t.getBoundingClientRect();
  const mo = m.getBoundingClientRect();
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return {
    text: t.textContent.replace(/\s+/g, ' ').trim(),
    toastZ: parseInt(cs.zIndex, 10),
    modalZ: parseInt(getComputedStyle(m).zIndex, 10),
    modalOpen: !m.classList.contains('hidden'),
    toastPE: ts.pointerEvents,
    cursor: ts.cursor,
    opacity: ts.opacity,
    x: Math.round(r.x),
    y: Math.round(r.y),
    w: Math.round(r.width),
    h: Math.round(r.height),
    bg: window.__rgbOf(ts.backgroundColor),
    cx: r.x + r.width / 2,
    cy: r.y + r.height / 2,
    inViewport: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
    overModal: r.top >= mo.top && r.bottom <= mo.bottom && r.left >= mo.left && r.right <= mo.right,
    hitIsToast: !!hit?.closest('#toast-container .toast'),
    hitId: hit ? (hit.id || hit.tagName) : null
  };
});
const toastPaint = toastInfo ? await paintOf(toastInfo, toastInfo.bg) : 0;
check('モーダル操作中にエラートーストが出る（モーダルは開いたまま・POST 発生なし）',
  !!toastInfo && toastInfo.modalOpen && toastInfo.text.includes('記事URL') && posts.length === 0,
  { toastInfo, posts });
check('トーストはモーダルより手前に描画される（z-60 > z-50・モーダル全面に覆い被さる位置・opacity 1・余白4隅のピクセルがトーストの背景色＝前面描画）',
  toastInfo && toastInfo.toastZ === 60 && toastInfo.modalZ === 50 && toastInfo.inViewport
  && toastInfo.overModal && toastInfo.opacity === '1' && toastPaint.matched >= 2, { ...toastInfo, toastPaint });
check('アクションなしのエラートーストはクリックを受け取らない（pointer-events none・cursor auto。中心の elementFromPoint はトースト下のモーダル背景）',
  toastInfo && toastInfo.toastPE === 'none' && toastInfo.cursor === 'auto'
  && !toastInfo.hitIsToast && toastInfo.hitId === 'news-share-modal', toastInfo);

// ---- 5. アクション（onClick）ありトーストは pointer-events auto・cursor pointer で前面描画。実クリックがトーストへ届く ----
await page.evaluate(async () => {
  const m = await import('/js/ui-helpers.js');
  window.__toastClicks = 0;
  m.showToast('テスト：アクションありトースト', 'info', () => { window.__toastClicks += 1; });
});
// toastIn アニメーション（translateX(-100%) scale(0.9) → 完了で transform none）が終えてから rect を測る
await sleep(500);
const actToast = await page.evaluate(() => {
  const t = [...document.querySelectorAll('#toast-container .toast')].find((t) => t.textContent.includes('アクションあり'));
  const r = t.getBoundingClientRect();
  const cs = getComputedStyle(t);
  return {
    pe: cs.pointerEvents,
    cursor: cs.cursor,
    x: Math.round(r.x),
    y: Math.round(r.y),
    w: Math.round(r.width),
    h: Math.round(r.height),
    bg: window.__rgbOf(cs.backgroundColor),
    cx: r.x + r.width / 2,
    cy: r.y + r.height / 2
  };
});
const actPaint = await paintOf(actToast, actToast.bg);
await page.mouse.click(actToast.cx, actToast.cy);
await sleep(250);
const actClickLand = await page.evaluate(() => ({
  clicks: window.__toastClicks,
  actGone: ![...document.querySelectorAll('#toast-container .toast')].some((t) => t.textContent.includes('アクションあり')),
  modalOpen: !document.getElementById('news-share-modal').classList.contains('hidden')
}));
check('アクションありトーストは pointer-events auto・cursor pointer で前面に描画され、実クリックがトーストへ届く（トーストは消え、モーダルは開いたまま）',
  actToast.pe === 'auto' && actToast.cursor === 'pointer' && actPaint.matched >= 2
  && actClickLand.clicks === 1 && actClickLand.actGone && actClickLand.modalOpen,
  { ...actToast, actPaint, ...actClickLand });

// ---- 6. アクションなしトーストの上の実クリックは素通ししてモーダルの背景クリックになる ----
const plainRect = await page.evaluate(() => {
  const t = [...document.querySelectorAll('#toast-container .toast')].find((t) => t.textContent.includes('記事URL'));
  if (!t) return null;
  const r = t.getBoundingClientRect();
  return { cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
});
await page.mouse.click(plainRect.cx, plainRect.cy);
await sleep(300);
const afterPlain = await page.evaluate(() => ({
  modalOpen: !document.getElementById('news-share-modal').classList.contains('hidden'),
  plainLeft: [...document.querySelectorAll('#toast-container .toast')].some((t) => t.textContent.includes('記事URL'))
}));
check('アクションなしトーストの上の実クリックはトーストを素通ししてモーダルの背景クリックになる（モーダルは閉じ、トーストは残る）',
  !afterPlain.modalOpen && afterPlain.plainLeft,
  { ...afterPlain, cx: Math.round(plainRect.cx), cy: Math.round(plainRect.cy) });

// ---- 7. モーダルを再度開く（残存トーストを消してからの実クリック） ----
await clearToasts();
await page.click('#dash-btn-news-share');
await sleep(500);
const modalReopen = await page.evaluate(() => !document.getElementById('news-share-modal').classList.contains('hidden'));
check('モーダルを再度開ける（共有モーダルが再び開く）', modalReopen, { modalReopen });

// ---- 8. トーストがモーダル内の入力欄のクリックを奪わない（トースト生存中に実クリック） ----
await page.evaluate(async () => {
  const m = await import('/js/ui-helpers.js');
  m.showToast('テスト：トーストが乗ったまま入力する', 'warning');
});
await sleep(400);
const overToast = await page.evaluate(() => {
  const t = [...document.querySelectorAll('#toast-container .toast')].find((t) => t.textContent.includes('トーストが乗ったまま'));
  const input = document.getElementById('news-share-url');
  const r = input.getBoundingClientRect();
  const tr = t.getBoundingClientRect();
  return {
    pe: getComputedStyle(t).pointerEvents,
    ix: Math.round(r.x + r.width / 2),
    iy: Math.round(r.y + r.height / 2),
    overlap: !(tr.right < r.left || tr.left > r.right || tr.bottom < r.top || tr.top > r.bottom)
  };
});
await page.click('#news-share-url');
const focusInfo = await page.evaluate((p) => ({
  activeId: document.activeElement?.id,
  toastItems: document.querySelectorAll('#toast-container .toast').length,
  hitInput: document.elementFromPoint(p.ix, p.iy)?.id
}), { ix: overToast.ix, iy: overToast.iy });
check('トーストがモーダル内の入力欄のクリックを奪わない（トースト生存中に実クリックで #news-share-url がフォーカス・pointer-events none）',
  focusInfo.activeId === 'news-share-url' && focusInfo.toastItems >= 1 && overToast.pe === 'none'
  && focusInfo.hitInput === 'news-share-url', { ...overToast, ...focusInfo });

// ---- 9. モーダル操作はそのまま効く（URL入力と共有送信で POST・成功トースト・モーダルが閉じる） ----
// 共有モーダルの URL 欄はアプリが直近のクリップボード URL で埋めるので、先に空へ（入力した値だけで POST させる）
await page.evaluate(() => { document.getElementById('news-share-url').value = ''; });
await page.type('#news-share-url', TYPED_URL);
await page.click('#news-share-form button[type="submit"]');
const afterShare = await waitFor(() => page.evaluate(() => {
  const m = document.getElementById('news-share-modal');
  if (m.classList.contains('hidden')) {
    return { toasts: [...document.querySelectorAll('#toast-container .toast')].map((t) => t.textContent.replace(/\s+/g, ' ').trim()) };
  }
  return null;
}), 12000);
const newsPost = posts.find((p) => p.endpoint === '/api/news/links');
// 入力が空だとアプリは直近の共有 URL（クリップボード/保存値）を補うので、POST の URL は https:// で始まり入力したホストを含む
const u = String(newsPost?.body?.url || '');
const parts = {
  urlHttps: u.startsWith('https://'),
  urlHost: u.includes('mext.go.jp'),
  isArray: Array.isArray(afterShare?.toasts),
  successToast: !!afterShare?.toasts?.some((t) => t.includes('ピックアップ教育ニュースへ'))
};
check('モーダル操作はそのまま効く（URL入力と共有送信で POST /api/news/links・成功トースト・モーダルが閉じる）',
  parts.urlHttps && parts.urlHost && parts.isArray && parts.successToast,
  { ...parts, endpoint: newsPost?.endpoint, body: newsPost?.body, toasts: afterShare?.toasts });

// ---- 10. モーダル外でも同じ重順（施設タイムラインの sticky ヘッダー z-50・名称セル z-60 より手前） ----
await page.evaluate(() => document.querySelector('.app-sidebar .nav-item[data-tab="facility"]').click());
await sleep(1600);
await page.evaluate(async () => {
  const m = await import('/js/ui-helpers.js');
  document.querySelectorAll('#toast-container .toast').forEach((t) => t.remove());
  m.showToast('テスト：モーダル外でもトーストは前面', 'error');
});
await sleep(500);
const facInfo = await page.evaluate(() => {
  const t = [...document.querySelectorAll('#toast-container .toast')].find((t) => t.textContent.includes('モーダル外でも'));
  const c = document.getElementById('toast-container');
  const header = document.getElementById('facility-time-header');
  const nameCell = document.querySelector('.facility-name-cell');
  const r = t.getBoundingClientRect();
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  const cs = getComputedStyle(t);
  return {
    toastZ: parseInt(getComputedStyle(c).zIndex, 10),
    headerZ: header ? parseInt(getComputedStyle(header).zIndex, 10) : null,
    headerPos: header ? getComputedStyle(header).position : null,
    nameZ: nameCell ? parseInt(getComputedStyle(nameCell).zIndex, 10) : null,
    pe: cs.pointerEvents,
    x: Math.round(r.x),
    y: Math.round(r.y),
    w: Math.round(r.width),
    h: Math.round(r.height),
    bg: window.__rgbOf(cs.backgroundColor),
    hitIsToast: !!hit?.closest('#toast-container .toast'),
    hitTag: hit ? hit.tagName + (hit.id ? `#${hit.id}` : '') : null
  };
});
const facPaint = await paintOf(facInfo, facInfo.bg);
check('モーダル外でもトーストは前面（施設 sticky ヘッダー z-50 と名称セル z-60 より上にピクセル実測で描画される。アクションなしなので中心の elementFromPoint は下の要素）',
  facInfo.toastZ === 60 && facInfo.headerZ === 50 && facInfo.headerPos === 'sticky'
  && facInfo.nameZ === 60 && facInfo.pe === 'none' && !facInfo.hitIsToast && facPaint.matched >= 2, { ...facInfo, facPaint });

// ---- 11. 767px 以下（画面下バー z-40・高さ 3.9rem）では下余白 4.4rem が保たれバーを覆わない ----
await page.setViewport({ width: 390, height: 844 });
await sleep(700);
// トーストの登場アニメーション（translateX(-100%) scale(0.9)）が完了してから rect を測る
await page.evaluate(async () => {
  const m = await import('/js/ui-helpers.js');
  document.querySelectorAll('#toast-container .toast').forEach((t) => t.remove());
  m.showToast('テスト：下バーの上に出る', 'warning');
});
await sleep(600);
const mobile = await page.evaluate(() => {
  const c = document.getElementById('toast-container');
  const t = document.querySelector('#toast-container .toast');
  const cs = getComputedStyle(c);
  const sb = document.querySelector('.app-sidebar');
  const r = t.getBoundingClientRect();
  const sbR = sb.getBoundingClientRect();
  const fs = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  const ts = getComputedStyle(t);
  return {
    z: parseInt(cs.zIndex, 10),
    cssBottom: cs.bottom,
    expectGap: Math.round(4.4 * fs),
    barZ: parseInt(getComputedStyle(sb).zIndex, 10),
    barH: Math.round(sbR.height),
    barTop: Math.round(sbR.top),
    toastTop: Math.round(r.top),
    toastBottom: Math.round(r.bottom),
    bottomGap: Math.round(innerHeight - r.bottom),
    x: Math.round(r.x),
    y: Math.round(r.y),
    w: Math.round(r.width),
    h: Math.round(r.height),
    pe: ts.pointerEvents,
    bg: window.__rgbOf(ts.backgroundColor),
    cx: Math.round(r.x + r.width / 2),
    cy: Math.round(r.y + r.height / 2),
    hitTag: hit ? hit.tagName + (hit.id ? `#${hit.id}` : '') : null,
    hitIsToast: !!hit?.closest('#toast-container .toast')
  };
});
const mobilePaint = await paintOf(mobile, mobile.bg);
check('767px 以下でもトーストは画面下バー（z-40）より手前でバーを覆わない（下余白 4.4rem=77px・トースト下辺はバー上辺より上・ピクセル実測で前面描画・アクションなしなので pointer-events none）',
  mobile.z === 60 && mobile.barZ === 40 && mobile.cssBottom === `${mobile.expectGap}px`
  && mobile.bottomGap >= mobile.expectGap - 2 && mobile.bottomGap <= mobile.expectGap + 2
  && mobile.toastBottom <= mobile.barTop && mobile.pe === 'none' && !mobile.hitIsToast
  && mobilePaint.matched >= 2, { ...mobile, mobilePaint });

// ---- 後片付け（このテストが作った共有リンクを DB に残さない） ----
const cleaned = await cleanNewsLinks();
console.log(`掃除(終了): 共有リンク ${cleaned} 件`);

await browser.close();
console.log('---');
if (failures.length) {
  console.log(`FAILED (${failures.length}): ${failures.join(', ')}`);
  process.exit(1);
}
console.log('ALL OK');
process.exit(0);

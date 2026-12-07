/**
 * ヘッダーの1行維持と段階的非表示の回帰検証（幅が狭くなったら 天気 → 日時 → 更新履歴 の順に枠を隠す）
 *
 * 経緯: ヘッダー（高 h-16 固定）は画面幅が狭くなると項目が折り返して枠の高さが膨張し、
 *       ヘッダー枠からはみ出した（2行・3行化・二行目段落ち）。CSS は折り返しを禁じ、
 *       収まらない段階は header-layout.js が px 実測で 天気 → 日時 → 更新履歴 を隠す（可逆）。
 *
 * 検証（Chromium px 実測。しきい値のハードコードなし = 実測自然幅から期待値を組み立てる）:
 *  1. 1280px・標準サイズ: tier 0（全枠表示）、ヘッダー高 h-16（4 x root font-size）、1行、横スクロールなし
 *  2. 実測自然幅 needed[t] から決めたスイープ（w=ceil+2 で tier t、w=ceil-1 で tier t+1）で
 *     tier と隠れた枠の順序が 天気(1) -> 日時(2) -> 更新履歴(3) の順で一致
 *  3. 狭くなるほど tier は単調に上がり、隠れた枠は累積する（tier1=天気のみ、tier2=天気+日時、tier3=3枠）
 *  4. 各スイープ幅で項目が1行（band top 0 / bottom h に収まる）、高 h-16、header scrollHeight <= clientHeight、
 *     収まる tier では全項目がヘッダー内側幅に収まる、アカウント枠は常時表示、ページ横スクロールなし
 *  5. 狭い幅（tier2）から 1280px へ戻すと tier 0 へ戻り全枠が再表示される（可逆）
 *  6. ソース静的検査（モバイル折り返し規則の撤去・段階順序・自前 CSS の非表示）
 *  7. コンソール JS エラー 0
 * 実行: node scripts/test-header-layout.mjs  （ISSystem サーバーが必要）
 *  options: UI_BASE=http://host:port  UI_USER=T2026001  UI_PASS=password123  CHROME_PATH=...
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const USER = process.env.UI_USER || 'T2026001';
const PASS = process.env.UI_PASS || 'password123';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
const check = (name, ok, detail = null) => {
  if (!ok) failures.push(name);
  console.log(`  ${ok ? 'PASS' : 'FAIL'} - ${name}${detail !== null ? ` -> ${JSON.stringify(detail)}` : ''}`);
};

const IDS = ['weather-widget-btn', 'header-clock', 'header-notifications', 'header-user'];

// ヘッダーの現状を px 実測する（data-header-tier、data-header-hidden、項目 rect、ヘッダー高、横スクロール）
const snap = (page) => page.evaluate((ids) => {
  const header = document.getElementById('app-header');
  const cs = getComputedStyle(header);
  const rootFs = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const layout = window.__headerLayoutSnap();
  const rects = ids.map((id) => {
    const el = document.getElementById(id);
    if (!el) return { id, visible: false, hidden: false, nowrap: false };
    const r = el.getBoundingClientRect();
    return {
      id,
      visible: getComputedStyle(el).display !== 'none' && r.width > 0,
      hidden: el.dataset.headerHidden === 'true',
      top: Math.round(r.top * 10) / 10,
      bottom: Math.round(r.bottom * 10) / 10,
      right: Math.round(r.right * 10) / 10,
      width: Math.round(r.width * 10) / 10,
      nowrap: getComputedStyle(el).whiteSpace === 'nowrap',
    };
  });
  const hr = header.getBoundingClientRect();
  return {
    layout,
    rects,
    header: {
      h: Math.round(hr.height * 10) / 10,
      hExp: Math.round(4 * rootFs * 10) / 10,
      avail: header.clientWidth,
      clientHeight: header.clientHeight,
      scrollHeight: header.scrollHeight,
      wrap: cs.flexWrap,
      overflow: cs.overflowX,
    },
    doc: { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth },
  };
}, IDS);

// ヘッダーが1行で項目が枠内に収まるかの検査（band はヘッダーの高さ h、avail は内側幅）
const rowChecks = (s, expectedTier) => {
  const band = Math.round(s.header.h * 10) / 10;
  const avail = Math.round(s.header.avail * 10) / 10;
  const needed = Math.round(s.layout.needed[expectedTier] * 10) / 10;
  const fit = needed <= avail;
  const outItems = s.rects.filter((r) => r.visible && (r.top < -1 || r.bottom > band + 1));
  const outside = fit ? s.rects.filter((r) => r.visible && r.right > avail + 1) : [];
  return {
    tier: s.layout.tier,
    tierOK: s.layout.tier === expectedTier,
    h: s.header.h,
    hExp: s.header.hExp,
    wrap: outItems.map((r) => r.id),
    inFrame: s.header.scrollHeight <= s.header.clientHeight + 1,
    outside: outside.map((r) => r.id),
    hidden: s.layout.hidden,
    userVisible: s.layout.userVisible,
    overflowX: s.doc.scrollWidth > s.doc.innerWidth + 1,
    fit,
    nowrapBad: s.rects.filter((r) => !r.nowrap).map((r) => r.id),
  };
};

// 段階で隠れる枠の期待集合（tier0=全表示、tier1=天気、tier2=天気+日時、tier3=天気+日時+更新履歴）
const hiddenExpectFor = (t) => IDS.slice(0, 3).slice(0, t);
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new', ignoreHTTPSErrors: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'],
});
const page = await browser.newPage();
const jsErrors = [];
page.on('pageerror', (e) => jsErrors.push(e.message));

await page.setViewport({ width: 1280, height: 900 });
await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
await page.type('#login-userid', USER);
await page.type('#login-password', PASS);
await page.evaluate(() => window.handleLoginClick());
await page.waitForSelector('#app-container:not(.hidden)', { timeout: 10000 });
await sleep(1800);

// ---- 1. 1280px・標準サイズ: tier 0（全枠表示）、ヘッダー高 h-16、1行、収まる ----
const base = await snap(page);
const b0 = rowChecks(base, 0);
check('1280px: tier 0 で全枠（天気・日時・更新履歴・アカウント）が表示される',
  b0.tierOK && base.rects.every((r) => r.visible) && b0.userVisible,
  { tier: b0.tier, rects: base.rects.map((r) => ({ id: r.id, visible: r.visible, width: r.width })) });
check('1280px: ヘッダー高 h-16（4 x root font-size）で項目はヘッダー枠内（scrollHeight <= clientHeight）',
  b0.h === b0.hExp && b0.inFrame,
  { h: b0.h, hExp: b0.hExp, clientHeight: base.header.clientHeight, scrollHeight: base.header.scrollHeight });
check('1280px: ヘッダーは flex-wrap nowrap + overflow hidden、全項目 white-space nowrap',
  base.header.wrap === 'nowrap' && base.header.overflow === 'hidden' && b0.nowrapBad.length === 0,
  { wrap: base.header.wrap, overflow: base.header.overflow, nowrapBad: b0.nowrapBad });
check('1280px: 全項目がヘッダー内側幅に収まる（はみ出し 0・折り返し 0）',
  b0.fit && b0.outside.length === 0 && b0.wrap.length === 0,
  { avail: base.header.avail, needed: base.layout.needed, outside: b0.outside, wrap: b0.wrap });

// ---- 2. 実測自然幅から決めたスイープ（しきい値はハードコードしない）----
const needed = base.layout.needed.map((v) => Math.ceil(v));
check('実測自然幅から tier0..3 の必要幅が4つ揃い、隠す順に狭くなる（天気 → 日時 → 更新履歴）',
  needed.length === 4 && needed[0] > needed[1] && needed[1] > needed[2] && needed[2] > needed[3],
  { needed: base.layout.needed, widths: base.layout.widths });
const probes = [
  { w: needed[0] + 2, t: 0 }, { w: needed[0] - 1, t: 1 },
  { w: needed[1] + 2, t: 1 }, { w: needed[1] - 1, t: 2 },
  { w: needed[2] + 2, t: 2 }, { w: needed[2] - 1, t: 3 },
  { w: needed[3] + 2, t: 3 },
];
for (const p of probes) {
  await page.setViewport({ width: p.w, height: 900 });
  await sleep(500);
  const s = await snap(page);
  const c = rowChecks(s, p.t);
  const expHidden = hiddenExpectFor(p.t);
  const okRow = c.h === c.hExp && c.wrap.length === 0 && c.inFrame && c.userVisible && !c.overflowX && c.nowrapBad.length === 0;
  check(`幅 ${p.w}px（needed[${p.t}]=${needed[p.t]}）: tier ${p.t}、隠れる枠 ${expHidden.join('+') || 'なし'}、1行維持、アカウント枠表示`,
    c.tierOK && sameSet(c.hidden, expHidden) && okRow && c.outside.length === 0,
    { w: p.w, tier: c.tier, hidden: c.hidden, expHidden, h: c.h, hExp: c.hExp, wrap: c.wrap, outside: c.outside, userVisible: c.userVisible, overflowX: c.overflowX });
}

// ---- 3. 狭くなるほど tier は単調に上がり、全段階（1,2,3）が観測される ----
const sweepWidths = [];
for (let w = 1280; w >= needed[3] + 2; w -= 60) sweepWidths.push(w);
sweepWidths.push(needed[3] + 2); // 最狭（tier3）を必ず含める
const sweep = [];
for (const w of sweepWidths) {
  await page.setViewport({ width: w, height: 900 });
  await sleep(320);
  const s = await snap(page);
  const c = rowChecks(s, s.layout.tier);
  sweep.push({ w, tier: c.tier, hidden: c.hidden, h: c.h });
  const ok = sameSet(c.hidden, hiddenExpectFor(c.tier)) && c.h === c.hExp && c.wrap.length === 0 &&
    c.inFrame && c.userVisible && !c.overflowX && c.nowrapBad.length === 0;
  check(`幅 ${w}px スイープ: tier ${c.tier}（隠れる枠 ${c.hidden.join('+') || 'なし'}）はヘッダー枠内の1行`,
    ok, { w, tier: c.tier, hidden: c.hidden, expHidden: hiddenExpectFor(c.tier), h: c.h, wrap: c.wrap, overflowX: c.overflowX });
}
const tiers = sweep.map((s) => s.tier);
const monotonic = tiers.every((t, i) => i === 0 || t >= tiers[i - 1]);
check('スイープの tier は狭くなるほど単調に上がり、段階 1・2・3 がすべて観測される',
  monotonic && tiers.includes(1) && tiers.includes(2) && tiers.includes(3),
  { tiers: tiers.filter((t, i) => i === 0 || t !== tiers[i - 1]), widths: sweep.map((s) => s.w) });

// ---- 4. 可逆性: 狭い幅（tier2）から 1280px へ戻すと全枠が再表示される ----
const narrow = needed[1] - 1;
await page.setViewport({ width: narrow, height: 900 });
await sleep(500);
const atNarrow = await snap(page);
const cn = rowChecks(atNarrow, 2);
check(`幅 ${narrow}px（tier2: 天気と日時が隠れる）`,
  cn.tierOK && sameSet(cn.hidden, hiddenExpectFor(2)) && cn.h === cn.hExp && cn.userVisible && cn.inFrame,
  { tier: cn.tier, hidden: cn.hidden, h: cn.h, hExp: cn.hExp, wrap: cn.wrap });
await page.screenshot({ path: path.join(ROOT, 'scripts', 'output', 'header-layout-narrow.png') });

await page.setViewport({ width: 1280, height: 900 });
await sleep(500);
const back = await snap(page);
const cb = rowChecks(back, 0);
check('1280px へ戻すと tier 0 へ戻り全枠が再表示される（可逆）',
  cb.tierOK && back.rects.every((r) => r.visible) && cb.h === cb.hExp && cb.outside.length === 0 && cb.hidden.length === 0,
  { tier: cb.tier, hidden: cb.hidden, rects: back.rects.map((r) => ({ id: r.id, visible: r.visible })) });

// ---- 5. モバイル 390px（ページ横スクロールなし・ヘッダー1行・アカウント枠表示）----
await page.setViewport({ width: 390, height: 844 });
await sleep(600);
const mobile = await snap(page);
const cm = rowChecks(mobile, mobile.layout.tier);
check('幅 390px: ページ横スクロールなし、ヘッダーは1行（高 h-16）、アカウント枠表示、項目はヘッダー枠内',
  !cm.overflowX && cm.h === cm.hExp && cm.wrap.length === 0 && cm.inFrame && cm.userVisible && cm.nowrapBad.length === 0,
  { docScrollWidth: mobile.doc.scrollWidth, innerWidth: mobile.doc.innerWidth, tier: cm.tier, h: cm.h, hExp: cm.hExp, hidden: cm.hidden });
await page.screenshot({ path: path.join(ROOT, 'scripts', 'output', 'header-layout-390.png') });

// ---- 6. ソース静的検査（モバイル折り返し規則の撤去・段階順序・自前 CSS の非表示）----
const htmlSrc = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const compSrc = fs.readFileSync(path.join(ROOT, 'public', 'css', 'components.css'), 'utf8');
const layoutSrc = fs.readFileSync(path.join(ROOT, 'public', 'css', 'layouts.css'), 'utf8');
const orderOK = htmlSrc.indexOf('id="weather-widget-btn"') < htmlSrc.indexOf('id="header-clock"') &&
  htmlSrc.indexOf('id="header-clock"') < htmlSrc.indexOf('id="header-notifications"') &&
  htmlSrc.indexOf('id="header-notifications"') < htmlSrc.indexOf('id="header-user"');
check('index.html: 隠れる順序は 天気(1) → 日時(2) → 更新履歴(3)。アカウント枠（ヘッダー右端）は data-header-tier を持たない',
  orderOK && htmlSrc.includes('data-header-tier="1"') && htmlSrc.includes('data-header-tier="2"') &&
  htmlSrc.includes('data-header-tier="3"') && !/data-header-tier="[4-9]/.test(htmlSrc) &&
  !/id="header-user"[^>]*data-header-tier/.test(htmlSrc), { orderOK });
check('components.css: ヘッダー1行固定（flex-wrap nowrap・overflow hidden・nowrap）と data-header-hidden の自前 display:none',
  /app-header\s*\{[^}]*flex-wrap:\s*nowrap/.test(compSrc) &&
  /app-header\s*\{[^}]*overflow:\s*hidden/.test(compSrc) &&
  compSrc.includes('[data-header-hidden="true"]') && compSrc.includes('display: none !important') &&
  compSrc.includes('.header-toolbar') && compSrc.includes('min-width: 0'), null);
check('layouts.css: モバイルのヘッダー折り返し（flex-wrap wrap / height auto）と天気枠 display:none ハードコードは撤去済み',
  !/app-header\s*\{[^}]*flex-wrap:\s*wrap/.test(layoutSrc) &&
  !/app-header\s*\{[^}]*height:\s*auto/.test(layoutSrc) &&
  layoutSrc.indexOf('#weather-widget-btn { display: none; }') === -1, null);

check('コンソール JS エラー 0', jsErrors.length === 0, jsErrors.slice(0, 5));

await page.setViewport({ width: 1280, height: 900 });
await sleep(400);
await page.screenshot({ path: path.join(ROOT, 'scripts', 'output', 'header-layout-1280.png') });
await browser.close();

console.log(`\n=== 結果: ${failures.length} 件の失敗 ===`);
if (failures.length > 0) {
  console.log(failures.map((f) => `FAIL: ${f}`).join('\n'));
  process.exit(1);
}

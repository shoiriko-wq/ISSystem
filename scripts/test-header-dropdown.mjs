/**
 * ヘッダーの通知・アカウントメニューの重順と位置の実ブラウザ検証
 *
 * 検証ルール（2026-12-06・UI十条）:
 *  1. 通知/アカウントのドロップダウンはヘッダー markup に置かない。ヘッダーは固定高（約70px）の overflow:hidden
 *     で position:sticky（z-30）が stacking context を作るため、box の下（se期余白 0.5rem）へ伸びるドロップダウンは
 *     ヘッダー枠でクリップされ、さらに本体コンテンツ（#app-body main）へ描画順で負ける＝ユーザーが見えない。
 *     よって body 直下の #header-dropdown-layer（fixed・inset 0・z-70・pointer-events:none、モーダル z-50 と
 *     トースト z-60 より上）の層へ置き、そこでのみ z-70 を使う（components.css §2）。
 *  2. ドロップダウンの位置は閾値の当てずっぽうではなくアンカー枠の実測で作る:
 *     top = アンカー枠の下端 + html font-size の 0.5 分（余白 0.5rem）、right = アンカー枠の右辺（はみ出さない）。
 *     幅は w-48（12rem）なので viewport の余白（余白 0.5rem）へ収まる。レイヤは body に在り fixed でアンカー枠の
 *     直下へ付く。よってスクロールしてもアンカー枠の位置は変わらない＝開いたまま動かない。
 *  3. レイヤは pointer-events:none（何にも触れない）、ドロップダウンだけ pointer-events:auto。
 *     レイヤの余白は画面中央の実クリックを吸わない。
 *  4. ドロップダウンは本体コンテンツ（#app-body main）と重なる位置に在り、その位置のピクセルはパネル背景色
 *     （bg-elevated）と一致する＝本体コンテンツより手前に描画されている（PNG をデコードしてピクセル実測）。
 *     中心の elementFromPoint は通知項目/メニュー項目へ届く（ドロップダウンより手前に本体コンテンツは無い）。
 *  5. 実クリックで開く・閉じる（ベル枠クリックで通知、アカウント枠クリックでメニュー、項目クリックは開いたまま、
 *     外側クリックで閉じる）。「すべて既読」実クリックはクライアント側のみ（ui-helpers.js L282-289）で
 *     トースト文言とベルバッヂ hidden（未読0）を出し、ドロップダウンは開いたまま（API 請求は無い）。
 *     アカウントのテーマ設定実クリックはモーダルを開く（モーダル z-50 よりドロップダウン z-70 が手前）。
 *  6. ベル枠が header tier で hidden へ切られたら（アンカー枠が画面に出ない）通知メニューも一緒に閉じる
 *     （header-layout.js の再位置決めで hidden を課す）。狭い tier で開いたメニューも viewport 内に収まる（左 clamp）。
 *  7. ドロップダウンのすき間（アンカー枠下端からの距離）は html font-size の 0.5 分なので、サイズ切替で追従する
 *     （standard 17.5px → 8.75px、compact 15.75px → 7.9px）。
 *
 * 実行: node scripts/test-header-dropdown.mjs  （ISSystem サーバーが必要・npm start）
 *  options: UI_BASE=https://127.0.0.1:3443  UI_USER=T2026001  UI_PASS=password123  CHROME_PATH=...
 * スクリーンショット: scripts/output/（gitignore 対象）
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const USER = process.env.UI_USER || 'T2026001';
const PASS = process.env.UI_PASS || 'password123';

/** 8bit RGB/RGBA PNG の最小デコーダ（検証用：ドロップダウンが本体コンテンツより手前に描画されていることをピクセルで確認する） */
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
const failures = [];
const check = (name, ok, detail = null) => {
  if (!ok) failures.push(name);
  console.log(`  ${ok ? 'PASS' : 'FAIL'} - ${name}${detail !== null ? ` -> ${JSON.stringify(detail)}` : ''}`);
};

console.log(`launch ${CHROME}`);
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  ignoreHTTPSErrors: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors']
});
const page = await browser.newPage();
console.log('page ready');
const jsErrors = [];
page.on('pageerror', (e) => jsErrors.push(e.message));

/** アンカー枠実測の snapshot（レイヤとドロップダウンの computed・box・ピクセル点・elementFromPoint） */
const snap = () => page.evaluate(() => {
  const r10 = (v) => Math.round(v * 10) / 10;
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { top: r10(r.top), bottom: r10(r.bottom), left: r10(r.left), right: r10(r.right), w: r10(r.width), h: r10(r.height) };
  };
  const rootFs = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const layer = document.getElementById('header-dropdown-layer');
  const ddOf = (id, anchorId) => {
    const el = document.getElementById(id);
    const cs = getComputedStyle(el);
    const r = rectOf(el);
    const br = rectOf(document.getElementById(anchorId));
    const halfTop = parseFloat(cs.paddingTop) / 2;
    const halfBottom = parseFloat(cs.paddingBottom) / 2;
    // 1番目の行（panel 直下）の左右 padding 帯は panel 背景が透ける。上下余白帯と合わせて4点サンプリングする
    const k0 = el.children[0] && el.children[0].getBoundingClientRect();
    const efp = (x, y) => { const e = document.elementFromPoint(x, y); return e ? (e.id || String(e.className).slice(0, 40)) : null; };
    const centerEl = document.elementFromPoint(r.left + r.w / 2, r.top + r.h / 2);
    return {
      open: !el.classList.contains('hidden'),
      pos: cs.position, z: cs.zIndex, pe: cs.pointerEvents, bg: cs.backgroundColor,
      top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.w, h: r.h,
      anchor: br,
      gap: r10(r.top - br.bottom),
      inViewport: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
      overlapsMain: (() => { const m = document.querySelector('#app-body main').getBoundingClientRect(); return r.top < m.bottom && r.bottom > m.top && r.left < m.right && r.right > m.left; })(),
      samples: [[r10(r.left + 30), r10(r.top + halfTop)], [r10(r.right - 30), r10(r.top + halfTop)],
                [r10(r.right - 7), k0 ? r10(k0.top + k0.height / 2) : r10(r.bottom - halfBottom)],
                [r10(r.left + 7), k0 ? r10(k0.top + k0.height / 2) : r10(r.bottom - halfBottom)]],
      efpCenter: efp(r.left + r.w / 2, r.top + r.h / 2),
      inPanel: centerEl ? !!centerEl.closest('#' + id) : false,
      centerHit: centerEl ? (centerEl.id || String(centerEl.className).slice(0, 40)) : null,
      itemHit: centerEl ? !!centerEl.closest('.notification-item') : false,
      chainCenter: (() => { let e = document.elementFromPoint(r.left + r.w / 2, r.top + r.h / 2); const c = []; while (e && e !== document.body) { c.push(e.id || String(e.className).slice(0, 24)); e = e.parentElement; } return c; })(),
    };
  };
  const topAt = (x, y) => { const e = document.elementFromPoint(x, y); return e ? (e.id || String(e.className).slice(0, 40)) : null; };
  return {
    rootFs: r10(rootFs), pad: r10(rootFs * 0.5), innerW: innerWidth, innerH: innerHeight,
    header: rectOf(document.getElementById('app-header')),
    layer: { z: getComputedStyle(layer).zIndex, pos: getComputedStyle(layer).position, pe: getComputedStyle(layer).pointerEvents },
    main: rectOf(document.querySelector('#app-body main')),
    bell: rectOf(document.getElementById('notification-btn')),
    user: rectOf(document.getElementById('user-menu-btn')),
    bellVisible: document.getElementById('notification-btn').getBoundingClientRect().width > 0,
    notif: ddOf('notification-dropdown-menu', 'notification-btn'),
    userMenu: ddOf('user-dropdown-menu', 'user-menu-btn'),
    themeBtn: rectOf(document.getElementById('menu-theme-btn')),
    clearAll: rectOf(document.getElementById('notification-clear-all')),
    centerTopAt: topAt(Math.round(innerWidth / 2), Math.round(innerHeight / 2)),
    badgeHidden: document.getElementById('notification-badge').classList.contains('hidden'),
    toasts: Array.from(document.querySelectorAll('#toast-container .toast')).map((t) => t.textContent.trim()),
    modalOpen: document.getElementById('theme-modal') && !document.getElementById('theme-modal').classList.contains('hidden'),
  };
});

/** 実マウスクリック（element.click() はレイヤの命中を確かめられないため mouse を使う） */
const realClick = async (x, y) => {
  await page.mouse.move(Math.round(x), Math.round(y));
  await page.mouse.click(Math.round(x), Math.round(y));
};

/** ドロップダウン余白のピクセルがパネル背景色と一致する件数（本体コンテンツより手前に描画されている実測） */
const paintOf = async (samples, bg, tol = 12) => {
  const img = decodePng(await page.screenshot({ captureBeyondViewport: false }));
  const want = (bg.match(/\d+/g) || []).slice(0, 3).map(Number);
  const pixels = samples.map(([x, y]) => {
    const px = Math.round(x), py = Math.round(y);
    if (px < 0 || py < 0 || px >= img.width || py >= img.height) return null;
    return img.get(px, py);
  });
  const matched = pixels.filter((p) => p && Math.abs(p[0] - want[0]) <= tol && Math.abs(p[1] - want[1]) <= tol && Math.abs(p[2] - want[2]) <= tol).length;
  return { matched, want, pixels, imgW: img.width, imgH: img.height };
};

// ===== 静的検証（markup・CSS・JS の層とアンカー） =====
console.log('=== 静的検証（markup・CSS・JS） ===');
const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public/css/components.css'), 'utf8');
const hl = fs.readFileSync(path.join(ROOT, 'public/js/header-layout.js'), 'utf8');
const mainJs = fs.readFileSync(path.join(ROOT, 'public/js/main.js'), 'utf8');
const uiJs = fs.readFileSync(path.join(ROOT, 'public/js/ui-helpers.js'), 'utf8');

const layerPosInHtml = html.search('id="header-dropdown-layer"');
const bodyTail = html.slice(layerPosInHtml);
check('ドロップダウンは body 直下の #header-dropdown-layer（toast の後＝body 最終要素）に在る',
  layerPosInHtml > 0 && bodyTail.includes('id="notification-dropdown-menu"') && bodyTail.includes('id="user-dropdown-menu"'),
  { layerPosInHtml, htmlTailLen: bodyTail.length });
const headerMark = html.slice(html.search('id="app-header"'), layerPosInHtml);
check('ヘッダー markup にドロップダウンは無い（fixed 高の overflow:hidden でクリップされない）',
  !headerMark.includes('notification-dropdown-menu') && !headerMark.includes('user-dropdown-menu'),
  { headerMarkLen: headerMark.length });
check('アンカー属性 data-header-anchor = notification-btn / user-menu-btn',
  html.includes('data-header-anchor="notification-btn"') && html.includes('data-header-anchor="user-menu-btn"'));
check('レイヤ rule: fixed・inset 0・z-70・pointer-events none',
  /#header-dropdown-layer\s*\{[^}]*position:\s*fixed[^}]*inset:\s*0[^}]*z-index:\s*70[^}]*pointer-events:\s*none/.test(css));
check('ドロップダウン rule: fixed・z-70 !important・pointer-events auto',
  /\.header-dropdown\s*\{[^}]*position:\s*fixed[^}]*z-index:\s*70\s*!important[^}]*pointer-events:\s*auto/.test(css));
check('header-layout.js にアンカー2組と position 実測（アンカー枠消失時は hidden）',
  hl.includes("dropdown: 'notification-dropdown-menu', button: 'notification-btn'") &&
  hl.includes("dropdown: 'user-dropdown-menu', button: 'user-menu-btn'") &&
  hl.includes('export function anchorHeaderDropdown') && hl.includes('export function reanchorOpenDropdowns') &&
  hl.includes("classList.add('hidden')") && hl.includes('reanchorOpenDropdowns();'),
  { reanchorCalls: (hl.match(/reanchorOpenDropdowns\(\)/g) || []).length });
check('開いたとき position 実測を呼ぶ（通知・アカウント）',
  uiJs.includes("anchorHeaderDropdown('notification-dropdown-menu')") && mainJs.includes("anchorHeaderDropdown('user-dropdown-menu')"));

// ===== 実ブラウザ =====
console.log(`=== 実ブラウザ ${BASE}（Chrome: ${CHROME}） ===`);
await page.setViewport({ width: 1280, height: 800 });
await page.goto(BASE, { waitUntil: 'networkidle2' });
const loggedIn = await page.evaluate(() => {
  const app = document.getElementById('app-container');
  return !!app && !app.classList.contains('hidden') && !!document.querySelector('.app-sidebar');
});
if (!loggedIn) {
  await page.type('#login-userid', USER);
  await page.type('#login-password', PASS);
  await page.evaluate(() => window.handleLoginClick());
  await page.waitForSelector('#app-container:not(.hidden)', { timeout: 15000 });
}
await page.waitForSelector('.app-sidebar', { timeout: 15000 });
await sleep(1500);
const s0 = await snap();
check('ログイン成功（初期 root font-size = 17.5px）', s0.rootFs === 17.5 && s0.user.w > 0, { rootFs: s0.rootFs, userW: s0.user.w });
check('レイヤ computed: fixed・z-70・pointer-events none',
  s0.layer.pos === 'fixed' && s0.layer.z === '70' && s0.layer.pe === 'none', s0.layer);

// 通知メニューを開く（ベル枠の実クリック）
await realClick(s0.bell.left + s0.bell.w / 2, s0.bell.top + s0.bell.h / 2);
const s1 = await snap();
const n1 = s1.notif;
check('ベル枠の実クリックで通知メニューが開く（rect は viewport 内）', n1.open && n1.inViewport,
  { w: n1.w, h: n1.h, top: n1.top, bottom: n1.bottom, innerH: s1.innerH });
check('通知メニュー computed: fixed・z-70・pointer-events auto',
  n1.pos === 'fixed' && n1.z === '70' && n1.pe === 'auto', { pos: n1.pos, z: n1.z, pe: n1.pe });
check('通知メニューのすき間はアンカー枠下端 + html font-size の 0.5 分',
  Math.abs(n1.gap - s1.pad) < 0.2, { gap: n1.gap, pad: s1.pad, btnBottom: n1.anchor.bottom, ddTop: n1.top });
check('通知メニューの右辺はベル枠の右辺に揃う', Math.abs(n1.right - n1.anchor.right) < 0.2, { ddRight: n1.right, bellRight: n1.anchor.right });
check('通知メニューは本体コンテンツと重なる位置に在る', n1.overlapsMain, { mainTop: s1.main.top, ddBottom: n1.bottom });
const paintN = await paintOf(n1.samples, n1.bg);
check('通知メニュー余白4点のピクセルがパネル背景色（本体コンテンツより手前に描画）', paintN.matched === 4,
  { want: paintN.want, pixels: paintN.pixels.map((p) => (p ? p.join(',') : null)) });
// 中心の実クリックは面板内の項目域へ届く（命中要素の class 名ではなく面板内の系譜で判定＝通知件数で中心点が項目本文 container に落ちても通る）
check('通知メニュー中心の実クリックは通知項目へ届く', n1.inPanel && n1.itemHit,
  { centerHit: n1.centerHit, inPanel: n1.inPanel, itemHit: n1.itemHit });
check('レイヤの余白は画面中央の実クリックを吸わない', s1.centerTopAt !== 'header-dropdown-layer', s1.centerTopAt);


// 「すべて既読」の実クリック（ドロップダウンは開いたまま・トースト文言）
// 「すべて既読」の検証はトースト文言とメニュー開（バッヂは新着ソケット通知で count が増えるため条件にしない＝0件 hidden は test:ui:badge（第12条）で実測済み）
await realClick(s1.clearAll.left + s1.clearAll.w / 2, s1.clearAll.top + s1.clearAll.h / 2);
await waitFor(() => page.evaluate(() => document.querySelectorAll('#toast-container .toast').length > 0), 8000);
const s2 = await snap();
check('「すべて既読」が効く（トースト文言・ドロップダウンは開いたまま）',
  s2.toasts.some((t) => t.includes('すべての通知を既読にしました')) && s2.notif.open,
  { toasts: s2.toasts.map((t) => t.slice(0, 40)), open: s2.notif.open, badgeHidden: s2.badgeHidden });

// 外側クリックで閉じる
await realClick(Math.round(s2.innerW / 2), Math.round(s2.innerH / 2));
const s3 = await snap();
check('外側クリックで通知メニューが閉じる', !s3.notif.open, { centerTopAt: s3.centerTopAt, open: s3.notif.open });

// アカウントメニューを開く（アカウント枠の実クリック）
await realClick(s3.user.left + s3.user.w / 2, s3.user.top + s3.user.h / 2);
const s4 = await snap();
const u1 = s4.userMenu;
check('アカウント枠の実クリックでメニューが開く（rect は viewport 内）', u1.open && u1.inViewport,
  { w: u1.w, h: u1.h, top: u1.top, bottom: u1.bottom, innerH: s4.innerH });
check('アカウントメニュー computed: fixed・z-70・pointer-events auto',
  u1.pos === 'fixed' && u1.z === '70' && u1.pe === 'auto', { pos: u1.pos, z: u1.z, pe: u1.pe });
check('アカウントメニューのすき間はアンカー枠下端 + html font-size の 0.5 分',
  Math.abs(u1.gap - s4.pad) < 0.2, { gap: u1.gap, pad: s4.pad });
check('アカウントメニューの右辺はアカウント枠の右辺に揃う', Math.abs(u1.right - u1.anchor.right) < 0.2,
  { ddRight: u1.right, userRight: u1.anchor.right });
check('アカウントメニューは本体コンテンツと重なる位置に在る', u1.overlapsMain, { mainTop: s4.main.top, ddBottom: u1.bottom });
const paintU = await paintOf(u1.samples, u1.bg);
check('アカウントメニュー余白4点のピクセルがパネル背景色（本体コンテンツより手前に描画）', paintU.matched === 4,
  { want: paintU.want, pixels: paintU.pixels.map((p) => (p ? p.join(',') : null)) });
const themeRect = s4.themeBtn;
const themeEfp = await page.evaluate((x, y) => {
  const e = document.elementFromPoint(x, y);
  return e ? (e.id || String(e.className).slice(0, 40)) : null;
}, Math.round(themeRect.left + themeRect.w / 2), Math.round(themeRect.top + themeRect.h / 2));
check('テーマ設定の中心の実クリックはテーマ設定ボタンへ届く', themeEfp === 'menu-theme-btn', themeEfp);

// テーマ設定の実クリックでモーダルを開く（z-50 のモーダルよりドロップダウン z-70 が手前）
await realClick(themeRect.left + themeRect.w / 2, themeRect.top + themeRect.h / 2);
await sleep(400);
const s5 = await snap();
check('テーマ設定の実クリックでモーダルが開く（メニューは項目クリックで閉じる）', s5.modalOpen && !s5.userMenu.open,
  { modalOpen: s5.modalOpen, menuOpen: s5.userMenu.open });

// サイズ compact への切替（テーマ設定モーダルのサイズ区画）ですき間が html font-size に追従
await page.evaluate(() => document.querySelector('#size-modal-grid .size-select-btn[data-size-set="compact"]').click());
await sleep(300);
const s6 = await snap();
check('サイズ compact（root 15.75px）のすき間は 7.9px（html font-size の 0.5 分）',
  Math.abs(s6.rootFs - 15.75) < 0.06 && s6.pad === 7.9 && !s6.modalOpen, { rootFs: s6.rootFs, pad: s6.pad, modalOpen: s6.modalOpen });
await realClick(s6.user.left + s6.user.w / 2, s6.user.top + s6.user.h / 2);
const s7 = await snap();
check('compact のアカウントメニューは rect viewport 内・すき間 7.9px',
  s7.userMenu.open && s7.userMenu.inViewport && Math.abs(s7.userMenu.gap - s7.pad) < 0.2,
  { rootFs: s7.rootFs, pad: s7.pad, gap: s7.userMenu.gap, top: s7.userMenu.top });
// 標準（17.5px）へ戻す（テーマ設定モーダル経由）
await realClick(s7.user.left + s7.user.w / 2, s7.user.top + s7.user.h / 2);
await sleep(250);
await page.evaluate(() => document.querySelector('#size-modal-grid .size-select-btn[data-size-set="standard"]').click());
await sleep(300);

// ===== tier3（150px）: ベル枠が header tier で hidden なら通知メニューも一緒に閉じる =====
// header tier はヘッダー markup の余白を引いた実測で決まる（ベル枠は3番目に隠れる枠、アカウント枠は常時表示）
await page.setViewport({ width: 150, height: 760 });
await sleep(350);
const sT1 = await snap();
check('tier3（150px）ではベル枠が header tier で hidden、アカウント枠は出続ける',
  sT1.bellVisible === false && sT1.user.w > 0, { bellVisible: sT1.bellVisible, userW: sT1.user.w, innerW: sT1.innerW });

// 広い画面で通知を開いたまま 150px へ狭める → ベル枠が tier で隠れたら通知メニューも閉じる（reanchor）
await page.setViewport({ width: 1280, height: 800 });
await sleep(350);
const sT2 = await snap();
await realClick(sT2.bell.left + sT2.bell.w / 2, sT2.bell.top + sT2.bell.h / 2);
const sT3 = await snap();
await page.setViewport({ width: 150, height: 760 });
await sleep(350);
const sT4 = await snap();
check('通知を開いたまま 150px へ狭めるとベル枠が hidden になり通知メニューも閉じる',
  sT3.notif.open && sT4.bellVisible === false && !sT4.notif.open,
  { open1280: sT3.notif.open, bellVisible150: sT4.bellVisible, open150: sT4.notif.open });

// 150px（tier3）でアカウントメニューを開く → 幅 w-48（12rem＝210px）を保ったまま左辺は余白へ clamp（幅が画面より広い故、右辺は画面外）
const user150 = (await snap()).user;
await realClick(user150.left + user150.w / 2, user150.top + user150.h / 2);
const sT5 = await snap();
const u150 = sT5.userMenu;
check('tier3（150px）のアカウントメニューは開け、すき間 = html font-size の 0.5 分・左辺は余白へ clamp・幅は 12rem',
  u150.open && Math.abs(u150.gap - sT5.pad) < 0.2 && Math.abs(u150.left - sT5.pad) < 0.2 && Math.abs(u150.w - sT5.pad * 24) < 1.5,
  { left: u150.left, right: u150.right, w: u150.w, innerW: sT5.innerW, pad: sT5.pad, gap: u150.gap });

// 385px（tier0・ベル枠も出る）でアカウントメニューを開く → rect は viewport 内に収まる
await page.setViewport({ width: 385, height: 760 });
await sleep(350);
await page.evaluate(() => document.getElementById('user-dropdown-menu').classList.add('hidden'));
const user385 = (await snap()).user;
await realClick(user385.left + user385.w / 2, user385.top + user385.h / 2);
const sN385 = await snap();
const u385 = sN385.userMenu;
check('385px のアカウントメニューは開け、rect は viewport 内に収まる（左辺は余白、右辺 clamp）',
  u385.open && u385.inViewport && u385.left >= sN385.pad - 0.2 && u385.right <= sN385.innerW - sN385.pad + 0.2,
  { left: u385.left, right: u385.right, innerW: sN385.innerW, pad: sN385.pad, w: u385.w });
check('385px のアカウントメニューはすき間 = html font-size の 0.5 分で本体コンテンツと重なる',
  Math.abs(u385.gap - sN385.pad) < 0.2 && u385.overlapsMain, { gap: u385.gap, pad: sN385.pad, mainTop: sN385.main.top });
const paintU385 = await paintOf(u385.samples, u385.bg);
check('385px のアカウントメニュー余白4点のピクセルがパネル背景色（本体コンテンツより手前に描画）', paintU385.matched === 4,
  { want: paintU385.want, pixels: paintU385.pixels.map((p) => (p ? p.join(',') : null)) });


// スクロールしてもアンカー枠はヘッダー（fixed 相当の sticky）に付く＝ドロップダウンはアンカー枠の直下に留まる
await page.evaluate(() => document.querySelector('#app-body main').scrollTo(0, 400));
await sleep(250);
const s13 = await snap();
check('main をスクロールしてもアカウントメニューはアンカー枠の直下（すき間は html font-size の 0.5 分）',
  s13.userMenu.open && Math.abs(s13.userMenu.gap - s13.pad) < 0.2, { gap: s13.userMenu.gap, pad: s13.pad, mainTop: s13.main.top });

// スクリーンショット（scripts/output は gitignore 対象）
await page.evaluate(() => document.querySelector('#app-body main').scrollTo(0, 0));
await page.setViewport({ width: 1280, height: 800 });
await sleep(350);
const s14 = await snap();
await realClick(s14.bell.left + s14.bell.w / 2, s14.bell.top + s14.bell.h / 2);
await sleep(350);
const outDir = path.join(ROOT, 'scripts', 'output');
fs.mkdirSync(outDir, { recursive: true });
await page.screenshot({ path: path.join(outDir, 'header-dropdown-1280.png'), captureBeyondViewport: false });
const s15 = await snap();
await page.evaluate(() => document.getElementById('notification-dropdown-menu').classList.add('hidden'));
await page.setViewport({ width: 385, height: 760 });
await sleep(350);
const s16 = await snap();
await realClick(s16.user.left + s16.user.w / 2, s16.user.top + s16.user.h / 2);
await sleep(350);
await page.screenshot({ path: path.join(outDir, 'header-dropdown-385.png'), captureBeyondViewport: false });
console.log(`スクリーンショット: scripts/output/header-dropdown-1280.png と header-dropdown-385.png`);

check('コンソール JS エラー 0', jsErrors.length === 0, jsErrors.slice(0, 3));

await browser.close();
console.log(`\n=== 結果 ===`);
if (failures.length) {
  console.log(`${failures.length} 件失敗`);
  process.exit(1);
}
console.log('全項目合格（通知・アカウントメニューは body 直下 z-70 のレイヤでアンカー枠実測の位置に描画）');

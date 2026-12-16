/**
 * テーマ設定モーダル（サイズと配色）の実ブラウザ検証
 *
 * 検証ルール（2026-12-06・v3.2.2追加10）:
 *  1. ヘッダーのアカウント名ドロップダウンの項目は「テーマ設定」（Lucide settings-2 w-4 h-4）。
 *     モーダルのタイトルも「テーマ設定」（Lucide settings-2 w-5 h-5）。旧「配色テーマ設定」は出ない。
 *  2. モーダルは2区画（DOM 順）。「サイズ」4ボタン（コンパクト 15.75px／標準 17.5px／
 *     大きめ 19.6px／拡大 21px）→「配色」24ボタン。永続説明文（p）は置かない（UI十条9）。
 *  3. サイズは html font-size のプリセット（readability.css §1）が唯一の伸縮点（rem 基準の
 *     余白・アイコン・カード・ボタン・h2 が一起に伸縮）。標準 = 17.5px（UI十条の寸法は標準で実測）。
 *     px 直書きの锚（収納サイドバー 67.25px・未読バッヂ・共有リンク見出し 17.5px・未読メール行 74px・
 *     未読マーカ 14px）は CSS 変数 --size-scale と同一係数で伸縮する（calc(px * var(--size-scale))）。
 *     main の左余白は calc(67.25px×係数 + 1.5rem)＝収納バー幅＋右余白と同じ 1.5rem なので
 *     左の見た目の隙間が右余白と一致（左右均等）し、コンパクトでもコンテンツはバーに重ならない。
 *  4. 選択は自動保存（localStorage is_system_size_preference_v1・is_system_theme_preference_v251）。
 *     ページ読み込み時（initThemeManager）に保存値を適用し、リロード後も効く。
 *     サイズを変えても配色はそのまま、配色を変えてもサイズはそのまま。
 *  5. 閉じる（右上 X・フッター「閉じる」・背景クリック・ESC）が効く。選択でモーダルが閉じトーストが出る。
 *  6. サイズボタンは配色ボタンと同じ面板（bg-card・border-main・角丸 0.75rem）で実クリックが効く。
 *
 * 実行: node scripts/test-ui-theme-size.mjs  （ISSystem サーバーが必要・npm start）
 *  options: UI_BASE=https://127.0.0.1:3443 UI_USER=T2026001 UI_PASS=password123 CHROME_PATH=...
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const USER = process.env.UI_USER || 'T2026001';
const PASS = process.env.UI_PASS || 'password123';
const VIEWPORT = { width: 1280, height: 900 };
const SIZE_KEY = 'is_system_size_preference_v1';
const THEME_KEY = 'is_system_theme_preference_v251';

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

const failures = [];
const check = (name, ok, detail = null) => {
  if (!ok) failures.push(name);
  console.log(`  ${ok ? 'PASS' : 'FAIL'} - ${name}${detail !== null ? ` -> ${JSON.stringify(detail)}` : ''}`);
};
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
// 許容込み比較（px の丸め・subpixel 実測对应）
const near = (v, target, tol = 0.6) => Math.abs(v - target) <= tol;

const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: 'new',
  ignoreHTTPSErrors: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors']
});
const page = await browser.newPage();
const jsErrors = [];
page.on('pageerror', (e) => { jsErrors.push(e.message); console.log(`  [page js error] ${e.message}`); });

await page.setViewport(VIEWPORT);
await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });

/** ログイン（既存セッションがあればそのまま）→ アプリ（サイドバー）が出るのを待つ */
const login = async () => {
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
};
await login();

/** 前実行の残存トーストを消す（実クリックを吸わないため） */
const clearToasts = () =>
  page.evaluate(() => {
    const c = document.querySelector('#toast-container');
    if (c) c.style.pointerEvents = 'none';
    document.querySelectorAll('#toast-container .toast').forEach((t) => t.remove());
  });

/** アカウント名ドロップダウンを開いて「テーマ設定」を押す（モーダルが開く） */
const openThemeModal = async () => {
  await page.click('#user-menu-btn');
  await sleep(200);
  await page.click('#menu-theme-btn');
  await sleep(350);
};

/** モーダルが閉じるのを待つ */
const modalClosed = () =>
  page.evaluate(() => document.getElementById('theme-modal').classList.contains('hidden'));

/** 画面下部のトースト文言（最新のみ） */
const toastTexts = () =>
  page.evaluate(() => [...document.querySelectorAll('#toast-container .toast')]
    .map((t) => t.textContent.replace(/\s+/g, ' ').trim()));

/** px 直書きの锚（news-link-card__title・dash-news-unread-marker・dash-mail-item）を
 *  非表示 probe で computed style 実測（データ有無に依存しない） */
const probeCss = () =>
  page.evaluate(() => {
    const mk = (cls) => {
      const d = document.createElement('div');
      d.className = cls;
      d.style.position = 'absolute';
      d.style.left = '-9999px';
      d.style.top = '0';
      document.body.appendChild(d);
      return d;
    };
    const pTitle = mk('news-link-card__title');
    const pMarker = mk('dash-news-unread-marker');
    const pMail = mk('dash-mail-item');
    const out = {
      newsTitleFs: parseFloat(getComputedStyle(pTitle).fontSize),
      markerFs: parseFloat(getComputedStyle(pMarker).fontSize),
      mailItemH: parseFloat(getComputedStyle(pMail).height)
    };
    [pTitle, pMarker, pMail].forEach((d) => d.remove());
    return {
      newsTitleFs: Math.round(out.newsTitleFs * 100) / 100,
      markerFs: Math.round(out.markerFs * 100) / 100,
      mailItemH: Math.round(out.mailItemH * 100) / 100
    };
  });

/** アプリ全体の寸法スナップショット（html font-size・scale・锚・追従余白） */
const geometry = () =>
  page.evaluate(() => {
    const htmlEl = document.documentElement;
    const r2 = (v) => Math.round(v * 100) / 100;
    const fs = parseFloat(getComputedStyle(htmlEl).fontSize);
    const sidebar = document.querySelector('.app-sidebar');
    const mainEl = document.querySelector('#app-body main');
    const headerEl = document.querySelector('.app-header');
    const h2 = document.querySelector('#view-dashboard h2');
    const sizeBtn = document.querySelector('#size-modal-grid .size-select-btn');
    if (!sidebar || !mainEl || !headerEl) {
      return { missing: 'sidebar=' + !!sidebar + ' main=' + !!mainEl + ' header=' + !!headerEl };
    }
    const sbR = sidebar.getBoundingClientRect();
    const btnR = sizeBtn ? sizeBtn.getBoundingClientRect() : null;
    return {
      rootFs: r2(fs),
      scale: getComputedStyle(htmlEl).getPropertyValue('--size-scale').trim(),
      sizeClass: [...htmlEl.classList].filter((c) => c.startsWith('ui-size-')).join(''),
      dataUiSize: htmlEl.dataset.uiSize || null,
      themeClass: [...htmlEl.classList].filter((c) => c.startsWith('theme-')).join(''),
      storedSize: localStorage.getItem('is_system_size_preference_v1'),
      storedTheme: localStorage.getItem('is_system_theme_preference_v251'),
      sidebarW: r2(sbR.width),
      sidebarRight: r2(sbR.right),
      mainPadLeft: r2(parseFloat(getComputedStyle(mainEl).paddingLeft)),
      headerH: r2(headerEl.getBoundingClientRect().height),
      h2Fs: h2 ? r2(parseFloat(getComputedStyle(h2).fontSize)) : null,
      sizeGridVisible: sizeBtn ? (btnR.top >= 0 && btnR.bottom <= innerHeight) : false,
      sizeGridX: btnR ? r2(btnR.left) : null,
      sizeGridY: btnR ? r2(btnR.top) : null
    };
  });

/** rem 基準の寸法（サイドバータイル svg）とコンテンツ左端（#view-dashboard）の実測 */
const extras = () =>
  page.evaluate(() => {
    const r2 = (v) => Math.round(v * 100) / 100;
    const svg = document.querySelector('.app-sidebar .nav-item svg');
    const dash = document.querySelector('#view-dashboard');
    const sb = document.querySelector('.app-sidebar');
    return {
      tileW: svg ? r2(svg.getBoundingClientRect().width) : null,
      dashLeft: dash ? r2(dash.getBoundingClientRect().left) : null,
      sidebarRight: r2(sb.getBoundingClientRect().right)
    };
  });

/** モーダルの構造（タイトル・区画の DOM 順・ラベル・説明文の有無） */
const modalStructure = () =>
  page.evaluate(() => {
    const menu = document.getElementById('menu-theme-btn');
    const modal = document.getElementById('theme-modal');
    const body = modal.querySelector('.modal-body');
    return {
      menuLabel: menu.textContent.replace(/\s+/g, ' ').trim(),
      menuIcon: !!menu.querySelector('svg.lucide-settings-2'),
      title: modal.querySelector('.modal-title')?.textContent.replace(/\s+/g, ' ').trim() || null,
      titleIcon: !!modal.querySelector('.modal-title svg.lucide-settings-2'),
      sectionHeads: [...body.querySelectorAll('h4')].map((h) => h.textContent.replace(/\s+/g, ' ').trim()),
      childOrder: [...body.children].map((n) => `${n.tagName}${n.id ? '#' + n.id : ''}`),
      hasP: !!body.querySelector('p'),
      hasShitei: body.textContent.includes('してください'),
      iconsRendered: modal.querySelectorAll('svg[class*="lucide-"]').length,
      sizeGridBottom: Math.round(document.getElementById('size-modal-grid').getBoundingClientRect().bottom * 100) / 100,
      themeGridTop: Math.round(document.getElementById('theme-modal-grid').getBoundingClientRect().top * 100) / 100,
      open: !modal.classList.contains('hidden')
    };
  });

/** サイズグリッドの状態と面板スタイル（配色ボタンと同一）・配色グリッド件数 */
const gridState = () =>
  page.evaluate(() => {
    const btns = [...document.querySelectorAll('#size-modal-grid .size-select-btn')];
    const tbtns = [...document.querySelectorAll('#theme-modal-grid .theme-select-btn')];
    const cs = btns[0] ? getComputedStyle(btns[0]) : null;
    const fs = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return {
      n: btns.length,
      ids: btns.map((b) => b.getAttribute('data-size-set')),
      labels: btns.map((b) => b.textContent.replace(/\s+/g, ' ').trim()),
      pressed: btns.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('data-size-set')),
      themeN: tbtns.length,
      themePressed: tbtns.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('data-theme-set')),
      radius: cs ? Math.round(parseFloat(cs.borderRadius) * 100) / 100 : null,
      borderW: cs ? Math.round(parseFloat(cs.borderTopWidth) * 100) / 100 : null,
      borderStyle: cs ? cs.borderTopStyle : null,
      radiusRatio: cs ? Math.round((parseFloat(cs.borderRadius) / fs) * 100) / 100 : null,
      rootFs: Math.round(fs * 100) / 100
    };
  });

// ── 1. 既定（標準）の寸法とラベル ─────────────────────────────
console.log('Theme modal size: standard default');
await clearToasts();
const g0 = await geometry();
const p0 = await probeCss();
const e0 = await extras();
check('標準（既定）: html font-size 17.5px・--size-scale 1・クラス ui-size-standard・data-ui-size standard',
  g0.rootFs === 17.5 && g0.scale === '1' && g0.sizeClass === 'ui-size-standard' && g0.dataUiSize === 'standard', g0);
check('標準（既定）: px 锚は UI十条の実測寸法（収納バー 67.25px・共有リンク見出し 17.5px・未読マーカ 14px・未読メール行 74px・main 左余白 93.5px・ヘッダー h-16 70px・h2 31.5px＝1.8rem・タイル svg 26.25px＝1.5rem）',
  near(g0.sidebarW, 67.25) && near(p0.newsTitleFs, 17.5) && near(p0.markerFs, 14) && near(p0.mailItemH, 74) &&
  near(g0.mainPadLeft, 93.5) && near(g0.headerH, 4 * g0.rootFs, 1.5) && near(g0.h2Fs, 1.8 * g0.rootFs, 1) &&
  near(e0.tileW, 1.5 * g0.rootFs, 1),
  { ...g0, ...p0, ...e0 });
check('標準（既定）: コンテンツ左端（main の padding-left 93.5px）は収納バー右端（67.25px）より右（重ならない・左の隙間 26.25px＝右余白と均等）',
  e0.dashLeft >= e0.sidebarRight - 0.5 && near(e0.dashLeft, g0.mainPadLeft, 1),
  { dashLeft: e0.dashLeft, sidebarRight: e0.sidebarRight, mainPadLeft: g0.mainPadLeft });

// ── 2. ラベル・区画の DOM 順・説明文なし（UI十条9） ──────────
await openThemeModal();
const s = await modalStructure();
const legacy = await page.evaluate(() => document.body.textContent.includes('配色テーマ設定'));
check('ドロップダウン項目は「テーマ設定」（Lucide settings-2 w-4 h-4）が描画済み、モーダルタイトルも「テーマ設定」（settings-2 w-5 h-5）',
  s.menuLabel === 'テーマ設定' && s.menuIcon && s.title === 'テーマ設定' && s.titleIcon && s.iconsRendered >= 3,
  { menuLabel: s.menuLabel, menuIcon: s.menuIcon, title: s.title, titleIcon: s.titleIcon, iconsRendered: s.iconsRendered });
check('UI に旧「配色テーマ設定」の語は残らない（ヘッダー・モーダル）', !legacy && s.open, { legacy, open: s.open });
check('モーダルは2区画のDOM順「サイズ」→「配色」（見出しはサイズ・配色、size grid 下端 < theme grid 上端）',
  s.childOrder.join('|') === 'H4|DIV#size-modal-grid|H4|DIV#theme-modal-grid' &&
  s.sectionHeads.join('、') === 'サイズ、配色' && s.sizeGridBottom < s.themeGridTop,
  { childOrder: s.childOrder, sectionHeads: s.sectionHeads, sizeGridBottom: s.sizeGridBottom, themeGridTop: s.themeGridTop });
check('UI十条9: モーダルに永続説明文（p）と「〜してください」文言は置かない', !s.hasP && !s.hasShitei, { hasP: s.hasP, hasShitei: s.hasShitei });

// ── 3. サイズグリッド（4ボタン・面板スタイル・配色24はそのまま） ──
const gs = await gridState();
check('サイズボタン4（コンパクト 15.75px HD 1366×768／標準 17.5px フルHD 1920×1080／大きめ 19.6px／拡大 21px）、既定 pressed は standard',
  gs.n === 4 && gs.ids.join(',') === 'compact,standard,large,xl' &&
  gs.labels[0].includes('コンパクト') && gs.labels[0].includes('15.75px') && gs.labels[0].includes('HD 1366×768') &&
  gs.labels[1].includes('標準') && gs.labels[1].includes('17.5px') && gs.labels[1].includes('フルHD 1920×1080') &&
  gs.labels[2].includes('大きめ') && gs.labels[2].includes('19.6px') &&
  gs.labels[3].includes('拡大') && gs.labels[3].includes('21px') &&
  gs.pressed.join(',') === 'standard',
  { ids: gs.ids, labels: gs.labels, pressed: gs.pressed });
check('配色ボタン24はそのまま（現行テーマ 1件 pressed）', gs.themeN === 24 && gs.themePressed.length === 1,
  { themeN: gs.themeN, themePressed: gs.themePressed });
check('サイズボタン面板は配色ボタンと同じ（角丸 0.75rem・border-main 2px solid・bg-card）',
  gs.radiusRatio === 0.75 && gs.borderW === 2 && gs.borderStyle === 'solid',
  { radiusRatio: gs.radiusRatio, borderW: gs.borderW, borderStyle: gs.borderStyle });

// ── 4. コンパクト（0.9 倍）へ切り替え ───────────────────────
await page.click('#size-modal-grid [data-size-set="compact"]');
await sleep(450);
const closed1 = await modalClosed();
const t1 = await toastTexts();
const g1 = await geometry();
const p1 = await probeCss();
const e1 = await extras();
check('コンパクト選択でモーダルが閉じ、トースト「サイズを「コンパクト」に切り替えました」',
  closed1 && t1.some((t) => t.includes('サイズを「コンパクト」に切り替えました')), { closed1, t1 });
check('コンパクト: html font-size 15.75px・--size-scale 0.9・クラス ui-size-compact・localStorage is_system_size_preference_v1=compact',
  g1.rootFs === 15.75 && g1.scale === '0.9' && g1.sizeClass === 'ui-size-compact' && g1.dataUiSize === 'compact' && g1.storedSize === 'compact', g1);
check('コンパクト: px 锚は 0.9 倍（収納バー 60.525px・共有リンク見出し 15.75px・未読マーカ 12.6px・未読メール行 66.6px・ヘッダー 63px・h2 28.35px・タイル svg 23.625px）',
  near(g1.sidebarW, 60.525) && near(p1.newsTitleFs, 15.75) && near(p1.markerFs, 12.6) && near(p1.mailItemH, 66.6) &&
  near(g1.headerH, 4 * 15.75, 1.5) && near(g1.h2Fs, 1.8 * 15.75, 1) && near(e1.tileW, 1.5 * 15.75, 1),
  { sidebarW: g1.sidebarW, newsTitleFs: p1.newsTitleFs, markerFs: p1.markerFs, mailItemH: p1.mailItemH, headerH: g1.headerH, h2Fs: g1.h2Fs, tileW: e1.tileW });
check('コンパクト: main 左余白は calc(67.25px×0.9 + 1.5rem)=84.15px（左の隙間 23.625px＝右余白と均等）でコンテンツ左端は収納バー右端（60.525px）より右（重ならない）',
  near(g1.mainPadLeft, 84.15) && e1.dashLeft >= e1.sidebarRight - 0.5,
  { mainPadLeft: g1.mainPadLeft, dashLeft: e1.dashLeft, sidebarRight: e1.sidebarRight });

// ── 5. 再表示で pressed が残り、リロード後も設定が効く ───────
await openThemeModal();
const gs1 = await gridState();
check('コンパクト再表示: サイズ pressed=compact、配色 pressed は現行テーマのまま（自動保存）',
  gs1.pressed.join(',') === 'compact' && gs1.themePressed.length === 1, { pressed: gs1.pressed, themePressed: gs1.themePressed });
await page.reload({ waitUntil: 'networkidle2' });
await login();
await clearToasts();
const g2 = await geometry();
check('リロード後もサイズ設定が効く（font-size 15.75px・ui-size-compact・data-ui-size compact・localStorage compact）',
  g2.rootFs === 15.75 && g2.sizeClass === 'ui-size-compact' && g2.dataUiSize === 'compact' && g2.storedSize === 'compact', g2);

// ── 6. 配色を変えてもサイズはそのまま（2区画が独立） ─────────
await openThemeModal();
await page.click('#theme-modal-grid [data-theme-set="dark-navy"]');
await sleep(450);
const g3 = await geometry();
const t3 = await toastTexts();
const closed3 = await modalClosed();
check('配色を変えてもサイズはそのまま（ダーク：ネイビー適用・font-size 15.75px・ui-size-compact・localStorage 両方保存・トースト）',
  g3.themeClass === 'theme-dark-navy' && g3.rootFs === 15.75 && g3.sizeClass === 'ui-size-compact' &&
  g3.storedTheme === 'dark-navy' && g3.storedSize === 'compact' && closed3 &&
  t3.some((t) => t.includes('テーマを「ダーク：ネイビー」に切り替えました')),
  { themeClass: g3.themeClass, rootFs: g3.rootFs, storedTheme: g3.storedTheme, closed3 });
await openThemeModal();
const gs3 = await gridState();
check('配色変更後も両区画の pressed が正しい（size compact・theme dark-navy）',
  gs3.pressed.join(',') === 'compact' && gs3.themePressed.join(',') === 'dark-navy',
  { pressed: gs3.pressed, themePressed: gs3.themePressed });

// ── 7. 閉じる（X・フッター・背景・ESC） ─────────────────────
await page.click('#theme-modal .modal-close-x');
await sleep(300);
check('右上 X で閉じる', await modalClosed());

await openThemeModal();
await page.click('#theme-modal .modal-footer .modal-close');
await sleep(300);
check('フッター「閉じる」で閉じる', await modalClosed());

await openThemeModal();
await page.keyboard.press('Escape');
await sleep(300);
check('ESC で閉じる', await modalClosed());

await openThemeModal();
const bg = await page.evaluate(() => {
  const r = document.querySelector('#theme-modal .modal-card').getBoundingClientRect();
  return { x: Math.round(r.x + r.width + 40), y: Math.round(innerHeight / 2) };
});
await page.mouse.click(bg.x, bg.y);
await sleep(300);
check('背景クリックで閉じる', await modalClosed(), { bg });

// ── 8. 拡大（1.2 倍）→ 標準へ戻す（UI条寸法が戻る） ─────────
await openThemeModal();
const hit = await page.evaluate(() => {
  const b = document.querySelector('#size-modal-grid [data-size-set="xl"]');
  const r = b.getBoundingClientRect();
  const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return {
    hitSizeBtn: !!el && el.closest('#size-modal-grid .size-select-btn') === b,
    inViewport: r.top >= 0 && r.bottom <= innerHeight
  };
});
await page.click('#size-modal-grid [data-size-set="xl"]');
await sleep(450);
const g4 = await geometry();
const p4 = await probeCss();
check('拡大 1.2 倍（実クリックが効く）: font-size 21px・scale 1.2・収納バー 80.7px・未読マーカ 16.8px・main 左余白 112.2px',
  hit.hitSizeBtn && hit.inViewport && g4.rootFs === 21 && g4.scale === '1.2' &&
  near(g4.sidebarW, 80.7) && near(p4.markerFs, 16.8) && near(g4.mainPadLeft, 67.25 * 1.2 + 1.5 * 21, 1),
  { hit, rootFs: g4.rootFs, sidebarW: g4.sidebarW, markerFs: p4.markerFs, mainPadLeft: g4.mainPadLeft });

await openThemeModal();
await page.click('#size-modal-grid [data-size-set="standard"]');
await sleep(450);
const g5 = await geometry();
const p5 = await probeCss();
const e5 = await extras();
check('標準へ戻すと UI十条の寸法が戻る（font-size 17.5px・scale 1・収納バー 67.25px・main 左余白 93.5px・未読メール行 74px・ヘッダー 70px）',
  g5.rootFs === 17.5 && g5.scale === '1' && g5.storedSize === 'standard' &&
  near(g5.sidebarW, 67.25) && near(g5.mainPadLeft, 93.5) && near(p5.mailItemH, 74) &&
  near(g5.headerH, 4 * 17.5, 1.5) && e5.dashLeft >= e5.sidebarRight - 0.5,
  { rootFs: g5.rootFs, sidebarW: g5.sidebarW, mainPadLeft: g5.mainPadLeft, mailItemH: p5.mailItemH, headerH: g5.headerH });

// ── 9. 残存トースト・ページ JS エラー ──────────────────────
check('ページ JS エラーは出ない', jsErrors.length === 0, jsErrors);

await browser.close();
console.log('');
if (failures.length) {
  console.log(`THEME SIZE UI CHECK FAILED (${failures.length}):`);
  failures.forEach((f) => console.log(`  - ${f}`));
  process.exit(1);
}
console.log('THEME SIZE UI CHECK OK');




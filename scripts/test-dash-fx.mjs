/**
 * ダッシュボード労いカード（粒子アニメーション）と年休等・出張モーダルの回帰テスト
 *
 * 検証項目:
 *  1. ソース静的検証: 粒子の落下・上昇距離はカード高さを実測した --fx-drop に比例、計測 + ResizeObserver、
 *     「記入する」ボタン (dash-btn-absence) は撤廃済み、1分毎の再描画 (renderDashGreeting() は引数なし)、
 *     瞬き系は粒子ごとに inline の top を 4% + i*7% + 0〜5% の帯で振る（CSS top:8% はフォールバック）
 *  2. 開発・QA 用プレビューパネル (#dash-fx-dev-panel・fxp-* コントロール) は撤廃済み（2026-12-14）。
 *     ソース静的検査と DOM に面板が存在しない実測で確認する
 *  3. --fx-drop は労いカードの高さ以上（粒子はカード底・上端まで届く）
 *  4. 幅 390px で横スクロールが出ない
 *  5. 「記入する」ボタンは画面に存在せず、区分別人数タイルのクリックと Enter で登録・確認モーダルが開く
 *     (bindAbsenceTile は件数非依存＝件数ゲート無し。0名表示のタイルでもクリックで開く)
 *  6. 年休等・出張モーダルは 赤・黄色の人数枠を持たず（件数ラベルだけ）、フィルタ行→登録一覧→記入フォームの順で
 *     最上部に並ぶ。記入欄は 対象日・期間（全日08:30〜17:00/半日（午前）08:30〜13:00/半日（午後）13:00〜17:00/個別入力）・
 *     開始・終了・区分・対象教員。プリセット選択は始終時刻へ自動反映し、プリセット外は 個別入力 へ戻る。
 *     一覧カードは 区分・対象日(曜日)・期間ラベル＋始終時刻を出す（理由は出さない）。
 *     「再読み込み」ボタンは撤廃済み（フィルタ行は フィルタ3ボタン＋件数ラベルだけ、refresh-cw 0件。
 *     最新化は モーダル開店時・自操作直後・socket 通知で行う＝UI十条第3条）
 * 実行: npm run test:ui:fx  （ISSystem サーバーが必要 UI_BASE / UI_USER / UI_PASS）
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.NODE_EXTRA_CA_CERTS ||= path.join(ROOT, 'certs', 'issystem-ca.crt');
const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const USER = process.env.UI_USER || 'T2026001';
const PASS = process.env.UI_PASS || 'password123';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
const check = (name, ok, detail = null) => {
  if (!ok) failures.push(name);
  console.log(`  ${ok ? 'PASS' : 'FAIL'} - ${name}${detail !== null ? ` -> ${JSON.stringify(detail)}` : ''}`);
};

// ---- 1. ソース静的検証 ----
const dashSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'modules', 'dashboard.module.js'), 'utf8');
const absSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'modules', 'absence.module.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(ROOT, 'public', 'css', 'components.css'), 'utf8');

// bindAbsenceTile は件数ゲートを持たない（0名でもタイルクリックが効く）。バインド関数だけを切り出す
const bindBlock = absSrc.slice(
  absSrc.indexOf('const bindAbsenceTile'),
  absSrc.indexOf("bindAbsenceTile('dash-absence-leave-tile'")
);

check('落下・上昇距離はカード高さ実測の --fx-drop に比例（固定 150px は無い）',
  cssSrc.includes('var(--fx-drop, 160px)')
  && !cssSrc.includes('translate(26px, 150px)')
  && /100%\s*\{\s*transform:\s*translate\(26px,\s*var\(--fx-drop/.test(cssSrc)
  && /translate\(-22px,\s*calc\(var\(--fx-drop,\s*160px\)\s*\*\s*-1\)/.test(cssSrc), null);
check('レイヤー高さを計測して --fx-drop を設定し ResizeObserver で再計算する',
  dashSrc.includes('setDashFxDrop(layer)') && dashSrc.includes('new ResizeObserver('), null);
check('「記入する」ボタン (dash-btn-absence) はソースから撤廃済み',
  !dashSrc.includes('dash-btn-absence') && !absSrc.includes('dash-btn-absence') && !cssSrc.includes('#dash-btn-absence'), null);
check('人数タイルのクリックは件数に依存しない（bindAbsenceTile に件数ゲート・disabled が無く open を常時結ぶ）',
  bindBlock.length > 40 && bindBlock.includes("tile.addEventListener('click', open)")
  && !bindBlock.includes('disabled') && !/\bcount\b/i.test(bindBlock) && !/> 0/.test(bindBlock),
  { len: bindBlock.length });
check('1分毎の再描画 (renderDashGreeting() は引数なし)',
  /setInterval\(\s*\(\)\s*=>\s*\{\s*renderDashGreeting\(\);/.test(dashSrc), null);

check('開発・QA 用プレビューパネルは撤廃済み（ソースに fxp-* コントロール・#dash-fx-dev-panel・fxDevPreview が無い）',
  !dashSrc.includes('fxp-') && !dashSrc.includes('dash-fx-dev') && !dashSrc.includes('fxDevPreview')
  && !cssSrc.includes('#dash-fx-dev-panel') && !cssSrc.includes('#fxp-swatches'), null);

// 梅雨は専用 keyframes を使う（傾き角は var(--fx-tilt) で全 keyframe 同一＝回転なし、落下距離は --fx-drop）
const rainKf = (cssSrc.match(/@keyframes dash-fx-rain \{[\s\S]*?\n\}/) || [''])[0];
check('梅雨の keyframes は傾き var(--fx-tilt) 固定・角度変化なし・下に --fx-drop まで単調（粒子ごとに 14〜24deg を JS が振る）',
  dashSrc.includes("rain:      { motion: 'rain', tilt: [14, 24]")
  && /\.dash-fx-layer\.fx-rain \.dash-fx \{ animation-name: dash-fx-rain; \}/.test(cssSrc)
  && rainKf.length > 60
  && (rainKf.match(/rotate\(/g) || []).length === (rainKf.match(/rotate\(var\(--fx-tilt/g) || []).length
  && /100% \{ transform: translate\(9px, var\(--fx-drop/.test(rainKf)
  && dashSrc.includes('--fx-tilt:${tilt}deg'), { rainKfLen: rainKf.length });

// 瞬き系は粒子ごとに inline の top を帯（4% + i*7% + 0〜5%）で振る（CSS の top:8% はフォールバック）
check('瞬き系は粒子ごとに inline の top を 4% + i*7% + 0〜5% の帯で振る（CSS top:8% はフォールバック）',
  dashSrc.includes('4 + i * 7 + rnd() * 5') && dashSrc.includes('top:${y.toFixed(1)}%') &&
  /\.dash-fx-layer\.fx-twinkle \.dash-fx \{\s*top: 8%;/.test(cssSrc), null);

// 瞬き系の帯（72% + 絵文字最大26px*scale1.12 + translateY(10px)）が枠内に収まる最小高さを局所锚で保証する
// （上段グリッドの隣カードが薄いと労いカードが 105px まで縮み、72% の粒子が枠下端を越えた）
check('労いカードの粒子枠は最小高さ锚 min-height calc(160px * var(--size-scale, 1))（局所锚・UI条第9条）',
  /\.dash-fx-card \{[\s\S]*?min-height: calc\(160px \* var\(--size-scale, 1\)\);/.test(cssSrc), null);

// ---- ブラウザ起動とログイン ----
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new', ignoreHTTPSErrors: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'],
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.log(`  [page js error] ${e.message}`));

await page.setViewport({ width: 1280, height: 900 });
await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
await page.type('#login-userid', USER);
await page.type('#login-password', PASS);
await page.evaluate(() => window.handleLoginClick());
await page.waitForSelector('#app-container:not(.hidden)', { timeout: 10000 });
await sleep(1500);
await page.evaluate(() => document.querySelector('.app-sidebar .nav-item[data-tab="dashboard"]').click());
await sleep(900);

// ダッシュボードの校内行事カード見出しの表記（「今日の」ではなく「本日の」）
const dashHeader = await page.evaluate(() => {
  const heads = [...document.querySelectorAll('#view-dashboard h3')].map((e) => e.textContent.replace(/\s+/g, ' ').trim());
  return { scheduleHead: heads.find((t) => t.includes('校内行事')) || null, heads };
});
check('校内行事カードの見出しは「本日の校内行事」（「今日の」表記は出ない）',
  dashHeader.scheduleHead === '本日の校内行事' && !dashHeader.heads.some((t) => t.includes('今日の')),
  dashHeader.scheduleHead);

// ---- 2. プレビューパネルは撤廃済み（2026-12-14） ----
const panelGone = await page.evaluate(() => ({
  panel: !!document.getElementById('dash-fx-dev-panel'),
  fxpControls: document.querySelectorAll('[id^="fxp-"]').length,
}));
check('プレビューパネルは撤廃済み（DOM に #dash-fx-dev-panel が無く fxp-* コントロールは0個）',
  !panelGone.panel && panelGone.fxpControls === 0, panelGone);

// ---- 3. 粒子レイヤーと --fx-drop の状態（運用ではテーマは日時自動） ----
const fxState = () => page.evaluate(() => {
  const layer = document.getElementById('dash-fx-layer');
  return {
    theme: layer.dataset.fxTheme,
    cls: layer.className,
    particles: layer.querySelectorAll('.dash-fx').length,
    drop: parseFloat(getComputedStyle(layer).getPropertyValue('--fx-drop')),
    h: layer.offsetHeight,
  };
});

// 労いカードの粒子は実日時テーマで 10 個描画され、--fx-drop はカード高さ以上（カード底まで届く）
const liveState = await fxState();
check('粒子は実日時テーマで 10 個描画される', liveState.particles === 10 && liveState.cls.includes('dash-fx-layer'), liveState);

check('粒子の落下・上昇距離 (--fx-drop) は労いカードの高さ以上（カード底まで届く）',
  liveState.h > 0 && liveState.drop >= liveState.h && liveState.drop <= liveState.h + 60,
  { h: liveState.h, drop: liveState.drop });

// ---- 4. 幅 390px ----
await page.setViewport({ width: 390, height: 800 });
await sleep(700);
const mobile = await page.evaluate(() => ({
  overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
}));
check('幅 390px でダッシュボードに横スクロールが出ない', !mobile.overflowX, mobile);

// ---- 5. 「記入する」ボタンは無く、人数タイルからモーダルを開ける ----
const absenceInfo = await page.evaluate(() => {
  const leave = document.getElementById('dash-absence-leave-tile');
  const trip = document.getElementById('dash-absence-trip-tile');
  return {
    absenceBtn: !!document.getElementById('dash-btn-absence'),
    leaveRole: leave?.getAttribute('role'),
    leaveTitle: leave?.getAttribute('title'),
    tripTitle: trip?.getAttribute('title'),
    tileText: (leave?.textContent || '').replace(/\s+/g, ' ').trim(),
    modalExists: !!document.getElementById('absence-modal'),
    formExists: !!document.getElementById('absence-form'),
  };
});
check('年休等・出張の「記入する」ボタンは画面に存在しない', !absenceInfo.absenceBtn, absenceInfo);
check('区分別人数タイルは role=button と「記入フォームを開く」旨の title を持ち件数ラベル（n名）を表示',
  absenceInfo.leaveRole === 'button' && !!absenceInfo.leaveTitle?.includes('記入フォーム')
  && !!absenceInfo.tripTitle?.includes('記入フォーム') && /\d+名/.test(absenceInfo.tileText), absenceInfo);

await page.evaluate(() => document.getElementById('dash-absence-leave-tile').dispatchEvent(new MouseEvent('click', { bubbles: true })));
await sleep(700);
const openedAbs = await page.evaluate(() => ({
  open: !document.getElementById('absence-modal').classList.contains('hidden'),
  activeFilter: [...document.querySelectorAll('.absence-filter-btn')]
    .filter((b) => b.classList.contains('text-accent-strong')).map((b) => b.dataset.absenceFilter),
  hasUserSelect: !!document.getElementById('absence-user-select'),
  hasTypeSelect: !!document.getElementById('absence-type-select'),
}));
check('年休等タイルのクリックで登録・確認モーダルが開き年休等フィルタが効く',
  openedAbs.open && openedAbs.activeFilter.length === 1 && openedAbs.activeFilter[0] === 'LEAVE'
  && openedAbs.hasUserSelect && openedAbs.hasTypeSelect, openedAbs);
await page.click('#absence-modal .modal-close-x');
await sleep(400);

// 0名表示のタイルでもクリックでモーダルが開く（bindAbsenceTile は件数を見ない）
// openAbsenceModal → loadAbsenceSummary が件数を再描画するため、0名へ戻す MutationObserver を仕掛ける
await page.evaluate(() => {
  const el = document.getElementById('dash-absence-leave');
  el.textContent = '0名';
  new MutationObserver(() => { if (el.textContent !== '0名') el.textContent = '0名'; })
    .observe(el, { childList: true, characterData: true, subtree: true });
});
await page.evaluate(() => document.getElementById('dash-absence-leave-tile').dispatchEvent(new MouseEvent('click', { bubbles: true })));
await sleep(700);
const zeroOpen = await page.evaluate(() => ({
  open: !document.getElementById('absence-modal').classList.contains('hidden'),
  tileText: (document.getElementById('dash-absence-leave-tile')?.textContent || '').replace(/\s+/g, ' ').trim(),
  activeFilter: [...document.querySelectorAll('.absence-filter-btn')]
    .filter((b) => b.classList.contains('text-accent-strong')).map((b) => b.dataset.absenceFilter),
  formVisible: !!document.getElementById('absence-form')
    && document.getElementById('absence-form').offsetParent !== null,
}));
check('0名表示の年休等タイルでもクリックで登録・確認モーダルが開き記入フォームが見える',
  zeroOpen.open && zeroOpen.tileText.includes('0名') && zeroOpen.activeFilter[0] === 'LEAVE'
  && zeroOpen.formVisible, zeroOpen);
await page.click('#absence-modal .modal-close-x');
await sleep(400);

// キーボード (Enter) でもモーダルが開く（フォーカス実測＋開くまで最大4秒ポーリング。固定 sleep では描画/フォーカス復帰と競合して不安定）
await page.focus('#dash-absence-trip-tile');
await page.keyboard.press('Enter');
let byKey = null;
for (let i = 0; i < 40; i++) {
  byKey = await page.evaluate(() => ({
    open: !document.getElementById('absence-modal').classList.contains('hidden'),
    activeFilter: [...document.querySelectorAll('.absence-filter-btn')]
      .filter((b) => b.classList.contains('text-accent-strong')).map((b) => b.dataset.absenceFilter),
    focusedId: document.activeElement?.id || null
  }));
  if (byKey.open && byKey.activeFilter[0] === 'TRIP') break;
  await sleep(100);
}
check('キーボード Enter でも出張タイルからモーダルが開く（フォーカス = dash-absence-trip-tile・4秒以内に開き TRIP フィルタ）',
  byKey.open && byKey.activeFilter[0] === 'TRIP' && byKey.focusedId === 'dash-absence-trip-tile', byKey);

// ---- 6. 年休等・出張モーダル（赤・黄色の人数枠なし、フィルタ+一覧が最上部、期間 08:30〜17:00 の記入欄） ----
const modalHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
check('年休等・出張モーダルの赤・黄色の人数枠 (#absence-count-leave / #absence-count-trip) は撤廃済み',
  !modalHtml.includes('absence-count-leave') && !modalHtml.includes('absence-count-trip')
  && !absSrc.includes('absence-count-leave') && !absSrc.includes('absence-count-trip'), null);

await page.evaluate(() => document.getElementById('dash-absence-leave-tile').dispatchEvent(new MouseEvent('click', { bubbles: true })));
await sleep(700);
const modalLayout = await page.evaluate(() => {
  const body = document.querySelector('#absence-modal .modal-body');
  const top = (id) => Math.round(document.getElementById(id)?.getBoundingClientRect().top ?? -1);
  return {
    firstBodyChild: body?.firstElementChild?.id || null,
    rowTop: top('absence-filter-row'),
    listTop: top('absence-list'),
    formTop: top('absence-form'),
    countFrames: [...document.querySelectorAll('#absence-modal div, #absence-modal span')]
      .filter((el) => el.id === 'absence-count-leave' || el.id === 'absence-count-trip').length,
    note: (document.getElementById('absence-filter-note')?.textContent || '').trim(),
    formOrder: [...document.querySelectorAll('#absence-form label')].map((l) => l.htmlFor).join(','),
    periodOptions: [...(document.getElementById('absence-period-select')?.options || [])].map((o) => o.value).join(','),
    hasReasonInput: !!document.getElementById('absence-reason-input'),
  };
});
check('モーダルは フィルタ行 → 登録一覧 → 記入フォーム の順（実測 top と modal-body 最初の要素で確認）',
  modalLayout.firstBodyChild === 'absence-filter-row'
  && modalLayout.rowTop >= 0 && modalLayout.rowTop < modalLayout.listTop && modalLayout.listTop < modalLayout.formTop,
  modalLayout);
check('モーダルに赤・黄色の人数枠は無く件数ラベル（表示: n 件）だけ',
  modalLayout.countFrames === 0 && modalLayout.note.startsWith('表示: ') && modalLayout.note.includes('件'), modalLayout.note);
check('記入欄は 対象日→期間→開始→終了→区分→対象教員 の順で全入力に label.for があり理由入力は無い',
  modalLayout.formOrder === 'absence-date,absence-period-select,absence-start-time,absence-end-time,absence-type-select,absence-user-select'
  && modalLayout.periodOptions === 'FULL,AM,PM,CUSTOM' && !modalLayout.hasReasonInput, modalLayout);

const presetOut = await page.evaluate(() => {
  const period = document.getElementById('absence-period-select');
  const startInput = document.getElementById('absence-start-time');
  const endInput = document.getElementById('absence-end-time');
  const fire = (el) => el.dispatchEvent(new Event('change', { bubbles: true }));
  const out = {};
  period.value = 'AM'; fire(period);
  out.am = `${startInput.value}〜${endInput.value}`;
  period.value = 'PM'; fire(period);
  out.pm = `${startInput.value}〜${endInput.value}`;
  startInput.value = '09:15'; fire(startInput);
  endInput.value = '15:30'; fire(endInput);
  out.custom = period.value;
  period.value = 'FULL'; fire(period);
  out.full = `${startInput.value}〜${endInput.value}`;
  out.fullSelected = period.value;
  return out;
});
check('期間プリセット選択は 開始・終了時刻へ自動反映（AM 08:30〜13:00 / PM 13:00〜17:00 / FULL 08:30〜17:00）',
  presetOut.am === '08:30〜13:00' && presetOut.pm === '13:00〜17:00'
  && presetOut.full === '08:30〜17:00' && presetOut.fullSelected === 'FULL', presetOut);
check('開始・終了をプリセット外へ変えると期間セレクトは 個別入力 (CUSTOM) へ戻る',
  presetOut.custom === 'CUSTOM', presetOut);

await page.evaluate(() => {
  const all = [...document.querySelectorAll('.absence-filter-btn')].find((b) => b.dataset.absenceFilter === 'ALL');
  all?.click();
});
await sleep(400);
const cards = await page.evaluate(() => {
  const list = document.getElementById('absence-list');
  const txt = (list.textContent || '').replace(/\s+/g, ' ');
  return {
    cards: list.querySelectorAll('[data-absence-delete]').length,
    full: txt.includes('全日 08:30〜17:00'),
    pm: txt.includes('半日（午後） 13:00〜17:00'),
    am: txt.includes('半日（午前） 08:30〜13:00'),
    weekday: /\d{4}-\d{2}-\d{2} \([^)]+\)/.test(txt),
    reasonRow: txt.includes('理由:'),
    note: (document.getElementById('absence-filter-note')?.textContent || '').trim(),
  };
});
check('一覧カードは 区分・対象日(曜日)・期間ラベルと 始終時刻を出す（理由は出さない。本日のデモ3件）',
  cards.full && cards.pm && cards.am && cards.weekday && !cards.reasonRow && cards.cards === 3
  && cards.note === '表示: すべて (3 件)', cards);

// 6b. 「再読み込み」ボタンは撤廃済み（UI十条第3条＝更新・再読み込み・リロードのボタンは無い。最新化は開店時・自操作直後・socket 通知）
check('年休等・出張モーダルの「再読み込み」ボタンは HTML/JS から撤廃済み（absence-btn-refresh と「再読込」文言と再読み込みトーストゼロ）',
  !modalHtml.includes('absence-btn-refresh') && !modalHtml.includes('再読込')
  && !absSrc.includes('absence-btn-refresh')
  && !absSrc.includes("showToast('年休等・出張登録を再読み込みしました'"), null);

const filterRowFx = await page.evaluate(() => {
  const row = document.getElementById('absence-filter-row');
  const btns = [...row.querySelectorAll('button')];
  return {
    buttons: btns.length,
    filterButtons: btns.filter((b) => b.dataset.absenceFilter).length,
    refreshBtn: !!document.getElementById('absence-btn-refresh'),
    refreshIcon: row.querySelectorAll('i[data-lucide="refresh-cw"]').length,
    note: (document.getElementById('absence-filter-note')?.textContent || '').trim(),
  };
});
check('フィルタ行は フィルタ3ボタン＋件数ラベルだけ（実測 button 3件・refresh-cw アイコン 0件・再読込ボタン無し）',
  filterRowFx.buttons === 3 && filterRowFx.filterButtons === 3 && !filterRowFx.refreshBtn
  && filterRowFx.refreshIcon === 0 && filterRowFx.note === '表示: すべて (3 件)', filterRowFx);

await page.click('#absence-modal .modal-close-x');
await sleep(300);

await browser.close();

console.log(failures.length ? `\nFAIL (${failures.length}): ${failures.join(', ')}` : '\nすべての検証 passed');
process.exit(failures.length ? 1 : 0);

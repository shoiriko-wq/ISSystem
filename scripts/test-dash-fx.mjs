/**
 * ダッシュボード労いカード（粒子アニメーション）と開発・QA 用プレビューパネルの回帰テスト
 *
 * 検証項目:
 *  1. ソース静的検証: 粒子の落下・上昇距離はカード高さを実測した --fx-drop に比例、計測 + ResizeObserver、
 *     「記入する」ボタン (dash-btn-absence) は撤廃済み、1分毎の再描画はプレビュー設定を引き継ぐ、
 *     瞬き系は粒子ごとに inline の top を 4% + i*7% + 0〜5% の帯で振る（CSS top:8% はフォールバック）
 *  2. プレビューパネル #dash-fx-dev-panel は常時表示。開閉バーでコントロール部 #dash-fx-dev-body を折りたためる
 *  3. テーマセレクトと前/次ボタンで粒子レイヤーのテーマとモーションクラスが切り替わる。
 *     瞬き系（陽光・日傘・海・お正月・夜の星）の粒子は枠全体に広がり、下半分にも3個以上出る
 *  4. 静的スウォッチ #fxp-swatches は全 13 テーマ分（prefers-reduced-motion でもテーマを確認できる）
 *  5. 疑似日付・疑似時刻・時刻帯・曜日・季節・特別な日・全メッセージの選択で労いメッセージとテーマが変わる
 *     (疑似日付 2026-12-24 → サンタテーマ + クリスマスイブ文、季節=夏 → 夏文、
 *      特別な日は期間ウィンドウ 19 件がすべて出る。始業式・終業式・年末・年始・仕事始め・新年度は
 *      年度で ± 日がずれるため 3 日前後の期間ウィンドウで同じ文を表示する)
 *  6. 復帰で疑似設定がクリアされ実日時に戻る
 *  7. --fx-drop は労いカードの高さ以上（粒子はカード底・上端まで届く）
 *  8. 幅 390px で横スクロールが出ず、パネルの全コントロールに label.for と枠線がある
 *  9. 「記入する」ボタンは画面に存在せず、区分別人数タイルのクリックと Enter で登録・確認モーダルが開く
 *     (bindAbsenceTile は件数非依存＝件数ゲート無し。0名表示のタイルでもクリックで開く)
 *  10. 年休等・出張モーダルは 赤・黄色の人数枠を持たず（件数ラベルだけ）、フィルタ行→登録一覧→記入フォームの順で
 *      最上部に並ぶ。記入欄は 対象日・期間（全日08:30〜17:00/半日（午前）08:30〜13:00/半日（午後）13:00〜17:00/個別入力）・
 *      開始・終了・区分・対象教員。プリセット選択は始終時刻へ自動反映し、プリセット外は 個別入力 へ戻る。
 *      一覧カードは 区分・対象日(曜日)・期間ラベル＋始終時刻を出す（理由は出さない）。
 *      「再読み込み」ボタンは撤廃済み（フィルタ行は フィルタ3ボタン＋件数ラベルだけ、refresh-cw 0件。
 *      最新化は モーダル開店時・自操作直後・socket 通知で行う＝UI十条第3条）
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
check('1分毎の再描画はプレビュー設定を引き継ぐ (renderDashGreeting() は引数なし)',
  /setInterval\(\s*\(\)\s*=>\s*\{\s*renderDashGreeting\(\);/.test(dashSrc), null);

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

// ---- 2. パネル常時表示と開閉 ----
const panelInfo = await page.evaluate(() => {
  const panel = document.getElementById('dash-fx-dev-panel');
  const toggle = document.getElementById('dash-fx-dev-toggle');
  const body = document.getElementById('dash-fx-dev-body');
  return {
    exists: !!panel,
    panelVisible: !!panel && panel.offsetParent !== null,
    barVisible: !!toggle && toggle.offsetParent !== null,
    bodyVisible: !!body && body.offsetParent !== null,
    expanded: toggle?.getAttribute('aria-expanded'),
    note: (document.querySelector('#dash-fx-dev-panel .fxp-note')?.textContent || '').trim(),
  };
});
check('プレビューパネルは常時表示され開閉バーを持つ',
  panelInfo.exists && panelInfo.panelVisible && panelInfo.barVisible
  && panelInfo.bodyVisible && panelInfo.expanded === 'true', panelInfo);
check('パネルは開発・QA 用である旨の注記を持つ', panelInfo.note.includes('開発') && panelInfo.note.includes('運用'), panelInfo.note);

await page.click('#dash-fx-dev-toggle');
await sleep(300);
const collapsed = await page.evaluate(() => ({
  bodyHidden: document.getElementById('dash-fx-dev-body').classList.contains('hidden'),
  bodyVisible: document.getElementById('dash-fx-dev-body').offsetParent !== null,
  barVisible: document.getElementById('dash-fx-dev-toggle').offsetParent !== null,
  expanded: document.getElementById('dash-fx-dev-toggle').getAttribute('aria-expanded'),
}));
check('折りたたまれるとコントロールバーだけが残る',
  collapsed.bodyHidden && !collapsed.bodyVisible && collapsed.barVisible && collapsed.expanded === 'false', collapsed);

await page.click('#dash-fx-dev-toggle');
await sleep(300);
const reopened = await page.evaluate(() => ({
  bodyVisible: document.getElementById('dash-fx-dev-body').offsetParent !== null,
  expanded: document.getElementById('dash-fx-dev-toggle').getAttribute('aria-expanded'),
}));
check('再度開くとコントロールが戻る', reopened.bodyVisible && reopened.expanded === 'true', reopened);

// ---- 3,4. テーマ切替 ----
const setTheme = (v) => page.evaluate((val) => {
  const sel = document.getElementById('fxp-theme');
  sel.value = val;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}, v);

const fxState = () => page.evaluate(() => {
  const layer = document.getElementById('dash-fx-layer');
  return {
    theme: layer.dataset.fxTheme,
    cls: layer.className,
    particles: layer.querySelectorAll('.dash-fx').length,
    drop: parseFloat(getComputedStyle(layer).getPropertyValue('--fx-drop')),
    h: layer.offsetHeight,
    selectValue: document.getElementById('fxp-theme').value,
    swatches: document.querySelectorAll('#fxp-swatches span').length,
  };
});

const themeOrder = await page.evaluate(() => [...document.querySelectorAll('#fxp-theme option')].map((o) => o.value));
check('テーマセレクトは自動 + 全 13 テーマ', themeOrder.length === 14 && themeOrder[0] === 'auto', themeOrder);

await setTheme('santa');
await sleep(250);
const santaState = await fxState();
check('テーマセレクトで粒子テーマと上昇モーションが切り替わる',
  santaState.theme === 'santa' && santaState.cls.includes('fx-rise') && santaState.particles === 10, santaState);

await setTheme('leaves');
await sleep(250);
const leavesState = await fxState();
check('紅葉テーマは落下モーション', leavesState.theme === 'leaves' && leavesState.cls.includes('fx-fall'), leavesState);

// ---- 瞬き系（陽光・日傘・海・お正月・夜の星）は枠全体に広がる ----
// 粒子 i（0〜9）の top は 4% + i*7% + 0〜5%（4〜72%）の帯で決まる。枠内の10個・下半分の粒子・
// keyframes 50%（translateY(10px)・scale 1.12）の最下点を px と % で実測する
const twinkleMeasure = async (theme) => {
  await setTheme(theme);
  await sleep(300);
  return page.evaluate(() => {
    const layer = document.getElementById('dash-fx-layer');
    const lr = layer.getBoundingClientRect();
    const spans = [...layer.querySelectorAll('.dash-fx')];
    const rel = spans.map((s) => {
      const r = s.getBoundingClientRect();
      return { top: Math.round(r.top - lr.top), bottom: Math.round(r.bottom - lr.top), inlineTop: parseFloat(s.style.top) };
    });
    const tops = rel.map((r) => r.top);
    const dur = spans[0].getAnimations()[0].effect.getTiming().duration;
    const delay = spans[0].getAnimations()[0].effect.getTiming().delay || 0;
    const shift = ((delay % dur) + dur) % dur;
    let maxY50 = 0;
    for (const s of spans) {
      const a = s.getAnimations()[0];
      a.currentTime = shift + 0.5 * dur;
      maxY50 = Math.max(maxY50, Math.round(s.getBoundingClientRect().bottom - lr.top));
    }
    return {
      h: Math.round(lr.height),
      cls: layer.className,
      n: spans.length,
      minTop: Math.min(...tops),
      maxTop: Math.max(...tops),
      spread: Math.max(...tops) - Math.min(...tops),
      lower: rel.filter((r) => r.top > lr.height * 0.5).length,
      inside: rel.every((r) => r.top >= 0 && r.bottom <= lr.height + 1),
      topPctMin: Math.min(...rel.map((r) => r.inlineTop)),
      topPctMax: Math.max(...rel.map((r) => r.inlineTop)),
      maxY50,
    };
  });
};

for (const theme of ['sun', 'sunhat', 'ocean', 'newyear', 'star']) {
  const m = await twinkleMeasure(theme);
  check(`${theme}（瞬き系）の粒子は枠全体に広がる（top は 4〜72%、枠内に10個、上端と下端の差は枠高さの50%以上、下半分に3個以上、keyframes 50% の最下点も枠内）`,
    m.cls.includes('fx-twinkle') && m.n === 10 &&
    m.topPctMin >= 4 && m.topPctMax <= 72 &&
    m.inside && m.minTop >= m.h * 0.03 && m.maxTop <= m.h * 0.75 + 1 &&
    m.spread >= m.h * 0.5 && m.lower >= 3 && m.maxY50 <= m.h + 1,
    { h: m.h, minTop: m.minTop, maxTop: m.maxTop, spread: m.spread, lower: m.lower, topPct: [m.topPctMin, m.topPctMax], maxY50: m.maxY50, inside: m.inside });
}

check('静的スウォッチは全 13 テーマ分（prefers-reduced-motion でも確認できる）',
  santaState.swatches === 13, { swatches: santaState.swatches });

// 梅雨テーマ: 傾き固定・回転なし・下へ単調下降を deg と px で実測する
await setTheme('rain');
await sleep(250);
const rainState = await fxState();
check('梅雨テーマは降り注ぎモーション fx-rain（落下系の回転 keyframes を使わない・粒子10個）',
  rainState.theme === 'rain' && rainState.cls.includes('fx-rain') && rainState.particles === 10, rainState);

const rainMeasure = await page.evaluate(() => {
  const spans = [...document.querySelectorAll('#dash-fx-layer .dash-fx')];
  const anim = spans[0].getAnimations()[0];
  if (!anim) return { missing: true };
  const timing = anim.effect.getTiming();
  const dur = timing.duration;
  const delay = timing.delay || 0; // 負 delay。負の local time は使えないので progress が同じ正の時刻へ写す
  const shift = ((delay % dur) + dur) % dur;
  const samples = [];
  for (const p of [0.2, 0.5, 0.8]) {
    anim.currentTime = shift + p * dur;
    const raw = getComputedStyle(spans[0]).transform;
    const m = (raw === 'none' ? [] : raw.match(/[-\d.]+/g)).map(Number);
    samples.push({
      p,
      y: m.length ? Math.round(m[5]) : null,
      angle: m.length ? Math.round(Math.atan2(m[1], m[0]) * 180 / Math.PI * 10) / 10 : null,
    });
  }
  const tilts = spans.map((s) => parseFloat(s.style.getPropertyValue('--fx-tilt')));
  return {
    tiltOfSpan0: parseFloat(spans[0].style.getPropertyValue('--fx-tilt')),
    tilts,
    samples,
  };
});
check('梅雨粒子の傾きは 14〜24deg（全粒子）。角度は進行中でも変わらず 1deg 以内で一致（回転なし）',
  rainMeasure.tilts.length === 10 && rainMeasure.tilts.every((t) => t >= 14 && t <= 24) &&
  Math.abs(rainMeasure.tiltOfSpan0 - rainMeasure.samples[0].angle) <= 1 &&
  Math.abs(rainMeasure.samples[0].angle - rainMeasure.samples[1].angle) <= 1 &&
  Math.abs(rainMeasure.samples[1].angle - rainMeasure.samples[2].angle) <= 1,
  rainMeasure);
check('梅雨粒子は下へ単調に進行する（Y が 20%→50%→80% で増加。上昇しない）',
  rainMeasure.samples[0].y < rainMeasure.samples[1].y && rainMeasure.samples[1].y < rainMeasure.samples[2].y,
  rainMeasure.samples);

await setTheme('auto');
await sleep(200);
await page.click('#fxp-next');
await sleep(250);
const afterNext = await fxState();
check('次ボタンはセレクトの次のテーマへ進む',
  afterNext.selectValue === themeOrder[1] && afterNext.theme === themeOrder[1], afterNext.selectValue);
await page.click('#fxp-prev');
await sleep(250);
const afterPrev = await fxState();
check('前ボタンは自動 (日時) に戻る', afterPrev.selectValue === 'auto' && themeOrder.includes(afterPrev.theme), afterPrev.selectValue);

// ---- 5. 疑似日時とメッセージ次元 ----
const setField = (id, value) => page.evaluate((i, v) => {
  const el = document.getElementById(i);
  el.value = v;
  el.dispatchEvent(new Event('change', { bubbles: true }));
}, id, value);

const msgOf = () => page.evaluate(() => document.getElementById('dash-warm-message').textContent.replace(/\s+/g, ' ').trim());

await setField('fxp-date', '2026-12-24');
await sleep(300);
const xmasMsg = await msgOf();
const xmasState = await fxState();
check('疑似日付 2026-12-24 はサンタテーマとクリスマスイブ文になる',
  xmasState.theme === 'santa' && xmasMsg.includes('クリスマスイブ'), { theme: xmasState.theme, msg: xmasMsg });

await setField('fxp-season', 'WINTER');
await sleep(250);
const winterMsg = await msgOf();
check('季節セレクト（冬）で労いメッセージの季節文が冬の文に変わる',
  winterMsg.includes('冷え込み'), winterMsg);

await setField('fxp-season', 'SUMMER');
await sleep(250);
const summerMsg = await msgOf();
check('季節セレクト（夏）へ即時切替（文もテーマも季節連動。7 月以外では夏テーマは出ない）',
  summerMsg.includes('日差しが強まる夏') && summerMsg !== winterMsg && xmasState.theme === 'santa', summerMsg);

const slotMsgs = [];
for (const v of ['MORNING', 'NOON', 'AFTERNOON', 'EVENING', 'NIGHT']) {
  await setField('fxp-slot', v);
  await sleep(150);
  slotMsgs.push((await msgOf()).slice(0, 12));
}
check('時刻帯セレクトで 5 つの労い文がすべて出る',
  new Set(slotMsgs).size === 5 && slotMsgs[0].includes('朝の光'), slotMsgs);

const weekMsgs = [];
for (const v of ['0', '1', '2', '3', '4', '5', '6']) {
  await setField('fxp-week', v);
  await sleep(150);
  weekMsgs.push(await msgOf());
}
check('曜日セレクトで 7 つの労い文がすべて出る（曜日文は副文へ回り時刻帯文と並ぶ）',
  new Set(weekMsgs).size === 7 && weekMsgs[3].includes('折り返し') && weekMsgs[4].includes('木曜'), weekMsgs);

const eventKeys = ['01-01..01-03', '01-05..01-06', '01-07..01-09', '01-16..01-20', '02-01..02-15',
  '02-27..03-02', '03-23..03-24', '04-01..04-03', '04-08..04-10', '04-29..05-05',
  '05-06..05-08', '07-17..07-20', '08-13..08-16', '09-01..09-03', '12-23', '12-24',
  '12-25', '12-26..12-28', '12-29..12-31'];
const eventMsgs = [];
for (const k of eventKeys) {
  await setField('fxp-event', k);
  await sleep(150);
  eventMsgs.push(await msgOf());
}
check('特別な日セレクトで 19 の期間ウィンドウ文がすべて出る',
  new Set(eventMsgs).size === 19 && eventMsgs[6].includes('修了')
  && eventMsgs[8].includes('新入生') && eventMsgs[11].includes('夏休み')
  && eventMsgs[17].includes('2学期') && eventMsgs[18].includes('大掃除'),
  { keys: eventKeys.length, msgs: eventMsgs.length });

const evtSelKeys = await page.evaluate(() => [...document.querySelectorAll('#fxp-event option')].map((o) => o.value));
check('特別な日セレクトは 自動 + なし + 全 19 期間ウィンドウを期間表から生成する',
  evtSelKeys.length === 21 && evtSelKeys[0] === '' && evtSelKeys[1] === 'none'
  && eventKeys.every((k) => evtSelKeys.includes(k)), evtSelKeys.length);

// 期間ウィンドウ算法: 年度で ± 日がずれる学校の節目も、同じ労い文とテーマを 3 日前後表示する
const windowChecks = [
  ['2026-04-08', '新入生', 'sakura'], ['2026-04-10', '新入生', 'sakura'],
  ['2026-01-08', '3学期', 'confetti'], ['2026-03-24', '修了', 'confetti'],
  ['2026-07-17', '夏休み', 'confetti'], ['2026-12-27', '2学期', 'santa'],
  ['2026-12-29', '大掃除', 'snow'],
];
for (const [d, kw, theme] of windowChecks) {
  await setField('fxp-date', d);
  await sleep(220);
  const wMsg = await msgOf();
  const wState = await fxState();
  check(`期間ウィンドウ ${d} は「${kw}」の労い文と ${theme} テーマ`,
    wMsg.includes(kw) && wState.theme === theme, { theme: wState.theme, msg: wMsg });
}

// 特別な日を「なし (季節文)」にすると時刻帯文＋季節文へ戻る
await setField('fxp-date', '2026-07-20');
await sleep(250);
const confettiMsg = await msgOf();
const confettiState = await fxState();
check('疑似日付 2026-07-20 は紙吹雪テーマと1学期終業式文',
  confettiState.theme === 'confetti' && confettiMsg.includes('夏休み'), { theme: confettiState.theme, msg: confettiMsg });
// 曜日セレクトの残存 override（土曜）を解除してから「なし」を選ぶ（曜日未指定なら平日=季節文が出る）
await setField('fxp-week', '');
await setField('fxp-event', 'none');
await sleep(250);
const noEventMsg = await msgOf();
check('特別な日を「なし」にすると時刻帯文＋季節文になる（季節は 7 月=初夏）',
  !noEventMsg.includes('夏休み') && noEventMsg.includes('定期考査'), noEventMsg);

// 全メッセージセレクト（時刻帯・曜日・季節・特別な日の全 37 文を選べる）
const msgSelInfo = await page.evaluate(() => {
  const sel = document.getElementById('fxp-message');
  return { options: sel.querySelectorAll('option').length, groups: sel.querySelectorAll('optgroup').length };
});
check('全メッセージセレクトは 4 組 37 文（特別な日は 19 期間ウィンドウ）を並べる',
  msgSelInfo.groups === 4 && msgSelInfo.options === 38, msgSelInfo);
const pickedText = await page.evaluate(() => {
  const sel = document.getElementById('fxp-message');
  const target = [...sel.querySelectorAll('option')].find((o) => o.value.includes('遅い時間の作業'));
  sel.value = target.value;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return target.value;
});
await sleep(250);
check('全メッセージセレクトで選んだ文がそのまま労いカードに出る',
  (await msgOf()) === pickedText, pickedText);

// ---- 6. 復帰で実日時に戻る ----
await page.click('#fxp-reset');
await sleep(300);
const resetState = await page.evaluate(() => ({
  date: document.getElementById('fxp-date').value,
  time: document.getElementById('fxp-time').value,
  theme: document.getElementById('fxp-theme').value,
  slot: document.getElementById('fxp-slot').value,
  week: document.getElementById('fxp-week').value,
  season: document.getElementById('fxp-season').value,
  evt: document.getElementById('fxp-event').value,
  msg: document.getElementById('fxp-message').value,
  fxTheme: document.getElementById('dash-fx-layer').dataset.fxTheme,
  msgText: document.getElementById('dash-warm-message').textContent.replace(/\s+/g, ' ').trim(),
  toasts: [...document.querySelectorAll('#toast-container .toast')].map((t) => t.textContent.replace(/\s+/g, ' ').trim()),
}));
check('復帰で全セレクトが自動・疑似日付は空になり実日時のメッセージへ戻る',
  resetState.date === '' && resetState.time === '' && resetState.theme === 'auto'
  && resetState.slot === '' && resetState.week === '' && resetState.season === ''
  && resetState.evt === '' && resetState.msg === ''
  && !resetState.msgText.includes('大掃除') && !resetState.msgText.includes('日差しが強まる夏')
  && themeOrder.includes(resetState.fxTheme), resetState);
check('復帰のトーストが出る', resetState.toasts.some((t) => t.includes('労いプレビュー')), resetState.toasts.slice(-1));

// ---- 7. 粒子の落下距離はカード高さ以上 ----
const dropState = await fxState();
check('粒子の落下・上昇距離 (--fx-drop) は労いカードの高さ以上（カード底まで届く）',
  dropState.h > 0 && dropState.drop >= dropState.h && dropState.drop <= dropState.h + 60,
  { h: dropState.h, drop: dropState.drop });

// ---- 8. モバイル 390px とフォーム規約 ----
await page.setViewport({ width: 390, height: 800 });
await sleep(700);
const mobile = await page.evaluate(() => {
  const panel = document.getElementById('dash-fx-dev-panel');
  const labels = [...panel.querySelectorAll('label[for]')];
  const missing = labels.filter((l) => !document.getElementById(l.htmlFor)).map((l) => l.htmlFor);
  const unbordered = [...panel.querySelectorAll('select, input')]
    .filter((el) => parseFloat(getComputedStyle(el).borderTopWidth) === 0).map((el) => el.id);
  const plainButtons = [...panel.querySelectorAll('button')]
    .filter((b) => parseFloat(getComputedStyle(b).borderTopWidth) === 0).map((b) => b.id);
  return {
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    panelVisible: panel.offsetParent !== null,
    barVisible: document.getElementById('dash-fx-dev-toggle').offsetParent !== null,
    labelCount: labels.length,
    missing, unbordered, plainButtons,
  };
});
check('幅 390px で横スクロールが出ずパネルも表示される',
  !mobile.overflowX && mobile.panelVisible && mobile.barVisible, mobile);
check('パネルの全コントロールに label.for があり入力欄・セレクト・ボタンは枠線を持つ',
  mobile.labelCount >= 7 && mobile.missing.length === 0 && mobile.unbordered.length === 0 && mobile.plainButtons.length === 0, mobile);

// ---- 9. 「記入する」ボタンは無く、人数タイルからモーダルを開ける ----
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

// ---- 10. 年休等・出張モーダル（赤・黄色の人数枠なし、フィルタ+一覧が最上部、期間 08:30〜17:00 の記入欄） ----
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

// 10b. 「再読み込み」ボタンは撤廃済み（UI十条第3条＝更新・再読み込み・リロードのボタンは無い。最新化は開店時・自操作直後・socket 通知）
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

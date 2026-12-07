/**
 * ヘッダーの1行維持と段階的非表示（幅が狭くなったら 天気 → 日時 → 更新履歴 の順に枠を隠す）
 *
 * 経緯: ヘッダーの高さは h-16（4rem）固定。画面幅が狭くなると項目が折り返して枠の高さが膨張し、
 *       ヘッダー枠からはみ出す（2行・3行化・二行目段落ち）。折り返しは CSS で禁じ（components.css の
 *       ヘッダー1行固定条）、収まらない段階で枠を JS が px 実測して隠す。幅が広がれば再表示する（可逆）。
 *
 * 段階（header.dataset.headerTier と各枠の data-header-hidden）:
 *   0 = 全表示 → 1 = 天気枠を隠す → 2 = 日時枠（時計）も隠す → 3 = 更新履歴枠（ベル）も隠す。
 *   ユーザーメニュー（アカウント枠）は隠さない。
 *
 * 判定は実測値だけで行う（幅のハードコードなし）:
 *   needed(t) = ヘッダー左右 padding + タイトル幅 + 残る枠の幅の合計 + 枠間 gap×(枠数-1)
 *   → header.clientWidth（内側幅）以下になる最初の t を選ぶ。
 *   隠れている枠の幅は「最後に見えた自然幅」のキャッシュを使う（サイズプリセット変更時は
 *   ui-size-changed で全項目を再測測し直す。天気文言が変わったときは MutationObserver で再計算）。
 *
 * 検証: npm run test:ui:header-layout（scripts/test-header-layout.mjs・幅スイープの px 実測）と
 *       npm run test:ui:header-dropdown（body 直下レイヤのドロップダウンが本体コンテンツより手前に描画され、
 *       アンカーボタン実測で位置が決まり、ベル枠が tier で隠れたら一緒に閉じる＝px とピクセル実測）
 */

// 隠す順（tier が小さいほど先に隠れる）。ユーザーメニューは tier を持たない＝隠さない
const HEADER_TIER_ITEMS = [
  { id: 'weather-widget-btn', tier: 1 },   // 1番目に隠す枠（天気）
  { id: 'header-clock', tier: 2 },         // 2番目に隠す枠（日時）
  { id: 'header-notifications', tier: 3 }, // 3番目に隠す枠（更新履歴）
];
const HEADER_USER_ID = 'header-user';
const HEADER_TITLE_ID = 'header-title';
const MAX_TIER = 3;

// ヘッダーのドロップダウン（body 直下の #header-dropdown-layer へ移した＝ヘッダー枠の overflow:hidden に
// クリップされない。ヘッダーは stacking context z-30 なので、ヘッダー内の absolute 子は本体コンテンツに隠れる）。
// 位置 top/left はアンカーボタンの px 実測で決める（座標・しきい値のハードコードなし）。
const HEADER_DROPDOWNS = [
  { dropdown: 'notification-dropdown-menu', button: 'notification-btn' }, // ベル枠（3番目に隠れる枠）
  { dropdown: 'user-dropdown-menu', button: 'user-menu-btn' },            // アカウント枠（常時表示）
];

/** 開いたドロップダウンをアンカーボタンへ揃える（ボタン下 0.5rem、右端揃え、viewport 余白 0.5rem で clamp）。
 *  offsetWidth を実測するため display:block（hidden 除去）後に呼ぶ。
 *  @param {string} dropdownId
 *  @returns {object|null} 実測 { top, left, w, h, btnBottom, gap, pad, rect, inViewport }（アンカー枠が隠れていれば null）
 */
export function anchorHeaderDropdown(dropdownId) {
  const dd = document.getElementById(dropdownId);
  const conf = HEADER_DROPDOWNS.find((c) => c.dropdown === dropdownId);
  if (!dd || !conf) return null;
  const btn = document.getElementById(conf.button);
  if (!btn || btn.offsetWidth === 0) return null; // アンカー枠が tier で隠れたら閉じる側（reanchor）が処理する
  const rootFs = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const pad = rootFs * 0.5;
  const gap = rootFs * 0.5;
  const r = btn.getBoundingClientRect();
  const w = dd.offsetWidth;
  const h = dd.offsetHeight;
  const left = Math.max(pad, Math.min(window.innerWidth - pad - w, r.right - w));
  const top = r.bottom + gap;
  const round = (v) => Math.round(v * 10) / 10;
  dd.style.top = `${round(top)}px`;
  dd.style.left = `${round(left)}px`;
  const dr = dd.getBoundingClientRect();
  return {
    top: round(top), left: round(left), w: round(w), h: round(h),
    btnBottom: round(r.bottom), gap: round(gap), pad: round(pad),
    rect: { top: round(dr.top), bottom: round(dr.bottom), left: round(dr.left), right: round(dr.right) },
    inViewport: dr.top >= 0 && dr.bottom <= window.innerHeight && dr.left >= 0 && dr.right <= window.innerWidth,
  };
}

/** アンカー枠が tier で隠れたら開いているドロップダウンを閉じ、表示中はアンカーし直す（幅・サイズ変化で追従） */
export function reanchorOpenDropdowns() {
  for (const c of HEADER_DROPDOWNS) {
    const dd = document.getElementById(c.dropdown);
    const btn = document.getElementById(c.button);
    if (!dd) continue;
    if (dd.classList.contains('hidden')) continue;
    if (!btn || btn.offsetWidth === 0) { dd.classList.add('hidden'); continue; }
    anchorHeaderDropdown(c.dropdown);
  }
}

export function initHeaderLayout() {
  const header = document.getElementById('app-header');
  const toolbar = document.getElementById('header-toolbar');
  const title = document.getElementById(HEADER_TITLE_ID);
  const user = document.getElementById(HEADER_USER_ID);
  if (!header || !toolbar || !title || !user) return;

  const natural = {};        // id → 最後に見えた自然幅（隠れている間はこれを使う）
  const neededTiers = [];    // tier 0..3 の必要幅（検証スクリプトが読む）

  // 今見えている項目の実測幅を記録する（隠れている項目はキャッシュを維持）
  const measureVisible = () => {
    for (const it of HEADER_TIER_ITEMS) {
      const el = document.getElementById(it.id);
      if (el && el.dataset.headerHidden !== 'true' && el.offsetWidth > 0) natural[it.id] = el.offsetWidth;
    }
    if (user.offsetWidth > 0) natural[HEADER_USER_ID] = user.offsetWidth;
    if (title.offsetWidth > 0) natural[HEADER_TITLE_ID] = title.offsetWidth;
  };

  // 段階を決めて反映する（px 実測のみ。幅のしきい値はハードコードしない）
  const apply = () => {
    measureVisible();
    const cs = getComputedStyle(header);
    const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const gap = parseFloat(cs.getPropertyValue('column-gap')) || parseFloat(cs.gap) || 0;
    const avail = header.clientWidth; // 内側幅（左右 padding 含む・border は外）

    // tier 0..MAX_TIER の必要幅をすべて算出する（検証スクリプトが読む）。内側幅に収まる最初の t を選ぶ
    neededTiers.length = 0;
    for (let t = 0; t <= MAX_TIER; t++) {
      const remaining = HEADER_TIER_ITEMS.filter((it) => it.tier > t);
      const itemsWidth = remaining.reduce((sum, it) => sum + (natural[it.id] || 0), 0) + (natural[HEADER_USER_ID] || 0);
      const gaps = remaining.length * gap; // 残る枠同士の gap（ユーザー枠との間もこれに含まれる）
      neededTiers[t] = Math.round((pad + (natural[HEADER_TITLE_ID] || 0) + itemsWidth + gaps) * 10) / 10;
    }
    let tier = MAX_TIER;
    for (let t = 0; t <= MAX_TIER; t++) {
      if (neededTiers[t] <= avail) { tier = t; break; }
    }

    header.dataset.headerTier = String(tier);
    for (const it of HEADER_TIER_ITEMS) {
      const el = document.getElementById(it.id);
      if (!el) continue;
      const hide = it.tier <= tier;
      if ((el.dataset.headerHidden === 'true') !== hide) el.dataset.headerHidden = hide ? 'true' : 'false';
    }
    // 開いているドロップダウンは枠の位置・サイズ変化へ追従し、アンカー枠が隠れたら閉じる
    reanchorOpenDropdowns();
    // 再表示された枠の幅を次の計算へ反映する（rAF で 1パス後に実測）
    requestAnimationFrame(() => measureVisible());
  };

  // 検証用の実測スナップショット
  window.__headerLayoutSnap = () => ({
    tier: Number(header.dataset.headerTier),
    avail: Math.round(header.clientWidth * 10) / 10,
    needed: neededTiers.map((v) => Math.round(v * 10) / 10),
    widths: Object.fromEntries(Object.entries(natural).map(([k, v]) => [k, Math.round(v * 10) / 10])),
    hidden: HEADER_TIER_ITEMS.filter((it) => document.getElementById(it.id)?.dataset.headerHidden === 'true').map((it) => it.id),
    userVisible: user.offsetWidth > 0 && getComputedStyle(user).display !== 'none',
    dropdowns: HEADER_DROPDOWNS.map((c) => {
      const dd = document.getElementById(c.dropdown);
      const btn = document.getElementById(c.button);
      const layer = document.getElementById('header-dropdown-layer');
      const dr = dd.getBoundingClientRect();
      const r10 = (v) => Math.round(v * 10) / 10;
      const topAt = (x, y) => {
        const el = document.elementFromPoint(x, y);
        return el ? (el.id || String(el.className).slice(0, 44)) : null;
      };
      return {
        id: c.dropdown,
        open: !dd.classList.contains('hidden'),
        anchor: btn.id,
        anchorVisible: btn.offsetWidth > 0 && getComputedStyle(btn).display !== 'none',
        pos: getComputedStyle(dd).position,
        z: getComputedStyle(dd).zIndex,
        pe: getComputedStyle(dd).pointerEvents,
        top: r10(dr.top), bottom: r10(dr.bottom), left: r10(dr.left), right: r10(dr.right),
        w: r10(dr.width), h: r10(dr.height),
        btnBottom: r10(btn.getBoundingClientRect().bottom),
        gap: r10(dr.top - btn.getBoundingClientRect().bottom),
        inViewport: dr.top >= 0 && dr.bottom <= window.innerHeight && dr.left >= 0 && dr.right <= window.innerWidth,
        overlapsMain: (() => {
          const main = document.querySelector('#app-body main');
          const mr = main.getBoundingClientRect();
          return dr.top < mr.bottom && dr.bottom > mr.top && dr.left < mr.right && dr.right > mr.left;
        })(),
        layerZ: getComputedStyle(layer).zIndex,
        layerPE: getComputedStyle(layer).pointerEvents,
        topAtCenter: topAt(dr.left + dr.width / 2, dr.top + dr.height / 2),
      };
    }),
  });

  // ヘッダー幅の変化（ウィンドウ幅・スクロールバー・ツールバー内容の伸縮）で再計算
  const ro = new ResizeObserver(() => apply());
  ro.observe(header);
  ro.observe(toolbar);
  window.addEventListener('resize', () => apply());

  // サイズプリセット（--size-scale）でヘッダー項目の自然幅も一斉に伸縮する → 再計算
  document.addEventListener('ui-size-changed', () => apply());

  // 天気文言が変わると天気枠の自然幅が変わる → 再計算
  const weather = document.getElementById('weather-widget-btn');
  if (weather) new MutationObserver(() => apply()).observe(weather, { childList: true, subtree: true, characterData: true });

  measureVisible();
  apply();
}

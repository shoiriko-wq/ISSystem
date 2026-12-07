/**
 * ISSystem Theme Switching & Management
 */

import { APP_CONFIG } from './config.js';
import { state, setThemeState, setSizeState } from './state.js';
import { openModal, closeModal, showToast } from './ui-helpers.js';

/**
 * サイズプリセット（html font-size のプリセット＝rem 基準の余白・アイコン・カードが一起に伸縮する）
 * scale は px 直書きの锚（収納サイドバー 67.25px・未読バッヂ・共有リンク見出し・未読メール行）を
 * 同じ係数で伸縮させるための CSS 変数 --size-scale の値（readability.css §1 が html クラスで定義する）。
 * 既定は標準 17.5px（フルHD のサイズ感）。コンパクトは HD（1366×768）で大きく感じる方向け。
 */
export const SIZE_PRESETS = [
  { id: 'compact',  name: 'コンパクト', px: 15.75, scale: 0.9,  class: 'ui-size-compact',  hint: 'HD 1366×768' },
  { id: 'standard', name: '標準',       px: 17.5,  scale: 1,    class: 'ui-size-standard', hint: 'フルHD 1920×1080' },
  { id: 'large',    name: '大きめ',     px: 19.6,  scale: 1.12, class: 'ui-size-large',    hint: '視認性重視' },
  { id: 'xl',       name: '拡大',       px: 21,    scale: 1.2,  class: 'ui-size-xl',       hint: '大きく読む' }
];

const ALL_SIZE_CLASSES = SIZE_PRESETS.map((p) => p.class);

/**
 * サイズの適用（html クラスと data-ui-size フック。rem 基準の寸法が一斉に伸縮する）
 * @param {string} sizeId
 */
export function applySize(sizeId) {
  const htmlEl = document.documentElement;

  // 既存のサイズクラスを消去
  ALL_SIZE_CLASSES.forEach((c) => htmlEl.classList.remove(c));

  const preset = SIZE_PRESETS.find((p) => p.id === sizeId)
    || SIZE_PRESETS.find((p) => p.id === APP_CONFIG.DEFAULT_SIZE)
    || SIZE_PRESETS[1];

  htmlEl.classList.add(preset.class);
  // 寸法実測と CSS フック用の属性（検証スクリプトが読む）
  htmlEl.dataset.uiSize = preset.id;

  // ステートおよびLocalStorageへの保存（次回読み込み時から適用）
  setSizeState(preset.id);

  updateSizeSelection(preset.id);

  // ヘッダーの寸法実測へ通知（--size-scale でヘッダー項目の自然幅も一斉に伸縮する＝header-layout.js）
  document.dispatchEvent(new CustomEvent('ui-size-changed', { detail: { sizeId: preset.id } }));
}

/**
 * サイズグリッドの選択状態を描画（配色グリッドと同一の accent 枠＋ring）
 */
function updateSizeSelection(activeId) {
  document.querySelectorAll('.size-select-btn').forEach((btn) => {
    const active = btn.getAttribute('data-size-set') === activeId;
    btn.classList.toggle('border-accent', active);
    btn.classList.toggle('ring-accent', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

/**
 * サイズ選択グリッドを動的生成（名・向け・root font-size の px を出す）
 */
function renderSizeOptions() {
  const grid = document.getElementById('size-modal-grid');
  if (!grid) return;

  grid.innerHTML = '';
  SIZE_PRESETS.forEach((p) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'size-select-btn flex flex-col items-center gap-2 p-2 rounded-xl bg-card border border-main hover-surface transition-colors';
    btn.setAttribute('data-size-set', p.id);
    btn.setAttribute('aria-pressed', 'false');
    btn.innerHTML = `
      <div class="text-main text-xs font-bold leading-tight">${p.name}</div>
      <div class="text-soft text-xs font-medium leading-tight text-center">${p.hint}<br>${p.px}px</div>
    `;
    grid.appendChild(btn);
  });

  updateSizeSelection(state.currentSize);
}

// 対応テーマ一覧（CSS クラスは variables.css の html.theme-* と一致させる）
// mode   : CSS のコントラスト/視認性調整レイヤー (readability.css) がライト/ダークで分岐するための判定
// chrome : "saturated" は二色テーマ（内容色＝白系、バー＝原色）。variables.css の data-chrome フックが白いバー用インクを適用
// hidden : 旧設定（localStorage）との互換エイリアス。テーマ選択UIには表示しない
export const SUPPORTED_THEMES = [
  // ---------- ライト基調（明）6 ----------
  { id: 'light-azure',  name: 'ライト：ブルー',   class: 'theme-light-azure',  mode: 'light', palette: ['#f4f6fa', '#2563eb', '#1e293b'] },
  { id: 'light-forest', name: 'ライト：グリーン', class: 'theme-light-forest', mode: 'light', palette: ['#f2f7f3', '#15803d', '#16281f'] },
  { id: 'light-amber',  name: 'ライト：アンバー', class: 'theme-light-amber',  mode: 'light', palette: ['#faf6ee', '#b45309', '#2a2115'] },
  { id: 'light-rose',   name: 'ライト：ローズ',   class: 'theme-light-rose',   mode: 'light', palette: ['#fbf3f5', '#be123c', '#291a1e'] },
  { id: 'light-slate',  name: 'ライト：スレート', class: 'theme-light-slate',  mode: 'light', palette: ['#eef1f5', '#475569', '#1b2128'] },
  { id: 'light-teal',   name: 'ライト：ティール', class: 'theme-light-teal',   mode: 'light', palette: ['#f0f7f7', '#0d9488', '#102a2e'] },
  // ---------- ダーク基調（暗）6 ----------
  { id: 'dark-navy',    name: 'ダーク：ネイビー',   class: 'theme-dark-navy',    mode: 'dark', palette: ['#0f172a', '#60a5fa', '#1b2b45'] },
  { id: 'dark-emerald', name: 'ダーク：エメラルド', class: 'theme-dark-emerald', mode: 'dark', palette: ['#0b1f1a', '#34d399', '#14312a'] },
  { id: 'dark-plum',    name: 'ダーク：プラム',     class: 'theme-dark-plum',    mode: 'dark', palette: ['#1a1226', '#c084fc', '#2b1c40'] },
  { id: 'dark-amber',   name: 'ダーク：アンバー',   class: 'theme-dark-amber',   mode: 'dark', palette: ['#1a1206', '#fbbf24', '#2b2113'] },
  { id: 'dark-rose',    name: 'ダーク：ローズ',     class: 'theme-dark-rose',    mode: 'dark', palette: ['#1a0d12', '#fb7185', '#2b1820'] },
  { id: 'dark-slate',   name: 'ダーク：スレート',   class: 'theme-dark-slate',   mode: 'dark', palette: ['#121417', '#94a3b8', '#1d2228'] },
  // ---------- ツートン（明内容＋暗バー / saturated）6 ----------
  { id: 'cb-azure',  name: 'ツートン：明×青', class: 'theme-cb-azure',  mode: 'light', chrome: 'saturated', palette: ['#ffffff', '#0284c7', '#0369a1'] },
  { id: 'cb-forest', name: 'ツートン：明×緑', class: 'theme-cb-forest', mode: 'light', chrome: 'saturated', palette: ['#ffffff', '#15803d', '#166534'] },
  { id: 'cb-crimson',name: 'ツートン：明×紅', class: 'theme-cb-crimson',mode: 'light', chrome: 'saturated', palette: ['#ffffff', '#be123c', '#9f1239'] },
  { id: 'cb-violet', name: 'ツートン：明×紫', class: 'theme-cb-violet', mode: 'light', chrome: 'saturated', palette: ['#ffffff', '#6d28d9', '#5b21b6'] },
  { id: 'cb-teal',   name: 'ツートン：明×藍', class: 'theme-cb-teal',   mode: 'light', chrome: 'saturated', palette: ['#ffffff', '#0d9488', '#0f766e'] },
  { id: 'cb-slate',  name: 'ツートン：明×墨', class: 'theme-cb-slate',  mode: 'light', chrome: 'saturated', palette: ['#ffffff', '#475569', '#1e293b'] },
  // ---------- ツートン逆転（暗内容＋明バー / inverted）6 ----------
  { id: 'dc-azure',  name: 'ツートン：暗×青', class: 'theme-dc-azure',  mode: 'dark', chrome: 'inverted', palette: ['#0b1c2b', '#38bdf8', '#bae6fd'] },
  { id: 'dc-forest', name: 'ツートン：暗×緑', class: 'theme-dc-forest', mode: 'dark', chrome: 'inverted', palette: ['#0b1f1a', '#4ade80', '#bbf7d0'] },
  { id: 'dc-rose',   name: 'ツートン：暗×桃', class: 'theme-dc-rose',   mode: 'dark', chrome: 'inverted', palette: ['#1a0d12', '#fb7185', '#fecdd3'] },
  { id: 'dc-amber',  name: 'ツートン：暗×黄', class: 'theme-dc-amber',  mode: 'dark', chrome: 'inverted', palette: ['#1a1206', '#fbbf24', '#fde68a'] },
  { id: 'dc-violet', name: 'ツートン：暗×藤', class: 'theme-dc-violet', mode: 'dark', chrome: 'inverted', palette: ['#171027', '#a78bfa', '#ddd6fe'] },
  { id: 'dc-slate',  name: 'ツートン：暗×灰', class: 'theme-dc-slate',  mode: 'dark', chrome: 'inverted', palette: ['#121417', '#94a3b8', '#cbd5e1'] },
  // ---------- 後方互換エイリアス（旧設定を新テーマへ対応、UIには表示しない） ----------
  { id: 'light-standard',    name: 'ライト標準（旧）',       class: 'theme-light-azure',  mode: 'light', hidden: true, palette: [] },
  { id: 'light-paper',       name: 'ペーパー（旧）',         class: 'theme-light-azure',  mode: 'light', hidden: true, palette: [] },
  { id: 'light-sepia',       name: 'セピア（旧）',           class: 'theme-light-amber',  mode: 'light', hidden: true, palette: [] },
  { id: 'warm',              name: 'ウォームウッド（旧）',   class: 'theme-light-amber',  mode: 'light', hidden: true, palette: [] },
  { id: 'pop-azure',         name: 'アジュール（旧）',       class: 'theme-cb-azure',     mode: 'light', chrome: 'saturated', hidden: true, palette: [] },
  { id: 'light-sky',         name: 'スカイライト（旧）',     class: 'theme-cb-azure',     mode: 'light', chrome: 'saturated', hidden: true, palette: [] },
  { id: 'pop-forest',        name: 'エメラルド（旧）',       class: 'theme-cb-forest',    mode: 'light', chrome: 'saturated', hidden: true, palette: [] },
  { id: 'light-forest',      name: 'フォレストライト（旧）', class: 'theme-cb-forest',    mode: 'light', chrome: 'saturated', hidden: true, palette: [] },
  { id: 'light-mint',        name: 'ミントライト（旧）',     class: 'theme-cb-forest',    mode: 'light', chrome: 'saturated', hidden: true, palette: [] },
  { id: 'pop-crimson',       name: 'クリムゾン（旧）',       class: 'theme-cb-crimson',   mode: 'light', chrome: 'saturated', hidden: true, palette: [] },
  { id: 'light-sakura',      name: 'サクラライト（旧）',     class: 'theme-cb-crimson',   mode: 'light', chrome: 'saturated', hidden: true, palette: [] },
  { id: 'light-candy',       name: 'キャンディライト（旧）', class: 'theme-cb-crimson',   mode: 'light', chrome: 'saturated', hidden: true, palette: [] },
  { id: 'pop-sunset',        name: 'サンセット（旧）',       class: 'theme-cb-slate',     mode: 'light', chrome: 'saturated', hidden: true, palette: [] },
  { id: 'dark-midnight',     name: 'ミッドナイト（旧）',     class: 'theme-dark-navy',    mode: 'dark', hidden: true, palette: [] },
  { id: 'navy',              name: '標準ネイビー（旧）',     class: 'theme-dark-navy',    mode: 'dark', hidden: true, palette: [] },
  { id: 'dark',              name: 'ダークモード（旧）',     class: 'theme-dark-navy',    mode: 'dark', hidden: true, palette: [] },
  { id: 'dark-sunset',       name: 'サンセットダーク（旧）', class: 'theme-dark-plum',    mode: 'dark', hidden: true, palette: [] },
  { id: 'dark-charcoal',     name: 'チャコールダーク（旧）', class: 'theme-dark-slate',   mode: 'dark', hidden: true, palette: [] },
  { id: 'high-contrast-dark',name: 'ハイコントラスト暗（旧）', class: 'theme-dark-amber', mode: 'dark', hidden: true, palette: [] },
  { id: 'high-contrast',     name: 'ハイコントラスト（旧）', class: 'theme-dark-amber',   mode: 'dark', hidden: true, palette: [] }
];


// テーマクラスの一覧（applyTheme で全消去する）
const ALL_THEME_CLASSES = [...new Set(SUPPORTED_THEMES.map(t => t.class))];

/**
 * テーマの適用
 * @param {string} themeId
 */
export function applyTheme(themeId) {
  const htmlEl = document.documentElement;

  // 既存のテーマクラスを消去
  ALL_THEME_CLASSES.forEach(c => htmlEl.classList.remove(c));

  const selectedTheme = SUPPORTED_THEMES.find(t => t.id === themeId)
    || SUPPORTED_THEMES.find(t => t.id === APP_CONFIG.DEFAULT_THEME)
    || SUPPORTED_THEMES[0];

  htmlEl.classList.add(selectedTheme.class);

  // CSS の視認性・コントラスト調整レイヤーがライト/ダークで分岐するためのフック
  htmlEl.dataset.themeMode = selectedTheme.mode || 'light';
  // 二色テーマ（ポップ）でバー用のインクを適用するためのフック
  htmlEl.dataset.chrome = selectedTheme.chrome || 'light';

  // ステートおよびLocalStorageへの保存
  setThemeState(selectedTheme.id);

  // 選択状態の表示を更新
  updateThemeSelection(selectedTheme.id);
}

/**
 * テーマモーダル内のボタン選択状態を描画
 */
function updateThemeSelection(activeId) {
  document.querySelectorAll('.theme-select-btn').forEach(btn => {
    const active = btn.getAttribute('data-theme-set') === activeId;
    btn.classList.toggle('border-accent', active);
    btn.classList.toggle('ring-accent', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

/**
 * 旧テーマ設定（削除されたテーマID）を新テーマ体系のIDへ変換する
 */
function migrateLegacyTheme() {
  const stored = SUPPORTED_THEMES.find(t => t.id === state.currentTheme);
  if (!stored || !stored.hidden) return;
  const canonical = SUPPORTED_THEMES.find(t => t.class === stored.class && !t.hidden);
  if (canonical) setThemeState(canonical.id);
}

/**
 * テーマ選択グリッドを動的生成（旧テーマのエイリアスは表示しない）
 */
function renderThemeOptions() {
  const grid = document.getElementById('theme-modal-grid');
  if (!grid) return;

  grid.innerHTML = '';
  SUPPORTED_THEMES.filter(t => !t.hidden).forEach(t => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'theme-select-btn flex flex-col items-center gap-2 p-2 rounded-xl bg-card border border-main hover-surface transition-colors';
    btn.setAttribute('data-theme-set', t.id);
    btn.innerHTML = `
      <div class="theme-swatch w-full h-10 rounded-lg border border-main"
           style="background-image: linear-gradient(135deg, ${t.palette[0]} 0 45%, ${t.palette[1]} 45% 62%, ${t.palette[2]} 62% 100%);"></div>
      <div class="text-soft text-xs font-medium text-center leading-tight">${t.name}</div>
    `;
    grid.appendChild(btn);
  });

  updateThemeSelection(state.currentTheme);
}

/**
 * テーマ切り替えUIモーダル（テーマ設定＝サイズと配色）の初期化
 */
export function initThemeManager() {
  // 旧テーマ設定は新体系のテーマIDへ変換してから適用する
  migrateLegacyTheme();
  applyTheme(state.currentTheme);
  // サイズは読み込み時にも適用する（localStorage の値が次回から効く）
  applySize(state.currentSize);

  const sizeGrid = document.getElementById('size-modal-grid');
  const themeGrid = document.getElementById('theme-modal-grid');

  // サイズグリッドのクリック（1回だけ登録。配色と同じ自動保存）
  if (sizeGrid) {
    sizeGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('.size-select-btn');
      if (!btn) return;
      const sizeId = btn.getAttribute('data-size-set');
      applySize(sizeId);
      closeModal('theme-modal');

      const sizeInfo = SIZE_PRESETS.find((p) => p.id === sizeId);
      showToast(`サイズを「${sizeInfo ? sizeInfo.name : sizeId}」に切り替えました`, 'success');
    });
  }

  // 共通クリックハンドラ（1回だけ登録）
  if (themeGrid) {
    themeGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('.theme-select-btn');
      if (!btn) return;
      const themeId = btn.getAttribute('data-theme-set');
      applyTheme(themeId);
      closeModal('theme-modal');

      const themeInfo = SUPPORTED_THEMES.find(t => t.id === themeId);
      showToast(`テーマを「${themeInfo ? themeInfo.name : themeId}」に切り替えました`, 'success');
    });
  }

  /* テーマ設定はアカウント名ドロップダウン内の項目から開く */
  const themeBtn = document.getElementById('menu-theme-btn');
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const dropdown = document.getElementById('user-dropdown-menu');
      if (dropdown) dropdown.classList.add('hidden');
      renderSizeOptions();
      renderThemeOptions();
      openModal('theme-modal');
    });
  }

  /**
   * 検証スクリプト用のスナップショット（寸法・選択状態・保存値を px と値で実測させる）
   * window.__themeSizeSnap() → { sizeId, sizeClass, rootFontSize, sizeScale, storedSize,
   *   sizeButtons, activeSize, sizeRects, sizeLabels, themeButtons, activeTheme,
   *   menuLabel, modalTitle, modalOpen, sidebarWidth, mainPaddingLeft, headerHeight }
   */
  window.__themeSizeSnap = () => {
    const htmlEl = document.documentElement;
    const sizeBtns = [...document.querySelectorAll('#size-modal-grid .size-select-btn')];
    const themeBtns = [...document.querySelectorAll('#theme-modal-grid .theme-select-btn')];
    const rectOf = (el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x * 100) / 100, y: Math.round(r.y * 100) / 100, w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100 };
    };
    const sidebar = document.querySelector('.app-sidebar');
    const mainEl = document.querySelector('#app-body main');
    const headerEl = document.querySelector('#app-header');
    const modal = document.getElementById('theme-modal');
    return {
      sizeId: htmlEl.dataset.uiSize || null,
      sizeClass: ALL_SIZE_CLASSES.filter((c) => htmlEl.classList.contains(c))[0] || null,
      rootFontSize: Math.round(parseFloat(getComputedStyle(htmlEl).fontSize) * 100) / 100,
      sizeScale: getComputedStyle(htmlEl).getPropertyValue('--size-scale').trim(),
      storedSize: localStorage.getItem(APP_CONFIG.STORAGE_KEYS.SIZE_PREF),
      sizeButtons: sizeBtns.length,
      activeSize: sizeBtns.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('data-size-set')),
      sizeLabels: sizeBtns.map((b) => b.textContent.replace(/\s+/g, ' ').trim()),
      sizeRects: sizeBtns.map(rectOf),
      themeButtons: themeBtns.length,
      activeTheme: themeBtns.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('data-theme-set')),
      menuLabel: (document.getElementById('menu-theme-btn') || {}).textContent?.replace(/\s+/g, ' ').trim() || null,
      modalTitle: (document.querySelector('#theme-modal .modal-title') || {}).textContent?.replace(/\s+/g, ' ').trim() || null,
      modalOpen: modal ? !modal.classList.contains('hidden') : false,
      sidebarWidth: sidebar ? Math.round(sidebar.getBoundingClientRect().width * 100) / 100 : null,
      mainPaddingLeft: mainEl ? Math.round(parseFloat(getComputedStyle(mainEl).paddingLeft) * 100) / 100 : null,
      headerHeight: headerEl ? Math.round(headerEl.getBoundingClientRect().height * 100) / 100 : null
    };
  };
}


/**
 * ISSystem Facility Module
 * 施設予約タイムライン・一括予約フォームコントローラー (RAWレスポンス深層展開 & 10分単位完全描画版)
 */

import { apiGet, apiPost, apiPut, apiDelete } from '../api.js';
import { formatDate, escapeHTML, refreshLucideIcons, openModal, closeModal, showToast, userAvatarHtml } from '../ui-helpers.js';
import { state } from '../state.js';
import { createFacilityCalendar } from './facility-calendar.js';

/**
 * JST 基準の今日 (YYYY-MM-DD) を返す
 */
function todayJst() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
}

let selectedDate = todayJst();

// ★ ミニカレンダー（職員掲示板と同一の形。‹ [日付読み上げ] › の日付クリック・C キーで開閉）
const facilityCalendar = createFacilityCalendar({
  getDay: () => selectedDate,
  // 日付セルクリック・「本日へ」・T キー → 表示日を選んでタイムラインを再読込（カレンダーは閉じる）
  pickDay: (d) => {
    selectedDate = d;
    loadReservations();
  },
  todayKey: () => todayJst(),
  // 選択中カテゴリ (null = すべて)。ミニカレンダーの ● をカテゴリタブの絞り込みへ追従させる
  getCategory: () => selectedCategory,
});

/** 施設タブのキーボード操作（C=カレンダー開閉、T=本日へ、Escape=メニュー/カレンダーを閉じる）。
 *  ←/→ はタイムラインの横スクロールに譲る（日付ナビは ‹ › ボタン） */
function facilityKeyHandler(e) {
  if (state.currentTab !== 'facility') return;
  const view = document.getElementById('view-facility');
  if (!view || view.classList.contains('hidden')) return;
  // 入力中のキー入力を邪魔しない
  const tag = (e.target && e.target.tagName) || '';
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
  // モーダル開時はキーボード操作をモーダル側に譲る
  const openModals = Array.from(document.querySelectorAll('.modal-overlay'))
    .filter((m) => !m.classList.contains('hidden'));
  if (openModals.length > 0) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') return;
  facilityCalendar.keyHandler(e);
}

// 施設マスター（API の resources テーブルをキャッシュ。マスタ管理UIとタイムラインで共用）
let facilities = [];

/** カテゴリキー → 表示名（server の FACILITY_CATEGORY_LABELS と対応させる。カテゴリマスタが行を返す場合はマスタの name を優先する） */
const CATEGORY_LABELS = {
  ROOM: '教室・会議室',
  GYM: '体育施設 (体育館・武道場)',
  OUTDOOR: '屋外施設 (運動場・体育広場)',
  EQUIPMENT: '備品・設備 (プロジェクター等)',
  VEHICLE: '車両 (マイクロバス等)',
  SPECIAL: '特別教室 (PC教室・理科室等)',
};
const CATEGORY_KEYS = Object.keys(CATEGORY_LABELS);
const FACILITY_NAME_MAX = 30;
const FACILITY_CATEGORY_NAME_MAX = 20;

/** 施設カテゴリマスタ (facility_categories) のキャッシュと選択中カテゴリ (null = すべて) */
let facilityCategories = [];
let selectedCategory = null;

/** API が返すカテゴリ行を UI キャッシュ形式へ正規化する */
function normalizeCategoryRow(c) {
  const code = String(c.code || '').trim().toUpperCase();
  return {
    id: c.id === null || c.id === undefined ? null : Number(c.id),
    code,
    name: c.name || code,
    icon: c.icon || 'square',
    sort_order: Number(c.sort_order) || 0,
    facility_count: Number(c.facility_count) || 0,
    registered: c.registered !== false,
  };
}

/** 教務部権限 (is_kyomu / KYOMU / ADMIN)。施設マスタの追加・改名・削除は教務部のみ */
function isKyomuUser() {
  const u = state.currentUser;
  if (!u) return false;
  const role = String(u.role || '').toUpperCase();
  return u.is_kyomu === true || u.is_kyomu === 1 || role === 'KYOMU' || role === 'ADMIN';
}

/** システム管理者 (ADMIN)。施設カテゴリマスタの追加・削除は ADMIN のみ（タブの閲覧は全教職員） */
function isSystemAdminUser() {
  const u = state.currentUser;
  if (!u) return false;
  return String(u.role || '').toUpperCase() === 'ADMIN';
}

/** API が返す施設行を UI キャッシュ形式へ正規化する (配列順 = 表示順) */
function normalizeFacilityRow(f) {
  return {
    id: String(f.id),
    name: f.name || '施設',
    category: String(f.category || 'ROOM').toUpperCase(),
    sort_order: f.sort_order === null || f.sort_order === undefined ? null : Number(f.sort_order),
    reservation_count: Number(f.reservation_count) || 0,
    reservation_total: Number(f.reservation_total) || 0,
  };
}

/**
 * 施設マスターの取得（使用予約件数を含む）
 * @param {boolean} force 強制再取得
 */
export async function loadFacilities(force = false) {
  if (facilities.length > 0 && !force) return facilities;
  try {
    const facRes = await apiGet('/facilities');
    const facList = (facRes && (facRes.facilities || facRes.data)) || (Array.isArray(facRes) ? facRes : []);
    facilities = (facList || []).map((f) => normalizeFacilityRow(f));
  } catch (err) {
    console.warn('[Facility] 施設マスター取得失敗:', err.message);
  }
  renderFacilitySelect();
  // カテゴリタブの施設数バッジは施設一覧の増減で変わるため一緒に再描画する
  renderCategoryChips();
  return facilities;
}

/** 予約フォームの施設セレクトをキャッシュから再描画する（選択値は維持） */
function renderFacilitySelect() {
  const selectFac = document.getElementById('facility-select');
  if (!selectFac) return;
  const current = selectFac.value;
  selectFac.innerHTML = facilities.map((f) => `<option value="${f.id}">${escapeHTML(f.name)}</option>`).join('');
  if (current && facilities.some((f) => f.id === current)) selectFac.value = current;
}

/**
 * 施設カテゴリマスタの取得（カテゴリタブの並び順・各カテゴリの施設数）
 * タブは全教職員が表示する。追加・削除はシステム管理者 (ADMIN) のみ
 * @param {boolean} force 強制再取得
 */
export async function loadFacilityCategories(force = false) {
  if (facilityCategories.length > 0 && !force) return facilityCategories;
  try {
    const res = await apiGet('/facilities/categories');
    const rows = (res && (res.categories || res.data)) || (Array.isArray(res) ? res : []);
    facilityCategories = (rows || []).map((c) => normalizeCategoryRow(c));
    // 選んでいたカテゴリが消された場合は「すべて」へ戻す (socket 削除通知で絞り込みが残り続けるのを防ぐ)
    if (selectedCategory && !facilityCategories.some((c) => c.code === selectedCategory)) {
      selectedCategory = null;
    }
  } catch (err) {
    console.warn('[Facility] カテゴリマスタ取得失敗:', err.message);
  }
  return facilityCategories;
}

/** 選択中カテゴリへ絞った施設一覧 (null = すべて)。タイムライン行はこの順へ従う */
function visibleFacilities() {
  if (!selectedCategory) return facilities;
  return facilities.filter((f) => f.category === selectedCategory);
}

/** カテゴリの表示名（カテゴリマスタの name を優先。未登録キーは CATEGORY_LABELS → code へフォールバック） */
function categoryDisplayName(code) {
  const key = String(code || '').trim().toUpperCase();
  const row = facilityCategories.find((c) => c.code === key);
  if (row) return row.name;
  return CATEGORY_LABELS[key] || key;
}

/** カテゴリのアイコン（カテゴリマスタの icon を優先。未登録キーは getFacilityIcon へフォールバック） */
function categoryIconName(code) {
  const key = String(code || '').trim().toUpperCase();
  const row = facilityCategories.find((c) => c.code === key);
  return row ? row.icon : getFacilityIcon(key);
}

/** カテゴリチップ（スケジュール部署カテゴリチップと同一の形。選択=実枠+リング、非選択=破線）。
    件数数字は表示しない（不要）。tip にのみ施設数を残す。 */
function categoryChipHtml(code, label, active, tip) {
  const cls = active
    ? 'facility-cat-chip-selected bg-accent-soft text-accent-strong border border-accent'
    : 'facility-cat-chip-unselected bg-surface text-muted border border-main';
  return `
    <button type="button" class="facility-cat-chip flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] rounded-full transition-all ${cls}"
            data-facility-category="${code}" role="tab" aria-selected="${active ? 'true' : 'false'}" title="${escapeHTML(tip)}">
      ${active ? '<i data-lucide="check" class="w-3 h-3"></i>' : ''}
      <span>${escapeHTML(label)}</span>
    </button>`;
}

/** カテゴリタブ（「すべて」＋各カテゴリ、ADMIN には末尾の「カテゴリ管理」ボタン）を描画する */
function renderCategoryChips() {
  const row = document.getElementById('facility-cat-chip-row');
  if (!row) return;

  const chips = [
    categoryChipHtml('', 'すべて', selectedCategory === null,
      '全施設・備品を表示（カテゴリで絞り込まない）'),
  ];
  chips.push(...facilityCategories.map((c) => categoryChipHtml(c.code, c.name,
    selectedCategory === c.code, `${c.name} の施設のみ表示（施設 ${c.facility_count} 件）`)));

  const adminBtn = isSystemAdminUser()
    ? `<button type="button" id="facility-cat-admin-btn" class="btn-secondary shrink-0 flex items-center gap-1.5 px-2.5 py-1.5"
             title="カテゴリの追加・削除（システム管理者 ADMIN のみ）">
        <i data-lucide="tags" class="w-3.5 h-3.5"></i> カテゴリ管理
      </button>`
    : '';

  row.innerHTML = chips.join('') + adminBtn;

  row.querySelectorAll('.facility-cat-chip').forEach((btn) => {
    btn.addEventListener('click', () => selectCategory(btn.getAttribute('data-facility-category')));
  });
  document.getElementById('facility-cat-admin-btn')?.addEventListener('click', openFacilityMasterAdmin);

  refreshLucideIcons();
}

/**
 * カテゴリタブを選ぶ（'' = すべて）。タイムライン行を選択カテゴリの施設へ絞り込む
 * @param {string} code
 */
function selectCategory(code) {
  const key = String(code || '').trim().toUpperCase();
  selectedCategory = key === '' ? null : key;
  renderCategoryChips();
  renderMatrix();
  // ミニカレンダーが開いていれば ● を選択カテゴリの予約へ作り直す（件数は category パラメータで再取得）
  facilityCalendar.refreshCategory();
}

// ★ 時限（period）概念を廃止し、8:00〜18:00 の連続時間帯として扱う
const TIME_START_MIN = 8 * 60;   // 08:00
const TIME_END_MIN = 18 * 60;    // 18:00
// ★ 10分刻みルールは撤廃。クリックした空き帯域は 1時間ブロックとして初期化する
const SLOT_MIN = 60;
const TIME_SPAN = TIME_END_MIN - TIME_START_MIN;

/**
 * 分を 'HH:MM' 表記へ変換する
 * @param {number} totalMin
 */
function formatMinutesToTime(totalMin) {
  const h = String(Math.floor(totalMin / 60)).padStart(2, '0');
  const m = String(totalMin % 60).padStart(2, '0');
  return `${h}:${m}`;
}

/**
 * 'HH:MM' 表記を分数へ変換する
 * @param {string} hhmm
 */
function parseTimeToMinutes(hhmm) {
  const match = String(hhmm || '').match(/(\d{1,2}):(\d{2})/);
  if (!match) return -1;
  return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
}

/**
 * タイムライン上の位置 (百分率) を算出する
 * @param {number} minutes
 */
function timeToPercent(minutes) {
  const clamped = Math.min(TIME_END_MIN, Math.max(TIME_START_MIN, minutes));
  return ((clamped - TIME_START_MIN) / TIME_SPAN) * 100;
}

// 時間スケール（8時〜18時）: 本文グリッド線と同一の百分率位置で描画する
const TIME_START_H = Math.floor(TIME_START_MIN / 60);
const TIME_END_H = Math.floor(TIME_END_MIN / 60);

/**
 * 1時間刻みの垂直グリッド線 (8:00〜18:00 の 11本 = 0%〜100%)
 * ヘッダーと本文行で同一の位置に描画するため共用する（.grid-line-v は左辺 2px のみ）
 */
function gridLinesHtml() {
  const lineCount = TIME_END_H - TIME_START_H + 1;
  return Array.from({ length: lineCount }, (_, i) => {
    const pos = timeToPercent(TIME_START_MIN + i * 60);
    // 18:00（最後の線）は left:100% + 線幅2px がトラック外へはみ出し、横幅十分でも横スクロールバーが出るため track 内側（right:0）に描く
    const style = i === lineCount - 1 ? 'right:0' : `left:${pos}%`;
    return `<div class="grid-line-v absolute top-0 bottom-0 pointer-events-none" style="${style}"></div>`;
  }).join('');
}

// 時間ラベル（08:00〜17:00 を本文グリッド線と同一の % 位置に配置。18:00 は右端境界線のみ）
const timeScaleLabels = Array.from({ length: TIME_END_H - TIME_START_H }, (_, i) => {
  const hour = TIME_START_H + i;
  const pos = timeToPercent(hour * 60);
  return `<div class="absolute top-0 bottom-0 flex items-center pl-1.5" style="left:${pos}%">${String(hour).padStart(2, '0')}:00</div>`;
}).join('');

let reservationsCache = [];

/**
 * モジュールの初期化
 */
export function initFacilityModule() {
  const container = document.getElementById('view-facility');
  if (!container) return;

  container.innerHTML = `
    <!-- ヘッダー・日付コントロール（日付ナビ・新規予約・施設管理の高さを 2.4rem に統一）。
         ‹ [日付読み上げ] › は職員掲示板と同一の形（クリックでミニカレンダーを開閉、C キー）。
         ツールバーの「本日」ボタンは撤廃済み＝本日へは年月選択メニューの「本日へ」と T キーで戻る。
         native の date input は使わない（日付読み上げボタンとミニカレンダーで日を選ぶ） -->
    <div class="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 bg-surface-strong p-3 rounded-xl border border-divider">
      <h2 class="text-base font-bold text-main flex items-center gap-2 shrink-0">
        <i data-lucide="building-2" class="w-4 h-4 text-success"></i> 施設物品予約
      </h2>

      <div class="flex items-center gap-2 w-full sm:w-auto justify-end flex-wrap">
        <!-- ★ ‹ [日付] › を同一グループで隣接（職員掲示板と同一慣習）。日付は固定幅なので › を連打しても › が動かない -->
        <div class="flex items-center bg-surface rounded-lg border border-main shrink-0" id="facility-day-group">
          <button type="button" id="facility-prev-day" class="icon-btn icon-btn-fixed text-soft"
                  aria-label="前日（‹ ボタン）" title="前日（‹ ボタン）"><i data-lucide="chevron-left" class="w-4 h-4"></i></button>
          <button type="button" id="facility-day-current" class="day-readout day-nav-btn" data-day="${selectedDate}"
                  aria-expanded="false" aria-controls="facility-mini-cal"
                  aria-label="表示日（クリックでカレンダーを開く）" title="カレンダーを開く（C キー）"></button>
          <button type="button" id="facility-next-day" class="icon-btn icon-btn-fixed text-soft"
                  aria-label="翌日（› ボタン）" title="翌日（› ボタン）"><i data-lucide="chevron-right" class="w-4 h-4"></i></button>
        </div>

        <button type="button" id="facility-btn-create" class="btn-primary font-bold flex items-center gap-1.5 shrink-0">
          <i data-lucide="plus" class="w-4 h-4"></i> 新規予約
        </button>
        ${isKyomuUser() ? `
        <button type="button" id="facility-btn-manage" class="btn-secondary font-bold flex items-center gap-1.5 shrink-0" title="施設・備品の追加・改名・削除 (教務部のみ)">
          <i data-lucide="building-2" class="w-4 h-4"></i> 施設管理
        </button>` : ''}
      </div>
    </div>

    <!-- ★ カテゴリタブ（全教職員が表示。選択するとタイムライン行をそのカテゴリの施設へ絞り込む）。
         末尾の「カテゴリ管理」ボタンはシステム管理者 ADMIN のみ（カテゴリの追加・削除は ADMIN のみ）。
         チップの形はスケジュール部署カテゴリチップと同一（選択=実枠+リング、非選択=破線） -->
    <div id="facility-cat-chip-row" class="flex flex-wrap items-center gap-1.5 mt-2" role="tablist" aria-label="施設カテゴリ"></div>

    <!-- ★ ミニカレンダー（予約件数打点付き。年月部分はスケジュールのカレンダーと同じ形）。
         日付クリック（C キー）で開閉。年月ラベルクリックで年月選択メニュー（年 ‹ › + 12ヶ月 + 「本日へ」）がラベル直下に出る -->
    <div id="facility-mini-cal" class="hidden mt-2 mb-2 bg-surface-strong border border-divider rounded-xl p-3"></div>

    <!-- タイムラインマトリクス表示エリア (時間帯バンド表示) -->
    <div class="card p-4 overflow-hidden mt-4">
      <!-- 表は4面の実枠で囲む（border + border-main は readability R2 が 2px 実枠として復元）-->
      <div class="timeline-scroll-container overflow-x-auto overflow-y-auto border border-main rounded-xl"
           tabindex="0" role="region" aria-label="施設物品予約タイムライン（ホイール・矢印キーで上下にスクロール、時間ヘッダー行と施設名称列は固定）">
        <div class="min-w-[880px]">
          <!-- 時間スケールヘッダー（グリッド線は本文行と共用し、ラベルは同一 % 位置に配置。縦スクロールではヘッダー行が sticky で固定、横向きスライドでは施設名称列が sticky で左端固定） -->
          <div id="facility-time-header" class="flex h-10 items-stretch bg-surface-strong text-xs text-soft font-mono sticky top-0 z-20">
            <div class="w-40 shrink-0 border-r border-divider p-2 flex items-center font-bold text-soft font-sans facility-name-cell">施設名称</div>
            <div class="flex-1 relative">
              ${gridLinesHtml()}
              ${timeScaleLabels}
            </div>
          </div>
          <div id="facility-matrix-body" class="divide-y divide-divider">
            <div class="py-12 text-center text-muted text-xs">予約データを読み込み中...</div>
          </div>
        </div>
      </div>
    </div>

    <!-- モーダルダイアログ（統一仕様） -->
    <div id="facility-modal" class="modal-overlay hidden">
      <div class="modal-card">
        <div class="modal-header">
          <h3 class="modal-title"><i data-lucide="calendar-plus" class="w-5 h-5 text-success"></i> 施設・備品 新規予約</h3>
          <button type="button" id="facility-modal-close" class="modal-close modal-close-x" aria-label="閉じる" title="閉じる">
            <i data-lucide="x" class="w-5 h-5"></i>
          </button>
        </div>

        <form id="facility-form" class="modal-form">
          <div class="modal-body">
            <div class="space-y-4">
              <div>
            <label class="block text-xs font-bold text-soft mb-1">対象施設・備品 <span class="text-danger">*</span></label>
            <select id="facility-select" class="w-full bg-surface border border-main rounded-lg p-2 text-xs focus:outline-none focus-border-accent text-main" required>
            </select>
          </div>

          <div>
            <label class="block text-xs font-bold text-soft mb-1">利用日 <span class="text-danger">*</span></label>
            <input type="date" id="facility-date-input" class="w-full bg-surface border border-main rounded-lg p-2 text-xs focus:outline-none focus-border-accent text-main" value="${selectedDate}" required>
          </div>

          <div>
            <label class="block text-xs font-bold text-soft mb-1">利用開始・終了時刻 <span class="text-danger">*</span></label>
            <p class="text-[10px] text-muted mb-2">時限・期間の区切りや10分刻みの制約はなく、8:00〜18:00 の任意の時刻 (分単位) で予約できます。</p>
            <div class="grid grid-cols-2 gap-3 mb-2">
              <div>
                <span class="text-[10px] text-muted block mb-0.5">開始時刻</span>
                <input type="time" id="facility-start-time" class="w-full bg-surface border border-main rounded-lg p-2 text-xs text-main focus:outline-none focus-border-accent" value="08:50" required>
              </div>
              <div>
                <span class="text-[10px] text-muted block mb-0.5">終了時刻</span>
                <input type="time" id="facility-end-time" class="w-full bg-surface border border-main rounded-lg p-2 text-xs text-main focus:outline-none focus-border-accent" value="09:40" required>
              </div>
            </div>

            <div class="flex flex-wrap gap-1 items-center">
              <span class="text-[10px] text-muted mr-1">時短:</span>
              <button type="button" class="btn-duration text-[10px] bg-surface hover-surface-strong text-soft border border-main px-2 py-1 rounded" data-minutes="30">30分</button>
              <button type="button" class="btn-duration text-[10px] bg-surface hover-surface-strong text-soft border border-main px-2 py-1 rounded" data-minutes="60">1時間</button>
              <button type="button" class="btn-duration text-[10px] bg-surface hover-surface-strong text-soft border border-main px-2 py-1 rounded" data-minutes="90">1時間30分</button>
              <button type="button" class="btn-duration text-[10px] bg-surface hover-surface-strong text-soft border border-main px-2 py-1 rounded" data-minutes="120">2時間</button>
              <button type="button" class="btn-daylight text-[10px] bg-accent-inset hover-accent-soft text-accent-strong border border-accent-soft px-2 py-1 rounded font-bold" data-start="08:00" data-end="18:00">終日 (8:00-18:00)</button>
            </div>
          </div>

          <div>
            <label class="block text-xs font-bold text-soft mb-1">利用目的・件名 <span class="text-danger">*</span></label>
            <input type="text" id="facility-purpose-input" class="w-full bg-surface border border-main rounded-lg p-2 text-xs focus:outline-none focus-border-accent text-main" placeholder="例: 昼休み委員会集会、教務部定例会議" required>
          </div>

            </div>
          </div>
          <div class="modal-footer">
            <button type="button" id="facility-btn-cancel" class="modal-close btn-secondary py-2 px-4 text-xs">閉じる</button>
            <button type="submit" class="btn-primary py-2 px-4 text-xs font-bold">予約を確定する</button>
          </div>
        </form>
      </div>
    </div>
  `;

  // ★ 新規予約モーダルは body 直下の #modal-container へ移動する。#view-facility（.tab-view.active）
  //   のまま残すと、fadeIn アニメーション（forwards）が保持する transform が position:fixed の
  //   包含ブロックになり、背景スクリーム・ぼかしがビュー幅（実測 1160px／viewport 1280px）に切り取られる。
  //   予約詳細・マスタ管理モーダル（#modal-container 注入）と同じ配置にする。
  (document.getElementById('modal-container') || document.body).appendChild(document.getElementById('facility-modal'));

  bindEvents();
  // ‹ › の間の日付読み上げを本日から書き出す（native date input は撤廃済み）
  facilityCalendar.updateReadout();
  // ホイールは表の縦スクロールに使う（時間ヘッダー行と施設名称列は sticky で固定。横スクロールバーは Drag/バー操作で動かす）
  // マスタ管理モーダル (教務部) を初期生成し追加フォームを紐付ける
  ensureFacilityMasterDom();
  // 予約詳細モーダル (投稿者本人に変更・削除メニュー) を初期生成
  ensureReservationDetailDom();
  document.getElementById('facility-master-add-form')?.addEventListener('submit', submitFacilityMasterAdd);
  document.getElementById('facility-cat-add-form')?.addEventListener('submit', submitFacilityCategoryAdd);
  refreshLucideIcons();
  if (state.currentUser && state.authToken) {
    loadReservations();
  }
}

function bindEvents() {
  // ‹ [日付読み上げ] ›（職員掲示板と同一）。日付クリック（または C キー）でミニカレンダーを開閉
  // カレンダーは施設タブ自身の `facilityCalendar`（`facility-calendar.js`）が持つ。bulletin.module.js の関数は使わない（使えば未定義で落ちる）
  document.getElementById('facility-day-current')?.addEventListener('click', () => facilityCalendar.toggle());
  document.getElementById('facility-prev-day')?.addEventListener('click', () => changeDate(-1));
  document.getElementById('facility-next-day')?.addEventListener('click', () => changeDate(1));

  // ミニカレンダー（日付セル・年月 ‹ ›・年月選択メニュー）の操作紐付け
  facilityCalendar.bind();

  // キーボード操作（施設タブがアクティブな時のみ。C=カレンダー開閉、T=本日へ、Escape=閉じる）
  document.addEventListener('keydown', facilityKeyHandler);

  document.getElementById('facility-btn-create')?.addEventListener('click', () => {
    const dateInput = document.getElementById('facility-date-input');
    if (dateInput) dateInput.value = selectedDate;
    editingReservationId = null;
    openModal('facility-modal');
  });

  // 施設マスタ管理 (教務部 KYOMU のみヘッダーに出る)
  document.getElementById('facility-btn-manage')?.addEventListener('click', openFacilityMasterAdmin);

  // 終了時刻プリセット (開始時刻からの経過分数)
  document.querySelectorAll('.btn-duration').forEach(btn => {
    btn.addEventListener('click', () => {
      const minutes = parseInt(btn.getAttribute('data-minutes'), 10) || 60;
      const startInput = document.getElementById('facility-start-time');
      const endInput = document.getElementById('facility-end-time');
      if (!startInput || !endInput) return;

      const startMin = parseTimeToMinutes(startInput.value);
      if (startMin < 0) return;
      const endMin = Math.min(TIME_END_MIN, startMin + minutes);
      endInput.value = formatMinutesToTime(endMin);
    });
  });

  // 指定時間帯プリセット (終日など)
  document.querySelectorAll('.btn-daylight').forEach(btn => {
    btn.addEventListener('click', () => {
      const start = btn.getAttribute('data-start');
      const end = btn.getAttribute('data-end');
      const startInput = document.getElementById('facility-start-time');
      const endInput = document.getElementById('facility-end-time');

      if (startInput && start) startInput.value = start;
      if (endInput && end) endInput.value = end;
    });
  });


  const closeModalFn = () => closeModal('facility-modal');
  document.getElementById('facility-modal-close')?.addEventListener('click', closeModalFn);
  document.getElementById('facility-btn-cancel')?.addEventListener('click', closeModalFn);

  const form = document.getElementById('facility-form');
  if (form) {
    form.addEventListener('submit', handleCreateReservation);
  }
}

function changeDate(days) {
  // JST の日付キーとして加減算する (UTC ズレ防止)
  const base = new Date(`${selectedDate}T12:00:00+09:00`);
  base.setDate(base.getDate() + days);
  selectedDate = base.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
  facilityCalendar.updateReadout();
  facilityCalendar.syncMonth();   // カレンダーが開いていれば表示月・選択セルを表示日へ追従
  loadReservations();
}

/**
 * 施設・予約データのネスト解体パース処理
 */
export async function loadReservations() {
  if (!state.currentUser || !state.authToken) return;
  console.log(`[Facility] 日付: ${selectedDate} のロード開始`);

  // 1. 施設マスター取得（使用予約件数込み。マスタ管理UIと同一キャッシュ）
  await loadFacilities(true);

  // 1b. 施設カテゴリマスタ取得（カテゴリタブの並びと各カテゴリの施設数。全教職員が表示する）
  await loadFacilityCategories(true);
  renderCategoryChips();

  // 2. 予約サマリー取得＆深層データ抽出
  try {
    const data = await apiGet('/facilities/daily-overview', { date: selectedDate });
    console.log('[Facility] 生レスポンス:', data);

    let items = [];
    if (Array.isArray(data)) {
      items = data;
    } else if (data && typeof data === 'object') {
      items = data.facilitiesOverview || data.overview || data.reservations || data.data || [];
    }

    let extractedList = [];

    // ネストされた予約リストの展開（施設オブジェクト内に入っている場合も抽出）
    items.forEach(item => {
      if (item.reservations && Array.isArray(item.reservations) && item.reservations.length > 0) {
        item.reservations.forEach(sub => {
          extractedList.push({
            ...sub,
            facility_id: sub.facility_id || sub.resource_id || item.facility_id || item.id,
            facility_name: sub.facility_name || item.facility_name || item.name
          });
        });
      } else if (item.start_time || item.startTime || item.title || item.purpose) {
        extractedList.push(item);
      }
    });

    console.log('[Facility] 展開後の予約リスト:', extractedList);

    reservationsCache = extractedList.map(r => {
      const startTimeRaw = r.start_time || r.startTime || '';
      const endTimeRaw = r.end_time || r.endTime || '';

      let startMin = 0;
      let endMin = 0;

      if (startTimeRaw) {
        const match = startTimeRaw.match(/(\d{1,2}):(\d{2})/);
        if (match) startMin = parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
      }
      if (endTimeRaw) {
        const match = endTimeRaw.match(/(\d{1,2}):(\d{2})/);
        if (match) endMin = parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
      } else if (startMin > 0) {
        endMin = startMin + 40;
      }

      const timeRangeStr = (startMin > 0 && endMin > 0) ? `${formatMinutesToTime(startMin)} - ${formatMinutesToTime(endMin)}` : '';
      const fId = String(r.resource_id || r.facility_id || r.facilityId || r.resourceId || '');

      return {
        id: String(r.id || Math.random()),
        facilityId: fId,
        facilityName: r.facility_name || r.facilityName || '',
        period: Number(r.period || r.slot || 0),
        startMin,
        endMin,
        timeRangeStr,
        purpose: r.title || r.purpose || '予約あり',
        userId: String(r.user_id || r.userId || ''),
        userName: r.user_name || r.userName || '教員',
        avatarUrl: r.avatar_url || r.avatarUrl || null
      };
    });

    console.log('[Facility] キャッシュ作成完了:', reservationsCache);

  } catch (err) {
    console.warn('[Facility] 予約データ取得例外:', err.message);
  }

  // 表示日の予約件数をカレンダーの件数キャッシュへ反映（● が実件数へ追従）。
  // カテゴリタブで絞り込んでいる場合はそのカテゴリの施設だけで数える（ミニカレンダーの ● とタイムラインを一致させる）
  const visibleRows = visibleFacilities();
  const visibleIds = new Set(visibleRows.map((f) => f.id));
  const visibleNames = new Set(visibleRows.map((f) => f.name));
  const dayCount = selectedCategory
    ? reservationsCache.filter((r) => visibleIds.has(r.facilityId) || visibleNames.has(r.facilityName)).length
    : reservationsCache.length;
  facilityCalendar.markDayCount(selectedDate, dayCount);
  renderMatrix();
}

/**
 * タイムラインマトリクスの描画 (時限ではなく開始〜終了時刻のバンド表示)
 */
function renderMatrix() {
  const tbody = document.getElementById('facility-matrix-body');
  if (!tbody) return;

  // グリッド線はヘッダーと共用 (timeToPercent と同一 % 位置、.grid-line-v は左辺 2px のみ)

  // ★ カテゴリタブで絞り込んだ施設だけを行として出す（「すべて」なら全施設）
  const rows = visibleFacilities();
  if (rows.length === 0) {
    const label = selectedCategory ? `カテゴリ「${escapeHTML(categoryDisplayName(selectedCategory))}」` : '';
    tbody.innerHTML = `
      <div class="p-4 text-[12px] text-muted text-center">
        <p>${label ? `${label} に施設・備品がありません` : '施設・備品が登録されていません'}</p>
        ${isKyomuUser() ? '<p class="mt-1.5">ヘッダーの「施設管理」から追加できます</p>' : ''}
      </div>`;
    refreshLucideIcons();
    return;
  }

  tbody.innerHTML = rows.map(fac => {
    const facRes = reservationsCache.filter(r => {
      const isSameFacility = (
        r.facilityId === fac.id ||
        r.facilityName === fac.name ||
        (r.facilityId && fac.id && (r.facilityId === fac.id || fac.id.includes(r.facilityId) || r.facilityId.includes(fac.id)))
      );
      return isSameFacility;
    });

    const bands = facRes.map(res => {
      const s = res.startMin >= 0 ? res.startMin : TIME_START_MIN;
      const e = res.endMin > s ? res.endMin : s + 30;
      const left = timeToPercent(s);
      const width = Math.max(2, timeToPercent(e) - left);
      return `
        <div class="reservation-chip absolute top-1 bottom-1 rounded-lg px-2 py-1 text-[11px] bg-success-inset border border-success hover-border-success transition-all cursor-pointer overflow-hidden"
             style="left:${left}%; width:${width}%" data-res-id="${res.id}" title="${escapeHTML(res.purpose)} (${res.timeRangeStr})">
          <div class="font-bold text-success-strong truncate leading-tight">${escapeHTML(res.purpose)}</div>
          <div class="text-[10px] text-success font-mono flex items-center gap-1 mt-0.5">
            <span>${res.timeRangeStr || '予約中'}</span>
            ${userAvatarHtml({ name: res.userName, avatarUrl: res.avatarUrl, size: 'xs' })}
            <span class="text-success-strong truncate">${escapeHTML(res.userName)}</span>
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="flex hover-surface-soft transition-colors" data-facility-row="${fac.id}">
        <div class="w-40 shrink-0 p-3 font-bold text-main bg-surface-strong border-r border-divider flex items-center gap-2 facility-name-cell">
          <i data-lucide="${categoryIconName(fac.category)}" class="w-4 h-4 text-success"></i>
          <span class="truncate">${escapeHTML(fac.name)}</span>
        </div>
        <div class="flex-1 relative h-16 btn-quick-reserve-area cursor-crosshair" data-facility-id="${fac.id}">
          ${gridLinesHtml()}
          ${bands}
        </div>
      </div>
    `;
  }).join('');

  // バンドクリック → 予約詳細・キャンセル
  tbody.querySelectorAll('[data-res-id]').forEach(chip => {
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      openReservationDetail(chip.getAttribute('data-res-id'));
    });
  });

  // 空き時間帯クリック → クリック位置の時刻から予約作成モーダルを開く
  tbody.querySelectorAll('.btn-quick-reserve-area').forEach(area => {
    area.addEventListener('click', (e) => {
      const rect = area.getBoundingClientRect();
      const ratio = (e.clientX - rect.left) / rect.width;
      const rawMin = TIME_START_MIN + Math.round(ratio * TIME_SPAN);
      const snapped = Math.round(rawMin / SLOT_MIN) * SLOT_MIN;
      const startClamped = Math.min(TIME_END_MIN - SLOT_MIN, Math.max(TIME_START_MIN, snapped));
      const endClamped = Math.min(TIME_END_MIN, startClamped + SLOT_MIN);

      const selectFac = document.getElementById('facility-select');
      const startInput = document.getElementById('facility-start-time');
      const endInput = document.getElementById('facility-end-time');
      const dateInput = document.getElementById('facility-date-input');

      if (selectFac) selectFac.value = area.getAttribute('data-facility-id');
      if (startInput) startInput.value = formatMinutesToTime(startClamped);
      if (endInput) endInput.value = formatMinutesToTime(endClamped);
      if (dateInput) dateInput.value = selectedDate;

      editingReservationId = null;
      openModal('facility-modal');
    });
  });

  refreshLucideIcons();
}


/** 投稿者本人判定 (帯の予約者 == 現ユーザー) */
function isReservationAuthor(res) {
  const cu = state.currentUser;
  if (!cu || !res) return false;
  const myId = String(cu.id || cu._id || cu.user_id || '');
  const ownerId = String(res.userId || '');
  return Boolean(myId && ownerId && myId === ownerId);
}

/** モーダルの1項目へ文字列を設定する */
function setDetailField(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

/**
 * 帯クリック → 予約詳細モーダルを開く (投稿者本人にのみ 変更・削除 メニューを表示)
 * @param {string} resId
 */
function openReservationDetail(resId) {
  const res = reservationsCache.find((r) => String(r.id) === String(resId));
  if (!res) return;

  ensureReservationDetailDom();
  detailRes = res;

  const fac = facilities.find((f) => f.id === res.facilityId || f.name === res.facilityName);
  setDetailField('facility-detail-facility', fac ? fac.name : (res.facilityName || res.facilityId || '施設'));
  setDetailField('facility-detail-date', selectedDate);
  setDetailField('facility-detail-time', res.timeRangeStr || '指定なし');
  setDetailField('facility-detail-purpose', res.purpose || '施設利用');

  const posterEl = document.getElementById('facility-detail-poster');
  if (posterEl) {
    posterEl.innerHTML = userAvatarHtml({ name: res.userName, avatarUrl: res.avatarUrl, size: 'xs' })
      + `<span>${escapeHTML(res.userName || '教員')}</span>`;
  }

  const isAuthor = isReservationAuthor(res);
  document.getElementById('facility-detail-menu')?.classList.toggle('hidden', !isAuthor);
  document.getElementById('facility-detail-notice')?.classList.toggle('hidden', isAuthor);

  openModal('facility-detail-modal');
  refreshLucideIcons();
}

/** 詳細モーダルで開いている予約 */
let detailRes = null;
/** 編集中の予約ID (変更送信時は PUT で更新する) */
let editingReservationId = null;

/**
 * 予約詳細モーダル DOM (初回のみ生成)。投稿者本人にのみ 変更・削除 メニューを出す。
 */
function ensureReservationDetailDom() {
  if (document.getElementById('facility-detail-modal')) return;
  const container = document.getElementById('modal-container') || document.body;

  container.insertAdjacentHTML('beforeend', `
    <div id="facility-detail-modal" class="modal-overlay hidden">
      <div class="modal-card">
        <div class="modal-header">
          <h3 class="modal-title"><i data-lucide="calendar-check" class="w-5 h-5 text-success"></i> 予約詳細</h3>
          <button type="button" class="modal-close modal-close-x" id="facility-detail-close" aria-label="閉じる" title="閉じる">
            <i data-lucide="x" class="w-5 h-5"></i>
          </button>
        </div>
        <div class="modal-body">
          <div class="space-y-2 text-xs">
            <div class="flex justify-between gap-3 border-b border-divider pb-2">
              <span class="text-muted shrink-0">施設・備品</span>
              <span class="font-bold text-main text-right" id="facility-detail-facility"></span>
            </div>
            <div class="flex justify-between gap-3 border-b border-divider pb-2">
              <span class="text-muted shrink-0">利用日</span>
              <span class="font-bold text-main font-mono text-right" id="facility-detail-date"></span>
            </div>
            <div class="flex justify-between gap-3 border-b border-divider pb-2">
              <span class="text-muted shrink-0">時間帯</span>
              <span class="font-bold text-main font-mono text-right" id="facility-detail-time"></span>
            </div>
            <div class="flex justify-between gap-3 border-b border-divider pb-2">
              <span class="text-muted shrink-0">利用目的</span>
              <span class="font-bold text-main text-right" id="facility-detail-purpose"></span>
            </div>
            <div class="flex justify-between gap-3 items-center">
              <span class="text-muted shrink-0">予約者</span>
              <span class="text-main flex items-center gap-1.5 justify-end" id="facility-detail-poster"></span>
            </div>
          </div>

          <!-- 投稿者本人にのみ表示する変更・削除メニュー -->
          <div id="facility-detail-menu" class="hidden mt-3 p-3 rounded-xl border border-divider bg-inset">
            <div class="text-[11px] font-bold text-soft mb-2 flex items-center gap-1.5">
              <i data-lucide="wrench" class="w-3.5 h-3.5 text-accent"></i> 予約者メニュー
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" id="facility-detail-edit" class="btn-secondary py-1.5 px-3 text-xs font-bold flex items-center gap-1.5">
                <i data-lucide="pen-line" class="w-3.5 h-3.5"></i> 変更
              </button>
              <button type="button" id="facility-detail-delete" class="btn-danger py-1.5 px-3 text-xs font-bold flex items-center gap-1.5">
                <i data-lucide="trash-2" class="w-3.5 h-3.5"></i> 削除
              </button>
            </div>
          </div>
          <p id="facility-detail-notice" class="text-[11px] text-muted mt-3">
            変更・削除は予約を投稿した本人のみ利用できます。
          </p>
        </div>
        <div class="modal-footer">
          <button type="button" id="facility-detail-dismiss" class="modal-close btn-secondary py-2 px-4 text-xs">閉じる</button>
        </div>
      </div>
    </div>
  `);

  const closeFn = () => closeModal('facility-detail-modal');
  document.getElementById('facility-detail-close')?.addEventListener('click', closeFn);
  document.getElementById('facility-detail-dismiss')?.addEventListener('click', closeFn);
  document.getElementById('facility-detail-edit')?.addEventListener('click', startEditFromDetail);
  document.getElementById('facility-detail-delete')?.addEventListener('click', deleteFromDetail);
}

/**
 * 変更メニュー → 予約フォームへ既存内容を入力して開く (送信で PUT 更新)
 */
function startEditFromDetail() {
  const res = detailRes;
  if (!res) return;
  closeModal('facility-detail-modal');

  const selectFac = document.getElementById('facility-select');
  const startInput = document.getElementById('facility-start-time');
  const endInput = document.getElementById('facility-end-time');
  const dateInput = document.getElementById('facility-date-input');
  const purposeInput = document.getElementById('facility-purpose-input');

  if (selectFac && res.facilityId) selectFac.value = res.facilityId;
  if (dateInput) dateInput.value = selectedDate;
  if (startInput) startInput.value = formatMinutesToTime(res.startMin);
  if (endInput) endInput.value = formatMinutesToTime(res.endMin);
  if (purposeInput) purposeInput.value = res.purpose || '';

  editingReservationId = String(res.id);
  openModal('facility-modal');
  refreshLucideIcons();
  showToast('予約内容を編集できます。内容を確認して「予約を確定する」で更新してください。', 'info');
}

/**
 * 削除メニュー → DELETE 呼び出し後にタイムラインを再読込
 */
function deleteFromDetail() {
  const res = detailRes;
  if (!res) return;
  closeModal('facility-detail-modal');

  apiDelete(`/facilities/reservations/${res.id}`)
    .then(() => {
      showToast('予約をキャンセルしました', 'success');
      loadReservations();
    })
    .catch((err) => {
      console.warn('[Facility] キャンセルAPI失敗:', err.message);
      showToast(err.message || '予約をキャンセルできませんでした', 'error');
    });
}

async function handleCreateReservation(e) {
  e.preventDefault();

  const facilityId = document.getElementById('facility-select')?.value;
  const date = document.getElementById('facility-date-input')?.value || selectedDate;
  const startTimeVal = document.getElementById('facility-start-time')?.value;
  const endTimeVal = document.getElementById('facility-end-time')?.value;
  const purpose = document.getElementById('facility-purpose-input')?.value.trim();

  if (!facilityId || !startTimeVal || !endTimeVal || !purpose) {
    showToast('すべての必須項目を入力してください', 'warning');
    return;
  }

  if (startTimeVal >= endTimeVal) {
    showToast('終了時刻は開始時刻より後に設定してください', 'warning');
    return;
  }

  const startTime = `${date} ${startTimeVal}:00`;
  const endTime = `${date} ${endTimeVal}:00`;

  const payload = {
    facility_id: facilityId,
    facilityId: facilityId,
    resource_id: facilityId,
    resourceId: facilityId,
    title: purpose,
    purpose: purpose,
    target_date: date,
    targetDate: date,
    start_time: startTime,
    startTime: startTime,
    end_time: endTime,
    endTime: endTime
  };

  try {
    if (editingReservationId) {
      await apiPut(`/facilities/reservations/${editingReservationId}`, payload);
      showToast('予約を更新しました', 'success');
    } else {
      await apiPost('/facilities/reservations', payload);
    }
    editingReservationId = null;
    closeModal('facility-modal');
    document.getElementById('facility-form')?.reset();
    
    selectedDate = date;
    facilityCalendar.updateReadout();
    facilityCalendar.syncMonth();   // カレンダーが開いていれば表示日へ追従
    await loadReservations();
  } catch (err) {
    console.error('[Facility] 予約投稿エラー:', err);
    const errMsg = err.message || '重複予約があるため登録できません。';
    showToast(errMsg, 'error');
    alert(`【予約登録エラー】\n${errMsg}`);
  }
}

/** タイムライン行のアイコン (resources.category キーに対応) */
function getFacilityIcon(category) {
  switch (String(category || '').toUpperCase()) {
    case 'GYM': return 'activity';
    case 'OUTDOOR': return 'sun';
    case 'EQUIPMENT': return 'monitor';
    case 'SPECIAL': return 'monitor';
    case 'VEHICLE': return 'bus';
    case 'ROOM': return 'users';
    default: return 'building';
  }
}

/* ==========================================================================
 * 施設・備品マスタ管理 (教務部 KYOMU のみ・追加・改名・削除)
 * 改名は既存予約の表示へ即反映 (予約は施設ID参照)。削除は有効な予約が残ると 409 で拒否される。
 * ======================================================================== */

/** カテゴリ select の options HTML（カテゴリマスタの name を優先。マスタ未取得時は CATEGORY_LABELS へフォールバック） */
function categoryOptionsHtml(selected = 'ROOM') {
  const sel = String(selected || 'ROOM').trim().toUpperCase();
  const rows = facilityCategories.length > 0
    ? facilityCategories.map((c) => ({ code: c.code, label: c.name }))
    : CATEGORY_KEYS.map((key) => ({ code: key, label: CATEGORY_LABELS[key] }));
  // 未登録コードを選ぶ施設があっても選択が壊れないよう末尾に補う
  if (sel && !rows.some((r) => r.code === sel)) rows.push({ code: sel, label: CATEGORY_LABELS[sel] || sel });
  return rows.map((r) => `<option value="${r.code}"${r.code === sel ? ' selected' : ''}>${escapeHTML(r.label)}</option>`).join('');
}

/** ADMIN 用の施設カテゴリマスタ区画 HTML（カテゴリタブ自体は全教職員が表示する） */
function facilityCategoryAdminHtml() {
  return `
  <!-- ★ 施設カテゴリマスタ（システム管理者 ADMIN のみ・追加・削除）。タブ自体は全教職員が表示する -->
  <div id="facility-cat-admin-section" class="mt-3 pt-3 border-t border-divider">
    <div class="text-[11px] font-bold text-accent-strong mb-2 flex items-center gap-1.5">
      <i data-lucide="tags" class="w-3.5 h-3.5 text-accent"></i> 施設カテゴリマスタ（システム管理者 ADMIN のみ）
    </div>
    <div class="p-2 rounded-lg bg-accent-inset border border-accent-soft text-[11px] text-accent-strong mb-2">
      カテゴリタブは<b>全教職員</b>が見られます（追加・削除は <b>ADMIN のみ</b>）。
      カテゴリ名は <b>${FACILITY_CATEGORY_NAME_MAX} 文字以内</b>、code は日本語名からも作れる <b>CAT_n</b> を自動採番。
      <b>施設が残るカテゴリは削除できません</b>（先に施設を他カテゴリへ移動・削除してください）。
    </div>
    <form id="facility-cat-add-form" class="flex flex-wrap items-end gap-2 mb-2">
      <div class="flex-1 min-w-[170px]">
        <label class="block text-xs font-bold text-soft mb-1">カテゴリ名（${FACILITY_CATEGORY_NAME_MAX}文字以内） <span class="text-danger">*</span></label>
        <input id="facility-cat-add-name" maxlength="${FACILITY_CATEGORY_NAME_MAX}" required class="w-full bg-surface border border-main rounded-lg p-2 text-xs focus:outline-none focus-border-accent text-main" placeholder="例: 音楽室、武道場">
      </div>
      <button type="submit" class="btn-primary py-2 px-3 text-xs font-bold flex items-center gap-1">
        <i data-lucide="plus" class="w-3.5 h-3.5"></i> 追加
      </button>
    </form>
    <div id="facility-cat-list" class="space-y-2"></div>
  </div>`;
}

/**
 * ADMIN 用のカテゴリマスタ区画をモーダルへ補完する。
 * 初期生成時は未ログイン (role 不明) のため ADMIN 区画が欠ける → ADMIN として開いた時に追補する
 */
function ensureFacilityCategoryAdminSection() {
  if (!isSystemAdminUser()) return;
  const body = document.querySelector('#facility-master-modal .modal-body');
  if (!body || body.querySelector('#facility-cat-add-form')) return;
  body.insertAdjacentHTML('beforeend', facilityCategoryAdminHtml());
  body.querySelector('#facility-cat-add-form')?.addEventListener('submit', submitFacilityCategoryAdd);
  refreshLucideIcons();
}

/** マスタ管理モーダル DOM (初回のみ生成) */
function ensureFacilityMasterDom() {
  if (document.getElementById('facility-master-modal')) return;
  const container = document.getElementById('modal-container') || document.body;

  container.insertAdjacentHTML('beforeend', `
    <div id="facility-master-modal" class="modal-overlay hidden">
      <div class="modal-card">
        <div class="modal-header">
          <h3 class="modal-title"><i data-lucide="building-2" class="w-5 h-5 text-accent"></i> 施設・備品マスタ管理</h3>
          <button type="button" class="modal-close modal-close-x" aria-label="閉じる" title="閉じる">
            <i data-lucide="x" class="w-5 h-5"></i>
          </button>
        </div>
        <div class="modal-body">
          <div class="p-2 rounded-lg bg-info-soft border border-info-soft text-[11px] text-info-strong mb-3">
            施設・備品マスタは<b>教務部 (KYOMU)</b> のみ追加・改名・削除できます。改名は既存予約の表示へ即座に反映されます。
            <b>有効な予約が残る施設は削除できません</b>（先に予約をキャンセルしてください）。削除するとキャンセル済みの予約履歴も除去されます。
            <b>▲▼ で並び順を変更</b>できます（この順がタイムラインの行順・予約フォームの施設一覧順になります）。
          </div>
          <form id="facility-master-add-form" class="flex flex-wrap items-end gap-2 mb-3">
            <div class="flex-1 min-w-[170px]">
              <label class="block text-xs font-bold text-soft mb-1">施設・備品名（${FACILITY_NAME_MAX}文字以内） <span class="text-danger">*</span></label>
              <input id="facility-master-add-name" maxlength="${FACILITY_NAME_MAX}" required class="w-full bg-surface border border-main rounded-lg p-2 text-xs focus:outline-none focus-border-accent text-main" placeholder="例: 第三会議室、PC教室B">
            </div>
            <div class="w-48">
              <label class="block text-xs font-bold text-soft mb-1">カテゴリ</label>
              <select id="facility-master-add-category" class="w-full bg-surface border border-main rounded-lg p-2 text-xs focus:outline-none focus-border-accent text-main">${categoryOptionsHtml('ROOM')}</select>
            </div>
            <button type="submit" class="btn-primary py-2 px-3 text-xs font-bold flex items-center gap-1">
              <i data-lucide="plus" class="w-3.5 h-3.5"></i> 追加
            </button>
          </form>
          <div id="facility-master-list" class="space-y-2"></div>
          ${isSystemAdminUser() ? facilityCategoryAdminHtml() : ''}
        </div>
        <div class="modal-footer">
          <button type="button" class="modal-close btn-primary py-2 px-4 text-xs font-bold">閉じる</button>
        </div>
      </div>
    </div>
  `);
}

/** マスタ一覧（教務部用の編集行＋予約使用件数バッジ）を描画する */
function renderFacilityMasterList() {
  const holder = document.getElementById('facility-master-list');
  if (!holder) return;

  if (facilities.length === 0) {
    holder.innerHTML = '<div class="p-3 text-xs text-muted text-center">施設・備品がありません。上のフォームから追加してください。</div>';
    refreshLucideIcons();
    return;
  }

  holder.innerHTML = facilities.map((f, i) => `
    <div class="facility-master-row flex flex-wrap items-center gap-2 p-2 rounded-lg border border-divider bg-surface-soft" data-facility-master-id="${f.id}">
      <span class="flex items-center gap-0.5 shrink-0" title="タイムラインの第 ${i + 1} 行">
        <span data-pos="${i + 1}" class="text-[11px] font-bold text-soft w-5 text-right">${i + 1}</span>
        <button type="button" data-action="up" class="icon-btn icon-btn-fixed text-soft" aria-label="${escapeHTML(f.name)} を上へ移動" title="上へ移動${i > 0 ? ` (第 ${i} 行へ)` : ''}"${i === 0 ? ' disabled' : ''}>
          <i data-lucide="arrow-up" class="w-3.5 h-3.5"></i>
        </button>
        <button type="button" data-action="down" class="icon-btn icon-btn-fixed text-soft" aria-label="${escapeHTML(f.name)} を下へ移動" title="下へ移動${i < facilities.length - 1 ? ` (第 ${i + 2} 行へ)` : ''}"${i === facilities.length - 1 ? ' disabled' : ''}>
          <i data-lucide="arrow-down" class="w-3.5 h-3.5"></i>
        </button>
      </span>
      <input type="text" data-field="name" value="${escapeHTML(f.name)}" maxlength="${FACILITY_NAME_MAX}" class="w-44 bg-surface border border-main rounded p-1.5 text-xs focus:outline-none focus-border-accent text-main" required>
      <select data-field="category" class="w-48 bg-surface border border-main rounded p-1.5 text-xs focus:outline-none focus-border-accent text-main">${categoryOptionsHtml(f.category)}</select>
      <span data-badge class="text-[10px] text-muted shrink-0" title="有効予約 ${f.reservation_count || 0} 件 / キャンセル履歴含む ${f.reservation_total || 0} 件">
        <i data-lucide="calendar-check" class="w-3 h-3 inline"></i> 有効予約 ${f.reservation_count || 0} 件
      </span>
      <button type="button" data-action="save" class="btn-secondary py-1 px-2.5 text-[11px] rounded flex items-center gap-1">
        <i data-lucide="save" class="w-3 h-3"></i> 保存
      </button>
      <button type="button" data-action="delete" class="btn-secondary py-1 px-2.5 text-[11px] rounded flex items-center gap-1 text-danger-strong">
        <i data-lucide="trash-2" class="w-3 h-3"></i> 削除
      </button>
    </div>
  `).join('');

  bindFacilityMasterRows(holder);
  refreshLucideIcons();
}

/** 各行の「保存」「削除」ボタンを紐付ける */
function bindFacilityMasterRows(holder) {
  holder.querySelectorAll('.facility-master-row').forEach((row) => {
    const id = String(row.dataset.facilityMasterId);

    row.querySelector('[data-action=save]').addEventListener('click', async () => {
      const name = row.querySelector('[data-field=name]').value.trim();
      const category = row.querySelector('[data-field=category]').value;
      if (!name) { showToast('施設・備品名を入力してください。', 'error'); return; }

      try {
        await apiPut(`/facilities/${id}`, { name, category });
        showToast(`施設「${name}」を変更しました。`, 'success');
        await loadFacilities(true);
        renderFacilityMasterList();
        renderMatrix();
      } catch (e) {
        showToast(`変更に失敗しました: ${e.message}`, 'error');
      }
    });

    row.querySelector('[data-action=delete]').addEventListener('click', async () => {
      const target = facilities.find((f) => String(f.id) === id);
      const active = target ? Number(target.reservation_count) || 0 : 0;
      const history = target ? Number(target.reservation_total) || 0 : 0;

      if (active > 0) {
        showToast(`「${target ? target.name : ''}」は有効な予約が ${active} 件残っているため削除できません。先に予約をキャンセルしてください。`, 'error');
        return;
      }

      const message = history > 0
        ? `「${target ? target.name : 'この施設'}」はキャンセル済みの予約履歴が ${history} 件あります。削除すると履歴も除去されます。削除しますか？`
        : `「${target ? target.name : 'この施設'}」を削除しますか？`;
      if (!window.confirm(message)) return;

      try {
        await apiDelete(`/facilities/${id}`);
        showToast(`施設「${target ? target.name : ''}」を削除しました。`, 'success');
        await loadFacilities(true);
        renderFacilityMasterList();
        renderMatrix();
      } catch (e) {
        showToast(`削除に失敗しました: ${e.message}`, 'error');
      }
    });

    // ▲▼ 行入れ替え (並び順はタイムライン行順・予約フォーム select 順へ反映される)
    row.querySelector('[data-action=up]')?.addEventListener('click', () => moveFacilityRow(id, -1));
    row.querySelector('[data-action=down]')?.addEventListener('click', () => moveFacilityRow(id, 1));
  });
}

/** 施設カテゴリ一覧（ADMIN 用の削除ボタン付き。カテゴリタブの並び順はこの順） */
function renderFacilityCategoryList() {
  const holder = document.getElementById('facility-cat-list');
  if (!holder) return;

  if (facilityCategories.length === 0) {
    holder.innerHTML = '<div class="p-3 text-xs text-muted text-center">カテゴリがありません。上のフォームから追加してください。</div>';
    refreshLucideIcons();
    return;
  }

  holder.innerHTML = facilityCategories.map((c, i) => `
    <div class="facility-cat-row flex flex-wrap items-center gap-2 p-2 rounded-lg border border-divider bg-surface-soft" data-facility-category-code="${escapeHTML(c.code)}">
      <span class="text-[11px] font-bold text-soft w-5 text-right">${i + 1}</span>
      <i data-lucide="${c.icon}" class="w-3.5 h-3.5 text-accent shrink-0"></i>
      <span class="text-xs font-bold text-main shrink-0">${escapeHTML(c.name)}</span>
      <span class="text-[10px] font-mono text-muted shrink-0">code=${escapeHTML(c.code)}</span>
      <span class="text-[10px] text-muted shrink-0" title="このカテゴリの施設・備品数">施設 ${c.facility_count} 件</span>
      ${c.registered ? '' : '<span class="text-[10px] text-muted">(コードのみ・未登録)</span>'}
      <button type="button" data-action="delete-cat" class="btn-secondary py-1 px-2.5 text-[11px] rounded flex items-center gap-1 text-danger-strong ml-auto">
        <i data-lucide="trash-2" class="w-3 h-3"></i> 削除
      </button>
    </div>`).join('');

  holder.querySelectorAll('[data-action=delete-cat]').forEach((btn) => {
    const code = String(btn.closest('.facility-cat-row').getAttribute('data-facility-category-code') || '');
    btn.addEventListener('click', () => deleteFacilityCategoryRow(code));
  });
  refreshLucideIcons();
}

/** カテゴリを追加する (システム管理者 ADMIN のみ)。code は日本語名からも作れる CAT_n を自動採番 */
async function submitFacilityCategoryAdd(event) {
  event.preventDefault();
  if (!isSystemAdminUser()) {
    showToast('カテゴリの追加はシステム管理者 (ADMIN) のみです。', 'error');
    return;
  }

  const nameInput = document.getElementById('facility-cat-add-name');
  const name = nameInput ? nameInput.value.trim() : '';
  if (!name) { showToast('カテゴリ名を入力してください。', 'error'); return; }
  if (name.length > FACILITY_CATEGORY_NAME_MAX) {
    showToast(`カテゴリ名は ${FACILITY_CATEGORY_NAME_MAX} 文字以内です。`, 'error');
    return;
  }

  try {
    const res = await apiPost('/facilities/categories', { name, code: name });
    showToast(res.message || `カテゴリ「${name}」を追加しました。`, 'success');
    if (nameInput) nameInput.value = '';
    await loadFacilityCategories(true);
    renderFacilityCategoryList();
    renderCategoryChips();
    // カテゴリ select (マスタ行・追加フォーム) へ新カテゴリを反映する
    renderFacilityMasterList();
    renderMatrix();
  } catch (e) {
    showToast(`追加に失敗しました: ${e.message}`, 'error');
  }
}

/** カテゴリを削除する (システム管理者 ADMIN のみ)。施設が残るカテゴリは削除できない */
async function deleteFacilityCategoryRow(code) {
  if (!isSystemAdminUser()) {
    showToast('カテゴリの削除はシステム管理者 (ADMIN) のみです。', 'error');
    return;
  }

  const row = facilityCategories.find((c) => c.code === code);
  const label = row ? row.name : code;
  const count = row ? Number(row.facility_count) || 0 : 0;

  if (count > 0) {
    showToast(`カテゴリ「${label}」には施設・備品が ${count} 件残っているため削除できません。先に他カテゴリへ移動してください。`, 'error');
    return;
  }
  if (!window.confirm(`カテゴリ「${label}」を削除しますか？`)) return;

  try {
    const res = await apiDelete(`/facilities/categories/${code}`);
    showToast(res.message || `カテゴリ「${label}」を削除しました。`, 'success');
    await loadFacilityCategories(true);
    renderFacilityCategoryList();
    renderCategoryChips();
    renderFacilityMasterList();
    renderMatrix();
  } catch (e) {
    showToast(`削除に失敗しました: ${e.message}`, 'error');
  }
}

/**
 * 施設行を 1 つ上下へ移動し、新しい並び順をサーバーへ保存する
 * @param {string} id 移動する施設 ID
 * @param {number} dir -1 = 上へ / 1 = 下へ
 */
async function moveFacilityRow(id, dir) {
  const idx = facilities.findIndex((f) => String(f.id) === String(id));
  const target = idx + dir;
  if (idx < 0 || target < 0 || target >= facilities.length) return;

  const moved = facilities[idx];
  const ids = facilities.map((f) => String(f.id));
  [ids[idx], ids[target]] = [ids[target], ids[idx]];

  try {
    const res = await apiPut('/facilities/order', { ids });
    const serverList = (res && (res.facilities || res.data)) || null;
    if (Array.isArray(serverList) && serverList.length === facilities.length) {
      facilities = serverList.map((f) => normalizeFacilityRow(f));
    } else {
      // サーバー一覧が返らない場合のみ楽観更新で整える
      facilities.splice(target, 0, facilities.splice(idx, 1)[0]);
    }
    showToast(`「${moved.name}」を第 ${target + 1} 行目へ移動しました。`, 'success');
    renderFacilitySelect();
    renderMatrix();
    renderFacilityMasterList();
  } catch (e) {
    showToast(`並び順の変更に失敗しました: ${e.message}`, 'error');
  }
}

/** 施設追加フォーム (教務部 KYOMU) */
async function submitFacilityMasterAdd(event) {
  event.preventDefault();
  if (!isKyomuUser()) {
    showToast('施設マスタの追加は教務部 (KYOMU) のみです。', 'error');
    return;
  }

  const nameInput = document.getElementById('facility-master-add-name');
  const categoryInput = document.getElementById('facility-master-add-category');
  const name = nameInput ? nameInput.value.trim() : '';
  const category = categoryInput ? categoryInput.value : 'ROOM';

  if (!name) { showToast('施設・備品名を入力してください。', 'error'); return; }

  try {
    const res = await apiPost('/facilities', { name, category });
    showToast(res.message || `施設「${name}」を追加しました。`, 'success');
    if (nameInput) nameInput.value = '';
    await loadFacilities(true);
    renderFacilityMasterList();
    renderMatrix();
  } catch (e) {
    showToast(`追加に失敗しました: ${e.message}`, 'error');
  }
}

/** 施設マスタ管理モーダルを開く (教務部のみ。ADMIN にはカテゴリマスタ区画も出る) */
export function openFacilityMasterAdmin() {
  if (!isKyomuUser()) {
    showToast('施設マスタの追加・改名・削除は教務部 (KYOMU) のみです。', 'error');
    return;
  }
  ensureFacilityMasterDom();
  renderFacilityMasterList();
  if (isSystemAdminUser()) {
    ensureFacilityCategoryAdminSection();
    renderFacilityCategoryList();
  }
  openModal('facility-master-modal');
  refreshLucideIcons();
}

/** マスタ管理モーダルが開いている場合に一覧を再描画する (socket 通知用) */
export function refreshFacilityMasterUI() {
  const modal = document.getElementById('facility-master-modal');
  if (modal && !modal.classList.contains('hidden')) {
    renderFacilityMasterList();
    if (isSystemAdminUser()) {
      ensureFacilityCategoryAdminSection();
      renderFacilityCategoryList();
    }
  }
}

/**
 * カテゴリマスタ変更の socket 通知受信処理 (タブ・カテゴリ select・マスタ行を再描画)
 * @returns {Promise<void>}
 */
export async function refreshFacilityCategoryUI() {
  await loadFacilityCategories(true);
  renderCategoryChips();
  renderFacilitySelect();
  renderMatrix();
  refreshFacilityMasterUI();
}
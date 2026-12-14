/**
 * ISSystem 定期考査 モジュールシェル
 * サイドメニュー「定期考査」の画面骨格・サブタブ・考査ボード読み込み・権限表示
 * メニュー順（教務）: 基本情報の登録 → 年間考査計画 → 実施科目の決定 →
 * 出張等の登録 → 時間割の作成 → 教室割の作成 → 監督割の作成（+ 公表ビュー）
 * ※ 出張等の登録は時間割の作成より前（出張中の先生の試験を同日に入れないため）
 * 考査の登録は年間考査計画タブへ統合済み（独立タブを持たない）
 */

import { state } from '../../state.js';
import { refreshLucideIcons, setupFolderTabScroll, showToast } from '../../ui-helpers.js';
import { socketClient } from '../../socket.js';
import { examStore, examApi, loadBoard, resolveActiveExamId, isKyomuUser, syncRoleKyomu } from './exam.shared.js';
import { renderPlanTab, bindPlanTab } from './exam.plan.ui.js';
import { renderBasicTab, bindBasicTab, releaseBasicLocks } from './exam.basic.ui.js';
import { renderDecisionTab, bindDecisionTab } from './exam.decision.ui.js';
import { renderTimetableTab, bindTimetableTab, resetTimetableState } from './exam.timetable.ui.js';
import { renderRoomTab, bindRoomTab } from './exam.room.ui.js';
import { renderTripTab, bindTripTab } from './exam.trip.ui.js';
import { renderProctorTab, bindProctorTab } from './exam.proctor.ui.js';
import { renderPublishedTab, bindPublishedTab } from './exam.view.ui.js';

const SUB_TABS = [
  { id: 'basic', label: '基本情報の登録', icon: 'library' },
  { id: 'plan', label: '年間考査計画', icon: 'calendar-range' },
  { id: 'decision', label: '実施科目の決定', icon: 'stamp', openToAll: true },
  { id: 'trip', label: '出張等の登録', icon: 'plane' },
  { id: 'timetable', label: '時間割の作成', icon: 'grid-3x3' },
  { id: 'room', label: '教室割の作成', icon: 'layout-grid' },
  { id: 'proctor', label: '監督割の作成', icon: 'shield-check' },
  { id: 'view', label: '公表・自分の担当', icon: 'eye', openToAll: true },
];

/**
 * 現在ロールで表示可能なサブタブ
 * 教務権限者: 7つの作成メニュー + 公表ビュー、一般教員: 公表ビューのみ
 */
function visibleSubTabs() {
  const kyomu = isKyomuUser();
  return SUB_TABS.filter((t) => kyomu || t.openToAll);
}

/** examStore.sub を表示可能なサブタブに正規化する（教務=先頭メニュー、教員=公表ビュー） */
function ensureSubTab() {
  const kyomu = isKyomuUser();
  if (!visibleSubTabs().some((t) => t.id === examStore.sub)) {
    examStore.sub = kyomu ? visibleSubTabs()[0].id : 'view';
  }
}


const RENDERERS = {
  plan: { render: renderPlanTab, bind: bindPlanTab },
  basic: { render: renderBasicTab, bind: bindBasicTab },
  decision: { render: renderDecisionTab, bind: bindDecisionTab },
  timetable: { render: renderTimetableTab, bind: bindTimetableTab },
  room: { render: renderRoomTab, bind: bindRoomTab },
  trip: { render: renderTripTab, bind: bindTripTab },
  proctor: { render: renderProctorTab, bind: bindProctorTab },
  view: { render: renderPublishedTab, bind: bindPublishedTab },
};

let panels = {};

/** 考査ボードの再取得＋ヘッダ/パネル再描画 */
async function reload() {
  const board = await loadBoard(examStore.examId);
  renderHeader();
  renderActivePanel();
  return board;
}

function renderActivePanel() {
  ensureSubTab();
  const sub = examStore.sub;
  for (const t of SUB_TABS) {
    const p = panels[t.id];
    if (p) p.classList.toggle('hidden', t.id !== sub);
  }
  const panel = panels[sub];
  const r = RENDERERS[sub];
  if (!panel || !r) return;
  r.render(panel);
  r.bind(panel, reload);
  refreshLucideIcons();
}

function renderHeader() {
  const bar = document.getElementById('exam-header-bar');
  if (!bar) return;
  bar.innerHTML = `
    <div class="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3">
      <div>
        <h2 class="text-lg font-bold text-main flex items-center gap-2">
          <i data-lucide="file-spreadsheet" class="w-5 h-5 text-warning"></i> 定期考査
        </h2>
      </div>
    </div>
  `;
  refreshLucideIcons();
}

/** サブタブはフォルダ見出しタブ（folder-tabs コンポーネント、components.css 末尾）:
    上角のみ丸め、活性タブはせり出して下の面板（#exam-panels.folder-tabs__panel）と
    同色でシームレスに融合。1行横スクロール、はみ出し時のみ chevron が出る
    （setupFolderTabScroll が計測）。状態は [aria-selected] で表現
    （role=tab/tablist・data-subtab・ID は従来どおり不変）。 */
function renderSubTabs() {
  const bar = document.getElementById('exam-subtabs');
  if (!bar) return;
  const tabs = visibleSubTabs().map(
    (t) => `<button type="button" data-subtab="${t.id}" role="tab" aria-selected="${t.id === examStore.sub}"
        aria-controls="exam-panel-${t.id}" class="folder-tabs__btn text-xs">
        <i data-lucide="${t.icon}" class="w-4 h-4"></i>
        <span>${t.label}</span>
      </button>`
  ).join('');
  const note = isKyomuUser()
    ? ''
    : '<span class="folder-tabs__note text-[10px] text-muted">作成メニューは教務権限者のみ</span>';
  bar.innerHTML = `
    <button type="button" class="folder-tabs__nav" data-folder-nav="prev" aria-label="タブを左へスクロール" hidden><i data-lucide="chevron-left" class="w-4 h-4"></i></button>
    <div class="folder-tabs__list" role="tablist" aria-label="考査サブタブ">${tabs}</div>
    <button type="button" class="folder-tabs__nav" data-folder-nav="next" aria-label="タブを右へスクロール" hidden><i data-lucide="chevron-right" class="w-4 h-4"></i></button>
    ${note}`;
  refreshLucideIcons();
  setupFolderTabScroll(bar);
}


export function initExamModule() {
  const container = document.getElementById('view-exam');
  if (!container) return;

  // ロールで教務権限を判定し、初期サブタブを選ぶ（教務=基本情報の登録、教員=公表ビュー）
  syncRoleKyomu();
  examStore.sub = isKyomuUser() ? 'basic' : 'view';

  container.innerHTML = `
    <div id="exam-header-bar" class="bg-surface-strong p-4 rounded-xl border border-divider space-y-1"></div>
    <div id="exam-subtabs" class="folder-tabs"></div>
    <div id="exam-panels" class="folder-tabs__panel space-y-3">
      ${SUB_TABS.map((t) => `<div id="exam-panel-${t.id}" class="exam-panel hidden space-y-3"></div>`).join('')}
    </div>
  `;

  panels = {};
  for (const t of SUB_TABS) panels[t.id] = document.getElementById(`exam-panel-${t.id}`);

  document.getElementById('exam-subtabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-subtab]');
    if (!btn) return;
    examStore.sub = btn.dataset.subtab;
    if (examStore.sub !== 'basic') releaseBasicLocks();   // 画面を離れるときは自分の編集ロックを返す
    if (examStore.sub === 'timetable') resetTimetableState();
    renderSubTabs();
    renderActivePanel();
  });



  // 教科マスタの改名/削除は考査計画の教科名へ cascade するため、変更時に板を再読み込みする
  socketClient.on('subjects:changed', () => {
    const view = document.getElementById('view-exam');
    if (state.currentUser && view && !view.classList.contains('hidden')) {
      reload();
    }
  });

  // 基本情報（コース・クラス・科目・教室）の変更も計画・板の表示へ cascade される
  socketClient.on('basicinfo:changed', () => {
    const view = document.getElementById('view-exam');
    if (state.currentUser && view && !view.classList.contains('hidden')) {
      reload();
    }
  });

  // 基本情報のセクション編集ロック変化（座席表の lock:status_changed と同一イベント）を板へ反映する
  socketClient.on('lock:status_changed', (payload) => {
    if (payload?.resourceType !== 'exam_basic') return;
    const view = document.getElementById('view-exam');
    if (!state.currentUser || !view || view.classList.contains('hidden')) return;
    const locks = examStore.board?.basic_info?.locks;
    if (!locks) return;
    const kind = payload.kind;
    if (payload.isLocked) locks[kind] = { user_id: payload.user_id, user_name: payload.user_name };
    else delete locks[kind];
    if (examStore.sub === 'basic') renderActivePanel();
  });

  renderHeader();
  renderSubTabs();
}

/** タブ表示時の実データ読み込み（main.js から呼ばれる） */
export async function loadExamData() {
  if (!state.currentUser || !state.authToken) return;
  try {
    const examId = await resolveActiveExamId();
    if (!examId) {
      examStore.board = null;
      examStore.examId = null;
      renderHeader();
      renderSubTabs();
      const noExamText = isKyomuUser()
        ? 'active な考査がありません。「年間考査計画」の ① で1年間に実施する考査名をすべて登録してください（期間・1日の時限数は ③ の表で登録します）。'
        : '現在閲覧できる公開中の考査がありません。教務による公表を待ちください。';
      // 教員は公表ビューのみ、教務は年間考査計画（考査の登録を含む）から作成できる
      const targetSub = isKyomuUser() ? 'plan' : 'view';
      for (const t of SUB_TABS) panels[t.id]?.classList.toggle('hidden', t.id !== targetSub);
      examStore.sub = targetSub;
      const p = panels[targetSub];
      if (p) {
        p.classList.remove('hidden');
        if (isKyomuUser()) {
          renderPlanTab(p, noExamText);
          bindPlanTab(p, reload);
        } else {
          p.innerHTML = `<div class="card p-6 text-center text-xs text-muted">${noExamText}</div>`;
        }
      }
      renderSubTabs();
      refreshLucideIcons();
      return;
    }
    await loadBoard(examId);
    renderHeader();
    renderActivePanel();
    // folder-tabs: 表示時（main.js がタブ活性化ごとに呼ぶ）にサブタブ帯を作り直し、
    // 可視幅で chevron を再計測し活性タブを見える位置へ合わせる
    renderSubTabs();
  } catch (err) {
    console.error('[Exam] board load failed', err);
    showToast(err.message || '考査データの取得に失敗しました', 'error');
  }
}

export default { initExamModule, loadExamData };

/**
 * ISSystem 職員室向け簡易承認カード Module
 * 承認・確認・出欠・アンケートの4種のカードを職員室で扱う。
 * 一覧（自分に関係するカードだけ）、作成、回答（意思表示＋一言コメント）、
 * 未回答者一覧（起案者だけが見られる）、専用チャットスレッド（「チャットを開く」で初めて生成）、
 * 処理済み（自分の一覧からこのカードを隠す。回答確定後・受付終了後だけ。「処理済み」フィルタで確認と復元）。
 * 回答は1回きり（サーバー側 UNIQUE(card_id,user_id) と期限経過後 409 で守られる）。
 */

import { apiGet, apiPost, apiDelete, saveBlobAsFile } from '../api.js';
import { state } from '../state.js';
import { escapeHTML, formatDate, refreshLucideIcons, showToast, openModal, closeModal, userAvatarHtml, setupMemberSearch } from '../ui-helpers.js';
import { socketClient } from '../socket.js';
import { switchTab } from '../main.js';
import { loadChannels, selectChannel, refreshChatCardBanner } from './chat.module.js';
import { loadApprovalSummary } from './dashboard.module.js';

/** カード種別の語（サーバーのホワイトリスト CARD_TYPES と同じ） */
const TYPE_LABEL = { APPROVAL: '承認', ACKNOWLEDGE: '確認', ATTENDANCE: '出欠', SURVEY: 'アンケート' };
const TYPE_ICON = { APPROVAL: 'check-square', ACKNOWLEDGE: 'eye', ATTENDANCE: 'users', SURVEY: 'clipboard-list' };
/** 色分け（UI十条5）: 承認=黄（`badge-warning`）、確認=淡青（`badge-info`）、出欠=淡紫（`badge-accent`）、アンケート=緑（`badge-success`）。
 *  実色は `public/css/components.css` の `.badge.badge-*`（L79-103・L301-311 と L89-98）が決める（Tailwind ユーティリティの後読みを specificity で上回る） */
const TYPE_BADGE = {
  APPROVAL: 'badge-warning',
  ACKNOWLEDGE: 'badge-info',
  ATTENDANCE: 'badge-accent',
  SURVEY: 'badge-success',
};
/** 意思表示ボタンの語（サーバーの CARD_CHOICES と同じ。SURVEY は choice を持たない） */
const CHOICE_LABEL = { APPROVE: '承認', RETURN: '戻す', ACKNOWLEDGE: '了解', ATTEND: '参加', ABSENT: '欠席' };
const CHOICE_CLASS = {
  APPROVE: 'bg-success-soft text-success-strong hover-success-soft border border-success-soft',
  RETURN: 'bg-danger-soft text-danger-strong hover-danger-soft border border-danger-soft',
  ACKNOWLEDGE: 'bg-info-soft text-info-strong hover-info-soft border border-info-soft',
  ATTEND: 'bg-success-soft text-success-strong hover-success-soft border border-success-soft',
  ABSENT: 'bg-danger-soft text-danger-strong hover-danger-soft border border-danger-soft',
};
const ACCEPT_LABEL = { OPEN: '受付中', EXPIRED: '期限切れ', CLOSED: '受付終了' };

/** 回答の表示ラベル（choice は APPROVE 等のボタン値、option_label はアンケート選択肢名） */
function answerLabel(card, resp) {
  if (!resp) return '';
  if (resp.option_label) return resp.option_label;
  if (resp.option_id) {
    const opt = (card.options || []).find((o) => String(o.id) === String(resp.option_id));
    if (opt) return opt.label;
  }
  return CHOICE_LABEL[resp.choice] || '回答';
}

/** CSVセルのエスケープ（`user-import.module.js` と同じ流儀: ダブルクォート・カンマ・改行を含む場合は引用し、クォートは二重化） */
const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** 起案者だけの回答CSVダウンロード（UTF-8 BOM付き。列は氏名・回答・コメント・回答日時。回答者のIDは載せない） */
function downloadResponsesCsv(card) {
  const rows = card.responses || [];
  const header = ['氏名', '回答', 'コメント', '回答日時'].map(csvCell).join(',');
  const body = rows
    .map((r) => [r.user_name || '', answerLabel(card, r), r.comment || '', formatDate(r.responded_at)].map(csvCell).join(','))
    .join('\n');
  const blob = new Blob(['\uFEFF' + header + '\n' + body + '\n'], { type: 'text/csv;charset=utf-8' });
  saveBlobAsFile(blob, `card-responses-${card.id}.csv`);
  showToast(`回答をCSVでダウンロードしました (${rows.length}名・回答者のIDなし)。`, 'info');
}

let cardsCache = [];
let dismissedCache = [];   // 自分が処理済みマークしたカード（「処理済み」フィルタ専用。既定の一覧・件数からは出ない）
let dismissHintShown = false;  // 処理済みの意味（カード本体は消えない）を一度だけ教える
let currentFilter = 'ALL';
let currentCardId = null;   // 詳細モーダルで開いているカード
let selectedChoice = null;
let selectedOptionId = null;
let targetUsers = [];       // 作成モーダルの対象名簿
let targetLoaded = false;
let listenersBound = false;

/** 自分が未回答のカード数 */
function pendingCount() {
  return cardsCache.filter((c) => c.can_respond).length;
}

/** フィルタ適用（すべて / 種別 / 自分が未回答 / 自分の起案 / 処理済み） */
function filteredCards() {
  if (currentFilter === 'MY_PENDING') return cardsCache.filter((c) => c.can_respond);
  if (currentFilter === 'MY_CREATED') return cardsCache.filter((c) => c.is_creator);
  if (currentFilter === 'DISMISSED') return dismissedCache;
  if (currentFilter === 'ALL') return cardsCache;
  return cardsCache.filter((c) => c.card_type === currentFilter);
}

/** カード1行（上段: 種別バッヂ→タイトル14px太字→状態バッヂ。下段: 起案者・回答数・期限の固定幅列。左帯で起案者色分け）
 *  状態バッヂ（UI十条5）: 自分が未回答=「要返答」（黄）、全対象が回答済み=「完了」（緑）、処理済み=淡色、
 *  それ以外（自分が回答済みで未完了）= 回答ラベル（承認・了解 等） */
function cardRowHtml(c) {
  const stateText = c.is_dismissed ? '処理済み' : (c.my_response ? answerLabel(c, c.my_response) : '未回答');
  const due = c.due_at ? formatDate(c.due_at, false) : '無期限';
  const allAnswered = c.response_count >= c.target_count;
  const badgeCls = 'card-status badge !py-0 flex items-center shrink-0 text-[12px] leading-[16px]';
  let status;
  if (c.is_dismissed) {
    status = `<span class="${badgeCls} badge-muted">処理済み</span>`;
  } else if (c.can_respond) {
    status = `<span class="${badgeCls} badge-needresp">要返答</span>`;
  } else if (allAnswered) {
    status = `<span class="${badgeCls} badge-done">完了</span>`;
  } else {
    status = `<span class="badge ${badgeCls} badge-muted">${escapeHTML(stateText || '')}</span>`;
  }
  return `
    <div class="card card--framed" role="button" tabindex="0" data-card-id="${c.id}" data-own="${c.is_creator ? '1' : '0'}" title="${escapeHTML(c.title)}">
      <div class="flex items-center gap-2 min-w-0">
        <span class="badge ${TYPE_BADGE[c.card_type] || 'badge-muted'} !py-0 flex items-center gap-1 shrink-0 text-[12px] leading-[16px]">
          <i data-lucide="${TYPE_ICON[c.card_type] || 'square'}" class="w-3 h-3"></i> ${TYPE_LABEL[c.card_type] || 'カード'}
        </span>
        <span data-card-title class="flex-1 min-w-0 truncate text-[16px] font-bold text-main leading-[20px]">${escapeHTML(c.title)}</span>
        ${status}
      </div>
      <div class="card-meta flex items-center gap-2 min-w-0 font-mono text-[12px] leading-[15px] text-muted">
        <span class="card-meta-creator shrink-0 truncate">起案 ${escapeHTML(c.creator_name || '')}</span>
        <span class="card-meta-count shrink-0 ${c.accept_state === 'OPEN' ? 'text-main' : 'text-muted'}">${c.response_count}/${c.target_count}</span>
        <span class="card-meta-due shrink-0">${due}</span>
      </div>
    </div>`;
}

/** 一覧描画＋行クリックで詳細を開く */
function renderCardList() {
  const listEl = document.getElementById('cards-list');
  if (!listEl) return;

  const list = filteredCards();
  if (list.length === 0) {
    listEl.innerHTML = '<div class="text-center py-8 text-xs text-muted">カードはありません</div>';
    refreshLucideIcons();
    return;
  }
  listEl.innerHTML = list.map(cardRowHtml).join('');
  listEl.querySelectorAll('[data-card-id]').forEach((row) => {
    const open = () => openCardDetail(row.getAttribute('data-card-id'));
    row.addEventListener('click', open);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  });
  refreshLucideIcons();
}

/** カード一覧のロード（GET /api/approvals/cards） */
export async function loadApprovalCards() {
  try {
    const res = await apiGet('/approvals/cards');
    cardsCache = (res.cards || []).map((c) => ({
      ...c,
      response_count: Number(c.response_count) || 0,
      target_count: Number(c.target_count) || 0,
    }));
    renderCardList();
    // 詳細モーダルを開いたまま回答・期限が変わった時は中身を再取得して追従する
    const modal = document.getElementById('card-detail-modal');
    if (currentCardId && modal && !modal.classList.contains('hidden')) {
      openCardDetail(currentCardId);
    }
  } catch (e) {
    console.warn('[Cards] 一覧取得失敗:', e.message);
    cardsCache = [];
    renderCardList();
    showToast('カード一覧を取得できませんでした', 'error');
  }
}

/**
 * 処理済みカード一覧のロード（GET /api/approvals/cards?include_dismissed=true）
 * ★ 既定の一覧（cardsCache）とダッシュボードの3件数はサーバー側で処理済み行が除外されている。
 *   この関数は「処理済み」フィルタ専用（`is_dismissed` の行だけ）
 */
export async function loadDismissedCards() {
  try {
    const res = await apiGet('/approvals/cards', { include_dismissed: 'true' });
    dismissedCache = (res.cards || [])
      .filter((c) => c.is_dismissed)
      .map((c) => ({
        ...c,
        response_count: Number(c.response_count) || 0,
        target_count: Number(c.target_count) || 0,
      }));
    if (currentFilter === 'DISMISSED') renderCardList();
  } catch (e) {
    console.warn('[Cards] 処理済み一覧取得失敗:', e.message);
    showToast('処理済みカードを取得できませんでした', 'error');
  }
}

/** 回答一覧（自分の行は accent 枠で強調。既定で他人の回答内容は非表示＝サーバーが自分の行だけ渡し、非表示件数を注記する） */
function responsesHtml(card) {
  const me = String(state.currentUser?.id || '');
  const hidden = Number(card.responses_hidden_count) || 0;
  const hiddenNote = hidden > 0
    ? `<div class="text-xs text-muted">他の${hidden}名の回答は非表示です（回答者本人の行のみ表示）</div>`
    : '';
  if (!card.responses || card.responses.length === 0) {
    return hidden > 0 ? hiddenNote : '<div class="text-xs text-muted">回答はまだありません</div>';
  }
  return card.responses.map((r) => {
    const answerLabelText = answerLabel(card, r);
    const answerClass = r.choice === 'RETURN' || r.choice === 'ABSENT' ? 'badge-danger' : 'badge-success';
    const mine = String(r.user_id) === me ? 'border-accent' : 'border-divider';
    return `
      <div class="flex items-center gap-2 px-2 py-1.5 rounded bg-surface-strong border ${mine}">
        ${userAvatarHtml({ name: r.user_name || '教員', avatarUrl: r.user_avatar, size: 'xs' })}
        <span class="text-xs font-bold text-main shrink-0">${escapeHTML(r.user_name || '')}</span>
        <span class="badge ${answerClass} shrink-0">${escapeHTML(answerLabelText)}</span>
        ${r.comment ? `<span class="text-xs text-soft min-w-0 truncate">「${escapeHTML(r.comment)}」</span>` : ''}
        <span class="ml-auto text-xs text-muted font-mono shrink-0">${formatDate(r.responded_at)}</span>
      </div>`;
  }).join('') + hiddenNote;
}

/** 未回答者一覧（起案者だけが取得・表示できる。GET /api/approvals/cards/:id/unanswered） */
async function loadUnanswered(cardId) {
  try {
    const res = await apiGet(`/approvals/cards/${cardId}/unanswered`);
    const listEl = document.getElementById('card-unanswered-list');
    const numEl = document.getElementById('card-unanswered-count');
    if (numEl) numEl.textContent = String(res.count ?? (res.unanswered || []).length);
    if (listEl) {
      listEl.innerHTML = (res.unanswered || []).map((u) => (
        `<span class="badge badge-danger text-xs">${escapeHTML(u.name || u.staff_code || '')}</span>`
      )).join('') || '<span class="text-xs text-success font-bold">全員回答済み</span>';
    }
    refreshLucideIcons();
  } catch (e) {
    console.warn('[Cards] 未回答者一覧取得失敗:', e.message);
  }
}

/** 詳細モーダルを開く（GET /api/approvals/cards/:id） */
export async function openCardDetail(cardId) {
  let card;
  try {
    const res = await apiGet(`/approvals/cards/${cardId}`);
    card = res.card;
  } catch (e) {
    showToast(e.message || 'カード詳細を取得できませんでした', 'error');
    return;
  }
  currentCardId = card.id;
  currentCard = card;
  selectedChoice = null;
  selectedOptionId = null;

  const titleEl = document.getElementById('card-detail-title');
  if (titleEl) {
    titleEl.innerHTML = `<i data-lucide="${TYPE_ICON[card.card_type] || 'square'}" class="w-5 h-5 text-warning"></i> ${TYPE_LABEL[card.card_type] || 'カード'} ${escapeHTML(card.title)}`;
  }

  const metaEl = document.getElementById('card-detail-meta');
  if (metaEl) {
    const acceptedClass = card.accept_state === 'OPEN' ? 'badge-success' : 'badge-muted';
    const myBadge = card.my_response
      ? `<span class="badge badge-accent">回答済み: ${escapeHTML(answerLabel(card, card.my_response))}${card.my_response.comment ? `「${escapeHTML(card.my_response.comment)}」` : ''}</span>`
      : '';
    metaEl.innerHTML = `
      <span class="flex-1 min-w-0 flex items-center gap-1.5">起案者: ${userAvatarHtml({ name: card.creator_name || '教員', avatarUrl: card.creator_avatar, size: 'xs' })} <strong class="truncate text-main">${escapeHTML(card.creator_name || '')}</strong></span>
      <span class="flex-1 min-w-0 border-l-2 border-divider pl-3">回答: <strong class="text-main">${card.response_count}名済／全${card.target_count}名</strong></span>
      <span class="flex-1 min-w-0 border-l-2 border-divider pl-3"><span class="badge ${acceptedClass}">${ACCEPT_LABEL[card.accept_state] || '受付中'}</span></span>
      <span class="flex-1 min-w-0 border-l-2 border-divider pl-3 font-mono">期限: ${card.due_at ? formatDate(card.due_at) : '無期限'}</span>
      ${myBadge ? `<span class="flex-1 min-w-0 border-l-2 border-divider pl-3">${myBadge}</span>` : ''}
    `;
  }

  const bodyEl = document.getElementById('card-detail-body');
  if (bodyEl) bodyEl.textContent = card.body || '';

  // 回答エリア（意思表示ボタン＋一言コメント）。回答済み・期限経過後・対象外では送れない
  const form = document.getElementById('card-respond-form');
  const choiceArea = document.getElementById('card-choice-area');
  if (form && choiceArea) {
    choiceArea.innerHTML = '';
    const sendable = Boolean(card.can_respond);
    form.classList.toggle('hidden', !sendable);
    if (sendable) {
      const buttons = [];
      for (const ch of (card.allowed_choices || [])) {
        buttons.push(`<button type="button" data-choice="${ch}" class="card-choice-btn px-3 py-1.5 rounded-lg text-xs font-bold border transition-all ${CHOICE_CLASS[ch] || 'bg-surface text-soft border-main'}">${CHOICE_LABEL[ch] || ch}</button>`);
      }
      for (const opt of (card.options || [])) {
        buttons.push(`<button type="button" data-option-id="${opt.id}" class="card-choice-btn px-3 py-1.5 rounded-lg text-xs font-bold border transition-all bg-surface text-soft border-main">${escapeHTML(opt.label)}</button>`);
      }
      choiceArea.innerHTML = buttons.join('');
      choiceArea.querySelectorAll('[data-choice],[data-option-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (btn.getAttribute('data-choice')) selectedChoice = btn.getAttribute('data-choice');
          else selectedOptionId = btn.getAttribute('data-option-id');
          choiceArea.querySelectorAll('.card-choice-btn').forEach((b) => {
            b.classList.remove('active', 'border-accent', 'bg-accent-soft', 'text-accent');
          });
          btn.classList.add('active', 'border-accent', 'bg-accent-soft', 'text-accent');
          updateRespondEnabled(card);
        });
      });
      updateRespondEnabled(card);
    }
  }

  const responsesEl = document.getElementById('card-responses');
  if (responsesEl) responsesEl.innerHTML = responsesHtml(card);

  // 処理済みボタン（回答確定後・受付終了後だけ押せる。処理済みのカードを開いた時は「処理済みから戻す」）
  renderDismissButton(card);

  // 回答CSVダウンロードボタン（起案者だけ・回答が1件以上ある時だけ表示。サーバーは起案者に全回答を渡すため client 側で組み立てる）
  const csvBtn = document.getElementById('card-csv-btn');
  if (csvBtn) csvBtn.classList.toggle('hidden', !(card.is_creator && (card.responses?.length ?? 0) > 0));

  // 未回答者一覧は起案者だけが見られる
  const unansEl = document.getElementById('card-unanswered');
  if (unansEl) {
    if (card.is_creator) {
      unansEl.classList.remove('hidden');
      unansEl.innerHTML = `
        <div class="flex items-center gap-2 text-xs text-muted">
          <i data-lucide="user-x" class="w-4 h-4 text-danger"></i> 未回答 <strong id="card-unanswered-count" class="text-main">${card.unanswered_count}名</strong>
        </div>
        <div id="card-unanswered-list" class="flex flex-wrap gap-1.5 mt-2"></div>`;
      loadUnanswered(card.id);
    } else {
      unansEl.classList.add('hidden');
      unansEl.innerHTML = '';
    }
  }

  openModal('card-detail-modal');
  refreshLucideIcons();
}

/**
 * 処理済みボタンの描画（詳細モーダルのフッター）
 * - 未処理で `can_dismiss`（自分の回答が確定したか受付終了した者）→「処理済み（一覧から隠す）」
 * - 処理済み →「処理済みから戻す」（一覧へ戻す）
 * - 未回答で受付中・起案者でも対象でもない者 → 隠す（ボタンは `hidden`）
 * @param {Object} card
 */
function renderDismissButton(card) {
  const btn = document.getElementById('card-dismiss-btn');
  if (!btn) return;
  const show = Boolean(card.is_dismissed || card.can_dismiss);
  btn.classList.toggle('hidden', !show);
  const icon = card.is_dismissed ? 'rotate-ccw' : 'archive';
  const label = card.is_dismissed ? '処理済みから戻す' : '処理済み（一覧から隠す）';
  btn.dataset.dismissed = card.is_dismissed ? 'true' : 'false';
  btn.innerHTML = `<i data-lucide="${icon}" class="w-4 h-4"></i> <span id="card-dismiss-label">${label}</span>`;
}

/**
 * 処理済みの切替（POST/DELETE /api/approvals/cards/:id/dismiss）
 * ★ 処理済みは自分専用（自分の一覧とダッシュボードの3件数から隠れる）。カード本体・回答・専用チャットは消えない
 */
async function toggleDismiss() {
  if (!currentCardId) return;
  const wasDismissed = Boolean(currentCard?.is_dismissed);
  try {
    if (wasDismissed) {
      await apiDelete(`/approvals/cards/${currentCardId}/dismiss`);
      if (currentCard) currentCard.is_dismissed = false;
      showToast('処理済みを取り消し、一覧へ戻しました', 'success');
    } else {
      const res = await apiPost(`/approvals/cards/${currentCardId}/dismiss`, {});
      if (currentCard) currentCard.is_dismissed = true;
      if (!dismissHintShown) {
        dismissHintShown = true;
        showToast('処理済みとして自分の一覧から隠しました。カードは消えていません（「処理済み」フィルタで開ける）', 'success', () => {
          const btn = document.querySelector('.card-filter-btn[data-card-filter="DISMISSED"]');
          if (btn) btn.click();
        });
      } else {
        showToast(res.reused ? 'すでに処理済みです' : '処理済みとして自分の一覧から隠しました', 'success');
      }
    }
    // 一覧（処理済み行は除外される）、ダッシュボードの3件数、処理済みフィルタを再取得して追従する
    await loadApprovalCards();
    await loadApprovalSummary();
    await loadDismissedCards();
    renderDismissButton(currentCard || { is_dismissed: wasDismissed });
  } catch (err) {
    showToast(err.message || '処理済みマークを更新できませんでした', 'error');
  }
}

/** 選択状態に応じて「送る」を有効化する（意思表示なしの送信はサーバーでも 400） */
function updateRespondEnabled(card = currentCard) {
  const btn = document.getElementById('card-respond-btn');
  if (!btn) return;
  const needChoice = (card.allowed_choices || []).length > 0;
  const needOption = card.card_type === 'SURVEY' && (card.options || []).length > 0;
  const comment = document.getElementById('card-comment')?.value.trim() || '';
  const ok = (needChoice && selectedChoice) || (needOption && selectedOptionId) || (!needChoice && !needOption && comment);
  btn.disabled = !ok;
}


/** 詳細モーダルのカード本体（「送る」の有効判定とコメント入力追従用） */
let currentCard = null;

/** 作成モーダルを開く（送信対象の名簿は初回だけ GET /api/users で読む） */
async function openCreateModal() {
  openModal('card-create-modal');
  if (!targetLoaded) {
    try {
      const res = await apiGet('/users');
      const me = String(state.currentUser?.id || '');
      // サーバー（simplecard.service）は送信対象を in籍者（`users.is_active = true`）だけ受け付ける。
      // 名簿に退職・soft-disable のアカウントを並べると 400 になるので、名簿側で在籍者だけを出す。
      targetUsers = (res.users || []).filter((u) => String(u.id) !== me && u.is_active !== false);
      targetLoaded = true;
      renderTargetList();
    } catch (e) {
      showToast('名簿を取得できませんでした', 'error');
    }
  }
  syncTargetEnabled();
  refreshLucideIcons();
}

/** 送信対象のチェックボックス一覧（「全員に送る」時は全チェックして押下を止める） */
function renderTargetList() {
  const box = document.getElementById('card-target-list');
  if (!box) return;
  box.innerHTML = targetUsers.map((u) => `
    <label class="flex items-center gap-1.5 text-[11px] text-soft" for="card-target-${u.id}">
      <input type="checkbox" id="card-target-${u.id}" value="${u.id}" autocomplete="off" aria-label="${escapeHTML(u.name)}に送る" class="w-3.5 h-3.5 accent-accent border border-main rounded">
      <span class="truncate">${escapeHTML(u.name)}</span>
    </label>`).join('');
  box.querySelectorAll('input[type=checkbox]').forEach((cb) => {
    // 個別クリックは押下を保持する（syncTargetEnabled は押下不可の状態だけ反映する）
    cb.addEventListener('change', () => syncTargetEnabled());
  });
  refreshLucideIcons();
}

/**
 * 「全員に送る」に応じた個別チェックの状態
 * - 全員ON: 全チェック＋押下不可
 * - 全員OFF: 押下だけ可能へ戻す（個別の押下は保持する＝reset 時は全解除）
 * @param {Object} [opts]
 * @param {boolean} [opts.reset] - 全員に送るの切り替え時のみ true（全解除する）
 */
function syncTargetEnabled({ reset = false } = {}) {
  const all = Boolean(document.getElementById('card-target-all')?.checked);
  const box = document.getElementById('card-target-list');
  if (!box) return;
  box.querySelectorAll('input[type=checkbox]').forEach((cb) => {
    cb.disabled = all;
    if (all) cb.checked = true;
    else if (reset) cb.checked = false;
  });
}

/** 作成フォーム送信（POST /api/approvals/cards）。この時点ではチャットグループを作らない */
async function submitCreate(e) {
  e.preventDefault();
  const type = document.getElementById('card-type').value;
  const title = document.getElementById('card-title').value.trim();
  const body = document.getElementById('card-body').value.trim();
  const targetAll = document.getElementById('card-target-all').checked;
  const dueRaw = document.getElementById('card-due-at').value;
  const options = document.getElementById('card-options').value.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 20);
  const targetUserIds = targetAll
    ? []
    : Array.from(document.getElementById('card-target-list').querySelectorAll('input[type=checkbox]:checked')).map((cb) => cb.value);

  if (!title) { showToast('タイトルを書いてください', 'warning'); return; }
  if (!targetAll && targetUserIds.length === 0) { showToast('送信対象を選んでください', 'warning'); return; }

  try {
    const res = await apiPost('/approvals/cards', {
      card_type: type,
      title,
      body,
      target_all: targetAll,
      due_at: dueRaw || null,
      targetUserIds,
      options: type === 'SURVEY' ? options : [],
    });
    closeModal('card-create-modal');
    showToast(`カードを作成しました: ${res.card.title}`, 'success');
    document.getElementById('card-title').value = '';
    document.getElementById('card-body').value = '';
    document.getElementById('card-options').value = '';
    document.getElementById('card-due-at').value = '';
    await loadApprovalCards();
  } catch (err) {
    showToast(err.message || 'カードを作成できませんでした', 'error');
  }
}

/** 回答を送る（POST /api/approvals/cards/:id/respond）。1回きり＝二回答はサーバー 409 */
async function submitResponse(e) {
  e.preventDefault();
  if (!currentCardId) return;
  const comment = document.getElementById('card-comment').value.trim();
  try {
    const res = await apiPost(`/approvals/cards/${currentCardId}/respond`, {
      choice: selectedChoice,
      optionId: selectedOptionId,
      comment,
    });
    document.getElementById('card-comment').value = '';
    const answerLabel = CHOICE_LABEL[res.response.choice] || res.response.option_label || '回答';
    showToast(`回答しました: ${answerLabel}`, 'success');
    await loadApprovalCards();
    await openCardDetail(currentCardId);
  } catch (err) {
    showToast(err.message || '回答を送信できませんでした', 'error');
  }
}

/** 専用チャットスレッドの惰性作成（POST /api/approvals/cards/:id/chat）→ チャットタブでその部屋を開く */
async function openCardChat() {
  if (!currentCardId) return;
  try {
    const res = await apiPost(`/approvals/cards/${currentCardId}/chat`, {});
    const channelId = res.channel?.id || res.card?.chat_channel_id;
    closeModal('card-detail-modal');
    switchTab('chat');
    await loadChannels();
    if (channelId) selectChannel(channelId);
    showToast(res.reused ? 'カードのチャットを開きました' : `チャットを作りました: ${res.channel?.name || ''}`, 'success');
  } catch (err) {
    showToast(err.message || 'チャットを開けませんでした', 'error');
  }
}

/** Socket 受信（card:created / card:responded / card:chat_opened）で一覧・トースト・チャット部屋を追従する */
function bindCardSocket() {
  const registered = new Map();
  const register = (event, handler) => {
    const prev = registered.get(event);
    if (prev) socketClient.off(event, prev);
    registered.set(event, handler);
    socketClient.on(event, handler);
  };

  register('card:created', (data) => {
    const card = data?.card || {};
    const mine = String(card.creator_id) === String(state.currentUser?.id) || card.target_all === true;
    if (mine) showToast(`新しいカード: ${card.title || ''}`, 'info', () => switchTab('approval'));
    loadApprovalCards();
    // ダッシュボード「簡易承認」の2件数（要回答・起案完了／起案中）と見出し右端ボタン件数も再計算する
    loadApprovalSummary();
  });

  register('card:responded', (data) => {
    if (String(data?.card_id) === String(currentCardId)) openCardDetail(currentCardId);
    loadApprovalCards();
    loadApprovalSummary();
    // 承認カード固定バナー（チャット画面）の回答数・状態も追従する（閲覧中部屋がカード部屋時のみ再取得）
    refreshChatCardBanner();
  });

  register('card:chat_opened', () => {
    loadChannels();
    // 専用部屋ができた／メンバー補完されたので、チャット画面のバナーと一覧を最新化する
    refreshChatCardBanner();
  });

  register('card:dismissed', (data) => {
    // 処理済みは個人マーク（サーバーは本人の room にだけ配信する）。自分の一覧・件数・処理済みフィルタを追従する
    if (String(data?.user_id) !== String(state.currentUser?.id)) return;
    loadApprovalCards();
    loadApprovalSummary();
    if (currentFilter === 'DISMISSED') loadDismissedCards();
  });
}

/** 簡易承認カード UI の初期化（簡易承認タブ）。タブ切替は main.js の TAB_CONTENT_IDS['approval'] */
export function initApprovalCardsModule() {
  const section = document.getElementById('cards-section');
  if (!section) return;

  document.getElementById('card-create-btn')?.addEventListener('click', openCreateModal);
  document.getElementById('card-create-form')?.addEventListener('submit', submitCreate);
  // 送信対象の名前検索
  setupMemberSearch(
    document.getElementById('card-target-search'),
    document.getElementById('card-target-list')
  );
  document.getElementById('card-respond-form')?.addEventListener('submit', submitResponse);
  document.getElementById('card-open-chat-btn')?.addEventListener('click', openCardChat);
  document.getElementById('card-dismiss-btn')?.addEventListener('click', toggleDismiss);
  document.getElementById('card-csv-btn')?.addEventListener('click', () => {
    if (currentCard) downloadResponsesCsv(currentCard);
  });
  // チャット画面の承認カード固定バナー（chat.module.js）の「カードの詳細を開く」→ この.detailモーダルへ橋渡し
  document.addEventListener('chat:card-banner-open-detail', (e) => {
    const cardId = e?.detail?.cardId;
    if (cardId) openCardDetail(cardId);
  });

  // 「全員に送る」で個別チェックを全チェック＋押下不可（外す時だけ全解除）、種別 SURVEY で注釈欄を出す
  document.getElementById('card-target-all')?.addEventListener('change', () => syncTargetEnabled({ reset: true }));
  document.getElementById('card-type')?.addEventListener('change', (e) => {
    const isSurvey = e.target.value === 'SURVEY';
    document.getElementById('card-options')?.classList.toggle('hidden', !isSurvey);
    document.getElementById('card-options-label')?.classList.toggle('hidden', !isSurvey);
  });

  const commentEl = document.getElementById('card-comment');
  commentEl?.addEventListener('input', () => {
    const form = document.getElementById('card-respond-form');
    if (form && !form.classList.contains('hidden')) updateRespondEnabled();
  });

  document.querySelectorAll('.card-filter-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      document.querySelectorAll('.card-filter-btn').forEach((b) => {
        b.classList.remove('card-filter-btn-selected', 'bg-accent-soft', 'text-accent-strong', 'border-accent');
        b.classList.add('card-filter-btn-unselected', 'bg-surface', 'text-muted', 'border-main');
      });
      btn.classList.add('card-filter-btn-selected', 'bg-accent-soft', 'text-accent-strong', 'border-accent');
      btn.classList.remove('card-filter-btn-unselected', 'bg-surface', 'text-muted', 'border-main');
      currentFilter = btn.getAttribute('data-card-filter') || 'ALL';
      // 「処理済み」は処理済み行だけ（既定の一覧からサーバー側で除外されている）。押した時だけ取得する
      if (currentFilter === 'DISMISSED') {
        renderCardList();
        await loadDismissedCards();
      } else {
        renderCardList();
      }
    });
  });

  if (!listenersBound) {
    listenersBound = true;
    bindCardSocket();
  }

  if (state.currentUser && state.authToken) loadApprovalCards();
}

/** UI 検証フック（テストが一覧・フィルタ・モーダルの状態を実測する） */
window.__cardsSnap = () => ({
  count: cardsCache.length,
  filter: currentFilter,
  pending: pendingCount(),
  me: state.currentUser ? state.currentUser.id : null,
  token: state.authToken || null,
  rows: Array.from(document.querySelectorAll('#cards-list [data-card-id]')).map((r) => r.getAttribute('data-card-id')),
  openCardId: currentCardId,
  detailOpen: !document.getElementById('card-detail-modal')?.classList.contains('hidden'),
  // 処理済み（処理済みフィルタの行・詳細モーダルのボタンの状態）
  dismissed: dismissedCache.map((c) => c.id),
  dismissedCount: dismissedCache.length,
  dismissBtnHidden: document.getElementById('card-dismiss-btn')?.classList.contains('hidden') ?? true,
  dismissLabel: document.getElementById('card-dismiss-label')?.textContent || null,
});



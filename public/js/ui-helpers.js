/**
 * ISSystem Common UI Helpers & Utilities
 */

import { APP_CONFIG } from './config.js';
import { anchorHeaderDropdown } from './header-layout.js';

/**
 * Lucide アイコンの再描画 (動的HTML生成後に呼び出し)
 */
export function refreshLucideIcons() {
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons();
  }
}

/**
 * フォルダ見出しタブの横スクロールヘルパー（folder-tabs コンポーネント。CSS は components.css 末尾）
 * タブ一覧がはみ出した時（scrollWidth > clientWidth）だけ chevron ボタン
 * （[data-folder-nav="prev"/"next"]）を表示し、スクロール端では disabled にする。
 * window resize で再評価し、選択中タブ（[aria-selected="true"] / .active）を
 * 見える位置へスクロールする。描き直し毎回呼ばれること（root が作り直される画面があるため）。
 * @param {HTMLElement|null} root .folder-tabs 要素
 */
const folderTabRoots = new Set();
if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => {
    for (const root of folderTabRoots) {
      if (!root.isConnected) { folderTabRoots.delete(root); continue; }
      if (typeof root.__ftUpdate === 'function') root.__ftUpdate();
    }
  });
}

export function setupFolderTabScroll(root) {
  if (!root) return;
  const list = root.querySelector('.folder-tabs__list');
  if (!list) return;
  const prev = root.querySelector('[data-folder-nav="prev"]');
  const next = root.querySelector('[data-folder-nav="next"]');

  const update = () => {
    const max = list.scrollWidth - list.clientWidth;
    const overflowing = max > 1;
    if (prev) prev.hidden = !overflowing || list.scrollLeft <= 1;
    if (next) next.hidden = !overflowing || list.scrollLeft >= max - 1;
  };
  const revealActive = () => {
    const active = list.querySelector('[aria-selected="true"], .active');
    if (!active) return;
    const lr = list.getBoundingClientRect();
    const ar = active.getBoundingClientRect();
    if (ar.left < lr.left - 1) list.scrollBy({ left: ar.left - lr.left - 6, behavior: 'smooth' });
    else if (ar.right > lr.right + 1) list.scrollBy({ left: ar.right - lr.right + 6, behavior: 'smooth' });
  };

  root.__ftUpdate = update;
  folderTabRoots.add(root);
  if (!list.__ftBound) {
    list.__ftBound = true;
    list.addEventListener('scroll', update, { passive: true });
  }
  if (prev && !prev.__ftBound) {
    prev.__ftBound = true;
    prev.addEventListener('click', () => list.scrollBy({ left: -list.clientWidth * 0.7, behavior: 'smooth' }));
  }
  if (next && !next.__ftBound) {
    next.__ftBound = true;
    next.addEventListener('click', () => list.scrollBy({ left: list.clientWidth * 0.7, behavior: 'smooth' }));
  }
  update();
  revealActive();
}

/**
 * ユーザーアバター（丸型アイコン）のHTML生成
 * avatar_url があれば画像、無ければ lucide user アイコンをフォールバックとして描画する。
 * @param {Object} opts
 * @param {string} [opts.name] 表示名（alt とフォールバック頭文字に使用）
 * @param {string} [opts.avatarUrl] アバター画像URL
 * @param {'xs'|'sm'|'md'|'lg'} [opts.size='sm'] サイズ
 * @returns {string} HTML
 */
export function userAvatarHtml({ name = '', avatarUrl = '', size = 'sm' } = {}) {
  const sizeMap = {
    xs: { box: 'w-5 h-5', icon: 'w-3 h-3', text: 'text-[9px]' },
    sm: { box: 'w-6 h-6', icon: 'w-3.5 h-3.5', text: 'text-[10px]' },
    md: { box: 'w-8 h-8', icon: 'w-4 h-4', text: 'text-xs' },
    lg: { box: 'w-10 h-10', icon: 'w-5 h-5', text: 'text-sm' },
  };
  const s = sizeMap[size] || sizeMap.sm;
  const initial = escapeHTML(String(name).trim().charAt(0) || '教');

  if (avatarUrl) {
    return `<div class="${s.box} rounded-full bg-accent-soft border border-accent flex items-center justify-center overflow-hidden shrink-0">
      <img src="${escapeHTML(avatarUrl)}" class="w-full h-full object-cover" alt="${initial}">
    </div>`;
  }
  return `<div class="${s.box} rounded-full bg-accent-soft border border-accent flex items-center justify-center text-accent-strong font-bold shrink-0">
    ${initial}
  </div>`;
}

/**
 * トースト通知メッセージの表示
 * @param {string} message 
 * @param {'info'|'success'|'warning'|'error'} [type='info'] 
 * @param {Function} [onClick=null] クリック時のアクション。持つトーストだけ pointer-events:auto（クリックを受け取る）
 * @returns {HTMLElement|undefined} 生成されたトーストノード（#toast-container が無い場合は undefined）
 */
export function showToast(message, type = 'info', onClick = null) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  // 通知履歴へ自動追加
  addNotification(message, type, onClick);

  const toast = document.createElement('div');
  
  const iconMap = {
    info: 'info',
    success: 'check-circle-2',
    warning: 'alert-triangle',
    error: 'alert-circle'
  };

  const colorMap = {
    info: 'border-accent text-accent-strong',
    success: 'border-success text-success-strong',
    warning: 'border-warning text-warning-strong',
    error: 'border-danger text-danger-strong'
  };

  const clickable = typeof onClick === 'function';
  // アクション（onClick）を持つトーストだけ cursor-pointer（押せるものだけ押せるように見せる）。
  // 種別で色分けする（UI十条8）。success=緑系・info=青系・warning=黄系・error=赤系。
  toast.className = `toast ${colorMap[type] || colorMap.info} ${clickable ? 'cursor-pointer' : ''} hover-surface transition-all flex items-center justify-between gap-2`;
  toast.innerHTML = `
    <div class="flex items-center gap-2 overflow-hidden">
      <i data-lucide="${iconMap[type] || 'info'}" class="w-4 h-4 flex-shrink-0"></i>
      <span class="truncate">${escapeHTML(message)}</span>
    </div>
    <i data-lucide="chevron-right" class="w-3.5 h-3.5 text-muted opacity-60 flex-shrink-0"></i>
  `;

  if (typeof onClick === 'function') {
    toast.addEventListener('click', () => {
      onClick();
      toast.remove();
    });
  }

  // アクションを持たないトースト（エラー・成功通知）はクリックを受け取らない。
  // components.css §7 の .toast{pointer-events:auto} をインラインで上書きし、画面右下のトーストが
  // モーダルやフォームのボタンを実クリックに吸わないようにする（v3.2.2追加9）。
  // 表示は最前面（#toast-container z-60）のまま。検証 npm run test:ui:toast-modal と npm run test:ui:modal。
  toast.style.pointerEvents = clickable ? 'auto' : 'none';

  container.appendChild(toast);
  refreshLucideIcons();

  let timeoutId = setTimeout(() => {
    fadeOutAndRemove();
  }, 5000);

  function fadeOutAndRemove() {
    toast.style.opacity = '0';
    toast.style.transform = 'scale(0.95)';
    toast.style.transition = 'all 0.2s ease';
    setTimeout(() => toast.remove(), 200);
  }

  toast.addEventListener('mouseenter', () => clearTimeout(timeoutId));
  toast.addEventListener('mouseleave', () => {
    timeoutId = setTimeout(() => fadeOutAndRemove(), 2500);
  });

  // 生成したトーストノードを返す（検証スクリプトがノードを掴んで寸法・pointer-events を実測する）
  return toast;
}

// -------------------------------------------------------------
// 通知履歴 & ハイライト機能
// -------------------------------------------------------------

let notificationHistory = [];
let unreadNotificationCount = 0;

/**
 * 該当要素をスムーズスクロールして一時的にハイライト発光させる
 * @param {HTMLElement|string} elementOrSelector 
 */
export function highlightElement(elementOrSelector) {
  const el = typeof elementOrSelector === 'string' ? document.querySelector(elementOrSelector) : elementOrSelector;
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('ring-2', 'ring-accent', 'bg-accent-soft', 'transition-all', 'duration-500');
  setTimeout(() => {
    el.classList.remove('ring-2', 'ring-accent', 'bg-accent-soft');
  }, 3000);
}

/**
 * ホイールを水平スクロールへ変換する（カーソルが対象コンテナ上にある間、ホイールで左右にスクロール）
 * 横スクロールバーを持つ表・マトリクス用。横スクロールが不要な幅（内容が収まっている）と
 * 左・右のスクロール端では preventDefault しないため、ページ（縦）スクロールがそのまま通る。
 * @param {HTMLElement|string} elOrSelector 横スクロールするコンテナ要素またはセレクタ
 */
export function enableWheelHorizontalScroll(elOrSelector) {
  const el = typeof elOrSelector === 'string' ? document.querySelector(elOrSelector) : elOrSelector;
  if (!el) return;
  // 同一要素への二重登録を防ぐ（モジュール再初期化対策）
  if (el.dataset.wheelHorizontalBound === '1') return;
  el.dataset.wheelHorizontalBound = '1';

  el.addEventListener('wheel', (e) => {
    const maxScroll = el.scrollWidth - el.clientWidth;
    // 横スクロールが不要な幅（4px 以下の はみ出しは丸角・グリッド線の端描画による擬似 overflow）では縦スクロールを通す
    if (maxScroll <= 4) return;
    // deltaMode: 0=ピクセル, 1=行数 (Firefox), 2=ページ数
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1;
    const dx = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * unit;
    const target = Math.max(0, Math.min(maxScroll, el.scrollLeft + dx));
    // 端に達した後は preventDefault せず、ホイールをページ縦スクロールへ返す
    if (target === el.scrollLeft) return;
    e.preventDefault();
    el.scrollLeft = target;
  }, { passive: false });
}

/**
 * 通知履歴への追加
 */
export function addNotification(message, type = 'info', onClick = null) {
  const item = {
    id: 'notif_' + Math.random().toString(36).substring(2, 9),
    message,
    type,
    time: new Date(),
    read: false,
    onClick
  };
  notificationHistory.unshift(item);
  if (notificationHistory.length > 30) notificationHistory.pop();
  unreadNotificationCount++;
  updateNotificationUI();
}

/**
 * 通知履歴UIの更新
 */
export function updateNotificationUI() {
  const badge = document.getElementById('notification-badge');
  if (badge) {
    if (unreadNotificationCount > 0) {
      badge.textContent = unreadNotificationCount > 99 ? '99+' : unreadNotificationCount;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  const listEl = document.getElementById('notification-list');
  if (!listEl) return;

  if (notificationHistory.length === 0) {
    listEl.innerHTML = `<div class="px-4 py-6 text-center text-muted text-[11px]">新着の通知はありません</div>`;
    return;
  }

  const iconMap = {
    info: 'info',
    success: 'check-circle-2',
    warning: 'alert-triangle',
    error: 'alert-circle'
  };

  listEl.innerHTML = notificationHistory.map(n => {
    const timeStr = new Date(n.time).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
    const unreadDot = !n.read ? '<span class="w-2 h-2 rounded-full bg-accent inline-block flex-shrink-0"></span>' : '<span class="w-2 h-2 inline-block flex-shrink-0"></span>';
    return `
      <div class="notification-item px-3 py-2.5 hover-surface cursor-pointer transition-colors flex items-start gap-2.5 text-soft" data-id="${n.id}">
        <div class="mt-0.5 text-accent flex-shrink-0">
          <i data-lucide="${iconMap[n.type] || 'info'}" class="w-3.5 h-3.5"></i>
        </div>
        <div class="flex-1 min-w-0">
          <p class="text-[11px] text-main leading-snug truncate" title="${escapeHTML(n.message)}">${escapeHTML(n.message)}</p>
          <span class="text-[9px] text-muted font-mono">${timeStr}</span>
        </div>
        <div class="flex items-center self-center">${unreadDot}</div>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('.notification-item').forEach(el => {
    const id = el.getAttribute('data-id');
    el.addEventListener('click', () => {
      const target = notificationHistory.find(n => n.id === id);
      if (target) {
        target.read = true;
        unreadNotificationCount = notificationHistory.filter(n => !n.read).length;
        updateNotificationUI();
        if (typeof target.onClick === 'function') {
          target.onClick();
        }
        const dropdown = document.getElementById('notification-dropdown-menu');
        if (dropdown) dropdown.classList.add('hidden');
      }
    });
  });

  refreshLucideIcons();
}

/**
 * 通知センターの初期化 (ベルアイコンクリックおよびドロップダウン制御)
 */
export function initNotificationCenter() {
  const notifBtn = document.getElementById('notification-btn');
  const notifMenu = document.getElementById('notification-dropdown-menu');
  const clearAllBtn = document.getElementById('notification-clear-all');

  if (notifBtn && notifMenu) {
    notifBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const opening = notifMenu.classList.contains('hidden');
      notifMenu.classList.toggle('hidden');
      // ドロップダウンは body 直下の固定レイヤ（#header-dropdown-layer z-70）。開いたときベル枠実測で位置を決める
      if (opening) anchorHeaderDropdown('notification-dropdown-menu');
      updateNotificationUI();
    });

    document.addEventListener('click', (e) => {
      if (!notifBtn.contains(e.target) && !notifMenu.contains(e.target)) {
        notifMenu.classList.add('hidden');
      }
    });
  }

  if (clearAllBtn) {
    clearAllBtn.addEventListener('click', () => {
      notificationHistory.forEach(n => n.read = true);
      unreadNotificationCount = 0;
      updateNotificationUI();
      showToast('すべての通知を既読にしました', 'info');
    });
  }

  updateNotificationUI();
}

/**
 * モーダルの表示/非表示を .hidden と aria-hidden で同期する
 * （支援技術に閉じたモーダルの内容を渡さない。aria-hidden のみの変更は支援技術の操作を奪うため不可）
 * @param {Element} modal
 * @param {boolean} hidden 閉じるなら true
 */
function setModalHidden(modal, hidden) {
  modal.classList.toggle('hidden', hidden);
  modal.setAttribute('aria-hidden', String(hidden));
}


/**
 * モーダルを開く
 * @param {string} modalId 
 */
export function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    setModalHidden(modal, false);   // 表示中は aria-hidden=false（支援技術にも見える）
    refreshLucideIcons();
  }
}

/**
 * モーダルを閉じる
 * @param {string} modalId 
 */
export function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    setModalHidden(modal, true);
  }
}

/**
 * 画面上の全モーダルのイベントリスナー一括初期化 (背景クリック閉じる等)
 */
export function initModalListeners() {
  /* 背景スクリーンクリックで閉じる判定（全モーダル共通）
     click は mousedown と mouseup の共通祖先に発生するため、
     モーダル内で押下開始（テキスト選択のドラッグ等）→ 背景でマウスを離すと
     click の target が背景になり、旧実装ではモーダルが閉じてしまっていた。
     mousedown（capture）で押下開始要素を記録し、
     「押下開始が背景」「click の target が背景」の両方を満たす場合のみ閉じる。 */
  const isBackdrop = (el) => el && el.classList && el.classList.contains('modal-overlay');
  let backdropPressed = null;

  document.addEventListener('mousedown', (e) => {
    backdropPressed = isBackdrop(e.target) ? e.target : null;
  }, true);

  document.querySelectorAll('.modal-overlay').forEach(modal => {
    modal.addEventListener('click', (e) => {
      if (isBackdrop(e.target) && e.target === modal && backdropPressed === e.target) {
        setModalHidden(modal, true);
      }
    });

    modal.querySelectorAll('.modal-close').forEach(btn => {
      btn.addEventListener('click', () => {
        setModalHidden(modal, true);
      });
    });
  });

  /* 動的生成されるモーダル（チャット・施設・スケジュールなど init 後に注入されるもの）
     でも閉じるが効くよう、document レベルの委譲で .modal-close と背景スクリーンを処理する。
     data-lucide の SVG が子要素になるため closest() でボタンを辿る。 */
  document.addEventListener('click', (e) => {
    const btn = e.target.closest && e.target.closest('.modal-close');
    if (btn) {
      const modal = btn.closest('.modal-overlay');
      if (modal) setModalHidden(modal, true);
      return;
    }
    if (isBackdrop(e.target) && backdropPressed === e.target) {
      setModalHidden(e.target, true);
    }
  });

  /* ESC キーで最前面の開いているモーダルを閉じる（全モーダル共通ルール） */
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const openModals = Array.from(document.querySelectorAll('.modal-overlay'))
      .filter(m => !m.classList.contains('hidden'));
    if (openModals.length === 0) return;
    setModalHidden(openModals[openModals.length - 1], true);
  });
}

/**
 * ヘッダーリアルタイム時計の開始
 */
export function startClockWidget() {
  const clockEl = document.getElementById('clock-widget');
  if (!clockEl) return;

  // 表示形式: 2026-11-06 Fri 00:00:00 (JST基準)
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Tokyo',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const update = () => {
    const parts = {};
    for (const p of fmt.formatToParts(new Date())) parts[p.type] = p.value;
    // 省略形に付く "Sat." 等のピリオドは除いて表示する
    const weekday = String(parts.weekday || '').replace(/[().]/g, '');
    clockEl.textContent =
      `${parts.year}/${parts.month}/${parts.day} ${weekday} ${parts.hour}:${parts.minute}:${parts.second}`;
  };

  update();
  setInterval(update, APP_CONFIG.CLOCK_INTERVAL_MS);
}

/**
 * 日付・時刻文字列のフォーマット
 * @param {string|Date} dateVal 
 * @param {boolean} [includeTime=true] 
 * @returns {string} 
 */
export function formatDate(dateVal, includeTime = true) {
  if (!dateVal) return '-';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return String(dateVal);

  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const date = String(d.getDate()).padStart(2, '0');
  
  if (!includeTime) {
    return `${year}/${month}/${date}`;
  }

  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return `${year}/${month}/${date} ${hours}:${minutes}`;
}

/**
 * XSSサニタイズ用のHTMLエスケープ
 * @param {string} str 
 * @returns {string}
 */
export function escapeHTML(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * メンバー一覧・セレクトの名前フィルタ（検索入力に一致しない項目を隠す）
 * @param {HTMLInputElement} searchBox 検索ボックス
 * @param {HTMLElement} listEl 対象一覧（label の入れ物）または select 要素
 * @returns {Function} apply - 一覧を再描画した後に再度呼ぶ
 */
export function setupMemberSearch(searchBox, listEl) {
  if (!searchBox || !listEl) return () => {};
  const apply = () => {
    const q = searchBox.value.trim().toLowerCase();
    const items = listEl.tagName === "SELECT"
      ? Array.from(listEl.options)
      : Array.from(listEl.children);
    items.forEach((el) => {
      el.style.display = q === "" || el.textContent.toLowerCase().includes(q) ? "" : "none";
    });
  };
  searchBox.addEventListener("input", apply);
  return apply;
}

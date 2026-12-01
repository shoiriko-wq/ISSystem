/**
 * IMAP 常時接続 (IDLE) モックハネス。
 * 常時接続ウォッチ (runWatchLoop) と lazy body/attachment をテストする差し替えプローブを組み立てる。
 *
 * makeIdleHarness(state) -> { openInbox, newEnvelopes, newUnseenEnvelopePage, bodyText, attachmentBytes }
 * state:
 *   - exists / uidNext / maxUid   : 接続直後の INBOX 基準値 (openInbox が返す)
 *   - lineQueue : []             : IDLE 応答ライン (「* N EXISTS」等) を順に返す。空なら readTimeout 後に reject (idleReadLine 相当のタイムアウト)
 *   - envelopeQueue : {}          : uid -> envelope (newEnvelopes(session, fromUid) は fromUid 以降の envelope を返す。newUnseenEnvelopePage(session, limit) は末尾 limit 件を返す)
 *   - body : {}                  : uid -> { body, html_stripped } (fetchBodyText / probes.bodyText 用)
 *   - attachment : {}            : section -> Buffer (fetchAttachmentBytes / probes.attachmentBytes 用)
 *   - counters : {}              : openInbox / bodyText / attachmentBytes / newEnvelopes / newUnseenPage 呼び出し回数
 */

/** readTimeout に応じた idleReadLine のモック (ラインが無ければ 50ms でタイムアウトreject) */
function makeSession(state) {
  const counters = state.counters;
  const session = {
    counters: counters,
    async selectInbox() {
      counters.select = (counters.select ?? 0) + 1;
      return { exists: state.exists, uidNext: state.uidNext };
    },
    async idleStart() {
      counters.idleStart = (counters.idleStart ?? 0) + 1;
      return 'tag';
    },
    idleReadLine(timeout) {
      const line = state.lineQueue.shift();
      if (line) return Promise.resolve(line);
      // ライン無し = ドバコの応答無し。readTimeout は最大 50ms で待って reject する (テストは数回ループで十分)
      const ms = Math.max(1, Math.min(Number(timeout) || 30000, 50));
      return new Promise((_res, rej) => setTimeout(() => rej(new Error('idle timeout')), ms));
    },
    async idleDone() {
      counters.idleDone = (counters.idleDone ?? 0) + 1;
      return '+ done';
    },
    extend() {
      counters.extend = (counters.extend ?? 0) + 1;
    },
    async logout() {
      counters.logout = (counters.logout ?? 0) + 1;
    },
    // 単発接続フォールバック用 (接続中でないユーザの lazy body/attachment)
    async fetchBodyText(uid) {
      counters.fetchBody = (counters.fetchBody ?? 0) + 1;
      const entry = state.body[String(uid)];
      if (!entry) return { body: '', html_stripped: false };
      return { body: entry.body ?? '', html_stripped: entry.html_stripped === true };
    },
    async fetchAttachmentBytes(uid, section) {
      counters.fetchAttachment = (counters.fetchAttachment ?? 0) + 1;
      return state.attachment[String(section)] ?? Buffer.from('');
    },
  };
  return session;
}

export function makeIdleHarness(state) {
  const counters = (state.counters = state.counters ?? {});

  const openInbox = async () => {
    counters.openInbox = (counters.openInbox ?? 0) + 1;
    return {
      session: makeSession(state),
      exists: state.exists,
      uidNext: state.uidNext,
      maxUid: state.maxUid,
    };
  };

  const newEnvelopes = async (_session, fromUid) => {
    counters.newEnvelopes = (counters.newEnvelopes ?? 0) + 1;
    const out = [];
    for (const key of Object.keys(state.envelopeQueue)) {
      if (Number(key) >= Number(fromUid)) out.push(state.envelopeQueue[key]);
    }
    // 消費済みにする (同じ件を何度も取り込まない)
    state.envelopeQueue = Object.fromEntries(
      Object.entries(state.envelopeQueue).filter(([k]) => Number(k) < Number(fromUid))
    );
    return out;
  };

  // UID SEARCH UNSEEN ALL の末尾 limit 件だけを飲む (ログイン直後の prime)
  const newUnseenEnvelopePage = async (_session, limit = 50) => {
    counters.newUnseenPage = (counters.newUnseenPage ?? 0) + 1;
    const keys = Object.keys(state.envelopeQueue).map(Number).sort((a, b) => a - b);
    const picks = keys.slice(-Math.max(1, Number(limit)));
    const out = picks.map((u) => state.envelopeQueue[String(u)]);
    const consumed = new Set(picks);
    state.envelopeQueue = Object.fromEntries(
      Object.entries(state.envelopeQueue).filter(([k]) => !consumed.has(Number(k)))
    );
    return out;
  };

  // UID SEARCH ALL の末尾 limit 件 (DB キャッシュが空のログイン直後の prime。既読も含む)
  const newLatestEnvelopePage = async (_session, limit = 50) => {
    counters.latestPage = (counters.latestPage ?? 0) + 1;
    const keys = Object.keys(state.envelopeQueue).map(Number).sort((a, b) => a - b);
    const picks = keys.slice(-Math.max(1, Number(limit)));
    const out = picks.map((u) => state.envelopeQueue[String(u)]);
    const consumed = new Set(picks);
    state.envelopeQueue = Object.fromEntries(
      Object.entries(state.envelopeQueue).filter(([k]) => !consumed.has(Number(k)))
    );
    return out;
  };

  const bodyText = async (_session, uid) => {
    counters.bodyText = (counters.bodyText ?? 0) + 1;
    const entry = state.body[String(uid)];
    if (!entry) return { body: '', html_stripped: false };
    return { body: entry.body ?? '', html_stripped: entry.html_stripped === true };
  };

  // UID SEARCH ALL (UID 昇順)。无限スクロールの过去分页カーソル計算用 (envelopeQueue が IMAP 側の履歴)
  const newSearchAll = async () => {
    counters.searchAll = (counters.searchAll ?? 0) + 1;
    return Object.keys(state.envelopeQueue).map(Number).sort((a, b) => a - b);
  };

  // 明示 UID 群のヘッダだけを返す (过去分页の先読み。本文は返さない = lazy 取得のまま)。実探知と同じ引数形 (options  object)
  const newEnvelopePageByUids = async ({ uids = [] } = {}) => {
    counters.envelopePage = (counters.envelopePage ?? 0) + 1;
    const picks = [...new Set(uids.map(Number))].sort((a, b) => a - b);
    return picks.map((u) => state.envelopeQueue[String(u)]).filter(Boolean);
  };

  const attachmentBytes = async (_session, _uid, section) => {
    counters.attachmentBytes = (counters.attachmentBytes ?? 0) + 1;
    return state.attachment[String(section)] ?? Buffer.from('');
  };

  return {
    openInbox, newEnvelopes, newUnseenEnvelopePage, newLatestEnvelopePage, newSearchAll, newEnvelopePageByUids,
    bodyText, attachmentBytes,
  };
}
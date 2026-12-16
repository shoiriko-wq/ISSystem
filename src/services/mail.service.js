/**
 * ISSystem Mail Service
 * メール接続設定 (メールアドレス + パスワード + 暗号化モード) の検証・暗号化保存・監査ログ
 * 初回は未設定 (needs_setup) とし、UI でメールアドレスとパスワードを入力させる
 * 受信ボックス (IMAP 取得) と送信ボックス (SMTP 送信 + IMAP APPEND) を実接続で扱う
 */

import mailModel from '../models/mail.model.js';
import auditModel from '../models/audit.model.js';
import { ApiError } from '../middlewares/error.middleware.js';
import {
  probeImap, probeSmtp, imapFetchMessages, imapAppend, imapMarkSeen, imapSearchUids, smtpSend,
  parseMessage, buildRawMessage, imapSetKeywords, extractMessageId,
  imapOpenInbox, imapFetchNewEnvelopes, imapFetchUnseenEnvelopePage, imapFetchLatestEnvelopePage, imapFetchBodyText, imapFetchAttachmentBytes,
  imapMoveMessage, imapDeleteMessage, imapUnflagDeleted,
  imapSearchAllUids, imapFetchEnvelopePage,
  imapListFolders, imapCreateFolder,
  normalizeTlsMode, DEFAULT_TIMEOUT_MS,
} from './mail.transport.js';
import { onlineUserIds } from '../utils/presence.js';
import config from '../../config/default.js';

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const HOST_RE = /^[A-Za-z0-9.-]+$/;
const MIN_PASSWORD = 5;
const MAX_RECIPIENTS = 20;

// --- 無限スクロール用ページング定数 ---
const PAGE_SIZE = 50;         // 受信・送信ボックスの1ページ表示件数 (初期読み込みと同じ)
const IMAP_PAGE_SIZE = 50;    // IMAP から1回に取得する件数 (過去分を遡る1ページ分)
const IMAP_HISTORY_CAP = 400; // IMAP から取り込む受信履歴の上限 (学校メールサーバーへの負荷と初回同期時間対策)

/** .env に保存されたメールサーバー初期値（GitHub にはコミットしない秘匿情報。暗号化の既定は TLS を使用しない） */
function mailDefaults() {
  const m = config.mail || {};
  return {
    imap_host: m.imapHost ?? null,
    imap_port: m.imapPort ?? null,
    imap_tls: normalizeTlsMode(m.imapTls),
    imap_folder: m.inboxFolder ?? 'INBOX',
    smtp_host: m.smtpHost ?? null,
    smtp_port: m.smtpPort ?? null,
    smtp_tls: normalizeTlsMode(m.smtpTls),
    sent_folder: m.sentFolder ?? 'Sent',
    draft_folder: m.draftFolder ?? '[Drafts]',
    trash_folder: m.trashFolder ?? '[Trash]',
    display_name: m.displayName ?? null,
    timeout_ms: m.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  };
}

/** メールアドレス検証 (小文字化・trim) */
function normalizeEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  if (!email) throw new ApiError(400, 'メールアドレスを入力してください。');
  if (!EMAIL_RE.test(email)) throw new ApiError(400, 'メールアドレスの形式が正しくありません。');
  return email;
}

/** メールパスワード検証 (平文のまま保存せず、長さのみ検証) */
function normalizePassword(raw) {
  const pw = String(raw ?? '');
  if (!pw.trim()) throw new ApiError(400, 'メールパスワードを入力してください。');
  if (pw.length < MIN_PASSWORD) throw new ApiError(400, `メールパスワードは${MIN_PASSWORD}文字以上で入力してください。`);
  return pw;
}

/** サーバー名検証 (未入力なら null) */
function normalizeHost(raw, label) {
  const rawStr = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!rawStr) return null;
  const host = rawStr.toLowerCase();
  if (!HOST_RE.test(host)) throw new ApiError(400, `${label}のサーバー名が正しくありません。`);
  return host;
}

/** ポート番号検証 (未入力なら null) */
function normalizePort(raw, label) {
  const rawStr = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!rawStr) return null;
  const port = Number(rawStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ApiError(400, `${label}のポート番号が正しくありません。`);
  return port;
}

/** 暗号化モード検証 ('none' = 暗号化なし / 'starttls' / 'tls' = TLS 直結。未指定なら既定値) */
function normalizeTlsField(raw, label, fallback) {
  const rawStr = raw === undefined || raw === null ? '' : String(raw).trim().toLowerCase();
  if (!rawStr) return fallback;
  const mode = normalizeTlsMode(rawStr);
  if (mode !== rawStr) throw new ApiError(400, `${label}の暗号化モードが正しくありません（暗号化なし / STARTTLS / TLS 直結）。`);
  return mode;
}

/** IMAP フォルダ名検証 (未入力なら既定値) */
function normalizeFolder(raw, label, fallback) {
  const rawStr = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!rawStr) return fallback;
  if (rawStr.length > 128 || /[\r\n]/.test(rawStr)) throw new ApiError(400, `${label}のフォルダ名が正しくありません。`);
  return rawStr;
}

/** 差出人名検証 (未入力なら null) */
function normalizeDisplayName(raw) {
  const rawStr = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!rawStr) return null;
  if (rawStr.length > 120) throw new ApiError(400, '差出人名は120文字以内で入力してください。');
  return rawStr;
}

/** 宛先一覧検証 (カンマ・スペース区切りのメールアドレス) */
function normalizeRecipients(raw) {
  const text = Array.isArray(raw) ? raw.join(',') : String(raw ?? '');
  const list = text.split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (list.length === 0) throw new ApiError(400, '宛先メールアドレスを入力してください。');
  if (list.length > MAX_RECIPIENTS) throw new ApiError(400, `宛先は${MAX_RECIPIENTS}件までです。`);
  for (const addr of list) {
    if (!EMAIL_RE.test(addr)) throw new ApiError(400, `宛先「${addr}」の形式が正しくありません。`);
  }
  return list;
}

/** DB 行を UI へ返す形へ正規化 (パスワードは一切返さない。未設定時は .env の初期値を返す) */
function toView(row, suggestedEmail = '') {
  const d = mailDefaults();
  return {
    needs_setup: !row,
    id: row ? row.id : null,
    email_address: row ? row.email_address : null,
    suggested_email: row ? row.email_address : suggestedEmail,
    status: row ? row.status : 'UNVERIFIED',
    imap_host: row?.imap_host ?? d.imap_host,
    imap_port: row?.imap_port ?? d.imap_port,
    imap_tls: row?.imap_tls ?? d.imap_tls,
    imap_folder: row?.imap_folder ?? d.imap_folder,
    smtp_host: row?.smtp_host ?? d.smtp_host,
    smtp_port: row?.smtp_port ?? d.smtp_port,
    smtp_tls: row?.smtp_tls ?? d.smtp_tls,
    sent_folder: row?.sent_folder ?? d.sent_folder,
    draft_folder: row?.draft_folder ?? d.draft_folder,
    trash_folder: row?.trash_folder ?? d.trash_folder,
    display_name: row?.display_name ?? d.display_name,
    // パスワードは平文も復号値も返さない。「設定済みか」の真偽だけを出す
    // (UI はこれを見て「変更する場合のみ入力」に切り替える)
    has_password: row ? mailModel.hasStoredPassword(row.password_enc) : false,
    last_checked_at: row?.last_checked_at ?? null,
    updated_at: row ? row.updated_at : null,
  };
}

/** メッセージ行を UI へ返す形へ正規化 (folder = 'inbox' 受信 / 'sent' 送信) */
function toMessageView(row) {
  return {
    id: row.id,
    folder: row.folder,
    uid: row.uid ?? null,
    sender_name: row.sender_name,
    sender_email: row.sender_email,
    recipients: String(row.recipients || '').split(',').filter(Boolean),
    subject: row.subject,
    body: row.body ?? '',
    attachments: Array.isArray(row.attachments) ? row.attachments : JSON.parse(row.attachments || '[]'),
    has_attachments: Number(row.has_attachments) === 1,
    html_stripped: Number(row.html_stripped) === 1,
    is_read: Number(row.is_read) === 1,
    received_at: row.received_at,
    message_id: row.message_id ?? null,
    in_reply_to: row.in_reply_to ?? null,
    imap_flags: String(row.imap_flags || ''),
  };
}

/** 接続プローブ (テスト時に差し替え可能なシーム) */
/** mail_messages.attachments (JSON 文字列) を配列へ変換 */
function parseAttachments(raw) {
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const probes = {
  imap: probeImap,
  smtp: probeSmtp,
  fetch: imapFetchMessages,
  append: imapAppend,
  markSeen: imapMarkSeen,
  search: imapSearchUids,
  searchAll: imapSearchAllUids,
  envelopePage: imapFetchEnvelopePage,
  send: smtpSend,
  openInbox: imapOpenInbox,
  newEnvelopes: imapFetchNewEnvelopes,
  unseenEnvelopePage: imapFetchUnseenEnvelopePage,
  latestEnvelopePage: imapFetchLatestEnvelopePage,
  bodyText: imapFetchBodyText,
  attachmentBytes: imapFetchAttachmentBytes,
  move: imapMoveMessage,
  deleteMsg: imapDeleteMessage,
  unflagDeleted: imapUnflagDeleted,
  setKeywords: imapSetKeywords,
  listFolders: imapListFolders,
  create: imapCreateFolder,
};

/**
 * 接続プローブと送受信関数の差し替え (検証専用。引数が空なら実装へ戻す)
 * @param {{imap?: Function, smtp?: Function, fetch?: Function, append?: Function, markSeen?: Function, search?: Function, send?: Function}} overrides
 */
export function setProbeOverrides(overrides = {}) {
  probes.imap = overrides.imap ?? probeImap;
  probes.smtp = overrides.smtp ?? probeSmtp;
  probes.fetch = overrides.fetch ?? imapFetchMessages;
  probes.append = overrides.append ?? imapAppend;
  probes.markSeen = overrides.markSeen ?? imapMarkSeen;
  probes.search = overrides.search ?? imapSearchUids;
  probes.searchAll = overrides.searchAll ?? imapSearchAllUids;
  probes.envelopePage = overrides.envelopePage ?? imapFetchEnvelopePage;
  probes.send = overrides.send ?? smtpSend;
  probes.openInbox = overrides.openInbox ?? imapOpenInbox;
  probes.newEnvelopes = overrides.newEnvelopes ?? imapFetchNewEnvelopes;
  probes.unseenEnvelopePage = overrides.unseenEnvelopePage ?? imapFetchUnseenEnvelopePage;
  probes.latestEnvelopePage = overrides.latestEnvelopePage ?? imapFetchLatestEnvelopePage;
  probes.bodyText = overrides.bodyText ?? imapFetchBodyText;
  probes.attachmentBytes = overrides.attachmentBytes ?? imapFetchAttachmentBytes;
  probes.move = overrides.move ?? imapMoveMessage;
  probes.deleteMsg = overrides.deleteMsg ?? imapDeleteMessage;
  probes.unflagDeleted = overrides.unflagDeleted ?? imapUnflagDeleted;
  probes.setKeywords = overrides.setKeywords ?? imapSetKeywords;
  probes.listFolders = overrides.listFolders ?? imapListFolders;
  probes.create = overrides.create ?? imapCreateFolder;
}

/** 接続設定から IMAP / SMTP をテストし status を決める (暗号化モードは設定値を使う) */
async function probeSettings({ email, password, imapHost, imapPort, imapTls, smtpHost, smtpPort, smtpTls }) {
  const timeoutMs = config.mail?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const imap = await probes.imap({
    host: imapHost,
    port: imapPort,
    tlsMode: imapTls,
    user: email,
    password,
    timeoutMs,
  });
  const smtp = await probes.smtp({
    host: smtpHost,
    port: smtpPort,
    tlsMode: smtpTls,
    user: email,
    password,
    timeoutMs,
  });
  return { imap, smtp, status: imap.ok && smtp.ok ? 'VERIFIED' : 'FAILED' };
}



/** 接続設定から送受信用のパラメータを作る (パスワードは復号して使う) */
function transportParams(row) {
  const password = mailModel.decryptPassword(row.password_enc);
  if (!password) {
    throw new ApiError(409, '登録済みパスワードを復号できません。再度入力して保存してください。');
  }
  const d = mailDefaults();
  return {
    email: row.email_address,
    password,
    imapHost: row.imap_host ?? d.imap_host,
    imapPort: row.imap_port ?? d.imap_port,
    imapTls: normalizeTlsMode(row.imap_tls ?? d.imap_tls),
    imapFolder: row.imap_folder ?? d.imap_folder,
    smtpHost: row.smtp_host ?? d.smtp_host,
    smtpPort: row.smtp_port ?? d.smtp_port,
    smtpTls: normalizeTlsMode(row.smtp_tls ?? d.smtp_tls),
    sentFolder: row.sent_folder ?? d.sent_folder,
    draftFolder: row.draft_folder ?? d.draft_folder,
    trashFolder: row.trash_folder ?? d.trash_folder,
    displayName: row.display_name ?? d.display_name ?? row.sender_name ?? null,
    timeoutMs: d.timeout_ms,
  };
}

/** DB のフォルダ名 ('inbox'/'sent'/'drafts'/'trash') をそのアカウントの IMAP フォルダ名へ対応付ける */
function folderImapName(p, folder) {
  if (folder === 'sent') return p.sentFolder;
  if (folder === 'drafts') return p.draftFolder;
  if (folder === 'trash') return p.trashFolder;
  return p.imapFolder;
}

/**
 * 下書き・ごみ箱・送信済みの IMAP 実名候補 (サーバーごとの既定名。special-use フラグが無いサーバーの名前照合用)。
 * Gmail の [Gmail]/Drafts、Dovecot Maildir++ の .Drafts、Dovecot 標準の Deleted Messages を網羅する。
 */
const FOLDER_NAME_CANDIDATES = {
  drafts: ['drafts', 'gmail/drafts', 'draft', '下書き', '下書きフォルダ'],
  trash: ['trash', 'gmail/trash', 'deleted messages', 'deleted', 'ゴミ箱', 'ごみ箱', 'ごみ箱フォルダ'],
  sent: ['sent', 'gmail/sent mail', 'sent messages', 'sent items', 'outbox', '送信済み', '送信済みフォルダ'],
};

/** フォルダ名照合の正規化 (括弧・先頭の .・末尾の / を落とし小文字化。Dovecot の .Drafts と [Gmail]/Drafts を同一視) */
function folderKey(name) {
  return String(name ?? '').trim().toLowerCase().replace(/^\.+/, '').replace(/[\[\]]/g, '').replace(/\/+$/, '');
}

/** アカウントごとの IMAP フォルダ一覧キャッシュ (account_id -> { expires, folders, map, ok, last_error }) */
const folderCache = new Map();

/** フォルダ一覧キャッシュ失効 (アカウント保存でフォルダ名設定が変わる・アカウント削除・CREATE 直後) */
function invalidateFolderCache(accountId) {
  folderCache.delete(String(accountId));
}

/**
 * IMAP LIST (LIST "" "*") から下書き・ごみ箱・送信済みの実名を決める (成功 15分、失敗 30秒キャッシュ)。
 * 優先順: 上級設定欄の実名 (LIST に在る) → special-use フラグ (\Drafts / \Trash / \Sent, RFC 6154) → 名前候補。
 * LIST が取れないアカウントは上級設定欄の名前へ退避する (既存動作を保つ)。
 */
async function resolveFolderMap(p, account, { force = false } = {}) {
  const key = String(account.id);
  const cached = folderCache.get(key);
  if (!force && cached && cached.expires > Date.now()) return cached;

  let folders = [];
  let ok = true;
  let lastError = null;
  try {
    folders = await probes.listFolders({
      host: p.imapHost, port: p.imapPort, tlsMode: p.imapTls,
      user: p.email, password: p.password, timeoutMs: p.timeoutMs,
    });
  } catch (err) {
    ok = false;
    lastError = err.message;
    console.warn(`[Mail:folders] account=${account.id} のフォルダ一覧が取れず上級設定欄の名前へ退避: ${err.message}`);
  }

  // 直前の成功一覧がある場合は LIST 失敗でキャッシュを上書きしない (実名解決を安定させ、失敗時に設定名へ落さない)
  if (!ok && cached && cached.ok) return cached;

  const byName = new Map(folders.map((f) => [folderKey(f.name), f]));
  const bySpecial = new Map();
  for (const f of folders) {
    if (f.special && !bySpecial.has(f.special)) bySpecial.set(f.special, f);
  }

  const map = {};
  for (const kind of ['drafts', 'trash', 'sent']) {
    const configured = kind === 'drafts' ? p.draftFolder : kind === 'trash' ? p.trashFolder : p.sentFolder;
    const hitConfigured = byName.get(folderKey(configured));
    if (hitConfigured) {
      map[kind] = { name: hitConfigured.name, auto: false };
      continue;
    }
    const hitSpecial = bySpecial.get(kind);
    if (hitSpecial) {
      map[kind] = { name: hitSpecial.name, auto: true };
      continue;
    }
    const hitCandidate = FOLDER_NAME_CANDIDATES[kind].map((c) => byName.get(c)).find((f) => f);
    map[kind] = hitCandidate ? { name: hitCandidate.name, auto: true } : { name: configured, auto: false, missing: true };
  }

  const ttl = ok ? (config.mail?.folderTtlMs ?? 900000) : (config.mail?.folderFailTtlMs ?? 30000);
  const entry = { expires: Date.now() + ttl, folders, map, ok, last_error: lastError };
  folderCache.set(key, entry);
  return entry;
}

/** DB のフォルダ名 ('inbox'/'sent'/'drafts'/'trash') をそのサーバーの実 IMAP フォルダ名へ変える (受信箱は設定名のまま) */
async function imapFolderFor(p, account, folder) {
  if (folder === 'inbox') return p.imapFolder;
  const entry = await resolveFolderMap(p, account);
  return entry.map[folder]?.name ?? folderImapName(p, folder);
}

/** 実名を取り、サーバーに存在しないフォルダは CREATE で作る (Dovecot Maildir++ のサブフォルダは後から作れる。作れなければ実名だけ返す) */
async function ensureImapFolder(p, account, folder) {
  const name = await imapFolderFor(p, account, folder);
  const entry = folderCache.get(String(account.id));
  if (!entry?.ok) return name; // 一覧が取れないサーバーへ CREATE を投じない (接続不能)
  if (entry.folders.some((f) => folderKey(f.name) === folderKey(name))) return name;
  try {
    await probes.create({
      host: p.imapHost, port: p.imapPort, tlsMode: p.imapTls,
      user: p.email, password: p.password, folder: name, timeoutMs: p.timeoutMs,
    });
    invalidateFolderCache(account.id); // 作成直後の一覧を作り直す
  } catch (err) {
    console.warn(`[Mail:folders] account=${account.id} のフォルダ「${name}」を作成できませんでした: ${err.message}`);
  }
  return name;
}

/** 受信サーバーの必須チェック (未設定では受信箱を取得できない) */
function requireImap(p) {
  if (!p.imapHost || !p.imapPort) {
    throw new ApiError(409, '受信サーバー (IMAP) が設定されていません。メール設定で入力してください。');
  }
}

/** 送信サーバーの必須チェック (未設定ではメールを送れない) */
function requireSmtp(p) {
  if (!p.smtpHost || !p.smtpPort) {
    throw new ApiError(409, '送信サーバー (SMTP) が設定されていません。メール設定で入力してください。');
  }
}

/**
 * SMTP 送信結果の正規化 (プローブは文字列成功でも { ok, message } でも受け取れる)
 * 成功・失敗のどちらでも日本語メッセージが必ず付く形へ揃える (undefined が表示されない)
 * @param {string | { ok?: boolean, message?: string }} result
 */
function normalizeSendResult(result) {
  if (typeof result === 'string') return { ok: true, message: result };
  if (!result || typeof result !== 'object') {
    return { ok: false, message: 'SMTP サーバーから応答が取れませんでした。送信設定とサーバーの状態を確認してください。' };
  }
  const ok = Boolean(result.ok);
  return { ok, message: result.message || (ok ? 'SMTP 送信完了' : '送信サーバーが拒否しました (応答メッセージなし)') };
}

/** 送信用アカウント解決 (account_id 未指定は主アカウント = 作成1件目) */
async function resolveAccount(user, accountId = null) {
  return accountId
    ? await mailModel.getAccountById(accountId, user.id)
    : await mailModel.getAccount(user.id);
}

export const mailService = {
  /** 自分のメール接続設定取得 (初回は needs_setup = true。1件目を主アカウントとして返す) */
  async getAccount(user) {
    const row = await mailModel.getAccount(user.id);
    const profileEmail = row ? '' : await mailModel.getUserEmail(user.id);
    return toView(row, profileEmail || '');
  },

  /** 自分の全メール接続設定 (アカウントタブ表示用。未設定時は .env 初期値 1 件を needs_setup で返す) */
  async listAccounts(user) {
    const rows = await mailModel.listAccountsForUser(user.id);
    if (rows.length === 0) {
      const profileEmail = await mailModel.getUserEmail(user.id);
      return { accounts: [toView(null, profileEmail || '')] };
    }
    return { accounts: rows.map((row) => toView(row)) };
  },

  /** メール接続設定の登録 / 更新 (パスワードは暗号化して保存。暗号化モードとフォルダも保存) */
  async saveAccount(payload, user) {
    const body = payload || {};
    const email = normalizeEmail(body.email_address ?? body.email);
    const d = mailDefaults();
    const imapHost = normalizeHost(body.imap_host ?? body.imapHost, '受信サーバー (IMAP)') ?? d.imap_host;
    const imapPort = normalizePort(body.imap_port ?? body.imapPort, '受信サーバー (IMAP)') ?? d.imap_port;
    const imapTls = normalizeTlsField(body.imap_tls ?? body.imapTls, '受信サーバー (IMAP)', d.imap_tls);
    const imapFolder = normalizeFolder(body.imap_folder ?? body.imapFolder, '受信フォルダ', d.imap_folder);
    const smtpHost = normalizeHost(body.smtp_host ?? body.smtpHost, '送信サーバー (SMTP)') ?? d.smtp_host;
    const smtpPort = normalizePort(body.smtp_port ?? body.smtpPort, '送信サーバー (SMTP)') ?? d.smtp_port;
    const smtpTls = normalizeTlsField(body.smtp_tls ?? body.smtpTls, '送信サーバー (SMTP)', d.smtp_tls);
    const sentFolder = normalizeFolder(body.sent_folder ?? body.sentFolder, '送信済みフォルダ', d.sent_folder);
    const draftFolder = normalizeFolder(body.draft_folder ?? body.draftFolder, '下書きフォルダ', d.draft_folder);
    const trashFolder = normalizeFolder(body.trash_folder ?? body.trashFolder, 'ごみ箱フォルダ', d.trash_folder);
    const displayName = normalizeDisplayName(body.display_name ?? body.displayName);

    // id 指定は自分のアカウントを更新、未指定は同一アドレスがあれば更新 / 無ければ新規作成
    const requestedId = body.id ? String(body.id) : null;
    const targetRow = requestedId
      ? await mailModel.getAccountById(requestedId, user.id)
      : (email ? await mailModel.getAccountByEmail(user.id, email) : null);
    if (requestedId && !targetRow) {
      throw new ApiError(404, '更新対象のメール接続設定が見つかりません。');
    }

    // パスワードは「入力があれば更新・空なら保存済み继续使用」。
    // 平文をクライアントへ返さない設計のため、設定済みアカウントでは再入力しなくてもよい。
    // (旧実装は空なら 400 を出し、password_enc を空暗号文で上書きしていた = 毎回再入力強要)
    const rawPassword = String(body.password ?? '');
    let passwordEnc;
    let passwordChanged;
    if (rawPassword.trim()) {
      passwordEnc = mailModel.encryptPassword(normalizePassword(rawPassword));
      passwordChanged = true;
    } else if (targetRow?.password_enc && mailModel.hasStoredPassword(targetRow.password_enc)) {
      passwordEnc = targetRow.password_enc; // 変更しない = 保存済み暗号文をそのまま据え置く
      passwordChanged = false;
    } else {
      throw new ApiError(400, 'メールパスワードを入力してください。');
    }

    const saved = await mailModel.upsertAccount({
      id: targetRow?.id ?? null,
      user_id: user.id,
      email_address: email,
      password_enc: passwordEnc,
      imap_host: imapHost,
      imap_port: imapPort,
      imap_tls: imapTls,
      imap_folder: imapFolder,
      smtp_host: smtpHost,
      smtp_port: smtpPort,
      smtp_tls: smtpTls,
      sent_folder: sentFolder,
      draft_folder: draftFolder,
      trash_folder: trashFolder,
      display_name: displayName,
      status: 'UNVERIFIED',
    });

    if (!saved) throw new ApiError(500, 'メール接続設定の保存に失敗しました。');

    // フォルダ名設定が変わるので IMAP フォルダ一覧キャッシュを作り直す
    invalidateFolderCache(saved.id);

    await auditModel.logAction({
      userId: user.id,
      action: 'MAIL_ACCOUNT_SAVE',
      targetEntity: 'MAIL_ACCOUNT',
      targetId: saved.id,
      changesJson: JSON.stringify({
        // パスワード自体は監査ログへ出さない (変更した真偽だけ記録する)
        password_changed: passwordChanged,
        email_address: saved.email_address,
        imap_host: saved.imap_host,
        imap_port: saved.imap_port,
        imap_tls: saved.imap_tls,
        imap_folder: saved.imap_folder,
        smtp_host: saved.smtp_host,
        smtp_port: saved.smtp_port,
        smtp_tls: saved.smtp_tls,
        sent_folder: saved.sent_folder,
        display_name: saved.display_name,
      }),
    });

    // 保存直後に常時接続 (IMAP IDLE) を開き、受信箱の最新1ページを直ちに受信する (cron の30秒照合を待たせない)
    dropWatchForAccount(saved.id);
    try {
      await ensureActiveWatchForUser(user.id, pollState.io);
      console.log(`[Mail:save] account=${saved.id} 保存直後に常時接続と受信箱 prime を試みました (watch=${pollState.watch.size})`);
    } catch (err) {
      // IMAP に届かなくても設定保存は成功している (常時接続は cron の照合でやり直す)
      console.warn(`[Mail:save] 保存直後の常時接続開始に失敗しました: ${err.message}`);
    }

    return toView(saved);
  },

  /** メール接続設定の削除 (accountId 指定はそのアカウントのみ / 未指定は自分の全アカウント) */
  async deleteAccount(user, accountId = null) {
    const rows = accountId
      ? await mailModel.listAccountsForUser(user.id).then((all) => all.filter((r) => r.id === String(accountId)))
      : await mailModel.listAccountsForUser(user.id);
    if (!rows.length) throw new ApiError(404, 'メール接続設定が見つかりません。');

    const targetIds = rows.map((r) => r.id);
    await Promise.all(targetIds.map((id) => mailModel.deleteAccount(user.id, id)));
    for (const id of targetIds) invalidateFolderCache(id);

    for (const row of rows) {
      await auditModel.logAction({
        userId: user.id,
        action: 'MAIL_ACCOUNT_DELETE',
        targetEntity: 'MAIL_ACCOUNT',
        targetId: row.id,
        changesJson: JSON.stringify({ email_address: row.email_address }),
      });
    }

    return { ok: true };
  },

  /**
   * ボックス表示 (folder='inbox' 受信ボックス / 'sent' 送信ボックス。DBに保存済みだけを返す)
   * GET /api/mail/messages?folder=inbox|sent&account_id=&limit=&before=&before_id=
   *   limit      : 1ページ件数 (既定 PAGE_SIZE / 最大 100)
   *   before+id   : 直前ページ最古の行のカーソル (keyset ページングで古いページを返す)
   * 応答に total(総件数) / unread(受信ボックス全履歴の未読) / has_more(古い行が残る) / oldest(次ページカーソル) を添える
   */
  async getInbox(user, folder = 'inbox', accountId = null, options = {}) {
    const account = await resolveAccount(user, accountId);
    if (!account) {
      throw new ApiError(409, 'メール接続設定が未登録です。最初にメールアドレスとパスワードを登録してください。');
    }

    const normalized = ['inbox', 'sent', 'drafts', 'trash'].includes(folder) ? folder : 'inbox';
    const limit = Math.min(100, Math.max(1, Number(options.limit) || PAGE_SIZE));
    const cursor = options.before && options.before_id ? { received_at: options.before, id: options.before_id } : null;
    const { rows, hasMore } = await mailModel.listMessagesPage(account.id, normalized, limit, cursor);
    const messages = rows.map(toMessageView);
    const total = await mailModel.countMessages(account.id, normalized);
    const unread = normalized === 'inbox' ? await mailModel.countUnreadAccount(account.id, 'inbox') : 0;

    // 最終確認時刻を記録 (最初のページ読み込み時だけ。監査ログ対象外)
    if (!cursor) await mailModel.touchLastChecked(account.id);

    const oldest = rows.length ? { received_at: rows[rows.length - 1].received_at, id: rows[rows.length - 1].id } : null;
    // imap_more: 受信箱の IMAP 過去分が残る (未接続は null = 未判定。到達不能を「尽きた」と判定しない)
    const imap_more = imapMoreState(account.id, normalized, total);
    return { folder: normalized, account_id: account.id, messages, total, unread, has_more: hasMore, oldest, imap_more };
  },

  /**
   * 1アカウントの受信 (IMAP へ接続し、未保存の新着をDBへ幂等に書き込んで受信ボックスを一覧化)
   * UI の手動受信ボタン (fetchInbox) が使う。常時接続 IDLE はヘッダだけ取り込む ingestNewEnvelopes を使う (本文は lazy 取得)
   */
  async fetchInboxForAccount(user, account) {
    const p = transportParams(account);
    requireImap(p);

    // 受信失敗（DNS/接続/ログイン）は 502 で返す（cron では失敗カウントへ変換して落とす）
    let fetched = [];
    try {
      fetched = await probes.fetch({
        host: p.imapHost,
        port: p.imapPort,
        tlsMode: p.imapTls,
        user: p.email,
        password: p.password,
        folder: p.imapFolder,
        timeoutMs: p.timeoutMs,
      });
    } catch (err) {
      throw new ApiError(502, `受信に失敗しました: ${err.message}`);
    }

    let added = 0;
    for (const item of fetched) {
      const existing = await mailModel.findByUid(account.id, 'inbox', item.uid);
      if (existing) continue;
      // raw から解析し、項目が欠けていれば取得値・アカウントアドレス・サーバー時刻で埋める (NOT NULL 維持)
      const parsed = parseMessage(item.raw ?? '', item.internaldate ?? item.received_at ?? null);
      const senderEmail = (parsed.sender_email || item.sender_email || account.email_address).toLowerCase();
      const saved = await mailModel.upsertInboxMessage({
        account_id: account.id,
        user_id: user.id,
        uid: item.uid,
        sender_name: parsed.sender_name || item.sender_name || senderEmail,
        sender_email: senderEmail,
        subject: parsed.subject || item.subject || '',
        body: parsed.body ?? item.body ?? '',
        is_read: item.seen === true,
        received_at: parsed.received_at ?? item.received_at ?? item.internaldate ?? new Date().toISOString(),
        message_id: parsed.message_id ?? null,
        in_reply_to: parsed.in_reply_to ?? null,
      });
      if (saved) added += 1;
    }

    await mailModel.touchLastChecked(account.id);

    const { rows, hasMore } = await mailModel.listMessagesPage(account.id, 'inbox', PAGE_SIZE, null);
    const messages = rows.map(toMessageView);
    const total = await mailModel.countMessages(account.id, 'inbox');
    const unread = await mailModel.countUnreadAccount(account.id, 'inbox');
    const oldest = rows.length ? { received_at: rows[rows.length - 1].received_at, id: rows[rows.length - 1].id } : null;
    return {
      folder: 'inbox',
      account_id: account.id,
      messages,
      total,
      unread,
      has_more: hasMore,
      oldest,
      imap_more: imapMoreState(account.id, 'inbox', total),
      fetched: fetched.length,
      added,
    };
  },

  /**
   * 受信ボックスの過去分を1ページ分遡る (无限スクロールの裏先読み)
   * POST /api/mail/inbox/older (account_id 未指定は主アカウント)
   * カーソル = DB に保存済みの最古 UID。IMAP の全 UID (UID SEARCH ALL 昇順) からその直前の1ページだけ選ぶ。
   * ヘッダ (ENVELOPE + BODYSTRUCTURE + FLAGS) だけ取得する (本文はメールを開いた時に遅延取得)。
   * 常時 IDLE セッションが開いているアカウントはログインと SELECT をしない (先読みを1往復で終わらせる)。
   * more: IMAP 側にまだ古い UID が残る。capped: IMAP_HISTORY_CAP で打ち切り。stored: DB の受信箱総件数。
   */
  async fetchOlder(user, accountId = null, limit = IMAP_PAGE_SIZE) {
    const account = await resolveAccount(user, accountId);
    if (!account) {
      throw new ApiError(409, 'メール接続設定が未登録です。最初にメールアドレスとパスワードを登録してください。');
    }

    const p = transportParams(account);
    requireImap(p);
    const pageSize = Math.max(1, Math.min(100, Number(limit) || IMAP_PAGE_SIZE));

    // IMAP から取り込む履歴の上限 (学校メールサーバーへの負荷と初回同期時間対策)。上限に達したら打ち切り
    const total = await mailModel.countMessages(account.id, 'inbox');
    const room = IMAP_HISTORY_CAP - total;
    // IDLE の exists と DB 総件数で「DB の後ろに IMAP の残存があるか」を答える (未判定は null = 尽きたとは断定しない)
    const imapMore = imapMoreState(account.id, 'inbox', total);
    if (room <= 0) return { account_id: account.id, added: 0, fetched: 0, stored: total, page_size: pageSize, more: false, capped: true, imap_more: imapMore };

    const session = watchSessionFor(account.id);
    let uids = [];
    try {
      uids = await probes.searchAll({
        session,
        host: p.imapHost,
        port: p.imapPort,
        tlsMode: p.imapTls,
        user: p.email,
        password: p.password,
        folder: p.imapFolder,
        timeoutMs: p.timeoutMs,
      });
    } catch (err) {
      throw new ApiError(502, `受信に失敗しました: ${err.message}`);
    }

    // カーソルの直前 (新しめの順) が次の1ページ。DB に何も無い場合は最新1ページを先読みする
    const known = (await mailModel.listStoredUids(account.id, 'inbox')).map((u) => Number(u)).filter((n) => Number.isInteger(n));
    const oldestStored = known.length ? Math.min(...known) : null;
    const older = oldestStored !== null ? uids.filter((u) => u < oldestStored) : uids.slice();
    const targets = older.slice(-Math.min(pageSize, room));
    if (!targets.length) {
      return { account_id: account.id, added: 0, fetched: 0, stored: total, page_size: pageSize, more: false,
        capped: total >= IMAP_HISTORY_CAP, imap_more: imapMore };
    }

    let envelopes = [];
    try {
      envelopes = await probes.envelopePage({
        session,
        host: p.imapHost,
        port: p.imapPort,
        tlsMode: p.imapTls,
        user: p.email,
        password: p.password,
        folder: p.imapFolder,
        uids: targets,
        timeoutMs: p.timeoutMs,
      });
    } catch (err) {
      throw new ApiError(502, `受信に失敗しました: ${err.message}`);
    }

    let added = 0;
    for (const env of envelopes) {
      if (!env.uid) continue;
      const saved = await mailModel.upsertHeader({
        account_id: account.id,
        user_id: user.id,
        uid: env.uid,
        sender_name: env.sender_name,
        sender_email: env.sender_email,
        subject: env.subject,
        attachments: env.attachments,
        html_stripped: env.is_html,
        received_at: env.date,
      });
      if (saved) added += 1;
    }

    const stored = total + added;
    return {
      account_id: account.id,
      added,
      fetched: envelopes.length,
      stored,
      page_size: pageSize,
      more: older.length > targets.length,
      capped: stored + (older.length - targets.length) >= IMAP_HISTORY_CAP,
      imap_more: imapMoreState(account.id, 'inbox', stored),
    };
  },

  /**
   * 受信ボックスの手動取得 (UI の受信ボタン)
   * POST /api/mail/inbox/refresh (account_id 未指定は主アカウント)
   */
  async fetchInbox(user, accountId = null) {
    const account = await resolveAccount(user, accountId);
    if (!account) {
      throw new ApiError(409, 'メール接続設定が未登録です。最初にメールアドレスとパスワードを登録してください。');
    }
    return this.fetchInboxForAccount(user, account);
  },

  /**
   * 受信ボックスの手動取得 (UI の受信ボタン)
   * POST /api/mail/inbox/refresh (account_id 未指定は主アカウント)
   */
  async fetchInbox(user, accountId = null) {
    const account = await resolveAccount(user, accountId);
    if (!account) {
      throw new ApiError(409, 'メール接続設定が未登録です。最初にメールアドレスとパスワードを登録してください。');
    }
    return this.fetchInboxForAccount(user, account);
  },

  /**
   * メール送信 (SMTP で送り、送信済みボックスへDB保存。IMAP が設定済みなら送信済みフォルダへも保存)
   * POST /api/mail/send (payload.account_id 未指定は主アカウント)
   */
  async sendMessage(user, payload) {
    const account = await resolveAccount(user, payload?.account_id ?? payload?.accountId ?? null);
    if (!account) {
      throw new ApiError(409, 'メール接続設定が未登録です。最初にメールアドレスとパスワードを登録してください。');
    }

    const p = transportParams(account);
    requireSmtp(p);

    const recipients = normalizeRecipients(payload?.to ?? payload?.recipients);
    const subject = String(payload?.subject ?? '').trim();
    const bodyText = String(payload?.body ?? payload?.text ?? '').replace(/\r/g, '');
    if (!subject) throw new ApiError(400, '件名を入力してください。');
    if (!bodyText) throw new ApiError(400, '本文を入力してください。');

    // 返信・転送 (reply_mode と返信・転送元のメールIDで In-Reply-To / References と \Answered /\Forwarded を決める)
    const replyMode = ['reply', 'reply-all', 'forward'].includes(String(payload?.reply_mode ?? '')) ? String(payload.reply_mode) : null;
    const replyToId = payload?.reply_to_id ? String(payload.reply_to_id) : null;
    if (replyToId && !replyMode) throw new ApiError(400, '返信・転送の形式が指定されていません。');
    let source = null;
    if (replyToId) {
      source = await mailModel.getMessageById(replyToId, user.id);
      if (!source) throw new ApiError(404, '返信・転送元のメールが見つかりません。');
      if (String(source.account_id) !== String(account.id)) throw new ApiError(400, '返信・転送元は同じアカウントのメールだけです。');
    }

    const raw = buildRawMessage({
      from: p.email,
      displayName: p.displayName,
      to: recipients,
      subject,
      body: bodyText,
      inReplyTo: source?.message_id ?? null,
      references: [source?.in_reply_to, source?.message_id].filter(Boolean).join(' '),
    });

    // 送信失敗（DNS/接続/ログイン）は 502 で返す（500 の SERVER_ERROR 相当の 502 として監査ログに記録される）
    let sent;
    try {
      sent = normalizeSendResult(
        await probes.send({
          host: p.smtpHost,
          port: p.smtpPort,
          tlsMode: p.smtpTls,
          user: p.email,
          password: p.password,
          from: p.email,
          to: recipients,
          raw,
          timeoutMs: p.timeoutMs,
        })
      );
    } catch (err) {
      throw new ApiError(502, `送信に失敗しました: ${err.message}`);
    }

    if (!sent.ok) throw new ApiError(502, `送信に失敗しました: ${sent.message}`);

    const row = await mailModel.addSentMessage({
      account_id: account.id,
      user_id: user.id,
      sender_email: p.email,
      sender_name: p.displayName || '',
      recipients,
      subject,
      body: bodyText,
      message_id: extractMessageId(raw),
      in_reply_to: source?.message_id ?? null,
    });

    // 送信済みフォルダへの保存は送信成功とは切り分ける (IMAP 未設定なら行わない)
    let appendWarning = null;
    if (p.imapHost && p.imapPort) {
      try {
        await probes.append({
          host: p.imapHost,
          port: p.imapPort,
          tlsMode: p.imapTls,
          user: p.email,
          password: p.password,
          folder: await ensureImapFolder(p, account, 'sent'),
          raw,
          timeoutMs: p.timeoutMs,
        });
      } catch (err) {
        appendWarning = `送信済みフォルダに保存できませんでした: ${err.message}`;
      }
    }

    // 返信・転送元へ \Answered / \Forwarded を付ける (DB は必ず、IMAP は uid がある行だけ best-effort)
    let keywordWarning = null;
    if (source) {
      const keyword = replyMode === 'forward' ? '\\Forwarded' : '\\Answered';
      await mailModel.markKeywords(source.id, user.id, [keyword]);
      if (p.imapHost && p.imapPort && source.uid) {
        try {
          await probes.setKeywords({
            host: p.imapHost,
            port: p.imapPort,
            tlsMode: p.imapTls,
            user: p.email,
            password: p.password,
            folder: await imapFolderFor(p, account, source.folder),
            uid: source.uid,
            keywords: [keyword],
            timeoutMs: p.timeoutMs,
          });
        } catch (err) {
          keywordWarning = `IMAP の返信元${replyMode === 'forward' ? '転送元' : '返信元'}にマークを付けられませんでした: ${err.message}`;
        }
      }
    }

    await auditModel.logAction({
      userId: user.id,
      action: replyMode === 'forward' ? 'MAIL_FORWARD' : replyMode === 'reply-all' ? 'MAIL_REPLY_ALL' : replyMode === 'reply' ? 'MAIL_REPLY' : 'MAIL_SEND',
      targetEntity: 'MAIL_MESSAGE',
      targetId: row?.id ?? null,
      changesJson: JSON.stringify({ recipients, subject, reply_mode: replyMode, reply_to_id: replyToId }),
    });

    return {
      ok: true,
      message: toMessageView(row),
      append_warning: appendWarning,
      keyword_warning: keywordWarning,
      reply_sent: replyMode === 'reply' || replyMode === 'reply-all',
      forward_sent: replyMode === 'forward',
      reply_mode: replyMode,
      reply_to_id: replyToId,
    };
  },

  /** メッセージを既読にする (自分のボックスのみ。受信ボックスでは IMAP 側にも既読フラグを立てる) */
  async markMessageRead(messageId, user) {
    const row = await mailModel.markRead(messageId, user.id);
    if (!row) throw new ApiError(404, 'メッセージが見つかりません。');

    // IMAP の既読フラグは best-effort (サーバー側の失敗でDBの既読状態を巻き戻さない)
    if (row.folder === 'inbox' && row.uid) {
      try {
        const accountRow = row.account_id
          ? await mailModel.getAccountById(row.account_id, user.id)
          : await mailModel.getAccount(user.id);
        const p = transportParams(accountRow);
        await probes.markSeen({
          host: p.imapHost,
          port: p.imapPort,
          tlsMode: p.imapTls,
          user: p.email,
          password: p.password,
          folder: p.imapFolder,
          uid: row.uid,
          timeoutMs: p.timeoutMs,
        });
      } catch (_err) {
        // 既読はDBで記録済み。サーバー反映は次回以降に任せる
      }
    }

    await auditModel.logAction({
      userId: user.id,
      action: 'MAIL_MESSAGE_READ',
      targetEntity: 'MAIL_MESSAGE',
      targetId: row.id,
      changesJson: JSON.stringify({ subject: row.subject }),
    });

    return toMessageView(row);
  },

  /** 復号した接続設定 (メール送受信機能でのサーバー内部使用 / account_id 未指定は主アカウント) */
  async getDecryptedAccount(user, accountId = null) {
    const row = await resolveAccount(user, accountId);
    if (!row) return null;
    return {
      ...row,
      password: mailModel.decryptPassword(row.password_enc),
    };
  },

  /**
   * 接続テスト (設定済みなら保存設定でテストし status を更新、未保存のフォーム値はテストのみ。
   * フォーム値テストに account_id があればそのアカウントの status と監査へ成否を記録する)
   * POST /api/mail/test
   */
  async testConnection(payload, user) {
    const body = payload || {};
    const d = mailDefaults();
    // account_id が指定され、パスワードが空なら「保存済み設定のテスト」として扱う
    // (UI は編集対象アカウントを空欄パスワードのまま送る。保存済み暗号文で接続する)
    const probeAccountId = body.account_id ?? body.accountId ?? null;
    // パスワード入力があればフォーム値で接続、無ければ保存済み設定 (accountId or 主アカウント) で接続する
    const wantsProbe = (typeof body.password === 'string' && body.password.trim() !== '') || !!probeAccountId;

    let email = null;
    let password = null;
    let row = null;
    let imapHost = null;
    let imapPort = null;
    let imapTls = null;
    let smtpHost = null;
    let smtpPort = null;
    let smtpTls = null;

    if (wantsProbe) {
      // フォーム入力値でのプレテスト (フォーム値だけで DB へ書き込まない。account_id があればそのアカウントの status へ成否を記録する)
      // email は未入力 (空欄) 可 → 保存済みアカウントの値へフォールバックする (空欄なら保存済みのまま)
      const rawEmail = String(body.email_address ?? body.email ?? '').trim();
      if (rawEmail) email = normalizeEmail(rawEmail);
      // パスワードは空欄 = 変更しない を許可する (保存済み暗号文へフォールバックするため 400 を出さない)
      const rawPassword = String(body.password ?? '');
      if (rawPassword.trim()) password = normalizePassword(rawPassword);
      imapHost = normalizeHost(body.imap_host ?? body.imapHost, '受信サーバー') ?? d.imap_host;
      imapPort = normalizePort(body.imap_port ?? body.imapPort, '受信ポート') ?? d.imap_port;
      imapTls = normalizeTlsField(body.imap_tls ?? body.imapTls, '受信サーバー', d.imap_tls);
      smtpHost = normalizeHost(body.smtp_host ?? body.smtpHost, '送信サーバー') ?? d.smtp_host;
      smtpPort = normalizePort(body.smtp_port ?? body.smtpPort, '送信ポート') ?? d.smtp_port;
      smtpTls = normalizeTlsField(body.smtp_tls ?? body.smtpTls, '送信サーバー', d.smtp_tls);
      // メール設定モーダルで編集中のアカウント（account_id 付き）は成否をそのアカウントへ反映する。他人のアカウントは照合されない（null）
      if (probeAccountId) row = await mailModel.getAccountById(probeAccountId, user.id);
      // フォーム値にパスワードが入っていない (= 変更しない) 場合、保存済みアカウントの値で接続する
      // (UI の「空欄なら保存済みのまま」。フォーム値があればその値を優先し、無ければ保存値)
      if (!password) {
        const stored = row || await resolveAccount(user, probeAccountId);
        if (stored) {
          const p = transportParams(stored);
          password = p.password;
          row = row || stored; // status 更新先を保存済みアカウントへ揃える
          email = email || p.email; // フォーム値の email (既に正規化済み) があれば使い、無ければ保存値
          imapHost = normalizeHost(imapHost ?? p.imapHost, '受信サーバー') ?? d.imap_host;
          imapPort = normalizePort(imapPort ?? p.imapPort, '受信ポート') ?? d.imap_port;
          imapTls = normalizeTlsField(imapTls ?? p.imapTls, '受信サーバー', d.imap_tls);
          smtpHost = normalizeHost(smtpHost ?? p.smtpHost, '送信サーバー') ?? d.smtp_host;
          smtpPort = normalizePort(smtpPort ?? p.smtpPort, '送信ポート') ?? d.smtp_port;
          smtpTls = normalizeTlsField(smtpTls ?? p.smtpTls, '送信サーバー', d.smtp_tls);
        }
      }
      // email が未入力のまま (フォーム空欄) で保存済みアカウントも無い場合は400を返す
      if (!email) throw new ApiError(400, 'メールアドレスを入力してください。');
      // password が未解決のまま (保存済みアカウントが無い) 場合は400を返す
      if (!password) throw new ApiError(400, 'メールパスワードを入力してください。');
    } else {
      row = await resolveAccount(user, body.account_id ?? body.accountId ?? null);
      if (!row) {
        throw new ApiError(409, '接続テストの前にメールアドレスとパスワードを登録してください。');
      }
      password = mailModel.decryptPassword(row.password_enc);
      if (!password) {
        throw new ApiError(409, '登録済みパスワードを復号できません。再度入力して保存してください。');
      }
      email = row.email_address;
      imapHost = row.imap_host ?? d.imap_host;
      imapPort = row.imap_port ?? d.imap_port;
      imapTls = normalizeTlsMode(row.imap_tls ?? d.imap_tls);
      smtpHost = row.smtp_host ?? d.smtp_host;
      smtpPort = row.smtp_port ?? d.smtp_port;
      smtpTls = normalizeTlsMode(row.smtp_tls ?? d.smtp_tls);
    }

    if (!imapHost || !imapPort) {
      throw new ApiError(409, '受信サーバー (IMAP) が設定されていません。接続テストの前に設定してください。');
    }
    if (!smtpHost || !smtpPort) {
      throw new ApiError(409, '送信サーバー (SMTP) が設定されていません。接続テストの前に設定してください。');
    }

    const { imap, smtp, status } = await probeSettings({
      email,
      password,
      imapHost,
      imapPort,
      imapTls,
      smtpHost,
      smtpPort,
      smtpTls,
    });

    const result = {
      status,
      imap: { ok: imap.ok, message: imap.message },
      smtp: { ok: smtp.ok, message: smtp.message },
      checked_at: new Date().toISOString(),
      email_address: email,
      imap_host: imapHost,
      imap_port: imapPort,
      imap_tls: imapTls,
      smtp_host: smtpHost,
      smtp_port: smtpPort,
      smtp_tls: smtpTls,
    };

    // 保存済み設定のテスト（account_id を添えたフォーム値テストを含む）は status を更新し監査ログへ残す (テストしたアカウント単位)
    if (row) {
      const updated = await mailModel.setStatus(row.id, status);
      result.account = toView(updated);
      await auditModel.logAction({
        userId: user.id,
        action: 'MAIL_CONNECTION_TEST',
        targetEntity: 'MAIL_ACCOUNT',
        targetId: row.id,
        changesJson: JSON.stringify({
          status,
          imap_ok: imap.ok,
          imap_message: imap.message,
          smtp_ok: smtp.ok,
          smtp_message: smtp.message,
        }),
      });
    }

    return result;
  },

  /** サーバー側cronからの定期受信の入口 (cron.jobs.js が呼ぶ。変化したアカウントのみ WSS 通知) */
  /** アクティブ監視サマリー (テスト用: アカウント数 / 接続中の常時接続セッション数) */
  getActiveWatchSummary() {
    return {
      accounts: pollState.watch.size,
      connected: [...pollState.watch.values()].filter((w) => w.connected).length,
    };
  },

  /** 接続中のユーザ集合からアクティブ監視の開始/停止を照合する (IMAP 取得はせずセッション操作のみ)
   *  onlineUserIds: 接続中の user_id 配列 */
  async reconcileActiveWatch(io, onlineUserIds) {
    return reconcileActiveWatch(io, onlineUserIds);
  },

  /** ユーザの disconnect: そのユーザのアカウント全常時接続セッションをログアウト (2〜3秒で不要) */
  dropWatchForUser(userId) {
    return dropWatchForUser(userId);
  },

  /** 1アカウントの常時接続セッションだけ閉じる (設定保存後にパスワード変更で開き直す) */
  dropWatchForAccount(accountId) {
    return dropWatchForAccount(accountId);
  },

  /** cron 照合フック (activeSyncMs ごと。IMAP 取得はせず接続集合のみ照合) */
  async reconcileActiveWatchCron(io) {
    return reconcileActiveWatchCron(io);
  },

  /** 夜間清理フック (受信から bodyCacheDays 日超の受信ボックス本文だけを NULL に戻す) */
  async cleanupBodies() {
    const days = config.mail?.bodyCacheDays ?? 30;
    const n = await mailModel.nullOldBodies(days);
    return n;
  },

  /** メール詳細の本文取得。本文キャッシュにあれば DB から返す (IMAP 取得なし)。
   *  無ければそのメッセージのフォルダ (受信箱・送信済み・下書き・ごみ箱) から text/plain を取得し
   *  (HTML 専用メールはタグ除去) キャッシュへ UPDATE する。uid の無い行 (下書き・自システム送信) は IMAP 取得しない */
  async getMessageBody(user, messageId) {
    const row = await mailModel.getMessageById(messageId, user.id);
    if (!row) throw new ApiError(404, 'メールが見つかりません。');
    // キャッシュヒット: 本文があればそのまま返す (IMAP 取得しない)
    if (row.body != null && row.body !== '') {
      return { id: row.id, body: row.body, html_stripped: Number(row.html_stripped) === 1, attachments: parseAttachments(row.attachments) };
    }
    // uid が無いレコード (下書きと自システム送信) は IMAP から取得できない
    if (!row.uid) {
      return { id: row.id, body: row.body ?? '', html_stripped: Number(row.html_stripped) === 1, attachments: parseAttachments(row.attachments) };
    }
    // キャッシュミス: メッセージのフォルダ名を IMAP フォルダへ対応付けて取得する
    const account = await mailModel.getAccountById(row.account_id, user.id);
    if (!account) throw new ApiError(409, 'メール接続設定が見つかりません。');
    const p = transportParams(account);
    requireImap(p);
    const imapFolder = await imapFolderFor(p, account, row.folder);
    let fetched = null;
    // 受信箱は常時接続セッションを優先する (他フォルダは単発接続)
    if (row.folder === 'inbox') {
      const watch = pollState.watch.get(account.id);
      if (watch?.connected && watch.session) {
        try {
          fetched = await probes.bodyText(watch.session, row.uid);
        } catch (_err) {
          fetched = null; // 常時接続が切れているので単発接続へフォールバック
        }
      }
    }
    if (!fetched) {
      // 単発接続 (接続中でないユーザ・下書き/送信済み/ごみ箱のフォルダ)
      const session = await probes.openInbox({
        host: p.imapHost, port: p.imapPort, tlsMode: p.imapTls,
        user: p.email, password: p.password, folder: imapFolder, timeoutMs: p.timeoutMs,
      });
      try {
        fetched = await session.fetchBodyText(row.uid);
      } finally {
        await session.logout();
      }
    }
    const body = fetched.body ?? '';
    const stripped = fetched.html_stripped === true;
    await mailModel.updateMessageBody(row.id, user.id, body, stripped);
    return { id: row.id, body, html_stripped: stripped, attachments: parseAttachments(row.attachments) };
  },

  /** メール詳細全文 (本文 + html_stripped + 添付メタ)。本文は lazy 取得 (キャッシュ優先)。getFullMessage(messageId, user) */
  async getFullMessage(messageId, user) {
    return this.getMessageBody(user, messageId);
  },

  /**
   * IMAP フォルダ一覧 (LIST "" "*") と下書き・ごみ箱・送信済みの実名解決 (メール設定の「フォルダ一覧を取得」)。
   * password があればフォーム値で接続する (未保存のフォームでもフォルダを発見できる)。無ければ保存済みアカウントを使う。
   * 発見した一覧はキャッシュへ反映し、同期・移動・APPEND の実名解決でも使う。
   */
  async listImapFolders(payload, user) {
    const body = payload || {};
    const d = mailDefaults();
    let email = null;
    let password = null;
    let imapHost = null;
    let imapPort = null;
    let imapTls = null;
    let accountId = body.account_id ?? body.accountId ?? null;

    // パスワード入力があればフォーム値で接続、無ければ保存済み設定 (accountId or 主アカウント) で接続する
    const wantsProbe = (typeof body.password === 'string' && body.password.trim() !== '') || !!accountId;

    if (wantsProbe) {
      // 設定フォームの入力値で接続する (DB へ書き込まない)。空欄項目は保存済みアカウントの値で埋める
      const rawEmail0 = String(body.email_address ?? body.email ?? '').trim();
      if (rawEmail0) email = normalizeEmail(rawEmail0);
      const rawPassword0 = String(body.password ?? '');
      if (rawPassword0.trim()) password = normalizePassword(rawPassword0);
      imapHost = normalizeHost(body.imap_host ?? body.imapHost, '受信サーバー') ?? d.imap_host;
      imapPort = normalizePort(body.imap_port ?? body.imapPort, '受信ポート') ?? d.imap_port;
      imapTls = normalizeTlsField(body.imap_tls ?? body.imapTls, '受信サーバー', d.imap_tls);
      // フォーム値にパスワードが無い (= 変更しない) 場合だけ保存済み暗号文へフォールバックする
      // (UI の「空欄なら保存済みのまま」。account_id が無ければ主アカウントの保存値を使う)
      if (!password) {
        const stored = accountId
          ? await mailModel.getAccountById(accountId, user.id)
          : await resolveAccount(user, null);
        if (stored) {
          const p = transportParams(stored);
          password = p.password;
          email = email || p.email;
          imapHost = normalizeHost(imapHost ?? p.imapHost, '受信サーバー') ?? d.imap_host;
          imapPort = normalizePort(imapPort ?? p.imapPort, '受信ポート') ?? d.imap_port;
          imapTls = normalizeTlsField(imapTls ?? p.imapTls, '受信サーバー', d.imap_tls);
          accountId = stored.id;
        }
      }
      if (!email) throw new ApiError(400, 'メールアドレスを入力してください。');
      if (!password) throw new ApiError(409, '登録済みパスワードを復号できません。再度入力して保存してください。');
    } else {
      const row = await resolveAccount(user, accountId);
      if (!row) throw new ApiError(409, 'フォルダ一覧の前にメールアドレスとパスワードを登録してください。');
      const p = transportParams(row);
      email = p.email;
      password = p.password;
      imapHost = p.imapHost;
      imapPort = p.imapPort;
      imapTls = p.imapTls;
      accountId = row.id;
    }
    requireImap({ imapHost, imapPort });

    let folders = [];
    try {
      folders = await probes.listFolders({
        host: imapHost, port: imapPort, tlsMode: imapTls,
        user: email, password, timeoutMs: config.mail?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      });
    } catch (err) {
      throw new ApiError(502, `IMAP フォルダ一覧が取れません: ${err.message}`);
    }

    // 発見した一覧から下書き・ごみ箱・送信済みの実名を決める (上級設定欄の名前 → special-use → 名前候補)
    const byName = new Map(folders.map((f) => [folderKey(f.name), f]));
    const bySpecial = new Map();
    for (const f of folders) {
      if (f.special && !bySpecial.has(f.special)) bySpecial.set(f.special, f);
    }
    const configured = {
      inbox: normalizeFolder(body.imap_folder ?? body.imapFolder, '受信箱フォルダ', d.imap_folder),
      drafts: normalizeFolder(body.draft_folder ?? body.draftFolder, '下書きフォルダ', d.draft_folder),
      trash: normalizeFolder(body.trash_folder ?? body.trashFolder, 'ごみ箱フォルダ', d.trash_folder),
      sent: normalizeFolder(body.sent_folder ?? body.sentFolder, '送信済みフォルダ', d.sent_folder),
    };
    const resolved = {};
    for (const kind of ['drafts', 'trash', 'sent']) {
      const hitConfigured = byName.get(folderKey(configured[kind]));
      const hitSpecial = bySpecial.get(kind);
      const hitCandidate = FOLDER_NAME_CANDIDATES[kind].map((c) => byName.get(c)).find((f) => f);
      const picked = hitConfigured ?? hitSpecial ?? hitCandidate ?? null;
      resolved[kind] = picked
        ? { name: picked.name, auto: picked !== hitConfigured, source: picked === hitConfigured ? 'configured' : picked === hitSpecial ? 'special' : 'candidate', is_new: false }
        : { name: configured[kind], auto: false, source: 'missing', is_new: true };
    }
    // 受信箱フォルダ名も上級設定欄の値を LIST と照合する (UI の「この名前を使う」で受信箱欄へ埋める)
    const hitInbox = byName.get(folderKey(configured.inbox));
    resolved.inbox = hitInbox
      ? { name: hitInbox.name, auto: false, source: 'configured', is_new: false }
      : { name: configured.inbox, auto: false, source: 'missing', is_new: true };

    if (accountId) {
      folderCache.set(String(accountId), {
        expires: Date.now() + (config.mail?.folderTtlMs ?? 900000),
        folders,
        map: Object.fromEntries(Object.entries(resolved).map(([k, v]) => [k, { name: v.name, auto: v.auto }])),
        ok: true,
        last_error: null,
      });
    }

    const missingLabels = ['drafts', 'trash', 'sent'].filter((k) => resolved[k].source === 'missing')
      .map((k) => (k === 'drafts' ? '下書き' : k === 'trash' ? 'ごみ箱' : '送信済み'));
    const message = `IMAP フォルダを ${folders.length} 件発見しました（下書き・ごみ箱・送信済みは自動解決）。`
      + (missingLabels.length > 0 ? ` ${missingLabels.join('・')} はこのサーバーに未作成です。使用時に設定名で自動作成します。` : '');

    return {
      account_id: accountId,
      imap_host: imapHost,
      imap_port: imapPort,
      folders: folders.map((f) => ({ name: f.name, flags: f.flags, special: f.special })),
      resolved,
      message,
    };
  },

  /** 4フォルダの件数 (受信箱の未読件数も含める) */
  async mailboxCounts(user, accountId = null) {
    const account = await resolveAccount(user, accountId);
    if (!account) throw new ApiError(409, 'メール接続設定が見つかりません。');
    const counts = await mailModel.countByFolders(account.id);
    const unread = await mailModel.countUnreadAccount(account.id, 'inbox');
    // total_unread = ユーザーの全アカウント受信箱の未読合計（ダッシュボード「未読メール」サマリー用）
    const totalUnread = await mailModel.countUnread(user.id);
    return {
      account_id: account.id,
      counts: { inbox: counts.inbox, sent: counts.sent, drafts: counts.drafts, trash: counts.trash },
      unread,
      total_unread: totalUnread,
    };
  },

  /** IMAP フォルダ同期 (下書き・ごみ箱・送信済み)。UID 集合を DB と突き合わせ、未保存のヘッダだけ取り込む */
  async syncImapFolder(user, accountId, folder) {
    const normalized = ['inbox', 'sent', 'drafts', 'trash'].includes(folder) ? folder : 'inbox';
    const account = await resolveAccount(user, accountId);
    if (!account) throw new ApiError(409, 'メール接続設定が見つかりません。');
    const p = transportParams(account);
    requireImap(p);
    // 上級設定欄の実名 → special-use フラグ → 名前候補でそのサーバーの実名を決め、未作成なら CREATE する
    const imapFolder = await ensureImapFolder(p, account, normalized);
    const stored = new Set(await mailModel.listStoredUids(account.id, normalized));
    let uids = [];
    try {
      uids = await probes.search({
        host: p.imapHost, port: p.imapPort, tlsMode: p.imapTls,
        user: p.email, password: p.password, folder: imapFolder, timeoutMs: p.timeoutMs,
      });
    } catch (err) {
      // フォルダ名違いでの失敗が多いので、LIST で見つかった実名を案内する
      const known = folderCache.get(String(account.id))?.folders?.map((f) => f.name) ?? [];
      const hint = known.length
        ? `このサーバーで見つかるフォルダ: ${known.slice(0, 12).join(', ')}（上級設定のフォルダ欄に実名を入力してください）`
        : '上級設定のフォルダ欄でこのサーバーの実名を指定してください';
      throw new ApiError(502, `IMAP フォルダ「${imapFolder}」を閲覧できません: ${err.message} ${hint}`);
    }
    // DB に無い UID は新しい順に1ページ分だけ取り込む (既存取り込み分は再取得しない)
    const missing = uids.filter((u) => !stored.has(u)).sort((a, b) => b - a).slice(0, IMAP_PAGE_SIZE);
    let added = 0;
    if (missing.length > 0) {
      const fetched = await probes.fetch({
        host: p.imapHost, port: p.imapPort, tlsMode: p.imapTls,
        user: p.email, password: p.password, folder: imapFolder,
        limit: IMAP_PAGE_SIZE, uids: missing, timeoutMs: p.timeoutMs,
      });
      for (const item of fetched) {
        const parsed = parseMessage(item.raw ?? '', item.internaldate ?? item.received_at ?? null);
        const senderEmail = (parsed.sender_email || item.sender_email || account.email_address).toLowerCase();
        const saved = await mailModel.upsertHeader({
          account_id: account.id,
          user_id: user.id,
          folder: normalized,
          uid: item.uid,
          sender_name: parsed.sender_name || item.sender_name || senderEmail,
          sender_email: senderEmail,
          subject: parsed.subject || item.subject || '',
          attachments: parsed.attachments ?? [],
          html_stripped: parsed.html_stripped === true,
          is_read: item.seen === true,
          received_at: parsed.received_at ?? item.received_at ?? item.internaldate ?? new Date().toISOString(),
          message_id: parsed.message_id ?? null,
          in_reply_to: parsed.in_reply_to ?? null,
        });
        if (saved) added += 1;
      }
    }
    const total = await mailModel.countMessages(account.id, normalized);
    return { folder: normalized, imap_folder: imapFolder, added, total };
  },

  /**
   * フォルダのIMAPデータを消す (表示・DBキャッシュ・IMAP側)
   * inbox: IMAPの削除フラグを消して復元し、IMAPから自動再取得する
   * sent : DBキャッシュだけ消す (IMAPの送信済みフォルダは消さない)
   * drafts: IMAPの下書きメッセージも削除する
   * trash: IMAPの削除フラグを消す (自動では再取得しない)
   */
  async clearImapData(user, payload = {}) {
    const normalized = ['inbox', 'sent', 'drafts', 'trash'].includes(payload.folder) ? payload.folder : 'inbox';
    const account = await resolveAccount(user, payload.account_id ?? payload.accountId);
    if (!account) throw new ApiError(409, 'メール接続設定が見つかりません。');
    const p = transportParams(account);
    const imapFolder = await imapFolderFor(p, account, normalized);
    const uids = await mailModel.clearFolderRows(account.id, normalized);

    // IMAP側の消去は best-effort (DBキャッシュ消去が正)。送信済みフォルダは消さない
    const imap = { touched: 0, failed: 0, skipped: true };
    let lastError = null;
    if (normalized !== 'sent' && p.imapHost && p.imapPort) {
      for (const uid of uids) {
        const call = normalized === 'drafts' ? probes.deleteMsg : probes.unflagDeleted;
        try {
          await call({
            host: p.imapHost, port: p.imapPort, tlsMode: p.imapTls,
            user: p.email, password: p.password, folder: imapFolder,
            uid, timeoutMs: p.timeoutMs,
          });
          imap.touched += 1;
        } catch (err) {
          imap.failed += 1;
          lastError = err.message;
        }
      }
      imap.skipped = false;
    }

    const messages = {
      inbox: `受信箱の表示とDBキャッシュを消し、IMAPの削除フラグ ${imap.touched}件 を消しました。IMAPから自動で再取得します。`,
      sent: '送信ボックスの表示とDBキャッシュを消しました（IMAPの送信済みフォルダは消していません）。',
      drafts: `下書きの表示とDBキャッシュを消し、IMAPの下書き ${imap.touched}件 も削除しました。`,
      trash: `ごみ箱の表示とDBキャッシュを消し、IMAPの削除フラグ ${imap.touched}件 を消しました（自動では再取得しません）。`,
    }[normalized];

    await auditModel.logAction({
      userId: user.id,
      action: 'MAIL_IMAP_DATA_CLEAR',
      targetEntity: 'MAIL_ACCOUNT',
      targetId: account.id,
      changesJson: JSON.stringify({ folder: normalized, removed: uids.length, imap }),
    });

    return {
      ok: true,
      folder: normalized,
      imap_folder: imapFolder,
      removed: uids.length,
      imap,
      message: messages,
      warning: imap.failed > 0 ? `IMAPで消せない分 ${imap.failed}件（${lastError}）` : null,
    };
  },

  /** 下書きを保存する (本文は DB に保持し、IMAP 下書きフォルダへ APPEND は best-effort) */
  async saveDraft(user, payload = {}) {
    const account = await resolveAccount(user, payload.account_id ?? payload.accountId);
    if (!account) throw new ApiError(409, 'メール接続設定が見つかりません。');
    const recipients = normalizeRecipients(payload.to ?? payload.recipients);
    const subject = String(payload.subject ?? '').trim().slice(0, 200);
    const bodyText = String(payload.body ?? payload.text ?? '').replace(/\r/g, '');
    const p = transportParams(account);

    const row = await mailModel.upsertDraft({
      id: payload.id ? String(payload.id) : null,
      account_id: account.id,
      user_id: user.id,
      sender_email: account.email_address,
      recipients: recipients.join(','),
      subject,
      body: bodyText,
    });
    if (!row) throw new ApiError(404, '下書きが見つかりません。');

    // IMAP の下書きフォルダへ APPEND (新規のみ。既存下書きの更新は DB が正で IMAP 側は追記しない)
    let appendWarning = null;
    if (!payload.id && p.imapHost && p.imapPort) {
      try {
        const raw = buildRawMessage({
          from: p.email, displayName: p.displayName, to: recipients, subject, body: bodyText,
        });
        await probes.append({
          host: p.imapHost, port: p.imapPort, tlsMode: p.imapTls,
          user: p.email, password: p.password, folder: await ensureImapFolder(p, account, 'drafts'),
          raw, timeoutMs: p.timeoutMs,
        });
      } catch (err) {
        appendWarning = `下書きフォルダに保存できませんでした: ${err.message}`;
      }
    }

    await auditModel.logAction({
      userId: user.id,
      action: 'MAIL_DRAFT_SAVE',
      targetEntity: 'MAIL_MESSAGE',
      targetId: row.id,
      changesJson: JSON.stringify({ recipients, subject }),
    });

    return { ok: true, message: toMessageView(row), append_warning: appendWarning };
  },

  /** 下書きを送信する (SMTP 送信 → レコードを送信済みへ変更 → IMAP 送信済みフォルダ APPEND は best-effort) */
  async sendDraft(user, messageId, payload = {}) {
    const draft = await mailModel.getDraft(messageId, user.id);
    if (!draft) throw new ApiError(404, '下書きが見つかりません。');
    const account = await resolveAccount(user, draft.account_id);
    if (!account) throw new ApiError(409, 'メール接続設定が見つかりません。');
    const p = transportParams(account);
    if (!p.smtpHost || !p.smtpPort) throw new ApiError(409, '送信サーバー (SMTP) が設定されていません。');

    const recipients = payload.to ?? payload.recipients
      ? normalizeRecipients(payload.to ?? payload.recipients)
      : String(draft.recipients || '').split(',').filter(Boolean);
    if (recipients.length === 0) throw new ApiError(400, '宛先メールアドレスを入力してください。');

    const raw = buildRawMessage({
      from: p.email, displayName: p.displayName, to: recipients,
      subject: draft.subject, body: draft.body ?? '',
    });
    await probes.send({
      host: p.smtpHost, port: p.smtpPort, tlsMode: p.smtpTls,
      user: p.email, password: p.password, from: p.email, to: recipients, raw,
      timeoutMs: p.timeoutMs,
    });

    const row = await mailModel.markDraftSent(draft.id, user.id, recipients.join(','));

    // 送信済みフォルダへの APPEND は送信成功とは切り分ける
    let appendWarning = null;
    if (p.imapHost && p.imapPort) {
      try {
        await probes.append({
          host: p.imapHost, port: p.imapPort, tlsMode: p.imapTls,
          user: p.email, password: p.password, folder: await ensureImapFolder(p, account, 'sent'),
          raw, timeoutMs: p.timeoutMs,
        });
      } catch (err) {
        appendWarning = `送信済みフォルダに保存できませんでした: ${err.message}`;
      }
    }

    await auditModel.logAction({
      userId: user.id,
      action: 'MAIL_DRAFT_SEND',
      targetEntity: 'MAIL_MESSAGE',
      targetId: draft.id,
      changesJson: JSON.stringify({ recipients, subject: draft.subject }),
    });

    return { ok: true, message: toMessageView(row), append_warning: appendWarning };
  },

  /** メッセージをごみ箱へ移動する (DB の folder を trash へ。uid があれば IMAP でも COPY + 削除フラグ) */
  async moveToTrash(user, messageId) {
    const row = await mailModel.getMessageById(messageId, user.id);
    if (!row) throw new ApiError(404, 'メールが見つかりません。');
    if (row.folder === 'trash') return { ok: true, message: toMessageView(row), move_warning: null };

    let moveWarning = null;
    if (row.uid) {
      const account = await mailModel.getAccountById(row.account_id, user.id);
      const p = transportParams(account);
      try {
        await probes.move({
          host: p.imapHost, port: p.imapPort, tlsMode: p.imapTls,
          user: p.email, password: p.password,
          fromFolder: await imapFolderFor(p, account, row.folder), toFolder: await ensureImapFolder(p, account, 'trash'),
          uid: row.uid, timeoutMs: p.timeoutMs,
        });
      } catch (err) {
        moveWarning = `IMAP のごみ箱へ移動できませんでした: ${err.message}`;
      }
    }

    const moved = await mailModel.moveMessageFolder(row.id, user.id, 'trash');
    if (!moved) throw new ApiError(404, 'メールが見つかりません。');

    await auditModel.logAction({
      userId: user.id,
      action: 'MAIL_MESSAGE_TRASH',
      targetEntity: 'MAIL_MESSAGE',
      targetId: moved.id,
      changesJson: JSON.stringify({ subject: moved.subject, from: row.folder }),
    });

    return { ok: true, message: toMessageView(moved), move_warning: moveWarning };
  },

  /** ごみ箱から受信箱へ復元する (uid があれば IMAP でもごみ箱 → 受信フォルダへコピー) */
  async restoreFromTrash(user, messageId) {
    const row = await mailModel.getMessageById(messageId, user.id);
    if (!row) throw new ApiError(404, 'メールが見つかりません。');
    if (row.folder !== 'trash') throw new ApiError(409, 'ごみ箱のメールだけを復元できます。');

    let moveWarning = null;
    if (row.uid) {
      const account = await mailModel.getAccountById(row.account_id, user.id);
      const p = transportParams(account);
      try {
        await probes.move({
          host: p.imapHost, port: p.imapPort, tlsMode: p.imapTls,
          user: p.email, password: p.password,
          fromFolder: await imapFolderFor(p, account, 'trash'), toFolder: p.imapFolder,
          uid: row.uid, timeoutMs: p.timeoutMs,
        });
      } catch (err) {
        moveWarning = `IMAP の受信箱へ復元できませんでした: ${err.message}`;
      }
    }

    const restored = await mailModel.moveMessageFolder(row.id, user.id, 'inbox');
    if (!restored) throw new ApiError(404, 'メールが見つかりません。');

    await auditModel.logAction({
      userId: user.id,
      action: 'MAIL_MESSAGE_RESTORE',
      targetEntity: 'MAIL_MESSAGE',
      targetId: restored.id,
      changesJson: JSON.stringify({ subject: restored.subject }),
    });

    return { ok: true, message: toMessageView(restored), move_warning: moveWarning };
  },

  /** ごみ箱のメッセージを完全に削除する (DB 行を DELETE + uid があれば IMAP で削除フラグ + EXPUNGE) */
  async purgeMessage(user, messageId) {
    const row = await mailModel.getMessageById(messageId, user.id);
    if (!row) throw new ApiError(404, 'メールが見つかりません。');

    let deleteWarning = null;
    if (row.uid) {
      const account = await mailModel.getAccountById(row.account_id, user.id);
      const p = transportParams(account);
      try {
        await probes.deleteMsg({
          host: p.imapHost, port: p.imapPort, tlsMode: p.imapTls,
          user: p.email, password: p.password,
          folder: await imapFolderFor(p, account, row.folder),
          uid: row.uid, timeoutMs: p.timeoutMs,
        });
      } catch (err) {
        deleteWarning = `IMAP から削除できませんでした: ${err.message}`;
      }
    }

    const removed = await mailModel.deleteMessageById(row.id, user.id);
    if (!removed) throw new ApiError(404, 'メールが見つかりません。');

    await auditModel.logAction({
      userId: user.id,
      action: 'MAIL_MESSAGE_PURGE',
      targetEntity: 'MAIL_MESSAGE',
      targetId: row.id,
      changesJson: JSON.stringify({ subject: row.subject, folder: row.folder }),
    });

    return { ok: true, message: '完全に削除しました。', delete_warning: deleteWarning };
  },

  /** 添付ファイルダウンロード。BODYSTRUCTURE のセクション番号で IMAP から生バイトを取得する */
  async getAttachment(user, messageId, section) {
    const row = await mailModel.getMessageById(messageId, user.id);
    if (!row) throw new ApiError(404, 'メールが見つかりません。');
    const atts = parseAttachments(row.attachments);
    const att = atts.find((a) => Number(a.section) === Number(section));
    if (!att) throw new ApiError(404, '添付ファイルが見つかりません。');
    const account = await mailModel.getAccountById(row.account_id, user.id);
    if (!account) throw new ApiError(409, 'メール接続設定が見つかりません。');
    const p = transportParams(account);
    requireImap(p);
    const watch = pollState.watch.get(account.id);
    let bytes = null;
    if (watch?.connected && watch.session) {
      try {
        bytes = await probes.attachmentBytes(watch.session, row.uid, att.section);
      } catch (_err) {
        bytes = null;
      }
    }
    if (bytes == null) {
      const session = await probes.openInbox({
        host: p.imapHost, port: p.imapPort, tlsMode: p.imapTls,
        user: p.email, password: p.password, folder: p.imapFolder, timeoutMs: p.timeoutMs,
      });
      try {
        bytes = await session.fetchAttachmentBytes(row.uid, att.section);
      } finally {
        await session.logout();
      }
    }
    return { name: att.name, section: att.section, bytes, type: att.type };
  },

  /** 古すぎる本文 (body_cache_days 日超) を DB から削除し、ヘッダと添付メタのみ残す */
  async cleanupBodies() {
    const removed = await mailModel.nullOldBodies(config.mail?.bodyCacheDays ?? 30);
    return { removed };
  },

  /** cron 照合 (activeSyncMs ごと): 接続中ユーザのアカウントを開き、切断ユーザのセッションを閉じ、closed を再開する */
  async reconcileActiveWatchCron(io) {
    return reconcileActiveWatchCron(io);
  },

  /** socket connect 時にそのユーザのアカウントの常時接続監視を開始する */
  async ensureActiveWatchForUser(userId, io) {
    return ensureActiveWatchForUser(userId, io);
  },

  /** socket disconnect 時にそのユーザの常時接続セッションを全て閉じる */
  dropWatchForUser(userId) {
    dropWatchForUser(userId);
  },

  /** 定期受信の状態 (常時接続セッション・接続中ユーザ・実行中フラグ) をリセット (検証用) */
  resetActiveWatch() {
    for (const w of pollState.watch.values()) {
      // ループを止める側は closed にしてからログアウトする (closed を置かないと IDLE ループが動き続ける)
      w.closed = true;
      try { w.session?.logout(); } catch { /* 切断済みなら無視 */ }
    }
    pollState.watch.clear();
    pollState.running = false;
  },

};

export default mailService;

// =============================================================================
// サーバー側定期受信 (cron) と WSS 通知 (2026/11/13)
// クライアント側の setInterval 受信は廃止した (public/js/modules/mail.module.js)。
// IMAP から受信して DB へ幂等に保存し、受信ボックスが変化したアカウントだけ
// user:<id> 個人ルームへ mail:new_messages を通知する。初回は基準値の記録のみで通知しない。
// =============================================================================

/** 定期受信の状態 (アカウントごとのスナップショット / 連続失敗数 / 実行中フラグ) */
const pollState = {
  running: false,
  io: null,
  onlineUsers: onlineUserIds, // 接続中の user_id (presence.js の共有セットへ接続・切断で自動更新)
  watch: new Map(), // account_id -> { accountId, user_id, account, p, session, connected, closed, exists, uidNext, maxUid, idleTag, reconnectAt, failures }
};

/** 常時 IDLE セッションをアカウントIDで取る (过去分页の先読みでログインと SELECT を省く)。未接続は null */
function watchSessionFor(accountId) {
  const watch = pollState.watch.get(String(accountId));
  return watch && watch.connected && watch.session ? watch.session : null;
}

/**
 * 受信箱の IMAP 過去分が残るか (GET /api/mail/messages の imap_more)
 * 常時 IDLE セッションの exists (IMAP 受信箱の総数) が正。DB 保存数 (stored) が exists に届かなければ過去分は残る。
 * 未接続は null (未判定 = IMAP 側に過去分が残っている可能性がある。到達不能を「尽きた」と判定しない)。
 * 受信箱以外のフォルダは null。DB が IMAP履歴上限 (IMAP_HISTORY_CAP) に到達済みは false (これ以上取り込まない)。
 */
function imapMoreState(accountId, folder, stored) {
  if (folder !== 'inbox') return null;
  if (stored >= IMAP_HISTORY_CAP) return false; // 取り込み上限に到達 = これ以上 IMAP から取り込まない
  const watch = pollState.watch.get(String(accountId));
  if (watch && watch.connected && Number.isInteger(watch.exists) && watch.exists > 0) {
    return stored < Math.min(watch.exists, IMAP_HISTORY_CAP);
  }
  return null; // 常時接続情報が無い = 未判定
}

/** IDLE セッションの再接続間隔 (25〜29分の乱数で Dovecot imap_idle_max 30分未満に収め、再接続負荷を分散) */
function randReconnectMs() {
  const min = config.mail?.reconnectMinMs ?? 1500000;
  const max = config.mail?.reconnectMaxMs ?? 1740000;
  return min + Math.floor(Math.random() * Math.max(1, max - min + 1));
}

/** 新着ヘッダ (ENVELOPE+BODYSTRUCTURE) を DB へ UPSERT し、変化のあったアカウントだけ WSS で通知する。本文は取得しない。 */
async function ingestNewEnvelopes(watch, envelopes, io = pollState.io, opts = {}) {
  const added = [];
  let maxUid = watch.maxUid;
  for (const env of envelopes) {
    if (!env.uid) continue;
    const saved = await mailModel.upsertHeader({
      account_id: watch.accountId,
      user_id: watch.user_id,
      uid: env.uid,
      sender_name: env.sender_name,
      sender_email: env.sender_email,
      subject: env.subject,
      attachments: env.attachments,
      html_stripped: env.is_html,
      is_read: env.seen === true ? 1 : 0,
      received_at: env.date,
    });
    if (saved) added.push(saved);
    if (env.uid > maxUid) maxUid = env.uid;
  }
  watch.maxUid = maxUid;
  if (added.length && io) {
    const newest = added[added.length - 1];
    const payload = {
      account_id: watch.accountId,
      user_id: watch.user_id,
      account_email: watch.account.email_address,
      added: added.length,
      newest_subject: newest.subject ?? '',
    };
    // ログイン直後の prime 通知はトーストを出さない (クライアント側が prime を判定する)
    if (opts.prime === true) payload.prime = true;
    io.to(`user:${watch.user_id}`).emit('mail:new_messages', payload);
  }
  return added.length;
}

/**
 * ログイン (socket connect)・設定保存直後の prime: 受信箱のヘッダを「最新1ページ分」だけ DB へ幂等保存し、
 * prime: true の mail:new_messages をそのユーザへ1回だけ通知する。本文は取得しない。
 * DB キャッシュが空 (初回ログイン・IMAPデータ消去後) は IMAP の最新1ページ（既読を含む）を、
 * キャッシュがあるのは未読の最新1ページだけ飲む。cron の自発再接続では呼ばない。受信箱が空・
 * DB が IMAP履歴上限 (IMAP_HISTORY_CAP) に達している場合は何もしない。失敗は受信を止めない。
 */
async function primeInboxHeaders(watch, io = pollState.io) {
  if (!watch.connected || !watch.session || watch.exists <= 0) return { skipped: true, saved: 0 };
  const stored = await mailModel.countMessages(watch.accountId, 'inbox');
  const room = IMAP_HISTORY_CAP - stored;
  if (room <= 0) return { skipped: true, saved: 0 };
  const limit = Math.min(IMAP_PAGE_SIZE, room);
  const mode = stored === 0 ? 'latest' : 'unseen'; // 初回は既読も含む最新1ページを飲む
  const envelopes = stored === 0
    ? await probes.latestEnvelopePage(watch.session, limit)
    : await probes.unseenEnvelopePage(watch.session, limit);
  const saved = await ingestNewEnvelopes(watch, envelopes, io, { prime: true });
  console.log(`[Mail:prime] account=${watch.accountId} mode=${mode} stored=${stored} fetched=${envelopes.length} saved=${saved}`);
  return { skipped: false, saved, mode };
}

/** 常時接続セッションを再接続 (logout → imapOpenInbox でベースライン maxUid を取り直す → IDLE 開始) */
async function reconnectWatch(watch, io = pollState.io) {
  try { watch.session?.logout(); } catch { /* 切断済みなら無視 */ }
  watch.connected = false;
  try {
    const opened = await probes.openInbox({
      host: watch.p.imapHost, port: watch.p.imapPort, tlsMode: watch.p.imapTls,
      user: watch.p.email, password: watch.p.password, folder: watch.p.imapFolder, timeoutMs: watch.p.timeoutMs,
    });
    watch.session = opened.session;
    watch.exists = opened.exists;
    watch.uidNext = opened.uidNext;
    watch.maxUid = opened.maxUid;
    watch.connected = true;
    watch.failures = 0;
    watch.reconnectAt = Date.now() + randReconnectMs();
    watch.idleTag = await watch.session.idleStart();
    const mins = ((watch.reconnectAt - Date.now()) / 60000).toFixed(1);
    console.log(`[Mail:idle] account=${watch.accountId} IDLE 開始 (exists=${watch.exists} uidNext=${watch.uidNext} maxUid=${watch.maxUid}) 次回再接続 +${mins}分`);
    return true;
  } catch (_err) {
    watch.failures = (watch.failures || 0) + 1;
    const backoff = (config.mail?.timeoutMs ?? DEFAULT_TIMEOUT_MS) + 5000;
    if (watch.failures >= (config.mail?.pollMaxFailures ?? 5)) {
      watch.closed = true;
      watch.reconnectAt = Date.now() + 30 * 60 * 1000; // 到達不能アカウントの自動再開は約30分後
      console.warn(`[Mail:idle] account=${watch.accountId} の接続が到達不能 (failures=${watch.failures})。自動再開は約30分後: ${_err.message}`);
    } else {
      watch.reconnectAt = Date.now() + backoff;
      console.warn(`[Mail:idle] account=${watch.accountId} の接続に失敗 (failures=${watch.failures})。再接続 +${Math.round(backoff / 1000)}秒: ${_err.message}`);
    }
    return false;
  }
}

/**
 * 設定済み全アカウントを受信し、受信ボックスが変化したアカウントだけ WSS で通知する
 * @param {import('socket.io').Server|null} io - Socket.io サーバー (検証用の差し替えも可能)
 * @returns {{skipped: boolean, changed: Array, checked: number, failed: number, stopped_accounts: number}}
 */
/** 1アカウントの常時接続 IDLE ループ (受信中に EXISTS/UIDNEXT 増長を検知してヘッダだけ取得し通知する) */
async function runWatchLoop(watch, io = pollState.io) {
  const response = config.mail?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  while (!watch.closed) {
    if (!watch.connected) {
      const ok = await reconnectWatch(watch, io);
      if (watch.closed) break;
      if (!ok) continue;
    }
    const session = watch.session;
    const idleWindow = watch.reconnectAt - Date.now();
    const readTimeout = Math.max(1000, Math.min(idleWindow > 0 ? idleWindow : response, response));
    // 2026-12-16 堅牢性: extend / 増長取得 / 取込の失敗はループ全体を止めない（再接続へ戻す）
    try {
      session.extend(readTimeout + 1000);
    } catch {
      await reconnectWatch(watch, io);
      continue;
    }
    let line;
    try {
      line = await session.idleReadLine(readTimeout);
    } catch (_e) {
      // 応答なし (新着なし)。再接続窓到達なら DONE+再接続、まだ窓内なら IDLE を継続 (次の readTimeout で読む)
      if (watch.reconnectAt - Date.now() <= 0) { await reconnectWatch(watch, io); }
      continue;
    }
    // untagged 応答 (EXISTS/EXPUNGE/REOPEN など) を受けた → IDLE を抜けて SELECT し直して増長を確認
    try {
      await session.idleDone(watch.idleTag);
    } catch {
      await reconnectWatch(watch, io);
      continue;
    }
    if (watch.closed) break;
    let sel;
    try {
      sel = await session.selectInbox(watch.p.imapFolder);
    } catch {
      await reconnectWatch(watch, io);
      continue;
    }
    if (sel.exists > watch.exists || sel.uidNext > watch.uidNext) {
      try {
        const envelopes = await probes.newEnvelopes(session, watch.maxUid + 1);
        if (envelopes.length) await ingestNewEnvelopes(watch, envelopes, io);
      } catch (_e) {
        // 2026-12-16 堅牢性: 増長分の取得・取込失敗も再接続へ戻す（未処理 rejection でシステムを止めない）
        await reconnectWatch(watch, io);
        continue;
      }
    }
    watch.exists = sel.exists;
    watch.uidNext = sel.uidNext;
    if (watch.reconnectAt - Date.now() <= 0) { await reconnectWatch(watch, io); continue; }
    try {
      watch.idleTag = await session.idleStart();
    } catch {
      await reconnectWatch(watch, io);
    }
  }
}

/** 接続中ユーザのアカウントを開いて常時接続監視を開始する (未接続アカウントのみ)。socket connect では未読ヘッダの1ページ分を prime する */
async function ensureActiveWatchForUser(userId, io = pollState.io) {
  pollState.io = io;
  const rows = await mailModel.listAccountsForUser(userId);
  for (const row of rows) {
    if (!row.imap_host || !row.imap_port) continue;
    if (pollState.watch.has(row.id)) continue;
    let p;
    try {
      p = transportParams(row);
    } catch (err) {
      // 復号不能のパスワード (旧データ・検証用行) は常時接続を開かず次へ進む (接続監視が止まる原因にしない)
      console.warn(`[Mail] account ${row.id} のパスワードを復号できず常時接続を開けませんでした: ${err.message}`);
      continue;
    }
    const watch = {
      accountId: row.id, user_id: row.user_id, account: row, p,
      session: null, connected: false, closed: false,
      exists: 0, uidNext: 0, maxUid: 0, idleTag: null,
      reconnectAt: 0, failures: 0,
    };
    pollState.watch.set(row.id, watch);
    const ok = await reconnectWatch(watch, io);
    if (ok && !watch.closed) {
      console.log(`[Mail:watch] user=${userId} account=${row.id} の常時接続 (IMAP IDLE) を開始しました (exists=${watch.exists} uidNext=${watch.uidNext} maxUid=${watch.maxUid})`);
      try {
        await primeInboxHeaders(watch, io);
      } catch (_err) {
        // prime (ログイン・設定保存直後の受信箱1ページ取得) の失敗は常時受信を止めない
        console.warn(`[Mail:prime] account=${row.id} の prime に失敗しました: ${_err.message}`);
      }
      // 2026-12-16 堅牢性: fire-and-forget の .catch でループ異常終了が未処理 rejection にならない（cron 照合が再開する）
      if (!watch.closed) runWatchLoop(watch, io).catch((err) => console.warn(`[Mail:idle] account=${watch.accountId} の IDLE ループが異常終了しました: ${err.message}`));
    }
  }
}

/** 1アカウントの常時接続セッションだけ閉じる (設定保存でパスワードが変わったら新しい接続を開き直す) */
function dropWatchForAccount(accountId) {
  const watch = pollState.watch.get(String(accountId));
  if (!watch) return { dropped: [] };
  watch.closed = true;
  try { watch.session?.logout(); } catch { /* 切断済みなら無視 */ }
  pollState.watch.delete(String(accountId));
  return { dropped: [String(accountId)] };
}

/** ユーザの disconnect: そのユーザのアカウント全常時接続セッションをログアウトし削除する (2〜3秒で不要) */
function dropWatchForUser(userId) {
  for (const [accountId, watch] of pollState.watch.entries()) {
    if (watch.user_id === String(userId)) {
      watch.closed = true;
      try { watch.session?.logout(); } catch { /* 切断済みなら無視 */ }
      pollState.watch.delete(accountId);
    }
  }
}

/** cron 照合 (activeSyncMs ごと): 接続中ユーザのアカウントを開き、切断ユーザのセッションを閉じ、closed を再開する。IMAP 取得はしない。 */
async function reconcileActiveWatchCron(io = pollState.io) {
  if (io) pollState.io = io;
  const out = { opened: [], dropped: [], reopened: [] };
  const rows = await mailModel.listAllAccounts();
  const seen = new Set();
  for (const row of rows) {
    const online = pollState.onlineUsers.has(String(row.user_id));
    const watch = pollState.watch.get(row.id);
    if (!online) {
      if (watch && !seen.has(row.user_id)) {
        dropWatchForUser(row.user_id);
        out.dropped.push(String(row.user_id));
        seen.add(row.user_id);
      }
      continue;
    }
    if (!watch) {
      await ensureActiveWatchForUser(row.user_id, io);
      out.opened.push(String(row.id));
      continue;
    }
    if (watch.closed && watch.reconnectAt - Date.now() <= 0) {
      const ok = await reconnectWatch(watch, io);
      if (ok && !watch.closed) runWatchLoop(watch, io).catch((err) => console.warn(`[Mail:idle] account=${watch.accountId} の IDLE ループが異常終了しました: ${err.message}`));
      if (ok) out.reopened.push(String(row.id));
    }
  }
  return out;
}


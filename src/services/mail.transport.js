/**
 * ISSystem Mail Transport Probe
 * node:net / node:tls のみで IMAP / SMTP の接続とログイン認証を確認する（新規依存ライブラリを使わない）
 * - IMAP: 993 = TLS 直結 / 143 = STARTTLS
 * - SMTP: 465 = TLS 直結 / 25・587 = STARTTLS
 * ※ 校内サーバーは自己署名・CN 不一致の証明書が多いため rejectUnauthorized: false
 *    （SNI の servername は送る。証明書の厳密検証は行わない）
 * ※ 応答タイムアウトは config.mail.timeoutMs (既定 12 秒)
 */
import net from 'node:net';
import tls from 'node:tls';

export const DEFAULT_TIMEOUT_MS = 12000;

/** 接続エラーの日本語メッセージ */
function connectErrorMessage(error) {
  switch (error?.code) {
    case 'ENOTFOUND':
    case 'EAIAGAIN':
      return 'サーバー名を DNS で引けませんでした。';
    case 'ECONNREFUSED':
      return 'サーバーに接続を拒否されました。';
    case 'ECONNRESET':
      return '接続がリセットされました。';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'サーバーへ到達できません。';
    case 'EACCES':
      return 'サーバーへの接続が許可されていません。';
    case 'ETIMEDOUT':
      return '接続タイムアウト';
    default:
      return error?.message || '接続エラー';
  }
}

/** ソケット接続 (平文 / TLS 直結) を確立する */
function openSocket(host, port, { directTls, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const socket = directTls
      ? tls.connect({ host, port, servername: host, rejectUnauthorized: false, timeout: timeoutMs })
      : net.connect({ host, port, timeout: timeoutMs });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('接続タイムアウト'));
    }, timeoutMs);
    socket.once(directTls ? 'secureConnect' : 'connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (e) => {
      clearTimeout(timer);
      socket.destroy();
      reject(new Error(connectErrorMessage(e)));
    });
  });
}

/** 暗号化モードの正規化 (none = 暗号化なし / starttls / tls = TLS 直結) */
export const TLS_MODES = ['none', 'starttls', 'tls'];

export function normalizeTlsMode(value) {
  const v = String(value ?? '').trim().toLowerCase();
  return TLS_MODES.includes(v) ? v : 'none';
}

/** 暗号化モードの日本語ラベル */
export function tlsModeLabel(mode) {
  const m = normalizeTlsMode(mode);
  return m === 'tls' ? 'TLS 直結' : m === 'starttls' ? 'STARTTLS' : '暗号化なし';
}

/** 平文ソケットを STARTTLS で TLS へ昇格する (平文残余バイトは TLS 側へ渡す) */
function upgradeToTls(socket, host, reader, timeoutMs) {
  return new Promise((resolve, reject) => {
    socket.removeAllListeners();
    const residue = reader?.takeBuffer?.() || '';
    reader?.close?.();
    const tlsSocket = tls.connect({ socket, servername: host, rejectUnauthorized: false, timeout: timeoutMs });
    const timer = setTimeout(() => {
      tlsSocket.destroy();
      reject(new Error('TLS 確立タイムアウト'));
    }, timeoutMs);
    tlsSocket.once('secureConnect', () => {
      clearTimeout(timer);
      if (residue) tlsSocket.push(Buffer.from(residue, 'latin1'));
      resolve(tlsSocket);
    });
    tlsSocket.once('error', (e) => {
      clearTimeout(timer);
      tlsSocket.destroy();
      reject(new Error(`TLS 確立失敗 (${connectErrorMessage(e)})`));
    });
  });
}

/** 改行区切りの応答を 1 行ずつ取り出す読み取り器 */
class LineReader {
  constructor(socket) {
    this.socket = socket;
    this.buffer = '';
    this.lines = [];
    this.waiters = [];
    this.socket.on('data', (chunk) => {
      this.buffer += chunk.toString('latin1');
      this.flush();
    });
    this.socket.on('error', (e) => this.fail(new Error(connectErrorMessage(e))));
    this.socket.on('close', () => this.fail(new Error('接続が切断されました')));
  }

  /** TLS 昇格前に読み取り残余平文を受け渡し、読み取り器を閉じる */
  takeBuffer() {
    return this.buffer;
  }

  close() {
    this.socket.removeAllListeners();
  }

  flush() {
    while (this.buffer.includes('\n')) {
      const idx = this.buffer.indexOf('\n');
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      if (this.waiters.length > 0) this.waiters.shift().resolve(line);
      else this.lines.push(line);
    }
  }

  /** 次の行 (応答が来なければ timeoutMs で失敗) */
  next(timeoutMs) {
    if (this.lines.length > 0) return Promise.resolve(this.lines.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('応答タイムアウト')), timeoutMs);
      this.waiters.push({
        resolve: (line) => {
          clearTimeout(timer);
          resolve(line);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
    });
  }

  write(line) {
    this.socket.write(`${line}\r\n`);
  }

  fail(error) {
    this.waiters.forEach((w) => w.reject(error));
    this.waiters = [];
  }
}

/** IMAP: tag 付き応答が出るまでの応答行を集める */
async function readImapTagged(reader, tag, timeoutMs) {
  const lines = [];
  for (let i = 0; i < 40; i += 1) {
    const line = await reader.next(timeoutMs);
    lines.push(line);
    if (line.startsWith(`${tag} `)) return lines.join(' | ');
    if (!line.startsWith('* ')) return lines.join(' | ');
  }
  return lines.join(' | ');
}

/** SMTP: 3 ケタコードの応答 (250- 形式の継続行を含む) を集める */
async function readSmtpReply(reader, timeoutMs) {
  const first = await reader.next(timeoutMs);
  const code = Number(first.slice(0, 3));
  const lines = [first];
  for (let i = 0; i < 40; i += 1) {
    if (first.length < 4 || first[3] === ' ') break;
    const line = await reader.next(timeoutMs);
    lines.push(line);
    if (line.slice(0, 3) !== String(code) || line[3] === ' ') break;
  }
  return { code, text: lines.join(' | ') };
}

// ============================================================
// 実メール送受信 (受信ボックス / 送信ボックス)
// ※ node:net / node:tls のみで IMAP / SMTP を扱う（新規依存ライブラリを使わない）
// ============================================================

/** UID FETCH 応答全体 (res.all) から envelope 項目だけ抽出する (ENVELOPE + BODYSTRUCTURE + FLAGS。本文は含まない) */
function envelopesFromFetchAll(all) {
  const out = [];
  for (const line of String(all).split('\n')) {
    const m = /^\* \d+ FETCH \((.*)\)$/i.exec(line);
    if (!m) continue;
    const body = m[1];
    const uid = Number((/\bUID (\d+)/i.exec(body) || [])[1] ?? 0);
    if (!uid) continue;
    const flags = (/FLAGS \(([^)]*)\)/i.exec(body) || [])[1] || '';
    const envStr = extractSexpField(body, 'ENVELOPE');
    const bsStr = extractSexpField(body, 'BODYSTRUCTURE');
    const env = envStr ? parseEnvelope(envStr) : null;
    const bs = bsStr ? parseBodyStructure(bsStr) : null;
    out.push({
      uid,
      seen: /\\Seen/i.test(flags),
      subject: env?.subject ?? '',
      sender_name: env?.from?.name ?? '',
      sender_email: env?.from?.email ?? '',
      date: env?.date ?? null,
      attachments: bs?.attachments ?? [],
      is_html: bs?.hasHtml && !bs?.hasPlain ? true : false,
    });
  }
  return out;
}

/** バイト応答読み取り器 (IMAP の `{n}` リテラルに対応する) */
class ByteReader {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.error = null;
    this.waiters = [];
    this.socket.on('data', (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this.wake();
    });
    this.socket.on('error', (e) => this.fail(new Error(connectErrorMessage(e))));
    this.socket.on('close', () => this.fail(new Error('接続が切断されました')));
  }

  /** 溜まったバイトから要求を満たす待者を起こす */
  wake() {
    for (let i = 0; i < this.waiters.length; i += 1) {
      const w = this.waiters[i];
      if (w.kind === 'line') {
        const idx = this.buf.indexOf(0x0a);
        if (idx < 0) continue;
        const line = this.buf.slice(0, idx).toString('latin1').replace(/\r$/, '');
        this.buf = this.buf.slice(idx + 1);
        this.waiters.splice(i, 1);
        i -= 1;
        w.resolve(line);
      } else if (w.kind === 'bytes') {
        if (this.buf.length < w.n) continue;
        const chunk = this.buf.slice(0, w.n);
        this.buf = this.buf.slice(w.n);
        this.waiters.splice(i, 1);
        i -= 1;
        w.resolve(chunk);
      }
    }
  }

  /** 接続エラーを全待者へ伝える */
  fail(error) {
    this.error = error;
    this.waiters.forEach((w) => w.reject(error));
    this.waiters = [];
  }

  /** 1 行読む（改行まで、タイムアウトで失敗） */
  readLine(timeoutMs) {
    if (this.error) return Promise.reject(this.error);
    const idx = this.buf.indexOf(0x0a);
    if (idx >= 0) {
      const line = this.buf.slice(0, idx).toString('latin1').replace(/\r$/, '');
      this.buf = this.buf.slice(idx + 1);
      return Promise.resolve(line);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('応答タイムアウト')), timeoutMs);
      this.waiters.push({
        kind: 'line',
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
    });
  }

  /** n バイト読む（IMAP リテラル） */
  readBytes(n, timeoutMs) {
    if (this.error) return Promise.reject(this.error);
    if (this.buf.length >= n) {
      const chunk = this.buf.slice(0, n);
      this.buf = this.buf.slice(n);
      return Promise.resolve(chunk);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('リテラル読み取りタイムアウト')), timeoutMs);
      this.waiters.push({
        kind: 'bytes',
        n,
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
    });
  }

  write(line) { this.socket.write(`${line}\r\n`); }
  writeBytes(buf) { this.socket.write(buf); }
  takeBuffer() { return this.buf.toString('latin1'); }
  close() { this.socket.removeAllListeners(); }
}

/** IMAP セッション（接続・ログイン・コマンド・ログアウト） */
class ImapSession {
  constructor({ host, port, tlsMode, user, password, timeoutMs }) {
    this.host = host;
    this.port = port;
    this.tlsMode = normalizeTlsMode(tlsMode);
    this.user = user;
    this.password = password;
    this.deadline = Date.now() + timeoutMs;
    this.tagIndex = 1;
    this.socket = null;
    this.reader = null;
  }

  /** 残り時間 (ミリ秒) */
  remaining() { return Math.max(1, this.deadline - Date.now()); }

  /** 接続 + STARTTLS 昇格 + ログイン */
  async connect() {
    this.socket = await openSocket(this.host, this.port, { directTls: this.tlsMode === 'tls', timeoutMs: this.remaining() });
    this.reader = new ByteReader(this.socket);
    const greeting = await this.reader.readLine(this.remaining());
    if (!/^\* OK/i.test(greeting)) throw new Error(`IMAP 初期応答が異常: ${greeting}`);
    if (this.tlsMode === 'starttls') {
      const r = await this.command('STARTTLS');
      if (r.status !== 'OK') throw new Error(`STARTTLS が利用できません: ${r.text}`);
      this.socket = await upgradeToTls(this.socket, this.host, this.reader, this.remaining());
      this.reader = new ByteReader(this.socket);
    }
    const login = await this.command(`LOGIN ${imapQuote(this.user)} ${imapQuote(this.password)}`);
    if (login.status !== 'OK') throw new Error(`IMAP ログイン失敗: ${login.text}`);
  }

  /** コマンド送出 -> tag 付き応答まで読む (payload はリテラル生バイト) */
  async command(args, payload) {
    const tag = `a${this.tagIndex}`;
    this.tagIndex += 1;
    this.reader.write(`${tag} ${args}`);
    if (payload) this.reader.writeBytes(Buffer.from(payload, 'latin1'));
    return await this.readTagged(tag);
  }

  /** 応答締め切りを延長する (常時接続 IDLE で remaining() を延ばす) */
  extend(ms) {
    this.deadline = Date.now() + Math.max(1, ms);
  }

  /** SELECT INBOX → 現在件数 exists と UIDNEXT (次 UID) を取り出す */
  async selectInbox(folder) {
    const sel = await this.command(`SELECT ${imapQuote(folder)}`);
    if (sel.status !== 'OK') throw new Error(`フォルダ「${folder}」を開けません: ${sel.text}`);
    const exists = Number((/\* (\d+) EXISTS/i.exec(sel.all) || [])[1] ?? 0);
    const uidNext = Number((/\[UIDNEXT (\d+)\]/i.exec(sel.all) || [])[1] ?? 0);
    const uidValidity = Number((/\[UIDVALIDITY (\d+)\]/i.exec(sel.all) || [])[1] ?? 0);
    return { exists, uidNext, uidValidity };
  }

  /** LIST "" "*" → 全フォルダ一覧 (INBOX とサブフォルダ、special-use フラグ \Drafts / \Trash / \Sent を判別) */
  async listFolders() {
    const res = await this.command('LIST "" "*"');
    if (res.status !== 'OK') throw new Error(`IMAP フォルダ一覧を取れません: ${res.text}`);
    return parseListResponse(res.all);
  }

  /** CREATE → フォルダを作る (Dovecot の Maildir++ はサブフォルダを後から作れる。既存は OK で返る) */
  async createFolder(folder) {
    const res = await this.command(`CREATE ${imapQuote(folder)}`);
    return { ok: res.status === 'OK', text: res.text };
  }

  /** IDLE 開始 (tag IDLE → '+ idling' を待つ)。tag を返す */
  async idleStart() {
    const tag = `a${this.tagIndex}`;
    this.tagIndex += 1;
    this.reader.write(`${tag} IDLE`);
    const cont = await this.reader.readLine(this.remaining());
    if (!/^\+/.test(cont)) throw new Error(`IDLE が許可されませんでした: ${cont}`);
    return tag;
  }

  /** IDLE 中の untagged 応答行を 1 行読む (timeoutMs で失敗) */
  async idleReadLine(timeoutMs) {
    return await this.reader.readLine(Math.max(1, timeoutMs));
  }

  /** IDLE 終了 (DONE → tag 付き応答) */
  async idleDone(tag) {
    this.reader.write('DONE');
    return await this.readTagged(tag);
  }

  /** UID SEARCH UNSEEN (fromUid 以上)。未読 UID 配列 */
  async uidSearchUnseen(fromUid) {
    const set = fromUid > 0 ? `${fromUid}:*` : 'ALL';
    const res = await this.command(`UID SEARCH UNSEEN ${set}`);
    return extractUids(res.all).filter((u) => u >= fromUid);
  }

  /** UID FETCH range の ENVELOPE + BODYSTRUCTURE + FLAGS (本文は取得しない) */
  async fetchEnvelopes(fromUid) {
    const set = fromUid > 0 ? `${fromUid}:*` : 'ALL';
    const res = await this.command(`UID FETCH ${set} (FLAGS BODYSTRUCTURE ENVELOPE)`);
    return envelopesFromFetchAll(res.all);
  }

  /** UID FETCH 1,2,5 (明示 UID 群) の ENVELOPE + BODYSTRUCTURE + FLAGS (ログイン直後の prime 用) */
  async fetchEnvelopesByUids(uids = []) {
    const picks = [...new Set((uids || []).map((u) => Number(u)).filter((u) => Number.isInteger(u) && u > 0))].sort((a, b) => a - b);
    if (!picks.length) return [];
    const res = await this.command(`UID FETCH ${picks.join(',')} (FLAGS BODYSTRUCTURE ENVELOPE)`);
    return envelopesFromFetchAll(res.all);
  }

  /** UID SEARCH UNSEEN ALL → 未読 UID 群（昇順） */
  async uidSearchUnseenAll() {
    const res = await this.command('UID SEARCH UNSEEN ALL');
    return [...new Set(extractUids(res.all))].sort((a, b) => a - b);
  }

  /** UID SEARCH ALL → フォルダの全 UID（昇順・重複除去）。過去分页のカーソル計算に使う */
  async uidSearchAll() {
    const res = await this.command('UID SEARCH ALL');
    return [...new Set(extractUids(res.all))].sort((a, b) => a - b);
  }

  /** 1 UID の本文テキスト (text/plain パートを優先。無ければ全文を解析し HTML をプレーンテキストへ変換) */
  async fetchBodyText(uid) {
    const text = await this.command(`UID FETCH ${uid} (BODY.PEEK[TEXT])`);
    if (text.status === 'OK' && text.literal && text.literal.trim()) {
      const raw = decodePart(text.literal, '7bit', 'utf-8').replace(/\r\n/g, '\n').replace(/\s+$/, '');
      // BODY.PEEK[TEXT] は text/plain が無い HTML 専用メールの本文も返す → タグが生文字列のまま残らないよう変換
      if (!looksLikeHtml(raw)) return { body: raw, html_stripped: false };
      return { body: htmlToText(raw), html_stripped: true };
    }
    // text/plain が無い (HTML 専用メール) → 全文を解析してプレーンテキスト化
    const full = await this.command(`UID FETCH ${uid} (BODY.PEEK[])`);
    const raw = full.literal || '';
    const parsed = parseMessage(raw, parseInternalDate(full.all));
    return { body: parsed.body ?? '', html_stripped: true };
  }

  /** 1 UID の指定 BODY パートの生バイト (添付ダウンロード用。全文は BODY[]) */
  async fetchAttachmentBytes(uid, section) {
    const res = await this.command(`UID FETCH ${uid} (BODY.PEEK[${section}])`);
    if (res.status !== 'OK') throw new Error(`添付 ${section} を取得できません: ${res.text}`);
    return res.literal ?? '';
  }

  /** tag 付き応答まで集める（Untagged 行と `{n}` リテラルを含む） */
  async readTagged(tag) {
    const lines = [];
    let literal = null;
    for (let i = 0; i < 400; i += 1) {
      const line = await this.reader.readLine(this.remaining());
      lines.push(line);
      const lit = /\{(\d+)\}\s*$/.exec(line);
      if (lit) {
        literal = (await this.reader.readBytes(Number(lit[1]), this.remaining())).toString('latin1');
        lines.push(literal);
      }
      const done = new RegExp(`^${tag} (OK|NO|BAD)(.*)$`, 'i').exec(line);
      if (done) {
        return { tag, status: done[1].toUpperCase(), text: (done[2] || '').trim(), literal, all: lines.join('\n') };
      }
    }
    throw new Error('IMAP の応答が多すぎます');
  }

  async logout() {
    try { await this.command('LOGOUT'); } catch { /* 切断済みなら無視 */ }
    this.socket?.destroy();
  }
}

/** `* SEARCH` 応答から UID 一覧を取り出す */
function extractUids(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = /^\* SEARCH\s+(.+)$/i.exec(line);
    if (m) out.push(...m[1].split(/\s+/).filter((s) => /^\d+$/.test(s)).map(Number));
  }
  return out;
}

/** IMAP s-expression をトークン列へ ('...' 文字列, (...) リスト, 数字/記号) */
function tokenizeSexp(s) {
  const toks = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i += 1; continue; }
    if (c === '(' || c === ')') { toks.push(c); i += 1; continue; }
    if (c === '"') {
      let str = '';
      i += 1;
      while (i < s.length) {
        if (s[i] === '\\' && i + 1 < s.length) { str += s[i + 1]; i += 2; continue; }
        if (s[i] === '"') { i += 1; break; }
        str += s[i]; i += 1;
      }
      toks.push(str);
      continue;
    }
    let atom = '';
    while (i < s.length && !' \t\r\n()'.includes(s[i])) { atom += s[i]; i += 1; }
    toks.push(atom);
  }
  return toks;
}

/** トークン列から 1 つの要素 (文字列 / 数値 / リスト) を読む。pos を進める */
function readSexp(toks, pos) {
  const t = toks[pos];
  if (t === undefined) return { value: null, pos };
  if (t === '(') {
    const list = [];
    pos += 1;
    while (pos < toks.length && toks[pos] !== ')') {
      const r = readSexp(toks, pos);
      list.push(r.value);
      pos = r.pos;
    }
    return { value: list, pos: pos + 1 };
  }
  if (/^\d+$/.test(t)) return { value: Number(t), pos: pos + 1 };
  return { value: t, pos: pos + 1 };
}

/** s-expression 文字列を JS 構造 (配列/文字列/数値) へ変換 */
function parseSexp(s) {
  const toks = tokenizeSexp(s);
  const r = readSexp(toks, 0);
  return r.value;
}

/** FETCH items から「NAME (...)」の (...) 部分 (NAME の開き括弧から対応する閉じ括弧まで) を切り出す。
 *  本文リテラルの {...} を跨がないよう括弧の対応を数える。無ければ null。 */
function extractSexpField(fetchBody, name) {
  const idx = fetchBody.search(new RegExp(`\\b${name}\\s*\\(`, 'i'));
  if (idx < 0) return null;
  const start = fetchBody.indexOf('(', idx);
  let depth = 0;
  for (let j = start; j < fetchBody.length; j += 1) {
    const c = fetchBody[j];
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return fetchBody.slice(start, j + 1);
    }
  }
  return null;
}

/** ENVELOPE s-expression → { subject, date, from:{name,email} } */
function parseEnvelope(s) {
  const env = parseSexp(s);
  if (!Array.isArray(env)) return null;
  // ENV-DATE, SUBJECT, FROM[], TO[], ...  FROM は [ [ name, addr-type, mailbox, host ] ]
  const dateStr = env[0] ? String(env[0]) : '';
  const subject = decodeHeaderWord(env[1] ? String(env[1]) : '');
  const fromList = env[2];
  let from = { name: '', email: '' };
  if (Array.isArray(fromList) && Array.isArray(fromList[0])) {
    const parts = fromList[0];
    const name = parts[0] ? decodeHeaderWord(String(parts[0])) : '';
    const email = parts[2] ? String(parts[2]).toLowerCase() : '';
    const host = parts[3] ? String(parts[3]) : '';
    from = { name, email: host ? `${email}@${host}` : email };
  }
  return { subject, date: parseRfc2822Date(dateStr), from };
}

const ATTACH_TOKENS = new Set(['image', 'audio', 'video', 'application']);

/** BODYSTRUCTURE s-expression → { attachments:[{name,size,type}], hasPlain, hasHtml }
 *  再帰的にテキスト/添付パートを列挙する。添付は filename を持つ非 text パート (image/audio/video/application)。
 *  各添付のセクション番号（IMAP BODY[1]/BODY[2]… の数字）はテキストパートを数えながら決める。 */
function parseBodyStructure(s) {
  const root = parseSexp(s);
  const attachments = [];
  let hasPlain = false;
  let hasHtml = false;
  let section = 0; // パートのシリアル番号（singlepart の順）。IMAP は parts を 1..N で番号付け
  function walk(node) {
    if (!Array.isArray(node)) return;
    const core = node;
    const sub = core[0];
    if (Array.isArray(sub)) { walk(sub); return; } // multipart
    // singlepart: type, subtype, params, [id], [desc], [disp], [encl], size
    const type = String(core[0] || '').toLowerCase();
    const subtype = String(core[1] || '').toLowerCase();
    const params = Array.isArray(core[2]) ? core[2] : [];
    section += 1;
    if (type === 'text') {
      if (subtype === 'plain') hasPlain = true;
      if (subtype === 'html') hasHtml = true;
      return;
    }
    // 添付候補: filename 属性を持つ非 text パート
    const filename = sexpParam(params, 'filename');
    if (filename && ATTACH_TOKENS.has(type)) {
      attachments.push({ name: decodeHeaderWord(filename), section, type: `${type}/${subtype}` });
    }
  }
  walk(root);
  return { attachments, hasPlain, hasHtml };
}

/** BODYSTRUCTURE のパラメータリスト ['k1','v1','k2','v2',...] から指定キーの値を取り出す */
function sexpParam(params, key) {
  for (let i = 0; i + 1 < params.length; i += 2) {
    if (String(params[i]).toLowerCase() === key) return String(params[i + 1]);
  }
  return null;
}


const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** IMAP の INTERNALDATE ("12 Nov 2026 06:29:54 +0900" / "01-Jan-2026 06:29:54 +0900") を ISO 文字列へ (解析不能は null)
 *  引数は「INTERNALDATE "..."」を含む応答テキストでも、日付文字列だけでも使える (ISO 文字列はそのまま正規化)
 */
function parseInternalDate(responseText) {
  const quoted = (/INTERNALDATE\s+"([^"]+)"/i.exec(String(responseText || '')) || [])[1];
  const value = (quoted || String(responseText || '')).trim();
  if (!value) return null;
  const m = /(\d{1,2})[-\s]([A-Za-z]{3})[-\s](\d{4})\s+(\d{2}):(\d{2}):(\d{2})\s+([+-]\d{4})/.exec(value);
  if (m) {
    const month = MONTHS[m[2].toLowerCase()];
    if (month) {
      const iso = `${m[3]}-${String(month).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}T${m[4]}:${m[5]}:${m[6]}${m[7][0]}${m[7].slice(1, 3)}:${m[7].slice(3, 5)}`;
      const ms = Date.parse(iso);
      if (!Number.isNaN(ms)) return new Date(ms).toISOString();
    }
  }
  const direct = Date.parse(value);
  return Number.isNaN(direct) ? null : new Date(direct).toISOString();
}

/** IMAP の文字列引数エスケープ */
function imapQuote(value) {
  return `"${String(value).replace(/[\\"]/g, (m) => `\\${m}`)}"`;
}

/** IMAP の quoted string を素の文字列へ戻す ("..\"..". と \\ を扱う。非 quoted はそのまま) */
function unquoteImapString(value) {
  const s = String(value ?? '').trim();
  if (!s.startsWith('"')) return s;
  const end = s.lastIndexOf('"');
  const inner = s.slice(1, end > 0 ? end : undefined);
  return inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

/**
 * LIST フラグ文字列から special-use フォルダ種別 (RFC 6154 / Gmail) を取り出す。
 * \Drafts → 'drafts' / \Trash → 'trash' / \Sent → 'sent' / \Spam → 'junk'。
 * Dovecot の special-use キーワード設定はバックスラッシュ無しでも同じ名前で出るので両方許す。
 */
export function specialUseFolder(flagsText) {
  const flags = String(flagsText ?? '').split(/\s+/).map((f) => f.trim().replace(/^\\+/, '').toLowerCase());
  if (flags.includes('drafts')) return 'drafts';
  if (flags.includes('trash')) return 'trash';
  if (flags.includes('sent')) return 'sent';
  if (flags.includes('spam')) return 'junk';
  return null;
}

/**
 * `* LIST (flags) "区切り" "フォルダ名"` 応答 (LIST "" "*" の全応答) をパースする。
 * 名前が quoted ("[Gmail]/Drafts") でも非 quoted (INBOX) でも取れる。\Noselect は閲覧対象から除く。
 * @returns {Array<{name:string, flags:string[], delimiter:string, special:string|null}>}
 */
export function parseListResponse(all) {
  const out = [];
  const seen = new Set();
  for (const line of String(all ?? '').split('\n')) {
    const m = /^\* LIST\s+\(([^)]*)\)\s+(\S+)\s+("(?:[^"]*)"|[^\s]+)\s*$/i.exec(line);
    if (!m) continue;
    const flags = m[1].split(/\s+/).map((f) => f.trim()).filter(Boolean);
    const name = unquoteImapString(m[3]);
    if (!name) continue;
    const key = name.toLowerCase();
    if (flags.some((f) => f.replace(/^\\+/, '').toLowerCase() === 'noselect')) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name,
      flags,
      delimiter: unquoteImapString(m[2]) || '.',
      special: specialUseFolder(flags.join(' ')),
    });
  }
  return out;
}

/** 文字セット名を TextDecoder ラベルへ寄せる（日本語メールの主流文字セット） */
function decodeCharset(bytes, charset) {
  const label = String(charset || 'utf-8').trim().toLowerCase();
  const map = {
    'utf-8': 'utf-8', us_ascii: 'latin1', 'us-ascii': 'latin1',
    iso88591: 'latin1', 'iso-8859-1': 'latin1', latin1: 'latin1',
    'iso-2022-jp': 'iso-2022-jp', jis: 'iso-2022-jp',
    'euc-jp': 'euc-jp', 'shift_jis': 'shift_jis', sjis: 'shift_jis',
  };
  const target = map[label] || 'utf-8';
  try { return new TextDecoder(target).decode(bytes); } catch { return Buffer.from(bytes).toString('utf8'); }
}

/** quoted-printable デコード */
function qpDecode(text) {
  return String(text || '')
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/** 本文を Content-Transfer-Encoding に従って文字列へ戻す */
function decodePart(body, cte, charset) {
  const mode = String(cte || '7bit').toLowerCase();
  const bytes = mode === 'base64'
    ? Buffer.from(String(body).replace(/\s+/g, ''), 'base64')
    : Buffer.from(qpDecode(String(body)), 'latin1');
  return decodeCharset(bytes, charset);
}

/** 行・ブロック境界を作る HTML タグ名（閉じタグと開きタグの両方で改行化する） */
const HTML_BLOCK_TAGS = new Set(['p', 'div', 'li', 'ul', 'ol', 'table', 'tr', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'section', 'article', 'header', 'footer', 'body', 'html', 'form', 'pre', 'center', 'dt', 'dd', 'dl']);

const HTML_ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ensp: ' ', emsp: ' ', ndash: '-', mdash: '-', hellip: '...', ldquo: '"', rdquo: '"', lsquo: "'", rsquo: "'", middot: '・' };

/** 文字参照 (&nbsp; ・ &#39; ・ &#x27;) を文字へ戻す */
function decodeEntities(text) {
  const code = (n) => (Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ');
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => code(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => code(parseInt(d, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&(amp|lt|gt|quot|apos|ensp|emsp|ndash|mdash|hellip|ldquo|rdquo|lsquo|rsquo|middot);/gi, (_, n) => HTML_ENTITIES[n.toLowerCase()] ?? ' ');
}

/** テキストが HTML メール本文らしきタグを含むか（text/plain に偶発的な "<...>" を誤検知しないよう既知タグ名だけ見る） */
export function looksLikeHtml(text) {
  return /<\/?(?:html|body|p|div|span|a|img|table|tr|td|br|li|ul|ol|h[1-6]|font|style|script|meta|title|head|b|i|u|strong|em|pre|blockquote|hr|form|center)\b/i.test(String(text || ''));
}

/** HTML メール本文をプレーンテキストへ変換 (script/style とコメントを捨てる・br とブロック境界は改行・タグ除去・文字参照 decode) */
export function htmlToText(html) {
  let t = String(html || '');
  t = t.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
  t = t.replace(/<style[\s\S]*?(?:<\/style>|$)/gi, ' ');
  t = t.replace(/<script[\s\S]*?(?:<\/script>|$)/gi, ' ');
  t = t.replace(/<\/?[^>]*>/g, (tag) => {
    const name = ((/^<\/?\s*([a-zA-Z0-9]+)/.exec(tag) || [])[1] || '').toLowerCase();
    if (!name) return ' ';
    if (name === 'br' || name === 'hr') return '\n';
    return HTML_BLOCK_TAGS.has(name) ? '\n' : ' ';
  });
  t = decodeEntities(t);
  return t.replace(/[ \t]+/g, ' ').replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** RFC2047 エンコードワード (=?UTF-8?B?...?=) をデコード */
export function decodeHeaderWord(text) {
  const decoded = String(text || '').replace(/=\?([^?]+)\?([BQbq])\?([^?]+)\?=/g, (_, cs, enc, data) => {
    const bytes = enc.toUpperCase() === 'B'
      ? Buffer.from(data.replace(/_/g, ' '), 'base64')
      : Buffer.from(data.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
    return decodeCharset(bytes, cs);
  });
  return decoded.replace(/\s+/g, ' ').trim();
}

/** ヘッダー用エンコードワードを組む (ASCII のみの件名はそのまま) */
export function encodeHeaderWord(text) {
  const value = String(text || '');
  if ([...value].every((ch) => ch.charCodeAt(0) < 128)) return value;
  const words = [];
  const bytes = Buffer.from(value, 'utf8');
  const MAX = 54; // 1 ワードの base64 元バイト数（ヘッダー行が 76 字を超えないため）
  for (let i = 0; i < bytes.length; i += MAX) {
    words.push(`=?UTF-8?B?${bytes.slice(i, i + MAX).toString('base64')}?=`);
  }
  return words.join(' ');
}

const TZ_ABBREVS = { ut: 0, utc: 0, gmt: 0, est: -5, edt: -4, cst: -6, cdt: -5, mst: -7, mdt: -6, pst: -8, pdt: -7 };

/** RFC2822 の Date ヘッダー ("Mon, 12 Nov 2026 10:00:00 +0900") を絶対時刻へ変換する
 *  ※ V8 は Date.parse で "+0900" 形式の数値オフセットを無視して UTC 扱いにすることがあるため自前解析 */
function parseRfc2822Date(text) {
  const m = /(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?\s*([+-]\d{4}|[A-Za-z]{3,4})/.exec(String(text || ''));
  if (!m) return null;
  const month = MONTHS[m[2].toLowerCase()];
  if (!month) return null;
  const offset = /^[+-]\d{4}$/.test(m[7])
    ? (m[7][0] === '-' ? -1 : 1) * (parseInt(m[7].slice(1, 3), 10) * 60 + parseInt(m[7].slice(3, 5), 10))
    : (TZ_ABBREVS[m[7].toLowerCase()] ?? 0);
  const ms = Date.UTC(Number(m[3]), month - 1, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
  return Number.isNaN(ms) ? null : new Date(ms - offset * 60000).toISOString();
}

/** RFC822 メッセージを解析して受信ボックス用の形へ戻す (internaldate は Date ヘッダー欠損時のフォールバック) */
export function parseMessage(raw, internaldate = null) {
  const text = String(raw || '');
  const sepMatch = /\r?\n\r?\n/.exec(text);
  const headerPart = sepMatch ? text.slice(0, sepMatch.index) : text;
  const bodyPart = sepMatch ? text.slice(sepMatch.index + sepMatch[0].length) : '';

  const headers = {};
  for (const line of headerPart.replace(/\r\n[ \t]/g, ' ').split(/\r\n|\n/)) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }

  const contentType = headers['content-type'] || 'text/plain';
  const topCharset = (/charset="?([^"\s;]+)"?/i.exec(contentType) || [])[1] || 'utf-8';

  // multipart/alternative: text/plain を探す (無ければ text/html をプレーンテキストへ変換)
  let bodyText = '';
  let htmlStripped = false; // 本文が HTML でタグ除去された（UI は「HTML メールをプレーンテキスト表示へ変換」の帯を出す）
  if (/multipart/i.test(contentType)) {
    const boundary = (/boundary="?([^"\s;]+)"?/i.exec(contentType) || [])[1];
    if (boundary) {
      const esc = boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const parts = bodyPart.split(new RegExp(`--${esc}`));
      for (const part of parts) {
        const psep = part.search(/\r?\n\r?\n/);
        if (psep < 0) continue;
        const ph = part.slice(0, psep);
        if (!/text\/plain/i.test(ph)) continue;
        const pcte = (/content-transfer-encoding:\s*([^\r\n]+)/i.exec(ph) || [])[1] || '7bit';
        const pcharset = (/charset="?([^"\s;]+)"?/i.exec(ph) || [])[1] || topCharset;
        bodyText = decodePart(part.slice(psep).replace(/^\r?\n\r?\n/, ''), pcte, pcharset);
        break;
      }
      if (!bodyText) {
        for (const part of parts) {
          const psep = part.search(/\r?\n\r?\n/);
          if (psep < 0) continue;
          const ph = part.slice(0, psep);
          if (!/text\/html/i.test(ph)) continue;
          const pcte = (/content-transfer-encoding:\s*([^\r\n]+)/i.exec(ph) || [])[1] || '7bit';
          const pcharset = (/charset="?([^"\s;]+)"?/i.exec(ph) || [])[1] || topCharset;
          bodyText = htmlToText(decodePart(part.slice(psep).replace(/^\r?\n\r?\n/, ''), pcte, pcharset));
          htmlStripped = true;
          break;
        }
      }
    }
  } else {
    bodyText = decodePart(bodyPart, headers['content-transfer-encoding'] || '7bit', topCharset);
    if (/text\/html/i.test(contentType)) {
      bodyText = htmlToText(bodyText);
      htmlStripped = true;
    }
  }

  // 差出人 "表示名 <address>" を分離
  const fromRaw = decodeHeaderWord(headers['from'] || '');
  const addr = (/<([^>]+)>/g.exec(fromRaw) || [])[1] || fromRaw.trim();
  const name = fromRaw.replace(/<[^>]*>/, '').trim() || addr;

  // 受信日時は Date ヘッダー優先。Date が解析不能なら IMAP INTERNALDATE をフォールバックへ使う
  const dateIso = parseRfc2822Date(headers['date'] || '');
  const receivedAt = dateIso ?? parseInternalDate(internaldate);

  return {
    sender_name: name,
    sender_email: addr.toLowerCase(),
    subject: decodeHeaderWord(headers['subject'] || ''),
    body: bodyText.replace(/\r\n/g, '\n').replace(/\s+$/, ''),
    html_stripped: htmlStripped,
    received_at: receivedAt,
    // 返信・転送の threading 用 (ヘッダーの Message-ID と In-Reply-To をキー名で返す)
    message_id: headers['message-id'] || null,
    in_reply_to: headers['in-reply-to'] || null,
  };
}

/** RFC822 メッセージを組み立てる (UTF-8 base64 本文・日本語件名。返信・転送は In-Reply-To / References を付ける) */
export function buildRawMessage({ from, displayName, to, subject, body, inReplyTo = null, references = null }) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const pad = (n) => String(n).padStart(2, '0');
  const jst = new Date(Date.now() + 9 * 60 * 60 * 1000); // JST ヘッダー用
  const dateHeader = `${days[jst.getUTCDay()]}, ${pad(jst.getUTCDate())} ${months[jst.getUTCMonth()]} ${jst.getUTCFullYear()} ${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())}:${pad(jst.getUTCSeconds())} +0900`;
  const b64 = Buffer.from(String(body), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  const fromLine = displayName ? `${encodeHeaderWord(displayName)} <${from}>` : from;
  const lines = [
    `From: ${fromLine}`,
    `To: ${to.map((t) => encodeHeaderWord(t)).join(', ')}`,
    `Subject: ${encodeHeaderWord(subject)}`,
    `Date: ${dateHeader}`,
    `Message-ID: <${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}@issystem>`,
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []),
    ...(references ? [`References: ${references}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64,
  ];
  return lines.join('\r\n');
}

/** IMAP APPEND 用の日付文字列 (13-Nov-2026 12:34:56 +0900) */
function imapDateTime(date = new Date()) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const jst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `"${String(jst.getUTCDate()).padStart(2, '0')}-${months[jst.getUTCMonth()]}-${jst.getUTCFullYear()} ${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())}:${pad(jst.getUTCSeconds())} +0900"`;
}




/** IMAP 接続 + ログイン認証テスト (tlsMode = none / starttls / tls) */
export async function probeImap({ host, port, tlsMode = 'starttls', secure, user, password, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const mode = secure ? 'tls' : normalizeTlsMode(tlsMode);
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());
  let socket = null;

  try {
    socket = await openSocket(host, port, { directTls: mode === 'tls', timeoutMs: remaining() });
    let reader = new LineReader(socket);

    const greeting = await reader.next(remaining());
    if (!/^\* OK/i.test(greeting)) {
      return { ok: false, message: `IMAP 初期応答が異常: ${greeting}` };
    }

    let tag = 'a1';
    if (mode === 'starttls') {
      reader.write(`${tag} STARTTLS`);
      const startTls = await readImapTagged(reader, tag, remaining());
      if (!new RegExp(`^${tag} OK`, 'i').test(startTls)) {
        return { ok: false, message: `STARTTLS が利用できません: ${startTls}` };
      }
      socket = await upgradeToTls(socket, host, reader, remaining());
      reader = new LineReader(socket);
      tag = 'a2';
    }

    reader.write(`${tag} LOGIN ${imapQuote(user)} ${imapQuote(password)}`);
    const login = await readImapTagged(reader, tag, remaining());
    const ok = new RegExp(`^${tag} OK`, 'i').test(login);
    return {
      ok,
      message: ok
        ? `IMAP 接続・ログイン確認 (${host}:${port} / ${tlsModeLabel(mode)})`
        : `IMAP ログイン失敗: ${login}`,
    };
  } catch (e) {
    return { ok: false, message: `IMAP: ${e.message}` };
  } finally {
    socket?.destroy();
  }
}

/** SMTP 接続 + AUTH LOGIN 認証テスト (tlsMode = none / starttls / tls) */
export async function probeSmtp({ host, port, tlsMode = 'starttls', secure, user, password, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const mode = secure ? 'tls' : normalizeTlsMode(tlsMode);
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());
  let socket = null;

  try {
    socket = await openSocket(host, port, { directTls: mode === 'tls', timeoutMs: remaining() });
    let reader = new LineReader(socket);

    const greeting = await readSmtpReply(reader, remaining());
    if (greeting.code !== 220) {
      return { ok: false, message: `SMTP 初期応答が異常: ${greeting.text}` };
    }

    reader.write('EHLO issystem.local');
    const ehlo = await readSmtpReply(reader, remaining());
    if (ehlo.code !== 250) {
      return { ok: false, message: `EHLO 応答が異常: ${ehlo.text}` };
    }

    if (mode === 'starttls') {
      if (!/STARTTLS/i.test(ehlo.text)) {
        return { ok: false, message: 'この SMTP サーバーは STARTTLS を提供していません。暗号化なしへ変更してください。' };
      }
      reader.write('STARTTLS');
      const startTls = await readSmtpReply(reader, remaining());
      if (startTls.code !== 250) {
        return { ok: false, message: `STARTTLS が拒否されました: ${startTls.text}` };
      }
      socket = await upgradeToTls(socket, host, reader, remaining());
      reader = new LineReader(socket);
      reader.write('EHLO issystem.local');
      const tlsEhlo = await readSmtpReply(reader, remaining());
      if (tlsEhlo.code !== 250) {
        return { ok: false, message: `TLS 昇格後の EHLO が異常: ${tlsEhlo.text}` };
      }
    }

    reader.write('AUTH LOGIN');
    const auth = await readSmtpReply(reader, remaining());
    if (auth.code !== 334) {
      return { ok: false, message: `AUTH LOGIN が拒否されました (code=${auth.code}): ${auth.text}` };
    }

    reader.write(Buffer.from(String(user), 'utf8').toString('base64'));
    const userReply = await readSmtpReply(reader, remaining());
    if (userReply.code !== 334) {
      return { ok: false, message: `ユーザー名応答が異常 (code=${userReply.code}): ${userReply.text}` };
    }

    reader.write(Buffer.from(String(password), 'utf8').toString('base64'));
    const passReply = await readSmtpReply(reader, remaining());
    const ok = passReply.code === 235;
    return {
      ok,
      message: ok
        ? `SMTP 接続・認証確認 (${host}:${port} / ${tlsModeLabel(mode)})`
        : `SMTP 認証失敗 (code=${passReply.code}): ${passReply.text}`,
    };
  } catch (e) {
    return { ok: false, message: `SMTP: ${e.message}` };
  } finally {
    socket?.destroy();
  }
}

/**
 * IMAP: フォルダの全 UID を昇順 (古い順) で取得する (UID SEARCH ALL)
 * 無限スクロールの「まだ DB に無い UID」差分判定と、過去分を取得する範囲の決定に使う。
 */
export async function imapSearchUids({ host, port, tlsMode, user, password, folder = 'INBOX', timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const session = new ImapSession({ host, port, tlsMode, user, password, timeoutMs });
  await session.connect();
  try {
    const sel = await session.command(`SELECT ${imapQuote(folder)}`);
    if (sel.status !== 'OK') throw new Error(`フォルダ「${folder}」を開けません: ${sel.text}`);
    const search = await session.command('UID SEARCH ALL');
    if (search.status !== 'OK') throw new Error(`UID SEARCH が失敗しました: ${search.text}`);
    return [...new Set(extractUids(search.all))].sort((a, b) => a - b);
  } finally {
    await session.logout();
  }
}

/** IMAP: メッセージを取得する (新しい順。uids 指定はその UID 群のみ、未指定はフォルダの最新 limit 件。フォルダ未指定は受信ボックス INBOX) */
export async function imapFetchMessages({ host, port, tlsMode, user, password, folder = 'INBOX', limit = 50, uids = null, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const session = new ImapSession({ host, port, tlsMode, user, password, timeoutMs });
  await session.connect();
  try {
    const sel = await session.command(`SELECT ${imapQuote(folder)}`);
    if (sel.status !== 'OK') throw new Error(`フォルダ「${folder}」を開けません: ${sel.text}`);
    // uids 指定は呼び出し側が UID 群を確定済みなので UID SEARCH 不要。未指定は検索して最新 limit 件を選ぶ
    const picks = uids
      ? [...uids].map((u) => Number(u)).sort((a, b) => b - a)
      : extractUids((await session.command('UID SEARCH ALL')).all).slice(-limit).reverse(); // 新しい順
    const messages = [];
    for (const uid of picks) {
      // INTERNALDATE も併せて要求する (Date ヘッダーが欠けたメールの受信日時フォールバック用)
      const fetched = await session.command(`UID FETCH ${uid} (FLAGS INTERNALDATE BODY.PEEK[])`);
      if (fetched.status !== 'OK') continue;
      const flags = (/FLAGS \(([^)]*)\)/i.exec(fetched.all) || [])[1] || '';
      const raw = fetched.literal || '';
      const internaldate = parseInternalDate(fetched.all);
      // raw と解析済み項目の両方を返す (受信日時も項目名で返す)
      messages.push({ uid, seen: /\\Seen/i.test(flags), raw, internaldate, ...parseMessage(raw, internaldate) });
    }
    return messages;
  } finally {
    await session.logout();
  }
}

/** IMAP: 常時接続の受信ボックスを開く (connect + SELECT + UID SEARCH ALL で maxUid を取る)。
 *  本文は取得しない。新着検知のベースラインとして現在の最大 UID だけを返す (過去メールの本文は DB に保存しない)。 */
export async function imapOpenInbox({ host, port, tlsMode, user, password, folder = 'INBOX', timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const session = new ImapSession({ host, port, tlsMode, user, password, timeoutMs });
  await session.connect();
  const { exists, uidNext, uidValidity } = await session.selectInbox(folder);
  const search = await session.command('UID SEARCH ALL');
  const uids = extractUids(search.all);
  const maxUid = uids.length ? Math.max(...uids) : 0;
  return { session, exists, uidNext, uidValidity, maxUid };
}

/** 常時接続セッションで fromUid 以上の未読メールのヘッダ (ENVELOPE+BODYSTRUCTURE) だけ取得する。本文は取得しない。 */
export async function imapFetchNewEnvelopes(session, fromUid) {
  const uids = await session.uidSearchUnseen(fromUid);
  if (!uids.length) return [];
  return await session.fetchEnvelopes(fromUid);
}

/**
 * 常時接続セッションの未読メールのヘッダだけを「最新 limit 件」取得する (ログイン直後の prime 用)。
 * 本文は取得しない。UID SEARCH UNSEEN ALL の末尾 limit 件だけを UID FETCH で読む (10,000件メールボックスの範囲 FETCH を避ける)。
 */
export async function imapFetchUnseenEnvelopePage(session, limit = 50) {
  if (!session || typeof session.uidSearchUnseenAll !== 'function') return [];
  const uids = await session.uidSearchUnseenAll();
  if (!uids.length) return [];
  const picks = uids.slice(-Math.max(1, Number(limit) || 50));
  return await session.fetchEnvelopesByUids(picks);
}

/**
 * 常時接続セッションの受信箱のヘッダだけを「最新 limit 件」取得する (DB キャッシュが空のログイン直後の prime 用)。
 * UID SEARCH ALL の末尾 limit 件だけを UID FETCH で読む。既読も含むので「再取得」を待たずに一覧が出ます。
 */
export async function imapFetchLatestEnvelopePage(session, limit = 50) {
  if (!session || typeof session.uidSearchAll !== 'function' || typeof session.fetchEnvelopesByUids !== 'function') return [];
  const uids = await session.uidSearchAll();
  if (!uids.length) return [];
  const picks = uids.slice(-Math.max(1, Number(limit) || 50));
  return await session.fetchEnvelopesByUids(picks);
}

/** 常時接続セッションで 1UID の本文テキスト (text/plain 優先、無ければ HTML をタグ除去) を取得する */
export async function imapFetchBodyText(session, uid) {
  return await session.fetchBodyText(uid);
}

/** 常時接続セッションで 1UID の添付パート生バイトを取得する */
export async function imapFetchAttachmentBytes(session, uid, section) {
  return await session.fetchAttachmentBytes(uid, section);
}

export async function imapMarkSeen({ host, port, tlsMode, user, password, folder = 'INBOX', uid, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const session = new ImapSession({ host, port, tlsMode, user, password, timeoutMs });
  await session.connect();
  try {
    const sel = await session.command(`SELECT ${imapQuote(folder)}`);
    if (sel.status !== 'OK') throw new Error(`フォルダ「${folder}」を開けません: ${sel.text}`);
    const stored = await session.command(`UID STORE ${uid} +FLAGS (\\Seen)`);
    if (stored.status !== 'OK') throw new Error(`既読マークが付けられません: ${stored.text}`);
    return true;
  } finally {
    await session.logout();
  }
}

/**
 * IMAP: 明示 UID 群のヘッダ (ENVELOPE + BODYSTRUCTURE + FLAGS) だけ取得する (无限スクロールの过去分先読み)
 * 本文は取得しない (本文はメールを開いた時に遅延取得)。session を渡すと常時 IDLE セッションを再利用し
 * ログインと SELECT をしない (过去分页の先読みを 1 往復で終わらせるため)。session なしは新規接続して logout。
 */
export async function imapFetchEnvelopePage({ session = null, host, port, tlsMode, user, password, folder, uids, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const picks = [...new Set((uids ?? []).map((u) => Number(u)).filter((u) => Number.isInteger(u) && u > 0))];
  if (!picks.length) return [];
  if (session) {
    const envelopes = await session.fetchEnvelopesByUids(picks);
    return envelopes;
  }
  const own = await imapOpenInbox({ host, port, tlsMode, user, password, folder, timeoutMs });
  try {
    const envelopes = await own.fetchEnvelopesByUids(picks);
    return envelopes;
  } finally {
    await own.logout();
  }
}

/** IMAP: フォルダの全 UID（昇順）を UID SEARCH ALL で取る (过去分页のカーソル計算)。session 指定は常時 IDLE セッションを再利用 */
export async function imapSearchAllUids({ session = null, host, port, tlsMode, user, password, folder, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (session) return await session.uidSearchAll();
  const own = await imapOpenInbox({ host, port, tlsMode, user, password, folder, timeoutMs });
  try {
    return await own.uidSearchAll();
  } finally {
    await own.logout();
  }
}

/** IMAP: 送信済みフォルダへ APPEND する (raw は RFC822 文字列。フォルダ未指定は 'Sent') */
export async function imapAppend({ host, port, tlsMode, user, password, folder = 'Sent', raw, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const session = new ImapSession({ host, port, tlsMode, user, password, timeoutMs });
  await session.connect();
  try {
    const len = Buffer.byteLength(raw, 'utf8');
    const appended = await session.command(`APPEND ${imapQuote(folder)} ${imapDateTime()} (\\Seen) {${len}}`, raw);
    if (appended.status !== 'OK') throw new Error(`送信済みフォルダ「${folder}」へ保存できません: ${appended.text}`);
    return true;
  } finally {
    await session.logout();
  }
}

/** IMAP: フォルダ一覧を LIST "" "*" で取る (special-use フラグ付き。下書き・ごみ箱・送信済みの実名解決に使う) */
export async function imapListFolders({ host, port, tlsMode, user, password, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const session = new ImapSession({ host, port, tlsMode, user, password, timeoutMs });
  await session.connect();
  try {
    return await session.listFolders();
  } finally {
    await session.logout();
  }
}

/** IMAP: フォルダを作る (CREATE)。Dovecot の Maildir++ は [Gmail]/Drafts のようなサブフォルダを後から作れる */
export async function imapCreateFolder({ host, port, tlsMode, user, password, folder, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const session = new ImapSession({ host, port, tlsMode, user, password, timeoutMs });
  await session.connect();
  try {
    const created = await session.createFolder(folder);
    if (!created.ok) throw new Error(`フォルダ「${folder}」を作れません: ${created.text}`);
    return true;
  } finally {
    await session.logout();
  }
}

/** IMAP: メッセージをフォルダ間で移動する (UID COPY → 元フォルダで \Deleted フラグ + UID EXPUNGE) */
export async function imapMoveMessage({ host, port, tlsMode, user, password, fromFolder, toFolder, uid, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const session = new ImapSession({ host, port, tlsMode, user, password, timeoutMs });
  await session.connect();
  try {
    const sel = await session.command(`SELECT ${imapQuote(fromFolder)}`);
    if (sel.status !== 'OK') throw new Error(`フォルダ「${fromFolder}」を開けません: ${sel.text}`);
    const copied = await session.command(`UID COPY ${uid} ${imapQuote(toFolder)}`);
    if (copied.status !== 'OK') throw new Error(`フォルダ「${toFolder}」へコピーできません: ${copied.text}`);
    const stored = await session.command(`UID STORE ${uid} +FLAGS (\\Deleted)`);
    if (stored.status !== 'OK') throw new Error(`削除フラグが付けられません: ${stored.text}`);
    await session.command(`UID EXPUNGE ${uid}`); // EXPUNGE 失敗はコピー済みなので成功扱い
    return true;
  } finally {
    await session.logout();
  }
}

/** IMAP: メッセージの \Deleted フラグを消す (フォルダ表示消去後にIMAP側で復元する) */
export async function imapUnflagDeleted({ host, port, tlsMode, user, password, folder, uid, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const session = new ImapSession({ host, port, tlsMode, user, password, timeoutMs });
  await session.connect();
  try {
    const sel = await session.command(`SELECT ${imapQuote(folder)}`);
    if (sel.status !== 'OK') throw new Error(`フォルダ「${folder}」を開けません: ${sel.text}`);
    const stored = await session.command(`UID STORE ${uid} -FLAGS (\\Deleted)`);
    if (stored.status !== 'OK') throw new Error(`削除フラグを消せません: ${stored.text}`);
    return true;
  } finally {
    await session.logout();
  }
}

/** IMAP: メッセージに返信・転送マーク (\Answered /\Forwarded) を付ける (UID STORE +FLAGS) */
export async function imapSetKeywords({ host, port, tlsMode, user, password, folder = 'INBOX', uid, keywords = ['\\Answered'], timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const session = new ImapSession({ host, port, tlsMode, user, password, timeoutMs });
  await session.connect();
  try {
    const sel = await session.command(`SELECT ${imapQuote(folder)}`);
    if (sel.status !== 'OK') throw new Error(`フォルダ「${folder}」を開けません: ${sel.text}`);
    for (const keyword of keywords) {
      const stored = await session.command(`UID STORE ${uid} +FLAGS (${keyword})`);
      if (stored.status !== 'OK') throw new Error(`${keyword} が付けられません: ${stored.text}`);
    }
    return true;
  } finally {
    await session.logout();
  }
}

/** 送信済み RFC822 文字列から Message-ID を取り出す (DB の message_id に保存する) */
export function extractMessageId(raw) {
  return (/\bMessage-ID:\s*(<[^>\r\n]+>)/i.exec(String(raw || '')) || [])[1] || null;
}

/** IMAP: フォルダ内のメッセージを完全に削除する (\Deleted フラグ + UID EXPUNGE) */
export async function imapDeleteMessage({ host, port, tlsMode, user, password, folder, uid, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const session = new ImapSession({ host, port, tlsMode, user, password, timeoutMs });
  await session.connect();
  try {
    const sel = await session.command(`SELECT ${imapQuote(folder)}`);
    if (sel.status !== 'OK') throw new Error(`フォルダ「${folder}」を開けません: ${sel.text}`);
    const stored = await session.command(`UID STORE ${uid} +FLAGS (\\Deleted)`);
    if (stored.status !== 'OK') throw new Error(`削除フラグが付けられません: ${stored.text}`);
    await session.command(`UID EXPUNGE ${uid}`);
    return true;
  } finally {
    await session.logout();
  }
}

/** SMTP: メッセージを送信する (AUTH LOGIN -> MAIL FROM -> RCPT TO -> DATA) */
export async function smtpSend({ host, port, tlsMode, user, password, from, to, raw, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const mode = normalizeTlsMode(tlsMode);
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());
  let socket = null;

  try {
    socket = await openSocket(host, port, { directTls: mode === 'tls', timeoutMs: remaining() });
    let reader = new LineReader(socket);

    const greeting = await readSmtpReply(reader, remaining());
    if (greeting.code !== 220) throw new Error(`SMTP 初期応答が異常: ${greeting.text}`);

    reader.write('EHLO issystem.local');
    const ehlo = await readSmtpReply(reader, remaining());
    if (ehlo.code !== 250) throw new Error(`EHLO 応答が異常: ${ehlo.text}`);

    if (mode === 'starttls') {
      if (!/STARTTLS/i.test(ehlo.text)) {
        throw new Error('SMTP サーバーが STARTTLS を提供していません。暗号化の設定を見てください。');
      }
      reader.write('STARTTLS');
      const startTls = await readSmtpReply(reader, remaining());
      if (startTls.code !== 250) throw new Error(`STARTTLS が拒否されました: ${startTls.text}`);
      socket = await upgradeToTls(socket, host, reader, remaining());
      reader = new LineReader(socket);
      reader.write('EHLO issystem.local');
      const tlsEhlo = await readSmtpReply(reader, remaining());
      if (tlsEhlo.code !== 250) throw new Error(`TLS 昇格後の EHLO が異常: ${tlsEhlo.text}`);
    }

    // AUTH LOGIN (認証を提供しないサーバーは 500/502/504 を無視して中継条件を通す)
    reader.write('AUTH LOGIN');
    const auth = await readSmtpReply(reader, remaining());
    if (auth.code === 334) {
      reader.write(Buffer.from(String(user), 'utf8').toString('base64'));
      const userReply = await readSmtpReply(reader, remaining());
      if (userReply.code !== 334) throw new Error(`ユーザー名応答が異常 (code=${userReply.code}): ${userReply.text}`);
      reader.write(Buffer.from(String(password), 'utf8').toString('base64'));
      const passReply = await readSmtpReply(reader, remaining());
      if (passReply.code !== 235) throw new Error(`SMTP 認証失敗 (code=${passReply.code}): ${passReply.text}`);
    } else if (![500, 502, 504].includes(auth.code)) {
      throw new Error(`AUTH LOGIN 応答が異常 (code=${auth.code}): ${auth.text}`);
    }

    reader.write(`MAIL FROM:<${from}>`);
    const mailFrom = await readSmtpReply(reader, remaining());
    if (mailFrom.code !== 250 && mailFrom.code !== 251) {
      throw new Error(`MAIL FROM が拒否されました (code=${mailFrom.code}): ${mailFrom.text}`);
    }

    for (const rcpt of to) {
      reader.write(`RCPT TO:<${rcpt}>`);
      const r = await readSmtpReply(reader, remaining());
      if (r.code !== 250 && r.code !== 251) {
        throw new Error(`宛先 ${rcpt} が拒否されました (code=${r.code}): ${r.text}`);
      }
    }

    reader.write('DATA');
    const data = await readSmtpReply(reader, remaining());
    if (data.code !== 354) throw new Error(`DATA が拒否されました (code=${data.code}): ${data.text}`);

    // ドットストローフィング (本文の先頭 . を .. へ)
    const wire = String(raw).replace(/\r?\n/g, '\n').split('\n').map((l) => (l.startsWith('.') ? `.${l}` : l)).join('\r\n');
    reader.write(`${wire}\r\n.`);
    const sent = await readSmtpReply(reader, remaining());
    if (sent.code !== 250) throw new Error(`送信が拒否されました (code=${sent.code}): ${sent.text}`);

    reader.write('QUIT');
    try { await readSmtpReply(reader, remaining()); } catch { /* QUIT 応答が来なくても送信済み */ }
    // 成功は probeImap / probeSmtp と同じ { ok, message } 形で返す (呼び出し側は sent.ok を見るため、文字列成功は失敗扱いに化ける)
    return { ok: true, message: `SMTP 送信完了 (${host}:${port} / ${tlsModeLabel(mode)}): 宛先 ${to.length} 件` };
  } catch (e) {
    throw new Error(`SMTP: ${e.message}`);
  } finally {
    socket?.destroy();
  }
}

export default { probeImap, probeSmtp, imapFetchMessages, imapAppend, imapMarkSeen, smtpSend, parseMessage, buildRawMessage, imapSetKeywords, extractMessageId, imapFetchUnseenEnvelopePage, imapFetchLatestEnvelopePage, imapListFolders, imapCreateFolder, parseListResponse, specialUseFolder };

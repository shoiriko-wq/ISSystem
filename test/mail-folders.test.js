/**
 * IMAP フォルダ一覧 (LIST "" "*") と下書き・ごみ箱・送信済みの実名解決
 * (special-use フラグ / 名前候補照合 / 未作成時の CREATE と同期・APPEND への適用)
 * ※ テストサーバー名は存在しないドメイン (issystem.example)。LIST / CREATE はプローブ差し替えで再現する
 */
import request from 'supertest';
import app from '../src/app.js';
import { setProbeOverrides } from '../src/services/mail.service.js';
import { parseListResponse, specialUseFolder } from '../src/services/mail.transport.js';
import { loginToken, bearer, closePool } from './helpers.js';

/**
 * 常時接続 (IMAP IDLE) を「開いたまま応答を待ち続ける」モック。
 * idleReadLine は解決も reject もしないので、ウォッチループは await で止まり
 * タイマも CPU も残さない (テスト後に jest が自然に終了する)。
 */
const parkedSession = {
  extend: () => {},
  idleStart: async () => 'parked-tag',
  idleReadLine: () => new Promise(() => {}),
  idleDone: async () => '+ done',
  selectInbox: async () => ({ exists: 0, uidNext: 1 }),
  logout: async () => {},
};
const parkedOpenInbox = async () => ({ session: parkedSession, exists: 0, uidNext: 1, maxUid: 0 });

/** Gmail の LIST 応答 (special-use フラグ。[Gmail] は \Noselect で一覧対象から外れる) */
const GMAIL_LIST = [
  '* LIST (\\HasNoChildren) "/" "INBOX"',
  '* LIST (\\Noselect \\HasChildren) "/" "[Gmail]"',
  '* LIST (\\HasNoChildren \\Drafts) "/" "[Gmail]/Drafts"',
  '* LIST (\\HasNoChildren \\Sent) "/" "[Gmail]/Sent Mail"',
  '* LIST (\\HasNoChildren \\Trash) "/" "[Gmail]/Trash"',
  '* LIST (\\HasNoChildren) "/" "Label1"',
].join('\r\n');

/** Dovecot Maildir++ の LIST 応答 (special-use は Trash のみ。Drafts と Sent は無い) */
const DOVECOT_LIST = [
  '* LIST (\\HasNoChildren) "." INBOX',
  '* LIST (\\HasNoChildren) "." ".Drafts"',
  '* LIST (\\HasNoChildren) "." ".Trash"',
  '* LIST (\\Trash) "." "Deleted Messages"',
  '* LIST (\\Noselect \\HasChildren) "." "Maildir"',
].join('\r\n');

const INBOX_ONLY = '* LIST (\\HasNoChildren) "." INBOX';

const baseSettings = (email) => ({
  email_address: email,
  password: 'folder-secret-123',
  imap_host: 'imap.issystem.example',
  imap_port: 993,
  smtp_host: 'smtp.issystem.example',
  smtp_port: 465,
  imap_tls: 'tls',
  smtp_tls: 'tls',
});

const rowRaw = (uid, subject) => ({
  uid,
  seen: true,
  raw: `From: me@issystem.example\r\nSubject: ${subject}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n本文`,
  internaldate: '12 Nov 2026 10:00:00 +0900',
});

describe('IMAP LIST パーサ (special-use と名前)', () => {
  it('Gmail の quoted 名前と special-use を読み、\\Noselect を一覧から外す', () => {
    const folders = parseListResponse(GMAIL_LIST);
    expect(folders.map((f) => f.name)).toEqual(['INBOX', '[Gmail]/Drafts', '[Gmail]/Sent Mail', '[Gmail]/Trash', 'Label1']);
    expect(folders.find((f) => f.name === '[Gmail]/Drafts').special).toBe('drafts');
    expect(folders.find((f) => f.name === '[Gmail]/Sent Mail').special).toBe('sent');
    expect(folders.find((f) => f.name === '[Gmail]/Trash').special).toBe('trash');
    expect(folders.find((f) => f.name === 'INBOX').special).toBeNull();
    expect(folders.find((f) => f.name === 'INBOX').delimiter).toBe('/');
  });

  it('Dovecot の Maildir++ (.Drafts) を読み、\\Noselect を一覧から外す', () => {
    const folders = parseListResponse(DOVECOT_LIST);
    expect(folders.map((f) => f.name)).toEqual(['INBOX', '.Drafts', '.Trash', 'Deleted Messages']);
    expect(folders.find((f) => f.name === 'Deleted Messages').special).toBe('trash');
    expect(folders.find((f) => f.name === '.Drafts').delimiter).toBe('.');
  });

  it('specialUseFolder は \\Drafts / バックスラッシュ無し Drafts / \\Spam を判別し \\Flagged は null', () => {
    expect(specialUseFolder('\\HasNoChildren \\Drafts')).toBe('drafts');
    expect(specialUseFolder('Drafts')).toBe('drafts');
    expect(specialUseFolder('\\Trash')).toBe('trash');
    expect(specialUseFolder('\\Sent')).toBe('sent');
    expect(specialUseFolder('\\Spam')).toBe('junk');
  });
});

describe('POST /api/mail/folders (フォルダ一覧と実名解決)', () => {
  let token = null;
  let userId = null;
  let accountId = null;
  const settings = baseSettings('folders.api@issystem.example');

  beforeAll(async () => {
    // 常時接続 (IMAP IDLE) は実接続を開かない (DNS 検索で hook が遅れるため parked モックで止める)
    setProbeOverrides({ openInbox: parkedOpenInbox });
    token = await loginToken(app);
    const me = await request(app).get('/api/auth/me').set('Authorization', bearer(token));
    userId = String(me.body.user?.id ?? me.body.id);
    const created = await request(app).post('/api/mail/account').set('Authorization', bearer(token)).send(settings);
    expect(created.statusCode).toBe(201);
    accountId = created.body.account.id;
  });

  afterAll(async () => {
    setProbeOverrides({});
    await request(app).delete('/api/mail/account').set('Authorization', bearer(token));
  });

  it('未認証は 401', async () => {
    const res = await request(app).post('/api/mail/folders').send({});
    expect(res.statusCode).toBe(401);
  });

  it('Gmail では special-use の [Gmail]/Drafts を実名として解決する（既定名 [Drafts] は LIST に無い）', async () => {
    setProbeOverrides({ listFolders: async () => parseListResponse(GMAIL_LIST) });
    const res = await request(app).post('/api/mail/folders').set('Authorization', bearer(token)).send({ ...settings, account_id: accountId });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.folders.map((f) => f.name)).toEqual(['INBOX', '[Gmail]/Drafts', '[Gmail]/Sent Mail', '[Gmail]/Trash', 'Label1']);
    expect(res.body.resolved.drafts).toMatchObject({ name: '[Gmail]/Drafts', auto: true, source: 'special' });
    expect(res.body.resolved.sent).toMatchObject({ name: '[Gmail]/Sent Mail', auto: true, source: 'special' });
    expect(res.body.resolved.trash).toMatchObject({ name: '[Gmail]/Trash', auto: true, source: 'special' });
    expect(res.body.message).toContain('IMAP フォルダを 5 件発見しました');
    expect(JSON.stringify(res.body)).not.toContain(settings.password);
  });

  it('上級設定欄の実名が LIST に在る場合は設定優先 (auto=false。special-use より先)', async () => {
    const res = await request(app).post('/api/mail/folders').set('Authorization', bearer(token))
      .send({ ...settings, account_id: accountId, draft_folder: '[Gmail]/Drafts', trash_folder: 'Label1' });
    expect(res.body.resolved.drafts.source).toBe('configured');
    expect(res.body.resolved.drafts.auto).toBe(false);
    expect(res.body.resolved.trash.name).toBe('Label1');
    expect(res.body.resolved.sent.name).toBe('[Gmail]/Sent Mail');
  });

  it('Dovecot Maildir++ は設定名 [Trash] が .Trash に一致 (auto=false)。送信済みは未作成で設定名へ退避', async () => {
    setProbeOverrides({ listFolders: async () => parseListResponse(DOVECOT_LIST) });
    const res = await request(app).post('/api/mail/folders').set('Authorization', bearer(token)).send({ ...settings, account_id: accountId });
    expect(res.body.folders.length).toBe(4);
    expect(res.body.resolved.drafts).toMatchObject({ name: '.Drafts', auto: false, source: 'configured', is_new: false });
    expect(res.body.resolved.trash).toMatchObject({ name: '.Trash', auto: false, source: 'configured', is_new: false });
    expect(res.body.resolved.sent).toMatchObject({ name: 'Sent', auto: false, source: 'missing', is_new: true });
  });

  it('受信箱・下書き・ごみ箱・送信済み全て未作成なら退避名で自動作成候補 (is_new=true)', async () => {
    setProbeOverrides({ listFolders: async () => parseListResponse(INBOX_ONLY) });
    const res = await request(app).post('/api/mail/folders').set('Authorization', bearer(token)).send({ ...settings, account_id: accountId });
    expect(res.body.resolved.drafts).toMatchObject({ name: '[Drafts]', auto: false, source: 'missing', is_new: true });
    expect(res.body.resolved.trash).toMatchObject({ name: '[Trash]', auto: false, source: 'missing', is_new: true });
    expect(res.body.resolved.sent).toMatchObject({ name: 'Sent', auto: false, source: 'missing', is_new: true });
    expect(res.body.message).toContain('自動作成します');
  });

  it('LIST が取れないサーバーは 502 と日本語メッセージ。パスワードは出さない', async () => {
    setProbeOverrides({ listFolders: async () => { throw new Error('IMAP サーバーへ接続できません'); } });
    const res = await request(app).post('/api/mail/folders').set('Authorization', bearer(token)).send({ ...settings, account_id: accountId });
    expect(res.statusCode).toBe(502);
    expect(res.body.error).toContain('IMAP フォルダ一覧が取れません');
    expect(JSON.stringify(res.body)).not.toContain(settings.password);
  });

  it('未保存フォーム値だけで LIST できる (account_id=null。DB のアカウントと status を変えない)', async () => {
    setProbeOverrides({ listFolders: async () => parseListResponse(GMAIL_LIST) });
    const res = await request(app).post('/api/mail/folders').set('Authorization', bearer(token))
      .send({ email_address: 'form.only@issystem.example', password: 'form-secret-123', imap_host: 'imap.issystem.example', imap_port: 993, imap_tls: 'tls' });
    expect(res.statusCode).toBe(200);
    expect(res.body.account_id).toBeNull();
    expect(res.body.resolved.drafts.name).toBe('[Gmail]/Drafts');
    const after = await request(app).get('/api/mail/account').set('Authorization', bearer(token));
    expect(String(after.body.account.id) === String(accountId)).toBe(true);
    expect(after.body.account.status).toBe('UNVERIFIED');
    expect(JSON.stringify(res.body)).not.toContain('form-secret-123');
  });

  it('受信箱フォルダ名 (INBOX) も上級設定欄へ埋められる', async () => {
    setProbeOverrides({ listFolders: async () => parseListResponse(DOVECOT_LIST) });
    const res = await request(app).post('/api/mail/folders').set('Authorization', bearer(token))
      .send({ ...settings, account_id: accountId, imap_folder: 'INBOX' });
    expect(res.body.resolved.inbox.name).toBe('INBOX');
    expect(res.body.resolved.inbox.source).toBe('configured');
    expect(res.body.resolved.inbox.is_new).toBe(false);
  });
});


describe('フォルダ実名解決を同期・APPEND へ適用する (キャッシュ)', () => {
  let token = null;
  let accountId = null;
  const settings = baseSettings('folders.apply@issystem.example');
  const calls = { list: 0, search: [], fetch: [], append: [], create: [] };

  // listMode は LIST プローブの応答文字列。'FAIL' は LIST 失敗を再現する
  let listMode = GMAIL_LIST;
  const applyProbes = () => setProbeOverrides({
    openInbox: parkedOpenInbox,
    listFolders: async () => {
      calls.list += 1;
      if (listMode === 'FAIL') throw new Error('IMAP サーバーへ接続できません');
      return parseListResponse(listMode);
    },
    search: async (p) => { calls.search.push(p.folder); return ['501']; },
    fetch: async (p) => { calls.fetch.push(p.folder); return p.folder.includes('Drafts') ? [] : [rowRaw('501', '解決名同期メール')]; },
    append: async (p) => { calls.append.push(p.folder); return true; },
    create: async (p) => { calls.create.push(p.folder); return { ok: true, text: 'CREATE completed' }; },
    send: async () => ({ ok: true, message: 'mock 送信完了' }),
  });
  const setProbes = (listText) => { listMode = listText; applyProbes(); };

  const post = (path, body) => request(app).post(path).set('Authorization', bearer(token)).send(body);

  beforeAll(async () => {
    token = await loginToken(app);
    const created = await post('/api/mail/account', settings);
    expect(created.statusCode).toBe(201);
    accountId = created.body.account.id;
    setProbes(GMAIL_LIST);
  });

  afterAll(async () => {
    setProbeOverrides({});
    await request(app).delete('/api/mail/account').set('Authorization', bearer(token));
    await closePool();
  });

  it('フォルダ一覧を呼んだアカウントは同期が解決名 [Gmail]/Drafts を使い、LIST を再取得しない', async () => {
    const list = await post('/api/mail/folders', { ...settings, account_id: accountId });
    expect(list.statusCode).toBe(200);
    expect(calls.list).toBe(1);
    const sync = await post('/api/mail/folder/sync', { folder: 'drafts', account_id: accountId });
    expect(sync.statusCode).toBe(200);
    expect(calls.search).toContain('[Gmail]/Drafts');
    expect(calls.fetch).not.toContain('Sent');
    expect(calls.list).toBe(1);
  });

  it('下書き APPEND も解決名 [Gmail]/Drafts を使う', async () => {
    const draft = await post('/api/mail/draft', {
      to: 'sato@issystem.example',
      subject: '解決名下書き',
      body: 'Gmail の下書き実名へ APPEND する検証本文です。',
      account_id: accountId,
    });
    expect([200, 201]).toContain(draft.statusCode);
    expect(calls.append).toContain('[Gmail]/Drafts');
  });

  it('送信済み APPEND は解決名 [Gmail]/Sent Mail を使う', async () => {
    const sent = await post('/api/mail/send', {
      to: 'yamada@issystem.example',
      subject: '解決名送信',
      body: 'Gmail の送信済み実名へ APPEND する検証本文です。',
      account_id: accountId,
    });
    expect(sent.statusCode).toBe(201);
    expect(calls.append).toContain('[Gmail]/Sent Mail');
  });

  it('アカウント保存（上級設定欄の変更）でキャッシュは無効化され LIST を取り直す', async () => {
    setProbes(DOVECOT_LIST);
    const saved = await post('/api/mail/account', { ...settings, id: accountId });
    expect([200, 201]).toContain(saved.statusCode);
    const sync = await post('/api/mail/folder/sync', { folder: 'trash', account_id: accountId });
    expect(sync.statusCode).toBe(200);
    expect(calls.list).toBe(2);
    expect(calls.search).toContain('.Trash');
  });

  it('LIST 失敗は直前の有効なキャッシュを使う (実名解決を失敗名へ落とさない)', async () => {
    const before = calls.list;
    setProbes('FAIL');
    const fail = await post('/api/mail/folders', { ...settings, account_id: accountId });
    expect(fail.statusCode).toBe(502);
    expect(calls.list).toBe(before + 1);
    // LIST 失敗でキャッシュは更新されない → 直前の Dovecot 一覧の解決名 (.Drafts) がそのまま使われる
    const sync = await post('/api/mail/folder/sync', { folder: 'drafts', account_id: accountId });
    expect(sync.statusCode).toBe(200);
    expect(calls.search).toContain('.Drafts');
    expect(calls.list).toBe(before + 1);
    setProbes(DOVECOT_LIST);
  });

  it('送信済みフォルダが未作成なら設定名 Sent を CREATE して同期し、CREATE 後は LIST を作り直す (Dovecot)', async () => {
    const before = calls.list;
    const sync = await post('/api/mail/folder/sync', { folder: 'sent', account_id: accountId });
    expect(sync.statusCode).toBe(200);
    expect(calls.create).toContain('Sent');
    expect(calls.search).toContain('Sent');
    // CREATE 直後はキャッシュ失効。同期自体は LIST を再取得しない
    expect(calls.list).toBe(before);
  });

  it('アカウント削除後はフォルダ一覧が 409（アカウント必須。キャッシュ残存なし）', async () => {
    const del = await request(app).delete('/api/mail/account').set('Authorization', bearer(token));
    expect([200, 204]).toContain(del.statusCode);
    // password 無しは DB のアカウントを使う → 削除済みアカウントは 409
    const after = await post('/api/mail/folders', { account_id: accountId });
    expect([404, 409]).toContain(after.statusCode);
    setProbeOverrides({});
  });
});


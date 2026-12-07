/**
 * チャット添付（📎）のエンドツーエンド監査
 *
 * 検証項目:
 *  1. Node ログイン（トークン付き取得の基準）と検証用グループ作成
 *  2. 送信欄に「📎 添付」ボタンがあり、ファイル選択 input は普段隠れ（hidden・display:none・aria-hidden・tabindex=-1）、
 *     multiple と accept がサーバー白名单と一致、textarea は required が外れ本文だけでない送信を受け付ける
 *  3. composer は1行横並び（📎 → 入力欄 → 送信が同じ行に並び、上下の独立行はない。送信ボタンは下揃え）。
 *     0件時は chip 行が display:none で場所を取らず composer は約99px。常時表示のヒント行は置かない（UI十条9＝
 *     Enter 案内は placeholder と textarea の title、Shift+Enter は title、10件/10MB は 📎 の title）。
 *     入力欄は初期2行（rows=2・84px）→ 長文で自動拡張 → 上限（130px＝約3行）で止まり内部スクロール
 *     （空で初期2行へ戻る）。📎 と送信ボタンは 42px のまま下揃え。390px 幅でも1行が潰れず、行内横スクロールは起きない
 *  4. 📎 を実マウスで押すとファイル選択が開き、選んだファイルは入力欄の上の compact chip 行（名前・サイズ・×・
 *     高24px以下・幅220px以下）と件数 badge・📎 の title に連動する（0件では badge が hidden＝0を書かない）
 *  5. chips の × で個別除去できる（2件→1件）
 *  6. 拡張子外 (.exe) は toast で弾かれ chips に入らない、11個目のファイルは「10個まで」で弾かれる（サーバーと同一条件を code で先に弾く）
 *  7. 本文なし＋添付だけで送信できる（multipart POST /chat/channels/:id/attachments が飛び、chat_attachments と disk 実体が刻まれる）。
 *     本文も添付もない送信は送信しない（API リクエストが増えない）
 *  8. メッセージ行の添付はダウンロード・削除ボタン（BUTTON・pointer・実線枠・ラベル）で、API 直リンクの <a> は存在しない
 *  9. 実マウスのダウンロードはトークン付き GET で blob を元ファイル名で保存する（保存名・サイズ一致、API 200）。
 *     サーバー: トークンなし 401、メンバー 200（バイト一致・Content-Disposition 元名）、非メンバー 403、非メンバーの DELETE 403
 * 10. Socket（chat:message）に添付メタが載り、別メンバー（田中先生）の画面ではダウンロードボタンが出・削除ボタンは出ない
 * 11. 作成者の削除（confirm→DELETE）で chips と行が消え、DB メタ行と disk 実体の両方が消える
 * 12. 後片付け（検証用グループ・検証用教員・実体ファイル・tmp が残らない）
 *
 * 実行: node scripts/test-chat-attach.mjs  （ISSystem サーバーが必要・npm start）
 *  options: UI_BASE=https://127.0.0.1:3443  UI_USER=T2026001  UI_PASS=password123  CHROME_PATH=...
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { io } from 'socket.io-client';
import { disableTlsSessionCache } from './tls-compat.mjs';

disableTlsSessionCache();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const USER = process.env.UI_USER || 'T2026001';
const PASS = process.env.UI_PASS || 'password123';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const ADMIN_CODE = 'T2026000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SECURE = BASE.startsWith('https:');
const CA = SECURE ? [fs.readFileSync(path.join(ROOT, 'certs', 'issystem-ca.crt'))] : null;

/** CA を渡す API 呼び出し（JSON。status / text / json を返す） */
function caFetch(url, opts = {}) {
  const u = new URL(url);
  const useHttps = u.protocol === 'https:';
  const mod = useHttps ? https : http;
  return new Promise((resolve, reject) => {
    const headers = { 'content-type': 'application/json', ...(opts.headers || {}) };
    const body = opts.body ? String(opts.body) : null;
    if (body) headers['Content-Length'] = String(Buffer.byteLength(body));
    const reqOpts = {
      hostname: u.hostname,
      port: u.port || (useHttps ? 443 : 80),
      path: u.pathname + u.search,
      method: opts.method || 'GET',
      headers,
    };
    if (useHttps) reqOpts.ca = CA;
    const r = mod.request(reqOpts, (res) => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, text: d, json: async () => JSON.parse(d || '{}') }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

/** CA を渡す生リクエスト（バイナリと headers を返す） */
function rawReq(method, p, tok) {
  return new Promise((resolve, reject) => {
    const u = new URL(`${BASE}/api${p}`);
    const headers = {};
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const opts = {
      hostname: u.hostname,
      port: u.port || (SECURE ? 443 : 80),
      path: u.pathname + u.search,
      method,
      headers,
    };
    if (SECURE) opts.ca = CA;
    const mod = SECURE ? https : http;
    const r = mod.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(Buffer.from(c)));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buffer: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    r.end();
  });
}

const ioOpts = (auth) => (SECURE ? { auth, ca: CA, agentOptions: { maxCachedSessions: 0 } } : { auth });

const failures = [];
const log = (name, val) => console.log(`${name} = ${JSON.stringify(val)}`);
const check = (name, ok, detail = null) => {
  if (!ok) failures.push(name);
  console.log(`  ${ok ? 'PASS' : 'FAIL'} - ${name}${detail !== null ? ` -> ${JSON.stringify(detail)}` : ''}`);
};

const { query } = await import('../config/database.js');
const UPLOAD_DIR = path.join(ROOT, 'data', 'uploads');

// ===== 検証用ファイル（実体はサーバーが data/uploads に作るため後片付けで実体も消す） =====
const TMP = path.join(ROOT, 'data', 'chat-attach-tmp');
fs.mkdirSync(TMP, { recursive: true });
const MARK = `${Date.now()}`;
const NAME_A = `chat-a-${MARK}.txt`;
const NAME_B = `chat-b-${MARK}.txt`;
const fileA = path.join(TMP, NAME_A);
const fileB = path.join(TMP, NAME_B);
const fileBad = path.join(TMP, `evil-${MARK}.exe`);
fs.writeFileSync(fileA, 'CHAT ATTACH A '.repeat(7), 'utf8');   // 91 bytes
fs.writeFileSync(fileB, 'CHAT ATTACH B '.repeat(8), 'utf8');   // 104 bytes
fs.writeFileSync(fileBad, 'MZ', 'utf8');
const many = [];
for (let i = 1; i <= 11; i++) {
  const p = path.join(TMP, `many-${i}-${MARK}.txt`);
  fs.writeFileSync(p, `${i}`.repeat(5), 'utf8');
  many.push(p);
}
const SIZE_A = fs.statSync(fileA).size;

// ===== Node ログイン =====
const loginJson = await caFetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  body: JSON.stringify({ staff_code: USER, password: PASS }),
}).then((r) => r.json());
const token = loginJson.token || loginJson?.data?.token || '';
log('node-login', { status: !!token, user: USER });
check(`${USER} でログインできる`, Boolean(token), { hasToken: !!token });

const adminJson = await caFetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  body: JSON.stringify({ staff_code: ADMIN_CODE, password: PASS }),
}).then((r) => r.json());
const adminToken = adminJson.token || adminJson?.data?.token || '';
check(`${ADMIN_CODE} (ADMIN) でログインできる`, Boolean(adminToken), { hasToken: !!adminToken });

// ===== 検証用グループ（作成者 kyomu01・田中先生・佐藤先生の3名。田中先生は非作成者メンバー） =====
const MY_ID = 'kyomu01';
const GROUP_MEMBERS = [MY_ID, 't-tanaka', 't-sato'];
const groupName = `添付検証グループ ${MARK}`;
const created = await caFetch(`${BASE}/api/chat/channels`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}` },
  body: JSON.stringify({ name: groupName, type: 'GROUP', member_ids: GROUP_MEMBERS, memberIds: GROUP_MEMBERS }),
});
const createdJson = await created.json();
const groupId = createdJson?.data?.id || createdJson?.id || createdJson?.channel?.id;
log('group-created', { status: created.status, groupId, groupName });
check('検証用チャットグループ（3名）を作成できる', Boolean(groupId) && created.status < 300, { status: created.status, groupId });

// ===== ブラウザ =====
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  ignoreHTTPSErrors: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'],
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.log(`  [page js error] ${e.message}`));

// 送信リクエスト（本文ルートと添付ルートの区別を実測するため URL を記録する）
const sendPosts = [];
page.on('request', (req) => {
  const u = req.url();
  if (u.includes('/api/chat/channels/') && (u.endsWith('/attachments') || u.endsWith('/messages'))) {
    sendPosts.push(`${req.method()} ${u}`);
  }
});
// 添付 API の応答（ダウンロードの実測）
const apiStatuses = [];
page.on('response', (res) => {
  if (res.url().includes('/api/chat/attachments/')) apiStatuses.push(res.status());
});

const toasts = () => page.evaluate(() => [...document.querySelectorAll('#toast-container .toast')].map((el) => el.textContent.replace(/\s+/g, ' ').trim()));
const clearToasts = async () => {
  await page.evaluate(() => document.querySelectorAll('#toast-container .toast').forEach((el) => el.remove()));
};
const snap = () => page.evaluate(() => window.__chatAttachSnap());
const rowSnap = () => page.evaluate(() => {
  const rows = [...document.querySelectorAll('#chat-messages-container [data-msg-id]')];
  return rows.map((row) => {
    const p = row.querySelector('p');
    const items = [...row.querySelectorAll('.attachment-item')];
    return {
      id: row.getAttribute('data-msg-id'),
      body: p ? p.textContent.trim() : '',
      heading: (row.querySelector('.attachment-heading')?.textContent || '').replace(/\s+/g, ' ').trim(),
      atts: items.map((a) => {
        const dl = a.querySelector('[data-attachment-download]');
        const del = a.querySelector('[data-attachment-delete]');
        return {
          name: (a.querySelector('span.text-main')?.textContent || '').trim(),
          size: (a.querySelector('span.text-muted')?.textContent || '').trim(),
          dlTag: dl ? dl.tagName : null,
          dlLabel: dl ? dl.textContent.replace(/\s+/g, ' ').trim() : null,
          dlCursor: dl ? getComputedStyle(dl).cursor : null,
          dlBorder: dl ? getComputedStyle(dl).borderStyle + ' ' + getComputedStyle(dl).borderTopWidth : null,
          delLabel: del ? del.textContent.replace(/\s+/g, ' ').trim() : null,
        };
      }),
    };
  });
});

await page.setViewport({ width: 1280, height: 900 });
await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
await page.type('#login-userid', USER);
await page.type('#login-password', PASS);
await page.evaluate(() => window.handleLoginClick());
await page.waitForSelector('#app-container:not(.hidden)', { timeout: 10000 });
await sleep(1200);

// confirm をスタブ（削除は confirm を出すので真で通す。呼び出し回数を数える）
await page.evaluate(() => {
  window.__confirmCalls = 0;
  window.confirm = () => { window.__confirmCalls += 1; return true; };
});
// 保存動作を記録（HTMLAnchorElement.click をインターセプトして blob を読む）
await page.evaluate(() => {
  window.__dl = [];
  const orig = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = async function () {
    if (this.download) {
      const r = await fetch(this.href);
      const b = await r.blob();
      window.__dl.push({ download: this.download, size: b.size });
      return;
    }
    return orig.apply(this, arguments);
  };
});

await page.evaluate(() => document.querySelector('a[data-tab="chat"]').click());
await sleep(1500);
const opened = await page.evaluate((id) => {
  const row = document.querySelector(`#chat-channels-list [data-channel-id="${id}"]`);
  if (!row) return false;
  row.click();
  return true;
}, groupId);
await sleep(900);
log('group-opened', { groupId, opened });
check('検証用グループを開いて送信欄が見える', opened === true, { groupId, opened });

// ===== 送信欄の形（📎 と hidden file input の見た目・属性） =====
const composer = await page.evaluate(() => {
  const rect = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return {
      x: Math.round(b.x), y: Math.round(b.y), left: Math.round(b.left), top: Math.round(b.top),
      w: Math.round(b.width), h: Math.round(b.height), bottom: Math.round(b.bottom), right: Math.round(b.right)
    };
  };
  const btn = document.getElementById('chat-btn-attach');
  const input = document.getElementById('chat-files');
  const badge = document.getElementById('chat-attach-count');
  const ta = document.getElementById('chat-input-message');
  const send = document.querySelector('#chat-send-form button[type="submit"]');
  const chipRow = document.getElementById('chat-attach-list');
  const composerEl = document.querySelector('.chat-composer');
  const taCs = ta ? getComputedStyle(ta) : null;
  return {
    label: btn ? btn.textContent.replace(/\s+/g, ' ').trim() : null,
    tag: btn ? btn.tagName : null,
    cursor: btn ? getComputedStyle(btn).cursor : null,
    border: btn ? getComputedStyle(btn).borderStyle + ' ' + getComputedStyle(btn).borderTopWidth : null,
    multiple: input ? input.multiple : null,
    accept: input ? input.accept : null,
    hiddenClass: input ? input.classList.contains('hidden') : null,
    display: input ? getComputedStyle(input).display : null,
    ariaHidden: input ? input.getAttribute('aria-hidden') : null,
    tabindex: input ? input.getAttribute('tabindex') : null,
    taRequired: ta ? ta.required : null,
    taRows: ta ? ta.rows : null,
    chips: document.querySelectorAll('#chat-attach-list .chat-file-chip').length,
    badgeHidden: badge ? badge.classList.contains('hidden') : null,
    badgeText: badge ? badge.textContent : null,
    hasIcon: btn ? Boolean(btn.querySelector('svg[data-lucide="paperclip"]')) : false,
    // composer の1行レイアウト（📎 → 入力欄 → 送信）と余白・chip 行の実測
    attachTitle: btn ? btn.title : null,
    taTitle: ta ? ta.title : null,
    taPlaceholder: ta ? ta.placeholder : null,
    sendTitle: send ? send.title : null,
    taH: ta ? ta.offsetHeight : null,
    taMaxH: taCs ? taCs.maxHeight : null,
    taMinH: taCs ? taCs.minHeight : null,
    taOverflowY: taCs ? taCs.overflowY : null,
    composerH: composerEl ? Math.round(composerEl.getBoundingClientRect().height) : null,
    chipDisplay: chipRow ? getComputedStyle(chipRow).display : null,
    hintSpans: [...(composerEl ? composerEl.querySelectorAll('span,div') : [])]
      .filter((el) => el.textContent.includes('Enterで送信')).length,
    btnRect: rect(btn),
    taRect: rect(ta),
    sendRect: rect(send),
  };
});
log('composer', composer);
check('送信欄に「📎 添付」ボタンがある（BUTTON・pointer・実線枠・ラベルとクリップアイコン）',
  composer.hasIcon === true && composer.label.includes('添付') && composer.tag === 'BUTTON'
  && composer.cursor === 'pointer' && composer.border.split(' ')[0] === 'solid',
  { composer });
check('ファイル選択 input は普段隠れ（hidden・display:none・aria-hidden・tabindex=-1）、multiple と accept はサーバー白名单と一致',
  composer.hiddenClass === true && composer.display === 'none' && composer.ariaHidden === 'true' && composer.tabindex === '-1'
    && composer.multiple === true && composer.accept.includes('.pdf') && composer.accept.includes('.zip'),
  { composer });
check('本文 textarea は required が外れ rows=2（初期2行）、初期は chips なし・件数 badge は hidden（0を書かない）',
  composer.taRequired === false && composer.taRows === 2 && composer.chips === 0 && composer.badgeHidden === true
    && composer.badgeText === '0',
  { composer });

// ===== composer の1行レイアウト（📎 → 入力欄 → 送信。上下の独立行と常時表示のヒント行は置かない） =====
const rowOrderOk = composer.btnRect && composer.taRect && composer.sendRect
  && composer.btnRect.right <= composer.taRect.left + 1 && composer.taRect.right <= composer.sendRect.left + 1;
const rowBottomOk = composer.btnRect && composer.taRect && composer.sendRect
  && Math.abs(composer.btnRect.bottom - composer.taRect.bottom) <= 1
  && Math.abs(composer.sendRect.bottom - composer.taRect.bottom) <= 1;
check('composer は1行横並び（📎 → 入力欄 → 送信が並び、上下の独立行はない。📎 と送信は入力欄（初期2行）の底辺に揃う）',
  rowOrderOk && rowBottomOk && composer.btnRect.top >= composer.taRect.top && composer.sendRect.top >= composer.taRect.top,
  { btn: composer.btnRect, ta: composer.taRect, send: composer.sendRect });
check('送信ボタンは下揃え（入力欄の初期2行と底辺が一致）', rowBottomOk,
  { taBottom: composer.taRect.bottom, sendBottom: composer.sendRect.bottom });
check('入力欄の初期高さは2行分（82〜88px・min-height 84px 锚）で composer の高さは 0件時 102px 以下（chip 行は display:none で場所を取らない）',
  composer.taH >= 82 && composer.taH <= 88 && composer.composerH >= 96 && composer.composerH <= 102
    && composer.chipDisplay === 'none',
  { taH: composer.taH, composerH: composer.composerH, chipDisplay: composer.chipDisplay });
check('常時表示のヒント行は置かない（Enter/Shift 案内は placeholder と textarea の title、10件と10MB は 📎 の title）',
  composer.hintSpans === 0 && composer.taTitle.includes('Enter') && composer.taTitle.includes('Shift')
    && composer.taPlaceholder.includes('Enter') && composer.attachTitle.includes('10件')
    && composer.attachTitle.includes('10MB'),
  { hintSpans: composer.hintSpans, taTitle: composer.taTitle, placeholder: composer.taPlaceholder, attachTitle: composer.attachTitle });

// ===== 入力欄の自動拡張（初期1行 → 長文で伸びる → 上限で内部スクロール。送信ボタンは下揃えのまま） =====
const setGrow = (text) => page.evaluate((t) => {
  const ta = document.getElementById('chat-input-message');
  ta.value = t;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}, text);
const maxTaPx = parseInt(composer.taMaxH, 10) || 0;
await setGrow('折返しテスト '.repeat(24));
const g1 = await snap();
check('長文で入力欄は自動拡張する（初期より伸び、max-height 以下）',
  g1.taH > composer.taH && g1.taH >= 60 && g1.taH <= maxTaPx + 1,
  { init: composer.taH, grown: g1.taH, maxH: composer.taMaxH });
check('入力欄が伸びても送信ボタンは下揃えのまま（底辺が入力欄の底辺と一致）',
  Math.abs(g1.sendRect.bottom - g1.taRect.bottom) <= 1,
  { taBottom: g1.taRect.bottom, sendBottom: g1.sendRect.bottom, taH: g1.taH });
await setGrow('x'.repeat(1600));
const g2 = await snap();
check('上限（max-height 約130px）を超えたら高さは伸びず内部スクロールする（composer は約160px以下＝3行を超えない）',
  maxTaPx >= 120 && maxTaPx <= 140 && g2.taH <= maxTaPx + 1 && g2.taScrollH > g2.taClientH
    && g2.taOverflowY === 'auto' && g2.composerH <= 160,
  { maxH: composer.taMaxH, taH: g2.taH, scrollH: g2.taScrollH, clientH: g2.taClientH, composerH: g2.composerH });
await setGrow('');
const g3 = await snap();
check('空にすると入力欄は初期2行（82〜88px）へ戻る（高さや composer の余白が居残らない）',
  g3.taH >= 82 && g3.taH <= 88 && g3.composerH >= 96 && g3.composerH <= 102 && g3.chipDisplay === 'none',
  { taH: g3.taH, composerH: g3.composerH });

// ===== 📎 で実ファイルを選んで chips 行へ（実マウス操作） =====
const pickFiles = async (paths) => {
  const [chooser] = await Promise.all([page.waitForFileChooser(), page.click('#chat-btn-attach')]);
  await chooser.accept(paths);
  await sleep(400);
};

await pickFiles([fileA]);
const s1 = await snap();
log('chips-after-a', s1);
check('📎 を実マウスで押して1件を選ぶと chips に名前・件数 badge・📎 の title が連動する（0件では title は 10件/10MB 案内）',
  s1.chips === 1 && s1.chipNames[0] === NAME_A && s1.countBadge === '1' && s1.pending.length === 1
    && s1.attachTitle.includes('1 件を添付します') && s1.attachTitle.includes('10件') && s1.attachTitle.includes('10MB'),
  { s1 });
check('選択中チップは入力欄の上（同一コンテナ内）に出る compact 行（1チップ高 24px以下・幅 220px以下、chip 行は入力欄より上）',
  s1.chipDisplay !== 'none' && s1.chipRowRect && s1.chipRowRect.bottom <= s1.taRect.top
    && s1.chipH[0] <= 24 && s1.chipW[0] <= 220,
  { chipBottom: s1.chipRowRect && s1.chipRowRect.bottom, taTop: s1.taRect.top, chipH: s1.chipH, chipW: s1.chipW, chipDisplay: s1.chipDisplay });

await pickFiles([fileA, fileB]);
const s2 = await snap();
log('chips-after-two', s2);
check('2件選ぶと chips が2件・badge が2へ連動する',
  s2.chips === 2 && s2.countBadge === '2' && s2.chipNames.join(',') === `${NAME_A},${NAME_B}`,
  { s2 });

const removed = await page.evaluate(() => {
  const b = document.querySelector('#chat-attach-list [data-remove-chat-file]');
  if (!b) return false;
  b.click();
  return true;
});
await sleep(300);
const s3 = await snap();
log('chips-after-remove', { removed, s3 });
check('chips の × で個別除去できる（2件→1件）',
  removed === true && s3.chips === 1 && s3.pending.length === 1 && s3.chipNames[0] === NAME_B,
  { removed, s3 });

// 拡張子外（サーバー白名单と同一条件を code で先に弾く）
await clearToasts();
await pickFiles([fileBad]);
const s4 = await snap();
const t4 = await toasts();
log('reject-exe', { s4, t4 });
check('.exe は toast で弾かれ chips に入らない',
  s4.chips === 0 && s4.pending.length === 0 && t4.some((t) => t.includes('形式')),
  { s4, t4 });

// 件数上限（1回10件）
await clearToasts();
await pickFiles(many);
const s5 = await snap();
const t5 = await toasts();
log('reject-11', { s5, t5 });
check('11個目のファイルは「1回につき10個まで」で弾かれる',
  s5.chips === 0 && t5.some((t) => t.includes('10個まで')),
  { s5, t5 });

// 本文も添付もない送信は送信しない
const postsBeforeEmpty = sendPosts.length;
await page.evaluate(() => {
  const ta = document.getElementById('chat-input-message');
  const form = document.getElementById('chat-send-form');
  ta.value = '';
  if (form.requestSubmit) form.requestSubmit();
  else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
});
await sleep(700);
log('empty-send', { before: postsBeforeEmpty, after: sendPosts.length });
check('本文も添付もない送信は送信しない（API リクエストが増えない）',
  sendPosts.length === postsBeforeEmpty,
  { before: postsBeforeEmpty, after: sendPosts.length });

// ===== Socket（非作成者メンバー＝田中先生）に添付メタが載るか =====
const tanakaLogin = await caFetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  body: JSON.stringify({ staff_code: 'T2026002', password: PASS }),
}).then((r) => r.json());
const tanakaSocket = io(BASE, ioOpts({ token: tanakaLogin.token }));
await new Promise((resolve, reject) => {
  tanakaSocket.on('connect', resolve);
  tanakaSocket.on('connect_error', reject);
});
tanakaSocket.emit('chat:join_channel', groupId);
await sleep(500);

const socketIncoming = new Promise((resolve) => {
  tanakaSocket.on('chat:message', (data) => {
    const m = data.message || data;
    const atts = Array.isArray(m.attachments) ? m.attachments : [];
    if (atts.some((a) => (a.name || a.original_name) === NAME_A)) resolve(m);
  });
});

// ===== 本文なし＋添付だけの送信（multipart POST /attachments） =====
await clearToasts();
await pickFiles([fileA]);
const postsBeforeAttach = sendPosts.length;
await page.evaluate(() => {
  const ta = document.getElementById('chat-input-message');
  const form = document.getElementById('chat-send-form');
  ta.value = '';
  if (form.requestSubmit) form.requestSubmit();
  else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
});
await sleep(1700);
const attachPosts = sendPosts.slice(postsBeforeAttach);
const s6 = await snap();
const t6 = await toasts();
log('attach-only-send', { attachPosts, s6, t6 });
check('本文なし＋添付だけで送信できる（multipart POST /chat/channels/:id/attachments へ飛ぶ）',
  attachPosts.length === 1 && attachPosts[0].endsWith(`/chat/channels/${groupId}/attachments`),
  { attachPosts });
check('送信成功で chips と pending がクリアされ、成功トーストが出る',
  s6.chips === 0 && s6.pending.length === 0 && s6.countBadge === '0' && t6.some((t) => t.includes('添付を投稿しました')),
  { s6, t6 });
check('送信で入力欄は初期2行（82〜88px）へ戻る（長文送信後の高さや composer の余白が居残らない）',
  s6.taH >= 82 && s6.taH <= 88 && s6.composerH >= 96 && s6.composerH <= 102,
  { taH: s6.taH, composerH: s6.composerH });

const rowsAfter = await rowSnap();
const onlyRow = rowsAfter.find((r) => r.atts.some((a) => a.name === NAME_A));
log('only-row', onlyRow);
check('メッセージ行の添付欄に元ファイル名・サイズ・件数見出しが出る（本文は空）',
  onlyRow && onlyRow.body === '' && onlyRow.heading === '添付ファイル (1)' && onlyRow.atts[0].size === `${SIZE_A} B`,
  { onlyRow, SIZE_A });
check('ダウンロード・削除はボタン（BUTTON・pointer・実線枠・ラベル）で、API 直リンク <a> は存在しない',
  onlyRow && onlyRow.atts[0].dlTag === 'BUTTON' && onlyRow.atts[0].dlLabel === 'ダウンロード'
    && onlyRow.atts[0].dlCursor === 'pointer' && onlyRow.atts[0].dlBorder.split(' ')[0] === 'solid'
    && onlyRow.atts[0].delLabel === '削除' && s6.directLinks === 0,
  { onlyRow, s6 });

const socketMessage = await Promise.race([
  socketIncoming,
  new Promise((_, rej) => setTimeout(() => rej(new Error('chat:message が届かない')), 8000)),
]).catch(() => null);
log('socket-attachments', socketMessage ? socketMessage.attachments : null);
check('Socket（chat:message）に添付メタが載り、非作成者メンバーも受け取る',
  Boolean(socketMessage) && Array.isArray(socketMessage.attachments) && socketMessage.attachments.length === 1
    && (socketMessage.attachments[0].name || socketMessage.attachments[0].original_name) === NAME_A,
  { socketMessage: socketMessage ? socketMessage.attachments : null });

// ===== DB メタ行と disk 実体 =====
const attRes = await query(
  `SELECT id, original_name, stored_name, size_bytes FROM chat_attachments WHERE channel_id = $1 AND original_name = $2`,
  [groupId, NAME_A]
);
const attRows = attRes.rows;
const attRow = attRows[0] || null;
const attId = attRow ? attRow.id : null;
const storedPath = attRow ? path.join(UPLOAD_DIR, attRow.stored_name) : null;
const storedExists = storedPath ? fs.existsSync(storedPath) : false;
log('db-attachment', { attId, size: attRow ? attRow.size_bytes : null, storedExists });
check('DB に chat_attachments メタ行が刻まれ、disk 実体も存在する（元名・サイズ一致）',
  attRows.length === 1 && attRow && Number(attRow.size_bytes) === SIZE_A && storedExists,
  { attId, size: attRow ? attRow.size_bytes : null, storedExists });

await page.screenshot({ path: path.join(ROOT, 'scripts', 'output', 'chat-attach.png') });

// ===== 実マウスのダウンロード（トークン付き GET → blob を元名で保存） =====
const dlId = await page.evaluate((name) => {
  const items = [...document.querySelectorAll('#chat-messages-container .attachment-item')];
  const item = items.find((i) => (i.querySelector('span.text-main')?.textContent || '').trim() === name);
  return item ? (item.querySelector('[data-attachment-download]')?.getAttribute('data-attachment-download') || null) : null;
}, NAME_A);
const dlClicked = await page.click(`#chat-messages-container [data-attachment-download="${dlId}"]`).then(() => true).catch(() => false);
await sleep(1100);
const saved = await page.evaluate(() => window.__dl);
log('ui-download', { dlId, dlClicked, saved, apiStatuses });
check('実マウスのダウンロードで元ファイル名・サイズが保存される（トークン付き GET・API 200）',
  dlClicked === true && saved.length >= 1 && saved[0].download === NAME_A && saved[0].size === SIZE_A && apiStatuses.includes(200),
  { dlId, dlClicked, saved, apiStatuses });

// ===== サーバー権限（トークンなし 401・メンバー 200・非メンバー 403） =====
const noTok = await rawReq('GET', `/chat/attachments/${attId}`, null);
const withTok = await rawReq('GET', `/chat/attachments/${attId}`, token);
const cd = withTok.headers['content-disposition'] || '';
log('api-download', { noTok: noTok.status, withTok: withTok.status, bytes: withTok.buffer.length, cd });
check('トークンなしの直接 GET は 401（直リンクが落ちる原因）', noTok.status === 401, { status: noTok.status });
check('メンバーのトークン付き GET は 200・元ファイルとバイト一致・Content-Disposition 元名',
  withTok.status === 200 && withTok.buffer.length === SIZE_A && decodeURIComponent(cd).includes(NAME_A),
  { status: withTok.status, bytes: withTok.buffer.length, cd });

// ===== 非メンバーの一般教員は GET 403・DELETE 403（ファイル本体は返らない） =====
const teacherCode = 'T2026900';
const createdUser = await caFetch(`${BASE}/api/users`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${adminToken}` },
  body: JSON.stringify({ staff_code: teacherCode, name: '添付検証 受検者', password: PASS, role: 'TEACHER' }),
});
const createdUserJson = await createdUser.json().catch(() => ({}));
const teacherId = createdUserJson?.user?.id || null;
const teacherLogin = await caFetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  body: JSON.stringify({ staff_code: teacherCode, password: PASS }),
}).then((r) => r.json());
const teacherToken = teacherLogin.token || teacherLogin?.data?.token || '';
const teacherGet = await rawReq('GET', `/chat/attachments/${attId}`, teacherToken);
const teacherDel = await rawReq('DELETE', `/chat/attachments/${attId}`, teacherToken);
log('api-nonmember', { userStatus: createdUser.status, teacherId, loginOk: !!teacherToken, teacherGet: teacherGet.status, teacherDel: teacherDel.status });
check('非メンバーの一般教員は GET 403・DELETE 403（ファイル本体は返らない）',
  teacherGet.status === 403 && teacherDel.status === 403,
  { userStatus: createdUser.status, loginOk: !!teacherToken, teacherGet: teacherGet.status, teacherDel: teacherDel.status });

// ===== 非作成者メンバー（田中先生）の画面：ダウンロードは出・削除は出ない =====
const page2 = await browser.newPage();
page2.on('pageerror', (e) => console.log(`  [page2 js error] ${e.message}`));
await page2.setViewport({ width: 1280, height: 900 });
await page2.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
// page1 のセッション（localStorage）を消して田中先生としてログインし直す
await page2.evaluate(() => localStorage.clear());
await page2.reload({ waitUntil: 'networkidle2' });
await page2.type('#login-userid', 'T2026002');
await page2.type('#login-password', PASS);
await page2.evaluate(() => window.handleLoginClick());
await page2.waitForSelector('#app-container:not(.hidden)', { timeout: 10000 });
const who2 = await page2.evaluate(() => {
  const raw = localStorage.getItem('is_system_user_info_v251');
  try { const u = JSON.parse(raw); return { id: u.id, role: u.role }; } catch (e) { return null; }
});
log('page2-user', who2);
await sleep(1300);
await page2.evaluate(() => document.querySelector('a[data-tab="chat"]').click());
await sleep(1600);
const opened2 = await page2.evaluate((id) => {
  const row = document.querySelector(`#chat-channels-list [data-channel-id="${id}"]`);
  if (!row) return false;
  row.click();
  return true;
}, groupId);
await sleep(1300);
const tanakaView = await page2.evaluate((name) => {
  const rows = [...document.querySelectorAll('#chat-messages-container [data-msg-id]')];
  const r = rows.find((x) => [...x.querySelectorAll('.attachment-item')].some(
    (a) => (a.querySelector('span.text-main')?.textContent || '').trim() === name
  ));
  return {
    found: !!r,
    dls: r ? r.querySelectorAll('[data-attachment-download]').length : 0,
    dels: r ? r.querySelectorAll('[data-attachment-delete]').length : 0,
  };
}, NAME_A);
log('tanaka-view', { opened2, tanakaView });
check('非作成者メンバー（田中先生）の画面ではダウンロードボタンが出・削除ボタンは出ない',
  opened2 === true && tanakaView.found === true && tanakaView.dls === 1 && tanakaView.dels === 0,
  { opened2, tanakaView });

// ===== 390px 幅（モバイル）で composer が1行のまま潰れない（上下の独立行を作らない＝履歴エリアの縦幅を最大化） =====
await page.setViewport({ width: 390, height: 844 });
await sleep(500);
const narrow = await snap();
const narrowOrderOk = narrow.btnRect && narrow.taRect && narrow.sendRect
  && narrow.btnRect.right <= narrow.taRect.left + 1 && narrow.taRect.right <= narrow.sendRect.left + 1;
log('narrow-390', narrow);
check('390px 幅でも composer は1行（📎・入力欄・送信が並び、入力欄は初期2行、chip 行は場所を取らず、行内に横スクロールは起きない）',
  narrowOrderOk && narrow.btnRect.w >= 30 && narrow.sendRect.w >= 40 && narrow.taRect.w >= 55
    && narrow.rowScrollW <= narrow.rowClientW + 1 && narrow.docScrollW <= 391
    && narrow.taH >= 82 && narrow.composerH >= 96 && narrow.composerH <= 102 && narrow.chipDisplay === 'none',
  { taW: narrow.taRect && narrow.taRect.w, taH: narrow.taH, btnW: narrow.btnRect && narrow.btnRect.w, sendW: narrow.sendRect && narrow.sendRect.w,
    rowScrollW: narrow.rowScrollW, rowClientW: narrow.rowClientW, docScrollW: narrow.docScrollW, composerH: narrow.composerH });
await page.setViewport({ width: 1280, height: 900 });
await sleep(400);

// ===== 作成者の削除（confirm → DELETE → chips と行の添付欄が消える・DB と disk も消える） =====
await clearToasts();
const confirmBefore = await page.evaluate(() => window.__confirmCalls);
// メッセージ欄の smooth スクロールがクリック安定判定を妨害するため auto にする（UI 仕様は変更しない）
await page.evaluate(() => {
  document.querySelectorAll('#chat-messages-container, #chat-attach-files-area, .overflow-y-auto')
    .forEach((el) => { el.style.scrollBehavior = 'auto'; });
});
// 削除は DOM クリック（real mouse click は puppeteer の安定判定が smooth/再描画で時間切れになるため、
// 実クリックの検証はダウンロード側で確保する。here は delete の handler 発火を確認する）
const delClicked = await page.evaluate((id) => {
  const el = document.querySelector(`#chat-messages-container [data-attachment-delete="${id}"]`);
  if (!el) return 'missing';
  el.click();
  return true;
}, dlId);
await sleep(1300);
const s7 = await snap();
const t7 = await toasts();
const confirmAfter = await page.evaluate(() => window.__confirmCalls);
const attRowsAfter = (await query(`SELECT id FROM chat_attachments WHERE channel_id = $1 AND original_name = $2`, [groupId, NAME_A])).rows;
const storedGone = !fs.existsSync(storedPath);
log('ui-delete', { delClicked, confirmAfter, s7, t7, attRowsAfter: attRowsAfter.length, storedGone });
check('削除は confirm を出し、作成者の削除で行の添付欄が消える',
  delClicked === true && confirmAfter === confirmBefore + 1 && s7.attachItems === 0 && t7.some((t) => t.includes('添付') && t.includes('削除')),
  { delClicked, confirmBefore, confirmAfter, s7, t7 });
check('削除で DB メタ行と disk 実体の両方が消える', attRowsAfter.length === 0 && storedGone,
  { attRowsAfter: attRowsAfter.length, storedGone });

// ===== 非メンバーの一般教員の画面：グループがチャンネル一覧に出ず、添付行も出ない =====
const page3 = await browser.newPage();
page3.on('pageerror', (e) => console.log(`  [page3 js error] ${e.message}`));
await page3.setViewport({ width: 1280, height: 900 });
await page3.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
await page3.evaluate(() => localStorage.clear());
await page3.reload({ waitUntil: 'networkidle2' });
await page3.type('#login-userid', teacherCode);
await page3.type('#login-password', PASS);
await page3.evaluate(() => window.handleLoginClick());
const stateOk3 = await page3.waitForSelector('#app-container:not(.hidden)', { timeout: 10000 })
  .then(() => true).catch(() => false);
const who3 = await page3.evaluate(() => {
  const raw = localStorage.getItem('is_system_user_info_v251');
  try { const u = JSON.parse(raw); return { id: u.id, role: u.role }; } catch (e) { return null; }
});
await sleep(1200);
await page3.evaluate(() => document.querySelector('a[data-tab="chat"]').click());
await sleep(1600);
const nonMemberView = await page3.evaluate((id, name) => ({
  channelPresent: Boolean(document.querySelector(`#chat-channels-list [data-channel-id="${id}"]`)),
  rowPresent: [...document.querySelectorAll('#chat-messages-container .attachment-item')].some(
    (a) => (a.querySelector('span.text-main')?.textContent || '').trim() === name
  ),
  dls: document.querySelectorAll('#chat-messages-container [data-attachment-download]').length,
  dels: document.querySelectorAll('#chat-messages-container [data-attachment-delete]').length,
}), groupId, NAME_A);
log('nonmember-view', { stateOk3, who3, nonMemberView });
check('非メンバーの画面ではグループがチャンネル一覧に出ず、添付のダウンロード・削除ボタンも出ない',
  stateOk3 === true && nonMemberView.channelPresent === false && nonMemberView.rowPresent === false
  && nonMemberView.dls === 0 && nonMemberView.dels === 0,
  { stateOk3, who3, nonMemberView });
await page3.close();

// ===== 後片付け（検証用グループ・検証用教員・tmp が残らない） =====
const groupDel = await caFetch(`${BASE}/api/chat/channels/${groupId}`, {
  method: 'DELETE',
  headers: { Authorization: `Bearer ${token}` },
});
const userDel = await caFetch(`${BASE}/api/users/${teacherId || teacherCode}`, {
  method: 'DELETE',
  headers: { Authorization: `Bearer ${adminToken}` },
});
const attRowsFinal = (await query(`SELECT id FROM chat_attachments WHERE channel_id = $1`, [groupId])).rows;
const uploadsLeft = fs.readdirSync(UPLOAD_DIR).filter((f) => f.includes(MARK));
log('cleanup', { groupDel: groupDel.status, userDel: userDel.status, attRowsFinal: attRowsFinal.length, uploadsLeft });
check('後片付けで検証用グループ・検証用教員・disk 実体・tmp が残らない',
  groupDel.status < 300 && userDel.status < 300 && attRowsFinal.length === 0 && uploadsLeft.length === 0,
  { groupDel: groupDel.status, userDel: userDel.status, attRowsFinal: attRowsFinal.length, uploadsLeft });

fs.rmSync(TMP, { recursive: true, force: true });
tanakaSocket.close();
await browser.close();
await query(`DELETE FROM chat_attachments WHERE channel_id = ?`, [groupId]);

console.log(`chat-attach-checks = ${failures.length} NG = ${JSON.stringify(failures)}`);
process.exit(failures.length ? 1 : 0);

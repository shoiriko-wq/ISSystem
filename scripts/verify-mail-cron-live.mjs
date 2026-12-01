/**
 * ライブ検証（一時スクリプト）: ログイン直後の prime（`UID SEARCH ALL` の最新ページ）と IMAP IDLE の EXISTS 増長
 *  -> WSS mail:new_messages -> 無再描画更新
 *  1. 127.0.0.1:1143 に IMAP モックを立てる（IDLE を実 protocol で答える。1通目で prime、6秒後に2通目の `* 2 EXISTS`）
 *  2. 検証用アカウント行を DB へ直接挿入（imap_host=127.0.0.1:1143 / tls none）
 *  3. ブラウザでログイン -> メールタブ -> 一覧コンテナとタブ面へノードマーカー（prime 後の件数を実測）
 *  4. prime 通知（prime:true）と IDLE 新着通知（150秒内）を待ち、WSS 受信・一覧カード差し替え・ノード不変・
 *     件数表示・未読バッジ・トーストと DB 受信2件（uid1 既読 / uid2 未読）を実測
 */
import fs from 'node:fs';
import net from 'node:net';
import puppeteer from 'puppeteer-core';
import { query } from '../config/database.js';
import mailModel from '../src/models/mail.model.js';

const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const USER = process.env.UI_USER || 'T2026001';
const PASS = process.env.UI_PASS || 'password123';
const USER_ID = 'kyomu01';
const ACCOUNT_ID = 'acct-live-cron';
const MOCK_PORT = 1143;
const FIRST_SUBJECT = 'Cron-live-verify mail no.1';
const SECOND_SUBJECT = 'Cron-live-verify mail no.2';

const results = [];
function check(name, ok, detail = null) {
  results.push({ name, ok });
  console.log(`  ${ok ? 'PASS' : 'FAIL'} - ${name}${detail !== null ? ` -> ${JSON.stringify(detail)}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Application/msedge.exe',
  ];
  for (const p of candidates) if (p && fs.existsSync(p)) return p;
  throw new Error('Chrome/Chromium が見つかりません。CHROME_PATH を指定してください。');
}

function rawMsg(n, subject) {
  return [
    'From: Taro Yamada <cron-sender@issystem.example>',
    'To: cron-test@issystem.example',
    `Subject: ${subject}`,
    `Date: Mon, 13 Nov 2026 10:0${n}:00 +0900`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 7bit',
    '',
    `ISSystem live prime/IDLE verification mail no.${n}.`,
  ].join('\r\n') + '\r\n';
}

// ---- IMAP モック (IDLE を実 protocol で答え、prime と EXISTS 増長を検証する) ----
const BS = '("TEXT" "PLAIN" (("CHARSET" "UTF-8")) NIL NIL "us-ascii" "7bit" 240)';
function envSexp(n, subject) {
  const date = JSON.stringify(`Mon, 13 Nov 2026 10:0${n}:00 +0900`);
  const subj = JSON.stringify(subject);
  return `(${date} ${subj} (("Taro Yamada" NIL "cron-sender" "issystem.example")) ((NIL NIL "cron-test" "issystem.example")) NIL NIL NIL NIL "<cron-live-${n}@issystem.example>")`;
}
const msgs = [{ uid: 1, raw: rawMsg(1, FIRST_SUBJECT), flags: '\\Seen', env: envSexp(1, FIRST_SUBJECT) }];
let searches = 0;
let fetches = 0;
let appended = false;

/** UID SET ("1:*", "ALL", "2,3", "4:*") をモックの UID 集合へ解決する */
function uidsForSet(set) {
  const out = new Set();
  for (const part of String(set).split(',')) {
    const p = part.trim();
    if (/^ALL$/i.test(p) || p === '*') {
      for (const m of msgs) out.add(m.uid);
    } else if (p.includes(':')) {
      const [a, b] = p.split(':');
      const lo = a === '*' ? 1 : Number(a);
      const hi = b === '*' ? Infinity : Number(b);
      for (const m of msgs) if (m.uid >= lo && m.uid <= hi) out.add(m.uid);
    } else out.add(Number(p));
  }
  return [...out].filter((u) => msgs.some((m) => m.uid === u)).sort((x, y) => x - y);
}

const server = net.createServer((sock) => {
  let buf = '';
  let idleTag = null;
  sock.write('* OK [CAPABILITY IMAP4rev1 LITERAL+ IDLE] mock IMAP server\r\n');
  sock.on('data', (chunk) => {
    buf += chunk.toString('latin1');
    let idx;
    while ((idx = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      if (line.toUpperCase() === 'DONE') {
        sock.write(`${idleTag ?? 'a0'} OK IDLE Completed\r\n`);
        continue;
      }
      const sp = line.indexOf(' ');
      if (sp < 0) continue;
      const tag = line.slice(0, sp);
      const rest = line.slice(sp + 1);
      const upper = rest.toUpperCase();
      if (upper.startsWith('LOGIN')) {
        sock.write(`${tag} OK LOGIN completed\r\n`);
      } else if (upper.startsWith('SELECT')) {
        sock.write(`* ${msgs.length} EXISTS\r\n* ${msgs.length} RECENT\r\n`);
        sock.write(`* OK [UIDNEXT ${msgs.length + 1}] Predicted next UID\r\n* FLAGS (\\Seen)\r\n`);
        sock.write(`${tag} OK [READ-ONLY] SELECT completed\r\n`);
      } else if (upper.startsWith('IDLE')) {
        idleTag = tag;
        sock.write('+ OK idling\r\n');
        if (!appended) {
          // ログイン直後の prime（最新1ページ）を先に通し、6秒後に新着の EXISTS 増長を出す
          appended = true;
          setTimeout(() => {
            msgs.push({ uid: 2, raw: rawMsg(2, SECOND_SUBJECT), flags: '', env: envSexp(2, SECOND_SUBJECT) });
            sock.write('* 2 EXISTS\r\n');
          }, 6000);
        }
      } else if (upper.startsWith('UID SEARCH')) {
        searches += 1;
        const cond = rest.slice('UID SEARCH'.length).trim();
        let list = msgs.map((m) => m.uid);
        if (/UNSEEN/i.test(cond)) list = msgs.filter((m) => !m.flags.includes('\\Seen')).map((m) => m.uid);
        const range = /(\d+):\*/.exec(cond);
        if (range) list = list.filter((u) => u >= Number(range[1]));
        sock.write(`* SEARCH${list.length ? ' ' + list.join(' ') : ''}\r\n${tag} OK SEARCH completed\r\n`);
      } else if (upper.startsWith('UID FETCH')) {
        fetches += 1;
        const after = rest.slice('UID FETCH'.length).trim();
        const setPart = after.split(' ')[0];
        const items = after.slice(setPart.length);
        for (const uid of uidsForSet(setPart)) {
          const m = msgs.find((x) => x.uid === uid);
          if (!m) continue;
          if (/ENVELOPE/i.test(items) || /BODYSTRUCTURE/i.test(items)) {
            sock.write(`* ${uid} FETCH (UID ${uid} FLAGS (${m.flags}) ENVELOPE ${m.env} BODYSTRUCTURE ${BS})\r\n`);
          } else {
            const bytes = Buffer.from(m.raw, 'latin1');
            sock.write(`* ${uid} FETCH (UID ${uid} FLAGS (${m.flags}) INTERNALDATE "13-Nov-2026 10:0${uid}:00 +0900" BODY[] {${bytes.length}}\r\n`);
            sock.write(bytes);
            sock.write(')\r\n');
          }
        }
        sock.write(`${tag} OK FETCH completed\r\n`);
      } else if (upper === 'LOGOUT') {
        sock.write(`* BYE IMAP4rev1 Server logging out\r\n${tag} OK LOGOUT completed\r\n`);
        sock.end();
      } else {
        sock.write(`${tag} OK completed\r\n`);
      }
    }
  });
  sock.on('error', () => sock.destroy());
});

server.listen(MOCK_PORT, '127.0.0.1');

// ---- 検証用アカウントを DB へ挿入 (前回の残骸を掃除して再実行可能に) ----
await query('DELETE FROM mail_messages WHERE account_id = $1', [ACCOUNT_ID]);
await query('DELETE FROM mail_accounts WHERE id = $1', [ACCOUNT_ID]);
const enc = mailModel.encryptPassword('live-cron-secret');
await query(
  `INSERT INTO mail_accounts (id, user_id, email_address, password_enc, imap_host, imap_port, imap_tls, imap_folder, smtp_host, smtp_port, smtp_tls, status, updated_at)
   VALUES ($1,$2,$3,$4,'127.0.0.1',${MOCK_PORT},'none','INBOX','127.0.0.1',${MOCK_PORT},'none','VERIFIED', NOW())`,
  [ACCOUNT_ID, USER_ID, 'cron-live@issystem.example', enc],
);

// ---- 自前起動したサーバー (cron 込み。稼働中 nodemon を止めて 3443 を占有) ----
const serverModule = await import('../src/server.js'); // 自己起動（startServer は export されていない）
await new Promise((r) => setTimeout(r, 2500));

const browser = await puppeteer.launch({

  executablePath: findChrome(), headless: 'new', ignoreHTTPSErrors: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });

try {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
  await page.type('#login-userid', USER);
  await page.type('#login-password', PASS);
  await page.evaluate(() => window.handleLoginClick());

  // prime はログイン直後の接続で走るため、アプリ描画を待たずに WSS ハンドラを貼り付け始める（socket が現れるまで poll）
  const attachedPromise = page.evaluate(async () => {
    window.__mailEvents = [];
    const mod = await import('/js/socket.js');
    for (let i = 0; i < 150; i += 1) {
      const s = mod.socketClient.socket;
      if (s) {
        s.on('mail:new_messages', (p) => window.__mailEvents.push(p));
        return { attached: true, connected: s.connected === true, id: s.id, tries: i };
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return { attached: false, connected: false, id: null, tries: 150 };
  });
  await page.waitForSelector('#app-container:not(.hidden)', { timeout: 10000 });
  const attached = await attachedPromise;

  await page.click('.app-sidebar [data-tab="mail"]');
  await sleep(1500);

  const markers = await page.evaluate(() => {
    const root = document.getElementById('view-mail');
    const listBox = root ? root.querySelector('#mail-inbox-list') : null;
    window.__listMarker = listBox;
    return {
      hasList: !!listBox,
      accounts: root ? root.querySelectorAll('[data-mail-tab-unread]').length : 0,
      countText: (document.getElementById('mail-box-count') || {}).textContent || '',
      text: root ? root.innerText.slice(0, 120) : '',
    };
  });
  check('メールタブに受信一覧カードがある', markers.hasList === true, markers);
  check('ブラウザ側で WSS 接続とイベント捕捉', attached.attached === true && attached.connected === true, attached);
  check('ログイン直後の prime が受信箱1件を DB から描画（全 1件）', markers.countText.startsWith('全 1件'), { countText: markers.countText, text: markers.text });

  let primeEvent = null;
  let event = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 150000) {
    const evs = await page.evaluate(() => window.__mailEvents.slice());
    primeEvent = evs.find((p) => p.prime === true) ?? primeEvent;
    event = evs.find((p) => p.prime !== true) ?? event;
    if (event) break;
    await sleep(2000);
  }
  check('IMAP IDLE の EXISTS 増長が WSS mail:new_messages を配信（150秒内）', event !== null, { searches, fetches, primeEvent, event });

  if (event) {
    check('prime 通知は prime:true で1号（受信箱のみ更新。トーストなし）',
      primeEvent !== null && primeEvent.prime === true && primeEvent.account_id === ACCOUNT_ID && primeEvent.newest_subject === FIRST_SUBJECT,
      primeEvent);
    check('新着 payload は account_id / added=1 / newest_subject=2号',
      event.account_id === ACCOUNT_ID && event.added === 1 && event.newest_subject === SECOND_SUBJECT,
      { account_id: event.account_id, added: event.added, total: event.total, unread: event.unread, newest_subject: event.newest_subject });

    const ui = await page.evaluate((aid) => {
      const root = document.getElementById('view-mail');
      const listBox = root ? root.querySelector('#mail-inbox-list') : null;
      return {
        listSameNode: listBox === window.__listMarker,
        text: root ? root.innerText : '',
        boxCount: (document.getElementById('mail-box-count') || {}).textContent || '',
        inboxCount: (document.getElementById('mail-inbox-count') || {}).textContent || '',
        tabUnread: (document.querySelector(`#view-mail [data-mail-tab-unread="${aid}"]`) || {}).textContent || '',
        badge: (document.getElementById('mail-unread-count') || {}).textContent || '',
        toast: document.body.innerText.includes('新着メール'),
      };
    }, ACCOUNT_ID);

    check('受信一覧カードに1号と2号が現れる', ui.text.includes('no.1') && ui.text.includes('no.2') && ui.text.includes('10:02'), { text: ui.text.slice(0, 200) });
    check('一覧コンテナのノードは作り替えられない（Animation 再発火なし）', ui.listSameNode === true, ui.listSameNode);
    check('件数表示が 全2件 / 2件 へ更新', ui.boxCount.includes('全 2件') && ui.inboxCount === '2件', { boxCount: ui.boxCount, inboxCount: ui.inboxCount });
    check('未読バッジが 1（タブ未読 span またはヘッダーバッジ）', ui.tabUnread === '1' || ui.badge === '1', { tabUnread: ui.tabUnread, badge: ui.badge });
    check('新着トースト（📪 新着メール 1件）が出る', ui.toast === true, ui.toast);
  }

  const rows = await query('SELECT uid, subject, is_read FROM mail_messages WHERE account_id = $1 ORDER BY uid', [ACCOUNT_ID]);
  const rowTexts = rows.rows.map((r) => `${r.uid}:${r.subject}:${r.is_read === 1 ? 'read' : 'unread'}`);
  check('IMAP から2通を受信保存（uid1=既読 prime / uid2=未読 IDLE 新着。DB 実測）',
    rows.rows.length === 2 && Number(rows.rows[0]?.uid) === 1 && rows.rows[0]?.is_read === 1 && Number(rows.rows[1]?.uid) === 2 && rows.rows[1]?.is_read === 0,
    rowTexts);
  const acc = await query('SELECT last_checked_at FROM mail_accounts WHERE id = $1', [ACCOUNT_ID]);
  check('cron 照合が last_checked_at を更新', !!acc.rows[0]?.last_checked_at, acc.rows[0]?.last_checked_at);
  check('IMAP モックは UID SEARCH と UID FETCH を受けた（searches>=2 / fetches>=2）', searches >= 2 && fetches >= 2, { searches, fetches });
} catch (e) {
  check('ライブ検証が完了', false, e.message);
} finally {
  await page.close().catch(() => {});
  await browser.close().catch(() => {});
  server.close();
  await query('DELETE FROM mail_messages WHERE account_id = $1', [ACCOUNT_ID]);
  await query('DELETE FROM mail_accounts WHERE id = $1', [ACCOUNT_ID]);
  const fails = results.filter((r) => !r.ok);
  console.log('--- live cron result ---');
  console.log(fails.length === 0 ? 'ALL PASS' : `${fails.length} FAIL`);
  process.exit(fails.length === 0 ? 0 : 1);
}

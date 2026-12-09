/**
 * ダッシュボード「未読メール」サマリーフレームと見出し行右端の2ボタン（簡易承認・未読メール）の実ブラウザ検証
 *
 * 検証項目:
 *  1. サーバー: GET /api/mail/counts が total_unread（全アカウント受信箱の未読合計）を返す
 *     （複数アカウントの各 inbox unread の合計と一致）
 *  2. 「未読メール」フレームは本日の連絡カードの下（上端が本日の連絡カードの下端より下・左カラムの幅同一・枠2px）、
 *     ヘッダー件数 = total_unread
 *  3. 「ピックアップ教育ニュース」カードは右カラム（dash-col-side）の本日の校内行事の下
 *     （上端が校内行事カードの下端より下・右カラムの幅同一・左カラムより狭い・見出しは icon→タイトル）
 *  4. 「簡易承認」カード（見出しは「簡易承認」）と「未読メール」カードの見出し行右端ボタンは
 *     h3 と同一の見出し行内で h3 の右・カード内側右端に収まる（見出し右端）。指カーソル＋ホバーリング
 *     （3px solid リング）。ボタンはアイコンのみ（件数 span なし・title/aria-label 付き。件数は見出し行と
 *     本文行が担当する。2026-12-07 に4種ジャンプボタンをアイコンのみへ統一）。カード下部の2ボタングリッドは撤去済み
 *  5. ボタンクリックで簡易承認タブ・メールタブへ切り替わる（サイドバー active も連動）
 *  6. 簡易承認の2件数（要回答・起案 済／全）はサーバーカードデータと一致（全＝済＋起案中）。
 *     掲示板未読の行（#dash-unread-bulletins）は撤去済み
 *  7. 行はクリック不可の面（指カーソルなし・リンク/ボタンなし）、枠線2px実線、1列・同幅・gap は本日の連絡と同一、最大3件、
 *     行の高さは固定（全行同高 74px・長件名は1行にクリップ。内容が伸びても行は伸びない）
 *     （行は mail.module.js の読み込み済み store 由来＝件数とは独立）
 *  8. mail.module.js の未読バッジ（store 合計）と state.mail がフレーム件数へ追従する
 *  9. 100件超は 99+件 にキャップ（120 を出さない）。復帰後は実データ（サーバー total_unread）へ戻る
 *
 * 必要環境: ISSystem サーバー稼働（https://127.0.0.1:3443）・puppeteer-core と Chrome/Chromium・DB 接続
 * 実行: npm run test:ui:mail-summary  (検証用のメールアカウント2件と受信箱5通（未読4件・既読1件）を作り、最後に削除する)
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { query, closeDatabase } from '../config/database.js';
import puppeteer from 'puppeteer-core';
import mailModel from '../src/models/mail.model.js';
import './no-proxy.mjs';
import { disableTlsSessionCache } from './tls-compat.mjs';

disableTlsSessionCache();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const CA = fs.readFileSync(path.join(ROOT, 'certs', 'issystem-ca.crt'), 'utf8');
const USER = process.env.UI_USER || 'T2026001';
const PASS = process.env.UI_PASS || 'password123';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
const check = (name, ok, detail = null) => {
  if (!ok) failures.push(name);
  console.log(`  ${ok ? 'PASS' : 'FAIL'} - ${name}${detail !== null ? ` -> ${JSON.stringify(detail)}` : ''}`);
};

async function api(pathname, { method = 'GET', body, token } = {}) {
  const u = new URL(BASE + pathname);
  const headers = {
    'Content-Type': 'application/json',
    ...(body ? { 'Content-Length': String(Buffer.byteLength(JSON.stringify(body))) } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method, headers, ca: [CA] },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
          catch (e) { reject(e); }
        });
      }
    );
    req.on('error', reject);
    if (body) req.end(JSON.stringify(body));
    else req.end();
  });
}

// ===== 検証データ（全アカウント受信箱の未読合計を作る: a=2件、b=1件、a に既読1件） =====
const { rows: userRows } = await query('SELECT id FROM users WHERE staff_code = $1', [USER]);
const userId = userRows[0].id;
const enc = mailModel.encryptPassword('ui-dash-mail-pass');
const todayJst = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const ACCTS = [
  { id: 'ui_dash_mail_a', email: 'ui-dash-mail-a@issystem.example' },
  { id: 'ui_dash_mail_b', email: 'ui-dash-mail-b@issystem.example' },
];
// 前回の残骸を掃除して再実行可能にする（アカウント削除は ON DELETE CASCADE でメッセージも消える）
for (const a of ACCTS) await query('DELETE FROM mail_accounts WHERE id = $1', [a.id]);
for (const a of ACCTS) {
  await query(
    `INSERT INTO mail_accounts (id, user_id, email_address, password_enc, imap_host, imap_port, imap_tls, imap_folder,
       smtp_host, smtp_port, smtp_tls, status, updated_at)
     VALUES ($1,$2,$3,$4,'127.0.0.1',993,'none','INBOX','127.0.0.1',465,'none','VERIFIED',NOW())`,
    [a.id, userId, a.email, enc]
  );
}
const MSGS = [
  { id: 'ui_dash_mail_m1', acct: 'ui_dash_mail_a', subject: 'DASHMAIL 1学期期末考査の範囲表', read: 0, at: `${todayJst} 09:40:00`, uid: '9001' },
  { id: 'ui_dash_mail_m2', acct: 'ui_dash_mail_a', subject: 'DASHMAIL 職員会議の資料（2件目）', read: 0, at: `${todayJst} 08:15:00`, uid: '9002' },
  { id: 'ui_dash_mail_m3', acct: 'ui_dash_mail_a', subject: 'DASHMAIL 既読の連絡', read: 1, at: `${todayJst} 16:00:00`, uid: '9003' },
  { id: 'ui_dash_mail_m4', acct: 'ui_dash_mail_b', subject: 'DASHMAIL 2番目のアカウントの未読', read: 0, at: `${todayJst} 10:05:00`, uid: '9004' },
  { id: 'ui_dash_mail_m5', acct: 'ui_dash_mail_b', subject: 'DASHMAIL 非常に長い件名'.repeat(11), read: 0, at: `${todayJst} 11:30:00`, uid: '9005' },
];
for (const m of MSGS) {
  await query(
    `INSERT INTO mail_messages (id, user_id, account_id, folder, uid, sender_name, sender_email, recipients,
       subject, attachments, has_attachments, is_read, received_at)
     VALUES ($1,$2,$3,'inbox',$4,'検証 送信者','ui-dash-sender@issystem.example','[]',$5,'[]',0,$6,$7)`,
    [m.id, userId, m.acct, m.uid, m.subject, m.read, m.at]
  );
}
// 期待値は DB から算出する（seed 済みの既存未読も含む。件数の正＝サーバー countUnread(user.id)）
const totalRes = await query(
  "SELECT COUNT(*) AS c FROM mail_messages WHERE user_id = $1 AND folder = 'inbox' AND is_read = 0", [userId]);
const EXPECT_TOTAL = Number(totalRes.rows[0].c);
const latestRes = await query(
  `SELECT subject FROM mail_messages WHERE user_id = $1 AND folder = 'inbox' AND is_read = 0
   ORDER BY received_at DESC LIMIT 3`, [userId]);
const EXPECT_SUBJECTS = latestRes.rows.map((r) => r.subject);

// ===== サーバー側: total_unread と各アカウント unread の合計 =====
const loginRes = await api('/api/auth/login', { method: 'POST', body: { staff_code: USER, password: PASS } });
const token = loginRes.token;
const counts = await api('/api/mail/counts', { token });
const perAccount = [];
for (const a of ACCTS) {
  const r = await api('/api/mail/counts?account_id=' + a.id, { token });
  perAccount.push({ id: a.id, unread: Number(r.unread) });
}
const sumPerAccount = perAccount.reduce((s, x) => s + x.unread, 0);
check('1: GET /api/mail/counts は total_unread（全アカウント受信箱の未読合計）を返す（各アカウント unread の合計と一致）',
  Number(counts.total_unread) === EXPECT_TOTAL && sumPerAccount === EXPECT_TOTAL,
  { total_unread: counts.total_unread, perAccount: perAccount, expected: EXPECT_TOTAL });

const cardRes = await api('/api/approvals/cards', { token });
const cardList = cardRes.cards || [];
const isOpen = (c) => c.is_creator && Number(c.target_count) > 0 && Number(c.response_count) < Number(c.target_count);
const isDone = (c) => c.is_creator && Number(c.target_count) > 0 && Number(c.response_count) >= Number(c.target_count);
const exp = {
  toAnswer: cardList.filter((c) => c.can_respond).length,
  open: cardList.filter(isOpen).length,
  done: cardList.filter(isDone).length,
};
// 起案行は「済／全」表示（2026-12-07）: 全 = 済（完了）＋ 起案中（未完了）
exp.total = exp.done + exp.open;
const fmtCount = (n) => (n >= 100 ? '99+件' : n + '件');

// ===== 実ブラウザ検証 =====
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new', ignoreHTTPSErrors: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'],
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('  [page js error] ' + e.message));

await page.setViewport({ width: 1280, height: 900 });
await page.goto(BASE + '/', { waitUntil: 'networkidle2' });
await page.type('#login-userid', USER);
await page.type('#login-password', PASS);
await page.evaluate(() => window.handleLoginClick());
await page.waitForSelector('#app-container:not(.hidden)', { timeout: 10000 });
await page.evaluate(() => document.querySelector('a[data-tab="dashboard"]').click());
await sleep(1800);

/** ダッシュボードの未読メールフレーム・見出し行右端ボタン（アイコンのみ）・件数・行を読む */
const snap = () => page.evaluate(async () => {
  const mail = await import('/js/modules/mail.module.js');
  const { state } = await import('/js/state.js');
  const g = (id) => document.getElementById(id);
  const txt = (id) => (g(id) ? g(id).textContent.replace(/\s+/g, ' ').trim() : null);
  const cardOf = (id) => (g(id) ? g(id).closest('.card') : null);
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), w: Math.round(r.width) };
  };
  const frame = cardOf('dash-mail-summary');
  const news = cardOf('dash-news-summary');
  const today = cardOf('dash-pinned-bulletins');
  const schedules = cardOf('dash-today-schedules');
  const approvalCard = cardOf('dash-btn-approval');
  const newsHead = news ? (news.querySelector('h3') ? news.querySelector('h3').textContent.replace(/\s+/g, ' ').trim() : null) : null;
  // 見出し行右端のボタン: h3 と同一の見出し行か・h3 の右か・カード内側右端に収まるか・指カーソル・
  // アイコンのみか（件数 span なし・title/aria-label 付き。2026-12-07 に4種ジャンプボタンを統一）
  const btnInfo = (id) => {
    const el = g(id);
    if (!el) return null;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const card = el.closest('.card');
    const row = el.parentElement;
    const h3 = row ? row.querySelector('h3') : null;
    const cardRect = card ? card.getBoundingClientRect() : null;
    const h3Rect = h3 ? h3.getBoundingClientRect() : null;
    const icon = el.querySelector('svg');
    return {
      w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10,
      top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right),
      cursor: cs.cursor,
      inHeadRow: !!(h3 && h3.parentElement === row),
      h3Text: h3 ? h3.textContent.replace(/\s+/g, ' ').trim() : null,
      h3Right: h3Rect ? Math.round(h3Rect.right) : -1,
      cardRight: cardRect ? Math.round(cardRect.right) : -1,
      cardTop: cardRect ? Math.round(cardRect.top) : -1,
      icon: !!icon,
      aria: el.getAttribute('aria-label'),
      title: el.getAttribute('title'),
      hasCountSpan: !!el.querySelector('[id$="-count"]'),
    };
  };
  const mailCs = g('dash-mail-summary') ? getComputedStyle(g('dash-mail-summary')) : null;
  const newsCs = g('dash-news-summary') ? getComputedStyle(g('dash-news-summary')) : null;
  const rows = g('dash-mail-summary') ? [...g('dash-mail-summary').querySelectorAll(':scope > div')].map((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const subj = el.querySelector('.dash-mail-subject');
    const subjLh = subj ? parseFloat(getComputedStyle(subj).lineHeight) : 0;
    return {
      w: Math.round(r.width), h: Math.round(r.height),
      border: Math.round(parseFloat(cs.borderTopWidth)), style: cs.borderTopStyle,
      cursor: cs.cursor, link: !!el.querySelector('a'), button: !!el.querySelector('button'),
      subjLines: subj && subjLh > 0 ? Math.round(subj.getBoundingClientRect().height / subjLh) : -1,
      text: el.textContent.replace(/\s+/g, ' ').trim(),
    };
  }) : [];
  const summary = mail.getMailSummary();
  const active = document.querySelector('.nav-item.active');
  return {
    frame: frame ? rectOf(frame) : null,
    frameBorder: frame ? Math.round(parseFloat(getComputedStyle(frame).borderTopWidth)) : -1,
    news: news ? rectOf(news) : null,
    today: today ? rectOf(today) : null,
    schedules: schedules ? rectOf(schedules) : null,
    newsInSide: news ? !!news.closest('.dash-col-side') : false,
    newsHead: newsHead,
    count: txt('dash-mail-count'),
    pending: txt('dash-pending-approvals'),
    draftedTotal: txt('dash-drafted-total'),
    draftedDone: txt('dash-drafted-done'),
    btnA: btnInfo('dash-btn-approval'),
    btnM: btnInfo('dash-btn-mail'),
    approvalHeadText: approvalCard && approvalCard.querySelector('h3')
      ? approvalCard.querySelector('h3').textContent.replace(/\s+/g, ' ').trim() : null,
    approvalCardText: approvalCard ? approvalCard.textContent.replace(/\s+/g, ' ').trim() : null,
    bottomGrid: approvalCard ? approvalCard.querySelectorAll('.grid').length : -1,
    bulletinRow: !!document.getElementById('dash-unread-bulletins'),
    rows: rows,
    listDisplay: mailCs ? mailCs.display : null,
    listDir: mailCs ? mailCs.flexDirection : null,
    listGap: mailCs ? mailCs.gap : null,
    newsGap: newsCs ? newsCs.gap : null,
    sidebar: txt('mail-unread-count'),
    stateMail: state.unreadCounts.mail,
    storeTotal: summary.total,
    storeSubjects: summary.latest.map((m) => m.subject),
    activeTab: active ? active.getAttribute('data-tab') : null,
    mailActive: !!document.getElementById('view-mail').classList.contains('active'),
    approvalActive: !!document.getElementById('view-approval').classList.contains('active'),
  };
});


const first = await snap();

// ===== 2. 「未読メール」フレームの位置・枠・件数 =====
check('2: 「未読メール」フレームは本日の連絡カードの下（上端が本日の連絡カードの下端より下・左カラムの幅同一・枠2px実線）',
  first.frame && first.today && first.frame.top > first.today.bottom && first.frame.w === first.today.w && first.frameBorder === 2,
  { frame: first.frame, today: first.today, frameBorder: first.frameBorder });
check('2: フレームのヘッダー件数＝サーバー total_unread（全アカウント受信箱の未読合計）',
  first.count === fmtCount(EXPECT_TOTAL),
  { count: first.count, total_unread: counts.total_unread, expected: fmtCount(EXPECT_TOTAL) });

// ===== 3. 教育ニュースカードは右カラムの本日の校内行事の下（幅はいっぱい使わない） =====
check('3: 「ピックアップ教育ニュース」カードは右カラム（dash-col-side）の本日の校内行事の下（上端が校内行事カードの下端より下・右カラムの幅同一・左カラムより狭い・見出しは icon→タイトル）',
  first.news && first.schedules && first.newsInSide === true && first.news.top > first.schedules.bottom &&
  first.news.w === first.schedules.w && first.news.w < first.today.w &&
  !!first.newsHead && first.newsHead.includes('ピックアップ教育ニュース'),
  { news: first.news, schedules: first.schedules, today: first.today, newsInSide: first.newsInSide, newsHead: first.newsHead });

// ===== 4. 見出し行右端の2ボタン（h3 と同一行・h3 の右・カード内側・指カーソル＋ホバーリング＋:focus リング・件数） =====
const hoverOf = async (id) => {
  await page.mouse.move(4, 4);
  await sleep(150);
  const rest = await page.evaluate((sel) => {
    const el = document.getElementById(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { cursor: cs.cursor, border: cs.borderTopColor, bg: cs.backgroundColor };
  }, id);
  const handle = await page.$('#' + id);
  if (!handle) return null;
  await handle.hover();
  const hov = await page.evaluate((sel) => {
    const el = document.getElementById(sel);
    const cs = getComputedStyle(el);
    return { hovered: el.matches(':hover'), cursor: cs.cursor, border: cs.borderTopColor, bg: cs.backgroundColor };
  }, id);
  return { rest, hov };
};
const ringOf = (id) => page.evaluate((sel) => {
  const el = document.getElementById(sel);
  el.focus();
  const cs = getComputedStyle(el);
  return { style: cs.outlineStyle, w: parseFloat(cs.outlineWidth) };
}, id);

const hA = await hoverOf('dash-btn-approval');
const hM = await hoverOf('dash-btn-mail');
const ringA = await ringOf('dash-btn-approval');
const ringM = await ringOf('dash-btn-mail');

check('4: 「簡易承認」カード（見出しは「簡易承認」）の見出し行右端ボタンは h3 と同一の見出し行内で h3 の右（h3 と重ならない）にあり、カード内側右端に収まる',
  first.approvalHeadText === '簡易承認' && first.btnA && first.btnA.inHeadRow === true &&
  first.btnA.left >= first.btnA.h3Right && first.btnA.right <= first.btnA.cardRight && first.btnA.top >= first.btnA.cardTop,
  { approvalHead: first.approvalHeadText, btnA: first.btnA });
check('4: 「未読メール」カードの見出し行右端ボタンは h3（件数を含む）と同一の見出し行内で h3 の右にあり、カード内側右端に収まる',
  first.btnM && first.btnM.inHeadRow === true && !!first.btnM.h3Text && first.btnM.h3Text.includes('未読メール') &&
  first.btnM.left > first.btnM.h3Right && first.btnM.right <= first.btnM.cardRight && first.btnM.top >= first.btnM.cardTop,
  { mailHead: first.btnM && first.btnM.h3Text, btnM: first.btnM });
check('4: 見出し右端の2ボタンは button 要素で指カーソル、ホバーで枠色と背景が変化し、:focus で solid リング、アイコンのみ（件数 span なし・title/aria-label 付き）',
  hA && hM && hA.rest.cursor === 'pointer' && hM.rest.cursor === 'pointer' &&
  hA.hov.hovered === true && hM.hov.hovered === true &&
  hA.hov.border !== hA.rest.border && hA.hov.bg !== hA.rest.bg &&
  hM.hov.border !== hM.rest.border && hM.hov.bg !== hM.rest.bg &&
  ringA.style === 'solid' && ringA.w >= 2 && ringM.style === 'solid' && ringM.w >= 2 &&
  first.btnA.icon === true && first.btnM.icon === true &&
  first.btnA.hasCountSpan === false && first.btnM.hasCountSpan === false &&
  !!first.btnA.aria && !!first.btnM.aria && !!first.btnA.title && !!first.btnM.title,
  { hA, hM, ringA, ringM,
    btnA: { icon: first.btnA.icon, aria: first.btnA.aria, title: first.btnA.title, w: first.btnA.w, h: first.btnA.h },
    btnM: { icon: first.btnM.icon, aria: first.btnM.aria, title: first.btnM.title, w: first.btnM.w, h: first.btnM.h } });
check('4: カード下部の2ボタングリッドは撤去済み（簡易承認カード内に grid なし。ボタンは見出し行に1つずつ）',
  first.bottomGrid === 0 && first.btnA && first.btnM,
  { bottomGrid: first.bottomGrid });

// ===== 6. 簡易承認の2件数（要回答・起案 済／全）と掲示板未読行の撤去 =====
// 行の順（済→全）はラベル直後の文字列で照合する（両件数が同じ数値でも位置比較が空手にならない）
const seqLine = `起案: 済${fmtCount(exp.done)}／全${fmtCount(exp.total)}`;
const seqOk = first.approvalCardText.includes(seqLine);
check('6: 要回答と起案 済／全の2件数はサーバーカードデータと一致（全＝済＋起案中）。掲示板未読の行（#dash-unread-bulletins）は撤去済み',
  first.pending === fmtCount(exp.toAnswer) && first.draftedDone === fmtCount(exp.done) &&
  first.draftedTotal === fmtCount(exp.total) && !!first.approvalCardText &&
  first.approvalCardText.includes('起案:') && seqOk &&
  first.bulletinRow === false && !first.approvalCardText.includes('掲示板'),
  { pending: first.pending, draftedDone: first.draftedDone, draftedTotal: first.draftedTotal, exp,
    cardText: first.approvalCardText, bulletinRow: first.bulletinRow, seqLine });

// ===== 7a. 一覧は1列（gap は本日の連絡と同一） =====
check('7: 未読メール一覧は1列（flex column・gap は本日の連絡の dash-news-list と同一）',
  first.listDisplay === 'flex' && first.listDir === 'column' && first.listGap === first.newsGap,
  { listDisplay: first.listDisplay, listDir: first.listDir, listGap: first.listGap, newsGap: first.newsGap });



// ===== 5. 見出し右端ボタンクリックでタブが切り替わる（サイドバー active も連動） =====
await page.click('#dash-btn-approval');
await sleep(900);
const afterA = await snap();
check('5: 簡易承認ボタン（見出し右端）で簡易承認タブへ切り替わる（view-approval active・サイドバー active 連動）',
  afterA.activeTab === 'approval' && afterA.approvalActive === true,
  { activeTab: afterA.activeTab, approvalActive: afterA.approvalActive });

await page.evaluate(() => document.querySelector('a[data-tab="dashboard"]').click());
await sleep(1300);
await page.click('#dash-btn-mail');
await sleep(1800);
const afterM = await snap();
check('5: 未読メールボタン（見出し右端）でメールタブへ切り替わる（view-mail active・サイドバー active 連動）',
  afterM.activeTab === 'mail' && afterM.mailActive === true,
  { activeTab: afterM.activeTab, mailActive: afterM.mailActive });

// ===== 7b. メール読み込み後の行（面）と 8. 件数追従 =====
await page.evaluate(() => document.querySelector('a[data-tab="dashboard"]').click());
await sleep(1300);
await page.evaluate(async () => {
  const m = await import('/js/modules/mail.module.js');
  await m.loadMailData();
});
await sleep(700);
const second = await snap();
check('7: メール読み込み後は最新未読3件が行として出る（最大3件・同幅・枠2px実線・行はクリック不可の面＝指カーソル/リンク/ボタンなし）',
  second.rows.length === 3 && second.rows.every((r) => r.h > 0 && r.border === 2 && r.style === 'solid' &&
    r.cursor !== 'pointer' && !r.link && !r.button) && new Set(second.rows.map((r) => r.w)).size === 1,
  { rows: second.rows.map((r) => ({ w: r.w, h: r.h, border: r.border, style: r.style, cursor: r.cursor, link: r.link, button: r.button })) });
check('7: 行は未読メールの件名（既読は行に出ない。行は store 由来で件数とは独立）',
  EXPECT_SUBJECTS.every((s) => second.rows.some((r) => r.text.includes(s))) &&
  second.rows.length === EXPECT_SUBJECTS.length && !second.rows.some((r) => r.text.includes('DASHMAIL 既読の連絡')),
  { rows: second.rows.map((r) => r.text), expected: EXPECT_SUBJECTS });
check('7: 行の高さは固定（全行同高 74px。長件名は1行にクリップされ内容が伸びても行は伸びない）',
  second.rows.length === 3 && new Set(second.rows.map((r) => r.h)).size === 1 &&
  second.rows.every((r) => r.h === 74 && r.subjLines === 1),
  { heights: second.rows.map((r) => r.h), subjLines: second.rows.map((r) => r.subjLines) });
check('8: mail store 合計・state.mail・サイドバーバッジ・フレーム件数が全アカウント未読合計へ追従',
  second.storeTotal === EXPECT_TOTAL && second.stateMail === EXPECT_TOTAL &&
  second.sidebar === String(EXPECT_TOTAL) && second.count === fmtCount(EXPECT_TOTAL),
  { storeTotal: second.storeTotal, stateMail: second.stateMail, sidebar: second.sidebar,
    count: second.count, expected: EXPECT_TOTAL });

// ===== 9. 100件超は 99+件（120 を出さない）。復帰後は実データへ戻る =====
const cap = await page.evaluate(async () => {
  const d = await import('/js/modules/dashboard.module.js');
  d.renderDashMailSummary({ total: 120, accounts: 2, latest: [] });
  const g = (id) => document.getElementById(id).textContent;
  const out = { count: g('dash-mail-count') };
  await d.loadMailSummary();
  out.restoredCount = g('dash-mail-count');
  return out;
});
check('9: 未読100件超は 99+件 にキャップ（120 を出さない）。復帰後は実データ（サーバー total_unread）へ戻る',
  cap.count === '99+件' && cap.restoredCount === fmtCount(EXPECT_TOTAL), cap);

await page.screenshot({ path: path.join(ROOT, 'scripts', 'output', 'dashboard-mail-summary.png') });

// ===== 後片付け（検証用アカウント削除＝ON DELETE CASCADE でメッセージも消える） =====
for (const a of ACCTS) await query('DELETE FROM mail_accounts WHERE id = $1', [a.id]);
await browser.close();
await closeDatabase();

console.log(failures.length ? `\nFAIL (${failures.length}): ${failures.join(', ')}` : '\nすべての検証 passed');
process.exit(failures.length ? 1 : 0);

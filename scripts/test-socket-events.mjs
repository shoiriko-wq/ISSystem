/**
 * Socket.io 多端末配信の回帰検証（v3.1）
 *
 * 検証項目:
 *  1. user:presence: 3人目の端末（ページC）が接続すると在席イベントが既存端末へ届き、切断で isOnline:false になる
 *  2. chat:message: B が REST 送信した新着が A のチャンネルルームへ届き、サーバーが配信した
 *     chat:unread_count_updated（絶対値 unreadCount=u0+1）で A のサイドバー未読バッヂが 1 増える
 *     （REST 送信・Socket 送信とも chat.model.countUnreadsForMembers の1クエリで絶対値を配信し、
 *      クライアント側のローカル +1 は撤去済み＝非冪等でなかった）
 *  2b. 閲覧中: A が grade1 を開いている状態で B が2通目を送信するとバッヂは増えない（閲覧中は既読化→絶対値0）
 *  3. 既読: A が既読 PUT を叩くとこのチャンネルの未読が 0 へ戻り（バッヂは badge0-u0）、B へ chat:read_receipt が届く
 *  4. schedule:changed: A の行事 POST/DELETE が B へ create/delete で伝播する
 *  5. トースト: A はチャット画面外でも chat:toast を受け取る（送信者以外への通知）
 *  6. absence:updated: 教務主任ページのモーダル（開店中）が ADMIN の登録・取消を再読み込み無しで追従する
 *     （一覧・件数ラベル・ダッシュボード n名タイルが実測更新、🗓️ トースト、入力中のフォームは壊されない、
 *      モーダルを開き直すと直後の登録が並ぶ、後片付けで seed の3件へ戻る。「再読み込み」ボタンは撤廃済み）
 *
 * 実行: node scripts/test-socket-events.mjs  （ISSystem サーバーが必要 / 3443。grade1 のメンバーは実 DB から発見）
 *  options: UI_BASE=https://127.0.0.1:3443 UI_PASS=password123 CHROME_PATH=...
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { Client } from 'pg';
import config from '../config/default.js';
import './no-proxy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const CA = fs.readFileSync(path.join(ROOT, 'certs', 'issystem-ca.crt'), 'utf8');
const PASS = process.env.UI_PASS || 'password123';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
// grade1（🏫 1年学年部）のメンバーは seed 状態に依存するため実 DB から読む。
// A・B はメンバー、C はメンバー外（在席イベントの検証用）。
const ADMIN_CODE = 'T2026000';
const CHANNEL = 'grade1';

const discoverUsers = async () => {
  const db = new Client(config.db);
  await db.connect();
  const mem = await db.query(
    `SELECT u.staff_code, u.id FROM chat_channel_members cm
     JOIN users u ON cm.user_id = u.id
     WHERE cm.channel_id = $1 AND COALESCE(cm.is_active, 1) = 1
     ORDER BY u.staff_code`,
    [CHANNEL]
  );
  const out = await db.query(
    `SELECT u.staff_code, u.id FROM users u
     WHERE u.role <> 'ADMIN'
       AND COALESCE(u.is_active, true) = true
       AND NOT EXISTS (SELECT 1 FROM chat_channel_members cm WHERE cm.channel_id = $1 AND cm.user_id = u.id)
     ORDER BY u.staff_code`,
    [CHANNEL]
  );
  await db.end();
  return { a: mem.rows[0], b: mem.rows[1], c: out.rows[0], memberCount: mem.rows.length };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 本日「年休等・出張」未登録の教員を2人実 DB から発見（登録→取消で後片付けする対象） */
const pickFreeTeachers = async (today) => {
  const db = new Client(config.db);
  await db.connect();
  const r = await db.query(
    `SELECT u.id, u.name, u.staff_code FROM users u
     WHERE COALESCE(u.is_active, true) = true
       AND NOT EXISTS (SELECT 1 FROM absence_records ar WHERE ar.record_date = $1 AND ar.user_id = u.id)
     ORDER BY u.staff_code LIMIT 2`,
    [today]
  );
  await db.end();
  return r.rows;
};

const failures = [];
const check = (name, ok, detail = null) => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} - ${name}${detail ? ` -> ${JSON.stringify(detail)}` : ''}`);
  if (!ok) failures.push(name);
};

/** CA を渡す API 呼び出し（自己署名チェーンを弾かない。素の fetch は CA なしで失敗する） */
function api(pathname, { method = 'GET', body, token } = {}) {
  const u = new URL(BASE + pathname);
  const payload = body ? JSON.stringify(body) : null;
  const headers = {
    'Content-Type': 'application/json',
    ...(payload ? { 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method, headers, ca: [CA] },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, json: text ? JSON.parse(text) : null });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.end(payload);
    else req.end();
  });
}

const login = async (staffCode) => {
  const r = await api('/api/auth/login', { method: 'POST', body: { staff_code: staffCode, password: PASS } });
  return r.json?.token || null;
};

// 実ブラウザ側のソケットイベントを page.__ev へ積む（同じモジュールインスタンスのリスナーを追加する）
const hookEvents = async (page, events) => {
  await page.evaluate(async (evs) => {
    const mod = await import('/js/socket.js');
    window.__ev = [];
    for (const e of evs) mod.socketClient.on(e, (d) => window.__ev.push({ e, d }));
    window.__evFind = (e) => window.__ev.filter((x) => x.e === e);
  }, events);
};

const getEv = (page, e) => page.evaluate((ev) => window.__evFind(ev), e);

const badge = (page) =>
  page.evaluate(() => {
    const el = document.getElementById('chat-unread-count');
    return { hidden: el?.classList.contains('hidden') ?? true, text: el?.textContent ?? null };
  });

const findChrome = () => {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/snap/bin/chromium']) {
    if (fs.existsSync(p)) return p;
  }
  return '/usr/bin/google-chrome';
};

const EVENTS = ['user:presence', 'chat:message', 'chat:unread_count_updated', 'chat:read_receipt', 'chat:toast', 'schedule:changed', 'absence:updated'];

const openPage = async (browser, token, staffCode) => {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
  await page.evaluate((vals) => {
    localStorage.setItem('is_system_jwt_token_v251', vals.token);
    localStorage.setItem('is_system_user_info_v251', JSON.stringify({ username: vals.staffCode, role: 'user', token: vals.token }));
    localStorage.setItem('is_system_permission_map_v251', JSON.stringify('user'));
  }, { token, staffCode });
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('#app-container:not(.hidden)', { timeout: 12000 });
  await hookEvents(page, EVENTS);
  return page;
};

const main = async () => {
  const users = await discoverUsers();
  const A = users.a, B = users.b, C = users.c;
  if (!A || !B || !C) {
    console.log(`メンバー発見失敗: ${CHANNEL} メンバー=${users.memberCount}件 A=${A?.staff_code} B=${B?.staff_code} C=${C?.staff_code}`);
    process.exit(1);
  }
  const tokenA = await login(A.staff_code);
  const tokenB = await login(B.staff_code);
  const tokenC = await login(C.staff_code);
  if (!tokenA || !tokenB || !tokenC) {
    console.log(`login 失敗 A=${!!tokenA} B=${!!tokenB} C=${!!tokenC}`);
    process.exit(1);
  }
  console.log(`検証端末: A=${A.staff_code}(${A.id}) B=${B.staff_code}(${B.id}) C=${C.staff_code}(${C.id}) / ${CHANNEL}`);

  const browser = await puppeteer.launch({
    executablePath: findChrome(),
    headless: true,
    ignoreHTTPSErrors: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'],
  });

  const pageA = await openPage(browser, tokenA, A.staff_code);
  const pageB = await openPage(browser, tokenB, B.staff_code);
  await sleep(1500);

  // A・B がチャンネルルームへ参加（チャット画面を開けずに受信を確定させる）
  await pageA.evaluate((ch) => import('/js/socket.js').then((m) => m.socketClient.joinChannel(ch)), CHANNEL);
  await pageB.evaluate((ch) => import('/js/socket.js').then((m) => m.socketClient.joinChannel(ch)), CHANNEL);
  await sleep(600);

  // 1. 在席イベント: 3人目の端末（ページC）がアプリ経由で接続すると B へ user:presence が届く
  const pageC = await openPage(browser, tokenC, C.staff_code);
  await sleep(1500);
  const presenceB1 = await getEv(pageB, 'user:presence');
  const online = presenceB1.find((x) => x.d?.userId === C.id && x.d?.isOnline === true);
  check('1: 3人目の接続で在席イベントが既存端末へ届く', Boolean(online), presenceB1.map((x) => x.d));

  // 基準値: A のこのチャンネル未読 u0 とサイドバー未読バッヂ badge0
  const chRes = await api('/api/chat/channels', { token: tokenA });
  const chList = chRes.json?.data ?? chRes.json?.channels ?? [];
  const u0 = Number(chList.find((c) => c.id === CHANNEL)?.unreadCount ?? 0);
  const badge0 = Number((await badge(pageA)).text ?? '0');

  // 2. 新着メッセージ: B が REST 送信 → A のチャンネルルームへ chat:message、A 未読バッヂ +1
  const sendRes = await api(`/api/chat/channels/${CHANNEL}/messages`, {
    method: 'POST',
    body: { messageText: ' SOCKET-EVENTS-TEST 新着検証', channelId: CHANNEL },
    token: tokenB,
  });
  const newMsgId = sendRes.json?.data?.id ?? sendRes.json?.message?.id ?? null;
  await sleep(900);
  const msgA = await getEv(pageA, 'chat:message');
  const gotMsg = msgA.find((x) => x.d?.channelId === CHANNEL && String(x.d?.message?.id) === String(newMsgId));
  check('2: B の新着が A のチャンネルルームへ chat:message で届く', sendRes.status === 201 && Boolean(gotMsg),
    { status: sendRes.status, newMsgId, msgs: msgA.map((x) => ({ ch: x.d?.channelId, id: x.d?.message?.id })) });

  const incA = await getEv(pageA, 'chat:unread_count_updated');
  const incCh = incA.filter((x) => x.d?.channelId === CHANNEL && typeof x.d?.unreadCount === 'number');
  const lastInc = incCh[incCh.length - 1];
  const badgeA = await badge(pageA);
  // サーバーが絶対値 unreadCount をメンバーの user ルームへ配信（REST 送信経路でも countUnreadsForMembers）。
  // クライアントのローカル +1 は撤去済みなので、バッヂは配信値そのもの（u0+1）へ一致する。
  check('2: B の新着で A へ chat:unread_count_updated(unreadCount=u0+1) が届き、未読バッヂが badge0+1 へ増える',
    Boolean(lastInc) && Number(lastInc.d.unreadCount) === u0 + 1 &&
      badgeA.hidden === false && Number(badgeA.text) === badge0 + 1,
    { badge0, u0, badge: badgeA, inc: incCh.map((x) => x.d) });

  const toastA = await getEv(pageA, 'chat:toast');
  check('5: A はチャット画面外でも chat:toast を受け取る（送信者以外へ通知）',
    toastA.some((x) => x.d?.channelId === CHANNEL),
    toastA.map((x) => ({ ch: x.d?.channelId, text: String(x.d?.text ?? x.d?.messageText ?? '').slice(0, 12) })));

  // 2b. 閲覧中: A が grade1 を開いている（＝既読化される）状態で B が2通目を送信 → バッジは増えない
  await pageA.evaluate(() => document.querySelector('a[data-tab="chat"]').click());
  await sleep(600);
  await pageA.evaluate((ch) => document.querySelector(`#chat-channels-list [data-channel-id="${ch}"]`)?.click(), CHANNEL);
  await sleep(1200);
  const badgeOpen = await badge(pageA);
  const send2 = await api(`/api/chat/channels/${CHANNEL}/messages`, {
    method: 'POST',
    body: { messageText: ' SOCKET-EVENTS-TEST 閲覧中検証', channelId: CHANNEL },
    token: tokenB,
  });
  const msg2Id = send2.json?.data?.id ?? send2.json?.message?.id ?? null;
  await sleep(1200);
  const msgA2 = await getEv(pageA, 'chat:message');
  const gotMsg2 = msgA2.find((x) => x.d?.channelId === CHANNEL && String(x.d?.message?.id) === String(msg2Id));
  const badgeView = await badge(pageA);
  const incView = (await getEv(pageA, 'chat:unread_count_updated')).filter(
    (x) => x.d?.channelId === CHANNEL && typeof x.d?.unreadCount === 'number'
  );
  check('2b: A が閲覧中の新着は既読化されバッヂは増えない（markChannelRead → 絶対値0 が配信）',
    send2.status === 201 && Boolean(gotMsg2) && Number(badgeView.text) === Number(badgeOpen.text),
    { msg2Id, badgeOpen, badgeView, inc: incView.map((x) => x.d) });

  // 3. 既読: A が PUT → A のこのチャンネル未読 0（バッヂは badge0-u0 へ戻り）、B へ chat:read_receipt
  const readRes = await api(`/api/chat/channels/${CHANNEL}/read`, {
    method: 'PUT',
    body: { lastReadMessageId: newMsgId },
    token: tokenA,
  });
  await sleep(700);
  const badgeA2 = await badge(pageA);
  const receiptB = await getEv(pageB, 'chat:read_receipt');
  check('3: 既読 PUT で A のバッヂが badge0-u0 へ戻り、B へ chat:read_receipt が届く',
    readRes.status === 200 && Number(badgeA2.text) === badge0 - u0 &&
      receiptB.some((x) => x.d?.userId === A.id && x.d?.channelId === CHANNEL),
    { status: readRes.status, badge0, u0, badge: badgeA2, receipts: receiptB.map((x) => ({ u: x.d?.userId, ch: x.d?.channelId })) });

  // 4. スケジュール: A の create/delete が B へ伝播
  const todayJst = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  const createRes = await api('/api/schedules', {
    method: 'POST',
    body: { title: 'SocketEvent検証行事', event_date: todayJst, start_time: '10:00', end_time: '10:30', category: '学校全体', target_grade: 'ALL' },
    token: tokenA,
  });
  const schedId = createRes.json?.data?.id ?? createRes.json?.schedule?.id ?? null;
  await sleep(700);
  const createB = await getEv(pageB, 'schedule:changed');
  const gotCreate = createB.find((x) => x.d?.action === 'create' && String(x.d?.schedule?.id) === String(schedId));
  check('4: 行事登録が他端末へ schedule:changed(create) で伝播する',
    createRes.status === 201 && Boolean(gotCreate),
    { status: createRes.status, schedId, events: createB.map((x) => ({ a: x.d?.action, id: x.d?.schedule?.id ?? x.d?.id })) });

  const delRes = await api(`/api/schedules/${schedId}`, { method: 'DELETE', token: tokenA });
  await sleep(700);
  const deleteB = await getEv(pageB, 'schedule:changed');
  const gotDelete = deleteB.find((x) => x.d?.action === 'delete' && String(x.d?.id) === String(schedId));
  check('4: 行事削除が他端末へ schedule:changed(delete) で伝播し後片付けされる',
    delRes.status === 200 && Boolean(gotDelete),
    { status: delRes.status, events: deleteB.map((x) => ({ a: x.d?.action, id: x.d?.schedule?.id ?? x.d?.id })) });

  // 1b. 3人目の端末切断（ページC を閉じる）で在席イベントが isOnline:false になる
  await pageC.close();
  await sleep(900);
  const presenceB2 = await getEv(pageB, 'user:presence');
  const offline = presenceB2.find((x) => x.d?.userId === C.id && x.d?.isOnline === false);
  check('1: 3人目の切断で在席イベントが isOnline:false で届く', Boolean(offline), presenceB2.map((x) => x.d));

  // ---- 6. 年休等・出張のリアルタイム追従（「再読み込み」ボタンは撤廃。server の absence:updated でモーダルとダッシュボードが最新へ） ----
  const absSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'modules', 'absence.module.js'), 'utf8');
  const socketSrc = fs.readFileSync(path.join(ROOT, 'public', 'js', 'socket.js'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const ctrlSrc = fs.readFileSync(path.join(ROOT, 'src', 'controllers', 'absence.controller.js'), 'utf8');

  check('6a: 再読み込みボタンは撤廃済み（HTML に absence-btn-refresh と「再読込」ゼロ、absence.module.js にハンドラと再読み込みトーストゼロ）',
    !htmlSrc.includes('absence-btn-refresh') && !htmlSrc.includes('再読込')
    && !absSrc.includes('absence-btn-refresh')
    && !absSrc.includes("showToast('年休等・出張登録を再読み込みしました'"), null);

  check('6a: live 更新の配線（isAbsenceModalOpen / refreshAbsenceLive / scheduleAbsenceLiveRefresh と socket.js のモーダル開店中判定・再接続追従、server の absence:updated 配信）',
    absSrc.includes('export function isAbsenceModalOpen()') && absSrc.includes('export function refreshAbsenceLive()')
    && absSrc.includes('export function scheduleAbsenceLiveRefresh()')
    && socketSrc.includes("state.currentTab === 'dashboard' || isAbsenceModalOpen()")
    && socketSrc.includes('scheduleAbsenceLiveRefresh()') && socketSrc.includes('refreshAbsenceLive()')
    && ctrlSrc.includes("io.emit('absence:updated'"), null);

  // 観測者＝教務主任 T2026001（全教員分を記入できる権限）、操作者＝システム管理者 T2026000（別ユーザーの操作として受信）
  const KYOMU = 'T2026001';
  const tokenK = await login(KYOMU);
  const tokenOp = await login(ADMIN_CODE);
  const pageK = await openPage(browser, tokenK, KYOMU);
  await pageK.evaluate(() => document.querySelector('.app-sidebar .nav-item[data-tab="dashboard"]').click());
  await sleep(900);

  const absState = (page) => page.evaluate(() => ({
    open: !document.getElementById('absence-modal').classList.contains('hidden'),
    cards: document.getElementById('absence-list').querySelectorAll('[data-absence-delete]').length,
    note: (document.getElementById('absence-filter-note')?.textContent || '').trim(),
    leaveTile: (document.getElementById('dash-absence-leave')?.textContent || '').trim(),
    tripTile: (document.getElementById('dash-absence-trip')?.textContent || '').trim(),
    date: document.getElementById('absence-date')?.value,
    period: document.getElementById('absence-period-select')?.value,
    start: document.getElementById('absence-start-time')?.value,
    end: document.getElementById('absence-end-time')?.value,
    type: document.getElementById('absence-type-select')?.value,
    user: document.getElementById('absence-user-select')?.value,
  }));

  const free = await pickFreeTeachers(todayJst);
  check('6: 本日「年休等・出張」未登録の教員を2人実 DB から発見（登録→取消で後片付けする対象）', free.length >= 2, free.map((f) => f.id));

  if (free.length >= 2) {
    // 6b. モーダル開店時は必ずサーバーへ再取得（前回の表示残し無し）。フィルタ行は フィルタ3ボタン＋件数ラベルだけ
    await pageK.evaluate(() => document.getElementById('dash-absence-leave-tile').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await sleep(800);
    await pageK.evaluate(() => [...document.querySelectorAll('.absence-filter-btn')].find((b) => b.dataset.absenceFilter === 'ALL')?.click());
    await sleep(500);
    const base = await absState(pageK);
    const baseCards = Number(base.note.match(/\((\d+) 件\)/)?.[1] ?? -1);
    const baseLeave = Number((base.leaveTile.match(/(\d+)名/) || [])[1] ?? -1);
    const baseTrip = Number((base.tripTile.match(/(\d+)名/) || [])[1] ?? -1);
    const rowK = await pageK.evaluate(() => {
      const row = document.getElementById('absence-filter-row');
      return {
        buttons: row.querySelectorAll('button').length,
        filterButtons: [...row.querySelectorAll('button')].filter((b) => b.dataset.absenceFilter).length,
        refreshBtn: !!document.getElementById('absence-btn-refresh'),
        refreshIcon: row.querySelectorAll('i[data-lucide="refresh-cw"]').length,
      };
    });
    check('6b: モーダル開店でサーバーの最新一覧が並ぶ（件数ラベルと一覧カードが実測一致。フィルタ3ボタン＋件数ラベルだけ・再読込ボタンと refresh-cw は実測0件）',
      base.open && baseCards >= 0 && base.cards === baseCards && rowK.buttons === 3 && rowK.filterButtons === 3
      && !rowK.refreshBtn && rowK.refreshIcon === 0, { cards: base.cards, note: base.note, rowK });

    // 6c. 他端末（ADMIN）の登録 → absence:updated が届き、再読み込み操作無しに一覧・件数・n名タイルが最新へ
    const add1 = await api('/api/absences', {
      method: 'POST',
      body: { user_id: free[0].id, record_type: 'LEAVE', record_date: todayJst, start_time: '08:30', end_time: '17:00', period_preset: 'FULL' },
      token: tokenOp,
    });
    let live1 = null;
    for (let i = 0; i < 40; i++) {
      live1 = await absState(pageK);
      if (live1.cards === baseCards + 1) break;
      await sleep(100);
    }
    const evK = await getEv(pageK, 'absence:updated');
    const gotAdd = evK.find((x) => x.d?.action === 'record' && String(x.d?.user_id) === String(free[0].id) && x.d?.date === todayJst);
    const toastK = await pageK.evaluate(() => (document.getElementById('toast-container')?.textContent || '').replace(/\s+/g, ' ').trim());
    check('6c: 他端末の登録で absence:updated が届き、モーダル一覧が (n+1) 件へ増える（n名タイルも実測更新・🗓️ トーストは他端末操作に出る）',
      add1.status === 201 && Boolean(gotAdd) && live1.cards === baseCards + 1
      && live1.note === `表示: すべて (${baseCards + 1} 件)` && live1.leaveTile === `${baseLeave + 1}名`
      && toastK.includes('🗓️') && toastK.includes(free[0].name),
      { status: add1.status, cards: live1.cards, note: live1.note, leaveTile: live1.leaveTile, toast: toastK.slice(0, 90) });

    // 6d. 入力中のフォームは live 更新に壊されない（対象日・期間・始终・区分・対象教員が残る）
    await pageK.evaluate((uid) => {
      const s = document.getElementById('absence-start-time');
      const e = document.getElementById('absence-end-time');
      const fire = (el) => el.dispatchEvent(new Event('change', { bubbles: true }));
      s.value = '09:15'; fire(s);
      e.value = '15:30'; fire(e);
      document.getElementById('absence-type-select').value = 'TRIP';
      document.getElementById('absence-user-select').value = uid;
    }, free[1].id);
    const add2 = await api('/api/absences', {
      method: 'POST',
      body: { user_id: free[1].id, record_type: 'TRIP', record_date: todayJst, start_time: '13:00', end_time: '17:00', period_preset: 'PM' },
      token: tokenOp,
    });
    let live2 = null;
    for (let i = 0; i < 40; i++) {
      live2 = await absState(pageK);
      if (live2.cards === baseCards + 2) break;
      await sleep(100);
    }
    check('6d: 入力中のフォームは live 更新で消えない（対象日・期間 CUSTOM・09:15〜15:30・区分 TRIP・対象教員がそのまま残り、一覧は最新へ）',
      add2.status === 201 && live2.cards === baseCards + 2
      && live2.date === todayJst && live2.period === 'CUSTOM' && live2.start === '09:15' && live2.end === '15:30'
      && live2.type === 'TRIP' && String(live2.user) === String(free[1].id), live2);

    // 6e. 他端末の取消（削除）→ 一覧・件数・n名タイルが即座に戻る（入力値は不変）
    const recId1 = add1.json?.record?.id;
    const del1 = await api(`/api/absences/${recId1}`, { method: 'DELETE', token: tokenOp });
    let live3 = null;
    for (let i = 0; i < 40; i++) {
      live3 = await absState(pageK);
      if (live3.cards === baseCards + 1) break;
      await sleep(100);
    }
    const evDel = (await getEv(pageK, 'absence:updated')).find((x) => x.d?.action === 'remove' && String(x.d?.user_id) === String(free[0].id));
    check('6e: 他端末の取消で一覧が (n+1)→n 件へ即座に減る（absence:updated(remove) と n名タイル実測。入力中のフォーム値は不変）',
      del1.status === 200 && Boolean(evDel) && live3.cards === baseCards + 1
      && live3.note === `表示: すべて (${baseCards + 1} 件)` && live3.leaveTile === `${baseLeave}名`
      && live3.start === '09:15' && String(live3.user) === String(free[1].id), live3);

    // 6f. 閉じてからの開店直後の最新取得（閉じている間の他端末変更も開店で反映）
    await pageK.evaluate(() => document.querySelector('#absence-modal .modal-close-x')?.click());
    let closedK = null;
    for (let i = 0; i < 20; i++) {
      closedK = await absState(pageK);
      if (!closedK.open) break;
      await sleep(100);
    }
    const add3 = await api('/api/absences', {
      method: 'POST',
      body: { user_id: free[0].id, record_type: 'TRIP', record_date: todayJst, start_time: '08:30', end_time: '13:00', period_preset: 'AM' },
      token: tokenOp,
    });
    const recId3 = add3.json?.record?.id;
    await pageK.evaluate(() => document.getElementById('dash-absence-trip-tile').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    let live4 = null;
    for (let i = 0; i < 40; i++) {
      live4 = await absState(pageK);
      if (live4.note === `表示: 出張 (${baseTrip + 2} 件)` && live4.cards === baseTrip + 2) break;
      await sleep(100);
    }
    check('6f: 閉じたモーダルを開き直すと直後の他端末登録が再読み込み無しで並ぶ（TRIP フィルタで n0+2 件・件数ラベルと n名タイル実測。6d の TRIP 登録も開店で最新化される）',
      add3.status === 201 && closedK.open === false && live4.open && live4.cards === baseTrip + 2
      && live4.note === `表示: 出張 (${baseTrip + 2} 件)` && live4.tripTile === `${baseTrip + 2}名`, { closedK, live4 });

    // 6g. 後片付け（削除も absence:updated(remove) で伝播し、seed の3件へ戻る）
    const del3 = await api(`/api/absences/${recId3}`, { method: 'DELETE', token: tokenOp });
    const del2 = await api(`/api/absences/${add2.json?.record?.id}`, { method: 'DELETE', token: tokenOp });
    let live5 = null;
    for (let i = 0; i < 40; i++) {
      live5 = await absState(pageK);
      if (live5.note === `表示: 出張 (${baseTrip} 件)` && live5.cards === baseTrip) break;
      await sleep(100);
    }
    check('6g: 後片付けで本日の登録は seed の3件へ戻る（TRIP 一覧は n0 件・n名タイルは観測前の n0 名へ。削除の live 更新で追従）',
      del3.status === 200 && del2.status === 200 && live5.cards === baseTrip
      && live5.note === `表示: 出張 (${baseTrip} 件)` && live5.tripTile === `${baseTrip}名`
      && live5.leaveTile === `${baseLeave}名`, live5);

    await pageK.close();
  }

  await pageA.close();
  await pageB.close();
  await browser.close();

  console.log(`\n合計 ${failures.length}件の失敗`);
  if (failures.length) {
    console.log('=== FAILURES ===');
    failures.forEach((f) => console.log(f));
    process.exit(1);
  }
  console.log('ALL OK');
};

main().catch((e) => {
  console.error('ERROR:', e.message);
  process.exit(1);
});

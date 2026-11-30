/**
 * 職員室向け簡易承認カードのリアルタイム同期 検証プローブ
 *
 * 検証項目:
 *  1. card:created → 起案者と送信対象の両端末へカード情報が届く（カード作成時点でチャットグループは存在しない）
 *  2. card:responded → 回答確定が全端末へ届き、response_count / unanswered_count が実数で伝播する
 *  3. card:chat_opened → 「チャットを開く」で惰性作成された専用スレッド (WORKFLOW) とメンバーが伝播する
 *  4. 専用スレッドは通常チャット一覧へ現れ、カード本文の逆参照 (chat_channels.card_id) が刻まれる
 *  5. card:dismissed（処理済み）は本人のパーソナルルーム (user:<id>) だけに届く。自分一覧から消え、include_dismissed=true（「処理済み」フィルタ）で読める。他人一覧は影響しない。後片付けでマーク残0
 *
 * 実行: node --env-file=.env scripts/test-card-socket.mjs  (ISSystem サーバーが必要 / 3443)
 *  options: UI_BASE=https://127.0.0.1:3443 CARD_PROBE_PASS=password123
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';
import { Client } from 'pg';
import config from '../config/default.js';
import './no-proxy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const PASS = process.env.CARD_PROBE_PASS || 'password123';
const CA = [fs.readFileSync(path.join(ROOT, 'certs', 'issystem-ca.crt'))];

const results = [];
let failures = 0;
const record = (name, ok, detail = '') => {
  results.push(`${ok ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`);
  if (!ok) failures += 1;
};

/** CA を渡す API 呼び出し（自己署名チェーンを弾かない） */
function caFetch(url, opts = {}) {
  const u = new URL(url);
  const useHttps = u.protocol === 'https:';
  const mod = useHttps ? https : http;
  return new Promise((resolve, reject) => {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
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
      res.on('end', () =>
        resolve({ status: res.statusCode, text: d, json: async () => JSON.parse(d || '{}') })
      );
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

/** 実 JWT で Socket.io 接続を確立し、イベントを蓄積する（CA は明示。NODE_EXTRA_CA_CERTS は使わない） */
function connectClient(token) {
  return new Promise((resolve, reject) => {
    const socket = io(BASE, {
      transports: ['polling', 'websocket'],
      auth: { token },
      ca: CA,
      agentOptions: { maxCachedSessions: 0 },
      reconnection: false,
      timeout: 8000,
    });
    const events = [];
    socket.onAny((event, payload) => events.push({ event, payload }));
    socket.on('connect', () => resolve({ socket, events }));
    socket.on('connect_error', (err) => reject(err));
    setTimeout(() => reject(new Error('connect timeout')), 15000);
  });
}

/** 行動マーカーより後に届いたイベントを待つ（REST 応答より前に届くことがあるため、事前の件数で区切る） */
async function waitForEvent(client, event, marker, timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const found = client.events.slice(marker).filter((e) => e.event === event);
    if (found.length) return found[found.length - 1];
    await new Promise((r) => setTimeout(r, 120));
  }
  return null;
}

async function login(staffCode) {
  const res = await caFetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ staff_code: staffCode, password: PASS }),
  });
  const body = await res.json().catch(() => ({}));
  if (!body.token) throw new Error(`ログイン失敗 ${staffCode} (${res.status})`);
  return body.token;
}

async function main() {
  const creator = await login('T2026001'); // kyomu01
  const target = await login('T2026002'); // t-tanaka

  const creatorClient = await connectClient(creator);
  const targetClient = await connectClient(target);

  // --- 1. card:created（この時点でチャットグループは作らない） ---
  const markCreateA = creatorClient.events.length;
  const markCreateB = targetClient.events.length;
  const createRes = await caFetch(`${BASE}/api/approvals/cards`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${creator}` },
    body: JSON.stringify({
      card_type: 'ATTENDANCE',
      title: 'Probe 出欠確認',

      body: 'probe card socket events',
      targetUserIds: ['t-tanaka'],
      target_all: false,
    }),
  });
  const created = await createRes.json().catch(() => ({}));
  const cardId = created?.card?.id;
  record('カード作成 REST が 201', createRes.status === 201 && Boolean(cardId), `status=${createRes.status}`);
  record(
    'カード作成時点でチャットスレッド未生成 (chat_opened=false / chat_channel_id=null)',
    created?.card?.chat_opened === false && created?.card?.chat_channel_id === null,
    JSON.stringify({ chat_opened: created?.card?.chat_opened, chat_channel_id: created?.card?.chat_channel_id })
  );

  const createdEventA = await waitForEvent(creatorClient, 'card:created', markCreateA);
  const createdEventB = await waitForEvent(targetClient, 'card:created', markCreateB);
  record(
    'card:created が起案者・送信対象の両端末へ届く',
    Boolean(createdEventA?.payload?.card?.id === cardId && createdEventB?.payload?.card?.id === cardId),
    `A=${createdEventA?.payload?.card?.id} B=${createdEventB?.payload?.card?.id}`
  );

  // --- 2. card:responded ---
  const markRespA = creatorClient.events.length;
  const markRespB = targetClient.events.length;
  const respondRes = await caFetch(`${BASE}/api/approvals/cards/${cardId}/respond`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${target}` },
    body: JSON.stringify({ choice: 'ATTEND', comment: 'Probe 参加します' }),
  });
  const responded = await respondRes.json().catch(() => ({}));
  record(
    '回答 REST が 201 で response_count=1・unanswered_count=0',
    respondRes.status === 201 && responded?.card?.response_count === 1 && responded?.card?.unanswered_count === 0,
    `status=${respondRes.status} ${JSON.stringify(responded?.card)}`
  );

  const respondedEventA = await waitForEvent(creatorClient, 'card:responded', markRespA);
  const respondedEventB = await waitForEvent(targetClient, 'card:responded', markRespB);
  record(
    'card:responded が全端末へ届き、一言コメントと集計が実数で伝播する',
    respondedEventA?.payload?.card_id === cardId &&
      respondedEventA?.payload?.response?.comment === 'Probe 参加します' &&
      respondedEventA?.payload?.response_count === 1 &&
      respondedEventB?.payload?.response?.choice === 'ATTEND',
    `A=${JSON.stringify(respondedEventA?.payload?.response)} B=${JSON.stringify(respondedEventB?.payload?.response)}`
  );

  // --- 3. card:chat_opened（惰性作成。メンバーは起案者＋送信対象） ---
  const markChatA = creatorClient.events.length;
  const markChatB = targetClient.events.length;
  const chatRes = await caFetch(`${BASE}/api/approvals/cards/${cardId}/chat`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${target}` },
    body: JSON.stringify({}),
  });
  const chatOpened = await chatRes.json().catch(() => ({}));
  const channelId = chatOpened?.channel?.id;
  const memberIds = (chatOpened?.member_ids || []).map(String).sort();
  record(
    'チャット惰性作成 REST が 201 / 部屋タイプ WORKFLOW / メンバーは起案者＋送信対象',
    chatRes.status === 201 &&
      chatOpened?.channel?.type === 'WORKFLOW' &&
      memberIds.join(',') === 'kyomu01,t-tanaka',
    `status=${chatRes.status} type=${chatOpened?.channel?.type} members=${memberIds.join(',')}`
  );

  const chatEventA = await waitForEvent(creatorClient, 'card:chat_opened', markChatA);
  const chatEventB = await waitForEvent(targetClient, 'card:chat_opened', markChatB);
  record(
    'card:chat_opened が両端末へ届き、channel_id が一致する',
    chatEventA?.payload?.channel_id === channelId && chatEventB?.payload?.channel_id === channelId,
    `A=${chatEventA?.payload?.channel_id} B=${chatEventB?.payload?.channel_id} expected=${channelId}`
  );

  // --- 4. 専用スレッドは通常チャット一覧に出り、カード本文を逆参照できる ---
  const channelsRes = await caFetch(`${BASE}/api/chat/channels`, { headers: { Authorization: `Bearer ${target}` } });
  const channelsBody = await channelsRes.json().catch(() => ({}));
  const channels = channelsBody?.channels || channelsBody?.data || [];
  record(
    '専用スレッドは通常チャット一覧へ現れる',
    channels.some((c) => c.id === channelId),
    `channels=${channels.map((c) => c.id).join(',')}`
  );

  const cardByChannel = await caFetch(`${BASE}/api/approvals/cards/${cardId}/chat`, {
    headers: { Authorization: `Bearer ${creator}` },
  });
  const statusBody = await cardByChannel.json().catch(() => ({}));
  record(
    'カードから専用スレッドを参照できる（opened=true / channel_id 一致）',
    statusBody?.opened === true &&
      statusBody?.channel?.id === channelId &&
      statusBody?.card?.body === 'probe card socket events',
    JSON.stringify({ opened: statusBody?.opened, channel: statusBody?.channel?.id })
  );

  // --- 5. card:dismissed（処理済みは個人マーク＝本人のパーソナルルームだけに届く）---
  const markDisA = creatorClient.events.length;
  const markDisB = targetClient.events.length;
  const dismissRes = await caFetch(`${BASE}/api/approvals/cards/${cardId}/dismiss`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${target}` },
    body: JSON.stringify({}),
  });
  const dismissBody = await dismissRes.json().catch(() => ({}));
  record(
    '回答済みの対象メンバーの処理済み REST が 201（dismissed=true / reused=false）',
    dismissRes.status === 201 && dismissBody?.dismissed === true && dismissBody?.reused === false && Boolean(dismissBody?.dismissed_at),
    `status=${dismissRes.status} reused=${dismissBody?.reused}`
  );

  const dismissEventB = await waitForEvent(targetClient, 'card:dismissed', markDisB);
  const dismissEventsA = creatorClient.events.slice(markDisA).filter((e) => e.event === 'card:dismissed');
  record(
    'card:dismissed は本人の部屋 (user:t-tanaka) だけに届き、起案者 (user:kyomu01) の部屋へは届かない（処理済みは個人マーク）',
    dismissEventB?.payload?.card_id === cardId &&
      dismissEventB?.payload?.user_id === 't-tanaka' &&
      dismissEventB?.payload?.dismissed === true &&
      dismissEventsA.length === 0,
    `B=${JSON.stringify(dismissEventB?.payload)} A件=${dismissEventsA.length}`
  );

  const targetListRes = await caFetch(`${BASE}/api/approvals/cards`, { headers: { Authorization: `Bearer ${target}` } });
  const targetListBody = await targetListRes.json().catch(() => ({}));
  const targetCards = targetListBody?.cards || [];
  const creatorListRes = await caFetch(`${BASE}/api/approvals/cards`, { headers: { Authorization: `Bearer ${creator}` } });
  const creatorListBody = await creatorListRes.json().catch(() => ({}));
  const creatorCards = creatorListBody?.cards || [];
  record(
    '処理済みで対象者自身の一般一覧からカードが消える。起案者一覧は影響しない（他人の画面は変わらない）',
    !targetCards.some((c) => c.id === cardId) && creatorCards.some((c) => c.id === cardId),
    `target=${targetCards.length}件 creator=${creatorCards.length}件`
  );

  const dismViewRes = await caFetch(`${BASE}/api/approvals/cards?include_dismissed=true`, {
    headers: { Authorization: `Bearer ${target}` },
  });
  const dismViewBody = await dismViewRes.json().catch(() => ({}));
  const dismCard = (dismViewBody?.cards || []).find((c) => c.id === cardId);
  record(
    'include_dismissed=true（「処理済み」フィルタ）で自分の処理済みカードが my_dismissed_at と共に読める',
    Boolean(dismCard) && Boolean(dismCard?.my_dismissed_at) && dismCard.my_dismissed_at > '2020-01-01',
    JSON.stringify({ id: dismCard?.id, my_dismissed_at: dismCard?.my_dismissed_at })
  );

  const undismissRes = await caFetch(`${BASE}/api/approvals/cards/${cardId}/dismiss`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${target}` },
  });
  const undismissBody = await undismissRes.json().catch(() => ({}));
  const backListRes = await caFetch(`${BASE}/api/approvals/cards`, { headers: { Authorization: `Bearer ${target}` } });
  const backBody = await backListRes.json().catch(() => ({}));
  record(
    'DELETE（「処理済みから戻す」）でマークが消え、対象者の一般一覧へカードが戻る',
    undismissRes.status === 200 && undismissBody?.dismissed === false && (backBody?.cards || []).some((c) => c.id === cardId),
    `status=${undismissRes.status}`
  );

  const db = new Client(config.db);
  await db.connect();
  const backRef = await db.query(`SELECT card_id FROM chat_channels WHERE id = $1`, [channelId]);
  record(
    'chat_channels.card_id にカードが刻まれ、専用チャットの冒頭固定表示へ使える',
    backRef.rows[0]?.card_id === cardId,
    `card_id=${backRef.rows[0]?.card_id}`
  );
  const dismLeft = await db.query(
    `SELECT COUNT(*)::int AS n FROM simple_card_dismissals WHERE card_id = $1 AND user_id IN ('t-tanaka','kyomu01')`,
    [cardId]
  );
  record(
    '後片付け：プローブが作った処理済みマークは取り消され DB に残らない（残0）',
    dismLeft.rows[0].n === 0,
    `n=${dismLeft.rows[0].n}`
  );
  await db.end();

  creatorClient.socket.close();
  targetClient.socket.close();

  console.log('\n===== Simple Card Socket Probe =====');
  results.forEach((r) => console.log(r));
  console.log('A events:', JSON.stringify(creatorClient.events.map((e) => e.event)));
  console.log('B events:', JSON.stringify(targetClient.events.map((e) => e.event)));
  console.log(`\n合計 ${results.length} 件 / 失敗 ${failures} 件`);
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error('プローブ実行エラー:', err);
  process.exit(1);
});



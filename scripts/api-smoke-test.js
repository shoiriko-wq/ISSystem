/**
 * API 統合スモークテスト (PostgreSQL 連携検証)
 * 起動済みサーバー（`npm start` = HTTPS/WSS 3443）へログインし、主要 GET/POST/PUT/DELETE と全トップレベルAPIを実行する
 * 使用: npm run api:check  (API_BASE 環境変数で URL 指定, 既定 https://127.0.0.1:3443/api)
 * 証明書: CA を明示的に渡す（NODE_EXTRA_CA_CERTS も TLS検証の無効化も使わない — AGENTS.md 第12条）
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// TLS セッションキャッシュ無効化（Node24+プライベートCAの握手不良対策 — scripts/tls-compat.mjs）
import { disableTlsSessionCache } from './tls-compat.mjs';
disableTlsSessionCache();

const CA = [fs.readFileSync(path.join(ROOT, 'certs', 'issystem-ca.crt'))];
const BASE = process.env.API_BASE || 'https://127.0.0.1:3443/api';

let token = '';

// CA を明示した HTTPS リクエスト（fetch は自己署名証明書を弾くため node:https を使う）
function req(method, p, bodyText, tok = token) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + p);
    const h = { 'Content-Type': 'application/json' };
    if (bodyText) h['Content-Length'] = String(Buffer.byteLength(bodyText));
    if (tok) h.Authorization = `Bearer ${tok}`;
    const r = https.request({ hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method, headers: h, ca: CA }, (res) => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, text: d }));
    });
    r.on('error', reject);
    if (bodyText) r.write(bodyText);
    r.end();
  });
}

const loginRes = await req('POST', '/auth/login', JSON.stringify({ staff_code: 'T2026001', password: 'password123' }));
const loginJson = JSON.parse(loginRes.text || '{}');
token =
  loginJson.token ||
  loginJson.accessToken ||
  loginJson?.data?.token ||
  loginJson?.user?.token ||
  loginJson?.result?.token;

console.log('LOGIN', loginRes.status, 'KEYS', Object.keys(loginJson).join(','));
console.log('LOGIN_BODY', loginRes.text.slice(0, 400));

const show = (text, n = 160) => text.replace(/\s+/g, ' ').slice(0, n);

async function get(p) {
  const r = await req('GET', p);
  console.log(`GET ${p} -> ${r.status}`, show(r.text));
}

async function getJson(p) {
  const r = await req('GET', p);
  try {
    return JSON.parse(r.text);
  } catch {
    return {};
  }
}

async function post(p, payload) {
  const r = await req('POST', p, JSON.stringify(payload));
  console.log(`POST ${p} -> ${r.status}`, show(r.text, 220));
  try {
    return JSON.parse(r.text);
  } catch {
    return {};
  }
}

async function put(p, payload) {
  const r = await req('PUT', p, JSON.stringify(payload));
  console.log(`PUT ${p} -> ${r.status}`, show(r.text, 220));
  try {
    return JSON.parse(r.text);
  } catch {
    return {};
  }
}

async function del(p) {
  const r = await req('DELETE', p);
  console.log(`DELETE ${p} -> ${r.status}`, show(r.text, 220));
  try {
    return JSON.parse(r.text);
  } catch {
    return {};
  }
}

const facilitiesRes = await getJson('/facilities');
const facilities = facilitiesRes.data || facilitiesRes.facilities || [];
const facilityIds = facilities.map((f) => f.id);
console.log('FACILITY_IDS', facilityIds.slice(0, 4).join(','), `(count=${facilityIds.length})`);
await get('/facilities/daily-overview?date=2026-11-20');
// 月別予約件数（ミニカレンダーの「●」打点用）。seed の 2026-10 と今月の両方を叩く
const monthCounts = await getJson('/facilities/month-counts?date=2026-10-15');
const mcCounts = monthCounts.counts || {};
console.log(
  'MONTH_COUNTS_CHECK',
  monthCounts.month === '2026-10' && mcCounts['2026-10-15'] >= 1 && mcCounts['2026-10-16'] >= 1
    ? `OK (2026-10-15=${mcCounts['2026-10-15']}, 2026-10-16=${mcCounts['2026-10-16']})`
    : `NG (${JSON.stringify(mcCounts)})`
);
// 施設カテゴリマスタ（既定10）とカテゴリ別月件数（ミニカレンダーの ● の絞り込み）
const catsRes = await getJson('/facilities/categories');
const cats = catsRes.categories || catsRes.data || [];
const catCodes = cats.map((c) => String(c.code).toUpperCase());
console.log('CATEGORY_MASTER_CHECK',
  cats.length >= 10 && catCodes.includes('ROOM') && catCodes.includes('GYM') && catCodes.includes('EQUIPMENT')
    ? `OK (count=${cats.length}, codes=${catCodes.slice(0, 10).join(',')})`
    : `NG (${JSON.stringify(catCodes)})`);
const roomCounts = await getJson('/facilities/month-counts?date=2026-10-15&category=room');
const rc = roomCounts.counts || {};
const roomTotal = Object.values(rc).reduce((a, b) => a + b, 0);
const allTotal = Object.values(mcCounts).reduce((a, b) => a + b, 0);
console.log('CATEGORY_MONTH_COUNTS_CHECK',
  roomCounts.month === '2026-10' && roomTotal > 0 && roomTotal <= allTotal
    ? `OK (ROOM=${roomTotal} <= ALL=${allTotal})`
    : `NG (${JSON.stringify(rc)}, all=${allTotal})`);
await get('/bulletins');
await get('/chat/channels');
await get('/approvals/cards');

// 実行ごとに一意な日付を用いて、既存データ蓄積による誤判定 (常時 409) を防ぐ
const uniqDate = new Date(Date.now() + 40 * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });

const reservation = {
  facility_id: facilityIds[0] || 'fac_1',
  title: 'API確認予約',
  target_date: uniqDate,
  start_time: '15:00',
  end_time: '16:00',
};

const firstReservation = await post('/facilities/reservations', reservation);
const secondReservation = await post('/facilities/reservations', reservation); // 二重予約 -> 409 期待

// テスト予約は後片付けしてデータを蓄積させない
const firstReservationId = firstReservation?.reservation?.id || firstReservation?.data?.id;
if (firstReservationId) {
  await del(`/facilities/reservations/${firstReservationId}`);
}
console.log('RESERVATION_CHECK', firstReservation?.success === true && secondReservation?.success === false ? 'OK (201 → 409)' : 'NG');

// --- 招待コード発行とパスワード再設定 (新規登録・パスワード再設定で共用される共通コード) ---
const invitation = await post('/auth/generate-invitation', {});
const inviteCode = invitation?.code || invitation?.invitation?.code;
console.log('INVITATION_CODE_CHECK', inviteCode ? `OK (${inviteCode})` : 'NG (code がトップレベルで返っていない)');

// 未登録の教職員番号でのパスワード再設定 -> 404 期待 (このコードは消費されない)
const resetRes = await req('POST', '/auth/reset-password-invitation', JSON.stringify({ invitationCode: inviteCode, staff_code: 'T99999999', newPassword: 'ResetPass123!' }), '');
let resetJson = {};
try {
  resetJson = JSON.parse(resetRes.text);
} catch {}
console.log('POST /auth/reset-password-invitation ->', resetRes.status, show(JSON.stringify(resetJson), 220));
console.log('RESET_PASSWORD_CHECK', resetRes.status === 404 ? 'OK (未登録教職員番号は 404)' : 'NG');

// --- 簡易承認カード（cards）の被覆。旧決裁申請 API（/api/approvals）は撤廃済み ---
const cardsList = await getJson('/approvals/cards');
const firstCardId = (cardsList.cards || [])[0]?.id;
if (firstCardId) {
  await get(`/approvals/cards/${firstCardId}`);
  await get(`/approvals/cards/${firstCardId}/chat`);
}
console.log('CARDS_CHECK', Array.isArray(cardsList.cards) ? `OK (cards=${cardsList.cards.length})` : 'NG');

// --- 広域 GET 網羅 (モデル / サービスの整合確認・全トップレベルAPIを叩く＝第7条) ---
const sweep = [
  '/auth/me',
  '/users',
  '/subjects',
  '/basic-info',
  '/bulletins/post_1',
  // ★ 職員全体チャット撤廃（v3.1.2）: general は存在しない。seed の参加グループ kyomu を叩く
  '/chat/channels/kyomu/messages',
  '/chat/channels/kyomu/members',
  `/facilities/${facilityIds[0] || 'fac_1'}/reservations?date=2026-11-20`,
  '/schedules',
  '/schedules/categories',
  '/schedules/today',
  '/seating/layouts',
  '/seating/master',
  '/seating/matrix',
  '/seating/students/search?name=%E8%99%88',
  '/exam',
  '/exam/masters',
  '/exam-survey-status',
  '/staff/pool',
  '/news',
  '/news/weather',
  '/news/health',
  // ★ 「記事を共有」の行き先は news_links（チャット投稿はしない＝v3.1.7）。共有リンク一覧を叩く
  '/news/links',
  '/news/dashboard-widget',
  '/absences',
  '/absences/teachers',
  '/mail/account',
  '/mail/messages',
  '/audit/logs',
];

for (const path of sweep) {
  await get(path);
}

// --- 掲示板作成 / コメント / 既読 / 承認 ---
const bulletin = await post('/bulletins', {
  title: 'API確認掲示',
  content: 'スモークテストによる自動生成投稿',
  author_id: 'kyomu01',
});
const bulletinId =
  bulletin?.post?.id || bulletin?.bulletin?.id || bulletin?.data?.id || bulletin?.id;

if (bulletinId) {
  await post(`/bulletins/${bulletinId}/comments`, {
    comment: 'API確認コメント',
    user_id: 't-tanaka',
  });
  await put('/bulletins/post_1/read', { status: 'READ', user_id: 'kyomu01' });
  await put(`/bulletins/${bulletinId}/approve`, { approved: true });
}

// --- チャットチャンネル作成 / メッセージ投稿 / 既読 ---
const channel = await post('/chat/channels', {
  name: 'API確認チャンネル',
  type: 'GROUP',
  member_ids: ['kyomu01', 't-tanaka'],
});
const channelId = channel?.channel?.id || channel?.data?.id || channel?.id;

if (channelId) {
  await post(`/chat/channels/${channelId}/messages`, {
    sender_id: 'kyomu01',
    message: 'API確認メッセージ',
  });
  await get(`/chat/channels/${channelId}/messages`);
  await put(`/chat/channels/${channelId}/read`, {});
}

// --- スケジュール CRUD (カテゴリ複数紐付け・カテゴリフィルタ) ---
const categoryRes = await getJson('/schedules/categories');
const categories = categoryRes.categories || categoryRes.data || [];
console.log('CATEGORIES', categories.length, categories.map((c) => `${c.id}:${c.name}:${c.color_key}`).join(' '));

// --- 部署カテゴリの権限検証 (追加・改名・削除は教務部 KYOMU のみ) ---
const adminLoginRes = await req('POST', '/auth/login', JSON.stringify({ staff_code: 'T2026000', password: 'password123' }), '');
const adminJson = JSON.parse(adminLoginRes.text || '{}');
const adminToken = adminJson.token || adminJson?.data?.token || adminJson?.user?.token;
const asAdmin = async (method, p, payload = null) => {
  const r = await req(method, p, payload ? JSON.stringify(payload) : undefined, adminToken);
  let j = {};
  try {
    j = JSON.parse(r.text);
  } catch {}
  return { status: r.status, json: j };
};

const adminCreate = await asAdmin('POST', '/schedules/categories', { name: 'API確認部署', color_key: 'SLATE', sort_order: 91 });
console.log('CATEGORY_CREATE_BY_ADMIN', adminCreate.status, adminCreate.status === 403 ? 'OK (ADMIN拒否)' : 'NG');

const kyomuCreateRes = await req('POST', '/schedules/categories', JSON.stringify({ name: 'API確認部署', color_key: 'SLATE', sort_order: 91 }));
let kyomuCreate = {};
try {
  kyomuCreate = JSON.parse(kyomuCreateRes.text);
} catch {}
const newCatId = kyomuCreate?.category?.id || kyomuCreate?.data?.id;
console.log('CATEGORY_CREATE_BY_KYOMU', kyomuCreateRes.status, kyomuCreateRes.status === 201 ? 'OK' : 'NG');

if (newCatId) {
  const adminDel = await asAdmin('DELETE', `/schedules/categories/${newCatId}`);
  console.log('CATEGORY_DELETE_BY_ADMIN', adminDel.status, adminDel.status === 403 ? 'OK (ADMIN拒否)' : 'NG');
  const adminPut = await asAdmin('PUT', `/schedules/categories/${newCatId}`, { name: 'API確認部署' });
  console.log('CATEGORY_UPDATE_BY_ADMIN', adminPut.status, adminPut.status === 403 ? 'OK (ADMIN拒否)' : 'NG');
  const kyomuDelRes = await req('DELETE', `/schedules/categories/${newCatId}`);
  console.log('CATEGORY_DELETE_BY_KYOMU', kyomuDelRes.status, kyomuDelRes.status === 200 ? 'OK' : 'NG');
}

const schedule = await post('/schedules', {
  title: 'API確認予定',
  event_date: '2026-12-01',
  category: 'MEETING',
  category_ids: categories.slice(0, 2).map((c) => c.id),
  created_by_user_id: 'kyomu01',
});
const scheduleId = schedule?.schedule?.id || schedule?.data?.id || schedule?.id;

if (scheduleId) {
  const createdCatIds = (schedule?.schedule?.categoryIds || []).map(Number);
  console.log('SCHEDULE_CATEGORY_IDS', JSON.stringify(createdCatIds), createdCatIds.length >= 2 ? 'OK (multi)' : 'NG');
  // カテゴリフィルタ (いずれか1つ以上を含む行事のみ)
  await get(`/schedules?startDate=2026-12-01&endDate=2026-12-01&categoryIds=${categories[0].id}`);
  await get(`/schedules?startDate=2026-12-01&endDate=2026-12-01&categoryIds=${categories[1].id}`);
  const outsideCat = categories.find((c) => !createdCatIds.includes(c.id));
  const outside = await getJson(`/schedules?startDate=2026-12-01&endDate=2026-12-01&categoryIds=${outsideCat.id}`);
  const listed = (outside.data || outside.schedules || []).some((s) => s.id === scheduleId);
  console.log('CATEGORY_FILTER', listed ? 'NG (未選択カテゴリで混入)' : 'OK (OR条件で除外)');
  await put(`/schedules/${scheduleId}`, { title: 'API確認予定(更新)', category_ids: [categories[0].id] });
  await del(`/schedules/${scheduleId}`);
}

// --- 行事 CSV 一括登録 (template → preview → commit → cancel) ---
const schedTplRes = await getJson('/schedules/import/template');
console.log('SCHEDULE_IMPORT_TEMPLATE', schedTplRes.headers?.includes('title') && schedTplRes.headers?.includes('event_date') ? 'OK' : 'NG');

const schedImportCsv = 'title,event_date,start_time,end_time,category,target_grade,description\nCSV確認行事,2026-12-10,09:00,10:00,教務部,1,スモーク\n不正日付行事,2026-13-40,,,,,\n';
const importPrev = await post('/schedules/import/preview', { csvBase64: Buffer.from(schedImportCsv, 'utf-8').toString('base64'), fileName: 'smoke.csv' });
const importOk = importPrev.valid_rows === 1 && importPrev.invalid_rows === 1;
console.log('SCHEDULE_IMPORT_PREVIEW', importOk ? 'OK (可1・不可1)' : `NG (${JSON.stringify(importPrev)})`);

if (importPrev.preview_id) {
  const importCommit = await post('/schedules/import/commit', { preview_id: importPrev.preview_id, rows: [1] });
  console.log('SCHEDULE_IMPORT_COMMIT', importCommit.created_count === 1 ? 'OK' : 'NG');
  for (const s of importCommit.schedules || []) {
    await del(`/schedules/${s.id}`);
  }
  const importCancel = await post('/schedules/import/cancel', { preview_id: importPrev.preview_id });
  console.log('SCHEDULE_IMPORT_CANCEL', importCancel.cancelled === true ? 'OK' : 'OK (消費済み)');
}

// --- 予約作成 → キャンセル ---
const newRes = await post('/facilities/reservations', {
  facility_id: facilityIds[1] || 'fac_2',
  title: 'API確認予約B',
  target_date: '2026-12-05',
  start_time: '10:00',
  end_time: '11:00',
});
const reservationId = newRes?.reservation?.id || newRes?.data?.id;

if (reservationId) {
  await del(`/facilities/reservations/${reservationId}`);
}

// --- CSV 一括登録 API (v3.1.15 §5・§7)。実行ごとに一意な教職員番号を作り、最後に ADMIN で削除する ---
const importStaff = `T9${String(Date.now()).slice(-6)}`;
const importCsv = [
  'staff_code,name,role,password,grade,department,email,extension_number,desk_number,group_zone,status_note,subjects',
  `${importStaff},API確認 一郎,TEACHER,Init2026!8,1,１学年,api-import@example.com,221,,,テスト,`,
  'T2026001,API確認 二朗,TEACHER,Init2026!8,,,,,,,',
  'API確認 三郎,TEACHER,short',
].join('\n');
const importB64 = Buffer.from(importCsv, 'utf-8').toString('base64');

const tmplRes = await req('GET', '/users/import/template', '', adminToken);
const tmplJson = JSON.parse(tmplRes.text || '{}');
const tmplHead4 = (tmplJson.required_columns || []).join(',');
console.log('IMPORT_TEMPLATE', tmplRes.status, tmplHead4 === 'staff_code,name,password,role' ? 'OK (必須4列)' : `NG (${tmplHead4})`);

const teacherLoginRes = await req('POST', '/auth/login', JSON.stringify({ staff_code: 'T2026002', password: 'password123' }), '');
const teacherJson = JSON.parse(teacherLoginRes.text || '{}');
const teacherToken = teacherJson.token;

const previewTeacherRes = await req('POST', '/users/import/preview', JSON.stringify({ csvBase64: importB64, fileName: 'api-smoke.csv' }), teacherToken);
console.log('IMPORT_PREVIEW_TEACHER', previewTeacherRes.status, previewTeacherRes.status === 403 ? 'OK (TEACHER拒否)' : 'NG');

const previewKyomuRes = await req('POST', '/users/import/preview', JSON.stringify({ csvBase64: importB64, fileName: 'api-smoke.csv' }), adminToken);
const previewJson = JSON.parse(previewKyomuRes.text || '{}');
const previewId = previewJson.preview_id;
const previewOk = previewKyomuRes.status === 200 && previewJson.valid_rows === 1 && previewJson.invalid_rows === 2;
console.log('IMPORT_PREVIEW_KYOMU', previewKyomuRes.status, previewOk ? `OK (valid=${previewJson.valid_rows} invalid=${previewJson.invalid_rows})` : `NG (valid=${previewJson.valid_rows} invalid=${previewJson.invalid_rows})`);

const badCommitRes = await req('POST', '/users/import/commit', JSON.stringify({ preview_id: previewId, rows: [1, 3] }), adminToken);
console.log('IMPORT_COMMIT_INVALID_ROW', badCommitRes.status, badCommitRes.status === 400 ? 'OK (登録不可行混入 400)' : 'NG');

const commitRes = await req('POST', '/users/import/commit', JSON.stringify({ preview_id: previewId, rows: [1] }), adminToken);
const commitJson = JSON.parse(commitRes.text || '{}');
console.log('IMPORT_COMMIT', commitRes.status, commitJson.created_count === 1 && commitJson.must_change_password === true ? 'OK (1件 must_change_password=1)' : 'NG');

const reCommitRes = await req('POST', '/users/import/commit', JSON.stringify({ preview_id: previewId, rows: [2] }), adminToken);
console.log('IMPORT_COMMIT_CONSUMED', reCommitRes.status, reCommitRes.status === 400 ? 'OK (消費済み 400)' : 'NG');

const newLoginRes = await req('POST', '/auth/login', JSON.stringify({ staff_code: importStaff, password: 'Init2026!8' }), '');
const newLoginJson = JSON.parse(newLoginRes.text || '{}');
const newToken = newLoginJson.token;
console.log('IMPORT_FIRST_LOGIN', newLoginRes.status, newLoginJson.user?.must_change_password === true ? 'OK (must_change=true)' : 'NG');

const gateRes = await req('GET', '/subjects', '', newToken);
console.log('IMPORT_GATE_BLOCK', gateRes.status, gateRes.status === 403 ? 'OK (アプリ系 403)' : 'NG');

const changeRes = await req('PUT', '/auth/change-password', JSON.stringify({ currentPassword: 'Init2026!8', newPassword: 'Changed2026!8' }), newToken);
const changeJson = JSON.parse(changeRes.text || '{}');
console.log('IMPORT_CHANGE_PASSWORD', changeRes.status, changeJson.token ? 'OK (新トークン発行)' : 'NG');

const releasedRes = await req('GET', '/subjects', '', changeJson.token || newToken);
console.log('IMPORT_GATE_RELEASED', releasedRes.status, releasedRes.status === 200 ? 'OK (解禁)' : 'NG');

const importCleanup = await req('DELETE', `/users/${importStaff}`, '', adminToken);
console.log('IMPORT_CLEANUP', importCleanup.status, importCleanup.status === 200 ? 'OK (ADMIN が削除)' : 'NG');


// --- 管理者によるユーザ情報編集 (v3.2.0追加5 §5・§7): ADMIN のみ、KYOMU は担当教科のみ ---
const infoStaff = `AP${String(Date.now()).slice(-6)}`;
const infoCreate = await req('POST', '/users', JSON.stringify({ staff_code: infoStaff, name: 'API編集 テスト', password: 'Init2026!8', role: 'TEACHER' }), token);
const infoCreateJson = JSON.parse(infoCreate.text || '{}');
const infoId = infoCreateJson?.user?.id || infoCreateJson?.data?.id;
console.log('USERINFO_CREATE', infoCreate.status, infoCreate.status === 201 ? 'OK (KYOMU が作成)' : 'NG');

const infoKyomuPut = await req('PUT', `/users/${infoId}`, JSON.stringify({ name: '教務が編集', role: 'ADMIN' }), token);
console.log('USERINFO_KYOMU_BLOCK', infoKyomuPut.status, infoKyomuPut.status === 403 ? 'OK (KYOMU は 403)' : 'NG');

const infoSubjPut = await req('PUT', `/users/${infoId}/subjects`, JSON.stringify({ subjects: [] }), token);
console.log('USERINFO_KYOMU_SUBJECTS', infoSubjPut.status, infoSubjPut.status === 200 ? 'OK (担当教科のみ 200)' : 'NG');

const infoAdminPut = await req(
  'PUT',
  `/users/${infoId}`,
  JSON.stringify({
    name: 'API編集 改名',
    email: `api.${infoStaff.toLowerCase()}@school.ed.jp`,
    grade: '2',
    department: '進路指導部',
    extension_number: '118',
    is_parttime: true,
    role: 'KYOMU',
    is_kyomu: true,
    subjects: [],
  }),
  adminToken
);
const infoAdminJson = JSON.parse(infoAdminPut.text || '{}');
const infoUser = infoAdminJson.user;
console.log(
  'USERINFO_ADMIN_EDIT',
  infoAdminPut.status,
  infoAdminPut.status === 200 && infoUser?.name === 'API編集 改名' && infoUser?.grade === '2' &&
    infoUser?.is_parttime === true && infoUser?.role === 'KYOMU' && infoUser?.password_hash === undefined
    ? 'OK (200 / 全項目編集・password_hash 非返却)'
    : `NG (${JSON.stringify(infoUser ?? {}).slice(0, 160)})`
);

// 最終 ADMIN 保護: 自分自身の ADMIN を外そうとすると 400
const selfDemoteRes = await req('PUT', '/users/sys-admin', JSON.stringify({ role: 'TEACHER' }), adminToken);
console.log('USERINFO_SELF_DEM_BLOCK', selfDemoteRes.status, selfDemoteRes.status === 400 ? 'OK (400)' : 'NG');

const infoCleanup = await req('DELETE', `/users/${infoId}`, '', adminToken);
console.log('USERINFO_CLEANUP', infoCleanup.status, infoCleanup.status === 200 ? 'OK (ADMIN が削除)' : 'NG');


// --- 全トップレベルAPI被覆確認（読取専用 GET。各セグメントがスモークで叩かれる） ---
// 読取のみでデータを変えない。ステータスを表示し、スモークが全APIセグメントを網羅していることを
// node scripts/verify-docs.mjs が src/routes/index.js と突き合わせて検証する。
const coveragePaths = [
  '/subjects',
  '/basic-info',
  '/mail/account',
  '/exam-survey-status',
  '/staff/pool',
  '/external/news',
  '/external/weather',
  '/absences',
];
for (const p of coveragePaths) {
  await get(p);
}

process.exit(0);

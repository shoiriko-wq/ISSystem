/**
 * 施設・備品予約 API 統合テスト (PostgreSQL 連携)
 * 二重予約の 409 Conflict とソフトキャンセルを検証する
 */
import request from 'supertest';
import app from '../src/app.js';
import { loginToken, bearer, pickId, closePool } from './helpers.js';

let reservationId = null;

const uniqueSlot = {
  facility_id: 'fac_1',
  title: 'Jest確認予約',
  target_date: '2027-01-15',
  start_time: '09:00',
  end_time: '10:00',
};

describe('Facility Reservation API (/api/facilities)', () => {
  let token;

  beforeAll(async () => {
    token = await loginToken(app);
  });

  afterAll(async () => {
    await closePool();
  });

  it('GET /api/facilities - 施設・備品マスターを取得できること', async () => {
    const res = await request(app).get('/api/facilities').set('Authorization', bearer(token));
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.count).toBeGreaterThanOrEqual(5);
    expect(res.body.facilities.some((f) => f.name === '学文館会議室')).toBe(true);
    expect(res.body.facilities.some((f) => f.name === '視聴覚教室')).toBe(true);
  });

  it('GET /api/facilities - トークンなしでは 401 になること', async () => {
    const res = await request(app).get('/api/facilities');
    expect(res.statusCode).toBe(401);
  });

  it('GET /api/facilities/daily-overview - 指定日の予約状況を返すこと', async () => {
    const res = await request(app)
      .get('/api/facilities/daily-overview?date=2026-11-20')
      .set('Authorization', bearer(token));
    expect(res.statusCode).toBe(200);
    expect(res.body.targetDate).toBe('2026-11-20');
    expect(Array.isArray(res.body.facilitiesOverview)).toBe(true);
    expect(res.body.facilitiesOverview.every((f) => 'facility' in f && 'available' in f)).toBe(true);
  });

  it('GET /api/facilities/month-counts - 月内の各日の予約件数を返すこと', async () => {
    const res = await request(app)
      .get('/api/facilities/month-counts?date=2026-10-15')
      .set('Authorization', bearer(token));
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.month).toBe('2026-10');
    expect(res.body.start).toBe('2026-10-01');
    expect(res.body.end).toBe('2026-10-31');
    // seed の予約（2026-10-15 と 2026-10-16 に各1件）
    expect(res.body.counts['2026-10-15']).toBe(1);
    expect(res.body.counts['2026-10-16']).toBe(1);
    expect(res.body.counts['2026-10-20']).toBeUndefined();
  });

  it('GET /api/facilities/month-counts - 予約を作成・キャンセルすると件数が動くこと', async () => {
    const before = await request(app)
      .get('/api/facilities/month-counts?date=2027-02-15')
      .set('Authorization', bearer(token));
    expect(before.body.counts['2027-02-15'] || 0).toBe(0);
    const created = await request(app)
      .post('/api/facilities/reservations')
      .set('Authorization', bearer(token))
      .send({ facility_id: 'fac_2', title: '件数確認予約', target_date: '2027-02-15', start_time: '13:00', end_time: '14:00' });
    expect(created.statusCode).toBe(201);
    const mid = await request(app)
      .get('/api/facilities/month-counts?date=2027-02-15')
      .set('Authorization', bearer(token));
    expect(mid.body.counts['2027-02-15']).toBe(1);
    const del = await request(app)
      .delete(`/api/facilities/reservations/${pickId(created.body)}`)
      .set('Authorization', bearer(token));
    expect(del.statusCode).toBe(200);
    const after = await request(app)
      .get('/api/facilities/month-counts?date=2027-02-15')
      .set('Authorization', bearer(token));
    expect(after.body.counts['2027-02-15'] || 0).toBe(0);
  });

  it('GET /api/facilities/month-counts - トークンなしでは 401 になること', async () => {
    const res = await request(app).get('/api/facilities/month-counts?date=2026-10-15');
    expect(res.statusCode).toBe(401);
  });

  it('GET /api/facilities/month-counts - category はそのカテゴリの予約だけ数える（ミニカレンダーの ● 追従）', async () => {
    const date = '2027-04-15';
    const gym = await request(app).post('/api/facilities').set('Authorization', bearer(token))
      .send({ name: 'Jest件数体育館室', category: 'GYM' });
    const lab = await request(app).post('/api/facilities').set('Authorization', bearer(token))
      .send({ name: 'Jest件数工作室', category: 'LAB' });
    expect(gym.statusCode).toBe(201);
    expect(lab.statusCode).toBe(201);
    const gymId = pickId(gym.body);
    const labId = pickId(lab.body);

    const books = [];
    for (const [fid, title] of [[gymId, 'Jest件数GYM'], [labId, 'Jest件数LAB']]) {
      const book = await request(app).post('/api/facilities/reservations').set('Authorization', bearer(token))
        .send({ facility_id: fid, title, target_date: date, start_time: '09:00', end_time: '10:00' });
      expect(book.statusCode).toBe(201);
      books.push(pickId(book.body));
    }

    const all = await request(app).get(`/api/facilities/month-counts?date=${date}`).set('Authorization', bearer(token));
    expect(all.body.counts[date]).toBe(2);

    const gymCounts = await request(app)
      .get(`/api/facilities/month-counts?date=${date}&category=GYM`).set('Authorization', bearer(token));
    expect(gymCounts.body.counts[date]).toBe(1);

    const labCounts = await request(app)
      .get(`/api/facilities/month-counts?date=${date}&category=lab`).set('Authorization', bearer(token));
    expect(labCounts.body.counts[date]).toBe(1);   // 小文字 category も大文字へ正規化

    const none = await request(app)
      .get(`/api/facilities/month-counts?date=${date}&category=VEHICLE`).set('Authorization', bearer(token));
    expect(none.body.counts[date]).toBeUndefined();

    // 後片付け (件数・施設を残さない)
    for (const rid of books) {
      const del = await request(app).delete(`/api/facilities/reservations/${rid}`).set('Authorization', bearer(token));
      expect(del.statusCode).toBe(200);
    }
    for (const fid of [gymId, labId]) {
      const del = await request(app).delete(`/api/facilities/${fid}`).set('Authorization', bearer(token));
      expect(del.statusCode).toBe(200);
    }
    const after = await request(app).get(`/api/facilities/month-counts?date=${date}`).set('Authorization', bearer(token));
    expect(after.body.counts[date] || 0).toBe(0);
  });
  it('POST /api/facilities/reservations - 予約を作成できること', async () => {
    const res = await request(app)
      .post('/api/facilities/reservations')
      .set('Authorization', bearer(token))
      .send(uniqueSlot);
    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    reservationId = pickId(res.body);
    expect(reservationId).toBeTruthy();
    expect(res.body.reservation.title).toBe('Jest確認予約');
  });

  it('POST /api/facilities/reservations - 同一時間帯の重複は 409 Conflict', async () => {
    const res = await request(app)
      .post('/api/facilities/reservations')
      .set('Authorization', bearer(token))
      .send(uniqueSlot);
    expect(res.statusCode).toBe(409);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain('重複');
  });

  it('GET /api/facilities/:facilityId/reservations - 登録した予約が日付範囲で返ること', async () => {
    const res = await request(app)
      .get('/api/facilities/fac_1/reservations?date=2027-01-15')
      .set('Authorization', bearer(token));
    expect(res.statusCode).toBe(200);
    expect(res.body.reservations.some((r) => r.id === reservationId)).toBe(true);
    expect(res.body.reservations.every((r) => 'avatar_url' in r)).toBe(true);
  });

  it('DELETE /api/facilities/reservations/:id - 予約をキャンセルできること', async () => {
    const res = await request(app)
      .delete(`/api/facilities/reservations/${reservationId}`)
      .set('Authorization', bearer(token));
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('POST /api/facilities/reservations - 終了時刻が開始時刻以前なら 400', async () => {
    const res = await request(app)
      .post('/api/facilities/reservations')
      .set('Authorization', bearer(token))
      .send({ ...uniqueSlot, start_time: '11:00', end_time: '10:00' });
    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('POST /api/facilities/reservations - キャンセル後同じ時間帯は再予約可能', async () => {
    const res = await request(app)
      .post('/api/facilities/reservations')
      .set('Authorization', bearer(token))
      .send({ ...uniqueSlot, title: 'Jest再予約' });
    expect(res.statusCode).toBe(201);
    const reId = pickId(res.body);
    await request(app).delete(`/api/facilities/reservations/${reId}`).set('Authorization', bearer(token));
  });

  describe('施設・備品マスタ CRUD (教務部 KYOMU)', () => {
    const FACILITY_NAME = 'Jest検証部屋';

    it('POST /api/facilities - 施設を追加できる（教務部）', async () => {
      const res = await request(app)
        .post('/api/facilities')
        .set('Authorization', bearer(token))
        .send({ name: FACILITY_NAME, category: 'ROOM' });
      expect(res.statusCode).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.facility.name).toBe(FACILITY_NAME);
      expect(res.body.facility.id).toBeTruthy();
    });

    it('POST /api/facilities - 同名の追加は 409', async () => {
      const res = await request(app)
        .post('/api/facilities')
        .set('Authorization', bearer(token))
        .send({ name: FACILITY_NAME, category: 'ROOM' });
      expect(res.statusCode).toBe(409);
      expect(res.body.success).toBe(false);
    });

    it('POST /api/facilities - 教務部以外 (TEACHER) は 403', async () => {
      const teacherToken = await loginToken(app, { staff_code: 'T2026002', password: 'password123' });
      const res = await request(app)
        .post('/api/facilities')
        .set('Authorization', bearer(teacherToken))
        .send({ name: 'Jest権限確認部屋', category: 'ROOM' });
      expect(res.statusCode).toBe(403);
      expect(res.body.message).toContain('教務');
    });

    it('POST /api/facilities - 空名・未定義カテゴリは 400', async () => {
      const empty = await request(app)
        .post('/api/facilities')
        .set('Authorization', bearer(token))
        .send({ name: '   ', category: 'ROOM' });
      expect(empty.statusCode).toBe(400);

      const badCat = await request(app)
        .post('/api/facilities')
        .set('Authorization', bearer(token))
        .send({ name: 'Jestカテゴリ確認', category: 'NOT_A_CATEGORY' });
      expect(badCat.statusCode).toBe(400);
    });

    it('PUT /api/facilities/:id - 改名が予約表示へ反映される', async () => {
      const list = await request(app).get('/api/facilities').set('Authorization', bearer(token));
      const created = list.body.facilities.find((f) => f.name === FACILITY_NAME);
      expect(created).toBeTruthy();

      const renames = await request(app)
        .put(`/api/facilities/${created.id}`)
        .set('Authorization', bearer(token))
        .send({ name: 'Jest検証会議室', category: 'SPECIAL' });
      expect(renames.statusCode).toBe(200);
      expect(renames.body.facility.name).toBe('Jest検証会議室');
      expect(renames.body.facility.category).toBe('SPECIAL');

      const after = await request(app).get('/api/facilities').set('Authorization', bearer(token));
      expect(after.body.facilities.some((f) => f.name === 'Jest検証会議室')).toBe(true);
      expect(after.body.facilities.some((f) => f.name === FACILITY_NAME)).toBe(false);
    });

    it('DELETE /api/facilities/:id - 有効予約が残ると 409、キャンセル後は削除できる', async () => {
      const list = await request(app).get('/api/facilities').set('Authorization', bearer(token));
      const target = list.body.facilities.find((f) => f.name === 'Jest検証会議室');
      expect(target).toBeTruthy();

      const book = await request(app)
        .post('/api/facilities/reservations')
        .set('Authorization', bearer(token))
        .send({
          facility_id: target.id,
          title: 'Jestマスタ削除確認',
          target_date: '2027-02-20',
          start_time: '13:00',
          end_time: '14:00',
        });
      expect(book.statusCode).toBe(201);

      const blocked = await request(app)
        .delete(`/api/facilities/${target.id}`)
        .set('Authorization', bearer(token));
      expect(blocked.statusCode).toBe(409);
      expect(blocked.body.success).toBe(false);

      const bookId = pickId(book.body);
      await request(app)
        .delete(`/api/facilities/reservations/${bookId}`)
        .set('Authorization', bearer(token));

      const removed = await request(app)
        .delete(`/api/facilities/${target.id}`)
        .set('Authorization', bearer(token));
      expect(removed.statusCode).toBe(200);
      expect(removed.body.success).toBe(true);

      const after = await request(app).get('/api/facilities').set('Authorization', bearer(token));
      expect(after.body.facilities.some((f) => f.id === target.id)).toBe(false);
    });

    it('PUT /api/facilities/order - 並び順を変更でき、一覧へ反映されること', async () => {
      const list = await request(app).get('/api/facilities').set('Authorization', bearer(token));
      const ids = list.body.facilities.map((f) => String(f.id));
      const swapped = [ids[1], ids[0], ...ids.slice(2)];

      const put = await request(app)
        .put('/api/facilities/order')
        .set('Authorization', bearer(token))
        .send({ ids: swapped });
      expect(put.statusCode).toBe(200);
      expect(put.body.success).toBe(true);
      expect(put.body.facilities.map((f) => String(f.id))).toEqual(swapped);

      const after = await request(app).get('/api/facilities').set('Authorization', bearer(token));
      expect(after.body.facilities.map((f) => String(f.id))).toEqual(swapped);

      // 基準順へ戻す (他テスト・実データを汚さない)
      const restore = await request(app)
        .put('/api/facilities/order')
        .set('Authorization', bearer(token))
        .send({ ids });
      expect(restore.statusCode).toBe(200);
    });

    it('PUT /api/facilities/order - 未知 ID は 404・重複は 400・空は 400', async () => {
      const list = await request(app).get('/api/facilities').set('Authorization', bearer(token));
      const ids = list.body.facilities.map((f) => String(f.id));

      const unknown = await request(app)
        .put('/api/facilities/order')
        .set('Authorization', bearer(token))
        .send({ ids: [...ids.slice(1), 'fac_not_exist'] });
      expect(unknown.statusCode).toBe(404);

      const dup = await request(app)
        .put('/api/facilities/order')
        .set('Authorization', bearer(token))
        .send({ ids: [...ids.slice(0, -1), ids[0]] });
      expect(dup.statusCode).toBe(400);

      const empty = await request(app)
        .put('/api/facilities/order')
        .set('Authorization', bearer(token))
        .send({ ids: [] });
      expect(empty.statusCode).toBe(400);
    });

    it('DELETE /api/facilities/:id - 存在しない施設は 404', async () => {
      const res = await request(app)
        .delete('/api/facilities/does-not-exist')
        .set('Authorization', bearer(token));
      expect(res.statusCode).toBe(404);
    });
  });

  describe('施設カテゴリマスタ (タブ閲覧は全教職員、追加・削除は ADMIN のみ)', () => {
    const CAT_NAME = 'Jest検証カテゴリ';       // ASCII が残る名 → code は slug (JEST)
    const CAT_NAME_JP = '検証のみのカテゴリ';    // 日本語のみ → code は CAT_n 采番
    const CAT_FACILITY = 'Jestカテゴリ確認部屋';
    let adminToken = null;
    let teacherToken = null;
    let createdCode = null;
    let createdCodeJp = null;

    beforeAll(async () => {
      adminToken = await loginToken(app, { staff_code: 'T2026000', password: 'password123' });
      teacherToken = await loginToken(app, { staff_code: 'T2026002', password: 'password123' });

      // 前回の失敗で残った検証用カテゴリ・施設を撤去する (テストは状態を持ち越さない)
      const cats = await request(app).get('/api/facilities/categories').set('Authorization', bearer(adminToken));
      for (const row of cats.body.categories) {
        if (row.name === CAT_NAME || row.name === CAT_NAME_JP) {
          await request(app).delete(`/api/facilities/categories/${row.code}`).set('Authorization', bearer(adminToken));
        }
      }
      const facs = await request(app).get('/api/facilities').set('Authorization', bearer(token));
      for (const fac of facs.body.facilities) {
        if (fac.name === CAT_FACILITY) {
          await request(app).delete(`/api/facilities/${fac.id}`).set('Authorization', bearer(token));
        }
      }
    });

    it('GET /api/facilities/categories - 全教職員がカテゴリタブの行を取得できる', async () => {
      const kyomuRes = await request(app).get('/api/facilities/categories').set('Authorization', bearer(token));
      const teacherRes = await request(app).get('/api/facilities/categories').set('Authorization', bearer(teacherToken));
      expect(kyomuRes.statusCode).toBe(200);
      expect(teacherRes.statusCode).toBe(200);
      expect(kyomuRes.body.success).toBe(true);
      expect(kyomuRes.body.count).toBeGreaterThanOrEqual(10);

      const codes = kyomuRes.body.categories.map((c) => c.code);
      expect(codes).toContain('ROOM');
      expect(codes).toContain('OTHER');
      // code は英大文字キー、並びは sort_order 順 (カテゴリタブの表示順)
      expect(codes.every((c) => /^[A-Z][A-Z0-9_]*$/.test(c))).toBe(true);
      const sorts = kyomuRes.body.categories.map((c) => Number(c.sort_order));
      expect(sorts).toEqual([...sorts].sort((a, b) => a - b));

      // 各カテゴリの施設数 (タブの件数バッジ) の合計は施設一覧の件数と一致する
      const list = await request(app).get('/api/facilities').set('Authorization', bearer(token));
      const sum = kyomuRes.body.categories.reduce((s, c) => s + Number(c.facility_count), 0);
      expect(sum).toBe(list.body.count);
    });

    it('GET /api/facilities/categories - トークンなしでは 401', async () => {
      const res = await request(app).get('/api/facilities/categories');
      expect(res.statusCode).toBe(401);
    });

    it('POST /api/facilities/categories - ADMIN はカテゴリを追加できる (code は slug / 日本語のみ名は CAT_n)', async () => {
      const res = await request(app)
        .post('/api/facilities/categories')
        .set('Authorization', bearer(adminToken))
        .send({ name: CAT_NAME });
      expect(res.statusCode).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.category.name).toBe(CAT_NAME);
      // 表示名に ASCII が残る名は slug コード、日本語のみの名は CAT_n へ采番する
      expect(res.body.category.code).toBe('JEST');
      createdCode = res.body.category.code;

      const jp = await request(app)
        .post('/api/facilities/categories')
        .set('Authorization', bearer(adminToken))
        .send({ name: CAT_NAME_JP });
      expect(jp.statusCode).toBe(201);
      expect(jp.body.category.code).toMatch(/^CAT_\d+$/);
      createdCodeJp = jp.body.category.code;

      const after = await request(app).get('/api/facilities/categories').set('Authorization', bearer(token));
      const codes = after.body.categories.map((c) => c.code);
      expect(codes).toContain(createdCode);
      expect(codes).toContain(createdCodeJp);
    });

    it('POST /api/facilities/categories - ADMIN 以外 (KYOMU・TEACHER) は 403', async () => {
      const kyomuRes = await request(app)
        .post('/api/facilities/categories')
        .set('Authorization', bearer(token))
        .send({ name: 'Jest権限確認カテゴリ' });
      expect(kyomuRes.statusCode).toBe(403);
      // ルート側の requireAdminRole が先に 403 を返す (service の ADMIN ガードは二重防衛)
      expect(kyomuRes.body.message).toContain('権限');

      const teacherRes = await request(app)
        .post('/api/facilities/categories')
        .set('Authorization', bearer(teacherToken))
        .send({ name: 'Jest権限確認カテゴリ' });
      expect(teacherRes.statusCode).toBe(403);
    });

    it('POST /api/facilities/categories - 同名・code 既存は 409、空名・名前長は 400。code がキー形で無い名前は自動導出', async () => {
      const dupName = await request(app)
        .post('/api/facilities/categories')
        .set('Authorization', bearer(adminToken))
        .send({ name: '教室' });
      expect(dupName.statusCode).toBe(409);

      const dupCode = await request(app)
        .post('/api/facilities/categories')
        .set('Authorization', bearer(adminToken))
        .send({ name: 'Jestコード確認', code: 'ROOM' });
      expect(dupCode.statusCode).toBe(409);

      const emptyName = await request(app)
        .post('/api/facilities/categories')
        .set('Authorization', bearer(adminToken))
        .send({ name: '   ' });
      expect(emptyName.statusCode).toBe(400);

      const longName = await request(app)
        .post('/api/facilities/categories')
        .set('Authorization', bearer(adminToken))
        .send({ name: 'あ'.repeat(21) });
      expect(longName.statusCode).toBe(400);

      // code がキー形で無い (前端は code = 表示名を送る) は 400 不問 → 表示名から自動導出 (slug か CAT_n)
      const looseCode = await request(app)
        .post('/api/facilities/categories')
        .set('Authorization', bearer(adminToken))
        .send({ name: 'Jest英字確認', code: 'bad code' });
      expect(looseCode.statusCode).toBe(201);
      expect(looseCode.body.category.name).toBe('Jest英字確認');
      expect(looseCode.body.category.code).toMatch(/^(JEST[A-Z0-9_]*|CAT_\d+)$/);

      // 後片付け (自動導出で作ったカテゴリは残さない)
      const cleanup = await request(app)
        .delete(`/api/facilities/categories/${looseCode.body.category.code}`)
        .set('Authorization', bearer(adminToken));
      expect(cleanup.statusCode).toBe(200);
    });

    it('POST /api/facilities - 登録済みの新カテゴリで施設を追加でき、facility_count へ反映される', async () => {
      const res = await request(app)
        .post('/api/facilities')
        .set('Authorization', bearer(token))
        .send({ name: CAT_FACILITY, category: createdCode });
      expect(res.statusCode).toBe(201);
      expect(res.body.facility.category).toBe(createdCode);

      const cats = await request(app).get('/api/facilities/categories').set('Authorization', bearer(token));
      const row = cats.body.categories.find((c) => c.code === createdCode);
      expect(Number(row.facility_count)).toBe(1);

      const removed = await request(app)
        .delete(`/api/facilities/${res.body.facility.id}`)
        .set('Authorization', bearer(token));
      expect(removed.statusCode).toBe(200);
    });

    it('DELETE /api/facilities/categories/:code - 施設が残るカテゴリは 409 (削除ガード)', async () => {
      const blocked = await request(app)
        .delete('/api/facilities/categories/ROOM')
        .set('Authorization', bearer(adminToken));
      expect(blocked.statusCode).toBe(409);
      expect(blocked.body.success).toBe(false);
      expect(blocked.body.message).toContain('削除できません');
    });

    it('DELETE /api/facilities/categories/:code - ADMIN 以外は 403、ADMIN は空カテゴリを削除できる', async () => {
      const kyomuDel = await request(app)
        .delete(`/api/facilities/categories/${createdCode}`)
        .set('Authorization', bearer(token));
      expect(kyomuDel.statusCode).toBe(403);

      const teacherDel = await request(app)
        .delete(`/api/facilities/categories/${createdCode}`)
        .set('Authorization', bearer(teacherToken));
      expect(teacherDel.statusCode).toBe(403);

      const adminJpDel = await request(app)
        .delete(`/api/facilities/categories/${createdCodeJp}`)
        .set('Authorization', bearer(adminToken));
      expect(adminJpDel.statusCode).toBe(200);
      expect(adminJpDel.body.success).toBe(true);

      const adminDel = await request(app)
        .delete(`/api/facilities/categories/${createdCode}`)
        .set('Authorization', bearer(adminToken));
      expect(adminDel.statusCode).toBe(200);
      expect(adminDel.body.success).toBe(true);

      const after = await request(app).get('/api/facilities/categories').set('Authorization', bearer(token));
      const codes = after.body.categories.map((c) => c.code);
      expect(codes).not.toContain(createdCode);
      expect(codes).not.toContain(createdCodeJp);
    });

    it('DELETE /api/facilities/categories/:code - 存在しないカテゴリは 404', async () => {
      const res = await request(app)
        .delete('/api/facilities/categories/NOT_EXIST')
        .set('Authorization', bearer(adminToken));
      expect(res.statusCode).toBe(404);
    });
  });
});

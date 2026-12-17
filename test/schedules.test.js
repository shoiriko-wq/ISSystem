/**
 * 校内行事予定 API 統合テスト (schedules)
 * 月別カレンダー範囲取得 → 行事作成 → 本日タイムライン → 削除 を検証する
 */
import request from 'supertest';
import app from '../src/app.js';
import { loginToken, bearer, pickId, closePool } from './helpers.js';

describe('Schedule API (/api/schedules)', () => {
  const targetDate = '2027-02-15';
  let token;
  let scheduleId = null;

  beforeAll(async () => {
    token = await loginToken(app);
  });

  afterAll(async () => {
    if (scheduleId) {
      await request(app).delete(`/api/schedules/${scheduleId}`).set('Authorization', bearer(token));
    }
  });

  it('GET /api/schedules?year=2027&month=2 - 月範囲が 2027-02-01〜2027-02-28 に補正されること', async () => {
    const res = await request(app).get('/api/schedules?year=2027&month=2').set('Authorization', bearer(token));
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.startDate).toBe('2027-02-01');
    expect(res.body.endDate).toBe('2027-02-28');
    expect(res.body.data.every((s) => s.event_date >= '2027-02-01' && s.event_date <= '2027-02-28')).toBe(true);
    expect(res.body.data.every((s) => 'created_by_avatar' in s)).toBe(true);
  });

  it('POST /api/schedules - 行事を 201 で登録できること', async () => {
    const res = await request(app)
      .post('/api/schedules')
      .set('Authorization', bearer(token))
      .send({
        title: 'Jest確認行事',
        description: 'カレンダー検証用',
        event_date: targetDate,
        start_time: '10:00',
        end_time: '11:00',
        category: 'EVENT',
      });
    expect(res.statusCode).toBe(201);
    scheduleId = pickId(res.body);
    expect(scheduleId).toBeTruthy();
    expect(res.body.schedule.title).toBe('Jest確認行事');
  });

  it('GET /api/schedules - 作成行事が created_by_name / created_by_avatar を伴って月別一覧に出ること', async () => {
    const res = await request(app).get('/api/schedules?year=2027&month=2').set('Authorization', bearer(token));
    const created = res.body.schedules.find((s) => s.id === scheduleId);
    expect(created).toBeTruthy();
    expect('created_by_avatar' in created).toBe(true);
    expect(created.created_by_name).toBeTruthy();
  });

  it('GET /api/schedules/today?date= - 指定日のタイムラインに登録行事が含まれること', async () => {
    const res = await request(app)
      .get(`/api/schedules/today?date=${targetDate}`)
      .set('Authorization', bearer(token));
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.body.timeline)).toBe(true);
    expect(res.body.timeline.some((t) => t.title === 'Jest確認行事')).toBe(true);
  });

  it('DELETE /api/schedules/:id - 行事を削除して月別一覧から消せること', async () => {
    const res = await request(app).delete(`/api/schedules/${scheduleId}`).set('Authorization', bearer(token));
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    scheduleId = null;

    const afterRes = await request(app).get('/api/schedules?year=2027&month=2').set('Authorization', bearer(token));
    expect(afterRes.body.schedules.some((s) => s.title === 'Jest確認行事')).toBe(false);
  });
});

/**
 * 部署カテゴリ (プロフィール部署マスタ・複数カテゴリ登録・フィルタ・教務部 KYOMU 権限) を検証する
 */
describe('Schedule categories (/api/schedules/categories)', () => {
  const adminCreds = { staff_code: 'T2026000', password: 'password123' };
  const targetDate = '2027-03-10';
  const COLOR_KEYS = ['ACCENT', 'SUCCESS', 'WARNING', 'INFO', 'PURPLE', 'SLATE', 'DANGER'];

  let kyomuToken;
  let adminToken;
  let baseCatId = null;   // seed 済みのカテゴリ
  let otherCatId = null;  // 作成行事に紐付けないカテゴリ
  let newCatId = null;    // 教務部 (KYOMU) が作成したテスト用部署カテゴリ
  let eventId = null;

  const monthQuery = (ids) =>
    `/api/schedules?year=2027&month=3${ids ? `&categoryIds=${ids}` : ''}`;

  beforeAll(async () => {
    kyomuToken = await loginToken(app);
    adminToken = await loginToken(app, adminCreds);
  });

  afterAll(async () => {
    if (eventId) {
      await request(app).delete(`/api/schedules/${eventId}`).set('Authorization', bearer(kyomuToken));
    }
    if (newCatId) {
      await request(app).delete(`/api/schedules/categories/${newCatId}`).set('Authorization', bearer(kyomuToken));
    }
  });

  it('GET /api/schedules/categories - 色キー・並び・使用行事件数を持つこと', async () => {
    const res = await request(app).get('/api/schedules/categories').set('Authorization', bearer(kyomuToken));
    expect(res.statusCode).toBe(200);
    const cats = res.body.categories;
    expect(Array.isArray(cats) && cats.length > 0).toBe(true);
    expect(cats.every((c) => Number.isInteger(c.id) && c.name && COLOR_KEYS.includes(c.color_key))).toBe(true);
    expect(cats.every((c) => Number.isInteger(c.sort_order) && Number.isInteger(c.event_count))).toBe(true);
    baseCatId = cats[0].id;
    otherCatId = cats[1].id;
    expect(baseCatId).not.toBe(otherCatId);
  });

  it('POST /api/schedules/categories - 部署マスタは教務部限定 (ADMIN は 403)', async () => {
    const res = await request(app)
      .post('/api/schedules/categories')
      .set('Authorization', bearer(adminToken))
      .send({ name: 'JEST権限確認', color_key: 'PURPLE' });
    expect(res.statusCode).toBe(403);
  });

  it('POST /api/schedules/categories - 教務部 (KYOMU) は新規部署カテゴリを作成できること (名前は12文字以内)', async () => {
    const tooLong = await request(app)
      .post('/api/schedules/categories')
      .set('Authorization', bearer(kyomuToken))
      .send({ name: 'カテ'.repeat(13), color_key: 'PURPLE' });
    expect(tooLong.statusCode).toBe(400);

    const res = await request(app)
      .post('/api/schedules/categories')
      .set('Authorization', bearer(kyomuToken))
      .send({ name: 'JESTcat', color_key: 'PURPLE', sort_order: 90 });
    expect(res.statusCode).toBe(201);
    newCatId = res.body.category.id;
    expect(newCatId).toEqual(expect.any(Number));
    expect(res.body.category.name).toBe('JESTcat');
    expect(res.body.category.color_key).toBe('PURPLE');
  });

  it('POST /api/schedules - category_ids で複数カテゴリを登録できること', async () => {
    const res = await request(app)
      .post('/api/schedules')
      .set('Authorization', bearer(kyomuToken))
      .send({
        title: 'Jest複数カテゴリ行事',
        description: 'カテゴリフィルタ検証',
        event_date: targetDate,
        category_ids: [baseCatId, newCatId],
      });
    expect(res.statusCode).toBe(201);
    eventId = pickId(res.body);
    expect(eventId).toBeTruthy();
    const ids = res.body.schedule.categoryIds.map((n) => Number(n)).sort((a, b) => a - b);
    expect(ids).toEqual([baseCatId, newCatId].sort((a, b) => a - b));
    expect(res.body.schedule.categoryNames.length).toBe(2);
  });

  it('GET /api/schedules?categoryIds= - OR 条件で該当行事のみ返すこと', async () => {
    const without = await request(app).get(monthQuery(otherCatId)).set('Authorization', bearer(kyomuToken));
    expect(without.body.data.some((s) => s.id === eventId)).toBe(false);

    const byBase = await request(app).get(monthQuery(baseCatId)).set('Authorization', bearer(kyomuToken));
    expect(byBase.body.data.some((s) => s.id === eventId)).toBe(true);

    const byNew = await request(app).get(monthQuery(newCatId)).set('Authorization', bearer(kyomuToken));
    expect(byNew.body.data.some((s) => s.id === eventId)).toBe(true);

    const multi = await request(app).get(monthQuery(`${otherCatId},${newCatId}`)).set('Authorization', bearer(kyomuToken));
    expect(multi.body.data.some((s) => s.id === eventId)).toBe(true);

    const all = await request(app).get(monthQuery(null)).set('Authorization', bearer(kyomuToken));
    const created = all.body.data.find((s) => s.id === eventId);
    expect(created).toBeTruthy();
    expect(created.categoryIds.length).toBe(2);
    expect(created.categoryNames.length).toBe(2);
    expect(created.categoryNames.every((n) => typeof n === 'string')).toBe(true);
  });

  it('PUT /api/schedules/:id - カテゴリ紐付けを差し替えできること', async () => {
    const res = await request(app)
      .put(`/api/schedules/${eventId}`)
      .set('Authorization', bearer(kyomuToken))
      .send({ category_ids: [newCatId] });
    expect(res.statusCode).toBe(200);
    expect(res.body.schedule.categoryIds.map((n) => Number(n))).toEqual([newCatId]);

    const afterBase = await request(app).get(monthQuery(baseCatId)).set('Authorization', bearer(kyomuToken));
    expect(afterBase.body.data.some((s) => s.id === eventId)).toBe(false);

    const afterNew = await request(app).get(monthQuery(newCatId)).set('Authorization', bearer(kyomuToken));
    expect(afterNew.body.data.some((s) => s.id === eventId)).toBe(true);
  });

  it('DELETE /api/schedules/categories/:id - 教務部 (KYOMU) のみ削除できること', async () => {
    const forbidden = await request(app)
      .delete(`/api/schedules/categories/${newCatId}`)
      .set('Authorization', bearer(adminToken));
    expect(forbidden.statusCode).toBe(403);

    const ok = await request(app)
      .delete(`/api/schedules/categories/${newCatId}`)
      .set('Authorization', bearer(kyomuToken));
    expect(ok.statusCode).toBe(200);

    const after = await request(app).get('/api/schedules/categories').set('Authorization', bearer(kyomuToken));
    expect(after.body.categories.some((c) => c.id === newCatId)).toBe(false);

    const afterEvents = await request(app).get(monthQuery(null)).set('Authorization', bearer(kyomuToken));
    const created = afterEvents.body.data.find((s) => s.id === eventId);
    expect(created.categoryIds.some((n) => Number(n) === newCatId)).toBe(false);
    newCatId = null;
  });
});


describe('Schedule CSV bulk import (/api/schedules/import)', () => {
  let token;
  const createdIds = [];

  const csv = [
    'title,event_date,start_time,end_time,category,target_grade,description',
    'Jest一括行事A,2027-04-10,09:00,10:00,教務部,1,一括登録検証',
    'Jest一括行事B,2027-02-30,,,,,',
  ].join('\n');
  const csvBase64 = Buffer.from(csv, 'utf-8').toString('base64');

  beforeAll(async () => {
    token = await loginToken(app);
  });

  afterAll(async () => {
    for (const id of createdIds) {
      await request(app).delete(`/api/schedules/${id}`).set('Authorization', bearer(token));
    }
  });

  it('GET /api/schedules/import/template - 必須列とサンプル行・BOM付きCSVを含むこと', async () => {
    const res = await request(app).get('/api/schedules/import/template').set('Authorization', bearer(token));
    expect(res.statusCode).toBe(200);
    expect(res.body.headers).toContain('title');
    expect(res.body.headers).toContain('event_date');
    expect(res.body.required_columns).toEqual(['title', 'event_date']);
    expect(res.body.csvText.startsWith('\uFEFF')).toBe(true);
    expect(res.body.sample.length).toBe(res.body.headers.length);
  });

  it('POST /api/schedules/import/preview - 可否を行単位で判定しDB書き込みしないこと', async () => {
    const res = await request(app)
      .post('/api/schedules/import/preview')
      .set('Authorization', bearer(token))
      .send({ csvBase64, fileName: 'jest.csv' });
    expect(res.statusCode).toBe(200);
    expect(res.body.total_rows).toBe(2);
    expect(res.body.valid_rows).toBe(1);
    expect(res.body.invalid_rows).toBe(1);
    expect(res.body.rows[0].valid).toBe(true);
    expect(res.body.rows[0].category).toBe('教務部');
    expect(res.body.rows[1].valid).toBe(false);
    expect(res.body.rows[1].errors.length).toBeGreaterThan(0);
    expect(res.body.preview_id).toBeTruthy();
  });

  it('POST /api/schedules/import/commit - 登録不可行は 400 で拒否されること', async () => {
    const prev = await request(app)
      .post('/api/schedules/import/preview')
      .set('Authorization', bearer(token))
      .send({ csvBase64 });
    const res = await request(app)
      .post('/api/schedules/import/commit')
      .set('Authorization', bearer(token))
      .send({ preview_id: prev.body.preview_id, rows: [2] });
    expect(res.statusCode).toBe(400);
    // 取り消して staging を空ける
    await request(app).post('/api/schedules/import/cancel').set('Authorization', bearer(token)).send({ preview_id: prev.body.preview_id });
  });

  it('POST /api/schedules/import/commit - 承認行を createSchedule 経由で登録し消費後は再利用不可', async () => {
    const prev = await request(app)
      .post('/api/schedules/import/preview')
      .set('Authorization', bearer(token))
      .send({ csvBase64 });
    const res = await request(app)
      .post('/api/schedules/import/commit')
      .set('Authorization', bearer(token))
      .send({ preview_id: prev.body.preview_id, rows: [1] });
    expect(res.statusCode).toBe(201);
    expect(res.body.created_count).toBe(1);
    const created = res.body.schedules[0];
    createdIds.push(created.id);
    expect(created.title).toBe('Jest一括行事A');
    expect(created.categoryIds.map(Number)).toEqual([1]); // 教務部

    const re = await request(app)
      .post('/api/schedules/import/commit')
      .set('Authorization', bearer(token))
      .send({ preview_id: prev.body.preview_id, rows: [1] });
    expect(re.statusCode).toBe(400);
  });

  it('POST /api/schedules/import/cancel - 取り消後は確定できず実データは不変', async () => {
    const prev = await request(app)
      .post('/api/schedules/import/preview')
      .set('Authorization', bearer(token))
      .send({ csvBase64 });
    const cancel = await request(app)
      .post('/api/schedules/import/cancel')
      .set('Authorization', bearer(token))
      .send({ preview_id: prev.body.preview_id });
    expect(cancel.statusCode).toBe(200);
    expect(cancel.body.cancelled).toBe(true);

    const commit = await request(app)
      .post('/api/schedules/import/commit')
      .set('Authorization', bearer(token))
      .send({ preview_id: prev.body.preview_id, rows: [1] });
    expect(commit.statusCode).toBe(400);
  });

  it('POST /api/schedules/import/preview - 未ログインは 401・必須列不足は 400', async () => {
    const anon = await request(app).post('/api/schedules/import/preview').send({ csvBase64 });
    expect(anon.statusCode).toBe(401);

    const badCols = await request(app)
      .post('/api/schedules/import/preview')
      .set('Authorization', bearer(token))
      .send({ csvBase64: Buffer.from('name,date\na,b\n', 'utf-8').toString('base64') });
    expect(badCols.statusCode).toBe(400);
  });
});


// プールはファイル最後で一度だけ閉じる (複数 describe で共有)
afterAll(async () => {
  await closePool();
});

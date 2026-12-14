/**
 * 掲示 Webhook 通知テスト (bulletin-webhook)
 * - renderPayload の単体検証 (JSON エスケープ・{{hasFile}} の引用内外)
 * - 管理 API の権限 (非ADMIN 403) と入力検証 (400 系)
 * - testSend / notifyBulletinCreated は globalThis.fetch スタブで検証 (実送信なし)
 * ※ 後続テストに影響させないため afterAll で設定を既定 (無効・URL なし)へ戻す
 */
import request from 'supertest';
import app from '../src/app.js';
import { loginToken, bearer, closePool } from './helpers.js';
import { renderPayload, DEFAULT_PAYLOAD_TEMPLATE, webhookService } from '../src/services/webhook.service.js';

const ADMIN = { staff_code: 'T2026000', password: 'password123' };
const TEACHER = { staff_code: 'T2026002', password: 'password123' };
const BASE = '/api/bulletins/webhook/settings';

describe('Webhook renderPayload (単体)', () => {
  it('文字列プレースホルダーは JSON エスケープされ展開結果が有効な JSON になること', () => {
    const out = renderPayload('{"t":"{{title}}","c":"{{content}}"}', {
      title: '採点票"提出"の件\n改行テスト',
      content: '引用符とバックスラッシュ \\ 入り',
    });
    const parsed = JSON.parse(out);
    expect(parsed.t).toBe('採点票"提出"の件\n改行テスト');
    expect(parsed.c).toBe('引用符とバックスラッシュ \\ 入り');
  });

  it('{{hasFile}} は引用内では文字列 "true"/"false"、引用外ではブール値になること', () => {
    const inQuote = renderPayload('{"f":"{{hasFile}}"}', { hasFile: true });
    expect(JSON.parse(inQuote).f).toBe('true');
    const outQuote = renderPayload('{"f":{{hasFile}}}', { hasFile: false });
    expect(JSON.parse(outQuote).f).toBe(false);
  });

  it('既定テンプレート (Power Automate Adaptive Card) は有効な JSON であること', () => {
    const parsed = JSON.parse(DEFAULT_PAYLOAD_TEMPLATE);
    expect(parsed.type).toBe('message');
    expect(parsed.attachments[0].contentType).toBe('application/vnd.microsoft.card.adaptive');
  });

  it('展開結果が不正 JSON になるテンプレートは 400 になること', () => {
    expect(() => renderPayload('{"a":"{{title}}', { title: 'x' })).toThrow(/JSON/);
  });
});

describe('Webhook 管理 API (/api/bulletins/webhook/settings)', () => {
  let adminToken;
  let teacherToken;
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    adminToken = await loginToken(app, ADMIN);
    teacherToken = await loginToken(app, TEACHER);
  });

  afterAll(async () => {
    // 後続テスト (掲示作成→fire-and-forget 通知) を実送信にさせないため既定へ戻す
    try {
      await webhookService.updateSettings({ enabled: false, endpointUrl: '', headers: null }, { staff_code: 'test' });
    } catch { /* 既定復元に失敗してもテスト全体は落とさない */ }
    globalThis.fetch = realFetch;
    await closePool();
  });

  it('GET - 非ADMIN (TEACHER) は 403 になること', async () => {
    const res = await request(app).get(BASE).set('Authorization', bearer(teacherToken));
    expect(res.statusCode).toBe(403);
  });

  it('GET - ADMIN は設定を 200 で取得できること (data に正規化済み値)', async () => {
    const res = await request(app).get(BASE).set('Authorization', bearer(adminToken));
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ enabled: expect.any(Boolean), timeoutSeconds: expect.any(Number) });
    expect(typeof res.body.data.payloadTemplate).toBe('string');
    expect(JSON.parse(res.body.data.payloadTemplate)).toBeTruthy();
  });

  it('PUT - 非ADMIN は 403 になること', async () => {
    const res = await request(app).put(BASE).set('Authorization', bearer(teacherToken)).send({ enabled: false });
    expect(res.statusCode).toBe(403);
  });

  it('PUT - 不明なプレースホルダーのテンプレートは 400 になること', async () => {
    const res = await request(app).put(BASE).set('Authorization', bearer(adminToken))
      .send({ payloadTemplate: '{"a":"{{unknown}}"}' });
    expect(res.statusCode).toBe(400);
  });

  it('PUT - http:// URL と不正なタイムアウトは 400 になること', async () => {
    const httpRes = await request(app).put(BASE).set('Authorization', bearer(adminToken))
      .send({ enabled: true, endpointUrl: 'http://example.test/hook' });
    expect(httpRes.statusCode).toBe(400);
    const toRes = await request(app).put(BASE).set('Authorization', bearer(adminToken))
      .send({ timeoutSeconds: 0 });
    expect(toRes.statusCode).toBe(400);
  });

  it('PUT - 非文字列ヘッダー値は 400 になること', async () => {
    const res = await request(app).put(BASE).set('Authorization', bearer(adminToken))
      .send({ headers: { 'X-Key': 123 } });
    expect(res.statusCode).toBe(400);
  });

  it('PUT - 有効な https URL・ヘッダー・タイムアウトを保存して 200 で正規化値が返ること', async () => {
    const res = await request(app).put(BASE).set('Authorization', bearer(adminToken))
      .send({
        enabled: true,
        endpointUrl: 'https://hook.example.test/issystem',
        headers: { 'X-Api-Key': 'test-key' },
        timeoutSeconds: 10,
      });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      enabled: true,
      endpointUrl: 'https://hook.example.test/issystem',
      headers: { 'X-Api-Key': 'test-key' },
      timeoutSeconds: 10,
    });
  });

  it('POST test - fetch スタブで送信先・メソッド・JSON を検証し 200 ok:true になること', async () => {
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return { ok: true, status: 200, statusText: 'OK' };
    };
    const res = await request(app).post(`${BASE}/test`).set('Authorization', bearer(adminToken)).send({});
    expect(res.statusCode).toBe(200);
    expect(res.body.data.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://hook.example.test/issystem');
    expect(calls[0].opts.method).toBe('POST');
    expect(calls[0].opts.headers['Content-Type']).toBe('application/json');
    expect(calls[0].opts.headers['X-Api-Key']).toBe('test-key');
    expect(JSON.parse(calls[0].opts.body).type).toBe('message');
  });

  it('POST test - URL 未設定なら 400 になること', async () => {
    await request(app).put(BASE).set('Authorization', bearer(adminToken))
      .send({ enabled: false, endpointUrl: '', headers: null });
    const res = await request(app).post(`${BASE}/test`).set('Authorization', bearer(adminToken)).send({});
    expect(res.statusCode).toBe(400);
  });

  it('notifyBulletinCreated - 有効時のみ fetch を呼び、例外を投げないこと', async () => {
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return { ok: true, status: 200, statusText: 'OK' };
    };
    await webhookService.updateSettings(
      { enabled: true, endpointUrl: 'https://hook.example.test/notify' },
      { staff_code: 'T2026000' },
    );
    const result = await webhookService.notifyBulletinCreated({
      created: { id: 'post_webhook_unit', title: '通知テスト', content: '本文' },
      user: { id: 'sys-admin', name: 'システム 管理者' },
    });
    expect(result).toMatchObject({ ok: true, status: 200 });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0].opts.body).attachments).toHaveLength(1);
  });

  it('notifyBulletinCreated - 無効設定ではスキップ (fetch 非呼び)', async () => {
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return { ok: true, status: 200, statusText: 'OK' };
    };
    await webhookService.updateSettings({ enabled: false, endpointUrl: '' }, { staff_code: 'T2026000' });
    const result = await webhookService.notifyBulletinCreated({
      created: { id: 'post_webhook_unit2', title: 'x', content: 'y' },
      user: { id: 'sys-admin', name: 'システム 管理者' },
    });
    expect(result).toMatchObject({ skipped: true });
    expect(calls).toHaveLength(0);
  });
});
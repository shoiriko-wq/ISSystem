/**
 * ISSystem Unit Tests - trust proxy (TRUST_PROXY_HOPS, v3.2.2追加22)
 *
 * 検証項目:
 * 1. parseTrustProxyHops (config/default.js): 正の整数のみ受け入れ、0・負数・小数・非数字・空・undefined・null は false。
 * 2. applyTrustProxy (src/utils/trust-proxy.js): 正の整数のときだけ app.set('trust proxy', n)、以外は Express 既定 (false) のまま。
 * 3. 直接接続モード (既定・trust proxy オフ): req.ip＝ソケットの直接アドレス、X-Forwarded-For / X-Forwarded-Proto を一切無視（既存動作と完全に同一）。
 * 4. プロキシモード (trust proxy オン): req.ip＝XFF の右から n 番目、req.protocol/req.secure は X-Forwarded-Proto 追従、req.ips は遠い順。
 * 5. レート制限 (loginLimiter 実測): キーは req.ip 追従 — trust オフでは XFF スープィングで回避不可（ソケット IP キー）、
 *    trust オンでは実クライアント単位でカウントされ、別クライアントは互いに影響しない。
 * 6. logger.logFromRequest: ip_address は req.ip 優先（生 XFF を読まない＝spoofing・チェーン文字列混入の防止）、req.ip 欠如時はソケットアドレスへフォールバック。
 *
 * DB クエリは使わない（loginLimiter はプロセス内 MemoryStore）が、logger.js の import チェーンで
 * 共有プールが作られる → afterAll で await ensureSchema()（import 時自動開始）→ closePool()。
 * 本 suite は DB クエリ無く getDb() 経由の自然な待機が無いため、これを欠くと
 * 「Cannot use a pool after calling end on the pool」の警告が大量出する（他 suite は getDb() 待機があり発生しない）。
 * express-rate-limit v8 の検証ログ
 * （ERR_ERL_UNEXPECTED_X_FORWARDED_FOR: trust オフ＋XFF 同居時に1回 console.error）は console.error spy で無音化。
 */

import { jest } from '@jest/globals'; // ESM (--experimental-vm-modules) では jest グローバルが注入されないため明示 import
import express from 'express';
import request from 'supertest';
import config, { parseTrustProxyHops } from '../config/default.js';
import { applyTrustProxy } from '../src/utils/trust-proxy.js';
import { loginLimiter } from '../src/middlewares/rate-limit.middleware.js';
import logger from '../src/utils/logger.js';
import { closePool } from './helpers.js';
import { ensureSchema } from '../config/database.js';

const LOOPBACK_IPS = ['127.0.0.1', '::ffff:127.0.0.1', '::1'];
const expectLoopback = (ip) => expect(LOOPBACK_IPS).toContain(ip);

/** 一意な職員番号（他テストのレート制限ウィンドウキーと共有しない。scripts/test-login-ratelimit.mjs の慣習） */
let seq = 0;
const uniqCode = (tag) => `TP-${tag}-${Date.now().toString(36)}-${(seq += 1).toString(36)}`;

/** req.ip / req.protocol / req.secure / req.ips 実測用の軽量アプリ */
function makeProbeApp(hops) {
  const app = express();
  applyTrustProxy(app, hops);
  app.get('/whoami', (req, res) => {
    res.json({ ip: req.ip, ips: req.ips, protocol: req.protocol, secure: req.secure });
  });
  return app;
}

/** ログイン失敗 (401) ルート + 実 loginLimiter（失敗のみカウント・15分5回超限で 429 JSON） */
function makeLoginApp(hops) {
  const app = express();
  applyTrustProxy(app, hops);
  app.use(express.json());
  app.post(
    '/login',
    loginLimiter,
    (req, res) => res.status(401).json({ success: false, message: '認証失敗' })
  );
  return app;
}

describe('parseTrustProxyHops - TRUST_PROXY_HOPS 解析', () => {
  it('正の整数文字列はホップ数を返す（前後空白は trim）', () => {
    expect(parseTrustProxyHops('1')).toBe(1);
    expect(parseTrustProxyHops('2')).toBe(2);
    expect(parseTrustProxyHops('10')).toBe(10);
    expect(parseTrustProxyHops(' 3 ')).toBe(3);
  });

  it('先頭ゼロ付き正の整数も受理する（parseInt と同じく先頭ゼロを許容）', () => {
    expect(parseTrustProxyHops('01')).toBe(1);
  });

  it('0・負数・小数・非数字は false', () => {
    expect(parseTrustProxyHops('0')).toBe(false);
    expect(parseTrustProxyHops('-1')).toBe(false);
    expect(parseTrustProxyHops('1.5')).toBe(false);
    expect(parseTrustProxyHops('abc')).toBe(false);
    expect(parseTrustProxyHops('true')).toBe(false);
  });

  it('空文字・空白・undefined・null は false', () => {
    expect(parseTrustProxyHops('')).toBe(false);
    expect(parseTrustProxyHops('   ')).toBe(false);
    expect(parseTrustProxyHops(undefined)).toBe(false);
    expect(parseTrustProxyHops(null)).toBe(false);
  });

  it('config.server.trustProxyHops は env 値を反映（false または正の整数）', () => {
    expect(config.server.trustProxyHops).toBe(parseTrustProxyHops(process.env.TRUST_PROXY_HOPS));
    if (config.server.trustProxyHops !== false) {
      expect(Number.isInteger(config.server.trustProxyHops)).toBe(true);
      expect(config.server.trustProxyHops).toBeGreaterThan(0);
    }
  });
});

describe('applyTrustProxy - 適用条件（正の整数のときだけ app.set）', () => {
  it('正の整数 (1 / 2) は app.set("trust proxy", n) を呼ぶ', () => {
    expect(applyTrustProxy(express(), 1).get('trust proxy')).toBe(1);
    expect(applyTrustProxy(express(), 2).get('trust proxy')).toBe(2);
  });

  it('false / 0 / 負数は app.set を呼ばない（Express 既定 trust proxy=false のまま）', () => {
    for (const hops of [false, 0, -1]) {
      expect(applyTrustProxy(express(), hops).get('trust proxy')).toBe(false);
    }
  });

  it('非整数（文字列・小数・NaN・Infinity・null・明示 undefined 以外）は Number.isInteger ゲートで不適用', () => {
    for (const hops of ['2', 1.5, NaN, Infinity, null]) {
      expect(applyTrustProxy(express(), hops).get('trust proxy')).toBe(false);
    }
  });

  it('hops 省略時は config.server.trustProxyHops が既定引数になり app を返す（チェーン可）', () => {
    const app = express();
    const returned = applyTrustProxy(app);
    expect(returned).toBe(app);
    const expected = config.server.trustProxyHops;
    expect(app.get('trust proxy')).toBe(expected === false ? false : expected);
  });
});

describe('req.ip / req.protocol 実測 - 直接接続モード（trust proxy オフ＝既定）', () => {
  it('ヘッダー無し: req.ip＝ソケットのループバックアドレス、protocol=http、secure=false、ips=[]', async () => {
    const res = await request(makeProbeApp(false)).get('/whoami').expect(200);
    expectLoopback(res.body.ip);
    expect(res.body.ips).toEqual([]);
    expect(res.body.protocol).toBe('http');
    expect(res.body.secure).toBe(false);
  });

  it('spoofed な X-Forwarded-For / X-Forwarded-Proto を一切無視（ip・protocol・ips とも不変）', async () => {
    const res = await request(makeProbeApp(false))
      .get('/whoami')
      .set('X-Forwarded-For', '203.0.113.9, 198.51.100.7')
      .set('X-Forwarded-Proto', 'https')
      .expect(200);
    expectLoopback(res.body.ip);
    expect(res.body.ips).toEqual([]);
    expect(res.body.protocol).toBe('http');
    expect(res.body.secure).toBe(false);
  });

  it('IPv6 の X-Forwarded-For も信用しない（req.ip はソケットアドレスのまま）', async () => {
    const res = await request(makeProbeApp(false))
      .get('/whoami')
      .set('X-Forwarded-For', '2001:db8::dead:beef')
      .expect(200);
    expectLoopback(res.body.ip);
    expect(res.body.protocol).toBe('http');
  });
});

describe('req.ip / req.protocol 実測 - プロキシモード（trust proxy オン）', () => {
  it('hops=1: req.ip＝XFF の右から1番目、protocol/secure は X-Forwarded-Proto 追従', async () => {
    const res = await request(makeProbeApp(1))
      .get('/whoami')
      .set('X-Forwarded-For', '203.0.113.9')
      .set('X-Forwarded-Proto', 'https')
      .expect(200);
    expect(res.body.ip).toBe('203.0.113.9');
    expect(res.body.ips).toEqual(['203.0.113.9']);
    expect(res.body.protocol).toBe('https');
    expect(res.body.secure).toBe(true);
  });

  it('hops=1: XFF が複数でも右から1番目（サーバーに一番近い＝1ホップ目の実クライアント）', async () => {
    const res = await request(makeProbeApp(1))
      .get('/whoami')
      .set('X-Forwarded-For', '198.51.100.7, 203.0.113.9')
      .expect(200);
    expect(res.body.ip).toBe('203.0.113.9');
    expect(res.body.ips).toEqual(['203.0.113.9']);
  });

  it('hops=2: 右から2番目を取り、req.ips は遠い順（左）に並ぶ', async () => {
    const res = await request(makeProbeApp(2))
      .get('/whoami')
      .set('X-Forwarded-For', '192.0.2.1, 198.51.100.7, 203.0.113.9')
      .set('X-Forwarded-Proto', 'https')
      .expect(200);
    expect(res.body.ip).toBe('198.51.100.7');
    expect(res.body.ips).toEqual(['198.51.100.7', '203.0.113.9']);
    expect(res.body.protocol).toBe('https');
  });

  it('hops=2: XFF が2件でも右から2番目（＝左端）を取る', async () => {
    const res = await request(makeProbeApp(2))
      .get('/whoami')
      .set('X-Forwarded-For', '198.51.100.7, 203.0.113.9')
      .expect(200);
    expect(res.body.ip).toBe('198.51.100.7');
  });

  it('hops=1: XFF が無ければソケットアドレスへ安全にフォールバック（protocol=http）', async () => {
    const res = await request(makeProbeApp(1)).get('/whoami').expect(200);
    expectLoopback(res.body.ip);
    expect(res.body.ips).toEqual([]);
    expect(res.body.protocol).toBe('http');
  });

  it('hops=1: X-Forwarded-Proto が http なら protocol=http（secure=false）', async () => {
    const res = await request(makeProbeApp(1))
      .get('/whoami')
      .set('X-Forwarded-For', '203.0.113.9')
      .set('X-Forwarded-Proto', 'http')
      .expect(200);
    expect(res.body.protocol).toBe('http');
    expect(res.body.secure).toBe(false);
  });
});

describe('レート制限キーは req.ip 追従 - loginLimiter 実測', () => {
  // express-rate-limit v8 の ERR_ERL_UNEXPECTED_X_FORWARDED_FOR（trust オフ＋XFF 同居で1回だけ
  // console.error 出力）を無音化するため spy を張る（リクエスト応答には影響しない＝検証は log のみ）。
  let errorSpy;
  beforeAll(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterAll(() => {
    errorSpy.mockRestore();
  });

  it('trust オフ: X-Forwarded-For を毎要求変えてもキーはソケット IP → 5×401 の後 6回目が 429（回避不可）', async () => {
    const code = uniqCode('off-spoof');
    const app = makeLoginApp(false);
    for (let i = 0; i < 5; i += 1) {
      await request(app)
        .post('/login')
        .set('X-Forwarded-For', '203.0.113.' + (100 + i))
        .send({ staff_code: code, password: 'wrong' })
        .expect(401);
    }
    const res = await request(app)
      .post('/login')
      .set('X-Forwarded-For', '203.0.113.200')
      .send({ staff_code: code, password: 'wrong' })
      .expect(429);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain('多すぎます');
  });

  it('trust オフ: XFF 無しの基準も 5×401 → 6回目 429（既存 scripts/test-login-ratelimit.mjs と同じ挙動）', async () => {
    const code = uniqCode('off-base');
    const app = makeLoginApp(false);
    for (let i = 0; i < 5; i += 1) {
      await request(app).post('/login').send({ staff_code: code, password: 'wrong' }).expect(401);
    }
    await request(app).post('/login').send({ staff_code: code, password: 'wrong' }).expect(429);
  });

  it('trust オン (hops=1): 実クライアント（XFF 右から1番目）単位でカウント → 5×401 の後 6回目 429', async () => {
    const code = uniqCode('on-same');
    const app = makeLoginApp(1);
    for (let i = 0; i < 5; i += 1) {
      await request(app)
        .post('/login')
        .set('X-Forwarded-For', '203.0.113.9')
        .send({ staff_code: code, password: 'wrong' })
        .expect(401);
    }
    await request(app)
      .post('/login')
      .set('X-Forwarded-For', '203.0.113.9')
      .send({ staff_code: code, password: 'wrong' })
      .expect(429);
  });

  it('trust オン (hops=1): 別クライアント6人（XFF 違い）は互いに影響せず全件 401', async () => {
    const code = uniqCode('on-multi');
    const app = makeLoginApp(1);
    for (let i = 0; i < 6; i += 1) {
      await request(app)
        .post('/login')
        .set('X-Forwarded-For', '203.0.113.' + (10 + i))
        .send({ staff_code: code, password: 'wrong' })
        .expect(401);
    }
  });
});

describe('logger.logFromRequest - ip_address は req.ip 優先（v3.2.2追加22）', () => {
  let logSpy;
  beforeEach(() => {
    logSpy = jest.spyOn(logger, 'log').mockResolvedValue(undefined);
  });
  afterEach(() => {
    logSpy.mockRestore();
  });

  it('req.ip があるとき ip_address＝req.ip（raw X-Forwarded-For チェーンは読まない）', async () => {
    const req = {
      ip: '203.0.113.9',
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-for': '9.9.9.9, 8.8.8.8', 'user-agent': 'jest-trust-proxy' },
      user: { id: 7 },
    };
    await logger.logFromRequest(req, 'TEST_ACTION', '/test/target');
    expect(logSpy).toHaveBeenCalledTimes(1);
    const entry = logSpy.mock.calls[0][0];
    expect(entry.ipAddress).toBe('203.0.113.9');
    expect(entry.userId).toBe(7);
    expect(entry.userAgent).toBe('jest-trust-proxy');
    expect(entry.action).toBe('TEST_ACTION');
    expect(entry.target).toBe('/test/target');
  });

  it('req.ip が無いときは socket アドレスへフォールバック', async () => {
    const req = {
      ip: undefined,
      socket: { remoteAddress: '::ffff:127.0.0.1' },
      headers: {},
    };
    await logger.logFromRequest(req, 'TEST_ACTION', '/t');
    expect(logSpy.mock.calls[0][0].ipAddress).toBe('::ffff:127.0.0.1');
  });

  it('req.ip も socket アドレスも無いとき ip_address＝null', async () => {
    const req = { ip: undefined, socket: {}, headers: {} };
    await logger.logFromRequest(req, 'TEST_ACTION', '/t');
    expect(logSpy.mock.calls[0][0].ipAddress).toBe(null);
  });
});

afterAll(async () => {
  // import 時に自動開始される ensureSchema（307 stmt）を pool.end() 前に完了させる。
  // さもないと「Cannot use a pool after calling end on the pool」の警告ノイズが大量に出る
  // （DB クエリしない本 suite は getDb() 経由の自然な待機が無いため明示的に待つ）。
  await ensureSchema();
  await closePool();
});
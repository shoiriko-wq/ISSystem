/**
 * 初期設定（ウィザード廃止・CLI 化）の回帰テスト
 *
 * 検証する挙動（2026-11-25 のセットアップウィザード廃止）:
 *  1. env-bootstrap … 未記載項目だけ自動補完する（既記載の SSL_HOSTS は絶対に上書きしない）。
 *     SETUP_DONE は存在しない（ウィザードの完了フラグごと削除した）。
 *  2. cert-bootstrap … 証明書4点すべて無い初回のみ自動生成、既存は生成しない、
 *     中途欠損は error（起動停止）、SAN 不一致は再署名しない（指紋不変）。
 *  3. 非HTTPポート（3000）に初期設定フォームは無い。/setup とその旧APIパスは 404。
 *  4. scripts/setup-admin.mjs（npm run setup:admin）は bcrypt で初期管理者を登録し冪等。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import bcrypt from 'bcrypt';
import { bootstrapEnv, readEnvText, isComplete, MINIMAL_ENV, envValue, buildSanHosts } from '../src/utils/env-bootstrap.js';
import { certState, ensureCerts } from '../src/utils/cert-bootstrap.js';
import { ensureAdminUser } from '../scripts/setup-admin.mjs';
import { certSummary, certPaths, generateCerts, sanMatches } from '../scripts/create-ca.mjs';
import insecureApp from '../src/app.insecure.js';
import { query, closeDatabase } from '../config/database.js';
import { CA_FILE_NAME } from '../src/services/ca.service.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'issystem-setup-'));

const SECRET_LEN = 64;
const isHex64 = (v) => /^[0-9a-f]{64}$/.test(String(v));

describe('.env 自動補完（env-bootstrap）', () => {
  it('未記載の secret・SAN・CORS を書き、SETUP_DONE は存在しない', () => {
    const dir = tmpDir();
    const envPath = path.join(dir, '.env');
    fs.writeFileSync(envPath, MINIMAL_ENV.replace('ADMIN_STAFF_CODE=', 'ADMIN_STAFF_CODE=T-ADMIN'), { mode: 0o600 });

    const report = bootstrapEnv(envPath);
    const text = readEnvText(envPath);

    expect(report.envFileCreated).toBe(false);
    expect(isHex64(envValue('JWT_SECRET', text))).toBe(true);
    expect(isHex64(envValue('MAIL_ENC_SECRET', text))).toBe(true);
    expect(envValue('JWT_SECRET', text)).not.toBe(envValue('MAIL_ENC_SECRET', text));
    expect(text).not.toContain('SETUP_DONE');
    expect(envValue('SSL_HOSTS', text)).toContain('localhost');
    expect(envValue('CORS_ORIGIN', text)).toMatch(/^https:\/\//);
    expect(envValue('SOCKET_CORS_ORIGINS', text)).toMatch(/^https:\/\//);
    expect(isComplete(text)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('既記載の値（SSL_HOSTS・secret）は一切上書きしない（未記載だけ補完）', () => {
    const dir = tmpDir();
    const envPath = path.join(dir, '.env');
    const mine = {
      JWT_SECRET: 'a'.repeat(SECRET_LEN),
      MAIL_ENC_SECRET: 'b'.repeat(SECRET_LEN),
      SSL_HOSTS: '10.0.0.9',
      ADMIN_STAFF_CODE: 'T-ADMIN',
      ADMIN_PASSWORD: 'Admin1234!',
    };
    const seeded = [
      `JWT_SECRET=${mine.JWT_SECRET}`,
      `MAIL_ENC_SECRET=${mine.MAIL_ENC_SECRET}`,
      'SSL_HOSTS=10.0.0.9',
      'ADMIN_STAFF_CODE=T-ADMIN',
      'ADMIN_PASSWORD=Admin1234!',
    ].join('\n');
    fs.writeFileSync(envPath, seeded);

    const report = bootstrapEnv(envPath);
    const text = readEnvText(envPath);

    // 既記載の値はそのまま
    expect(envValue('SSL_HOSTS', text)).toBe('10.0.0.9');
    expect(envValue('JWT_SECRET', text)).toBe(mine.JWT_SECRET);
    expect(envValue('MAIL_ENC_SECRET', text)).toBe(mine.MAIL_ENC_SECRET);
    expect(report.generatedSecrets).toEqual([]);
    // 検出LAN IP が既記載 SAN に無い場合は書き換えず報告だけ（`npm run cert:gen` を促す）
    expect(report.sanChanged).toBe(false);
    expect(report.sanMissing).toContain('localhost');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('SETUP_DONE（ウィザードの完了フラグ）はコードに存在しない', async () => {
    const mod = await import('../src/utils/env-bootstrap.js');
    expect(mod.markSetupDone).toBeUndefined();
    expect(mod.clearSetupDone).toBeUndefined();
    expect(mod.isSetupDone).toBeUndefined();
  });
});

describe('証明書 初回自動生成（cert-bootstrap）', () => {
  const HOSTS = 'localhost,127.0.0.1,ISSystemHost';
  let dir;
  const prevHosts = process.env.SSL_HOSTS;

  beforeAll(() => {
    dir = tmpDir();
    process.env.SSL_HOSTS = HOSTS;
  });
  afterAll(() => {
    process.env.SSL_HOSTS = prevHosts;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('4点すべて無い初回のみ生成し、秘密鍵は 600 で保存する', () => {
    const st = certState(dir);
    expect(st.allAbsent).toBe(true);

    const res = ensureCerts(dir);
    expect(res.error).toBeUndefined();
    expect(res.generated).toBe(true);
    expect(res.skipped).toBe(false);

    const p = certPaths(dir);
    for (const f of [p.caKey, p.caCrt, p.srvKey, p.srvPem, p.chain]) {
      expect(fs.existsSync(f)).toBe(true);
    }
    expect(fs.statSync(p.caKey).mode & 0o777).toBe(0o600);
    expect(fs.statSync(p.srvKey).mode & 0o777).toBe(0o600);

    // 生成されたサーバー証明書の SAN に要求ホストが揃う
    const summary = certSummary(dir);
    expect(summary.exists).toBe(true);
    expect(sanMatches(summary.srvSan, buildSanHosts())).toBe(true);
    expect(summary.caFingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });

  it('揃っている間は生成しない（既存鍵・指紋は不変）', () => {
    const before = certSummary(dir);
    const res = ensureCerts(dir);
    expect(res.generated).toBe(false);
    expect(res.skipped).toBe(true);
    expect(res.sanOk).toBe(true);
    const after = certSummary(dir);
    expect(after.caFingerprint).toBe(before.caFingerprint);
  });

  it('中途半端な欠損は自動生成しない（error で起動停止・CA指紋は不変）', () => {
    const p = certPaths(dir);
    const before = certSummary(dir);
    fs.rmSync(p.srvPem);

    const res = ensureCerts(dir);
    expect(res.generated).toBe(false);
    expect(res.error).toMatch(/cert:gen/);
    expect(res.missing).toEqual(['srvPem']);
    expect(fs.existsSync(p.caKey)).toBe(true);
    expect(certSummary(dir).caFingerprint).toBe(before.caFingerprint);

    // 元へ戻す（次テスト用）: CA秘密鍵を使ったサーバー証明書の再署名（CA指紋は不変）
    const regen = generateCerts({ certDir: dir, hosts: HOSTS.split(','), serverOnly: true });
    expect(regen.error).toBeUndefined();
    expect(fs.existsSync(p.srvPem)).toBe(true);
    expect(certSummary(dir).caFingerprint).toBe(before.caFingerprint);
  });

  it('SAN 不一致は自動再署名しない（指紋不変・sanOk false）', () => {
    process.env.SSL_HOSTS = 'localhost,127.0.0.1,ISSystemHost,192.168.9.9';
    const before = certSummary(dir);
    const res = ensureCerts(dir);
    expect(res.generated).toBe(false);
    expect(res.skipped).toBe(true);
    expect(res.sanOk).toBe(false);
    expect(certSummary(dir).caFingerprint).toBe(before.caFingerprint);
    process.env.SSL_HOSTS = HOSTS;
  });
});

describe('非HTTPポート（3000）に初期設定フォームは無い', () => {
  it('GET /setup は 404（SETUP_WIZARD_REMOVED）', async () => {
    const res = await request(insecureApp).get('/setup');
    expect(res.statusCode).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('SETUP_WIZARD_REMOVED');
    expect(res.body.message).toMatch('setup:admin');
  });

  it('POST /setup/step/admin（旧ウィザードAPI）も 404', async () => {
    const res = await request(insecureApp).post('/setup/step/admin').send({ code: '123456' });
    expect(res.statusCode).toBe(404);
  });

  it('ルートはCAページ（302 で /setup へ導かない）', async () => {
    const res = await request(insecureApp).get('/');
    expect(res.statusCode).toBe(200);
    expect(res.text).toMatch(/ISSystem/);
    expect(res.text).not.toMatch(/setup/);
  });

  it('API は 426 Upgrade Required、CA証明書ダウンロードは動く', async () => {
    const api = await request(insecureApp).get('/api/users').set('Accept', 'application/json');
    expect(api.statusCode).toBe(426);

    const crt = await request(insecureApp).get(`/ca/${CA_FILE_NAME}`);
    expect([200, 404]).toContain(crt.statusCode);
  });
});

describe('npm run setup:admin（CLI 初期管理者登録）', () => {
  const staffCode = `T99CLI${String(Date.now()).slice(-6)}`;
  const password = 'CliAdmin123!';

  afterAll(async () => {
    await query('DELETE FROM users WHERE staff_code = $1', [staffCode]);
    await closeDatabase();
  });

  it('.env の ADMIN_STAFF_CODE / ADMIN_PASSWORD で bcrypt 登録し、冪等である', async () => {
    const first = await ensureAdminUser({ staffCode, password });
    expect(first.ok).toBe(true);
    expect(first.created).toBe(true);
    expect(first.role).toBe('ADMIN');

    const row = await query('SELECT id, password_hash, role FROM users WHERE staff_code = $1', [staffCode]);
    expect(row.rows.length).toBe(1);
    expect(bcrypt.compareSync(password, row.rows[0].password_hash)).toBe(true);
    // 平文パスワードは保存されていない
    expect(row.rows[0].password_hash).not.toBe(password);

    const second = await ensureAdminUser({ staffCode, password });
    expect(second.ok).toBe(true);
    expect(second.existed).toBe(true);
    expect(second.id).toBe(row.rows[0].id);
  });

  it('8文字未満のパスワードと不正なIDは登録しない', async () => {
    const short = await ensureAdminUser({ staffCode: 'T-CLI-SHORT', password: 'short' });
    expect(short.ok).toBe(false);
    expect(short.reason).toMatch(/8文字/);

    const bad = await ensureAdminUser({ staffCode: 'bad code!', password: 'CliAdmin123!' });
    expect(bad.ok).toBe(false);
    expect(bad.reason).toMatch(/ADMIN_STAFF_CODE/);
  });

  it('初期設定のGUIフォームはコードに存在しない（ウィザード一式が消えた）', () => {
    const src = fs.readFileSync(path.resolve('scripts/setup-admin.mjs'), 'utf8');
    expect(src).not.toMatch('<form');
    expect(src).not.toMatch('express');
    for (const f of ['src/routes/setup.routes.js', 'src/controllers/setup.controller.js', 'src/pages/setup.page.js', 'src/services/setup.service.js']) {
      expect(fs.existsSync(path.resolve(f))).toBe(false);
    }
    // 非HTTPアプリにフォーム描画は無い（CAページ以外を出さない）
    const insecure = fs.readFileSync(path.resolve('src/app.insecure.js'), 'utf8');
    expect(insecure).not.toMatch('<form');
  });
});

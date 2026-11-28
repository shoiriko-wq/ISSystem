/**
 * ISSystem プライベートCA・サーバー証明書生成モジュール
 *
 * OpenSSL を使って自己署名のルートCA（プライベートCA）と、
 * そのCAで署名されたサーバー証明書（HTTPS/WSS用）を certs/ に生成する。
 * ルートCAは Windows ユーザーに親切な .crt（PEM 内容・ダブルクリックで開ける）で出力する。
 *
 * 実行:  npm run cert:gen            # 未存在時のみ生成（冪等）
 *        npm run cert:gen -- --force # 既存があっても CA も含め一切を再生成
 *        npm run cert:gen -- --server-only # 既存ルートCAを再利用しサーバー証明書のみ再署名
 *          （SAN=SSL_HOSTS 変更時に推奨。CA が変わらないため端末の信頼ストア設定は有効のまま）
 *
 * 環境変数（.env から読む。シェル環境変数が優先）:
 *   SSL_DIR   = 出力ディレクトリ (既定: ./certs)
 *   SSL_HOSTS = 証明書のSANに含めるホスト/IP (既定: localhost,issystem.local,127.0.0.1,::1)
 *              LAN 端末が https://IP:3443 を開くにはその IPv4 を必ず含める必要がある
 *              （SAN 不一致はブラウザが警告なしで接続を拒否する）。IP は DHCP 予約を推奨。
 *
 * ※ 初期設定ウィザード（src/services/setup.service.js）も generateCerts() を呼ぶ。
 *    import 時は OpenSSL を探索しない（findOpenSSL() は呼ばれた時だけ探索し、見つからなければ
 *    GUI へ「OpenSSL が見つかりません」を出せる）。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * CLI（npm run cert:gen）用の .env 読み込み。
 * import 時（初期設定ウィザードから呼ばれるとき）には絶対に読まない
 * — ウィザードは process.env（サーバーの .env）を使い、別の .env が
 *   process.env を汚染するのを防ぐ（SSL_DIR / SETUP_DONE の混入）。
 */
const loadEnvForCli = () => {
  dotenv.config({ path: path.join(ROOT, '.env'), override: false, quiet: true });
};

export const CA_SUBJECT = '/C=JP/O=ISSystem/OU=Staff Room Net/CN=ISSystem Private Root CA';
export const SRV_SUBJECT = '/C=JP/O=ISSystem/OU=Staff Room Net/CN=localhost';
export const CA_DAYS = 3650; // ルートCA: 10年
export const SRV_DAYS = 825; // サーバー証明書: 約2年（OpenSSL 上限 825日）

// 証明書の SHA-256 指紋（DER をハッシュし AA:BB:.. 形式で返す）
export const sha256Fingerprint = (x509) =>
  crypto
    .createHash('sha256')
    .update(x509.raw)
    .digest('hex')
    .toUpperCase()
    .match(/../g)
    .join(':');

/**
 * OpenSSL の実行ファイルを探索する
 *  1. 環境変数 OPENSSL（フルパス指定） 2. PATH 上の "openssl"
 *  3. Git for Windows 同梱の openssl.exe 4. Program Files (x86)\OpenSSL、GnuWin32、System32 など
 */
export const findOpenSSL = () => {
  const candidates = [];
  if (process.env.OPENSSL) candidates.push(process.env.OPENSSL);
  candidates.push('openssl');

  const programFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const systemRoot = process.env['SystemRoot'] || 'C:\\Windows';

  candidates.push(path.join(programFiles, 'Git', 'usr', 'bin', 'openssl.exe'));
  candidates.push(path.join(programFiles, 'Git', 'bin', 'openssl.exe'));

  for (const base of [programFiles, programFilesX86]) {
    for (const name of ['OpenSSL', 'OpenSSL-Win64', 'OpenSSL-Win32', 'GnuWin32', 'ScadaMobile4x']) {
      const exe = path.join(base, name, 'bin', 'openssl.exe');
      if (fs.existsSync(exe)) candidates.push(exe);
    }
  }
  candidates.push(path.join(systemRoot, 'System32', 'openssl.exe'));

  for (const cand of candidates) {
    try {
      execFileSync(cand, ['version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      return cand;
    } catch {
      // この候補は使えない → 次を試す
    }
  }
  return null;
};

/** SAN 用の DNS/IP 項目を組み立てる（::1 は OpenSSL 表記 0:0:0:0:0:0:0:1） */
export const sanItemsOf = (hosts) =>
  hosts
    .map((h) => String(h).trim())
    .filter(Boolean)
    .map((h) => {
      if (h === '::1') return 'IP:0:0:0:0:0:0:0:1';
      if (/^\d+(\.\d+){3}$/.test(h)) return `IP:${h}`;
      return `DNS:${h}`;
    });

/** certs/ 内の各種パスを解決する */
export const certPaths = (certDir) => {
  const dir = path.resolve(ROOT, certDir || process.env.SSL_DIR || 'certs');
  return {
    dir,
    caKey: path.join(dir, 'issystem-ca.key'),
    caCrt: path.join(dir, 'issystem-ca.crt'), // PEM 内容・.crt 拡張（Windows 用）
    caPem: path.join(dir, 'issystem-ca.pem'), // 旧来名（PEMコピー・常に .crt と同期）
    srvKey: path.join(dir, 'server.key'),
    srvPem: path.join(dir, 'server.pem'),
    chain: path.join(dir, 'chain.pem'),
    ext: path.join(dir, 'server.ext'),
    csr: path.join(dir, 'server.csr'),
    serial: path.join(dir, 'issystem-ca.srl'),
  };
};

/** 証明書の现状（存在・指紋・SAN・有効期限・OpenSSL の有無）を読む */
export const certSummary = (certDir) => {
  const p = certPaths(certDir);
  const openssl = findOpenSSL();
  const summary = {
    exists: fs.existsSync(p.caKey) && fs.existsSync(p.caCrt) && fs.existsSync(p.srvKey) && fs.existsSync(p.srvPem),
    dir: p.dir,
    caFile: p.caCrt,
    openssl,
    caFingerprint: null,
    caSan: null,
    caValidTo: null,
    srvSan: null,
    srvValidTo: null,
    issuer: null,
  };
  if (!fs.existsSync(p.caCrt)) return summary;
  try {
    const ca = new crypto.X509Certificate(fs.readFileSync(p.caCrt));
    summary.caFingerprint = sha256Fingerprint(ca);
    summary.caSan = ca.subjectAltName || null;
    summary.caValidTo = ca.validTo;
    if (fs.existsSync(p.srvPem)) {
      const srv = new crypto.X509Certificate(fs.readFileSync(p.srvPem));
      summary.srvSan = srv.subjectAltName || null;
      summary.srvValidTo = srv.validTo;
      summary.issuer = srv.issuer;
    }
  } catch (e) {
    summary.error = e.message;
  }
  return summary;
};

/** サーバー証明書の SAN が要求ホスト群と一致するか（OpenSSL 表記で比較） */
export const sanMatches = (srvSan, hosts) => {
  // 証明書側は "DNS:localhost, IP Address:127.0.0.1"、生成側は "DNS:localhost, IP:127.0.0.1" を出す
  // → 接頭辞を吸収して正規化し、集合として一致を見る
  const norm = (v) => {
    const s = String(v).trim();
    if (/^IP Address:/i.test(s)) return `ip:${s.slice(11).trim().toLowerCase()}`;
    if (/^IP:/i.test(s)) return `ip:${s.slice(3).trim().toLowerCase()}`;
    if (/^DNS:/i.test(s)) return s.slice(4).trim().toLowerCase();
    return s.toLowerCase();
  };
  const want = sanItemsOf(hosts).map(norm);
  const got = String(srvSan || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(norm);
  if (got.length === 0) return false;
  return want.every((w) => got.includes(w)) && got.every((g) => want.includes(g));
};

/**
 * ルートCA + サーバー証明書（SAN 付き）を生成する（CLI と初期設定ウィザードの共通実装）
 * @param {Object} opts
 * @param {string} opts.certDir  出力ディレクトリ（既定 .env の SSL_DIR = certs）
 * @param {string[]} opts.hosts  SAN ホスト群（既定 buildSanHosts の結果）
 * @param {boolean} opts.force    既存があっても CA も含め一切を再生成
 * @param {boolean} opts.serverOnly 既存ルートCAを再利用しサーバー証明書のみ再署名
 * @param {(line:string)=>void} opts.log  ログ出力（CLI は console.log、ウィザードは配列へ集める）
 * @returns {{generated:boolean, skipped:boolean, summary:Object, log:string[]}}
 */
export function generateCerts(opts = {}) {
  const log = [];
  const emit = (line) => {
    log.push(line);
    if (opts.log) opts.log(line);
  };

  const certDir = opts.certDir || process.env.SSL_DIR || 'certs';
  const hosts = Array.isArray(opts.hosts) ? opts.hosts : String(opts.hosts || process.env.SSL_HOSTS || 'localhost,issystem.local,issystem,127.0.0.1,::1').split(',').map((s) => s.trim()).filter(Boolean);
  const force = Boolean(opts.force);
  const serverOnly = Boolean(opts.serverOnly);

  const bin = findOpenSSL();
  if (!bin) {
    const msg =
      'OpenSSL が見つかりませんでした。Git for Windows をインストールするか、' +
      '環境変数 OPENSSL に openssl.exe のフルパスを設定してください。';
    emit(`❌ ${msg}`);
    return { generated: false, skipped: false, summary: certSummary(certDir), log, error: msg };
  }

  const openssl = (args) => execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const p = certPaths(certDir);
  const san = sanItemsOf(hosts);

  emit(`OpenSSL: ${bin}`);
  emit(`出力ディレクトリ: ${p.dir}`);
  emit(`SANホスト: ${hosts.join(', ')}`);

  if (serverOnly && (!fs.existsSync(p.caKey) || !fs.existsSync(p.caCrt))) {
    const msg = '--server-only には既存のルートCA (certs/issystem-ca.key / issystem-ca.crt) が必要です。';
    emit(`❌ ${msg}`);
    return { generated: false, skipped: false, summary: certSummary(certDir), log, error: msg };
  }

  if (fs.existsSync(p.caCrt) && fs.existsSync(p.srvPem) && !force && !serverOnly) {
    emit('✅ 証明書は既に存在します。');
    return { generated: false, skipped: true, summary: certSummary(certDir), log };
  }

  fs.mkdirSync(p.dir, { recursive: true });
  fs.chmodSync(p.dir, 0o755);

  // 1. ルートCA（自己署名・CA拡張・SAN付き）
  if (serverOnly) {
    emit('[1/4] ルートCA は既存のまま再利用します（--server-only）');
  } else {
    emit('[1/4] ルートCA を生成中...');
    openssl([
      'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-days', String(CA_DAYS), '-nodes',
      '-keyout', p.caKey,
      '-out', p.caCrt,
      '-subj', CA_SUBJECT,
      // SAN を CA にも付与する（サーバー証明書と同じホスト名/IP。信頼ストアや
      // SAN を要求するツールが CA を拒否しないため）
      '-addext', `subjectAltName=${san.join(',')}`,
      '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
      '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
    ]);
    fs.chmodSync(p.caKey, 0o600);
    fs.chmodSync(p.caCrt, 0o644);
    // 旧来名 issystem-ca.pem は常に .crt と同一内容に保つ（古いCAの取り残しを防ぐ）
    fs.copyFileSync(p.caCrt, p.caPem);
  }


  // 2. サーバー鍵 + CSR
  emit('[2/4] サーバー鍵・CSR を生成中...');
  openssl([
    'req', '-new', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', p.srvKey,
    '-out', p.csr,
    '-subj', SRV_SUBJECT,
  ]);
  fs.chmodSync(p.srvKey, 0o600);

  // 3. サーバー証明書（CAで署名、SAN/サーバー認証拡張付き）
  emit('[3/4] サーバー証明書をCAで署名中...');
  fs.writeFileSync(
    p.ext,
    [
      `subjectAltName=${san.join(',')}`,
      'basicConstraints=CA:FALSE',
      'keyUsage=digitalSignature,keyEncipherment',
      'extendedKeyUsage=serverAuth',
    ].join('\n') + '\n',
    'utf8'
  );
  openssl([
    'x509', '-req',
    '-in', p.csr,
    '-CA', p.caCrt,
    '-CAkey', p.caKey,
    '-CAcreateserial',
    '-out', p.srvPem,
    '-days', String(SRV_DAYS),
    '-sha256',
    '-extfile', p.ext,
  ]);
  fs.chmodSync(p.srvPem, 0o644);

  // 4. 検証 + 中間チェーンファイル
  emit('[4/4] 証明書の検証...');
  const verify = openssl(['verify', '-CAfile', p.caCrt, p.srvPem]).trim();
  emit(`  openssl verify: ${verify}`);

  fs.writeFileSync(p.chain, fs.readFileSync(p.srvPem, 'utf8') + fs.readFileSync(p.caCrt, 'utf8'), 'utf8');

  // 後片付け（CSR / ext / serial は一時ファイル）
  for (const f of [p.csr, p.ext, p.serial]) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }

  return { generated: true, skipped: false, summary: certSummary(certDir), log };
}

/** 証明書情報を表示する（CLI） */
const printInfo = (summary) => {
  console.log('');
  if (!summary.caFingerprint) {
    console.warn('[WARN] 証明書情報が見つかりません');
    return;
  }
  console.log(`ルートCA   : ${summary.issuer ? 'ISSystem Private Root CA' : ''}`);
  console.log(`  SHA-256指紋: ${summary.caFingerprint}`);
  console.log(`  SAN        : ${summary.caSan || '(なし)'}`);
  console.log(`  有効期限   : ${summary.caValidTo}`);
  console.log(`サーバー証明書: localhost`);
  console.log(`  発行者     : ${summary.issuer}`);
  console.log(`  SAN        : ${summary.srvSan || '(なし)'}`);
  console.log(`  有効期限   : ${summary.srvValidTo}`);
};

/** CLI エントリポイント（npm run cert:gen） */
const main = () => {
  loadEnvForCli();
  const force = process.argv.includes('--force');
  // --server-only: 既存のルートCA（issystem-ca.key / issystem-ca.crt）を再利用し、
  // サーバー証明書だけを SAN（SSL_HOSTS）付きで再署名する。CA を再生成しないため
  // 各端末の信頼ストア設定はそのまま有効（SAN 変更の推奨経路）。
  const serverOnly = process.argv.includes('--server-only');

  console.log('====================================================');
  console.log('ISSystem プライベートCA / サーバー証明書 生成');
  console.log('====================================================');

  const res = generateCerts({ force, serverOnly, log: (l) => console.log(l) });
  printInfo(res.summary);

  console.log('');
  console.log('【次のステップ】');
  if (serverOnly) {
    console.log('  1. ルートCA は変更していません（指紋は不変）。各端末の信頼ストア設定は有効のまま。');
    console.log('     → サーバーを再起動し、ブラウザで https://<SANのホスト/IP>:3443/ を開く。');
  } else {
    console.log('  1. 端末の信頼ストアに certs/issystem-ca.crt をインストール（ブラウザ/OS/Node）');
    console.log('     - Windows: .crt をダブルクリック →「信頼されたルート」にインストール');
    console.log('     - macOS:   開いて「環境」で常時信頼');
    console.log('     - Node:    NODE_EXTRA_CA_CERTS=./certs/issystem-ca.crt');
  }
  console.log('  2. サーバーを起動: npm start （HTTPS: 3443, 非HTTPはCAダウンロードページを表示）');
  if (res.error) process.exit(1);
};

// 直接実行（npm run cert:gen）のときだけ main() を走らせる。
// import（初期設定ウィザード）では main() は走らない。
const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) main();


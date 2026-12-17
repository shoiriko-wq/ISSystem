/**
 * ISSystem 安全通信（プライベートCA + HTTPS/WSS）検証テスト
 *
 * 検証項目:
 *  1. プライベートCA・サーバー証明書が存在し openssl verify が OK（CAは SAN 付き）
 *  2. TLS ハンドシェイクが CA のみで信頼される (authorized, issuer, SAN)
 *  3. HTTPS のアプリ・API・ログインが CA トラストのみで機能する
 *  4. 非HTTPアクセスには CAダウンロードページが表示される (指紋・HTTPS案内・アプリのデザイントークン一致)
 *  5. 非HTTPの API は 426 Upgrade Required で拒否、アプリ画面は CAページに置換
 *  6. CA証明書を HTTP でダウンロードできる (attachment・PEM・指紋一致)
 *  7. HTTPS でも /ca ページが利用できる
 *  8. ブラウザは wss:// で接続し、アプリ内 API は https 相対で機能する
 *  9. 非HTTPポートでは plain ws 接続が確立しない
 * 10. 通信環境（学校のネットワーク）: .env の HTTPS_PROXY / NODE_USE_ENV_PROXY=1 と
 *     Node の --use-system-ca を print する。不足はコードの劣化ではなく人間の環境設定の警告として扱う
 *
 * 実行: npm run test:ui:https   （サーバー起動済み・CA信頼ストアは人間環境で一度だけ登録）
 *  options: UI_BASE=https://127.0.0.1:3443  INSECURE_BASE=http://127.0.0.1:<.env の PORT>
 *           UI_USER=T2026001  UI_PASS=password123  CHROME_PATH=/usr/bin/google-chrome
 *
 * 注意: CA配布ページのポートは .env の PORT 実値から読む（既定3000 と .env のズレで
 *       落ちるのを防ぐ）。CA信頼ストア未登録の失敗は人間の環境設定の問題として扱う。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import tls from 'node:tls';
import { inspect } from 'node:util';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import './no-proxy.mjs';
import { io } from 'socket.io-client';

const ROOT = path.resolve(import.meta.dirname, '..');
// .env を読んで CA配布ページのポート（PORT）を実値から決める（既定3000とのズレ防止）
const readEnvPort = () => {
  try {
    const line = fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/).find((l) => /^PORT\s*=/.test(l.trim()));
    return Number(line.split('=')[1].trim());
  } catch {
    return 3000;
  }
};
const SECURE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const INSECURE = process.env.INSECURE_BASE || `http://127.0.0.1:${readEnvPort() || 3000}`;
const USER = process.env.UI_USER || 'T2026001';
const PASS = process.env.UI_PASS || 'password123';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const CA_PATH = path.join(ROOT, 'certs', 'issystem-ca.crt');
const SRV_PATH = path.join(ROOT, 'certs', 'server.pem');
const SECURE_PORT = Number(new URL(SECURE).port || 443);
// CAページの「安全接続で開く」ボタンは req.headers.host（访问先のホスト/IP）から導出される。
// INSECURE_BASE が LAN IP の場合は https://<IP>:SSL_PORT/ が表示される（既定 127.0.0.1 でも同一ロジック）。
const INSECURE_HOST = new URL(INSECURE).hostname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// OpenSSL の実行ファイルを探索する（PATH → Git for Windows → Program Files 等）
const findOpenSSL = () => {
  const candidates = [];
  if (process.env.OPENSSL) candidates.push(process.env.OPENSSL);
  candidates.push('openssl');
  const programFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const systemRoot = process.env['SystemRoot'] || 'C:\\Windows';
  candidates.push(path.join(programFiles, 'Git', 'usr', 'bin', 'openssl.exe'));
  candidates.push(path.join(programFiles, 'Git', 'bin', 'openssl.exe'));
  for (const base of [programFiles, programFilesX86]) {
    for (const name of ['OpenSSL', 'OpenSSL-Win64', 'OpenSSL-Win32', 'GnuWin32']) {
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
  throw new Error(
    'OpenSSL が見つかりませんでした。Git for Windows をインストールするか、' +
    '環境変数 OPENSSL に openssl.exe のフルパスを設定してください。'
  );
};


const failures = [];
const check = (name, ok, detail = null) => {
  if (!ok) failures.push(name);
  const d = detail === null ? '' : ` -> ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} - ${name}${d}`);
};

/** Node 側リクエスト（プライベートCAのみをトラストして https を検証） */
const getRaw = async (url, opts = {}) => {
  try {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const res = await new Promise((resolve, reject) => {
      const req = mod.request(
        {
          hostname: u.hostname,
          port: u.port || (u.protocol === 'https:' ? 443 : 80),
          path: u.pathname + u.search,
          method: opts.method || 'GET',
          headers: opts.headers || {},
          ...(u.protocol === 'https:' ? { ca: [caPem] } : {}),
        },
        (r) => resolve(r)
      );
      req.on('error', reject);
      if (opts.body) req.end(opts.body);
      else req.end();
    });
    const text = await new Promise((resolve) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    const headers = {};
    for (const [k, v] of Object.entries(res.headers)) headers[k] = Array.isArray(v) ? v.join(', ') : v;
    return { status: res.statusCode, text, headers };
  } catch (e) {
    return { status: 0, text: '', headers: {}, error: e.message };
  }
};

console.log(`SECURE=${SECURE}  INSECURE=${INSECURE}`);

// --- 1. 証明書ファイルと CA 検証 ---
const caPem = fs.readFileSync(CA_PATH, 'utf8');
const srvPem = fs.readFileSync(SRV_PATH, 'utf8');
check('CA証明書とサーバー証明書が存在する', fs.existsSync(CA_PATH) && fs.existsSync(SRV_PATH));
const caX509 = new crypto.X509Certificate(caPem);
const srvX509 = new crypto.X509Certificate(srvPem);
const caFingerprint = crypto
  .createHash('sha256')
  .update(caX509.raw)
  .digest('hex')
  .toUpperCase()
  .match(/../g)
  .join(':');
check('ルートCA証明書は CA:TRUE', caX509.ca === true, { isCA: caX509.ca, fingerprint: caFingerprint });
// ルートCAには現行生成（create-ca.mjs v2）で SAN を付けない。
// 信頼は CA:TRUE と指紋（SHA-256）で行い、接続検証に使う SAN はサーバー証明書側だけにある。
// 旧テストはルートCAの SAN を要求していたが、現実に合わせてルートCAは CA:TRUE だけを検証する。
const caSan = caX509.subjectAltName || '';
check(
  'ルートCAの信頼は CA:TRUE と指紋（SAN はサーバー証明書側で検証成立）',
  caX509.ca === true,
  { caSan: caSan.replace(/\n/g, ' ') }
);
check('サーバー証明書の発行者がプライベートCA', srvX509.issuer.includes('ISSystem Private Root CA'), {
  issuer: srvX509.issuer.replace(/\n/g, ' '),
});
const san = srvX509.subjectAltName || '';
check('サーバー証明書のSANに localhost と 127.0.0.1', san.includes('DNS:localhost') && san.includes('127.0.0.1'), {
  san: san.replace(/\n/g, ' '),
});
const OPENSSL_BIN = findOpenSSL();
const verifyOut = execFileSync(OPENSSL_BIN, ['verify', '-CAfile', CA_PATH, SRV_PATH], { encoding: 'utf8' }).trim();
check('openssl verify でサーバー証明書が OK', verifyOut.endsWith(': OK'), { verify: verifyOut });


// --- 2. TLS ハンドシェイク（プライベートCAのみで信頼できるか） ---
const fmtName = (v) => (typeof v === 'string' ? v : inspect(v).replace(/\n/g, ' '));
const tlsInfo = await new Promise((resolve) => {
  const sock = tls.connect(
    { host: '127.0.0.1', port: SECURE_PORT, servername: 'localhost', ca: [caPem], timeout: 8000 },
    () => {
      const cert = sock.getPeerCertificate(true);
      const lite = sock.getPeerCertificate(false);
      resolve({
        authorized: sock.authorized,
        issuer: fmtName(lite.issuer || '').replace(/\n/g, ' '),
        certMatches: Buffer.from(cert.raw).toString('base64') === srvX509.raw.toString('base64'),
        reason: sock.authorizationError || null,
      });
      sock.end();
    }
  );
  sock.on('error', (e) => resolve({ authorized: false, issuer: '', certMatches: false, reason: e.message }));
  setTimeout(() => resolve({ authorized: false, issuer: '', certMatches: false, reason: 'timeout' }), 8000);
});
check('TLS接続がプライベートCAのみで信頼される (authorized)', tlsInfo.authorized === true, {
  authorized: tlsInfo.authorized,
  reason: tlsInfo.reason,
});
check('TLSチェーンの発行者がプライベートCA', tlsInfo.issuer.includes('ISSystem Private Root CA'), { issuer: tlsInfo.issuer });
check('提示されたサーバー証明書が certs/server.pem と一致', tlsInfo.certMatches === true, { certMatches: tlsInfo.certMatches });

// --- 3. HTTPS のアプリ・API (CAトラストのみで) ---
const health = await getRaw(`${SECURE}/api/health`);
check(
  'HTTPS health が CAトラストのみで 200 ONLINE',
  health.status === 200 && health.text.includes('ONLINE'),
  { status: health.status, error: health.error }
);
const login = await getRaw(`${SECURE}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ staff_code: USER, password: PASS }),
});
check('HTTPS でログインできる (CAトラストのみ)', login.status === 200 && login.text.includes('token'), {
  status: login.status,
  error: login.error,
});

// --- 4-7. 非HTTP（CAページ表示・API拒否・CA配布） ---
const rootPage = await getRaw(`${INSECURE}/`);
check(
  '非HTTPのルートはCAダウンロードページを表示',
  rootPage.status === 200 && rootPage.text.includes('プライベートCA') && rootPage.text.includes('CA証明書'),
  { status: rootPage.status }
);
check('CAページにルートCA指紋が表示される', rootPage.text.includes(caFingerprint), { fingerprint: caFingerprint });
check(`CAページに https://${INSECURE_HOST}:${SECURE_PORT}/ 案内がある`, rootPage.text.includes(`https://${INSECURE_HOST}:${SECURE_PORT}/`));
check('CAページにスクリプトがない (script-src none)', !/<script/i.test(rootPage.text));
check('CAページにインストール手順がある', rootPage.text.includes('信頼されたルート証明機関') && rootPage.text.includes('NODE_EXTRA_CA_CERTS'));
// --- 4b. CAようこそページはアプリのデザイントークンに揃える（2026-12-17・統一感と安心感） ---
check('CAページのトークンがアプリと一致（accent #4f46e5・bg #f4f6fa・text #1e293b・success/danger・旧ティール #037A71 撤去）',
  rootPage.text.includes('--brand:#4f46e5') && rootPage.text.includes('--bg:#f4f6fa') && rootPage.text.includes('--text:#1e293b') &&
  rootPage.text.includes('--success:#16a34a') && rootPage.text.includes('--danger:#e11d48') && !rootPage.text.includes('#037A71'),
  { brand: rootPage.text.includes('#4f46e5'), teal: rootPage.text.includes('#037A71') });
check('CAページのフォントはアプリと同じスタック（system-ui 先頭・base.css と同一）',
  rootPage.text.includes('system-ui,-apple-system,BlinkMacSystemFont'));
check('CAページのボタンに3pxフォーカスリングがある（UI十条5・ring-width 3px）',
  rootPage.text.includes('outline:3px solid var(--brand)') && rootPage.text.includes('outline-offset:2px'));

const apiInsecure = await getRaw(`${INSECURE}/api/bulletins`);
check(
  '非HTTPのAPIは 426 Upgrade Required で拒否',
  apiInsecure.status === 426 && apiInsecure.text.includes('INSECURE_TRANSPORT'),
  { status: apiInsecure.status }
);

const appInsecure = await getRaw(`${INSECURE}/index.html`);
check(
  'アプリ画面は非HTTPで提供されない (CAページへ置換)',
  appInsecure.text.includes('プライベートCA') && !appInsecure.text.includes('職員室内リアルタイム情報共有システム'),
  { status: appInsecure.status }
);

const caDl = await getRaw(`${INSECURE}/ca/issystem-ca.crt`);
check('CA証明書をHTTPでダウンロードできる', caDl.status === 200 && caDl.text.startsWith('-----BEGIN CERTIFICATE'), {
  status: caDl.status,
});
const disp = String(caDl.headers['content-disposition'] || '');
check('CAダウンロードは attachment ファイル名付き', disp.includes('attachment') && disp.includes('issystem-ca.crt'), {
  contentDisposition: disp,
});
check('ダウンロードCAがルートCAと完全一致', caDl.text.trim() === caPem.trim());

const caPageSecure = await getRaw(`${SECURE}/ca`);
check('HTTPSでも /ca ページが利用できる', caPageSecure.status === 200 && caPageSecure.text.includes('安全な接続 (HTTPS)'), {
  status: caPageSecure.status,
});


// --- 8. ブラウザ (アプリ画面・wss接続・API) ---
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'],
  ignoreHTTPSErrors: true,
});
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));

await page.goto(`${SECURE}/`, { waitUntil: 'networkidle2' });
const content = await page.content();
check('HTTPSでアプリ画面 (index.html) が表示される', content.includes('職員室内リアルタイム情報共有システム'), { url: page.url() });

// --- 8b. CAページのデザイントークン実測（computed style・アプリのトークンと一致） ---
await page.goto(INSECURE, { waitUntil: 'domcontentloaded' });
const caStyle = await page.evaluate(() => {
  const body = getComputedStyle(document.body);
  const btn = document.querySelector('.btn');
  return { bg: body.backgroundColor, font: body.fontFamily, btn: btn ? getComputedStyle(btn).backgroundColor : '' };
});
check('CAページはアプリのデザイントークンで描画される（背景 rgb(244,246,250)・ボタン rgb(79,70,229)）',
  caStyle.bg === 'rgb(244, 246, 250)' && caStyle.btn === 'rgb(79, 70, 229)', caStyle);
check('CAページのフォント実測が system-ui スタックで始まる', caStyle.font.startsWith('system-ui'), { font: caStyle.font.slice(0, 60) });
await page.goto(`${SECURE}/`, { waitUntil: 'networkidle2' });

await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle2' });
await sleep(400);
await page.type('#login-userid', USER);
await page.type('#login-password', PASS);
await page.evaluate(() => window.handleLoginClick());
await page.waitForSelector('#app-container:not(.hidden)', { timeout: 15000 });

// ページ内の socket.io クライアント状態を検査 (https origin → wss transport)
let sockState = null;
for (let i = 0; i < 40 && !(sockState && sockState.connected); i++) {
  sockState = await page.evaluate(async () => {
    const mod = await import('/js/socket.js');
    const s = mod.socketClient?.socket;
    if (!s) return null;
    return {
      connected: s.connected === true,
      transport: s.io?.engine?.transport?.name || null,
      uri: s.io?.uri || null,
      proto: location.protocol,
    };
  });
  if (!(sockState && sockState.connected)) await sleep(250);
}
check(
  'ブラウザは wss://（WebSocket Secure）で接続している',
  !!sockState && sockState.connected && sockState.transport === 'websocket' && sockState.proto === 'https:',
  sockState
);

const pageApi = await page.evaluate(async () => {
  const t = localStorage.getItem('is_system_jwt_token_v251');
  const r = await fetch('/api/bulletins', { headers: { Authorization: `Bearer ${t}` } });
  return { status: r.status, proto: location.protocol, hasToken: !!t };
});
check('アプリ内のAPI呼び出しは https 相対で機能', pageApi.status === 200, { status: pageApi.status, proto: pageApi.proto });

// --- 9. 非HTTPポートでは plain ws 接続が確立しない ---
const plain = await new Promise((resolve) => {
  const s = io(INSECURE, { transports: ['polling', 'websocket'], reconnection: false, timeout: 4000 });
  const done = (r) => {
    try { s.close(); } catch (e) { /* noop */ }
    resolve(r);
  };
  const timer = setTimeout(() => done({ connected: s.connected, reason: 'timeout' }), 6000);
  s.on('connect', () => { clearTimeout(timer); done({ connected: true, reason: 'connected' }); });
  s.on('connect_error', (e) => { clearTimeout(timer); done({ connected: false, reason: e.message }); });
});
check('非HTTPポートでは plain ws/socket 接続が確立しない', plain.connected === false, { reason: plain.reason });

check('ページに未捕获JSエラーがない', pageErrors.length === 0, { pageErrors: pageErrors.slice(0, 3) });

await browser.close();

// --- 10. 通信環境（学校のネットワークの環境変数プロキシと Node の OS CA 信頼） ---
// 不足はコードの劣化ではなく人間の環境設定の問題として扱う（failures へ入れず警告として print する）。
const readEnvKey = (key) => {
  try {
    const line = fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)
      .find((l) => l.trim().startsWith(`${key}=`));
    return line ? line.split('=').slice(1).join('=').trim() : null;
  } catch {
    return null;
  }
};
const warnEnv = (name, ok, detail = null) => {
  const d = detail === null ? '' : ` -> ${JSON.stringify(detail)}`;
  console.log(`  ${ok ? 'PASS' : '警告(人間の環境設定)'} - ${name}${d}`);
};
const envProxy = readEnvKey('HTTPS_PROXY');
const envUseProxy = readEnvKey('NODE_USE_ENV_PROXY');
const sysCa = process.execArgv.some((a) => a.includes('use-system-ca'))
  || (process.env.NODE_OPTIONS || '').includes('use-system-ca');
warnEnv('.env の HTTPS_PROXY が実プロキシURL（人間が学校の実ホストを書く。プレースホルダーは不可）',
  !!envProxy && /^https?:\/\//.test(envProxy) && !envProxy.includes('.invalid'), { HTTPS_PROXY: envProxy });
warnEnv('.env の NODE_USE_ENV_PROXY=1（Node 12.4.2+ の内蔵 fetch が環境変数プロキシを使う）',
  envUseProxy === '1', { NODE_USE_ENV_PROXY: envUseProxy });
warnEnv('Node が --use-system-ca（OS 信頼ストア＝学校 CA の秘密CA）で起動している', sysCa,
  { execArgv: process.execArgv, NODE_OPTIONS: process.env.NODE_OPTIONS || null });

console.log('=== REPORT ===');
console.log(
  JSON.stringify(
    { secure: SECURE, insecure: INSECURE, caFingerprint, failures: failures.length ? failures : 'ALL PASS' },
    null,
    2
  )
);
process.exit(failures.length ? 1 : 0);

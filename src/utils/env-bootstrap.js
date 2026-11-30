/**
 * ISSystem 環境ブートストラップ（.env の自己修復・初期化状態）
 *
 * 人間が `.env` に書くのは 4 行だけ:
 *   DB_USER / DB_PASSWORD … PostgreSQL のシステム管理者のIDとパスワード
 *   ADMIN_STAFF_CODE / ADMIN_PASSWORD … アプリの初期システム管理者（ログインIDとパスワード）
 *
 * 残りはこのモジュールが生成・追記する（.env は chmod 600、Git 追跡外）:
 *   JWT_SECRET / MAIL_ENC_SECRET … crypto.randomBytes(32)（OpenSSL 不要。config/default.js の fail-fast を通す）
 *   SSL_HOSTS … 自マシンの LAN IPv4 を自動検出して SAN に含める（「信頼されていない通信」の主因）
 *   SSL_CA_PAGE_BASE / CORS_ORIGIN / CLIENT_ORIGIN / SOCKET_CORS_ORIGINS … 検出IPから自動生成
 *
 * ※ 初期設定ウィザード（GUI）は廃止された（2026-11-25）。
 *   人間が書く 4 行 → CLI（npm run db:init / db:seed / setup:admin）→ 初回起動時に
 *   このモジュールが未記載項目を自動補完し、証明書は cert-bootstrap.js が初回のみ生成する。
 *   すでに .env に記載済みの値は絶対に上書きしない（未記載のときだけ書く）。
 *
 * ※ config/default.js は import 時に dotenv で .env を読む。したがってこのモジュールは
 *    server.js で config より「先に」import する（.env を書き、直後に config が読み直す）。
 * ※ NODE_ENV=test では副作用を走らせない（Jest が .env を書き換えないため）。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT = path.resolve(__dirname, '..', '..');
// config/default.js と同じ .env を使う（dotenv は cwd 基準で .env を読む。npm start はプロジェクトルート）
// ENV_FILE が設定されている場合はそれを優先（テスト・マルチインストール対応）
export const ENV_PATH = process.env.ENV_FILE || path.resolve(process.cwd(), '.env');

// config/default.js の fail-fast 既定値リストと同一（二重チェック）
const KNOWN_INSECURE_SECRETS = new Set([
  'is_system_secret_key_2026_default_jwt',
  'dev-secret-key-change-in-production',
  'changeme',
  'secret',
  'jwt-secret',
]);

/** 人間が書く 4 行だけのテンプレート（他項目は初回起動時にサーバーが自動生成する） */
export const MINIMAL_ENV = [
  '# =====================================================================',
  '# ISSystem .env — ここだけ書けばよい（他項目は初回起動時に自動生成されます）',
  '# 上級者・本番カスタマイズ用は .env.advanced.example を見てください',
  '# 1) PostgreSQL のシステム管理者のIDとパスワード',
  'DB_USER=postgres',
  'DB_PASSWORD=',
  '# 2) アプリの初期システム管理者（ログインID と パスワード。8文字以上）',
  'ADMIN_STAFF_CODE=',
  'ADMIN_PASSWORD=',
  '# 3) 学校の通信環境（学校のネットワークでニュースタイトルを取得する時だけ。README §10）',
  'NODE_USE_ENV_PROXY=1',
  'HTTPS_PROXY=http://proxy.example.invalid:8080',
  'HTTP_PROXY=http://proxy.example.invalid:8080',
  '# 4) 天気予報の地域（設置時一回。学校の緯度経度と地名は第12条の秘匿情報＝実値は .env だけ。テンプレは東京）',
  'WEATHER_LAT=35.68',
  'WEATHER_LON=139.69',
  '# JMA 都道府県コード（5〜6桁。130000=東京都、140000=神奈川県、260000=大阪府）',
  'WEATHER_AREA_CODE=130000',
  '# UI 表示地名（週間予報・警報の見出し、気象庁リンクのラベル、天気ウィジェット title）',
  'WEATHER_LOCATION_NAME=東京地域',
  '# 警報文の発表機関名（地域の気象台名）',
  'WEATHER_WARNING_OFFICE=東京地方気象台',
  '# 災害情報文言の地方名',
  'WEATHER_REGION_NAME=関東地方',
  '# ↓ 以降はこのサーバーが管理する設定（未記載は初回起動時に自動生成される）',
  'NODE_ENV=production',
  'PORT=3000',
  'SSL_PORT=3443',
  'SSL_HOST=0.0.0.0',
  'SSL_DIR=certs',
  'SSL_KEY=certs/server.key',
  'SSL_CERT=certs/server.pem',
  'SSL_CA=certs/issystem-ca.pem',
  'DB_TIMEZONE=Asia/Tokyo',
  'UPLOAD_DIR=./data/uploads',
  '',
].join('\n');

/** .env の生テキストを読む（存在しなければ空文字） */
export const readEnvText = (envPath = ENV_PATH) => {
  try {
    return fs.readFileSync(envPath, 'utf8');
  } catch {
    return '';
  }
};

/** テキストからキーの値を読む（行頭 key= のみ） */
export function envValue(key, text = readEnvText()) {
  const m = text.match(new RegExp(`^${key}\\s*=\\s*(.*)$`, 'm'));
  return m ? m[1].trim() : '';
}

/** 32bytes ランダムシークレット（64hex）を生成する */
export const generateSecret = () => crypto.randomBytes(32).toString('hex');

/** 人間が書いたシークレットが安全基準を満たすか（既定値・短値・テンプレの CHANGE_ME は不可） */
export function isSecretAcceptable(value) {
  const s = String(value || '');
  if (s.length < 32) return false;
  if (KNOWN_INSECURE_SECRETS.has(s)) return false;
  if (s.startsWith('CHANGE_ME')) return false;
  return true;
}

/** .env のキーを設定/上書きし、モード 600 で書き戻す（process.env にも即反映する） */
export function setEnvKey(key, value, text = readEnvText(), envPath = ENV_PATH) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}\\s*=.*$`, 'm');
  const out = re.test(text) ? text.replace(re, line) : `${text.endsWith('\n') ? text : `${text}\n`}${line}\n`;
  fs.writeFileSync(envPath, out, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(envPath, 0o600);
  } catch {
    // chmod 非対応環境は無視
  }
  process.env[key] = value;
  return out;
}

/**
 * このサーバーの LAN IPv4 を自動検出する（証明書 SAN と「安全接続で開く」URL の根）
 * ※ ループバック・link-local(169.254)・仮想IF(docker/virbr/veth/utun 等)は除外、RFC1918 を優先
 */
export function detectLanIPv4() {
  const interfaces = os.networkInterfaces();
  const found = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (/^(lo|docker|veth|virbr|vmnet|vmware|utun|tap|wg|br-|lxc|vboxnet)/i.test(name)) continue;
    for (const a of addrs || []) {
      const isV4 = a.family === 'IPv4' || a.family === '4';
      if (!isV4 || a.internal) continue;
      const ip = a.address;
      if (ip.startsWith('169.254.')) continue;
      found.push(ip);
    }
  }
  const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(ip);
  return found.filter(isPrivate)[0] ?? found[0] ?? null;
}

/** サーバー証明書の SAN ホスト群（基本名 + .env の SSL_HOSTS + 自動検出 LAN IP） */
export function buildSanHosts(existing = process.env.SSL_HOSTS) {
  const base = ['localhost', 'issystem.local', 'issystem', '127.0.0.1', '::1'];
  const lan = detectLanIPv4();
  const extra = String(existing || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [...base];
  for (const h of [...extra, ...(lan ? [lan] : [])]) {
    if (!out.includes(h)) out.push(h);
  }
  return out;
}

/**
 * .env テキストが「起動に必要な値を全部持っているか」（ウィザードの完了フラグは見ない）
 * 起動条件は「.env 完整性 ＋ 証明書3種」。証明書は cert-bootstrap.js が初回に生成する。
 */
export function isComplete(text) {
  const jwt = envValue('JWT_SECRET', text);
  const mail = envValue('MAIL_ENC_SECRET', text);
  return (
    isSecretAcceptable(jwt) &&
    isSecretAcceptable(mail) &&
    jwt !== mail &&
    envValue('ADMIN_STAFF_CODE', text).length >= 2 &&
    envValue('ADMIN_PASSWORD', text).length >= 8 &&
    Boolean(envValue('SSL_HOSTS', text)) &&
    Boolean(envValue('CORS_ORIGIN', text)) &&
    Boolean(envValue('SOCKET_CORS_ORIGINS', text))
  );
}

/**
 * テキストに必要なキーを書き込み、モード 600 で envPath へ保存する（process.env へ反映）
 * @returns {{changed: boolean, content: string, keys: string[]}}
 */
export function applyEnvEntries(envPath, text, wanted) {
  const changed = [];
  let out = text;
  for (const [key, value] of wanted) {
    if (envValue(key, out) === value) continue;
    const re = new RegExp(`^${key}\\s*=.*$`, 'm');
    out = re.test(out)
      ? out.replace(re, `${key}=${value}`)
      : `${out.endsWith('\n') ? out : `${out}\n`}${key}=${value}\n`;
    changed.push([key, value]);
  }
  if (changed.length === 0) return { changed: false, content: out, keys: [] };
  fs.writeFileSync(envPath, out, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(envPath, 0o600);
  } catch {
    // chmod 非対応環境は無視
  }
  for (const [key, value] of changed) process.env[key] = value;
  return { changed: true, content: out, keys: changed.map(([key]) => key) };
}

/**
 * .env を自己修復する（人間が書いた 4 行から残りを生成する）
 * @returns {Object} 報告 { envFileCreated, generatedSecrets, lanIp, sanHosts, sanChanged, caPageBase, originsGenerated, changed, keys }
 */
export function bootstrapEnv(envPath = ENV_PATH) {
  const report = {
    envFileCreated: false,
    generatedSecrets: [],
    lanIp: null,
    sanHosts: [],
    sanChanged: false,
    sanMissing: [],
    caPageBase: null,
    originsGenerated: false,
    needUserInput: [],
    changed: false,
    keys: [],
  };

  if (!fs.existsSync(envPath)) {
    fs.writeFileSync(envPath, MINIMAL_ENV, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(envPath, 0o600);
    } catch {
      // chmod 非対応環境は無視
    }
    report.envFileCreated = true;
  }

  const text = readEnvText(envPath);
  const wanted = [];
  const generated = {};

  // 1. シークレット（未設定・テンプレの CHANGE_ME・既定値・短値は自動生成へ）
  for (const name of ['JWT_SECRET', 'MAIL_ENC_SECRET']) {
    const v = envValue(name, text);
    if (!isSecretAcceptable(v)) {
      const fresh = generateSecret();
      wanted.push([name, fresh]);
      generated[name] = fresh;
      report.generatedSecrets.push(name);
    }
  }
  // キー系統の分離（config/default.js が起動時に throw する前に直しておく）
  const jwtAfter = envValue('JWT_SECRET', text) || generated.JWT_SECRET;
  const mailAfter = envValue('MAIL_ENC_SECRET', text) || generated.MAIL_ENC_SECRET;
  if (jwtAfter && mailAfter && jwtAfter === mailAfter) {
    const fresh = generateSecret();
    const idx = wanted.findIndex(([k]) => k === 'MAIL_ENC_SECRET');
    if (idx >= 0) wanted[idx] = ['MAIL_ENC_SECRET', fresh];
    else wanted.push(['MAIL_ENC_SECRET', fresh]);
    generated.MAIL_ENC_SECRET = fresh;
    if (!report.generatedSecrets.includes('MAIL_ENC_SECRET')) report.generatedSecrets.push('MAIL_ENC_SECRET');
  }

  // 2. サーバー証明書の SAN（LAN IP が無いとブラウザが警告なしに接続を拒否する）
  //    ※ 既記載の SSL_HOSTS は絶対に上書きしない（未記載のときだけ書く）。
  //       検出 LAN IP が既記載 SAN に無い場合は sanMissing として報告し、ログで警告する。
  const lanIp = detectLanIPv4();
  report.lanIp = lanIp;
  const declared = envValue('SSL_HOSTS', text);
  const hosts = buildSanHosts(declared);
  if (!declared) {
    wanted.push(['SSL_HOSTS', hosts.join(',')]);
    report.sanChanged = true;
  } else {
    const list = declared.split(',').map((s) => s.trim()).filter(Boolean);
    report.sanMissing = hosts.filter((h) => !list.includes(h));
  }
  report.sanHosts = hosts;

  const sslPort = parseInt(envValue('SSL_PORT', text) || '3443', 10) || 3443;
  const baseHost = lanIp || '127.0.0.1';

  // 3. 非HTTPの CA ページの「安全接続で開く」ボタンを作る URL 基点
  if (!envValue('SSL_CA_PAGE_BASE', text)) {
    const v = `https://${baseHost}:${sslPort}`;
    wanted.push(['SSL_CA_PAGE_BASE', v]);
    report.caPageBase = v;
  }

  // 4. CORS / Socket Origin（LAN 利用者は自分の接続 Origin を列挙する必要がある）
  if (!envValue('CORS_ORIGIN', text) || !envValue('SOCKET_CORS_ORIGINS', text)) {
    const v = [`https://localhost:${sslPort}`, `https://127.0.0.1:${sslPort}`, `https://${baseHost}:${sslPort}`].join(',');
    if (!envValue('CORS_ORIGIN', text)) {
      wanted.push(['CORS_ORIGIN', v]);
      if (!envValue('CLIENT_ORIGIN', text)) wanted.push(['CLIENT_ORIGIN', v]);
    }
    if (!envValue('SOCKET_CORS_ORIGINS', text)) wanted.push(['SOCKET_CORS_ORIGINS', v]);
    report.originsGenerated = true;
  }

  // 5. 人間が書く4行（サーバーは推測しない）— 欠けていれば報告し、ログで案内する
  const needUserInput = [];
  for (const k of ['DB_USER', 'DB_PASSWORD', 'ADMIN_STAFF_CODE', 'ADMIN_PASSWORD']) {
    if (!envValue(k, text)) needUserInput.push(k);
  }
  report.needUserInput = needUserInput;

  const result = applyEnvEntries(envPath, text, wanted);
  report.changed = result.changed;
  report.keys = result.keys;
  return report;
}

/**
 * 起動時に .env を自己修復し、その報告を保持する（server.js が config より先にこのモジュールを import する）
 * NODE_ENV=test では .env を書き換えない（Jest 対策）。
 */
export const bootstrapReport = process.env.NODE_ENV === 'test' ? null : bootstrapEnv(ENV_PATH);

export default bootstrapEnv;


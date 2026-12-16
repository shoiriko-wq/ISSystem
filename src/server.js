/**
 * ISSystem Secure Server Entrypoint (HTTPS/WSS + CA配布HTTPサーバ)
 * データベース接続初期化・TLS(HTTPS/WSS)サーバー起動・非HTTP CAページ起動・Cron起動 & グレースフルシャットダウン
 */

import http from 'http';
import https from 'https';
import { Server as SocketIOServer } from 'socket.io';
import { bootstrapReport, detectLanIPv4, isComplete, readEnvText } from './utils/env-bootstrap.js';
import { friendlyDbError } from './utils/db-errors.js';
import { ensureCerts } from './utils/cert-bootstrap.js';
import config from '../config/default.js';
import app from './app.js';
import insecureApp from './app.insecure.js';
import { initializeDatabase, closeDatabase } from '../config/database.js';
import { seedInitialData } from '../scripts/seed-data.js';
import { initializeSockets } from './sockets/socket.index.js';
import { initializeCronJobs } from './utils/cron.jobs.js';
import { loadTlsOptions, getCaInfo } from './services/ca.service.js';
import { titleFetchEnvStatus } from './services/news.service.js';
import { isSocketOriginAllowed } from './middlewares/socket.middleware.js';
import { ensureAdminUser } from '../scripts/setup-admin.mjs';

const SSL_PORT = config.ssl.httpsPort; // HTTPS / WSS（アプリ本体）
const SSL_HOST = config.ssl.host; // 安全サーバーの監視ホスト
const INSECURE_PORT = config.ssl.insecurePort; // CAダウンロードページ専用（ポート公開はここに限定）
const INSECURE_HOST = config.server.host; // CA配布サーバーの監視ホスト

// シャットダウンで閉じるサーバー群（CA配布HTTP + 安全HTTPS）
const servers = [];

// 2026-12-16 堅牢性: グローバル・クラッシュ防止ガード。
// 未処理の Promise rejection と捕捉されない同期例外でプロセス全体が止まらないよう、
// ログを出して稼働を継続する（単一機能のエラーでシステム全体がストップするのを防ぐ）。
process.on('unhandledRejection', (reason) => {
  console.error('[Robustness] 未処理のPromise rejectionを捕捉しました（システムは稼働を継続します）:', reason);
});
process.on('uncaughtException', (error) => {
  console.error('[Robustness] 捕捉されなかった例外を捕捉しました（システムは稼働を継続します）:', error);
});

/** リスニングエラー（EADDRINUSE 等）の共通ハンドラー */
const attachListenErrorHandler = (server, port, label) => {
  // 2026-12-16 堅牢性: listen 開始前の起動時エラー（EADDRINUSE 等）だけ終了し、
  // listen 後の稀な実行時エラーはログだけにしてシステムを止めない。
  let listening = false;
  server.once('listening', () => { listening = true; });
  server.on('error', (error) => {
    if (!listening && error.code === 'EADDRINUSE') {
      console.error(`❌ ポート ${port} (${label}) は既に使用されています（EADDRINUSE）。`);
      console.error('   確認: ss -ltnp | grep :' + port);
      console.error('   既存インスタンスの停止: pkill -f "node src/server.js" （nodemon 側も停止してください）');
      process.exit(1);
    }
    console.error(`❌ ${label} のリスニング中にエラーが発生しました:`, error);
    if (!listening) process.exit(1);
  });
};

/**
 * 安全接続サーバー（HTTPS / WSS）を起動する。
 * 証明書が無い間はアプリ（画面・API）を起動しない（証明書が安全接続の前提）。
 * @returns {Promise<boolean>} 起動できたか
 */
async function startSecureServer() {
  const tls = loadTlsOptions();
  const caInfo = getCaInfo();

  if (!tls || !caInfo.exists) {
    console.error('❌ プライベートCA / サーバー証明書が見つかりません。');
    console.error('   生成: npm run cert:gen  (scripts/create-ca.mjs)');
    console.error('   証明書が存在する間はアプリ（画面・API）は安全接続でのみ提供されます。');
    return false;
  }

  const secureServer = https.createServer(tls, app);

  // Socket.io WebSocket サーバー（wss）。2026/11/7 監査 Critical #1 対策:
  // cors origin を '*' 既定にしない。接続ハンドシェイクの Origin は
  // socket.middleware.js の許可リストで照合する（単一実装）。
  const io = new SocketIOServer(secureServer, {
    cors: {
      origin: (origin, callback) => {
        if (isSocketOriginAllowed(origin)) callback(null, true);
        else {
          console.warn(`[Socket.io CORS] 拒否: 許可されていない Origin (${origin})`);
          callback(new Error('CORS origin not allowed'));
        }
      },
      methods: ['GET', 'POST'],
      credentials: true,
    },
    pingTimeout: 60000,
    pingInterval: 25000,
  });

  initializeSockets(io);
  app.set('io', io);
  console.log('[Socket.io] WSS リアルタイム通信レイヤーを初期化しました。');

  initializeCronJobs(io);

  // ピノックアップ教育ニュースのタイトル取得環境（学校プロキシ＋OSの証明書）を起動時ログに出す
  const titleEnv = titleFetchEnvStatus();
  console.log(
    `[News Title Fetch] プロキシ=${titleEnv.proxy ?? 'なし'} envProxy=${titleEnv.envProxyOn} systemCa=${titleEnv.systemCa} → ` +
    (titleEnv.ready ? '外部ページへ到達可（<title>/<h1> を取る）' : 'タイトル取得不可（ドメイン名になる）')
  );

  attachListenErrorHandler(secureServer, SSL_PORT, 'HTTPS/WSS');
  secureServer.listen(SSL_PORT, SSL_HOST, () => {
    console.log('====================================================');
    console.log('🔒 安全接続サーバー (HTTPS / WSS)');
    console.log(`   - 監視ホスト:   ${SSL_HOST}`);
    console.log(`   - HTTPS URL:  https://localhost:${SSL_PORT}/`);
    console.log(`   - WSS URL:    wss://localhost:${SSL_PORT}`);
    console.log(`   - ルートCA指紋: ${caInfo.fingerprint}`);
    console.log(`   - 実行環境:    ${process.env.NODE_ENV || 'development'}`);
    console.log('====================================================');
  });
  servers.push(secureServer);
  return true;
}

async function startServer() {
  try {
    console.log('----------------------------------------------------');
    console.log('ISSystem (職員室情報共有システム) バックエンドを起動中...');
    console.log('----------------------------------------------------');

    // 1. .env の自動補完（env-bootstrap が import 時に実行済み。未記載項目だけ追記し、
    //    既記載の値（SSL_HOSTS など）は一切上書きしない）
    if (bootstrapReport) {
      console.log(
        `[.env 自動補完] ${bootstrapReport.envFileCreated ? '.env を作成しました' : '既存の .env を評価しました'}` +
          ` 生成: ${bootstrapReport.generatedSecrets.join(', ') || 'なし'}  SAN: ${bootstrapReport.sanHosts.join(', ')}`
      );
      if (bootstrapReport.sanMissing.length > 0) {
        console.warn(
          `[.env 自動補完] 検出LAN IP (${bootstrapReport.lanIp || 'なし'}) が既記載の SSL_HOSTS にありません（${bootstrapReport.sanMissing.join(', ')}）。` +
            ' 証明書の SAN は自動で書き換えません。サーバー機で `npm run cert:gen`（冪等・CA指紋不変）を実行してください。'
        );
      }
    }

    // 2. .env 完整性チェック（人間が書く 4 行＋自動生成値）。欠ければ起動しない。
    if (!isComplete(readEnvText())) {
      const missing = (bootstrapReport && bootstrapReport.needUserInput) || [];
      console.error('❌ .env の初期設定が未完了です（起動を中止します）。' + (missing.length ? ` 未記載: ${missing.join(', ')}` : ''));
      console.error('   .env.example（4行テンプレート）を .env にコピーし、次を埋めてください:');
      console.error('     DB_USER / DB_PASSWORD       … PostgreSQL のシステム管理者のID・パスワード');
      console.error('     ADMIN_STAFF_CODE / ADMIN_PASSWORD … アプリの初期システム管理者（8文字以上）');
      console.error('   次: npm run db:create → npm run db:init → npm run db:seed（任意）→ npm run setup:admin → npm start');
      console.error('   他項目（JWT_SECRET・SSL_HOSTS・CORS 等）は初回起動時に自動生成されます。');
      process.exit(1);
    }

    // 3. 証明書チェック（4点すべて無い初回のみ自動生成。中途欠損は起動停止）
    const certRes = ensureCerts();
    if (certRes.error) {
      console.error('❌ ' + certRes.error);
      process.exit(1);
    }
    if (certRes.generated) {
      console.log(`[証明書 自動生成] プライベートCA とサーバー証明書を作りました（SAN: ${certRes.hosts.join(', ')}）`);
      console.log(`   指紋: ${certRes.summary.caFingerprint}  出力: ${certRes.dir}`);
    }
    if (certRes.skipped) {
      console.log(`[証明書] 既存の証明書を使います（${certRes.dir}）`);
      if (!certRes.sanOk) {
        console.warn(
          `[証明書] SAN が要求ホスト群（${certRes.hosts.join(', ')}）と一致しません（証明書の SAN: ${certRes.summary.srvSan || '(なし)'}）。` +
            ' Chrome は SAN 無し証明書を受け付けません。サーバー機で `npm run cert:gen` を実行してください（CA指紋は不変）。'
        );
      }
    }

    // 4. データベース接続の初期化およびテーブル/インデックス構築
    await initializeDatabase();
    console.log('[Database] データベースの初期化と接続が完了しました。');

    // 5. 初期システム管理者（.env の ADMIN_STAFF_CODE / ADMIN_PASSWORD。冪等・パスワードは出力しない）
    const admin = await ensureAdminUser();
    if (!admin.ok) {
      console.error(`❌ 初期管理者を登録できませんでした: ${admin.reason}`);
      process.exit(1);
    }
    console.log(
      admin.existed
        ? `[初期管理者] ${process.env.ADMIN_STAFF_CODE} は登録済みです（role=${admin.role}）。`
        : `[初期管理者] ${process.env.ADMIN_STAFF_CODE} を登録しました（ID: ${admin.id} / role: ${admin.role}）。`
    );

    // 6. 基本情報マスタ（クラス・教科・教室・科目）の初期データは data/seed/*.csv から投入する
    //    サーバー側のコードに初期名を固定しない。対象テーブルが空のときだけ投入し、運用で作り替えたマスタには触らない。
    try {
      const seedResults = await seedInitialData();
      const total = seedResults.reduce((sum, r) => sum + r.inserted, 0);
      if (total > 0) {
        console.log(`[Seed CSV] 初期マスタデータを投入: ${seedResults.map((r) => `${r.table}=${r.inserted}件`).join(' / ')} 合計 ${total}件`);
      }
    } catch (seedErr) {
      console.warn('[Seed CSV] 初期マスタデータの投入をスキップしました:', seedErr.message);
    }

    // 7. 安全接続サーバー（HTTPS / WSS）。証明書が無い間はアプリ（画面・API）を起動しない。
    const secureOk = await startSecureServer();
    if (!secureOk) {
      console.error('   証明書が無い間はアプリ（画面・API）は安全接続で提供できません。');
      process.exit(1);
    }

    // 8. 非HTTPサーバー（CAダウンロードページ専用。ポート公開はここに限定）の起動
    const insecureServer = http.createServer(insecureApp);
    attachListenErrorHandler(insecureServer, INSECURE_PORT, 'HTTP(CA配布)');
    insecureServer.listen(INSECURE_PORT, INSECURE_HOST, () => {
      const lan = detectLanIPv4();
      const caInfo = getCaInfo();
      console.log('----------------------------------------------------');
      console.log('📄 非安全ポート (HTTP) はCA証明書の配布専用です。');
      console.log(`   - 監視ホスト: ${INSECURE_HOST}`);
      console.log(`   - CAページ: http://localhost:${INSECURE_PORT}/ca`);
      console.log('   - APIアクセスは 426 Upgrade Required で拒否されます。');
      console.log('----------------------------------------------------');
      console.log('✅ アプリ（画面・API）は安全接続 (HTTPS / WSS) で起動しました。');
      if (caInfo.exists) console.log(`   CA指紋: ${caInfo.fingerprint}`);
      console.log(`   ローカル: https://127.0.0.1:${SSL_PORT}/`);
      if (lan) console.log(`   LAN:    https://${lan}:${SSL_PORT}/`);
      console.log('----------------------------------------------------');
    });
    servers.push(insecureServer);

    // 8. SIGINT / SIGTERM シグナルによるグレースフルシャットダウン
    const gracefulShutdown = (signal) => {
      console.log(`\n[Server Shutdown] シグナル ${signal} を受信しました。サーバーを終了します...`);

      let remaining = servers.length;
      const finish = async () => {
        console.log('[Server Shutdown] HTTP/HTTPS・WebSocket サーバーを停止しました。');
        await closeDatabase();
        process.exit(0);
      };

      if (remaining === 0) {
        return finish();
      }
      servers.forEach((s) =>
        s.close(() => {
          remaining -= 1;
          if (remaining === 0) finish();
        })
      );

      // 10秒以内に終了しない場合は強制終了
      setTimeout(() => {
        console.error('[Server Shutdown] 強制終了します。');
        process.exit(1);
      }, 10000);
    };

    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

  } catch (error) {
    console.error('❌ サーバー起動中に深刻なエラーが発生しました:', error);
    process.exit(1);
  }
}

startServer();

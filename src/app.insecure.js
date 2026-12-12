/**
 * ISSystem Insecure (HTTP) Application
 *
 * 非安全ポート (HTTP) は「CAダウンロードページ」と証明書の配布専用に限定する。
 * - アプリ画面（SPA）は配信しない → 常にCAページを表示
 * - API アクセスは 426 Upgrade Required で拒否
 * - WebSocket (socket.io) は存在しない（wss のみ提供）
 */

import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { caController } from './controllers/ca.controller.js';
import { CA_FILE_NAME } from './services/ca.service.js';
import { applyTrustProxy } from './utils/trust-proxy.js';

const insecureApp = express();

// リバースプロキシの信頼（TRUST_PROXY_HOPS → config.server.trustProxyHops・v3.2.2追加22。src/app.js と同じ規約）。
// 正の整数のときだけ app.set('trust proxy', n)。未設定・不正は直接接続（ヘッダーを一切信用しない）。
applyTrustProxy(insecureApp);

// セキュリティヘッダー（ページはインラインスタイルのみ、スクリプトは使用しない）
// helmet の既定 COOP（same-origin）は「安全でない origin」では Chrome に無視され、
// コンソールに "The Cross-Origin-Opener-Policy header has been ignored" が出る
// （http://LAN IP:3000 はpotentially trustworthyではない）。HTTP ポートでは COOP を出さない。
// 加えて helmet 既定の Origin-Agent-Cluster: ?1 は、site-keyed agent cluster へ入った
// 非信頼 origin で「could not be origin-keyed …」エラーになる（COOP が無視されたまま
// origin-keying を要求するため）。HTTP ポートでは OAC も出さない。
insecureApp.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        'script-src': ["'none'"],
        'img-src': ["'self'"],
        'connect-src': ["'self'"],
        'frame-ancestors': ["'none'"],
        'base-uri': ["'self'"],
      },
    },
    crossOriginOpenerPolicy: false,
    originAgentCluster: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  })
);

if (process.env.NODE_ENV !== 'test') {
  insecureApp.use(morgan('dev'));
}

// 1. ルートCA証明書のダウンロード（証明書は公開情報 = HTTPでも配布）
insecureApp.get(`/ca/${CA_FILE_NAME}`, caController.downloadCa);
insecureApp.get(`/${CA_FILE_NAME}`, caController.downloadCa);

// 2. CA設定ページ
insecureApp.get('/ca', caController.showCaPage);

// 2b. ブラウザのルート（/）はCAようこそページ（初期設定ウィザードは廃止されたため導かない）
insecureApp.get('/', (req, res, next) => caController.showCaPage(req, res, next));

// 3. 初期設定ウィザードは廃止（2026-11-25）。/setup とその旧APIパスはすべて 404。
//    理由: GUI LoginForm 経由で初期管理者パスワードを公開ポート（HTTP 3000）で受け取っていた。
//    初期設定はサーバー機で CLI 行う: cp .env.example .env → npm run db:init →
//    npm run db:seed（任意）→ npm run setup:admin → npm start（.env と証明書は初回起動時に自動補完）。
insecureApp.use('/setup', (req, res) => {
  res
    .status(404)
    .json({
      success: false,
      error: 'SETUP_WIZARD_REMOVED',
      message:
        '初期設定ウィザードは廃止されました（2026-11-25）。初期設定はサーバー機で CLI 行う: ' +
        'cp .env.example .env → npm run db:init → npm run db:seed（任意）→ npm run setup:admin → npm start。',
    })
    .end();
});

// 4. API は非安全トランスポートでは提供しない (426 Upgrade Required)
insecureApp.use('/api', caController.insecureTransport);

// 5. その他の全リクエストの振り分け
//    ブラウザGET → CAダウンロードページ / API的パス・JSON期望 → 426 / 非GETメソッド → 405
insecureApp.use(caController.insecureRequest);

export default insecureApp;

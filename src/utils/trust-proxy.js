// リバースプロキシの信頼の適用（TRUST_PROXY_HOPS → config.server.trustProxyHops・v3.2.2追加22）。
// 正の整数のときだけ app.set('trust proxy', n) を呼ぶ。未設定・不正（false）では呼ばない
// ＝Express 既定（trust proxy false）＝X-Forwarded-For / X-Forwarded-Proto を一切信用せず、
// req.ip はソケットの直接アドレス（直接接続モード＝既存動作と完全に同一）。
// 設定時は req.ip＝X-Forwarded-For の右から n 番目（レート制限キー・morgan の remote-addr・
// 監査・アクセスログの ip_address・error.middleware の isLoopbackIp が同じ値を使う）、
// req.protocol＝X-Forwarded-Proto（CAページの secure 判定）。解析は config/default.js の parseTrustProxyHops()。
import config from '../../config/default.js';

/**
 * trust proxy を Express アプリへ適用する（hops が正の整数のときだけ app.set('trust proxy', hops)）。
 * @param {import('express').Express} app
 * @param {number|false} [hops] 既定は config.server.trustProxyHops（TRUST_PROXY_HOPS）
 * @returns {import('express').Express}
 */
export function applyTrustProxy(app, hops = config.server.trustProxyHops) {
  if (Number.isInteger(hops) && hops > 0) {
    app.set('trust proxy', hops);
  }
  return app;
}

export default applyTrustProxy;
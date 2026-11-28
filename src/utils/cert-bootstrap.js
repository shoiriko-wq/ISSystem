/**
 * ISSystem 証明書ブートストラップ（初回起動のみ自動生成・中途欠損は起動停止）
 *
 * 順序（server.js が保証する）: env-bootstrap.js で .env を自動補完（SSL_HOSTS 確定）→
 * このモジュールで証明書チェック＆生成 → config 読む → アプリ起動。
 *
 * 規則:
 *  - 証明書4点（CA秘密鍵・CA証明書・サーバー秘密鍵・サーバー証明書）が**すべて無い初回のみ**
 *    自動で generateCerts() を実行する（秘密鍵は mode 600 で保存される＝create-ca.mjs）。
 *  - 一部だけ欠損している中途半端な状態では CA 再発行による既存端末への影響を防ぐため
 *    自動生成せずエラー（server.js は process.exit(1)）。
 *  - SAN 不一致（IP 変更等）は自動再署名しない。`npm run cert:gen`（冪等・CA指紋不変）を使う。
 */

import fs from 'node:fs';
import { certPaths, certSummary, generateCerts, sanMatches } from '../../scripts/create-ca.mjs';
import { buildSanHosts } from './env-bootstrap.js';

const NAME = { caKey: 'issystem-ca.key', caCrt: 'issystem-ca.crt', srvKey: 'server.key', srvPem: 'server.pem' };

/** 証明書4点の存在状態（探索先は .env の SSL_DIR。呼び出し時に読む） */
export function certState(certDir = process.env.SSL_DIR || 'certs') {
  const p = certPaths(certDir);
  const present = {
    caKey: fs.existsSync(p.caKey),
    caCrt: fs.existsSync(p.caCrt),
    srvKey: fs.existsSync(p.srvKey),
    srvPem: fs.existsSync(p.srvPem),
  };
  const missing = Object.keys(present).filter((k) => !present[k]);
  return {
    dir: p.dir,
    present,
    missing,
    allPresent: missing.length === 0,
    allAbsent: missing.length === 4,
  };
}

/**
 * 起動前の証明書チェック＆初回自動生成
 * @returns {{generated:boolean, skipped:boolean, sanOk?:boolean, summary?:Object, hosts?:string[], dir:string, missing?:string[], error?:string}}
 */
export function ensureCerts(certDir = process.env.SSL_DIR || 'certs') {
  const st = certState(certDir);

  // 1. 揃っている → 生成しない。SAN が要求ホスト群を網羅しているかだけ報告する
  if (st.allPresent) {
    const summary = certSummary(certDir);
    const hosts = buildSanHosts();
    return { generated: false, skipped: true, sanOk: sanMatches(summary.srvSan, hosts), summary, hosts, dir: st.dir };
  }

  // 2. 中途半端な欠損 → 自動生成しない（CA 再発行は全端末の信頼設定に影響する）
  if (!st.allAbsent) {
    const names = st.missing.map((k) => NAME[k]).join(' / ');
    return {
      generated: false,
      skipped: false,
      error:
        `証明書が中途半端に欠けています（${names} がありません）。` +
        'CA 再発行は既存端末の信頼設定に影響するため自動生成しません。' +
        'サーバー機で `npm run cert:gen` を実行してください。探索先: ' +
        st.dir,
      dir: st.dir,
      missing: st.missing,
    };
  }

  // 3. 初回（4点すべて無い）→ 自動生成（秘密鍵は mode 600）
  const hosts = buildSanHosts();
  const res = generateCerts({ certDir, hosts });
  if (res.error) return { error: res.error, dir: st.dir };
  return { generated: true, skipped: false, summary: res.summary, hosts, dir: st.dir, log: res.log };
}

export default ensureCerts;

/**
 * ローカル検証スイート共通: 開発機のシェル環境に学校の HTTPS_PROXY / HTTP_PROXY が残っていると、
 * Node 24 の NODE_USE_ENV_PROXY=1 で localhost:3443 検証までプロキシングされ ENOTFOUND になる
 * （学校のネットワークで運用する時の設定。自機検証は直結するため環境プロキシを無効化する）。
 * NODE_USE_ENV_PROXY は Node が起動時に読むため、1 で立っている場合は自機環境で再起動する。
 */
import { spawnSync } from 'node:child_process';

const LOCAL_NO_PROXY = 'localhost,127.0.0.1,::1';
if (process.env.NODE_USE_ENV_PROXY === '1') {
  const env = { ...process.env, NODE_USE_ENV_PROXY: '0' };
  env.NO_PROXY = env.NO_PROXY ? `${LOCAL_NO_PROXY},${env.NO_PROXY}` : LOCAL_NO_PROXY;
  const r = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env });
  process.exit(r.status ?? 1);
}
process.env.NO_PROXY = process.env.NO_PROXY ? `${LOCAL_NO_PROXY},${process.env.NO_PROXY}` : LOCAL_NO_PROXY;
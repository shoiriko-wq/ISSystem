import { bootstrapEnv, readEnvText, ENV_PATH } from '../src/utils/env-bootstrap.js';

/**
 * `npm start` の `--env-file=.env` に .env を確実に存在させる（prestart）。
 * 4行テンプレート（.env.example）をコピーした直後でも、未記載項目は自動補完される。
 * 4行（DB_USER・DB_PASSWORD・ADMIN_STAFF_CODE・ADMIN_PASSWORD）が欠けている場合は
 * 起動前に日本語で案内して終了する（サーバーはこれらを推測しない）。
 */
const report = bootstrapEnv(ENV_PATH);

if (report.envFileCreated) {
  console.log(`[.env] .env を作成しました（.env.example の4行テンプレートから）`);
}

const missing = report.needUserInput;
if (missing.length > 0) {
  console.error(`❌ .env に ${missing.join(' / ')} が書かれていません。`);
  console.error('   .env.example を .env にコピーし、次を埋めてください:');
  console.error('     DB_USER / DB_PASSWORD       … PostgreSQL のシステム管理者のID・パスワード');
  console.error('     ADMIN_STAFF_CODE / ADMIN_PASSWORD … アプリの初期システム管理者（8文字以上）');
  process.exit(1);
}

if (report.keys.length > 0) {
  console.log(`[.env 自動補完] ${report.keys.join(', ')} を書き足しました（未記載分だけ）`);
}
process.exit(0);


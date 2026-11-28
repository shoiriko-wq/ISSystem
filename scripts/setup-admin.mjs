/**
 * ISSystem 初期システム管理者登録 CLI（npm run setup:admin）
 *
 * 人間が `.env` に書く 4 行（DB_USER / DB_PASSWORD / ADMIN_STAFF_CODE / ADMIN_PASSWORD）のうちの
 * ADMIN_STAFF_CODE / ADMIN_PASSWORD を使い、bcrypt（cost 10）でハッシュ化して users へ
 * 初期管理者（role ADMIN）を登録する。
 *
 * セキュリティ（2026-11-25 のセットアップウィザード廃止の中心）:
 *  - パスワードはネットワーク経由で一切受け取らない（GUI LoginForm と POST /api/auth/login 経由の
 *    初期設定画面が無かった）。この CLI はローカルファイル `.env` だけを読む。
 *  - パスワードの平文はコンソールにもログにも出さない（成否と ID / role だけ出力）。
 *  - 操作は system_audit_logs へ監査を残す。
 *
 * 使い方:
 *   npm run db:init        （DB と全テーブルを作る）
 *   npm run db:seed        （初期データ。任意）
 *   npm run setup:admin    （初期管理者を登録する）
 * 冪等: 同名の ADMIN_STAFF_CODE が既に存在すれば再登録しない（exit 0）。
 * インポート時は何も実行しない（src/server.js の起動処理が ensureAdminUser() を呼ぶ）。
 */

// .env の自動補完（JWT_SECRET / MAIL_ENC_SECRET 等）を config 読取より先に行う。
// 4行テンプレートからこの CLI が単独で使えるようにするため（config は secret を要求する）。
import '../src/utils/env-bootstrap.js';
import { fileURLToPath } from 'url';
import bcrypt from 'bcrypt';
import config from '../config/default.js';
import { query, ensureSchema } from '../config/database.js';

const BCRYPT_ROUNDS = config.auth.bcryptSaltRounds;

/** system_audit_logs へ初期管理者登録の監査を残す（テーブル未作成時は黙ってスキップ） */
async function setupAudit(action, details) {
  try {
    await query('INSERT INTO system_audit_logs (user_id, action, target, details, ip_address) VALUES (NULL, $1, $2, $3, $4)', [
      action,
      'setup-admin',
      String(details || '').slice(0, 300),
      'local',
    ]);
  } catch {
    // スキーマ未適用 = 監査テーブルが無い
  }
}

/**
 * .env（または引数）の ADMIN_STAFF_CODE / ADMIN_PASSWORD で初期管理者を作る（冪等）
 * @param {{staffCode?:string, password?:string, role?:string}} opts 既定は .env の値
 * @returns {Promise<{ok:boolean, created?:boolean, existed?:boolean, id?:string, role?:string, reason?:string}>}
 */
export async function ensureAdminUser(opts = {}) {
  const code = String(opts.staffCode ?? process.env.ADMIN_STAFF_CODE ?? '');
  const pass = String(opts.password ?? process.env.ADMIN_PASSWORD ?? '');
  const role = opts.role || 'ADMIN';

  if (!/^[A-Za-z0-9_.-]{2,32}$/.test(code)) {
    return { ok: false, reason: 'ADMIN_STAFF_CODE が安全な形式ではありません（2〜32文字の英数字）。.env を確認してください。' };
  }
  if (pass.length < 8) {
    return { ok: false, reason: 'ADMIN_PASSWORD は8文字以上にしてください。.env を確認してください。' };
  }

  // 冪等スキーマを適用し終えてから触る（import 時の遅延適用と競合しない）
  await ensureSchema();

  // users テーブルの有無（先に npm run db:init が必要）
  const t = await query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'users'",
    []
  );
  if (t.rows.length === 0) {
    return { ok: false, reason: 'users テーブルがまだありません。先に `npm run db:init` を実行してください。' };
  }

  const byCode = await query('SELECT id, role FROM users WHERE staff_code = $1', [code]);
  if (byCode.rows.length > 0) {
    return { ok: true, existed: true, id: byCode.rows[0].id, role: byCode.rows[0].role };
  }

  const hash = await bcrypt.hash(pass, BCRYPT_ROUNDS);
  const idTaken = await query('SELECT id FROM users WHERE id = $1', ['sys-admin']);
  const id = idTaken.rows.length ? `sys-admin-${code.replace(/[^A-Za-z0-9]/g, '')}` : 'sys-admin';
  const ins = await query(
    `INSERT INTO users (id, staff_code, name, email, password_hash, role, department)
     VALUES ($1, $2, $3, NULL, $4, $5, $6) RETURNING id`,
    [id, code, 'システム 管理者', hash, role, 'システム管理']
  );
  await setupAudit('SETUP_ADMIN', `staff=${code}, id=${ins.rows[0]?.id}, role=${role}`);

  return { ok: ins.rows.length > 0, created: true, id: ins.rows[0]?.id, role };
}

/** CLI として実行された時だけ動く（import では何も起こらない） */
import path from 'node:path';
const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const r = await ensureAdminUser();
  // 成否だけ日本語一行で出す（パスワードの平文は出力しない）。プールは process.exit で閉じる
  // （import 時の遅延スキーマ適用と競合しないよう closeDatabase を自発的に呼ばない）
  if (!r.ok) {
    console.error(`❌ 初期管理者を登録できませんでした: ${r.reason}`);
    process.exit(1);
  }
  if (r.existed) {
    console.log(`✅ 初期管理者 ${process.env.ADMIN_STAFF_CODE} は登録済みです（role=${r.role}）。再登録しません。`);
  } else {
    console.log(
      `✅ 初期管理者 ${process.env.ADMIN_STAFF_CODE} を登録しました（ID: ${r.id} / role: ${r.role}）。` +
        'パスワードは bcrypt でハッシュ化して保存しました。'
    );
  }
  process.exit(0);
}

export default ensureAdminUser;

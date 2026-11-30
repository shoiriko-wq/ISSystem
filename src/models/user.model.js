/**
 * ISSystem User & Authentication Data Access Model
 * 教職員ユーザー情報(staff_code基盤) PostgreSQL (pg) 準拠モデル
 */

import { query } from '../../config/database.js';
import { openDb, nowIso } from '../utils/db.js';
import { parseSubjectList } from './subject.model.js';

/** モデル層用 PostgreSQL アダプタ（SQLite と同じ get / all / run API を共有プール上で提供、close() は no-op） */
async function getDb() {
  return openDb();
}

/** users.rows の担当教科 (JSON文字列) を配列へ正規化 */
function withSubjects(row) {
  if (!row) return row;
  return { ...row, subjects: parseSubjectList(row.subjects) };
}

// 自動マイグレーション: avatar_url カラムの存在確認と追加 (PostgreSQL)
async function ensureAvatarColumn() {
  try {
    const db = await getDb();
    const tableInfo = await db.query(
      `SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'users'`
    );
    const hasAvatar = tableInfo.rows.some((col) => col.name === 'avatar_url');
    if (!hasAvatar) {
      await db.query("ALTER TABLE users ADD COLUMN avatar_url TEXT");
      console.log('[Database Migration] users テーブルに avatar_url カラムを追加しました。');
    }
  } catch (err) {
    // 42P01 = users テーブル未作成 (db:init 未実行)。警告ではなく案内として扱う
    if (err && err.code === '42P01') {
      console.log('[Database Migration] users テーブル未作成: npm run db:init を実行してください。');
    } else {
      console.warn('[Database Migration Warning] ensureAvatarColumn failed:', err.message);
    }
  }
}
ensureAvatarColumn();

const mockUsers = new Map();
const mockInvitationCodes = new Map();

export const userModel = {
  /**
   * ユーザーIDによる教職員アカウントの検索
   */
  async findById(id) {
    if (!id) return null;
    if (mockUsers.has(id)) return mockUsers.get(id);

    try {
      const res = await query(
        `SELECT id, staff_code, email, name, role, grade, department, extension_number, subjects, password_hash, must_change_password, is_active, created_at FROM users WHERE id = $1`,
        [id]
      );
      return withSubjects(res.rows[0] || null);
    } catch (err) {
      console.warn('[UserModel PG Warning] findById failed:', err.message);
      return null;
    }
  },

  /**
   * 教職員番号 (staff_code) によるアカウント検索 (仕様 v2.1.0 必須)
   */
  async findByStaffCode(staffCode) {
    if (!staffCode) return null;

    for (const u of mockUsers.values()) {
      if (u.staff_code && u.staff_code.toUpperCase() === String(staffCode).toUpperCase()) {
        return u;
      }
    }

    try {
      const res = await query(
        `SELECT id, staff_code, email, name, role, grade, department, extension_number, subjects, password_hash, must_change_password, is_active, created_at
         FROM users WHERE UPPER(staff_code) = UPPER($1) OR UPPER(id) = UPPER($2)`,
        [staffCode, staffCode]
      );
      return withSubjects(res.rows[0] || null);
    } catch (err) {
      console.warn('[UserModel PG Warning] findByStaffCode failed:', err.message);
      return null;
    }
  },

  /**
   * メールアドレスによるアカウントの検索 (フォールバック用)
   */
  async findByEmail(email) {
    if (!email) return null;

    for (const u of mockUsers.values()) {
      if (u.email && u.email.toLowerCase() === String(email).toLowerCase()) return u;
    }

    try {
      const res = await query(
        `SELECT id, staff_code, email, name, role, grade, department, extension_number, subjects, password_hash, must_change_password, is_active, created_at FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
        [email]
      );
      return withSubjects(res.rows[0] || null);
    } catch (err) {
      console.warn('[UserModel PG Warning] findByEmail failed:', err.message);
      return null;
    }
  },

  /**
   * 全教職員ユーザー一覧の取得
   */
  async listAll() {
    try {
      // is_kyomu / is_parttime も返す（職員一覧の種別表示と管理者編集の prefill に使う）
      const res = await query(`SELECT id, staff_code, email, name, role, grade, department, extension_number, avatar_url, subjects, is_kyomu, is_parttime, must_change_password, is_active FROM users ORDER BY name ASC`);
      return res.rows.map(withSubjects);
    } catch (err) {
      return Array.from(mockUsers.values());
    }
  },

  /**
   * 指定 role のアカウント数 (ADMIN は最低1人残る検証に使う)
   */
  async countByRole(role) {
    try {
      const res = await query(`SELECT count(*) AS c FROM users WHERE upper(role) = upper($1)`, [role]);
      return Number(res.rows[0]?.c) || 0;
    } catch (err) {
      console.warn('[UserModel PG Warning] countByRole failed:', err.message);
      return Array.from(mockUsers.values()).filter((u) => String(u.role).toUpperCase() === String(role).toUpperCase()).length;
    }
  },

  /**
   * 新規教職員ユーザーの登録
   */
  async create(userData) {
    // 教職員番号とパスワードハッシュを必須とする (name は初回未設定の空文字を許容)
    if (!userData.staff_code) {
      const staffErr = new Error('教職員番号 (staff_code) は必須です。');
      staffErr.statusCode = 400;
      throw staffErr;
    }
    if (!userData.password_hash) {
      const passErr = new Error('パスワードハッシュは必須です。');
      passErr.statusCode = 400;
      throw passErr;
    }
    const newUser = {
      id: userData.id || `usr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      staff_code: userData.staff_code,
      email: userData.email || null,
      password_hash: userData.password_hash,
      name: userData.name || '',
      role: userData.role || 'TEACHER',
      department: userData.department || null,
      extension_number: userData.extension_number || null,
      avatar_url: userData.avatar_url || null,
      subjects: parseSubjectList(userData.subjects)
    };

    mockUsers.set(newUser.id, newUser);

    try {
      const ts = nowIso();
      newUser.created_at = ts;
      newUser.updated_at = ts;
      newUser.must_change_password = userData.must_change_password ? 1 : 0;
      await query(
        `INSERT INTO users (id, staff_code, email, password_hash, name, role, department, extension_number, avatar_url, subjects, must_change_password, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [newUser.id, newUser.staff_code, newUser.email, newUser.password_hash, newUser.name, newUser.role, newUser.department, newUser.extension_number, newUser.avatar_url, JSON.stringify(newUser.subjects), newUser.must_change_password, ts, ts]
      );
    } catch (err) {
      console.warn('[UserModel PG Warning] create user failed:', err.message);
    }

    return newUser;
  },

  /**
   * CSV 一括登録 (トランザクション)。rows は検証済みの { id, staff_code, password_hash, name, ... } の配列。
   * users へ INSERT し、座席セルの初期状態 (seating_status) を同じトランザクションで UPSERT する。
   * 1件でも CONSTRAINT violation が出たら呼び出し側のトランザクション全体が ROLLBACK される
   * (PostgreSQL の FK と UNIQUE は文レベルで即検出。テストデータでは検出できない)。
   * @param {Array<Object>} rows 検証済み行
   * @param {Object} [client] 共有トランザクションのクライアント (省略時は単発 pool クエリ)
   * @returns {Promise<Array<Object>>} 作成したユーザー (must_change_password=1)
   */
  async bulkCreate(rows, client = null) {
    const runQuery = async (sql, params) => {
      if (client) return client.query(sql, params);
      return query(sql, params);
    };
    const ts = nowIso();
    const created = [];

    for (const row of rows) {
      const user = {
        id: row.id || `usr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        staff_code: row.staff_code,
        email: row.email || null,
        password_hash: row.password_hash,
        name: row.name || '',
        role: row.role || 'TEACHER',
        grade: row.grade || null,
        department: row.department || null,
        extension_number: row.extension_number || null,
        avatar_url: row.avatar_url || null,
        subjects: parseSubjectList(row.subjects),
        // CSV 一括登録の初期パスワードは必ず自分で変更させる (§5)
        must_change_password: 1
      };

      mockUsers.set(user.id, user);

      await runQuery(
        `INSERT INTO users (id, staff_code, email, password_hash, name, role, grade, department, extension_number, avatar_url, subjects, must_change_password, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [user.id, user.staff_code, user.email, user.password_hash, user.name, user.role, user.grade, user.department, user.extension_number, user.avatar_url, JSON.stringify(user.subjects), user.must_change_password, ts, ts]
      );

      const deskNumber = String(row.desk_number || '').trim();
      if (deskNumber) {
        await runQuery(
          `INSERT INTO seating_status (id, user_id, desk_number, group_zone, current_status, status_note, updated_at)
           VALUES ($1, $2, $3, $4, 'PRESENT', $5, $6)
           ON CONFLICT (user_id) DO UPDATE SET
             desk_number = EXCLUDED.desk_number,
             group_zone = EXCLUDED.group_zone,
             updated_at = EXCLUDED.updated_at`,
          [`seat_${user.id}`, user.id, deskNumber, row.group_zone || 'staff', row.status_note || '', ts]
        );
      }

      user.created_at = ts;
      user.updated_at = ts;
      created.push(user);
    }

    return created;
  },

  /**
   * プロファイル更新
   */
  async updateProfile(userId, profile) {
    try {
      const res = await query(`SELECT * FROM users WHERE id = $1`, [userId]);
      const user = res.rows[0];
      if (!user) return null;

      const name = profile.name !== undefined ? profile.name : user.name;
      const email = profile.email !== undefined ? profile.email : user.email;
      const department = profile.department !== undefined ? profile.department : user.department;
      const extension_number = profile.extension_number !== undefined ? profile.extension_number : user.extension_number;
      const avatar_url = profile.avatar_url !== undefined ? profile.avatar_url : (user.avatar_url || null);
      const subjects = profile.subjects !== undefined ? parseSubjectList(profile.subjects) : parseSubjectList(user.subjects);

      await query(
        `UPDATE users SET name = $1, email = $2, department = $3, extension_number = $4, avatar_url = $5, subjects = $6, updated_at = $7 WHERE id = $8`,
        [name, email, department, extension_number, avatar_url, JSON.stringify(subjects), nowIso(), userId]
      );
      return { ...user, name, email, department, extension_number, avatar_url, subjects };
    } catch (err) {
      console.warn('[UserModel PG Warning] updateProfile failed:', err.message);
      return null;
    }
  },

  /**
   * 管理者 (ADMIN) によるユーザ情報更新 (v3.2.0追加5)
   * patch は検証済みの表示項目だけ部分更新する。
   * 教職員番号 (staff_code) と password_hash は対象外 (fk 連鎖とパスワードフローの関係で編集しない)。
   * @param {string} userId 対象教職員id
   * @param {Object} patch { name, email, grade, department, extension_number, is_parttime, subjects, role, is_kyomu }
   */
  async updateManagedInfo(userId, patch = {}) {
    // 更新を許す列と型寄せ (キー名 = users の列名)
    const EDITABLE = {
      name: (v) => String(v ?? '').trim(),
      email: (v) => String(v ?? '').trim() || null,
      grade: (v) => String(v ?? '').trim() || null,
      department: (v) => String(v ?? '').trim() || null,
      extension_number: (v) => String(v ?? '').trim() || null,
      is_parttime: (v) => (v === true || v === 1 || v === '1' || v === 'true' ? true : false),
      role: (v) => String(v ?? '').trim().toUpperCase(),
      is_kyomu: (v) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0),
      subjects: (v) => JSON.stringify(parseSubjectList(v)),
    };

    const sets = [];
    const params = [];
    for (const key of Object.keys(EDITABLE)) {
      if (patch[key] === undefined) continue;
      sets.push(`${key} = $${params.length + 1}`);
      params.push(EDITABLE[key](patch[key]));
    }
    if (sets.length === 0) return null; // 更新項目なし

    params.push(nowIso(), userId);
    const sql = `UPDATE users SET ${sets.join(', ')}, updated_at = $${params.length - 1} WHERE id = $${params.length} RETURNING id, staff_code, email, name, role, grade, department, extension_number, avatar_url, subjects, is_kyomu, is_parttime, must_change_password, updated_at`;
    try {
      const res = await query(sql, params);
      const updated = res.rows[0];
      if (!updated) return null;
      for (const u of mockUsers.values()) {
        if (String(u.id) === String(userId)) {
          Object.assign(u, updated, { subjects: parseSubjectList(updated.subjects) });
        }
      }
      return withSubjects(updated);
    } catch (err) {
      console.warn('[UserModel PG Warning] updateManagedInfo failed:', err.message);
      return null;
    }
  },

  /**
   * ユーザーの削除 → 退職は soft-disable (is_active=false)。
   * users 行を物理 DELETE すると posts / chat_messages / post_acknowledgements /
   * absence_records / seating_status / mail_accounts 等が ON DELETE CASCADE で失われる（§16）。
   * 物理削除は ADMIN の明示指定がある場合だけ使う。
   */
  async delete(id) {
    return this.setActive(id, false);
  },

  /**
   * アカウントの有効/無効切替 (退職 = false。ログインは 403 で拒否、履歴は残る)
   * @param {string} id
   * @param {boolean} active
   */
  async setActive(id, active) {
    try {
      await query(`UPDATE users SET is_active = $1 WHERE id = $2`, [active ? 'true' : 'false', id]);
      return true;
    } catch (err) {
      console.warn('[UserModel PG Warning] setActive failed:', err.message);
      return false;
    }
  },

  /**
   * 物理削除 (CASCADE で関連レコードが失われる。ADMIN の明示操作のみ。仕様書 §16)
   * @param {string} id
   */
  async hardDelete(id) {
    try {
      await query(`DELETE FROM users WHERE id = $1`, [id]);
      return true;
    } catch (err) {
      console.warn('[UserModel PG Warning] hardDelete user failed:', err.message);
      return false;
    }
  },

  /**
   * パスワードハッシュの更新
   */
  async updatePasswordHash(userId, newPasswordHash) {
    // モックキャッシュ (mockUsers) にも同一ハッシュを反映して、
    // findByStaffCode / findById がキャッシュ経由で旧ハッシュを返すのを防ぐ
    const cached = mockUsers.get(userId);
    if (cached) {
      cached.password_hash = newPasswordHash;
      cached.must_change_password = 0;
    }
    for (const u of mockUsers.values()) {
      if (u && u.staff_code === (cached && cached.staff_code)) {
        u.password_hash = newPasswordHash;
        u.must_change_password = 0;
      }
    }

    try {
      await query(`UPDATE users SET password_hash = $1, must_change_password = 0, updated_at = $2 WHERE id = $3 OR staff_code = $4`, [newPasswordHash, nowIso(), userId, userId]);
    } catch (err) {
      console.warn('[UserModel PG Warning] updatePasswordHash failed:', err.message);
    }
  },

  /**
   * 在席ステータスを seating_status へ反映 (仕様: PRESENT / CLASS / TRIP / LEAVE)
   */
  async updateStatus(userId, status, statusNote = '') {
    const normalized = status === 'IN' ? 'PRESENT' : status === 'OUT' ? 'LEAVE' : status;
    const ts = nowIso();
    try {
      const db = await getDb();
      const existingRes = await db.query(`SELECT * FROM seating_status WHERE user_id = $1`, [userId]);
      const existing = existingRes.rows[0];
      if (existing) {
        await db.query(
          `UPDATE seating_status SET current_status = $1, status_note = $2, updated_at = $3 WHERE user_id = $4`,
          [normalized, statusNote || existing.status_note || '', ts, userId]
        );
      } else {
        await db.query(
          `INSERT INTO seating_status (id, user_id, desk_number, group_zone, current_status, status_note, updated_at)
           VALUES ($1, $2, $3, 'staff', $4, $5, $6)`,
          [`seat_${userId}`, userId, '-', normalized, statusNote || '', ts]
        );
      }
      const userRes = await db.query(
        `SELECT id, staff_code, email, name, role, grade, department, extension_number, must_change_password FROM users WHERE id = $1`,
        [userId]
      );
      const user = userRes.rows[0];
      return { ...user, status: normalized, current_status: normalized };
    } catch (err) {
      console.warn('[UserModel PG Warning] updateStatus failed:', err.message);
      return { id: userId, status: normalized, current_status: normalized };
    }
  },

  /**
   * 招待コード関連
   */
  async createInvitationCode(code, createdByUserId, expiresAt) {
    const invData = {
      id: `inv_${Date.now()}`,
      code,
      created_by_user_id: createdByUserId,
      is_used: 0,
      used_for: null,
      expires_at: expiresAt instanceof Date ? expiresAt.toISOString() : expiresAt,
      created_at: new Date().toISOString()
    };

    try {
      await query(
        `INSERT INTO invitation_codes (id, code, created_by_user_id, is_used, expires_at, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
        [invData.id, invData.code, invData.created_by_user_id, invData.is_used, invData.expires_at, invData.created_at]
      );
    } catch (err) {
      console.warn('[UserModel PG Warning] createInvitationCode insert failed:', err.message);
      mockInvitationCodes.set(code, invData);
    }
    return invData;
  },

  async findInvitationCode(code) {
    try {
      const db = await getDb();
      const inv = await db.get(`SELECT * FROM invitation_codes WHERE code = ? AND is_used = 0 AND expires_at > CURRENT_TIMESTAMP`, [code]);
      await db.close();
      return inv || mockInvitationCodes.get(code) || null;
    } catch (err) {
      return mockInvitationCodes.get(code) || null;
    }
  },

  /**
   * 招待コードを消費済みとして記録する
   * 発行時点では「新規登録用」か「パスワード再設定用」かが確定しないため、
   * 消費時に used_for へ利用目的を記録する (REGISTER / PASSWORD_RESET)
   */
  async markInvitationCodeUsed(code, usedByUserId, usedFor = 'REGISTER') {
    try {
      await query(
        `UPDATE invitation_codes SET is_used = 1, used_by_user_id = $1, used_for = $2 WHERE code = $3`,
        [usedByUserId, usedFor, code]
      );
    } catch (err) {
      console.warn('[UserModel PG Warning] markInvitationCodeUsed failed:', err.message);
      if (mockInvitationCodes.has(code)) {
        const inv = mockInvitationCodes.get(code);
        inv.is_used = 1;
        inv.used_by_user_id = usedByUserId;
        inv.used_for = usedFor;
      }
    }
  }
};

export default userModel;
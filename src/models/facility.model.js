/**
 * ISSystem Facility & Reservation Data Access Model
 * PostgreSQL (resources / reservations / editing_locks / facility_cells) 完全対応版
 */

import { query } from '../../config/database.js';
import { openDb, nowIso, todayJst, withTransaction } from '../utils/db.js';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/;

/** モデル層用 PostgreSQL アダプタ（SQLite と同じ get / all / run API を共有プール上で提供、close() は no-op） */
async function getDb() {
  return openDb();
}

function resourceIdOf(data) {
  return String(data.resource_id || data.resourceId || data.facility_id || data.facilityId || '');
}

/** 'HH:MM' / 'HH:MM:SS' を 'HH:MM' に正規化 (不正なら null) */
function normalizeTime(raw) {
  if (!raw) return null;
  const match = String(raw).trim().match(/(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return null;
  const h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** 'YYYY-MM-DD...' を 'YYYY-MM-DD' に正規化 (HH:MM を日付として誤認しない) */
function normalizeDate(raw) {
  if (!raw) return null;
  const match = String(raw).trim().match(DATE_RE);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/**
 * 施設カテゴリマスタ (facility_categories) の既定行。
 * code は resources.category に格納される英大文字キー。システム管理者 (ADMIN) が追加・削除し、
 * 全教職員が施設タブのカテゴリタブとして閲覧する (name は表示名)
 */
export const DEFAULT_FACILITY_CATEGORIES = [
  { code: 'ROOM', name: '教室', icon: 'building-2', sort_order: 1 },
  { code: 'GYM', name: '体育館', icon: 'dumbbell', sort_order: 2 },
  { code: 'HALL', name: 'ホール', icon: 'users', sort_order: 3 },
  { code: 'MEETING', name: '会議室', icon: 'presentation', sort_order: 4 },
  { code: 'LAB', name: '工作室・ラボ', icon: 'flask-conical', sort_order: 5 },
  { code: 'SPECIAL', name: '特別教室', icon: 'microscope', sort_order: 6 },
  { code: 'OUTDOOR', name: '屋外', icon: 'tree-pine', sort_order: 7 },
  { code: 'EQUIPMENT', name: '備品', icon: 'cube', sort_order: 8 },
  { code: 'VEHICLE', name: '車両', icon: 'bus', sort_order: 9 },
  { code: 'OTHER', name: 'その他', icon: 'square', sort_order: 10 },
];

export const FACILITY_CATEGORIES = DEFAULT_FACILITY_CATEGORIES.map((c) => c.code);

/**
 * カテゴリ表記を大文字キーへ正規化。
 * 正規化はキー形式 (英大文字で始まり英数字・アンダースコア) だけを見る。
 * カテゴリとして登録されているかは facility_categories 側で検証する (service が 400 を返す)
 */
function normalizeCategory(raw) {
  const key = String(raw || '').trim().toUpperCase();
  if (FACILITY_CATEGORIES.includes(key)) return key;
  if (/^[A-Z][A-Z0-9_]*$/.test(key)) return key;
  return 'OTHER';
}

/** 表示名からカテゴリ code を導く (ASCII のみ)。取れない場合は null */
function slugCategoryCode(name) {
  const code = String(name || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  return /^[A-Z][A-Z0-9]*$/.test(code) ? code : null;
}

function dateOfRange(startTime) {
  if (!startTime) return todayJst();
  return normalizeDate(startTime) || todayJst();
}

/** target_date と時刻表記から文字列比較可能な 'YYYY-MM-DD HH:MM:SS' を組み立てる */
function toDateTime(targetDate, time) {
  const str = String(time || '').trim();
  if (!str) return null;
  if (str.includes(' ')) return str; // 既に 'YYYY-MM-DD HH:MM:SS' 形式
  const date = normalizeDate(targetDate) || todayJst();
  const hhmm = normalizeTime(str);
  return hhmm ? `${date} ${hhmm}:00` : `${date} ${str}:00`;
}

const isDateLike = (value) => typeof value === 'string' && DATE_RE.test(value.trim());

export const facilityModel = {
  async findAll() {
    try {
      const res = await query(
        `SELECT id, name, category, sort_order FROM resources ORDER BY sort_order NULLS LAST, category, name`
      );
      return (res.rows || []).map((r) => ({ ...r, facility_id: r.id, facility_name: r.name }));
    } catch (err) {
      console.warn('[FacilityModel] findAll failed:', err.message);
      return [];
    }
  },

  async listFacilities(filters = {}) {
    return this.findAll();
  },

  async findFacilityById(id) {
    const res = await query('SELECT id, name, category, sort_order FROM resources WHERE id = $1', [String(id)]);
    const row = res.rows[0];
    return row ? { ...row, facility_id: row.id, facility_name: row.name } : null;
  },

  async findResourceById(id) {
    return this.findFacilityById(id);
  },

  // ================= 施設・備品マスター CRUD (resources) =================

  /**
   * 施設・備品の追加 (教務部のみ service 側で検証)
   * @param {Object} data - { id?, name, category }
   */
  async createFacility(data = {}) {
    const facilityId =
      data.id || `fac${Date.now().toString(36)}${Math.random().toString(36).substring(2, 5)}`;
    const name = String(data.name || '').trim();
    const category = normalizeCategory(data.category);

    const res = await query(
      `INSERT INTO resources (id, name, category, sort_order)
       VALUES ($1, $2, $3, COALESCE((SELECT MAX(sort_order) FROM resources), -1) + 1)
       RETURNING id, name, category, sort_order`,
      [facilityId, name, category]
    );
    const row = res.rows[0];
    const created = row || { id: facilityId, name, category };
    return { ...created, facility_id: created.id, facility_name: created.name };
  },

  /**
   * 施設・備品の改名・カテゴリ変更
   * 既存予約は resource_id 参照なので改名は JOIN 経由で自動反映される
   * @param {string} id
   * @param {Object} payload - { name?, category? }
   */
  async updateFacility(id, payload = {}) {
    const facilityId = String(id);
    const name = payload.name !== undefined ? String(payload.name).trim() : null;
    const category = payload.category !== undefined ? normalizeCategory(payload.category) : null;

    const res = await query(
      `UPDATE resources SET name = COALESCE($1, name), category = COALESCE($2, category)
       WHERE id = $3 RETURNING id, name, category`,
      [name, category, facilityId]
    );
    const row = res.rows[0];
    if (!row) return null;
    return { ...row, facility_id: row.id, facility_name: row.name };
  },

  /**
   * 施設・備品の表示順を変更 (教務部のみ service 側で検証)
   * ids の並び順どおりに sort_order = 0..n-1 を采番する
   * @param {string[]} ids
   */
  async reorderFacilities(ids = []) {
    const orderedIds = ids.map((id) => String(id));
    await withTransaction(async (client) => {
      for (let i = 0; i < orderedIds.length; i += 1) {
        await client.query('UPDATE resources SET sort_order = $1 WHERE id = $2', [i, orderedIds[i]]);
      }
    });
    return this.findAll();
  },

  /**
   * 施設の予約使用件数 (active=有効予約, total=キャンセル履歴含む)
   * @param {string} facilityId
   */
  async countReservations(facilityId) {
    try {
      const res = await query(
        `SELECT COUNT(*) FILTER (WHERE COALESCE(r.is_cancelled, 0) = 0) AS active, COUNT(*) AS total
         FROM reservations r
         WHERE COALESCE(r.resource_id, r.facility_id) = $1`,
        [String(facilityId)]
      );
      const row = res.rows[0] || {};
      return { active: Number(row.active) || 0, total: Number(row.total) || 0 };
    } catch (err) {
      console.warn('[FacilityModel] countReservations failed:', err.message);
      return { active: 0, total: 0 };
    }
  },

  /**
   * 施設の削除
   * reservations.resource_id は resources(id) へ FK 挂けされているため、
   * 関連する予約履歴・編集ロック・セル値を先に除去してから施設を削除する。
   * (有効予約の除去は service 側で事前に 409 ガードする)
   * @param {string} id
   */
  async deleteFacility(id) {
    const facilityId = String(id);
    const target = await this.findFacilityById(facilityId);
    if (!target) return null;

    const reservationRows = await query(
      `DELETE FROM reservations WHERE COALESCE(resource_id, facility_id) = $1 RETURNING id`,
      [facilityId]
    );
    const lockRows = await query(
      `DELETE FROM editing_locks WHERE resource_id = $1 RETURNING resource_id`,
      [facilityId]
    );
    const cellRows = await query(
      `DELETE FROM facility_cells WHERE cell_id = $1 RETURNING cell_key`,
      [facilityId]
    );
    const deleted = await query(
      `DELETE FROM resources WHERE id = $1 RETURNING id, name, category`,
      [facilityId]
    );

    const row = deleted.rows[0] || null;
    return {
      id: facilityId,
      name: target.name,
      category: target.category,
      facility: row,
      deleted_reservations: reservationRows.rows.length,
      deleted_locks: lockRows.rows.length,
      deleted_cells: cellRows.rows.length,
    };
  },

  // ================= 施設カテゴリマスタ (facility_categories) =================

  /**
   * カテゴリマスタ一覧。facility_count は resources の施設数 (全施設)。
   * resources に残る未登録 code (旧データ) は registered:false で末尾に並べる (カテゴリタブから消えない)
   */
  async listFacilityCategories() {
    const master = await query(
      `SELECT c.id, c.code, c.name, c.icon, c.sort_order,
              (SELECT COUNT(*) FROM resources r WHERE r.category = c.code)::int AS facility_count
       FROM facility_categories c
       ORDER BY c.sort_order, c.code`
    );
    const rows = (master.rows || []).map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      icon: r.icon,
      sort_order: Number(r.sort_order) || 0,
      facility_count: Number(r.facility_count) || 0,
      registered: true,
    }));

    const known = new Set(rows.map((r) => r.code));
    const leftovers = await query(
      `SELECT r.category AS code, COUNT(r.id)::int AS facility_count
       FROM resources r
       GROUP BY r.category`
    );
    for (const r of leftovers.rows || []) {
      const code = String(r.code || '').trim().toUpperCase();
      if (!code || known.has(code)) continue;
      rows.push({
        id: null,
        code,
        name: code,
        icon: 'square',
        sort_order: 900 + rows.length,
        facility_count: Number(r.facility_count) || 0,
        registered: false,
      });
    }
    return rows;
  },

  /** カテゴリ code がマスタへ登録されているか */
  async isFacilityCategoryRegistered(code) {
    const key = String(code || '').trim().toUpperCase();
    if (!key) return false;
    const res = await query('SELECT code FROM facility_categories WHERE lower(code) = lower($1)', [key]);
    return Boolean(res.rows[0]);
  },

  /** そのカテゴリに施設が残っている件数 (削除ガード用) */
  async countFacilitiesInCategory(code) {
    const key = String(code || '').trim().toUpperCase();
    const res = await query('SELECT COUNT(*)::int AS n FROM resources WHERE category = $1', [key]);
    return Number(res.rows[0]?.n) || 0;
  },

  /**
   * 表示名からカテゴリ code を導く。ASCII 英数字に落ちない日本語名は CAT_n
   * (n は CAT_シリーズの既存最大番号+1) へ采番する
   */
  async nextCategoryCode(name) {
    const slug = slugCategoryCode(name);
    if (slug && !(await this.isFacilityCategoryRegistered(slug))) return slug;

    const maxRes = await query(
      `SELECT MAX(CAST(substring(code FROM 5) AS INTEGER)) AS max_n
       FROM facility_categories WHERE code ~ '^CAT_[0-9]+$'`
    );
    const base = Number(maxRes.rows[0]?.max_n) || 0;
    for (let i = base + 1; i < base + 200; i += 1) {
      const candidate = `CAT_${i}`;
      if (!(await this.isFacilityCategoryRegistered(candidate))) return candidate;
    }
    return `CAT_${base + 200}`;
  },

  /** カテゴリの追加 (ADMIN)。code は slug/採番済み大文字キー */
  async createFacilityCategory({ name, code, icon = 'square', sort_order = null } = {}) {
    const cleanName = String(name || '').trim();
    const codeKey = String(code || '').trim().toUpperCase();
    const order =
      sort_order !== null && sort_order !== undefined
        ? Number(sort_order)
        : Number(
            (await query('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM facility_categories')).rows[0]
              .next
          );
    const res = await query(
      `INSERT INTO facility_categories (code, name, icon, sort_order)
       VALUES ($1, $2, $3, $4)
       RETURNING id, code, name, icon, sort_order`,
      [codeKey, cleanName, icon, order]
    );
    return res.rows[0] || null;
  },

  /** カテゴリの削除 (ADMIN)。施設が残る削除は service 側で 409 ガードする */
  async deleteFacilityCategory(code) {
    const key = String(code || '').trim().toUpperCase();
    const res = await query(
      'DELETE FROM facility_categories WHERE lower(code) = lower($1) RETURNING id, code, name',
      [key]
    );
    return res.rows[0] || null;
  },

  // ================= 予約 (reservations) =================

  /**
   * 予約取得。呼び出し側の形式揺れを吸収する:
   *   getReservationsByDate(facilityId, date) / getReservationsByDate(date) / getReservationsByDate(facilityId)
   */
  async getReservationsByDate(arg1, arg2) {
    let facilityId = null;
    let date = null;

    if (arg1 && arg2) {
      // (date, facilityId) 順も吸収する
      if (isDateLike(arg1) && !isDateLike(arg2)) {
        date = arg1;
        facilityId = arg2;
      } else {
        facilityId = arg1;
        date = arg2;
      }
    } else if (arg1 && isDateLike(arg1)) {
      date = arg1;
    } else if (!arg1 && arg2) {
      // ★ (null, date) 形式 (getDailyOverview 呼び出し) を必ず日付として扱う。
      //   旧実装は arg1 が falsy のとき facilityId へ代入して date を捨て、
      //   日付フィルタが効かず全日分の予約がタイムラインに並んでいた。
      date = isDateLike(arg2) ? arg2 : null;
      facilityId = isDateLike(arg2) ? null : String(arg2);
    } else {
      facilityId = arg1 || null;
    }

    const params = [];
    const conditions = ['COALESCE(r.is_cancelled, 0) = 0'];

    if (facilityId) {
      params.push(String(facilityId));
      conditions.push(`COALESCE(r.resource_id, r.facility_id) = $${params.length}`);
    }

    if (date) {
      params.push(normalizeDate(date) || date);
      conditions.push(`(r.target_date = $${params.length} OR substring(r.start_time, 1, 10) = $${params.length})`);
    }

    try {
      const res = await query(
        `SELECT r.*, COALESCE(u.name, r.user_name) AS user_name, u.avatar_url AS avatar_url,
                COALESCE(res.name, r.facility_id) AS facility_name,
                COALESCE(r.resource_id, r.facility_id) AS facility_id
         FROM reservations r
         LEFT JOIN users u ON r.user_id = u.id
         LEFT JOIN resources res ON res.id = COALESCE(r.resource_id, r.facility_id)
         WHERE ${conditions.join(' AND ')}
         ORDER BY r.target_date, r.start_time`,
        params
      );
      return res.rows.map((r) => ({ ...r, purpose: r.title }));
    } catch (err) {
      console.warn('[FacilityModel] getReservationsByDate failed:', err.message);
      return [];
    }
  },

  async findReservationsByFacility(facilityId, targetDate) {
    if (!facilityId) return this.getReservationsByDate(targetDate);
    return this.getReservationsByDate(facilityId, targetDate);
  },

  /**
   * 期間指定の予約一覧 (target_date の範囲)
   * @param {string} facilityId
   * @param {Object} range - { start, end }
   */
  async getSchedule(facilityId, range = {}) {
    const start = range.start || range.from || range.startDate;
    const end = range.end || range.to || range.endDate;

    if (!start || !end) return this.getReservationsByDate(facilityId);

    const res = await query(
      `SELECT r.*, COALESCE(u.name, r.user_name) AS user_name, u.avatar_url AS avatar_url,
              COALESCE(r.resource_id, r.facility_id) AS facility_id
       FROM reservations r
       LEFT JOIN users u ON r.user_id = u.id
       WHERE COALESCE(r.resource_id, r.facility_id) = $1
         AND r.target_date >= $2 AND r.target_date <= $3
         AND COALESCE(r.is_cancelled, 0) = 0
       ORDER BY r.target_date, r.start_time`,
      [String(facilityId), start, end]
    );
    return res.rows.map((r) => ({ ...r, purpose: r.title }));
  },

  /**
   * 指定日の施設別利用状況（施設ごとの予約有無を含む一覧）
   * @param {string} date - YYYY-MM-DD
   */
  async getDailyOverview(date) {
    const facilities = await this.listFacilities();
    const reservations = await this.getReservationsByDate(null, date);

    const byFacility = new Map();
    for (const r of reservations) {
      const key = r.resource_id || r.facility_id;
      if (!byFacility.has(key)) byFacility.set(key, []);
      byFacility.get(key).push(r);
    }

    return facilities.map((facility) => {
      const list = byFacility.get(facility.id) || [];
      return {
        facility,
        reservations: list,
        available: list.length === 0,
      };
    });
  },

  /**
   * 1ヶ月分の日別予約件数（施設予約ミニカレンダーの「●」打点用）
   * 指定日を含む月（JST）の全日付をキーに、有効予約の件数を並べる（キャンセルは数えない）
   * @param {string} date - 当月内の任意日 YYYY-MM-DD
   * @param {string|null} category 施設カテゴリキー (ROOM 等)。指定時はそのカテゴリの施設の予約だけ数える
   */
  async getMonthCounts(date, category = null) {
    const anchor = normalizeDate(date) || todayJst();
    const y = Number(anchor.slice(0, 4));
    const m = Number(anchor.slice(5, 7));
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();   // 当月の末日
    const mm = String(m).padStart(2, '0');
    const start = `${y}-${mm}-01`;
    const end = `${y}-${mm}-${String(lastDay).padStart(2, '0')}`;

    const cat = String(category || '').trim().toUpperCase();
    const params = [start, end];
    // カテゴリ指定時は resources と JOIN してそのカテゴリの施設だけを数える
    const catSql = cat ? ' AND res.category = $3' : '';
    if (cat) params.push(cat);
    const res = await query(
      `SELECT r.target_date AS day, COUNT(*) AS n
       FROM reservations r
       ${cat ? 'JOIN resources res ON res.id = r.resource_id' : ''}
       WHERE r.target_date >= $1 AND r.target_date <= $2
         AND COALESCE(r.is_cancelled, 0) = 0${catSql}
       GROUP BY r.target_date
       ORDER BY r.target_date`,
      params
    );

    const counts = {};
    for (const row of res.rows) counts[String(row.day)] = Number(row.n);
    return { month: start.slice(0, 7), start, end, counts };
  },

  /**
   * 指定日に利用可能な施設一覧
   */
  async listAvailable(filters = {}) {
    const facilities = await this.listFacilities(filters);
    const date = filters.date || filters.day;
    if (!date) return facilities.map((f) => ({ ...f, available: true }));

    const reservations = await this.getReservationsByDate(null, date);
    const busy = new Set(reservations.map((r) => r.resource_id || r.facility_id));
    return facilities.filter((f) => !busy.has(f.id));
  },

  /**
   * 二重予約検出 (既存.start_time < 新規.end_time AND 既存.end_time > 新規.start_time)
   * 時刻は 'HH:MM' / 'YYYY-MM-DD HH:MM:SS' を許容する
   * @param {string} facilityId
   * @param {string} targetDate - 'YYYY-MM-DD'
   * @param {string} startTime
   * @param {string} endTime
   * @param {string} [excludeId] - 除外する自己予約ID
   */
  async checkOverlap(facilityId, targetDate, startTime, endTime, excludeId = null) {
    const date = normalizeDate(targetDate) || todayJst();
    const start = toDateTime(date, startTime);
    const end = toDateTime(date, endTime);

    try {
      const res = await query(
        `SELECT r.*, COALESCE(u.name, r.user_name) AS user_name, u.avatar_url AS avatar_url
         FROM reservations r
         LEFT JOIN users u ON r.user_id = u.id
         WHERE COALESCE(r.resource_id, r.facility_id) = $1
           AND COALESCE(r.is_cancelled, 0) = 0
           AND ($2::text IS NULL OR r.id <> $2::text)
           AND r.start_time < $3 AND r.end_time > $4
         ORDER BY r.start_time ASC
         LIMIT 1`,
        [String(facilityId), excludeId ? String(excludeId) : null, end, start]
      );
      return res.rows[0] || null;
    } catch (err) {
      console.warn('[FacilityModel] checkOverlap failed:', err.message);
      return null;
    }
  },

  async createReservation(data, user = {}) {
    const fId = resourceIdOf(data) || '1';
    const targetDate =
      normalizeDate(data.target_date || data.targetDate) || dateOfRange(data.start_time) || todayJst();
    const startTime = toDateTime(targetDate, data.start_time || data.startTime || '08:50');
    const endTime = toDateTime(targetDate, data.end_time || data.endTime || '09:40');
    const title = data.title || data.purpose || '施設利用';
    const userId = data.user_id || user.id || null;
    const userName = data.user_name || user.name || '教員';
    const id = data.id || `res_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    const overlap = await this.checkOverlap(fId, targetDate, startTime, endTime);
    if (overlap) {
      const err = new Error(`指定された時間帯は既存の予約「${overlap.title}」と時間帯が重複しています。`);
      err.statusCode = 409;
      throw err;
    }

    try {
      const res = await query(
        `INSERT INTO reservations (id, resource_id, facility_id, user_id, user_name, title, target_date, start_time, end_time, is_cancelled, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CAST(0 AS integer), $10)
         RETURNING *`,
        [id, fId, fId, userId, userName, title, targetDate, startTime, endTime, nowIso()]
      );
      const created = res.rows[0];
      if (created) return { ...created, purpose: created.title };
      return {
        id,
        resource_id: fId,
        facility_id: fId,
        user_id: userId,
        user_name: userName,
        title,
        target_date: targetDate,
        start_time: startTime,
        end_time: endTime,
        is_cancelled: 0,
        created_at: nowIso(),
      };
    } catch (err) {
      // 一意制約衝突は 409 として扱う (二重登録防止)
      if (err && (err.code === '23505' || /duplicate key/i.test(String(err.message)))) {
        const conflict = new Error('指定された時間帯は既存の予約と時間帯が重複しています。');
        conflict.statusCode = 409;
        throw conflict;
      }
      throw err;
    }
  },

  async findReservationById(id) {
    const res = await query(
      `SELECT r.*, COALESCE(u.name, r.user_name) AS user_name
       FROM reservations r
       LEFT JOIN users u ON r.user_id = u.id
       WHERE r.id = $1`,
      [id]
    );
    return res.rows[0] || null;
  },

  /**
   * 予約の取消（ソフトキャンセル）
   */
  async cancelReservation(id, userId = null) {
    const res = await query(
      `UPDATE reservations SET is_cancelled = 1 WHERE id = $1 RETURNING *`,
      [String(id)]
    );
    const row = res.rows[0] || null;
    return row ? { ...row, purpose: row.title } : null;
  },

  /**
   * 予約内容の更新 (施設・日時・目的)。自分自身の予約との重複は除外して照会する
   * @param {string} id
   * @param {Object} data - { resource_id/facility_id, target_date, start_time, end_time, title }
   */
  async updateReservation(id, data = {}) {
    const fId = resourceIdOf(data);
    const targetDate =
      normalizeDate(data.target_date || data.targetDate) || dateOfRange(data.start_time) || todayJst();
    const startTime = toDateTime(targetDate, data.start_time || data.startTime || '08:00');
    const endTime = toDateTime(targetDate, data.end_time || data.endTime || '09:00');
    const title = data.title || data.purpose || '施設利用';

    if (fId) {
      const overlap = await this.checkOverlap(fId, targetDate, startTime, endTime, String(id));
      if (overlap) {
        const conflict = new Error(`指定された時間帯は既存の予約「${overlap.title}」と時間帯が重複しています。`);
        conflict.statusCode = 409;
        throw conflict;
      }
    }

    const res = await query(
      `UPDATE reservations
       SET resource_id = COALESCE($2, resource_id), facility_id = COALESCE($3, facility_id),
           title = $4, target_date = $5, start_time = $6, end_time = $7
       WHERE id = $1 RETURNING *`,
      [String(id), fId, fId, title, targetDate, startTime, endTime]
    );
    const row = res.rows[0] || null;
    return row ? { ...row, purpose: row.title } : null;
  },

  // ================= 編集排他ロック (editing_locks) =================

  /**
   * 編集ロックの取得（他ユーザーが保持している場合は null）
   * 3分無操作で last_accessed が古くなるため自動取得可能になる
   */
  async acquireEditingLock(resource_type, resource_id, user_id, user_name = null) {
    const nowStr = nowIso();
    const TTL_MS = 3 * 60 * 1000;

    const current = await query(
      'SELECT * FROM editing_locks WHERE resource_type = $1 AND resource_id = $2',
      [resource_type, resource_id]
    );
    const existing = current.rows[0];

    if (existing && existing.user_id !== user_id) {
      const last = new Date(existing.last_accessed);
      if (Date.now() - last.getTime() < TTL_MS) {
        return null;
      }
    }

    const res = await query(
      `INSERT INTO editing_locks (resource_type, resource_id, user_id, user_name, acquired_at, last_accessed)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (resource_type, resource_id)
       DO UPDATE SET user_id = EXCLUDED.user_id, user_name = EXCLUDED.user_name, last_accessed = EXCLUDED.last_accessed
       RETURNING *`,
      [resource_type, resource_id, user_id, user_name, nowStr, nowStr]
    );
    return res.rows[0];
  },

  /**
   * ロックのハートビート更新（操作があれば last_accessed を延ばす）
   */
  async touchEditingLock(resource_type, resource_id, user_id) {
    const res = await query(
      `UPDATE editing_locks SET last_accessed = $1
       WHERE resource_type = $2 AND resource_id = $3 AND user_id = $4
       RETURNING *`,
      [nowIso(), resource_type, resource_id, user_id]
    );
    return res.rows[0] || null;
  },

  /**
   * ロックの解放（保持者のみ解放可能）
   */
  async releaseEditingLock(resource_type, resource_id, user_id) {
    const res = await query(
      'SELECT * FROM editing_locks WHERE resource_type = $1 AND resource_id = $2',
      [resource_type, resource_id]
    );
    const existing = res.rows[0];

    if (existing && existing.user_id !== user_id) {
      return false;
    }

    await query(
      'DELETE FROM editing_locks WHERE resource_type = $1 AND resource_id = $2',
      [resource_type, resource_id]
    );
    return true;
  },

  // ================= フィールドセル値 (facility_cells) =================

  async updateCells(cells) {
    const nowStr = nowIso();
    const entries = Object.entries(cells);

    for (const [cellKey, value] of entries) {
      const cellId = cellKey.split(':')[0];
      await query(
        `INSERT INTO facility_cells (cell_id, cell_key, value, updated_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (cell_id, cell_key)
         DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
        [cellId, cellKey, value, nowStr]
      );
    }

    return entries.map(([cellKey, value]) => ({ cellKey, value }));
  },

  async getCells(cellKey) {
    const res = await query(
      'SELECT cell_key, value FROM facility_cells WHERE cell_key LIKE $1 ORDER BY cell_key',
      [`${cellKey}%`]
    );
    return res.rows;
  }
}

export const listAvailable = (...args) => facilityModel.listAvailable(...args);
export const listFacilities = (...args) => facilityModel.listFacilities(...args);
export const createFacility = (...args) => facilityModel.createFacility(...args);
export const updateFacility = (...args) => facilityModel.updateFacility(...args);
export const reorderFacilities = (...args) => facilityModel.reorderFacilities(...args);
export const deleteFacility = (...args) => facilityModel.deleteFacility(...args);
export const countReservations = (...args) => facilityModel.countReservations(...args);
export const getReservationsByDate = (...args) => facilityModel.getReservationsByDate(...args);
export const getDailyOverview = (...args) => facilityModel.getDailyOverview(...args);
export const getMonthCounts = (...args) => facilityModel.getMonthCounts(...args);
export const createReservation = (...args) => facilityModel.createReservation(...args);
export const findReservationById = (...args) => facilityModel.findReservationById(...args);
export const cancelReservation = (...args) => facilityModel.cancelReservation(...args);
export const updateReservation = (...args) => facilityModel.updateReservation(...args);
export const checkOverlap = (...args) => facilityModel.checkOverlap(...args);
export const acquireEditingLock = (...args) => facilityModel.acquireEditingLock(...args);
export const touchEditingLock = (...args) => facilityModel.touchEditingLock(...args);
export const releaseEditingLock = (...args) => facilityModel.releaseEditingLock(...args);
export const updateCells = (...args) => facilityModel.updateCells(...args);
export const getCells = (...args) => facilityModel.getCells(...args);

export const listFacilityCategories = (...args) => facilityModel.listFacilityCategories(...args);
export const isFacilityCategoryRegistered = (...args) => facilityModel.isFacilityCategoryRegistered(...args);
export const countFacilitiesInCategory = (...args) => facilityModel.countFacilitiesInCategory(...args);
export const nextCategoryCode = (...args) => facilityModel.nextCategoryCode(...args);
export const createFacilityCategory = (...args) => facilityModel.createFacilityCategory(...args);
export const deleteFacilityCategory = (...args) => facilityModel.deleteFacilityCategory(...args);

export default facilityModel;



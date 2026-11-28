/**
 * ISSystem Bulletin & Circular Data Access Model
 * PostgreSQL issystem DB (posts / post_acknowledgements) 準拠モデル
 */

import { query } from '../../config/database.js';
import { openDb, nowIso, parseJson } from '../utils/db.js';

/** モデル層用 PostgreSQL アダプタ（SQLite と同じ get / all / run API を共有プール上で提供、close() は no-op） */
async function getDb() {
  return openDb();
}

/**
 * 投稿日時値 (PostgreSQL TIMESTAMP 由来の Date / 素朴 'YYYY-MM-DD HH:MM:SS' / ISO) を
 * 明示オフセット付き JST 文字列 'YYYY-MM-DD HH:MM:SS+09:00' に正規化する。
 * ※ pg は TIMESTAMP (タイムゾーンなし) をサーバーローカル TZ の Date として返すため、
 *   JST 壁時計へ正規化してオフセットを付与し、往復の多義性 (ブラウザローカル解析) を除去する。
 * @param {string|Date} value
 * @returns {string|null}
 */
function toJstIso(value) {
  if (!value) return null;

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const wall = value.toLocaleString('sv-SE', { timeZone: 'Asia/Tokyo' });
    return `${wall}+09:00`;
  }

  const raw = String(value).trim();
  if (!raw) return null;

  // 素朴な 'YYYY-MM-DD HH:MM:SS' / 'YYYY-MM-DDTHH:MM' (JST 壁時計として格納) → 明示オフセット付与
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(raw)) {
    const wall = raw.replace('T', ' ');
    if (wall.length <= 16) wall = `${wall}:00`;
    return `${wall}+09:00`;
  }

  return raw;
}

function mapPost(row) {
  if (!row) return null;
  const postedAt = toJstIso(row.postedAt || row.posted_at || row.createdAt);
  const updatedAt = toJstIso(row.updatedAt || row.updated_at || postedAt);
  const displayStart = normalizeDateOnly(row.displayStart || row.display_start_date);
  const displayEnd = normalizeDateOnly(row.displayEnd || row.display_end_date);
  // 対象日 (掲示が日別表示で所属する日)。未設定の旧レコードは投稿日で補完する
  const targetDate = normalizeDateOnly(row.targetDate || row.target_date)
    || (postedAt ? String(postedAt).substring(0, 10) : null);
  return {
    ...row,
    // 投稿者ID (削除権限の判定に使う。SQL の alias は小文字化されるため両形を確保)
    authorId: row.authorId || row.authorid || row.author_id,
    author_id: row.author_id || row.authorId || row.authorid,
    // 既読・承認ステータス (PostgreSQL は alias ackStatus を小文字化して返すため camel/snake を統一)
    ackStatus: row.ackStatus || row.ackstatus || row.ack_status || 'UNREAD',
    ackstatus: row.ackstatus || row.ackStatus || row.ack_status || 'UNREAD',
    ack_status: row.ack_status || row.ackstatus || row.ackStatus || 'UNREAD',
    postedAt,
    posted_at: postedAt,
    updatedAt,
    updated_at: updatedAt,
    // 掲示期間 (両方任意。開始日が未指定のレコードは投稿日へ補完、終了日 null は「期間限定の掲示ではない」)
    displayStart,
    displayEnd,
    display_start_date: displayStart,
    display_end_date: displayEnd,
    // 対象日 (camel / snake 両形式で展開。日別表示の基準日)
    targetDate,
    target_date: targetDate,
    targetDay: targetDate,
    target_day: targetDate,
    targetScope: parseJson(row.target_scope, { grade: 'ALL', department: 'ALL' }),
    attachments: parseJson(row.attachments, []),
  };
}

/**
 * 日付値 (PostgreSQL DATE 由来の Date / 'YYYY-MM-DD' 文字列) を 'YYYY-MM-DD' に正規化する
 * ※ PostgreSQL の DATE は UTC 基準の Date オブジェクトとして返るため JST の暦日へ変換する
 * 不正日付 (例: 2月30日) と空値は null を返す
 * @param {string|Date} value
 * @returns {string|null}
 */
function normalizeDateOnly(value) {
  if (!value) return null;

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
  }

  const raw = String(value).trim();
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;

  const y = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const d = parseInt(match[3], 10);
  const dateObj = new Date(y, m - 1, d);
  const isValid =
    dateObj.getFullYear() === y &&
    dateObj.getMonth() === m - 1 &&
    dateObj.getDate() === d;

  return isValid ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/**
 * 投稿日時文字列を 'YYYY-MM-DD HH:MM:SS' へ正規化する
 * 'YYYY-MM-DDTHH:MM' (datetime-local) にも対応し、不正日付 (例: 2月30日) は fallback を返す
 * @param {string} value
 * @param {string} fallback
 */
function normalizeDateTime(value, fallback = nowIso()) {
  const raw = String(value || '').trim();
  if (!raw) return fallback;

  // ISO / オフセット付き (例: 2026-11-04T10:00:00.000+09:00 / 2026-11-04T10:00:00.000Z)
  // → 瞬時点から JST 壁時計 'YYYY-MM-DD HH:MM:SS' へ正規化して保存する
  const isoMatch = raw.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/
  );
  if (isoMatch) {
    const inst = new Date(raw.replace(' ', 'T'));
    if (!Number.isNaN(inst.getTime())) {
      return inst.toLocaleString('sv-SE', { timeZone: 'Asia/Tokyo' }).replace(' ', ' ');
    }
    return fallback;
  }

  // 素朴な 'YYYY-MM-DD HH:MM:SS' / 'YYYY-MM-DDTHH:MM' (JST 壁時計として格納)
  const normalized = raw.replace('T', ' ');
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ ](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!match) return fallback;

  const y = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const d = parseInt(match[3], 10);
  const hh = match[4] || '00';
  const mm = match[5] || '00';
  const ss = match[6] || '00';

  const dateObj = new Date(y, m - 1, d, Number(hh), Number(mm), Number(ss));
  const isValid =
    dateObj.getFullYear() === y &&
    dateObj.getMonth() === m - 1 &&
    dateObj.getDate() === d;

  if (!isValid) return fallback;
  return `${match[1]}-${match[2]}-${match[3]} ${hh}:${mm}:${ss}`;
}

export const bulletinModel = {
  /**
   * 掲示・回覧投稿の取得 (ID指定)
   * @param {string} id
   */
  async findById(id) {
    try {
      const db = await getDb();
      const bulletin = await db.get(
        `SELECT 
          p.id,
          p.title,
          p.content,
          p.author_id as authorId,
          p.display_start_date,
          p.display_end_date,
          p.is_deleted,
          u.name as authorName,
          u.avatar_url as author_avatar,
          p.created_at as createdAt,
          p.posted_at as postedAt,
          p.posted_at,
          p.updated_at as updatedAt,
          p.updated_at
        FROM posts p 
        LEFT JOIN users u ON p.author_id = u.id 
        WHERE p.id = ? AND p.is_deleted = 0`,
        [id]
      );
      await db.close();
      return mapPost(bulletin);
    } catch (err) {
      console.warn('[BulletinModel Warning] findById failed:', err.message);
      return null;
    }
  },

  /**
   * 掲示板・回覧板の一覧取得（作成者名・承認ステータス結合）
   * @param {Object} filters - { searchKey, currentUserId, limit, targetGrade, targetDepartment, postedDay, displayStart, displayEnd }
   */
  async findAll(filters = {}) {
    const params = [];
    const ph = () => `$${params.length}`;

      let sql = `
        SELECT 
          p.id,
          p.title,
          p.content,
          p.author_id as authorId,
          p.author_id,
          p.target_scope,
          p.attachments,
          p.display_start_date,
          p.display_end_date,
          p.target_date,
          u.name as authorName,
          u.avatar_url as author_avatar,
          p.created_at as createdAt,
          p.created_at,
          p.posted_at as postedAt,
          p.posted_at,
          p.updated_at as updatedAt,
          p.updated_at,
          COALESCE(pa.status, 'UNREAD') as ackStatus
        FROM posts p
        LEFT JOIN users u ON p.author_id = u.id
      `;

    if (filters.currentUserId) {
      params.push(filters.currentUserId);
      sql += ` LEFT JOIN post_acknowledgements pa ON p.id = pa.post_id AND pa.user_id = ${ph()}`;
    } else {
      sql += ` LEFT JOIN post_acknowledgements pa ON p.id = pa.post_id`;
    }

    sql += ` WHERE COALESCE(p.is_deleted, 0) = 0`;

    if (filters.targetGrade && filters.targetGrade !== 'ALL') {
      params.push(JSON.stringify({ grade: filters.targetGrade }));
      sql += ` AND p.target_scope @> ${ph()}::jsonb`;
    }

    if (filters.targetDepartment && filters.targetDepartment !== 'ALL') {
      params.push(JSON.stringify({ department: filters.targetDepartment }));
      sql += ` AND p.target_scope @> ${ph()}::jsonb`;
    }

    if (filters.searchKey) {
      params.push(`%${filters.searchKey.trim()}%`);
      sql += ` AND (p.title LIKE ${ph()} OR p.content LIKE ${ph()})`;
      params.push(`%${filters.searchKey.trim()}%`);
    }

      // 対象日 (掲示が日別表示で所属する日) による絞り込み。未設定レコードは投稿日を対象日として扱う
      const targetDay = filters.targetDay || filters.target_day;
      if (targetDay) {
        params.push(String(targetDay).substring(0, 10));
        sql += ` AND COALESCE(to_char(p.target_date, 'YYYY-MM-DD'), to_char(COALESCE(p.posted_at, p.created_at), 'YYYY-MM-DD')) = ${ph()}`;
      }

      // 投稿日 (日ごと表示) による絞り込み
      const postedDay = filters.postedDay || filters.day || filters.posted_date;
      if (postedDay) {
        params.push(String(postedDay).substring(0, 10));
        sql += ` AND to_char(COALESCE(p.posted_at, p.created_at), 'YYYY-MM-DD') = ?`;
      }

      // 期間 ( startDate 〜 endDate ) による絞り込み (週間表示モードなど)
      if (filters.startDate) {
        params.push(String(filters.startDate).substring(0, 10));
        sql += ` AND to_char(COALESCE(p.posted_at, p.created_at), 'YYYY-MM-DD') >= ?`;
      }
      if (filters.endDate) {
        params.push(String(filters.endDate).substring(0, 10));
        sql += ` AND to_char(COALESCE(p.posted_at, p.created_at), 'YYYY-MM-DD') <= ?`;
      }

      // 掲示期間による絞り込み (掲示期間が [displayStart 〜 displayEnd] と重なる投稿)
      if (filters.displayStart) {
        params.push(String(filters.displayStart).substring(0, 10));
        sql += ` AND (p.display_end_date IS NULL OR p.display_end_date >= ${ph()})`;
      }
      if (filters.displayEnd) {
        params.push(String(filters.displayEnd).substring(0, 10));
        sql += ` AND (p.display_start_date IS NULL OR p.display_start_date <= ${ph()})`;
      }

      // 掲示期間にその日が含まれる (表示当日ベースの絞り込み)
      const displayOnDate = filters.displayOnDate;
      if (displayOnDate) {
        const displayDay = String(displayOnDate).substring(0, 10);
        params.push(displayDay);
        sql += ` AND (p.display_start_date IS NULL OR p.display_start_date <= ${ph()})`;
        params.push(displayDay);
        sql += ` AND (p.display_end_date IS NULL OR p.display_end_date >= ${ph()})`;
      }

      sql += ` ORDER BY COALESCE(p.posted_at, p.created_at) DESC`;

    if (filters.limit) {
      params.push(parseInt(filters.limit, 10));
      sql += ` LIMIT ${ph()}`;
    }

    const res = await query(sql, params);
    return (res.rows || []).map(mapPost);
  },

  /**
   * 個別投稿の詳細取得
   */
  async findById(id) {
    const res = await query(
      `SELECT p.*, u.name AS author_name, u.avatar_url AS author_avatar
       FROM posts p
       LEFT JOIN users u ON p.author_id = u.id
       WHERE p.id = $1 AND COALESCE(p.is_deleted, 0) = 0`,
      [id]
    );
    return mapPost(res.rows[0]);
  },

  /**
   * 新規掲示・回覧板の作成
   */
  async create(postData) {
    const id = postData.id || `post_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const authorId = postData.author_id || postData.authorId || 'kyomu01';
    const targetScope = postData.target_scope || postData.targetScope || { grade: 'ALL', department: 'ALL' };
    const attachments = postData.attachments || [];
    const createdAt = nowIso();
    const postedAt = normalizeDateTime(postData.postedAt || postData.posted_at || postData.postedAtInput, createdAt);
    // 掲示期間 (両方任意。掲示開始日が未指定なら投稿日、掲示終了日が未指定なら「期間限定の掲示ではない」)
    const displayStart =
      normalizeDateOnly(postData.displayStart || postData.display_start || postData.display_start_date) || postedAt.substring(0, 10);
    const displayEnd = normalizeDateOnly(postData.displayEnd || postData.display_end || postData.display_end_date);
    // 対象日 (未指定時は投稿日を対象日として既定化。日別表示の基準日)
    const targetDate =
      normalizeDateOnly(postData.targetDate || postData.target_date || postData.targetDateInput) || postedAt.substring(0, 10);

    try {
      const db = await getDb();
      await db.run(
        `INSERT INTO posts (id, title, content, author_id, target_scope, attachments, display_start_date, display_end_date, target_date, is_deleted, posted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        [id, postData.title, postData.content, authorId, JSON.stringify(targetScope), JSON.stringify(attachments), displayStart, displayEnd, targetDate, postedAt, createdAt, createdAt]
      );

      // 投稿作成時に添付ファイル (未紐付け) をこの投稿へ紐付ける
      const attachmentIds = (attachments || [])
        .map((a) => (typeof a === 'string' ? a : a && a.id))
        .filter(Boolean);
      if (attachmentIds.length > 0) {
        const setSql = attachmentIds.map(() => '?').join(', ');
        await db.run(
          `UPDATE bulletin_attachments SET post_id = ? WHERE id IN (${setSql}) AND post_id IS NULL`,
          [id, ...attachmentIds]
        );
      }
      await db.close();
    } catch (err) {
      console.warn('[BulletinModel Warning] create failed:', err.message);
    }

    return {
      id,
      title: postData.title,
      content: postData.content,
      authorId,
      createdAt,
      postedAt,
      posted_at: postedAt,
      displayStart,
      displayEnd,
      display_start_date: displayStart,
      display_end_date: displayEnd,
      // 対象日 (camel / snake 両形式。日別表示の基準日)
      targetDate,
      target_date: targetDate,
      targetDay: targetDate,
      target_day: targetDate,
      targetScope,
      attachments
    };
  },

  /**
   * デジタルワンクリック承認・既読ログの登録/更新 (PostgreSQL ON CONFLICT)
   */
  async updateAcknowledgement(postId, userId, status = 'APPROVED', comment = null) {
    const id = `ack_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const acknowledgedAt = nowIso();   // JST 壁時計で保存（UTC 壁時計だと JST 0時以降に1日ずれる）

    try {
      const db = await getDb();
      await db.run(
        `INSERT INTO post_acknowledgements (id, post_id, user_id, status, comment, acknowledged_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(post_id, user_id) DO UPDATE SET
           status = excluded.status,
           comment = excluded.comment,
           acknowledged_at = excluded.acknowledged_at`,
        [id, postId, userId, status, comment, acknowledgedAt]
      );
      await db.close();
    } catch (err) {
      console.warn('[BulletinModel Warning] updateAcknowledgement failed:', err.message);
    }

    return { id, post_id: postId, user_id: userId, status, comment, acknowledged_at: acknowledgedAt };
  },

  /**
   * 該当投稿の全承認ログ取得
   * @param {string} postId
   */
  async getAcknowledgements(postId) {
    try {
      const db = await getDb();
      const rows = await db.all(
        `SELECT pa.*, u.name as user_name, u.grade, u.department 
         FROM post_acknowledgements pa
         JOIN users u ON pa.user_id = u.id
         WHERE pa.post_id = ?`,
        [postId]
      );
      await db.close();
      return rows || [];
    } catch (err) {
      console.warn('[BulletinModel Warning] getAcknowledgements failed:', err.message);
      return [];
    }
  },

  /**
   * コメントレコードの作成（投稿者への補足・確認コメント。永続化）
   * @param {Object} row - { id, bulletin_id|post_id, author_id, author_name, comment_text, created_at }
   */
  async addComment(row) {
    const db = await getDb();
    const postId = row.bulletin_id || row.post_id;
    const text = String(row.comment_text || '').trim();
    const createdAt = row.created_at || nowIso();
    const id = row.id || `cmt_${Date.now()}`;
    await db.run(
      `INSERT INTO bulletin_comments (id, post_id, author_id, author_name, comment_text, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, postId, row.author_id, row.author_name, text, createdAt]
    );
    console.log('[bulletin.addComment]', { id, postId, text: text.slice(0, 24), author_id: row.author_id });
    await db.close();
    return {
      id,
      post_id: postId,
      bulletin_id: postId,
      author_id: row.author_id,
      author_name: row.author_name,
      comment_text: text,
      created_at: toJstIso(createdAt) || createdAt,
    };
  },

  /**
   * 該当投稿のコメント一覧（時刻昇順。投稿者名・アバターは users と JOIN して補正）
   * @param {string} postId
   */
  async getComments(postId) {
    try {
      const db = await getDb();
      const rows = await db.all(
        `SELECT bc.*, u.name AS user_name, u.avatar_url AS user_avatar
         FROM bulletin_comments bc
         LEFT JOIN users u ON bc.author_id = u.id
         WHERE bc.post_id = ?
         ORDER BY bc.created_at ASC`,
        [postId]
      );
      await db.close();
      return (rows || []).map((r) => ({
        id: r.id,
        post_id: r.post_id,
        bulletin_id: r.post_id,
        author_id: r.author_id,
        author_name: r.author_name || r.user_name || '教員',
        author_avatar: r.user_avatar || null,
        comment_text: r.comment_text,
        created_at: toJstIso(r.created_at),
      }));
    } catch (err) {
      console.warn('[BulletinModel Warning] getComments failed:', err.message);
      return [];
    }
  },

  /**
   * 添付ファイルレコードの作成
   * @param {Object} row - { id, post_id, original_name, stored_name, mime_type, extension, size_bytes, uploaded_by }
   */
  async createAttachment(row) {
    const db = await getDb();
    await db.run(
      `INSERT INTO bulletin_attachments (id, post_id, original_name, stored_name, mime_type, extension,
        size_bytes, uploaded_by, content_hash, ref_count, file_expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.post_id || null,
        row.original_name,
        row.stored_name,
        row.mime_type || 'application/octet-stream',
        row.extension || '',
        Number(row.size_bytes || 0),
        row.uploaded_by || null,
        row.content_hash || null,
        Number(row.ref_count || 1),
        row.file_expires_at || null,
        nowIso(),
      ]
    );
    await db.close();
    return this.findAttachment(row.id);
  },

  /**
   * 添付ファイルレコードの取得
   * @param {string} id
   */
  async findAttachment(id) {
    try {
      const db = await getDb();
      const row = await db.get(`SELECT * FROM bulletin_attachments WHERE id = ?`, [String(id)]);
      await db.close();
      return row || null;
    } catch (err) {
      console.warn('[BulletinModel] findAttachment failed:', err.message);
      return null;
    }
  },

  /**
   * 投稿に紐づく添付ファイル一覧
   * @param {string} postId
   */
  async listAttachments(postId) {
    try {
      const db = await getDb();
      const rows = await db.all(
        `SELECT * FROM bulletin_attachments WHERE post_id = ? ORDER BY created_at ASC`,
        [String(postId)]
      );
      await db.close();
      return rows || [];
    } catch (err) {
      console.warn('[BulletinModel] listAttachments failed:', err.message);
      return [];
    }
  },

  /**
   * 複数投稿に紐づく添付ファイル一覧 (一括取得)
   * @param {Array<string>} postIds
   */
  async listAttachmentsForPosts(postIds) {
    const ids = (postIds || []).map((id) => String(id)).filter(Boolean);
    if (ids.length === 0) return [];
    try {
      const db = await getDb();
      const placeholders = ids.map(() => '?').join(', ');
      const rows = await db.all(
        `SELECT * FROM bulletin_attachments WHERE post_id IN (${placeholders}) ORDER BY created_at ASC`,
        ids
      );
      await db.close();
      return rows || [];
    } catch (err) {
      console.warn('[BulletinModel] listAttachmentsForPosts failed:', err.message);
      return [];
    }
  },

  /**
   * 添付ファイルレコードの削除
   * @param {string} id
   */
  async deleteAttachment(id) {
    const db = await getDb();
    await db.run(`DELETE FROM bulletin_attachments WHERE id = ?`, [String(id)]);
    await db.close();
    return true;
  },

  /**
   * 投稿の削除
   * @param {string} id
   */
  async delete(id) {
    try {
      const db = await getDb();
      await db.run(`UPDATE posts SET is_deleted = 1, updated_at = ? WHERE id = ?`, [nowIso(), id]);
      await db.close();
    } catch (err) {
      console.warn('[BulletinModel Warning] delete failed:', err.message);
    }
  }
};

export default bulletinModel;


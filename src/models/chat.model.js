/**
 * ISSystem Chat & Messaging Data Access Model
 * チャットチャンネル・メンバー・メッセージ PostgreSQL 完全対応モデル
 */

import { query } from '../../config/database.js';
import { openDb, nowIso } from '../utils/db.js';

async function getDb() {
  return openDb();
}

// フォールバック用インメモリキャッシュ
const mockChannels = new Map();
const mockChannelMembers = new Map();

/**
 * sender_id の FOREIGN KEY 解決
 * users テーブルに存在しない送信者 (SYSTEM 自動通知など) は 'system' ユーザーへ寄せ、
 * chat_messages_sender_id_fkey 制約を満たす
 */
async function resolveSenderId(senderId) {
  if (!senderId) return senderId;
  try {
    const res = await query(
      `SELECT id FROM users WHERE id = $1 OR staff_code = $1 LIMIT 1`,
      [senderId]
    );
    if (res.rows[0]) return res.rows[0].id;
    const sys = await query(`SELECT id FROM users WHERE id = 'system' LIMIT 1`, []);
    return sys.rows[0] ? sys.rows[0].id : senderId;
  } catch (error) {
    console.warn('[ChatModel PG Warning] resolveSenderId fallback:', error.message);
    return senderId;
  }
}


export const chatModel = {
  /**
   * チャンネルIDの正規化
   * ★ 2026/11/9 v3.1.2 職員全体（公開）チャット撤廃
   *   全体チャンネルへのエイリアス変換（chat-all / all / chat_all）を廃止し、
   *   個人が作成したグループIDのみを受け付ける。
   * @param {string} channelId
   * @returns {string}
   */
  normalizeChannelId(channelId) {
    return channelId;
  },

  /**
   * チャンネルIDによる詳細取得（個人作成グループのみ。存在しなければ null）
   * @param {string} channelId
   */
  async findChannelById(channelId) {
    const rawId = channelId;
    const targetId = this.normalizeChannelId(channelId);

    if (!targetId) return null;

    if (mockChannels.has(targetId)) return mockChannels.get(targetId);

    try {
      const res = await query(`SELECT * FROM chat_channels WHERE id = $1 OR id = $2`, [targetId, rawId]);
      return res.rows[0] || null;
    } catch (error) {
      console.warn('[ChatModel] findChannelById fallback:', error.message);
      return null;
    }
  },

  /**
   * 特定ユーザーが参加・表示権限を持つグループ一覧の取得
   * ★ 職員全体チャンネルは撤廃済み。メンバーであるグループのみを返す。
   * @param {string} userId
   */
  async listChannelsForUser(userId = 'kyomu01') {
    if (!userId) return [];
    try {
      const res = await query(
        `SELECT c.*, cm.is_hidden, cm.joined_at
         FROM chat_channels c
         JOIN chat_channel_members cm ON c.id = cm.channel_id AND cm.user_id = $1
         WHERE cm.is_hidden IS NULL OR cm.is_hidden = 0
         ORDER BY c.created_at ASC, c.id ASC`,
        [userId]
      );
      return res.rows;
    } catch (error) {
      console.warn('[ChatModel PG Warning] listChannelsForUser fallback:', error.message);
    }

    return [];
  },

  /**
   * 新規チャットチャンネルの構築
   * @param {Object} channelData
   */
  /**
   * チャンネル（個人作成グループ）の新規作成
   * ★ 職員全体（PUBLIC）チャンネルは撤廃済み。既定タイプは GROUP のみ。
   */
  async createChannel(channelData) {
    const id = channelData.id || `chat_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const nowStr = nowIso();
    const newChannel = {
      id,
      name: channelData.name,
      type: channelData.type || 'GROUP',
      created_at: nowStr
    };

    mockChannels.set(id, newChannel);

    try {
      await query(
        `INSERT INTO chat_channels (id, name, type, created_at) VALUES ($1, $2, $3, $4)`,
        [newChannel.id, newChannel.name, newChannel.type, nowStr]
      );
    } catch (error) {
      console.warn('[ChatModel PG Warning] createChannel DB insert failed:', error.message);
    }

    if (channelData.memberIds && Array.isArray(channelData.memberIds)) {
      for (const mId of channelData.memberIds) {
        await this.addMember(id, mId);
      }
    }

    return newChannel;
  },

  /**
   * チャンネルへのメンバー追加・再表示処理 (PostgreSQL 互換 ON CONFLICT)
   * @param {string} channelId
   * @param {string} userId
   */
  async addMember(channelId, userId) {
    const targetId = this.normalizeChannelId(channelId);
    const nowStr = nowIso();
    const key = `${targetId}_${userId}`;
    const member = {
      channel_id: targetId,
      user_id: userId,
      is_hidden: 0,
      joined_at: nowStr
    };

    mockChannelMembers.set(key, member);

    try {
      const db = await getDb();
      await db.query(
        `INSERT INTO chat_channel_members (channel_id, user_id, is_hidden, joined_at)
         VALUES ($1, $2, 0, $3)
         ON CONFLICT (channel_id, user_id) DO UPDATE SET is_hidden = 0, joined_at = EXCLUDED.joined_at`,
        [targetId, userId, nowStr]
      );
    } catch (error) {
      console.warn('[ChatModel PG Warning] addMember DB failed:', error.message);
      console.warn('[ChatModel PG Warning] addMember DB failed:', error.message);
    }

    return member;
  },

  /**
   * チャット添付メタ行の削除 (実体は呼び出し側で removeStoredFile)
   * @param {string} id
   */
  async deleteAttachment(id) {
    try {
      const db = await getDb();
      const res = await db.run(`DELETE FROM chat_attachments WHERE id = ?`, [String(id)]);
      await db.close();
      return (res?.changes ?? 0) > 0;
    } catch (error) {
      console.warn('[ChatModel PG Warning] deleteAttachment failed:', error.message);
      return false;
    }
  },


  /**
   * チャット添付メタ行の作成 (実体は data/uploads、保持期限は chat_attachments.file_expires_at)
   * @param {Object} row
   */
  async createAttachment(row) {
    const db = await getDb();
    await db.run(
      `INSERT INTO chat_attachments (id, message_id, channel_id, original_name, stored_name, mime_type,
        extension, size_bytes, content_hash, ref_count, uploaded_by, file_expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.message_id,
        row.channel_id,
        row.original_name,
        row.stored_name,
        row.mime_type || 'application/octet-stream',
        row.extension || '',
        Number(row.size_bytes || 0),
        row.content_hash || null,
        Number(row.ref_count || 1),
        row.uploaded_by || null,
        row.file_expires_at || null,
        nowIso(),
      ]
    );
    await db.close();
    return this.findAttachment(row.id);
  },

  /**
   * チャット添付メタ行の取得
   * @param {string} id
   */
  async findAttachment(id) {
    try {
      const db = await getDb();
      const row = await db.get(`SELECT * FROM chat_attachments WHERE id = ?`, [String(id)]);
      await db.close();
      return row || null;
    } catch (error) {
      console.warn('[ChatModel PG Warning] findAttachment failed:', error.message);
      return null;
    }
  },

  /**
   * メッセージ一覧に対するチャット添付の一括取得 (履歴描画用)
   * @param {Array<string>} messageIds
   */
  async getAttachmentsForMessages(messageIds) {
    const ids = (messageIds || []).map((id) => String(id)).filter(Boolean);
    if (ids.length === 0) return [];
    try {
      const db = await getDb();
      const res = await db.query(
        `SELECT * FROM chat_attachments WHERE message_id = ANY(?) ORDER BY created_at ASC`,
        [ids]
      );
      await db.close();
      return res.rows || [];
    } catch (error) {
      console.warn('[ChatModel PG Warning] getAttachmentsForMessages failed:', error.message);
      return [];
    }
  },

  /**
   * メンバーの退出 (退出しても member 行は残す = 履歴の著者と参加証跡を守る)
   * @param {string} channelId
   * @param {string} userId
   */
  async leaveChannel(channelId, userId) {
    const targetId = this.normalizeChannelId(channelId);
    try {
      const db = await getDb();
      await db.query(
        `UPDATE chat_channel_members SET is_active = 0 WHERE channel_id = $1 AND user_id = $2`,
        [targetId, userId]
      );
      await db.close();
      return true;
    } catch (error) {
      console.warn('[ChatModel PG Warning] leaveChannel failed:', error.message);
      return false;
    }
  },

  /**
   * チャンネルのアーカイブ (is_active=false。誰もいなくなっても部屋と履歴は残す)
   * @param {string} channelId
   * @param {boolean} archived
   */
  async setChannelArchived(channelId, archived) {
    const targetId = this.normalizeChannelId(channelId);
    try {
      const db = await getDb();
      await db.query(
        `UPDATE chat_channels SET is_active = $1 WHERE id = $2`,
        [!archived, targetId]
      );
      await db.close();
      return true;
    } catch (error) {
      console.warn('[ChatModel PG Warning] setChannelArchived failed:', error.message);
      return false;
    }
  },


  /**
   * チャンネルメンバー一覧の取得
   * @param {string} channelId
   */
  async getMembers(channelId) {
    const targetId = this.normalizeChannelId(channelId);
    try {
      const res = await query(
        `SELECT cm.*, u.name as user_name, u.role, u.department, u.avatar_url
         FROM chat_channel_members cm
         JOIN users u ON cm.user_id = u.id
         WHERE cm.channel_id = $1 OR cm.channel_id = $2`,
        [targetId, channelId]
      );
      return res.rows || [];
    } catch (error) {
      return [];
    }
  },

  /**
   * 指定ユーザーの概要（name・avatar_url）取得。既読回执やアバター表示に使用する。
   * @param {string} userId
   */
  async getUserBrief(userId) {
    if (!userId) return null;
    try {
      const res = await query(
        `SELECT id, name, role, avatar_url FROM users WHERE id = $1 OR staff_code = $1`,
        [String(userId)]
      );
      if (res.rows[0]) {
        return {
          id: res.rows[0].id || String(userId),
          name: res.rows[0].name || String(userId),
          avatar_url: res.rows[0].avatar_url || null
        };
      }
    } catch (error) {
      console.warn('[ChatModel PG Warning] getUserBrief failed:', error.message);
    }
    const cached = mockUsers.get(userId);
    if (cached) return { id: userId, name: cached.name, avatar_url: cached.avatar_url || null };
    return { id: String(userId), name: String(userId), avatar_url: null };
  },

  /**
   * メッセージの送信・保存
   * @param {Object} messageData
   */
  async sendMessage(messageData) {
    const id = messageData.id || `msg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const channelId = this.normalizeChannelId(messageData.channel_id || messageData.channelId);
    const rawSenderId = messageData.sender_id || messageData.senderId || 'kyomu01';
    const senderId = await resolveSenderId(rawSenderId);
    const messageText = messageData.message || messageData.message_text || messageData.messageText || messageData.content || '';
    const nowStr = nowIso();

    let senderName = messageData.sender_name || messageData.senderName;
    let senderAvatar = messageData.sender_avatar || messageData.senderAvatar || null;
    try {
      await query(
        `INSERT INTO chat_messages (id, channel_id, sender_id, message, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, channelId, senderId, messageText, nowStr]
      );
      const userRes = await query(`SELECT name, avatar_url FROM users WHERE id = $1 OR staff_code = $2`, [senderId, senderId]);
      if (userRes.rows[0]) {
        if (!senderName || senderName === '教員' || senderName === '教務 主任') {
          if (userRes.rows[0].name) senderName = userRes.rows[0].name;
        }
        senderAvatar = userRes.rows[0].avatar_url || senderAvatar;
      }
    } catch (error) {
      console.warn('[ChatModel PG Warning] sendMessage DB insert failed:', error.message);
    }

    senderName = senderName || '教員';

    const msg = {
      id,
      channel_id: channelId,
      channelId: channelId,
      sender_id: senderId,
      senderId: senderId,
      sender_name: senderName,
      senderName: senderName,
      sender_avatar: senderAvatar || null,
      senderAvatar: senderAvatar || null,
      avatar_url: senderAvatar || null,
      message: messageText,
      message_text: messageText,
      text: messageText,
      created_at: nowStr,
      createdAt: nowStr
    };

    return msg;
  },

  /**
   * チャンネルのメッセージ履歴取得 (時系列昇順)
   * ※ 取り消済み (is_cancelled=1) の行は本文を一切返さない（通信に載せない）
   * @param {string} channelId
   * @param {number} limit
   */
  async getMessages(channelId, limit = 50) {
    const rawId = channelId;
    const targetId = this.normalizeChannelId(channelId);

    try {
      const res = await query(
        `SELECT m.id, m.channel_id, m.sender_id, 
                m.message,
                m.is_cancelled,
                m.cancelled_at,
                m.created_at,
                COALESCE(u.name, m.sender_id) as sender_name, u.role as sender_role, u.avatar_url as sender_avatar
         FROM chat_messages m
         LEFT JOIN users u ON m.sender_id = u.id OR m.sender_id = u.staff_code
         WHERE m.channel_id = $1 OR m.channel_id = $2
         ORDER BY m.created_at ASC
         LIMIT $3`,
        [targetId, rawId, limit]
      );
      const rows = res.rows;

      if (rows && rows.length > 0) {
        // JS側でフロントエンド互換の全命名規則プロパティをセット
        return rows.map(r => {
          const isCancelled = r.is_cancelled === 1 || r.is_cancelled === true;
          const decorated = {
            ...r,
            message_text: r.message,
            content: r.message,
            senderName: r.sender_name || r.sender_id || '教員',
            sender_name: r.sender_name || r.sender_id || '教員',
            senderId: r.sender_id,
            sender_id: r.sender_id,
            senderAvatar: r.sender_avatar || r.avatar_url || null,
            sender_avatar: r.sender_avatar || r.avatar_url || null,
            avatar_url: r.sender_avatar || r.avatar_url || null
          };

          // 取り消済み: 本文を除去し、取り消し状態のみ伝える（投稿時間は元の送信時刻のまま）
          if (isCancelled) {
            decorated.cancelled = true;
            decorated.is_cancelled = true;
            decorated.message = null;
            decorated.message_text = null;
            decorated.content = null;
            decorated.text = null;
            decorated.cancelledAt = r.cancelled_at || null;
          }

          return decorated;
        });
      }
    } catch (error) {
      console.warn('[ChatModel PG Warning] getMessages DB query failed:', error.message);
    }

    return [];
  },

  /**
   * メッセージの取り消し（送信者による取り消し）
   * ※ 行は削除せず is_cancelled フラグを立てる。既読ログと投稿時間はそのまま残す。
   * @param {string} messageId
   */
  async deleteMessage(messageId) {
    try {
      const db = await getDb();
      const res = await db.run(
        `UPDATE chat_messages SET is_cancelled = 1, cancelled_at = ? WHERE id = ?`,
        [nowIso(), messageId]
      );
      await db.close();
      return (res?.changes ?? 0) > 0;
    } catch (error) {
      console.warn('[ChatModel] deleteMessage (cancel) failed:', error.message);
      return false;
    }
  },

  /**
   * 取り消し状態のメッセージを物理削除する（運用整理用。取り消し処理では使わない）
   * @param {string} messageId
   */
  async purgeMessage(messageId) {
    try {
      const db = await getDb();
      await db.run(`DELETE FROM chat_message_reads WHERE message_id = ?`, [messageId]);
      await db.run(`DELETE FROM chat_messages WHERE id = ?`, [messageId]);
      await db.close();
      return true;
    } catch (error) {
      console.warn('[ChatModel] purgeMessage failed:', error.message);
      return false;
    }
  },

  /**
   * チャンネル内の既読ログ取得（誰がどのメッセージを読んだか）
   * @param {string} channelId
   */
  async getChannelReads(channelId) {
    const targetId = this.normalizeChannelId(channelId);
    try {
      const db = await getDb();
      const rows = await db.all(
        `SELECT message_id, user_id, read_at FROM chat_message_reads WHERE channel_id = ?`,
        [targetId]
      );
      await db.close();
      return rows || [];
    } catch (error) {
      console.warn('[ChatModel] getChannelReads fallback:', error.message);
      return [];
    }
  },

  /**
   * メッセージ既読の記録（チャンネル閲覧時、指定メッセージまでを既読扱いにする）
   * @param {string} channelId
   * @param {string} userId
   * @param {string|null} uptoMessageId 既読位置となるメッセージID (省略時はチャンネル内全メッセージ)
   */
  async markChannelRead(channelId, userId, uptoMessageId = null) {
    const targetId = this.normalizeChannelId(channelId);
    if (!userId) return false;

    try {
      const db = await getDb();
      let uptoDate = null;
      if (uptoMessageId) {
        const ref = await db.get(`SELECT created_at FROM chat_messages WHERE id = ?`, [uptoMessageId]);
        uptoDate = ref ? ref.created_at : null;
      }

      // 自分の送信メッセージは既読扱いの対象外（未読者リストに自分を含めない）
      const messages = await db.all(
        `SELECT id, created_at FROM chat_messages
         WHERE (channel_id = ? OR channel_id = ?) AND sender_id <> ?
         ORDER BY created_at ASC`,
        [targetId, channelId, userId]
      );

      const nowStr = nowIso();   // JST 壁時計（UTC 壁時計だと JST 0時以降に1日ずれる）
      let recorded = 0;
      for (const m of messages) {
        if (uptoDate && m.created_at > uptoDate) continue;
        await db.run(
          `INSERT INTO chat_message_reads (channel_id, message_id, user_id, read_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (channel_id, message_id, user_id) DO NOTHING`,
          [targetId, m.id, userId, nowStr]
        );
        recorded += 1;
      }
      await db.close();
      return recorded;
    } catch (error) {
      console.warn('[ChatModel] markChannelRead failed:', error.message);
      return 0;
    }
  },

  /**
   * 特定ユーザーの未読メッセージ件数（未読バッジ用）
   * @param {string} channelId
   * @param {string} userId
   */
  async countUnreadForUser(channelId, userId) {
    const targetId = this.normalizeChannelId(channelId);
    if (!userId) return 0;
    try {
      const db = await getDb();
      const row = await db.get(
        `SELECT COUNT(m.id) AS cnt
         FROM chat_messages m
         WHERE (m.channel_id = ? OR m.channel_id = ?)
           AND m.sender_id <> ?
           AND NOT EXISTS (
             SELECT 1 FROM chat_message_reads r
             WHERE r.channel_id = ? AND r.message_id = m.id AND r.user_id = ?
           )`,
        [targetId, channelId, userId, targetId, userId]
      );
      await db.close();
      return row ? parseInt(row.cnt, 10) : 0;
    } catch (error) {
      console.warn('[ChatModel] countUnreadForUser fallback:', error.message);
      return 0;
    }
  },

  /**
   * チャンネルメンバー全員の未読件数（新着直後の未読バッヂ絶対値を一括算出）
   * countUnreadForUser と同一定義（自分の送信メッセージは未読に含めない）を1クエリで返す。
   * 新着配信（REST・Socket）と既読/取り消し配信が同一の「絶対値 unreadCount」契約を使うため、
   * クライアント側のローカル +1（非冪等）が不要になる。
   * @param {string} channelId
   * @returns {Promise<Array<{userId:string, unreadCount:number}>>}
   */
  async countUnreadsForMembers(channelId) {
    const targetId = this.normalizeChannelId(channelId);
    try {
      const db = await getDb();
      const rows = await db.all(
        `SELECT cm.user_id,
                (SELECT COUNT(m.id)
                   FROM chat_messages m
                  WHERE (m.channel_id = ? OR m.channel_id = ?)
                    AND m.sender_id <> cm.user_id
                    AND NOT EXISTS (
                      SELECT 1 FROM chat_message_reads r
                      WHERE r.channel_id = ? AND r.message_id = m.id AND r.user_id = cm.user_id
                    )) AS unread
         FROM chat_channel_members cm
        WHERE cm.channel_id = ? AND COALESCE(cm.is_active, 1) = 1`,
        [targetId, channelId, targetId, targetId]
      );
      await db.close();
      return (rows || []).map((r) => ({
        userId: String(r.user_id),
        unreadCount: parseInt(r.unread, 10) || 0
      }));
    } catch (error) {
      console.warn('[ChatModel] countUnreadsForMembers fallback:', error.message);
      return [];
    }
  },

  /**
   * メッセージ詳細取得（取り消し時の所有者検証用）
   * @param {string} messageId
   */
  async findMessageById(messageId) {
    try {
      const db = await getDb();
      const row = await db.get(
        `SELECT m.*, COALESCE(u.name, m.sender_id) AS sender_name
         FROM chat_messages m
         LEFT JOIN users u ON m.sender_id = u.id OR m.sender_id = u.staff_code
         WHERE m.id = ?`,
        [messageId]
      );
      await db.close();
      return row || null;
    } catch (error) {
      console.warn('[ChatModel] findMessageById fallback:', error.message);
      return null;
    }
  },

  /**
   * チャンネルの削除（参加者・メッセージ・既読ログは ON DELETE CASCADE で同時に削除）
   * @param {string} channelId
   * @returns {Promise<boolean>} 削除成功時 true
   */
  async deleteChannel(channelId) {
    const targetId = this.normalizeChannelId(channelId);

    // in-memory キャッシュも併せて除去（削除後のフェッチで幽霊チャンネルが返るのを防ぐ）
    mockChannels.delete(targetId);
    for (const key of Array.from(mockChannelMembers.keys())) {
      if (key.startsWith(`${targetId}_`)) mockChannelMembers.delete(key);
    }

    try {
      const db = await getDb();
      const res = await db.run(`DELETE FROM chat_channels WHERE id = ?`, [targetId]);
      await db.close();
      return (res?.changes ?? 0) > 0;
    } catch (error) {
      console.warn('[ChatModel] deleteChannel failed:', error.message);
      return false;
    }
  },

  /**
   * エイリアスメソッド群
   */
  async getUserChannels(userId) {
    return this.listChannelsForUser(userId);
  },

  async getChannelMessages(channelId, limit = 50) {
    return this.getMessages(channelId, limit);
  },

  async createMessage(msgData) {
    return this.sendMessage(msgData);
  },

  /**
   * チャンネル非表示・非アクティブトグル
   */
  async toggleHideChannel(channelId, userId, isHidden) {
    const targetId = this.normalizeChannelId(channelId);
    try {
      await query(
        `UPDATE chat_channel_members SET is_hidden = $1 WHERE channel_id = $2 AND user_id = $3`,
        [isHidden ? 1 : 0, targetId, userId]
      );
    } catch (error) {
      // 無視
    }
  }
};

// --- named import 用のエクスポート ---
export const {
  findChannelById,
  listChannelsForUser,
  getUserChannels,
  createChannel,
  addMember,
  getMembers,
  sendMessage,
  createMessage,
  getMessages,
  getChannelMessages,
  toggleHideChannel,
  deleteMessage,
  purgeMessage,
  findMessageById,
  getChannelReads,
  markChannelRead,
  countUnreadForUser,
  countUnreadsForMembers
} = chatModel;

export default chatModel;
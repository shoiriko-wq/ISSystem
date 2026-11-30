/**
 * ISSystem 職員室向け簡易承認カード Data Access Model
 * カード本体・対象メンバー・選択肢・回答レコード・専用チャット紐づけ
 */

import { query, withTransaction } from '../../config/database.js';
import { nowIso } from '../utils/db.js';

/** 4つのカード種別（UI のカード選択とサーバーのホワイトリストは同じ語） */
export const CARD_TYPES = ['APPROVAL', 'ACKNOWLEDGE', 'ATTENDANCE', 'SURVEY'];

/** 意思表示ボタンの語（SURVEY は choice を持たない = NULL 可） */
export const CARD_CHOICES = {
  APPROVAL: ['APPROVE', 'RETURN'],
  ACKNOWLEDGE: ['ACKNOWLEDGE'],
  ATTENDANCE: ['ATTEND', 'ABSENT'],
  SURVEY: [],
};

/** 回答レコードの一意制約違反 (card_id, user_id) を検出する */
function isUniqueViolation(err) {
  return err?.code === '23505' || /UNIQUE|duplicate key/i.test(err?.message || '');
}

function newId(prefix) {
  return `${prefix}${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
}

export const simpleCardModel = {
  /**
   * カードの新規作成（本体・対象メンバー・選択肢を1トランザクションで書き込む）
   * @param {Object} cardData - { card_type, title, body, creator_id, target_all, due_at, targetUserIds, options }
   * @returns {Promise<Object>} 作成されたカード行
   */
  async createCard(cardData) {
    const id = newId('cd_');
    const nowStr = nowIso();
    const targetAll = cardData.target_all === true;
    const dueAt = cardData.due_at || null;

    return withTransaction(async (client) => {
      // トランザクションの client は生の pg クライアントなので $? は使えない（$n で渡す）
      const inserted = await client.query(
        `INSERT INTO simple_cards (id, card_type, title, body, creator_id, target_all, due_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [id, cardData.card_type, cardData.title, cardData.body, cardData.creator_id, targetAll, dueAt, nowStr, nowStr]
      );
      const card = inserted.rows[0];

      // 対象メンバー（target_all=true のカードは members 行を持たない。service が全員対象として扱う）
      const targetIds = Array.from(new Set((cardData.targetUserIds || []).map(String)));
      for (const uid of targetIds) {
        await client.query(
          `INSERT INTO simple_card_targets (card_id, user_id, created_at) VALUES ($1, $2, $3)
           ON CONFLICT (card_id, user_id) DO NOTHING`,
          [id, uid, nowStr]
        );
      }

      const options = cardData.options || [];
      for (let i = 0; i < options.length; i += 1) {
        await client.query(
          `INSERT INTO simple_card_options (id, card_id, label, position) VALUES ($1, $2, $3, $4)`,
          [newId('co_'), id, String(options[i]).trim(), i]
        );
      }

      return card;
    });
  },

  /**
   * カード1件の詳細取得
   * @param {string} cardId
   */
  async findCardById(cardId) {
    const res = await query(`SELECT * FROM simple_cards WHERE id = ? LIMIT 1`, [cardId]);
    return res.rows[0] || null;
  },
  /**
   * 自分に関係するカード一覧（起案者・対象者）＋自分の回答状態と集計・処理済みマークを付加する
   * ★ 既定は自分が処理済みとしてマークしたカードを除外する（一覧・件数・ダッシュボードの3件数から見えるようにする）。
   * @param {string} userId
   * @param {Object} [opts]
   * @param {boolean} [opts.includeDismissed] - true の時だけ処理済み行も含める（UI の「処理済み」フィルタ）
   */
  async listCardsForUser(userId, opts = {}) {
    const includeDismissed = opts.includeDismissed === true;
    // WHERE の OR 群は括弧で括る（AND NOT EXISTS が target_all 条件だけに掛かる形を作らない）
    const dismissFilter = includeDismissed
      ? ''
      : ' AND NOT EXISTS (SELECT 1 FROM simple_card_dismissals d WHERE d.card_id = c.id AND d.user_id = ?)';
    const res = await query(
      `SELECT c.*, u.name AS creator_name, u.avatar_url AS creator_avatar,
              (SELECT r.choice FROM simple_card_responses r WHERE r.card_id = c.id AND r.user_id = ?) AS my_choice,
              (SELECT r.comment FROM simple_card_responses r WHERE r.card_id = c.id AND r.user_id = ?) AS my_comment,
              (SELECT r.option_id FROM simple_card_responses r WHERE r.card_id = c.id AND r.user_id = ?) AS my_option_id,
              (SELECT r.responded_at FROM simple_card_responses r WHERE r.card_id = c.id AND r.user_id = ?) AS my_responded_at,
              (SELECT COUNT(*) FROM simple_card_responses r WHERE r.card_id = c.id) AS response_count,
              (SELECT COUNT(*) FROM simple_card_options l WHERE l.card_id = c.id) AS option_count,
              (SELECT d.dismissed_at FROM simple_card_dismissals d WHERE d.card_id = c.id AND d.user_id = ?) AS my_dismissed_at
       FROM simple_cards c
       JOIN users u ON c.creator_id = u.id
       WHERE (c.creator_id = ?
          OR c.target_all = true
          OR EXISTS (SELECT 1 FROM simple_card_targets t WHERE t.card_id = c.id AND t.user_id = ?))
       ${dismissFilter}
       ORDER BY c.created_at DESC, c.id DESC`,
      includeDismissed
        ? [userId, userId, userId, userId, userId, userId, userId]
        : [userId, userId, userId, userId, userId, userId, userId, userId]
    );
    return res.rows;
  },

  /**
   * 自分の処理済みマーク検索（無い時は null）
   * @param {string} cardId
   * @param {string} userId
   */
  async findDismissal(cardId, userId) {
    const res = await query(
      `SELECT * FROM simple_card_dismissals WHERE card_id = ? AND user_id = ? LIMIT 1`,
      [cardId, userId]
    );
    return res.rows[0] || null;
  },

  /**
   * 処理済みマークの確定（UNIQUE(card_id, user_id) が同じ人の重複を DB で防ぐ＝ON CONFLICT DO NOTHING で冪等）
   * @param {string} cardId
   * @param {string} userId
   * @returns {Promise<Object|null>} 新增行（既存だった時は null）
   */
  async insertDismissal(cardId, userId) {
    const res = await query(
      `INSERT INTO simple_card_dismissals (id, card_id, user_id, dismissed_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (card_id, user_id) DO NOTHING
       RETURNING *`,
      [newId('dm_'), cardId, userId, nowIso()]
    );
    return res.rows[0] || null;
  },

  /**
   * 処理済みマークの取り消し（一覧へ戻す）。行が無かった時は null
   * @param {string} cardId
   * @param {string} userId
   */
  async deleteDismissal(cardId, userId) {
    const res = await query(
      `DELETE FROM simple_card_dismissals WHERE card_id = ? AND user_id = ? RETURNING *`,
      [cardId, userId]
    );
    return res.rows[0] || null;
  },

  /**
   * 自分の処理済みカード id 名簿（UI の「処理済み」フィルタ・テストの後片付け用）
   * @param {string} userId
   */
  async listDismissedCardIds(userId) {
    const res = await query(
      `SELECT card_id FROM simple_card_dismissals WHERE user_id = ? ORDER BY dismissed_at DESC`,
      [userId]
    );
    return res.rows.map((r) => r.card_id);
  },

  /**
   * 対象メンバーの名簿（target_all の場合は在籍中の全教職員）
   * @param {Object} card - simple_cards の行
   */
  async listTargetUsers(card) {
    if (card.target_all) {
      const res = await query(
        `SELECT id, name, role, avatar_url FROM users WHERE is_active = true ORDER BY id`,
        []
      );
      return res.rows;
    }
    const res = await query(
      `SELECT u.id, u.name, u.role, u.avatar_url
       FROM simple_card_targets t JOIN users u ON t.user_id = u.id
       WHERE t.card_id = ? ORDER BY u.id`,
      [card.id]
    );
    return res.rows;
  },

  /**
   * アンケートの選択肢（0件 = 記述式アンケート）
   * @param {string} cardId
   */
  async listOptions(cardId) {
    const res = await query(
      `SELECT * FROM simple_card_options WHERE card_id = ? ORDER BY position ASC`,
      [cardId]
    );
    return res.rows;
  },

  /**
   * 回答レコード一覧（氏名・アバター・選択ラベルを付加。回答結果と一言コメントを横並びで返す）
   * @param {string} cardId
   */
  async listResponses(cardId) {
    const res = await query(
      `SELECT r.*, u.name AS user_name, u.avatar_url AS user_avatar, o.label AS option_label
       FROM simple_card_responses r
       JOIN users u ON r.user_id = u.id
       LEFT JOIN simple_card_options o ON r.option_id = o.id
       WHERE r.card_id = ?
       ORDER BY r.responded_at ASC, r.id ASC`,
      [cardId]
    );
    return res.rows;
  },

  /**
   * 自分の回答レコード取得（未回答なら null）
   * @param {string} cardId
   * @param {string} userId
   */
  async findResponse(cardId, userId) {
    const res = await query(
      `SELECT r.*, u.name AS user_name, u.avatar_url AS user_avatar, o.label AS option_label
       FROM simple_card_responses r
       JOIN users u ON r.user_id = u.id
       LEFT JOIN simple_card_options o ON r.option_id = o.id
       WHERE r.card_id = ? AND r.user_id = ? LIMIT 1`,
      [cardId, userId]
    );
    return res.rows[0] || null;
  },

  /**
   * 回答レコードの確定 INSERT（UNIQUE(card_id, user_id) が二回答を DB で防ぐ）
   * @param {Object} data - { card_id, user_id, choice, option_id, comment }
   * @returns {Promise<Object>} 登録した回答行
   */
  async insertResponse(data) {
    const id = newId('cr_');
    const nowStr = nowIso();
    const res = await query(
      `INSERT INTO simple_card_responses (id, card_id, user_id, choice, option_id, comment, responded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       RETURNING *`,
      [id, data.card_id, data.user_id, data.choice ?? null, data.option_id ?? null, data.comment ?? '', nowStr]
    );
    return res.rows[0];
  },

  /**
   * 未回答者名簿（対象メンバーから回答者を引く。閲覧権限の判定は service が行う）
   * @param {Object} card
   */
  async listUnansweredUsers(card) {
    const targets = await this.listTargetUsers(card);
    const answered = await query(
      `SELECT user_id FROM simple_card_responses WHERE card_id = ?`,
      [card.id]
    );
    const answeredSet = new Set(answered.rows.map((r) => String(r.user_id)));
    return targets.filter((t) => !answeredSet.has(String(t.id)));
  },

  /**
   * 専用チャットスレッドの惰性作成後にカードへ紐づけを刻む（冪等）
   * @param {string} cardId
   * @param {string} channelId
   */
  async setChatChannel(cardId, channelId) {
    const nowStr = nowIso();
    const res = await query(
      `UPDATE simple_cards
       SET chat_channel_id = ?, chat_opened_at = COALESCE(chat_opened_at, ?), updated_at = ?
       WHERE id = ?
       RETURNING *`,
      [channelId, nowStr, nowStr, cardId]
    );
    // chat_channels 側にもカード id を刻む（部屋からカードを逆参照して冒頭固定表示する）
    await query(`UPDATE chat_channels SET card_id = ? WHERE id = ?`, [cardId, channelId]);
    return res.rows[0] || null;
  },

  /**
   * チャット部屋からカードを逆参照する（専用チャットの冒頭固定表示用）
   * @param {string} channelId
   */
  async findCardByChannelId(channelId) {
    const res = await query(
      `SELECT c.* FROM simple_cards c JOIN chat_channels ch ON ch.card_id = c.id
       WHERE ch.id = ? LIMIT 1`,
      [channelId]
    );
    return res.rows[0] || null;
  },

  /**
   * 在籍中の全教職員 id（target_all のカードの配信先・専用チャットメンバーに使う）
   */
  async listActiveUserIds() {
    const res = await query(`SELECT id FROM users WHERE is_active = true ORDER BY id`, []);
    return res.rows.map((r) => r.id);
  },

  isUniqueViolation,
};

export default simpleCardModel;


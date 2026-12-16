/**
 * ISSystem 職員室向け簡易承認カード Service
 * 4種のカード作成・回答確定（一言コメント付帯）・未回答者一覧・専用チャットの惰性作成
 */

import simpleCardModel, { CARD_TYPES, CARD_CHOICES } from '../models/simplecard.model.js';
import chatModel from '../models/chat.model.js';
import auditModel from '../models/audit.model.js';
import { ApiError } from '../middlewares/error.middleware.js';
import { nowIso } from '../utils/db.js';

/** 選択ラベル・一言コメントの上限（短文メモとして運用する） */
const MAX_OPTIONS = 20;
const MAX_COMMENT = 200;
const MAX_LABEL = 60;

/**
 * 回答期限を JST 壁時計 'YYYY-MM-DD HH:MM:SS' へ正規化する。
 * ※ TIMESTAMP 型はタイムゾーンを持たないため、保存は JST 壁時計で行う（§13 の既定と同じ）。
 * @param {string|null} input - datetime-local の 'YYYY-MM-DDTHH:MM' または ISO 文字列
 */
function normalizeDueAt(input) {
  if (input === null || input === undefined || input === '') return null;
  const raw = String(input).trim();
  const naive = raw.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?$/);
  if (naive) {
    const value = `${naive[1]} ${naive[2]}${naive[3] ? naive[3] : ':00'}`;
    if (value <= nowIso()) {
      throw new ApiError(400, '回答期限は現在時刻より後に設定してください。');
    }
    return value;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new ApiError(400, '回答期限の形式が正しくありません。');
  }
  const jst = parsed.toLocaleString('sv-SE', { timeZone: 'Asia/Tokyo' }).replace('T', ' ').substring(0, 19);
  if (jst <= nowIso()) {
    throw new ApiError(400, '回答期限は現在時刻より後に設定してください。');
  }
  return jst;
}

/** 専用チャットの部屋名（カード種別を表す接頭辞） */
const CHAT_NAME_PREFIX = {
  APPROVAL: '【承認】',
  ACKNOWLEDGE: '【了解】',
  ATTENDANCE: '【出欠】',
  SURVEY: '【アンケート】',
};

/** カードの受付状況（期限経過後は回答不可＝受付終了） */
function toJstWall(value) {
  if (!value) return null;
  if (typeof value === 'string') return value.replace('T', ' ').substring(0, 19);
  return new Date(value).toLocaleString('sv-SE', { timeZone: 'Asia/Tokyo' }).replace('T', ' ').substring(0, 19);
}

function acceptState(card) {
  if (card.closed_at) return 'CLOSED';
  const due = toJstWall(card.due_at);
  if (due && due <= nowIso()) return 'EXPIRED';
  return 'OPEN';
}

export const simpleCardService = {
  /**
   * カードの新規作成（この時点でチャットグループは作らない＝専用スレッドは「チャットを開く」操作で惰性作成する）
   * @param {Object} cardData - { card_type, title, body, targetUserIds, target_all, due_at, options }
   * @param {Object} user - { id, name, role }
   */
  async createCard(cardData, user) {
    const cardType = String(cardData.card_type || '').toUpperCase();
    if (!CARD_TYPES.includes(cardType)) {
      throw new ApiError(400, 'カード種別が不正です（APPROVAL / ACKNOWLEDGE / ATTENDANCE / SURVEY のいずれか）。');
    }

    const title = String(cardData.title || '').trim();
    const body = String(cardData.body || '').trim();
    if (!title || !body) {
      throw new ApiError(400, 'タイトルと本文は必須です。');
    }
    if (title.length > 200) throw new ApiError(400, 'タイトルは200文字以内で入力してください。');

    const targetAll = cardData.target_all === true;
    const rawTargetIds = Array.isArray(cardData.targetUserIds) ? cardData.targetUserIds.map(String) : [];
    const targetIds = targetAll ? [] : Array.from(new Set(rawTargetIds));
    if (!targetAll && targetIds.length === 0) {
      throw new ApiError(400, '送信対象メンバーを1名以上選択するか、全員対象（target_all）を設定してください。');
    }

    // 対象メンバーは在籍中の教職員のみ（未登録 ID は 400）
    const activeIds = new Set(await simpleCardModel.listActiveUserIds());
    for (const uid of targetIds) {
      if (!activeIds.has(uid)) {
        throw new ApiError(400, `送信対象に未登録・退職の教職員 (${uid}) が含まれています。`);
      }
    }

    // 選択肢はアンケートのみ。0個のまま作成すると記述式アンケートとして機能する
    const rawOptions = Array.isArray(cardData.options) ? cardData.options : [];
    if (rawOptions.length > 0 && cardType !== 'SURVEY') {
      throw new ApiError(400, '選択肢を設定できるのはアンケートカードだけです。');
    }
    if (rawOptions.length > MAX_OPTIONS) {
      throw new ApiError(400, `選択肢は${MAX_OPTIONS}個までです。`);
    }
    const options = rawOptions.map((o) => String(o ?? '').trim());
    if (options.some((o) => o === '')) {
      throw new ApiError(400, '選択肢のラベルが空欄です。');
    }
    if (options.some((o) => o.length > MAX_LABEL)) {
      throw new ApiError(400, `選択肢のラベルは${MAX_LABEL}文字以内で入力してください。`);
    }
    if (new Set(options).size !== options.length) {
      throw new ApiError(400, '選択肢のラベルが重複しています。');
    }

    const dueAt = normalizeDueAt(cardData.due_at ?? null);

    const card = await simpleCardModel.createCard({
      card_type: cardType,
      title,
      body,
      creator_id: user.id,
      target_all: targetAll,
      due_at: dueAt,
      targetUserIds: targetIds,
      options,
    });

    try {
      await auditModel.logAction({
        userId: user.id,
        userName: user.name,
        action: 'CREATE_SIMPLE_CARD',
        targetEntity: 'SIMPLE_CARD',
        targetId: card.id,
        changesJson: JSON.stringify({
          card_type: cardType,
          title,
          target_all: targetAll,
          target_count: targetAll ? activeIds.size : targetIds.length,
          option_count: options.length,
          due_at: dueAt,
        }),
      });
    } catch (err) {}

    const detail = await this.getCardDetail(card.id, user);
    // 配信先（target_all の場合は在籍中の全教職員）をコントローラのリアルタイム通知に渡す
    detail.target_ids = targetAll ? await simpleCardModel.listActiveUserIds() : targetIds;
    return detail;
  },

  /**
   * 自分に関係するカード一覧（起案者・対象者）をUI向けに装飾する
   * ★ 既定は自分が処理済みマークしたカードを除外する（一覧・件数・ダッシュボードの3件数から見えない＝§16）。
   *   UI の「処理済み」フィルタは `includeDismissed=true` で読む（`dismissed_at` 付きで返す）
   * @param {string} userId
   * @param {Object} [opts]
   * @param {boolean} [opts.includeDismissed]
   */
  async listCards(userId, opts = {}) {
    const rows = await simpleCardModel.listCardsForUser(userId, {
      includeDismissed: opts.includeDismissed === true,
    });
    const cards = [];
    for (const row of rows) {
      const targets = await simpleCardModel.listTargetUsers(row);
      const myResponse = row.my_responded_at
        ? {
            choice: row.my_choice,
            comment: row.my_comment,
            option_id: row.my_option_id,
            responded_at: row.my_responded_at,
          }
        : null;
      cards.push({
        ...row,
        is_creator: String(row.creator_id) === String(userId),
        target_count: targets.length,
        response_count: Number(row.response_count) || 0,
        unanswered_count: targets.length - (Number(row.response_count) || 0),
        my_response: myResponse,
        accept_state: acceptState(row),
        can_respond:
          targets.some((t) => String(t.id) === String(userId)) && acceptState(row) === 'OPEN' && !myResponse,
        chat_opened: Boolean(row.chat_channel_id),
        options: row.card_type === 'SURVEY' ? await simpleCardModel.listOptions(row.id) : [],
        is_descriptive_survey: row.card_type === 'SURVEY' && Number(row.option_count) === 0,
        is_dismissed: Boolean(row.my_dismissed_at),
        dismissed_at: row.my_dismissed_at || null,
      });
    }
    return cards;
  },

  /**
   * カード1件の詳細（回答一覧・自分の回答・専用チャット状態）
   * @param {string} cardId
   * @param {Object} user - { id, name }
   */
  async getCardDetail(cardId, user) {
    const card = await simpleCardModel.findCardById(cardId);
    if (!card) {
      throw new ApiError(404, '指定された簡易承認カードが見つかりません。');
    }

    const targets = await simpleCardModel.listTargetUsers(card);
    const isCreator = String(card.creator_id) === String(user.id);
    const isTarget = targets.some((t) => String(t.id) === String(user.id));
    if (!isCreator && !isTarget) {
      throw new ApiError(403, 'このカードの起案者・対象メンバーではないため、閲覧権限がありません。');
    }

    const responses = await simpleCardModel.listResponses(cardId);
    const options = card.card_type === 'SURVEY' ? await simpleCardModel.listOptions(cardId) : [];
    const myResponse = responses.find((r) => String(r.user_id) === String(user.id)) || null;
    const myDismissal = await simpleCardModel.findDismissal(cardId, user.id);
    const iCanRespond = isTarget && acceptState(card) === 'OPEN' && !myResponse;

    return {
      ...card,
      is_creator: isCreator,
      can_respond: iCanRespond,
      accept_state: acceptState(card),
      // 処理済み（一覧からの個人dismissal）。自分の回答が確定したか受付終了した者だけが付けられる
      is_dismissed: Boolean(myDismissal),
      dismissed_at: myDismissal ? myDismissal.dismissed_at : null,
      // 起案者は常時、対象メンバーは回答確定後・受付終了後だけ処理済みマークを付けられる
      can_dismiss: !myDismissal && (isCreator || !iCanRespond),
      target_count: targets.length,
      response_count: responses.length,
      unanswered_count: targets.length - responses.length,
      my_response: myResponse,
      chat_opened: Boolean(card.chat_channel_id),
      options,
      is_descriptive_survey: card.card_type === 'SURVEY' && options.length === 0,
      allowed_choices: CARD_CHOICES[card.card_type],
      // 既定: 起案者だけ全員の回答を見られる。対象メンバー（回答者）は自分の行だけ（他人の回答内容は隠し、件数は見せる）
      responses: isCreator ? responses : (myResponse ? [myResponse] : []),
      responses_hidden_count: isCreator ? 0 : responses.length - (myResponse ? 1 : 0),
    };
  },

  /**
   * 回答の確定（1回きり。修正・取り消し API は意図的非実装＝§16）
   * @param {string} cardId
   * @param {Object} user - { id, name }
   * @param {Object} payload - { choice, optionId, comment }
   */
  async respond(cardId, user, payload) {
    const card = await simpleCardModel.findCardById(cardId);
    if (!card) {
      throw new ApiError(404, '指定された簡易承認カードが見つかりません。');
    }

    const targets = await simpleCardModel.listTargetUsers(card);
    const isTarget = targets.some((t) => String(t.id) === String(user.id));
    if (!isTarget) {
      throw new ApiError(403, 'このカードの送信対象メンバーではないため、回答できません。');
    }

    if (acceptState(card) !== 'OPEN') {
      throw new ApiError(409, '回答期限を経過したため受付終了しました。専用チャットでの連絡または起案者による再起案で運用してください。');
    }

    const existing = await simpleCardModel.findResponse(cardId, user.id);
    if (existing) {
      throw new ApiError(409, '回答は1回きりの確定です。修正・取り消しはできません。');
    }

    const comment = String(payload?.comment ?? '').trim();
    if (comment.length > MAX_COMMENT) {
      throw new ApiError(400, `一言コメントは${MAX_COMMENT}文字以内で入力してください。`);
    }

    let choice = null;
    let optionId = null;

    if (card.card_type === 'SURVEY') {
      const options = await simpleCardModel.listOptions(cardId);
      const rawOption = payload?.optionId ?? payload?.option_id;
      if (rawOption !== null && rawOption !== undefined && rawOption !== '') {
        const matched = options.find((o) => String(o.id) === String(rawOption));
        if (!matched) {
          throw new ApiError(400, '選択された選択肢がこのカードに存在しません。');
        }
        optionId = matched.id;
      }
      // 選択肢も未選択かつコメントも空欄（空白のみ）の空送信は防ぐ
      if (!optionId && comment === '') {
        throw new ApiError(400, '選択肢を選ぶか、一言コメントを入力してください。');
      }
    } else {
      choice = String(payload?.choice ?? '').toUpperCase();
      if (!CARD_CHOICES[card.card_type].includes(choice)) {
        throw new ApiError(400, '意思表示のボタン値が不正です。');
      }
    }

    let inserted;
    try {
      inserted = await simpleCardModel.insertResponse({
        card_id: cardId,
        user_id: user.id,
        choice,
        option_id: optionId,
        comment,
      });
    } catch (err) {
      if (simpleCardModel.isUniqueViolation(err)) {
        throw new ApiError(409, 'このカードへの回答は既に確定済みです。修正・取り消しはできません。');
      }
      throw err;
    }

    const optionLabel = inserted.option_id
      ? (await simpleCardModel.listOptions(cardId).then((o) => o.find((x) => String(x.id) === String(inserted.option_id))?.label ?? null))
      : null;

    try {
      await auditModel.logAction({
        userId: user.id,
        userName: user.name,
        action: 'RESPOND_SIMPLE_CARD',
        targetEntity: 'SIMPLE_CARD',
        targetId: cardId,
        changesJson: JSON.stringify({
          choice: inserted.choice,
          option_id: inserted.option_id,
          comment: inserted.comment,
        }),
      });
    } catch (err) {}

    const allResponses = await simpleCardModel.listResponses(cardId);
    return {
      card,
      response: { ...inserted, user_name: user.name, option_label: optionLabel },
      response_count: allResponses.length,
      target_count: targets.length,
      unanswered_count: targets.length - allResponses.length,
    };
  },

  /**
   * 処理済みマークの確定（自分用の「一覧から見えないようにする」マーク。カード本体・回答・チャットは消さない）
   * ★ 起案者・対象メンバーのみ。未回答で受付中（can_respond）の者は 409（回答してから処理済み）
   * ★ 冪等（既存行は変えない）。新規 201、既知 200 `reused:true`
   * @param {string} cardId
   * @param {Object} user - { id, name }
   */
  async dismissCard(cardId, user) {
    const card = await simpleCardModel.findCardById(cardId);
    if (!card) {
      throw new ApiError(404, '指定された簡易承認カードが見つかりません。');
    }

    const targets = await simpleCardModel.listTargetUsers(card);
    const isCreator = String(card.creator_id) === String(user.id);
    const isTarget = targets.some((t) => String(t.id) === String(user.id));
    if (!isCreator && !isTarget) {
      throw new ApiError(403, 'このカードの起案者・対象メンバーではないため、処理済みマークを付けられません。');
    }

    const myResponse = await simpleCardModel.findResponse(cardId, user.id);
    // 起案者は回答しないので常時処理済みできる。対象メンバーは自分の回答確定後・受付終了後だけ（未回答で受付中は 409）
    if (!isCreator && acceptState(card) === 'OPEN' && !myResponse) {
      throw new ApiError(409, '未回答のカードは処理済みできません。回答を送ってから処理済みとして一覧から隠してください。');
    }

    const existing = await simpleCardModel.findDismissal(cardId, user.id);
    if (existing) {
      return { card, dismissed: true, reused: true, dismissed_at: existing.dismissed_at };
    }

    const row = await simpleCardModel.insertDismissal(cardId, user.id);

    try {
      await auditModel.logAction({
        userId: user.id,
        userName: user.name,
        action: 'DISMISS_SIMPLE_CARD',
        targetEntity: 'SIMPLE_CARD',
        targetId: cardId,
        changesJson: JSON.stringify({
          dismissed: true,
          my_response: myResponse ? (myResponse.choice ?? myResponse.option_id ?? 'comment') : null,
          accept_state: acceptState(card),
        }),
      });
    } catch (err) {}

    return { card, dismissed: true, reused: false, dismissed_at: row ? row.dismissed_at : nowIso() };
  },

  /**
   * 処理済みマークの取り消し（一覧へ戻す）。マークが無かった時は 404
   * @param {string} cardId
   * @param {Object} user - { id, name }
   */
  async undismissCard(cardId, user) {
    const card = await simpleCardModel.findCardById(cardId);
    if (!card) {
      throw new ApiError(404, '指定された簡易承認カードが見つかりません。');
    }

    const targets = await simpleCardModel.listTargetUsers(card);
    const isCreator = String(card.creator_id) === String(user.id);
    const isTarget = targets.some((t) => String(t.id) === String(user.id));
    if (!isCreator && !isTarget) {
      throw new ApiError(403, 'このカードの起案者・対象メンバーではないため、処理済みマークを取り消せません。');
    }

    const existing = await simpleCardModel.findDismissal(cardId, user.id);
    if (!existing) {
      throw new ApiError(404, 'このカードは処理済みとしてマークされていません。');
    }

    await simpleCardModel.deleteDismissal(cardId, user.id);

    try {
      await auditModel.logAction({
        userId: user.id,
        userName: user.name,
        action: 'UNDISMISS_SIMPLE_CARD',
        targetEntity: 'SIMPLE_CARD',
        targetId: cardId,
        changesJson: JSON.stringify({ dismissed: false, dismissed_at: existing.dismissed_at }),
      });
    } catch (err) {}

    return { card, dismissed: false };
  },

  /**
   * 未回答者一覧（起案者専用。運用負担を軽くする「誰が未回答か」表示）
   * @param {string} cardId
   * @param {Object} user
   */
  async getUnanswered(cardId, user) {
    const card = await simpleCardModel.findCardById(cardId);
    if (!card) {
      throw new ApiError(404, '指定された簡易承認カードが見つかりません。');
    }
    if (String(card.creator_id) !== String(user.id)) {
      throw new ApiError(403, '未回答者一覧は起案者 ONLY です。');
    }
    const unanswered = await simpleCardModel.listUnansweredUsers(card);
    return {
      card_id: card.id,
      title: card.title,
      accept_state: acceptState(card),
      target_count: (await simpleCardModel.listTargetUsers(card)).length,
      unanswered,
    };
  },

  /**
   * 専用チャットスレッドの惰性作成（「チャットを開く」で初めて生成する）。冪等。
   * @param {string} cardId
   * @param {Object} user - { id, name }
   */
  async openChat(cardId, user) {
    const card = await simpleCardModel.findCardById(cardId);
    if (!card) {
      throw new ApiError(404, '指定された簡易承認カードが見つかりません。');
    }

    const targets = await simpleCardModel.listTargetUsers(card);
    const isCreator = String(card.creator_id) === String(user.id);
    const isTarget = targets.some((t) => String(t.id) === String(user.id));
    if (!isCreator && !isTarget) {
      throw new ApiError(403, 'このカードの起案者・対象メンバーではないため、チャットを開けません。');
    }

    const memberIds = Array.from(new Set([String(card.creator_id), ...targets.map((t) => String(t.id))]));

    // 既に生成済みなら部屋を復复用（メンバーが増えた場合に補完する）
    if (card.chat_channel_id) {
      const channel = await chatModel.findChannelById(card.chat_channel_id);
      if (channel) {
        for (const mid of memberIds) {
          await chatModel.addMember(channel.id, mid);
        }
        return { card, channel, opened: true, reused: true, member_ids: memberIds };
      }
    }

    const name = `${CHAT_NAME_PREFIX[card.card_type]}${card.title}`.substring(0, 80);
    const channel = await chatModel.createChannel({
      id: `chat_card_${card.id}`,
      name,
      type: 'WORKFLOW',
      memberIds,
    });

    const linked = await simpleCardModel.setChatChannel(card.id, channel.id);

    try {
      await auditModel.logAction({
        userId: user.id,
        userName: user.name,
        action: 'OPEN_CARD_CHAT',
        targetEntity: 'SIMPLE_CARD',
        targetId: card.id,
        changesJson: JSON.stringify({ channel_id: channel.id, member_count: memberIds.length }),
      });
    } catch (err) {}

    return { card: linked || card, channel, opened: true, reused: false, member_ids: memberIds };
  },

  /**
   * 専用チャットのスレッド状態（閲覧権限と同じ判定。未生成時は opened=false）
   * @param {string} cardId
   * @param {Object} user
   */
  async getChatStatus(cardId, user) {
    const card = await simpleCardModel.findCardById(cardId);
    if (!card) {
      throw new ApiError(404, '指定された簡易承認カードが見つかりません。');
    }
    const targets = await simpleCardModel.listTargetUsers(card);
    const isCreator = String(card.creator_id) === String(user.id);
    const isTarget = targets.some((t) => String(t.id) === String(user.id));
    if (!isCreator && !isTarget) {
      throw new ApiError(403, 'このカードの起案者・対象メンバーではないため、チャットを閲覧できません。');
    }
    if (!card.chat_channel_id) {
      return { card, opened: false, channel: null, member_ids: [] };
    }
    const channel = await chatModel.findChannelById(card.chat_channel_id);
    const members = await chatModel.getMembers(card.chat_channel_id);
    return { card, opened: Boolean(channel), channel, member_ids: members.map((m) => m.user_id) };
  },
};

export default simpleCardService;


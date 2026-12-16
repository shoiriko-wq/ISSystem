/**
 * ISSystem 職員室向け簡易承認カード Controller
 * 4種のカード作成・回答確定・未回答者一覧・専用チャットスレッド（惰性作成）API
 */

import simpleCardService from '../services/simplecard.service.js';
import chatService from '../services/chat.service.js';

/**
 * パーソナルルーム (user:<id>) と全体へリアルタイム通知する
 * ※ Socket.io サーバーは app.set('io', io) で共有されている (src/server.js)
 */
function broadcast(req, event, payload, roomUserIds = []) {
  const io = req.app.get('io');
  if (!io) return;
  for (const uid of new Set(roomUserIds)) {
    io.to(`user:${uid}`).emit(event, payload);
  }
  io.emit(event, payload);
}

/**
 * 個人マーク専用（パーソナルルーム user:<id> にだけ届ける）。全体.emit は行わない
 * ＝処理済みは個人マークであり、他人の画面・件数バーを揺らさない
 */
function broadcastPrivate(req, event, payload, roomUserIds = []) {
  const io = req.app.get('io');
  if (!io) return;
  for (const uid of new Set(roomUserIds)) {
    io.to(`user:${uid}`).emit(event, payload);
  }
}

export const simpleCardController = {
  /**
   * 自分に関係するカード一覧（起案者・対象メンバー）
   * GET /api/approvals/cards
   */
  async listCards(req, res, next) {
    try {
      const user = req.user;
      const includeDismissed = String(req.query.include_dismissed ?? '') === 'true';
      const cards = await simpleCardService.listCards(user.id, { includeDismissed });
      return res.status(200).json({ success: true, count: cards.length, cards });
    } catch (error) {
      next(error);
    }
  },

  /**
   * カード1件の詳細（回答一覧・一言コメント・自分の回答・チャット状態）
   * GET /api/approvals/cards/:id
   */
  async getCardDetail(req, res, next) {
    try {
      const card = await simpleCardService.getCardDetail(req.params.id, req.user);
      return res.status(200).json({ success: true, card });
    } catch (error) {
      next(error);
    }
  },

  /**
   * カードの新規作成（この時点でチャットグループは生成しない）
   * POST /api/approvals/cards
   */
  async createCard(req, res, next) {
    try {
      const user = req.user;
      const { card_type, title, body, targetUserIds, target_user_ids, target_all, due_at, options } = req.body;

      const card = await simpleCardService.createCard(
        {
          card_type,
          title,
          body,
          targetUserIds: targetUserIds ?? target_user_ids,
          target_all,
          due_at,
          options,
        },
        user
      );

      broadcast(req, 'card:created', {
        card: {
          id: card.id,
          card_type: card.card_type,
          title: card.title,
          body: card.body,
          creator_id: card.creator_id,
          creator_name: user.name,
          target_all: card.target_all,
          target_count: card.target_count,
          due_at: card.due_at,
          options: card.options,
        },
      }, card.target_ids || []);

      return res.status(201).json({ success: true, card });
    } catch (error) {
      next(error);
    }
  },

  /**
   * 回答の確定（1回きり。期限経過後は 409、二回答は UNIQUE 制約で 409）
   * POST /api/approvals/cards/:id/respond
   */
  async respondCard(req, res, next) {
    try {
      const user = req.user;
      const { choice, optionId, option_id, comment } = req.body;

      const result = await simpleCardService.respond(req.params.id, user, {
        choice,
        optionId: optionId ?? option_id,
        comment,
      });

      broadcast(req, 'card:responded', {
        card_id: result.card.id,
        card_type: result.card.card_type,
        title: result.card.title,
        // ★ 回答内容（choice・comment）は全体配信しない（他人の回答内容は見せない既定）。件数だけ配信する
        response_count: result.response_count,
        target_count: result.target_count,
        unanswered_count: result.unanswered_count,
      });

      return res.status(201).json({
        success: true,
        response: result.response,
        card: {
          id: result.card.id,
          response_count: result.response_count,
          target_count: result.target_count,
          unanswered_count: result.unanswered_count,
        },
      });
    } catch (error) {
      next(error);
    }
  },

  /**
   * 処理済みマークの確定（起案者・対象メンバーのみ、回答確定後・受付終了後。冪等＝新規 201、既知 200）
   * POST /api/approvals/cards/:id/dismiss
   */
  async dismissCard(req, res, next) {
    try {
      const user = req.user;
      const result = await simpleCardService.dismissCard(req.params.id, user);

      // 処理済みは個人マーク。本人のパーソナルルーム (user:<id>) へだけ届ける（他端末の自分のページが一覧とダッシュボード件数を追従する）
      broadcastPrivate(req, 'card:dismissed', {
        card_id: result.card.id,
        card_type: result.card.card_type,
        title: result.card.title,
        user_id: user.id,
        dismissed: true,
      }, [user.id]);

      return res.status(result.reused ? 200 : 201).json({
        success: true,
        dismissed: true,
        reused: result.reused,
        dismissed_at: result.dismissed_at,
        card: { id: result.card.id, dismissed: true },
      });
    } catch (error) {
      next(error);
    }
  },

  /**
   * 処理済みマークの取り消し（一覧へ戻す。マークが無い時は 404）
   * DELETE /api/approvals/cards/:id/dismiss
   */
  async undismissCard(req, res, next) {
    try {
      const user = req.user;
      const result = await simpleCardService.undismissCard(req.params.id, user);

      broadcastPrivate(req, 'card:dismissed', {
        card_id: result.card.id,
        card_type: result.card.card_type,
        title: result.card.title,
        user_id: user.id,
        dismissed: false,
      }, [user.id]);

      return res.status(200).json({
        success: true,
        dismissed: false,
        card: { id: result.card.id, dismissed: false },
      });
    } catch (error) {
      next(error);
    }
  },

  /**
   * 未回答者一覧（起案者 ONLY）
   * GET /api/approvals/cards/:id/unanswered
   */
  async getUnanswered(req, res, next) {
    try {
      const result = await simpleCardService.getUnanswered(req.params.id, req.user);
      return res.status(200).json({
        success: true,
        count: result.unanswered.length,
        unanswered: result.unanswered,
        card: {
          id: result.card_id,
          title: result.title,
          accept_state: result.accept_state,
          target_count: result.target_count,
        },
      });
    } catch (error) {
      next(error);
    }
  },

  /**
   * 専用チャットスレッドの惰性作成（冪等。チャットメンバーはカード起案者＋送信対象）
   * POST /api/approvals/cards/:id/chat
   */
  async openCardChat(req, res, next) {
    try {
      const result = await simpleCardService.openChat(req.params.id, req.user);

      broadcast(req, 'card:chat_opened', {
        card_id: result.card.id,
        card_type: result.card.card_type,
        title: result.card.title,
        channel_id: result.channel.id,
        channel_name: result.channel.name,
        member_ids: result.member_ids,
        reused: result.reused,
      }, result.member_ids);

      return res.status(result.reused ? 200 : 201).json({
        success: true,
        opened: true,
        reused: result.reused,
        member_ids: result.member_ids,
        card: { id: result.card.id, chat_channel_id: result.channel.id },
        channel: {
          id: result.channel.id,
          name: result.channel.name,
          type: result.channel.type,
          member_ids: result.member_ids,
        },
      });
    } catch (error) {
      next(error);
    }
  },

  /**
   * 専用チャットスレッドの状態（未生成時は opened=false。UI はこの応答で開く/生成する）
   * GET /api/approvals/cards/:id/chat
   */
  async getCardChatStatus(req, res, next) {
    try {
      const result = await simpleCardService.getChatStatus(req.params.id, req.user);
      return res.status(200).json({
        success: true,
        opened: result.opened,
        card: {
          id: result.card.id,
          card_type: result.card.card_type,
          title: result.card.title,
          body: result.card.body,
          chat_channel_id: result.card.chat_channel_id || null,
        },
        channel: result.channel
          ? { id: result.channel.id, name: result.channel.name, type: result.channel.type }
          : null,
        member_ids: result.member_ids,
      });
    } catch (error) {
      next(error);
    }
  },

  /**
   * 専用チャットスレッドのメッセージ履歴（惰性作成後のみ。未生成時は opened=false を返す）
   * GET /api/approvals/cards/:id/chat/messages
   */
  async getCardChatMessages(req, res, next) {
    try {
      const user = req.user;
      const status = await simpleCardService.getChatStatus(req.params.id, user);
      if (!status.opened) {
        return res.status(200).json({
          success: true,
          opened: false,
          count: 0,
          messages: [],
          card: { id: status.card.id, title: status.card.title, body: status.card.body },
        });
      }

      const limit = req.query.limit ? parseInt(req.query.limit, 10) : 50;
      const result = await chatService.getChannelMessages(status.card.chat_channel_id, user.id, limit);
      const messages = Array.isArray(result) ? result : (result?.messages ?? []);

      return res.status(200).json({
        success: true,
        opened: true,
        count: messages.length,
        messages,
        card: { id: status.card.id, title: status.card.title, body: status.card.body },
        channel: { id: status.channel.id, name: status.channel.name },
      });
    } catch (error) {
      next(error);
    }
  },
};

export default simpleCardController;

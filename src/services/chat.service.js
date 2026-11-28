/**
 * ISSystem Realtime Chat & Workflow Integration Service
 * チャットチャンネル管理・リアルタイムメッセージ送受信・決裁ワークフロー専用チャット自動生成
 */

import chatModel from '../models/chat.model.js';
import userModel from '../models/user.model.js';
import auditModel from '../models/audit.model.js';
import { ApiError } from '../middlewares/error.middleware.js';
import { onlineUserIds } from '../utils/presence.js';
import {
  parseMultipart, extractFormParts, saveFileEntries, mapAttachment, getAttachmentStream,
  removeStoredFile, canUnlinkStoredFile, decrementSharedRefs,
} from './upload.service.js';

export const chatService = {
  /**
   * ログイン教員が参加しているチャットチャンネル一覧の取得
   * @param {string} userId
   */
  async getUserChannels(userId) {
    const channels = await chatModel.listChannelsForUser(userId);

    // 各チャンネルの最新メッセージ・未読件数・メンバー数を付加
    const enrichedChannels = await Promise.all(
      channels.map(async (ch) => {
        const messages = await chatModel.getMessages(ch.id, 1);
        const lastMessage = messages.length > 0 ? messages[0] : null;
        const unread = await chatModel.countUnreadForUser(ch.id, userId);
        return {
          ...ch,
          lastMessage,
          unread,
        };
      })
    );

    return enrichedChannels;
  },

  /**
   * 特定チャンネルのメッセージ履歴取得
   * @param {string} channelId
   * @param {string} userId
   * @param {number} limit
   */
  async getChannelMessages(channelId, userId, limit = 50) {
    const channel = await chatModel.findChannelById(channelId);
    if (!channel) {
      throw new ApiError(404, '指定されたチャットチャンネルが見つかりません。');
    }

    const members = await chatModel.getMembers(channelId);
    const isMember = members.some((m) => m.user_id === userId);

    // ★ 職員全体チャット撤廃（2026/11/9 v3.1.2）: グループメンバーのみが閲覧できる
    if (!isMember) {
      throw new ApiError(403, 'このチャットグループのメンバーではないため、閲覧権限がありません。');
    }

    const messages = await chatModel.getMessages(channelId, limit);

    // チャット添付メタ行を message_id で束ねる (実体の保持期限は chat_attachments.file_expires_at)
    const attachmentRows = await chatModel.getAttachmentsForMessages(messages.map((m) => m.id));
    const attachmentsByMessage = new Map();
    for (const a of attachmentRows) {
      const key = String(a.message_id);
      if (!attachmentsByMessage.has(key)) attachmentsByMessage.set(key, []);
      attachmentsByMessage.get(key).push(mapAttachment(a, 'chat'));
    }

    // 既読ログに基づき、各メッセージの「未読者」名簿を付与（未読0名のメッセージは全員既読）
    const reads = await chatModel.getChannelReads(channelId);
    const readSet = new Set(
      reads.map((r) => `${r.message_id}::${r.user_id}`)
    );

    const decorated = messages.map((m) => {
      const unreadMemberList = members.filter((mem) => {
        const memId = mem.user_id;
        if (!memId) return false;
        if (String(memId) === String(m.sender_id)) return false; // 送信者は自身の未読対象外
        return !readSet.has(`${m.id}::${memId}`);
      });
      const readMemberList = members.filter((mem) => readSet.has(`${m.id}::${mem.user_id}`));

      return {
        ...m,
        attachments: attachmentsByMessage.get(String(m.id)) || [],
        unreaders: unreadMemberList.map((mem) => mem.user_name || mem.user_id),
        unreadIds: unreadMemberList.map((mem) => String(mem.user_id)),
        readers: readMemberList.map((mem) => mem.user_name || mem.user_id),
        readIds: readMemberList.map((mem) => String(mem.user_id)),
      };
    });

    return {
      channel,
      messages: decorated,
    };
  },

  /**
   * チャットへのファイル添付 (multipart/form-data)。本文は任意の caption、添付だけも可。
   * 実体は data/uploads、メタ行は chat_attachments (実体保持 CHAT_FILE_RETENTION_DAYS 既定1ヶ月、
   * メタ行はチャット本文と同じ CHAT_RETENTION_DAYS で cron が削除する)。
   * @param {import('express').Request} req
   * @param {Object} user - { id, name, role }
   * @param {string} channelId
   */
  async attachFiles(req, user, channelId) {
    const channel = await chatModel.findChannelById(channelId);
    if (!channel) {
      throw new ApiError(404, '指定されたチャットチャンネルが見つかりません。');
    }

    const userId = user?.id;
    const members = await chatModel.getMembers(channelId);
    if (!members.some((m) => m.user_id === userId)) {
      throw new ApiError(403, 'このチャットグループのメンバーではないため、添付できません。');
    }

    const form = await parseMultipart(req);
    const { fields, files } = extractFormParts(form);
    const caption = String(fields.message || '').trim();

    if (files.length === 0) {
      throw new ApiError(400, '添付ファイルが検出されませんでした。');
    }

    const sent = await chatModel.sendMessage({
      channel_id: channelId,
      sender_id: userId,
      sender_name: user?.name || '教員',
      message_text: caption,
      attachments_json: null,
    });

    const saved = await saveFileEntries(files, user, chatModel, null, {
      kind: 'chat',
      messageId: sent.id,
      channelId,
    });

    try {
      await auditModel.logAction({
        userId,
        action: 'ATTACH_CHAT_FILE',
        targetEntity: 'CHAT_CHANNEL',
        targetId: channelId,
      });
    } catch (err) {}

    return { message: sent, attachments: saved, channel };
  },

  /**
   * メンバーの退出 (部屋は消さない。全員退出でアーカイブ、全コメント消滅は cron が部屋を削除する)
   * @param {string} channelId
   * @param {Object} user - { id, name }
   */
  async leaveChannel(channelId, user) {
    const channel = await chatModel.findChannelById(channelId);
    if (!channel) {
      throw new ApiError(404, '指定されたチャットチャンネルが見つかりません。');
    }

    const userId = user?.id;
    const members = await chatModel.getMembers(channelId);
    const member = members.find((m) => m.user_id === userId);
    if (!member) {
      throw new ApiError(403, 'このチャットグループのメンバーではありません。');
    }

    const ok = await chatModel.leaveChannel(channelId, userId);
    if (!ok) {
      throw new ApiError(500, '退出に失敗しました。');
    }

    const remainingActive = members.filter(
      (m) => String(m.user_id) !== String(userId) && Number(m.is_active ?? 1) === 1
    );
    const archived = remainingActive.length === 0;
    if (archived) {
      await chatModel.setChannelArchived(channelId, true);
    }

    try {
      await auditModel.logAction({
        userId,
        action: 'LEAVE_CHAT_CHANNEL',
        targetEntity: 'CHAT_CHANNEL',
        targetId: channelId,
      });
    } catch (err) {}

    return { channelId, left: true, archived, activeMembers: remainingActive.length };
  },

  /**
   * チャット添付の実体配信 (ダウンロード)。メンバーと教務部 (KYOMU/ADMIN) のみ。
   * @param {string} attachmentId
   * @param {Object} user - { id, role, is_kyomu }
   */
  async getChatAttachmentForDownload(attachmentId, user) {
    const row = await chatModel.findAttachment(attachmentId);
    if (!row) {
      throw new ApiError(404, '添付ファイルが見つかりません。削除済み可能性があります。');
    }
    const members = await chatModel.getMembers(row.channel_id);
    const isMember = members.some((m) => String(m.user_id) === String(user?.id));
    if (!isMember && user?.role !== 'ADMIN' && !user?.is_kyomu) {
      throw new ApiError(403, 'このチャットグループのメンバーではないため、ダウンロードできません。');
    }
    const stream = getAttachmentStream(row);
    return { meta: mapAttachment(row, 'chat'), stream };
  },

  /**
   * チャット添付の削除 (実体 + メタ行)。投稿者本人・教務部 (KYOMU)・ADMIN のみ。
   * @param {string} attachmentId
   * @param {Object} user - { id, role, is_kyomu }
   */
  async deleteChatAttachment(attachmentId, user) {
    const row = await chatModel.findAttachment(attachmentId);
    if (!row) {
      throw new ApiError(404, '添付ファイルが見つかりません。');
    }
    const isOwner = String(row.uploaded_by) === String(user?.id);
    if (!isOwner && user?.role !== 'ADMIN' && !user?.is_kyomu) {
      throw new ApiError(403, '添付ファイルを削除する権限がありません。');
    }
    // 共有実体 (同一 content_hash) を使う他の未消去行が残るうちは disk を消さない
    if (await canUnlinkStoredFile(row)) {
      await removeStoredFile(row.stored_name);
    }
    const ok = await chatModel.deleteAttachment(row.id);
    if (!ok) {
      throw new ApiError(500, '添付メタ行の削除に失敗しました。');
    }
    await decrementSharedRefs(row.content_hash, row.id);
    try {
      await auditModel.logAction({
        userId: user?.id,
        action: 'DELETE_CHAT_ATTACHMENT',
        targetEntity: 'CHAT_CHANNEL',
        targetId: row.channel_id,
      });
    } catch (err) {}
    return { id: row.id, name: row.original_name };
  },

  /**
   * メッセージの送信
   * @param {Object} messageData - { channelId, messageText, attachments }
   * @param {Object} senderUser - { id, name }
   */
  async sendMessage(messageData, senderUser) {
    const { channelId, messageText, attachments } = messageData;

    if (!channelId || (!messageText && (!attachments || attachments.length === 0))) {
      throw new ApiError(400, 'チャンネルIDおよびメッセージ本文（または添付ファイル）は必須です。');
    }

    const channel = await chatModel.findChannelById(channelId);
    if (!channel) {
      throw new ApiError(404, '対象のチャットチャンネルが存在しません。');
    }

    const senderId = senderUser?.id || senderUser?.staff_code || messageData.sender_id || 'kyomu01';

    // ★ 職員全体チャット撤廃（2026/11/9 v3.1.2）: 個人作成グループのメンバーのみが送信できる
    if (senderId !== 'SYSTEM') {
      const members = await chatModel.getMembers(channelId);
      const isMember = members.some((m) => m.user_id === senderId);
      if (!isMember) {
        throw new ApiError(403, 'このチャットグループのメンバーではないため、メッセージを送信できません。');
      }
    }

    let senderName = senderUser?.name;

    if (!senderName || senderName === '教員' || senderName === '教務 主任') {
      try {
        let dbUser = await userModel.findById(senderId);
        if (!dbUser) {
          dbUser = await userModel.findByStaffCode(senderId);
        }
        if (dbUser && dbUser.name) {
          senderName = dbUser.name;
        }
      } catch (e) {
        console.warn('[ChatService] user lookup failed:', e.message);
      }
    }

    senderName = senderName || senderUser?.name || '教員';

    const sentMessage = await chatModel.sendMessage({
      channel_id: channelId,
      sender_id: senderId,
      sender_name: senderName,
      message_text: messageText ? messageText.trim() : '',
      attachments_json: attachments || null,
    });

    // 新着メッセージの未読者名簿を付与する（メンバーのうち送信者以外＝全員未読）。
    // ※ POST 応答・Socket 配信に未読者名簿を載せ、投稿直後の行が「全員既読」化してしまう問題を防ぐ。
    try {
      const senderKeySet = new Set([String(senderId), String(sentMessage?.sender_id ?? senderId)]);
      const newMessageMembers = await chatModel.getMembers(channelId);
      const unreadMemberList = (newMessageMembers || []).filter(
        (mem) => mem.user_id && !senderKeySet.has(String(mem.user_id))
      );
      sentMessage.unreaders = unreadMemberList.map((mem) => mem.user_name || mem.user_id);
      sentMessage.unreadIds = unreadMemberList.map((mem) => String(mem.user_id));
      sentMessage.readers = [];
      sentMessage.readIds = [];
    } catch (decorateErr) {
      console.warn('[ChatService] 新着メッセージの未読者名簿付与に失敗:', decorateErr.message);
    }

    // 監査ログ記録 (チャット送信ログ)
    try {
      await auditModel.logAction({
        userId: senderId,
        action: 'SEND_CHAT_MESSAGE',
        targetEntity: 'CHAT_CHANNEL',
        targetId: channelId,
      });
    } catch (err) {}

    return sentMessage;
  },

  /**
   * 一般チャットチャンネル（学年・分掌・任意グループ）の新規作成
   * @param {Object} channelData - { name, type, memberIds }
   * @param {Object} creatorUser - { id, name }
   */
  async createChannel(channelData, creatorUser) {
    if (!channelData.name) {
      throw new ApiError(400, 'チャンネル名は必須です。');
    }

    const initialMembers = new Set(channelData.memberIds || []);
    initialMembers.add(creatorUser.id);

    // ★ 職員全体チャット（PUBLIC）は撤廃済み（2026/11/9 v3.1.2）
    //   個人が作成するグループのタイプは GROUP / DM の2つだけ。
    //   'PUBLIC' や架空の 'PRIVATE' を送ってきても GROUP に寄せる（全体グループを作らせない）。
    const ALLOWED_USER_TYPES = ['GROUP', 'DM'];
    const safeType = ALLOWED_USER_TYPES.includes(channelData.type) ? channelData.type : 'GROUP';

    const newChannel = await chatModel.createChannel({
      name: channelData.name.trim(),
      type: safeType,
      memberIds: Array.from(initialMembers),
    });

    await auditModel.logAction({
      userId: creatorUser.id,
      action: 'CREATE_CHAT_CHANNEL',
      targetEntity: 'CHAT_CHANNEL',
      targetId: newChannel.id,
      changesJson: JSON.stringify({ name: newChannel.name, type: newChannel.type }),
    });

    return newChannel;
  },

  /**
   * 決裁ワークフロー（物品購入リクエスト・出張申請等）連携専用チャットチャンネルの自動構築
   * @param {Object} approvalData - { id, title, applicant_id, applicant_name, approver_id }
   * @returns {Promise<Object>} 作成されたチャットチャンネル
   */
  async createWorkflowChannel(approvalData) {
    const channelName = `【決裁協議】${approvalData.title}`;
    const initialMemberIds = [approvalData.applicant_id];

    if (approvalData.approver_id) {
      initialMemberIds.push(approvalData.approver_id);
    } else {
      // 承認者未指定の場合、全教務主任・管理者を自動招待
      const allUsers = await userModel.listAll();
      const kyomuUsers = allUsers.filter(u => u.is_kyomu === true || u.role === 'ADMIN' || u.role === 'KYOMU');
      kyomuUsers.forEach(u => initialMemberIds.push(u.id));
    }

    const workflowChannel = await chatModel.createChannel({
      name: channelName,
      type: 'WORKFLOW',
      memberIds: Array.from(new Set(initialMemberIds)),
    });

    // 初期システム案内の自動投稿
    await chatModel.sendMessage({
      channel_id: workflowChannel.id,
      sender_id: 'SYSTEM',
      sender_name: 'システム自動通知',
      message_text: `決裁申請「${approvalData.title}」の協議・問い合わせ専用チャットが自動開設されました。\n申請者: ${approvalData.applicant_name}`,
    });

    return workflowChannel;
  },

  /**
   * 既存チャンネルへのメンバー追加
   * @param {string} channelId
   * @param {string} targetUserId
   * @param {Object} operatorUser
   */
  async addMemberToChannel(channelId, targetUserId, operatorUser) {
    const channel = await chatModel.findChannelById(channelId);
    if (!channel) {
      throw new ApiError(404, '対象のチャンネルが見つかりません。');
    }

    const targetUser = await userModel.findById(targetUserId);
    if (!targetUser) {
      throw new ApiError(404, '追加対象のユーザーが見つかりません。');
    }

    const addedMember = await chatModel.addMember(channelId, targetUserId);

    // 招待通知メッセージのシステム自動投稿
    await chatModel.sendMessage({
      channel_id: channelId,
      sender_id: 'SYSTEM',
      sender_name: 'システム自動通知',
      message_text: `${operatorUser.name} 先生が ${targetUser.name} 先生をチャンネルに追加しました。`,
    });

    return addedMember;
  },

  /**
   * チャンネルメンバー一覧とオンライン状態の取得
   * @param {string} channelId
   */
  async getChannelMembers(channelId) {
    const members = await chatModel.getMembers(channelId);
    return members.map(m => ({
      ...m,
      isOnline: onlineUserIds.has(m.user_id || m.id)
    }));
  },

  /**
   * チャンネル（個人作成グループ）の削除（参加者・管理者のみ）
   * ★ 職員全体（公開）チャンネルは撤廃済み。全チャンネルが個人作成グループ。
   * @param {string} channelId
   * @param {Object} user - { id, name, role, is_kyomu }
   */
  async deleteChannel(channelId, user) {
    const targetId = chatModel.normalizeChannelId(channelId);
    const channel = await chatModel.findChannelById(targetId);

    const members = await chatModel.getMembers(targetId);
    const isMember = members.some((m) => (m.user_id || m.id) === user.id);
    const privileged = user.role === 'ADMIN' || user.is_kyomu === true || user.is_kyomu === 1;

    if (!isMember && !privileged) {
      throw new ApiError(403, 'このチャンネルを削除する権限がありません。');
    }

    const deleted = await chatModel.deleteChannel(targetId);
    if (!deleted) {
      throw new ApiError(404, '削除対象のチャンネルが見つかりません。');
    }

    try {
      await auditModel.logAction({
        userId: user.id,
        action: 'DELETE_CHAT_CHANNEL',
        targetEntity: 'CHAT_CHANNEL',
        targetId,
        changesJson: JSON.stringify({ name: channel?.name }),
      });
    } catch (err) {}

    return { channelId: targetId, channel: channel || { id: targetId } };
  },

  /**
   * チャンネルの非表示 / 表示切り替え
   * @param {string} channelId
   * @param {string} userId
   * @param {boolean} isHidden
   */
  async toggleHideChannel(channelId, userId, isHidden) {
    await chatModel.toggleHideChannel(channelId, userId, isHidden);
    return { success: true, isHidden };
  },

  /**
   * チャンネルの既読位置更新（閲覧した範囲を既読ログとして記録する）
   * @param {string} channelId
   * @param {string} userId
   * @param {string|null} lastReadMessageId
   */
  async updateLastRead(channelId, userId, lastReadMessageId = null) {
    const recorded = await chatModel.markChannelRead(channelId, userId, lastReadMessageId);
    const remainingUnread = await chatModel.countUnreadForUser(channelId, userId);

    try {
      await auditModel.logAction({
        userId: userId,
        action: 'READ_CHAT_CHANNEL',
        targetEntity: 'CHAT_CHANNEL',
        targetId: channelId,
        changesJson: JSON.stringify({ recorded, remainingUnread, lastReadMessageId }),
      });
    } catch (err) {}

    return {
      success: true,
      channelId,
      userId,
      recorded,
      unreadCount: remainingUnread,
      reader: await chatModel.getUserBrief(userId),
    };
  },

  /**
   * ユーザー概要（name・avatar_url）取得。既読回执のアバター表示用。
   * @param {string} userId
   */
  async getUserBrief(userId) {
    return chatModel.getUserBrief(userId);
  },

  /**
   * メッセージの取り消し（送信者本人のみ削除可能）
   * @param {string} messageId
   * @param {Object} user - { id, name }
   */
  async cancelMessage(messageId, user) {
    const msg = await chatModel.findMessageById(messageId);
    if (!msg) {
      throw new ApiError(404, '取り消すメッセージが見つかりません。');
    }

    const requesterId = user?.id || user?.staff_code;
    const senderId = msg.sender_id || msg.senderId;
    const isStaffCodeMatch = user?.staff_code && String(user.staff_code) === String(senderId);

    if (String(requesterId) !== String(senderId) && !isStaffCodeMatch) {
      throw new ApiError(403, '自分が送信したメッセージのみ取り消すことができます。');
    }

    const deleted = await chatModel.deleteMessage(messageId);
    if (!deleted) {
      throw new ApiError(400, 'メッセージの取り消しに失敗しました。');
    }

    try {
      await auditModel.logAction({
        userId: requesterId || 'kyomu01',
        action: 'CANCEL_CHAT_MESSAGE',
        targetEntity: 'CHAT_MESSAGE',
        targetId: messageId,
        changesJson: JSON.stringify({ channelId: msg.channel_id }),
      });
    } catch (err) {}

    // 既読・未読の整合性を保つため、削除後の未読件数を再計算して返す
    const channelId = msg.channel_id;
    const members = await chatModel.getMembers(channelId);
    const affected = [];
    for (const mem of members) {
      if (!mem.user_id || String(mem.user_id) === String(senderId)) continue;
      affected.push({
        userId: mem.user_id,
        unreadCount: await chatModel.countUnreadForUser(channelId, mem.user_id),
      });
    }

    return { success: true, messageId, channelId, affectedUnreads: affected };
  },
};

export default chatService;
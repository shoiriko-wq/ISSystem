/**
 * 保持期間・退職 soft-disable・チャット添付 API テスト (retention / §7.2・§9・§10)
 * 実体ファイルの保持 (chat 1ヶ月)、本文保持 (10年)、空部屋アーカイブ、
 * users soft-disable (退職は行削除しない)、掲示添付 FK cascade を検証する。
 */
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import config from '../config/default.js';
import app from '../src/app.js';
import { query } from '../config/database.js';
import { loginToken, bearer, pickId, closePool, seededUser } from './helpers.js';
import userModel from '../src/models/user.model.js';
import { runRetentionPurge, capacityReport } from '../src/services/retention.service.js';

const uploadDir = path.resolve(config.storage.uploadDir);

/** 保持期間テスト用の古い日時 (N 日前) を Postgres 文字列で返す */
function daysAgo(days) {
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
}

describe('保持期間・退職 soft-disable・チャット添付', () => {
  let token;
  let channelId = null;
  let attachmentId = null;

  beforeAll(async () => {
    token = await loginToken(app);
    const created = await request(app)
      .post('/api/chat/channels')
      .set('Authorization', bearer(token))
      .send({ name: '保持期間テスト部屋', type: 'GROUP', memberIds: ['kyomu01'] });
    channelId = pickId(created.body);
  });

  afterAll(async () => {
    await query(`DELETE FROM chat_messages WHERE id IN ('retention_msg_old', 'retention_msg_10y')`);
    await query(`DELETE FROM chat_attachments WHERE id IN ('att_old', 'att_10y', 'att_fk')`);
    await query(`DELETE FROM posts WHERE id = 'retention_post_retiree'`);
    await query(`DELETE FROM users WHERE id = 'retention_retiree'`);
    await closePool();
  });

  it('POST /api/chat/channels/:id/attachments - 添付が 201 で作られ content_hash と保持期限が入る', async () => {
    const res = await request(app)
      .post(`/api/chat/channels/${channelId}/attachments`)
      .set('Authorization', bearer(token))
      .field('message', '添付テスト')
      .attach('file', Buffer.from('retention-test-content'), 'note.txt');

    expect(res.statusCode).toBe(201);
    expect(res.body.data.attachments).toHaveLength(1);
    const att = res.body.data.attachments[0];
    attachmentId = att.id;
    expect(att.contentHash).toHaveLength(64);
    expect(att.size).toBe('retention-test-content'.length);
    // CHAT_FILE_RETENTION_DAYS (既定 30日) の実体保持期限
    const expires = new Date(att.fileExpiresAt.replace(' ', 'T') + 'Z').getTime();
    const days = (expires - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);
    expect(fs.existsSync(path.join(uploadDir, `att_${attachmentId.slice(4)}.txt`))).toBe(true);
  });

  it('GET /api/chat/attachments/:id - 実体がダウンロードできる', async () => {
    const res = await request(app)
      .get(`/api/chat/attachments/${attachmentId}`)
      .set('Authorization', bearer(token));
    expect(res.statusCode).toBe(200);
    expect(res.text).toBe('retention-test-content');
  });

  it('GET /api/chat/channels/:id/messages - メッセージに添付が付く', async () => {
    const res = await request(app)
      .get(`/api/chat/channels/${channelId}/messages`)
      .set('Authorization', bearer(token));
    expect(res.statusCode).toBe(200);
    const withAtt = res.body.data.filter((m) => (m.attachments || []).length > 0);
    expect(withAtt.length).toBeGreaterThanOrEqual(1);
  });

  it('quota: 月次上限超過は 507 (UPLOAD_MONTHLY_QUOTA_GB)', async () => {
    const original = config.storage.monthlyQuotaBytes;
    config.storage.monthlyQuotaBytes = 10; // 10bytes
    const res = await request(app)
      .post(`/api/chat/channels/${channelId}/attachments`)
      .set('Authorization', bearer(token))
      .attach('file', Buffer.from('over-quota-payload'), 'big.txt');
    config.storage.monthlyQuotaBytes = original;
    expect(res.statusCode).toBe(507);
  });

  it('DELETE /api/chat/attachments/:id - 実体ファイルとメタ行が消える', async () => {
    const res = await request(app)
      .delete(`/api/chat/attachments/${attachmentId}`)
      .set('Authorization', bearer(token));
    expect(res.statusCode).toBe(200);
    const row = await query(`SELECT * FROM chat_attachments WHERE id = ?`, [attachmentId]);
    expect(row.rows.length).toBe(0);
  });

  it('cron purge: チャット添付の実体は CHAT_FILE_RETENTION_DAYS (1ヶ月) で消え、メタ行は残る', async () => {
    const oldMsg = 'retention_msg_old';
    await query(
      `INSERT INTO chat_messages (id, channel_id, sender_id, message, created_at)
       VALUES (?, ?, 'kyomu01', '古い投稿', ?)`,
      [oldMsg, channelId, daysAgo(40)]
    );
    const attPath = path.join(uploadDir, 'retention_att.txt');
    fs.writeFileSync(attPath, 'x'.repeat(100));
    await query(
      `INSERT INTO chat_attachments (id, message_id, channel_id, original_name, stored_name,
        size_bytes, uploaded_by, created_at, file_expires_at)
       VALUES ('att_old', ?, ?, 'old.txt', 'retention_att.txt', 100, 'kyomu01', ?, ?)`,
      [oldMsg, channelId, daysAgo(40), daysAgo(10)]
    );

    const out = await runRetentionPurge();
    expect(out.domains.chatFiles.files).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(attPath)).toBe(false);

    const row = await query(`SELECT * FROM chat_attachments WHERE id = 'att_old'`);
    expect(row.rows.length).toBe(1);
    expect(row.rows[0].file_removed_at).toBeTruthy();
    expect(String(row.rows[0].message_id)).toBe(oldMsg);
  });

  it('cron purge: 10年超のチャット本文は消え、cascade で添付メタ行も消える', async () => {
    const oldMsg = 'retention_msg_10y';
    await query(
      `INSERT INTO chat_messages (id, channel_id, sender_id, message, created_at)
       VALUES (?, ?, 'kyomu01', '10年前の投稿', ?)`,
      [oldMsg, channelId, daysAgo(3651)]
    );
    await query(
      `INSERT INTO chat_attachments (id, message_id, channel_id, original_name, stored_name,
        size_bytes, uploaded_by, created_at)
       VALUES ('att_10y', ?, ?, 'old10y.txt', 'retention_att_10y.txt', 50, 'kyomu01', ?)`,
      [oldMsg, channelId, daysAgo(3651)]
    );

    const out = await runRetentionPurge();
    expect(out.domains.chatMessages.rows).toBeGreaterThanOrEqual(1);
    const msgRow = await query(`SELECT * FROM chat_messages WHERE id = ?`, [oldMsg]);
    expect(msgRow.rows.length).toBe(0);
    const attRow = await query(`SELECT * FROM chat_attachments WHERE id = 'att_10y'`);
    expect(attRow.rows.length).toBe(0);
  });

  it('cron purge: 本文ゼロの部屋はアーカイブされ、メンバー非在席なら部屋を削除する', async () => {
    const created = await request(app)
      .post('/api/chat/channels')
      .set('Authorization', bearer(token))
      .send({ name: '空部屋テスト', type: 'GROUP', memberIds: ['kyomu01'] });
    const emptyChannelId = pickId(created.body);

    const out1 = await runRetentionPurge();
    expect(out1.domains.channels.archived).toBeGreaterThanOrEqual(1);
    const archived = await query(`SELECT is_active FROM chat_channels WHERE id = ?`, [emptyChannelId]);
    expect(String(archived.rows[0].is_active)).toBe('false');

    await query(`UPDATE chat_channel_members SET is_active = 0 WHERE channel_id = ?`, [emptyChannelId]);
    const out2 = await runRetentionPurge();
    expect(out2.domains.channels.deleted).toBeGreaterThanOrEqual(1);
    const gone = await query(`SELECT id FROM chat_channels WHERE id = ?`, [emptyChannelId]);
    expect(gone.rows.length).toBe(0);
  });

  it('退職は soft-disable (users.is_active=false)。ログインは 403、掲示は残る', async () => {
    const retiree = 'retention_retiree';
    const hashRes = await query(`SELECT password_hash FROM users WHERE id = 'kyomu01'`);
    const hash = hashRes.rows[0].password_hash;
    await query(`DELETE FROM users WHERE id = ?`, [retiree]);
    await query(
      `INSERT INTO users (id, name, role, staff_code, password_hash, is_active, created_at)
       VALUES (?, '退職テスト', 'TEACHER', 'T9999999', ?, true, CURRENT_TIMESTAMP)`,
      [retiree, hash]
    );
    await query(
      `INSERT INTO posts (id, title, content, author_id, posted_at, is_deleted)
       VALUES ('retention_post_retiree', '退職者の掲示', '本文', ?, CURRENT_TIMESTAMP, 0)`,
      [retiree]
    );

    const ok = await userModel.delete(retiree);
    expect(ok).toBe(true);

    const userRow = await query(`SELECT is_active FROM users WHERE id = ?`, [retiree]);
    expect(userRow.rows.length).toBe(1);
    expect(String(userRow.rows[0].is_active)).toBe('false');

    const postRow = await query(`SELECT id FROM posts WHERE id = 'retention_post_retiree'`);
    expect(postRow.rows.length).toBe(1); // CASCADE で掲示が消えない

    const login = await request(app).post('/api/auth/login')
      .send({ staff_code: 'T9999999', password: 'password123' });
    expect(login.statusCode).toBe(403);
  });

  it('掲示削除は bulletin_attachments を cascade で消す (FK 追加)', async () => {
    await query(
      `INSERT INTO posts (id, title, content, author_id, posted_at, is_deleted)
       VALUES ('retention_post_fk', 'FKテスト', '本文', 'kyomu01', CURRENT_TIMESTAMP, 0)`
    );
    await query(
      `INSERT INTO bulletin_attachments (id, post_id, original_name, stored_name, size_bytes, uploaded_by, created_at)
       VALUES ('att_fk', 'retention_post_fk', 'f.txt', 'retention_att_fk.txt', 10, 'kyomu01', CURRENT_TIMESTAMP)`
    );
    await query(`DELETE FROM posts WHERE id = 'retention_post_fk'`);
    const att = await query(`SELECT * FROM bulletin_attachments WHERE id = 'att_fk'`);
    expect(att.rows.length).toBe(0);
  });

  it('capacityReport: 実体保持量と quota を実測で出す', async () => {
    const cap = await capacityReport();
    expect(cap.liveBytes).toBeGreaterThanOrEqual(0);
    expect(cap.quotaMb).toBe(500 * 1024);
    expect(typeof cap.overQuota).toBe('boolean');
  });

  it('dedup: 同一内容の実体は共有され ref_count が進む', async () => {
    const chatModel = await import('../src/models/chat.model.js');
    const { saveFileEntries, countLiveRefs } = await import('../src/services/upload.service.js');
    const { chatService } = await import('../src/services/chat.service.js');
    const content = `DEDUP-CONTENT-${Date.now()}`;
    const room = await chatModel.default.createChannel({
      id: 'ch_retention_dedup',
      name: 'Dedup',
      type: 'GROUP',
      memberIds: ['kyomu01'],
    });
    const msg = await chatService.sendMessage(
      { channelId: room.id, messageText: 'dedup room' },
      { id: 'kyomu01', name: '教頭' }
    );

    const files1 = [{ key: 'file', file: new File([content], 'dup.txt', { type: 'text/plain' }) }];
    const first = await saveFileEntries(files1, { id: 'kyomu01' }, chatModel.default, null, {
      kind: 'chat',
      messageId: msg.id,
      channelId: room.id,
    });
    const files2 = [{ key: 'file', file: new File([content], 'dup2.txt', { type: 'text/plain' }) }];
    const second = await saveFileEntries(files2, { id: 'kyomu01' }, chatModel.default, null, {
      kind: 'chat',
      messageId: msg.id,
      channelId: room.id,
    });

    const rowsAfter = await query(
      `SELECT id, original_name, stored_name, ref_count FROM chat_attachments WHERE message_id = ?`,
      [msg.id]
    );
    expect(rowsAfter.rows.length).toBe(2);
    const firstRow = rowsAfter.rows.find((r) => r.original_name === 'dup.txt');
    const secondRow = rowsAfter.rows.find((r) => r.original_name === 'dup2.txt');
    const sharedName = firstRow.stored_name;
    expect(secondRow.stored_name).toBe(sharedName);
    expect(Number(firstRow.ref_count)).toBe(1);
    expect(Number(secondRow.ref_count)).toBe(2);
    expect(await countLiveRefs(second[0].contentHash)).toBe(2);
    expect(await countLiveRefs(second[0].contentHash, [firstRow.id])).toBe(1);
    expect(fs.existsSync(path.join(uploadDir, sharedName))).toBe(true);

    // 1行目を消しても共有実体は残る (残りの行の ref_count は 1 へ減る)
    await chatService.deleteChatAttachment(firstRow.id, { id: 'kyomu01', is_kyomu: true });
    const live = await query(`SELECT stored_name, ref_count FROM chat_attachments WHERE id = ?`, [secondRow.id]);
    expect(live.rows[0].stored_name).toBe(sharedName);
    expect(Number(live.rows[0].ref_count)).toBe(1);
    expect(fs.existsSync(path.join(uploadDir, sharedName))).toBe(true);

    // 最後の参照行を消して実体は unlink
    await chatService.deleteChatAttachment(secondRow.id, { id: 'kyomu01', is_kyomu: true });
    expect(fs.existsSync(path.join(uploadDir, sharedName))).toBe(false);

    await query(`DELETE FROM chat_messages WHERE channel_id = ?`, [room.id]);
    await query(`DELETE FROM chat_channel_members WHERE channel_id = ?`, [room.id]);
    await query(`DELETE FROM chat_channels WHERE id = ?`, [room.id]);
  });

  it('capacityReport は添付実体の件数と合計サイズを返す', async () => {
    await query(`DELETE FROM bulletin_attachments WHERE id = 'att_retention_cap'`);
    const stamp = `cap${Date.now()}`;
    await query(`DELETE FROM bulletin_attachments WHERE id = 'att_retention_cap'`);
    await query(`INSERT INTO chat_channels (id, name, type, created_at) VALUES (?, 'Cap', 'GROUP', CURRENT_TIMESTAMP)`, [`ch_${stamp}`]);
    await query(`INSERT INTO chat_messages (id, channel_id, sender_id, message, created_at) VALUES (?, ?, 'kyomu01', 'cap', CURRENT_TIMESTAMP)`, [`msg_${stamp}`, `ch_${stamp}`]);
    await query(
      `INSERT INTO bulletin_attachments (id, post_id, original_name, stored_name, mime_type, extension,
        size_bytes, uploaded_by, content_hash, ref_count, created_at)
       VALUES (?, NULL, 'cap.txt', 'no-file.bin', 'text/plain', '.txt', 1234, 'kyomu01', 'cap-hash', 1, CURRENT_TIMESTAMP)`,
      ['att_retention_cap']
    );
    await query(
      `INSERT INTO chat_attachments (id, message_id, channel_id, original_name, stored_name, mime_type, extension,
        size_bytes, content_hash, ref_count, uploaded_by, created_at)
       VALUES (?, ?, ?, 'cap.txt', 'no-file.bin', 'text/plain', '.txt', 4321, 'cap-hash-chat', 1, 'kyomu01', CURRENT_TIMESTAMP)`,
      [`att_${stamp}`, `msg_${stamp}`, `ch_${stamp}`]
    );
    const cap = await capacityReport();
    expect(cap.bulletinFiles).toBeGreaterThan(0);
    expect(cap.chatFiles).toBeGreaterThan(0);
    expect(cap.liveBytes).toBeGreaterThanOrEqual(1234 + 4321);
    expect(cap.quotaMb).toBeGreaterThan(0);
    const meta = await query(
      `SELECT size_bytes, content_hash, ref_count FROM bulletin_attachments WHERE id = ?`,
      ['att_retention_cap']
    );
    expect(Number(meta.rows[0].size_bytes)).toBe(1234);
    expect(Number(meta.rows[0].ref_count)).toBe(1);
    await query(`DELETE FROM bulletin_attachments WHERE id = ?`, ['att_retention_cap']);
    await query(`DELETE FROM chat_attachments WHERE id = ?`, [`att_${stamp}`]);
    await query(`DELETE FROM chat_messages WHERE id = ?`, [`msg_${stamp}`]);
    await query(`DELETE FROM chat_channels WHERE id = ?`, [`ch_${stamp}`]);
  });

  it('hardDelete はユーザーを物理削除し一覧から消す', async () => {
    const tempId = 'harddel_user';
    const hashRes = await query(`SELECT password_hash FROM users WHERE id = 'kyomu01'`);
    await query(`DELETE FROM posts WHERE author_id = ?`, [tempId]);
    await query(`DELETE FROM users WHERE id = ?`, [tempId]);
    await query(
      `INSERT INTO users (id, name, role, staff_code, password_hash, is_active, created_at)
       VALUES (?, '削除テスト', 'TEACHER', 'T8888888', ?, true, CURRENT_TIMESTAMP)`,
      [tempId, hashRes.rows[0].password_hash]
    );
    await query(
      `INSERT INTO posts (id, title, content, author_id, posted_at, is_deleted)
       VALUES ('harddel_post', '削除テスト掲示', '本文', ?, CURRENT_TIMESTAMP, 0)`,
      [tempId]
    );

    const ok = await userModel.hardDelete(tempId);
    expect(ok).toBe(true);
    const countAfter = (await query(`SELECT COUNT(*) AS n FROM users WHERE id = ?`, [tempId])).rows[0].n;
    expect(Number(countAfter)).toBe(0);
    const posts = await query(`SELECT COUNT(*) AS n FROM posts WHERE author_id = ?`, [tempId]);
    expect(Number(posts.rows[0].n)).toBe(0);
    const listed = await userModel.listAll();
    expect(listed.map((u) => u.id)).not.toContain(tempId);
    await query(`DELETE FROM audit_logs WHERE user_id = ?`, [tempId]);
  });
});



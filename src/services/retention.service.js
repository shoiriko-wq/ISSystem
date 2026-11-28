/**
 * ISSystem Retention Service (仕様書 §7.2・§9)
 * 保持期間超過のテキスト・添付ファイル・空チャット部屋を削除する。
 * cron Maintenance (src/utils/cron.jobs.js) が毎日 3:10 に実行する。
 *
 * 順序が効果を決める: 実体ファイルは FK では消えないため
 * ①対象の stored_name を SELECT → ②実体を unlink → ③親行を DELETE (cascade) の順で行う。
 * 日数 0 は「無効＝無制限」を意味する（既定は config.limits に実測値）。
 */

import fs from 'fs';
import path from 'path';
import config from '../../config/default.js';
import { query } from '../../config/database.js';
import auditModel from '../models/audit.model.js';

/** 保持日数 → 削除境界 timestamp (Postgres 文字列リテラル用) */
export function cutoffDate(days) {
  const ms = Date.now() - Math.max(0, Number(days) || 0) * 86400000;
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** 実体ファイルの unlink (stored_name は base name のみ許容) */
function unlinkFiles(storedNames, dryRun) {
  const dir = path.resolve(config.storage.uploadDir);
  let removed = 0;
  for (const name of storedNames) {
    if (!name) continue;
    const base = path.basename(String(name));
    if (!base || base.includes('..')) continue;
    const full = path.join(dir, base);
    try {
      if (dryRun) {
        removed += 1;
      } else {
        fs.unlinkSync(full);
        removed += 1;
      }
    } catch (err) {
      console.warn('[Retention] 実体ファイル削除失敗:', base, err.message);
    }
  }
  return removed;
}

/**
 * テキスト（本文）を保持期間で削除する。添付メタ行は cascade で親と消えるため
 * 実体ファイルを先に unlink する。日数 0 は無効（無制限）。
 */
export async function purgeText(opts) {
  const { table, dateCol, days, attachmentTable = null,
    attachmentParentCol = 'message_id', dryRun } = opts;
  if (!days) return { skipped: true, rows: 0, files: 0 };

  const cutoff = cutoffDate(days);
  const joinSql = attachmentTable
    ? `LEFT JOIN ${attachmentTable} a ON a.${attachmentParentCol} = t.id` : '';
  const res = await query(
    `SELECT t.id${attachmentTable ? ', a.stored_name' : ''}
     FROM ${table} t ${joinSql}
     WHERE CAST(t.${dateCol} AS DATE) < CAST(? AS DATE)
     LIMIT 5000`,
    [cutoff]
  );
  const rows = res.rows || [];
  const ids = [...new Set(rows.map((r) => r.id).filter(Boolean))];
  if (ids.length === 0) return { skipped: false, rows: 0, files: 0, cutoff };

  const unlinkable = await filterUnlinkableNames(rows.map((r) => r.stored_name), ids);
  const files = unlinkFiles(unlinkable, dryRun);
  if (!dryRun) {
    await query(`DELETE FROM ${table} WHERE id = ANY(?)`, [ids]);
  }
  return { skipped: false, rows: ids.length, files, cutoff };
}


/**
 * 削除バッチ外に実体参照が残っている stored_name を除外する (dedup 実体保護)
 * @param {Array<string>} storedNames
 * @param {Array<string>} excludeIds 同一バッチで消える行 ID
 */
async function filterUnlinkableNames(storedNames, excludeIds) {
  const names = [...new Set(storedNames.filter(Boolean))];
  if (names.length === 0) return [];
  const ids = (excludeIds || []).map((v) => String(v || '')).filter(Boolean);
  const res = await query(
    `SELECT stored_name FROM bulletin_attachments
      WHERE stored_name = ANY(?) AND file_removed_at IS NULL AND NOT (id = ANY(?))
     UNION
     SELECT stored_name FROM chat_attachments
      WHERE stored_name = ANY(?) AND file_removed_at IS NULL AND NOT (id = ANY(?))`,
    [names, ids, names, ids]
  );
  const live = new Set((res.rows || []).map((r) => r.stored_name));
  return names.filter((n) => !live.has(n));
}

/**
 * 添付ファイルの実体だけを期限で削除する（メタ行は本文と同じ期限で残す）。
 * UI は 404 (upload.service.js) で「実体が見つかりません」と応答する。
 */
export async function purgeFiles(opts) {
  const { table, parentTable, parentCol, parentDateCol, days, dryRun } = opts;
  if (!days) return { skipped: true, files: 0 };

  const daysInt = Math.max(1, Math.floor(Number(days) || 1));
  // 期限はファイルごとに保存 (file_expires_at)。旧行は親の起算日 + 保持日数で計算する。
  const res = await query(
    `SELECT a.id, a.stored_name
     FROM ${table} a
     JOIN ${parentTable} p ON p.id = a.${parentCol}
     WHERE a.file_removed_at IS NULL
       AND COALESCE(a.file_expires_at, p.${parentDateCol} + INTERVAL '${daysInt} days') <= CURRENT_TIMESTAMP
     LIMIT 5000`,
    []
  );
  const rows = res.rows || [];
  if (rows.length === 0) return { skipped: false, files: 0 };

  const ids = rows.map((r) => r.id);
  const unlinkable = await filterUnlinkableNames(rows.map((r) => r.stored_name), ids);
  const removed = unlinkFiles(unlinkable, dryRun);
  if (!dryRun) {
    await query(`UPDATE ${table} SET file_removed_at = CURRENT_TIMESTAMP
     WHERE id = ANY(?)`, [ids]);
  }
  return { skipped: false, files: removed };
}

/**
 * チャット部屋: 本文が尽きた部屋をアーカイブ (is_active=false) し、
 * アーカイブ済みで本文ゼロ・メンバー非在席の部屋だけを DELETE する。
 * chat_messages は channel_id ON DELETE CASCADE なので本文が残るうちは部屋を消さない。
 */
export async function purgeEmptyChannels(dryRun) {
  const res = await query(
    `SELECT c.id, c.is_active,
            (SELECT COUNT(*) FROM chat_messages m WHERE m.channel_id = c.id) AS msgs,
            (SELECT COUNT(*) FROM chat_channel_members cm WHERE cm.channel_id = c.id
              AND COALESCE(cm.is_active, 1) = 1) AS active_members
     FROM chat_channels c
     ORDER BY c.created_at ASC
     LIMIT 500`
  );
  const archive = [];
  const destroy = [];
  for (const row of res.rows || []) {
    if (Number(row.msgs || 0) > 0) continue;
    // メンバーが在席する空部屋はアーカイブだけ（履歴と部屋を残す）。
    // アーカイブ済み（is_active=false）でメンバー非在席の部屋だけを DELETE する。
    if (Number(row.active_members || 0) > 0) {
      if (String(row.is_active) !== 'false') archive.push(row.id);
    } else {
      destroy.push(row.id);
    }
  }

  if (!dryRun) {
    if (archive.length > 0) {
      await query(`UPDATE chat_channels SET is_active = false WHERE id = ANY(?)`, [archive]);
    }
    if (destroy.length > 0) {
      await query(`DELETE FROM chat_channels WHERE id = ANY(?)`, [destroy]);
    }
  }
  return { archived: archive.length, deleted: destroy.length };
}

/** data/uploads の使用量レポート（quota 監視・cron ログ） */
export async function capacityReport() {
  const res = await query(
    `SELECT
       (SELECT COALESCE(SUM(size_bytes), 0) FROM bulletin_attachments
         WHERE file_removed_at IS NULL) AS bulletin_bytes,
       (SELECT COUNT(*) FROM bulletin_attachments WHERE file_removed_at IS NULL) AS bulletin_files,
       (SELECT COALESCE(SUM(size_bytes), 0) FROM chat_attachments
         WHERE file_removed_at IS NULL) AS chat_bytes,
       (SELECT COUNT(*) FROM chat_attachments WHERE file_removed_at IS NULL) AS chat_files`
  );
  const r = res.rows[0] || {};
  const liveBytes = Number(r.bulletin_bytes || 0) + Number(r.chat_bytes || 0);
  return {
    bulletinFiles: Number(r.bulletin_files || 0),
    chatFiles: Number(r.chat_files || 0),
    liveBytes,
    liveMb: Math.round((liveBytes / 1048576) * 10) / 10,
    quotaMb: Math.round((config.storage.totalQuotaBytes / 1048576) * 10) / 10,
    overQuota: liveBytes > config.storage.totalQuotaBytes,
  };
}

/**
 * 保持期間パージの実行 (cron 毎日 3:10)。ドメインごとに config.limits の日数を使う。
 * @param {import('socket.io').Server} [io]
 */
export async function runRetentionPurge(io = null) {
  const dryRun = config.limits.purgeDryRun;
  const limits = config.limits;
  const out = { dryRun, domains: {} };

  // 1. 実体ファイルを先に消す（チャット添付 1ヶ月、掲示添付 10年）
  out.domains.chatFiles = await purgeFiles({
    table: 'chat_attachments', parentTable: 'chat_messages',
    parentCol: 'message_id', parentDateCol: 'created_at',
    days: limits.chatFileRetentionDays, dryRun,
  });
  out.domains.bulletinFiles = await purgeFiles({
    table: 'bulletin_attachments', parentTable: 'posts',
    parentCol: 'post_id', parentDateCol: 'posted_at',
    days: limits.bulletinFileRetentionDays, dryRun,
  });

  // 2. 本文（テキスト）
  out.domains.chatMessages = await purgeText({
    table: 'chat_messages', dateCol: 'created_at', days: limits.chatRetentionDays,
    attachmentTable: 'chat_attachments', attachmentParentCol: 'message_id', dryRun,
  });
  out.domains.posts = await purgeText({
    table: 'posts', dateCol: 'posted_at', days: limits.bulletinRetentionDays,
    attachmentTable: 'bulletin_attachments', attachmentParentCol: 'post_id', dryRun,
  });
  out.domains.schedules = await purgeText({
    table: 'school_schedules', dateCol: 'event_date',
    days: limits.scheduleRetentionDays, dryRun,
  });
  out.domains.reservations = await purgeText({
    table: 'reservations', dateCol: 'target_date',
    days: limits.reservationRetentionDays, dryRun,
  });
  out.domains.approvals = await purgeText({
    table: 'approvals', dateCol: 'created_at',
    days: limits.approvalRetentionDays, dryRun,
  });
  out.domains.absences = await purgeText({
    table: 'absence_records', dateCol: 'record_date',
    days: limits.absenceRetentionDays, dryRun,
  });

  // 3. 本文の消えたチャット部屋（アーカイブ → 全消滅で部屋削除）
  out.domains.channels = await purgeEmptyChannels(dryRun);

  // 4. 容量レポート
  out.capacity = await capacityReport();

  const totalRows = Object.values(out.domains).reduce((s, d) => s + (d.rows || 0), 0);
  const totalFiles = Object.values(out.domains).reduce((s, d) => s + (d.files || 0), 0);
  const ch = out.domains.channels;
  console.log(
    `[Cron Retention] 保持期間パージ: 本文 ${totalRows} 行 / 実体ファイル ${totalFiles} 件 / ` +
    `部屋 アーカイブ ${ch.archived} 削除 ${ch.deleted} (dryRun=${dryRun}) ` +
    `添付使用量 ${out.capacity.liveMb}MB / quota ${out.capacity.quotaMb}MB`
  );
  if (out.capacity.overQuota) {
    console.warn(`[Cron Retention] data/uploads が quota を超過 (${out.capacity.liveMb}MB > ${out.capacity.quotaMb}MB)`);
    if (io) io.emit('admin:alert', { type: 'storage_quota', liveMb: out.capacity.liveMb, quotaMb: out.capacity.quotaMb });
  }

  await auditModel.logAction({
    userId: null,
    userName: 'SYSTEM',
    action: dryRun ? 'RETENTION_PREVIEW' : 'RETENTION_PURGE',
    resourceType: 'system',
    resourceId: 'retention',
    oldValue: null,
    newValue: JSON.stringify(out),
  });

  return out;
}

export default {
  cutoffDate, purgeText, purgeFiles, purgeEmptyChannels, capacityReport, runRetentionPurge,
};

/**
 * ISSystem Upload Service
 * multipart/form-data パース（Node 標準 Request/FormData API）と
 * 掲示板添付ファイルの検証・保存・削除を行う安全アップロード層
 */

import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'node:stream';
import config from '../../config/default.js';
import { query } from '../../config/database.js';
import { ApiError } from '../middlewares/error.middleware.js';

// 添付拡張子白名单（職員掲示板・チャット共用。2026-12-16 全面置換:
// bmp/svg/tsv/.kgs/.kgme は廃止し、音声 mp3/m4a/wav と映像 mp4 を追加）
const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.txt', '.md', '.csv',
  '.png', '.jpg', '.jpeg', '.gif', '.webp',
  '.zip',
  '.mp3', '.m4a', '.wav', '.mp4',
]);

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png', 'image/jpeg', 'image/gif', 'image/webp',
  'text/plain', 'text/markdown', 'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
  'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a',
  'audio/wav', 'audio/x-wav', 'audio/vnd.wave',
  'video/mp4',
  'application/octet-stream',
  'application/x-zip-compressed',
]);

/**
 * ファイル名をサニタイズ (パストラバーサル・制御文字対策)
 * @param {string} originalName
 */
export function sanitizeFileName(originalName) {
  const base = path.basename(String(originalName || 'file'));
  const cleaned = base
    .replace(/[\x00-\x1F]/g, '_')
    .replace(/\.\./g, '_')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim();
  return cleaned.length > 0 ? cleaned.substring(0, 120) : 'file';
}

/**
 * Express リクエストの multipart/form-data ボディを Web Request 経由で解析する
 * （外部依存なし: Node 標準 undici Request.formData() を使用）
 * @param {import('express').Request} req
 * @returns {Promise<FormData>}
 */
export async function parseMultipart(req) {
  const contentType = String(req.headers['content-type'] || '');

  if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
    throw new ApiError(415, 'multipart/form-data 形式でアップロードしてください。');
  }

  const headers = { 'content-type': contentType };
  if (req.headers['content-length']) {
    headers['content-length'] = String(req.headers['content-length']);
  }

  const webRequest = new Request(`http://${req.headers.host || 'localhost'}${req.originalUrl || req.url}`, {
    method: req.method,
    headers,
    body: Readable.toWeb(Readable.from(req)),
    duplex: 'half',
  });

  let form = null;
  try {
    form = await webRequest.formData();
  } catch (err) {
    throw new ApiError(400, `アップロードデータの解析に失敗しました: ${err.message}`);
  }
  return form;
}

/**
 * テキストフォームフィールドとファイルを分離して抽出する
 * @param {FormData} form
 */
export function extractFormParts(form) {
  const fields = {};
  const files = [];

  for (const [key, value] of form) {
    if (value instanceof File) {
      files.push({ key, file: value });
    } else {
      fields[key] = String(value);
    }
  }

  return { fields, files };
}

/**
 * 保存対象の絶対パス解決 (stored_name は UUID 由来の安全名のみ許容)
 * @param {string} storedName
 */
export function resolveStoredPath(storedName) {
  const base = path.basename(String(storedName || ''));
  if (!base || base.includes('..')) {
    throw new ApiError(400, '不正なファイル参照です。');
  }
  const rootDir = path.resolve(config.storage.uploadDir);
  const fullPath = path.join(rootDir, base);
  if (!fullPath.startsWith(rootDir)) {
    throw new ApiError(400, '不正なファイル参照です。');
  }
  return fullPath;
}

/**
 * クライアントへ返す添付メタデータ整形
 */
export function mapAttachment(row, kind = 'bulletin') {
  return {
    id: row.id,
    name: row.original_name,
    originalName: row.original_name,
    mime: row.mime_type,
    mimeType: row.mime_type,
    extension: row.extension,
    size: Number(row.size_bytes || 0),
    uploadedBy: row.uploaded_by,
    createdAt: row.created_at,
    contentHash: row.content_hash || null,
    fileRemovedAt: row.file_removed_at || null,
    fileExpiresAt: row.file_expires_at || null,
    downloadPath: kind === 'chat'
      ? `/chat/attachments/${row.id}`
      : `/bulletins/attachments/${row.id}`,
  };
}

/** 当月1日の日付文字列 (月次 quota の起算日) */
export function monthStartDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

/**
 * 同一内容 (sha256) の既存実体名を求める。実体消去済みの行は対象外 (dedup)。
 * @param {string} contentHash
 */
export async function findReusableStoredFile(contentHash) {
  if (!contentHash) return null;
  const res = await query(
    `SELECT stored_name FROM bulletin_attachments
      WHERE content_hash = ? AND file_removed_at IS NULL
     UNION ALL
     SELECT stored_name FROM chat_attachments
      WHERE content_hash = ? AND file_removed_at IS NULL
     LIMIT 1`,
    [contentHash, contentHash]
  );
  return res.rows[0]?.stored_name || null;
}

/**
 * 同一 content_hash を参照する未消去メタ行数 (disk 共有の実体参照カウンタ)
 * @param {string} contentHash
 * @param {Array<string>} excludeIds 数えない行 ID (削除対象・同一バッチ)
 */
export async function countLiveRefs(contentHash, excludeIds = []) {
  if (!contentHash) return 0;
  const ids = (Array.isArray(excludeIds) ? excludeIds : [excludeIds])
    .map((v) => String(v || '')).filter(Boolean);
  const res = await query(
    `SELECT (
       (SELECT COUNT(*) FROM bulletin_attachments
         WHERE content_hash = ? AND file_removed_at IS NULL AND NOT (id = ANY(?)))
       +
       (SELECT COUNT(*) FROM chat_attachments
         WHERE content_hash = ? AND file_removed_at IS NULL AND NOT (id = ANY(?)))
     ) AS n`,
    [contentHash, ids, contentHash, ids]
  );
  return Number(res.rows[0]?.n || 0);
}

/**
 * 同一 content_hash を共有する残りの未消去行の ref_count を 1 減らす (行削除後)
 * @param {string} contentHash
 * @param {string} deletedId
 */
export async function decrementSharedRefs(contentHash, deletedId) {
  if (!contentHash) return 0;
  let n = 0;
  for (const table of ['bulletin_attachments', 'chat_attachments']) {
    const res = await query(
      `UPDATE ${table} SET ref_count = GREATEST(ref_count - 1, 0)
       WHERE content_hash = ? AND file_removed_at IS NULL AND id <> ?`,
      [contentHash, String(deletedId)]
    );
    n += res.rowCount || 0;
  }
  return n;
}

/**
 * 実体 unlink の安全判定: 共有実体 (同一 content_hash) を使う他の未消去行が残るうちは消さない
 * @param {Object} row 削除対象の添付行 (content_hash / stored_name)
 * @param {Array<string>} batchIds 同時に file_removed_at 化する行 ID
 */
export async function canUnlinkStoredFile(row, batchIds = []) {
  if (!row?.content_hash) return true;
  const exclude = [row.id, ...batchIds];
  return (await countLiveRefs(row.content_hash, exclude)) === 0;
}

/**
 * アップロード quota 検証 (仕様書 §9)。
 * 月次: UPLOAD_MONTHLY_QUOTA_GB (既定 1GB/ユーザ)、総量: UPLOAD_TOTAL_QUOTA_GB (既定 500GB)。
 * 超過は 507 (Insufficient Storage)。実体が消された行 (file_removed_at) は分母に数えない。
 */
export async function checkUploadQuota(user, totalSize) {
  const monthly = Number(config.storage.monthlyQuotaBytes || 0);
  const total = Number(config.storage.totalQuotaBytes || 0);
  const userId = user && user.id ? user.id : null;

  if (monthly > 0) {
    const res = await query(
      `SELECT COALESCE(SUM(size_bytes), 0) AS used FROM (
         SELECT size_bytes FROM bulletin_attachments
          WHERE uploaded_by = ? AND file_removed_at IS NULL AND created_at >= CAST(? AS DATE)
         UNION ALL
         SELECT size_bytes FROM chat_attachments
          WHERE uploaded_by = ? AND file_removed_at IS NULL AND created_at >= CAST(? AS DATE)
       ) s`,
      [userId, monthStartDate(), userId, monthStartDate()]
    );
    const used = Number(res.rows[0]?.used || 0);
    if (used + totalSize > monthly) {
      throw new ApiError(507,
        `今月のアップロード容量上限 (${Math.round(monthly / 1048576)}MB) を超えます。` +
        ` 現在 ${Math.round(used / 1048576)}MB 使用。`);
    }
  }

  if (total > 0) {
    const live = await query(
      `SELECT COALESCE(SUM(size_bytes), 0) AS b FROM (
         SELECT size_bytes FROM bulletin_attachments WHERE file_removed_at IS NULL
         UNION ALL
         SELECT size_bytes FROM chat_attachments WHERE file_removed_at IS NULL
       ) s`
    );
    const liveBytes = Number(live.rows[0]?.b || 0);
    if (liveBytes + totalSize > total) {
      throw new ApiError(507,
        `ストレージ quota (${Math.round(total / 1048576)}MB) を超えます。` +
        ` 現在 ${Math.round(liveBytes / 1048576)}MB 使用。`);
    }
  }
  return { monthly, total };
}

/**
 * File エントリの検証・disk 保存・DB レコード作成
 * @param {Array<Object>} formFiles - [{ key, file }]
 * @param {Object} user - { id, name, role }
 * @param {import('../models/bulletin.model.js').bulletinModel} bulletinModel
 * @param {string|null} postId - 投稿 ID (null の場合は未紐付けで作成)
 * @returns {Promise<Array<Object>>}
 */
export async function saveFileEntries(formFiles, user, bulletinModel, postId = null, opts = {}) {
  const kind = opts.kind === 'chat' ? 'chat' : 'bulletin';
  const messageId = opts.messageId || null;
  const channelId = opts.channelId || null;
  const files = formFiles.map((f) => f.file).filter(Boolean);

  if (files.length === 0) {
    throw new ApiError(400, '添付ファイルが検出されませんでした。');
  }

  const maxFiles = Number(config.storage.maxFilesPerUpload || 10);
  if (files.length > maxFiles) {
    throw new ApiError(400, `添付ファイルは1回につき${maxFiles}件までです。`);
  }

  const uploadDir = path.resolve(config.storage.uploadDir);
  await fsp.mkdir(uploadDir, { recursive: true });

  const maxBytes = Number(config.storage.maxFileSize || 10485760);

  // 実体ファイルの保持期限 (ファイルは本文より早く消える。0 = 無制限 = NULL)
  const retentionDays = kind === 'chat'
    ? Number(config.limits.chatFileRetentionDays || 0)
    : Number(config.limits.bulletinFileRetentionDays || 0);
  const fileExpiresAt = retentionDays > 0
    ? new Date(Date.now() + retentionDays * 86400000).toISOString().slice(0, 19).replace('T', ' ')
    : null;

  // quota は実体を書き出す前に検証する (disk にゴミを残さない)
  const totalSize = files.reduce((s, f) => s + Number(f.size || 0), 0);
  await checkUploadQuota(user, totalSize);

  const saved = [];

  for (const file of files) {
    const safeName = sanitizeFileName(file.name);
    const ext = path.extname(safeName).toLowerCase();

    if (!ALLOWED_EXTENSIONS.has(ext)) {
      throw new ApiError(415, `許可されていないファイル形式です (${ext || '拡張子なし'}): ${safeName}`);
    }

    const mime = String(file.type || 'application/octet-stream').toLowerCase();
    if (!ALLOWED_MIME_TYPES.has(mime)) {
      throw new ApiError(415, `許可されていない MIME タイプです (${mime}): ${safeName}`);
    }

    const size = Number(file.size || 0);
    if (size <= 0) {
      throw new ApiError(400, `空のファイルは添付できません: ${safeName}`);
    }
    if (size > maxBytes) {
      throw new ApiError(413, `ファイルサイズが上限 (${Math.round(maxBytes / 1048576)}MB) を超えています: ${safeName}`);
    }

    const id = `att_${crypto.randomUUID()}`;
    const buffer = Buffer.from(await file.arrayBuffer());
    const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');

    // 同一内容 (sha256) の実体が既にあれば disk を共有する (disk 圧迫対策)
    const reusable = await findReusableStoredFile(contentHash);
    const storedName = reusable || `${id}${ext}`;
    const refCount = reusable ? (await countLiveRefs(contentHash)) + 1 : 1;

    if (!reusable) {
      await fsp.writeFile(path.join(uploadDir, storedName), buffer);
    }

    const row = {
      id,
      post_id: kind === 'bulletin' ? (postId || null) : null,
      message_id: kind === 'chat' ? messageId : null,
      channel_id: kind === 'chat' ? channelId : null,
      original_name: safeName,
      stored_name: storedName,
      mime_type: mime,
      extension: ext,
      size_bytes: size,
      content_hash: contentHash,
      ref_count: refCount,
      file_expires_at: fileExpiresAt,
      uploaded_by: user && user.id ? user.id : null,
    };

    await bulletinModel.createAttachment(row);
    saved.push(mapAttachment(row, kind));
  }

  return saved;
}

/**
 * アップロードされた全ファイルを検証し、disk + DB に保存する
 * @param {import('express').Request} req
 * @param {Object} user - { id, name, role }
 * @param {import('../models/bulletin.model.js').bulletinModel} bulletinModel
 * @returns {Promise<Array<Object>>} 保存された添付メタデータ一覧
 */
export async function saveUploadedFiles(req, user, bulletinModel) {
  const form = await parseMultipart(req);
  const { files } = extractFormParts(form);
  return saveFileEntries(files, user, bulletinModel);
}

/**
 * 添付ファイルの実体読み込み (存在検証込み)
 * @param {Object} attachmentRow - models から取得した行
 */
export function getAttachmentStream(attachmentRow) {
  const fullPath = resolveStoredPath(attachmentRow.stored_name);
  if (!fs.existsSync(fullPath)) {
    throw new ApiError(404, '添付ファイルの実体が見つかりません。削除済み可能性があります。');
  }
  return fs.createReadStream(fullPath);
}

/**
 * 添付ファイル実体の削除 (DB 行削除は呼び出し側で実施)
 * @param {string} storedName
 */
export async function removeStoredFile(storedName) {
  const fullPath = resolveStoredPath(storedName);
  try {
    await fsp.unlink(fullPath);
    return true;
  } catch (err) {
    console.warn('[UploadService] 実体ファイル削除失敗:', err.message);
    return false;
  }
}

export default {
  sanitizeFileName,
  parseMultipart,
  extractFormParts,
  saveFileEntries,
  saveUploadedFiles,
  resolveStoredPath,
  getAttachmentStream,
  removeStoredFile,
  canUnlinkStoredFile,
  findReusableStoredFile,
  countLiveRefs,
  checkUploadQuota,
  monthStartDate,
  mapAttachment,
};


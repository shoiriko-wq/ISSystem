/**
 * ISSystem 校内行事 CSV 一括登録 Service
 *
 * 2026-12-17 追加:
 *  - カレンダーの行事を CSV で一括登録する。`POST /api/schedules/import/preview` (検証) →
 *    `POST /api/schedules/import/commit` (確定) の2段階。
 *  - 列: title (必須・30字以内), event_date (必須・YYYY-MM-DD), start_time (HH:MM),
 *    end_time (HH:MM), category (カテゴリ名・任意), target_grade (1〜6・任意), description (任意)。
 *  - category は schedule_categories の名前 (大文字小文字・前後空白を無視) と突合し ID へ解決する。
 *    名前が見つからない行はエラー行 (登録不可)。カテゴリ空欄の行はカテゴリなしで作成する。
 *  - commit は検証済み行を scheduleService.createSchedule() 経由で1行ずつ登録する。
 *    監査 CREATE_SCHEDULE は createSchedule 側の既存動作に乗る。
 *  - 権限: 全ログインユーザー (行事の単発登録 POST /api/schedules と同じ authenticateToken のみ)。
 *  - プレビュー ID はランダム128bit・有効期限15分・1発行者あたり最大5件・消費済みは再利用不可。
 *  - 1回100行まで (base64 展開後の 256KB 上限は controller 側)。
 */

import crypto from 'crypto';
import scheduleModel from '../models/schedule.model.js';
import scheduleService from './schedule.service.js';
import { parseCsv } from '../../scripts/seed-data.js';
import { ApiError } from '../middlewares/error.middleware.js';

/** CSV の必須列 (行事名・日付) */
export const REQUIRED_COLUMNS = ['title', 'event_date'];

/** 全列 (テンプレートの列順) */
export const TEMPLATE_COLUMNS = ['title', 'event_date', 'start_time', 'end_time', 'category', 'target_grade', 'description'];

/** プレビューの有効期限 (分), 1発行者の同時保持数, 1回の登録の行数上限, 行事名の表示上限 */
export const PREVIEW_TTL_MINUTES = 15;
export const PREVIEW_MAX_PER_ISSUER = 5;
export const IMPORT_MAX_ROWS = 100;
export const TITLE_MAX = 30;

// プレビュー staging (メモリ内・プロセス再起動で消える)
const previews = new Map();

function sweepPreviews() {
  const now = Date.now();
  for (const [id, p] of previews) {
    if (p.expiresAt.getTime() < now) previews.delete(id);
  }
}

/** 日付の検証 (YYYY-MM-DD・実在日付) */
function validateDate(raw) {
  const s = String(raw ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '日付は YYYY-MM-DD 形式で入力してください。';
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return '日付が実在する日ではありません。';
  }
  return null;
}

/** 時刻の検証 (HH:MM・空欄は許容) */
function validateTime(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) return '時刻は HH:MM (24時間表記) で入力してください。';
  return null;
}

/** 学年の検証 (1〜6・空欄は全学年) */
function validateGrade(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1 || n > 6) return '学年は 1〜6 の整数で入力してください。';
  return null;
}

/**
 * CSV テキストを行オブジェクト集合へ変換する。
 * 列名は trim + 小文字へ正規化し、`#` で始まる行と空行は無視する (seed と同一規則)。
 */
export function csvToRows(text) {
  const raw = parseCsv(text);
  if (raw.length === 0) throw new ApiError(400, 'CSV にデータ行がありません。');
  const normalized = raw.map((row) => {
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      out[String(k).trim().toLowerCase()] = String(v ?? '').trim();
    }
    return out;
  });
  const headers = Object.keys(raw[0] || {});
  const missing = REQUIRED_COLUMNS.filter((c) => !headers.includes(c));
  if (missing.length > 0) {
    throw new ApiError(400, `必須列が不足しています: ${missing.join(', ')} (列名: ${TEMPLATE_COLUMNS.join(',')})`);
  }
  if (normalized.length > IMPORT_MAX_ROWS) {
    throw new ApiError(400, `1回の登録は ${IMPORT_MAX_ROWS} 行までです。`);
  }
  return normalized;
}

/**
 * 行を検証する。category はカテゴリ名→ID へ解決する (名前不一致はエラー行)。
 * @param {Array<Object>} rows csvToRows の出力
 * @param {Array<Object>} categories scheduleModel.getCategories() の出力
 */
export function validateRows(rows, categories) {
  return rows.map((row, i) => {
    const errors = [];
    const title = String(row.title ?? '').trim();
    if (!title) errors.push('行事名 (title) は必須です。');
    else if (title.length > TITLE_MAX) errors.push(`行事名は${TITLE_MAX}文字以内です。`);

    const dateErr = validateDate(row.event_date);
    if (dateErr) errors.push(dateErr);

    const startErr = validateTime(row.start_time);
    if (startErr) errors.push(startErr);

    const endErr = validateTime(row.end_time);
    if (endErr) errors.push(endErr);

    if (!startErr && !endErr && row.start_time && row.end_time && row.end_time < row.start_time) {
      errors.push('終了時刻は開始時刻より後にしてください。');
    }

    const gradeErr = validateGrade(row.target_grade);
    if (gradeErr) errors.push(gradeErr);

    const catName = String(row.category ?? '').trim();
    let categoryId = null;
    let categoryName = null;
    if (catName) {
      const matched = categories.find((c) => String(c.name).trim().toUpperCase() === catName.toUpperCase());
      if (matched) {
        categoryId = Number(matched.id);
        categoryName = matched.name;
      } else {
        errors.push(`カテゴリ「${catName}」がマスタにありません。`);
      }
    }

    return {
      row_no: i + 1,
      valid: errors.length === 0,
      errors,
      title,
      event_date: String(row.event_date ?? '').trim(),
      start_time: String(row.start_time ?? '').trim() || null,
      end_time: String(row.end_time ?? '').trim() || null,
      category: categoryName,
      category_id: categoryId,
      target_grade: row.target_grade ? Number(row.target_grade) : null,
      description: String(row.description ?? '').trim()
    };
  });
}

/** プレビューを作成する (DB 書き込みなし) */
export async function createPreview(csvText, user, fileName) {
  sweepPreviews();
  const issuerKey = String(user.id ?? user.staff_code ?? 'unknown');
  const mine = Array.from(previews.values()).filter((p) => p.issuerKey === issuerKey);
  if (mine.length >= PREVIEW_MAX_PER_ISSUER) {
    throw new ApiError(429, `未消費のプレビューが ${PREVIEW_MAX_PER_ISSUER} 件あります。確定するか取り消してください。`);
  }

  const rows = csvToRows(csvText);
  const categories = await scheduleModel.getCategories();
  const validated = validateRows(rows, categories);

  const previewId = crypto.randomBytes(16).toString('hex');
  const expiresAt = new Date(Date.now() + PREVIEW_TTL_MINUTES * 60 * 1000);
  previews.set(previewId, { issuerKey, rows: validated, expiresAt, fileName: String(fileName || '').slice(0, 120) });

  const validRows = validated.filter((r) => r.valid);
  return {
    preview_id: previewId,
    total_rows: validated.length,
    valid_rows: validRows.length,
    invalid_rows: validated.length - validRows.length,
    rows: validated,
    expiresAt: expiresAt.toISOString()
  };
}

/** 承認行を確定する (createSchedule 経由・行ごとに監査 CREATE_SCHEDULE) */
export async function commitImport(previewId, rowNos, user) {
  sweepPreviews();
  const preview = previews.get(previewId);
  if (!preview) throw new ApiError(400, 'プレビューが見つからないか期限切れです。CSV をアップロードし直してください。');
  const issuerKey = String(user.id ?? user.staff_code ?? 'unknown');
  if (preview.issuerKey !== issuerKey) throw new ApiError(403, '自分のプレビューのみ確定できます。');
  if (preview.expiresAt.getTime() < Date.now()) {
    previews.delete(previewId);
    throw new ApiError(400, 'プレビューの有効期限 (15分) を超えました。');
  }

  const byNo = new Map(preview.rows.map((r) => [r.row_no, r]));
  const targets = [];
  for (const n of rowNos) {
    const r = byNo.get(Number(n));
    if (!r) throw new ApiError(400, '存在しない行番号が含まれています。');
    targets.push(r);
  }
  const invalid = targets.filter((r) => !r.valid);
  if (invalid.length > 0) throw new ApiError(400, '登録不可の行が含まれています。');

  const created = [];
  for (const r of targets) {
    const schedule = await scheduleService.createSchedule(
      {
        title: r.title,
        event_date: r.event_date,
        start_time: r.start_time,
        end_time: r.end_time,
        description: r.description || null,
        target_grade: r.target_grade,
        category_ids: r.category_id !== null ? [r.category_id] : undefined
      },
      user
    );
    created.push(schedule);
  }

  previews.delete(previewId);
  return { created_count: created.length, schedules: created };
}

/** プレビューを取り消す (実データ不変) */
export async function cancelImport(previewId, user) {
  const preview = previews.get(previewId);
  if (!preview) throw new ApiError(400, 'プレビューが見つからないか期限切れです。');
  const issuerKey = String(user.id ?? user.staff_code ?? 'unknown');
  if (preview.issuerKey !== issuerKey) throw new ApiError(403, '自分のプレビューのみ取り消せます。');
  previews.delete(previewId);
  return { cancelled: true };
}

/** テンプレート CSV (UTF-8 BOM + LF) */
export function buildTemplateCsv() {
  const sample = [
    '中間考査(第1日)',
    '2027-02-15',
    '09:00',
    '11:30',
    '１学年',
    '1',
    '体育館も使用'
  ];
  const escapeCell = (v) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const csvText = `\uFEFF${TEMPLATE_COLUMNS.join(',')}
${sample.map(escapeCell).join(',')}
`;
  return { headers: TEMPLATE_COLUMNS, sample, csvText, fileName: 'schedules-import-template.csv' };
}

/** テスト・検証用: staging の状態 */
export function previewStats() {
  sweepPreviews();
  return { count: previews.size, ttlMinutes: PREVIEW_TTL_MINUTES, maxPerIssuer: PREVIEW_MAX_PER_ISSUER, maxRows: IMPORT_MAX_ROWS };
}

export const scheduleImportService = {
  createPreview,
  commitImport,
  cancelImport,
  csvToRows,
  validateRows,
  buildTemplateCsv,
  previewStats,
  REQUIRED_COLUMNS,
  TEMPLATE_COLUMNS
};

export default scheduleImportService;

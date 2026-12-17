/**
 * ISSystem 校内行事 CSV 一括登録 Controller
 * src/services/schedule-import.service.js の API を呼ぶ
 *
 * POST /api/schedules/import/preview : CSV を検証し preview_id と行の合否を返す (DB 書き込みなし)
 * POST /api/schedules/import/commit  : 承認行を createSchedule() 経由で1件ずつ登録
 * POST /api/schedules/import/cancel  : プレビューを破棄 (実データ不変)
 * GET  /api/schedules/import/template: テンプレート CSV の定義とサンプル行
 * 権限: 全ログインユーザー (行事の単発登録と同じ authenticateToken のみ)。
 */
import scheduleImportService from '../services/schedule-import.service.js';

// base64 デコード後の CSV 上限 (user-import と同じ 256KB)
const MAX_CSV_BYTES = 256 * 1024;

function decodeCsv(csvBase64) {
  const text = String(csvBase64 ?? '');
  if (!text) return null;
  const buf = Buffer.from(text, 'base64');
  if (buf.length > MAX_CSV_BYTES) return null;
  return buf.toString('utf-8');
}

export const scheduleImportController = {
  /**
   * プレビュー検証
   * POST /api/schedules/import/preview
   */
  async preview(req, res, next) {
    try {
      const { csvBase64, fileName } = req.body;
      if (!csvBase64) {
        return res.status(400).json({ success: false, message: 'CSVデータ (csvBase64) が空です。' });
      }
      const csvText = decodeCsv(csvBase64);
      if (csvText === null) {
        return res.status(413).json({ success: false, message: 'CSV が大きすぎます (base64 展開後 256KB 以下にしてください)。' });
      }
      const result = await scheduleImportService.createPreview(csvText, req.user, String(fileName || '').slice(0, 120));
      return res.status(200).json({ success: true, message: 'CSV を検証しました。登録行を承認して確定してください。', ...result });
    } catch (error) {
      next(error);
    }
  },

  /**
   * 確定 (createSchedule 経由で監査・socket は既存動作に乗る)
   * POST /api/schedules/import/commit
   */
  async commit(req, res, next) {
    try {
      const { preview_id, rows } = req.body;
      if (!preview_id || typeof preview_id !== 'string') {
        return res.status(400).json({ success: false, message: 'preview_id が指定されていません。CSV をアップロードしてください。' });
      }
      if (!Array.isArray(rows) || rows.length === 0) {
        return res.status(400).json({ success: false, message: '登録する行 (rows) を選択してください。' });
      }
      const rowNos = rows.map((n) => Number(n));
      if (rowNos.some((n) => !Number.isInteger(n) || n < 1)) {
        return res.status(400).json({ success: false, message: 'rows は CSV 行番号の正整数配列です。' });
      }
      const result = await scheduleImportService.commitImport(preview_id, rowNos, req.user);
      return res.status(201).json({
        success: true,
        message: `${result.created_count}件の行事を登録しました。`,
        ...result
      });
    } catch (error) {
      next(error);
    }
  },

  /**
   * 取り消し (実データ不変)
   * POST /api/schedules/import/cancel
   */
  async cancel(req, res, next) {
    try {
      const { preview_id } = req.body;
      if (!preview_id || typeof preview_id !== 'string') {
        return res.status(400).json({ success: false, message: 'preview_id が指定されていません。' });
      }
      const result = await scheduleImportService.cancelImport(preview_id, req.user);
      return res.status(200).json({ success: true, message: 'プレビューを取り消しました。', ...result });
    } catch (error) {
      next(error);
    }
  },

  /**
   * テンプレート CSV
   * GET /api/schedules/import/template
   */
  async getTemplate(req, res) {
    const t = scheduleImportService.buildTemplateCsv();
    return res.status(200).json({
      success: true,
      headers: t.headers,
      sample: t.sample,
      csvText: t.csvText,
      required_columns: scheduleImportService.REQUIRED_COLUMNS
    });
  }
};

export default scheduleImportController;
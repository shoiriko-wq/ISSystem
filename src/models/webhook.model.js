/**
 * ISSystem Bulletin Webhook Settings Data Access Model
 * bulletin_webhook_settings（単一行設定・id=1）の PostgreSQL データ操作
 * 設定（有効・送信先URL・ヘッダー・JSONテンプレート・タイムアウト）は systemadmin (ADMIN) 限定で編集される
 */

import { query } from '../../config/database.js';

export const webhookModel = {
  /**
   * 設定行の取得（id=1。未作成なら null）
   */
  async getSettings() {
    const result = await query('SELECT * FROM bulletin_webhook_settings WHERE id = 1');
    return result.rows[0] || null;
  },

  /**
   * 設定行の upsert（id=1 固定。CHECK (id = 1) で単一行を保証）
   * @param {Object} p - { enabled, endpointUrl, headersJson, payloadTemplate, timeoutSeconds, updatedBy }
   */
  async upsertSettings(p = {}) {
    const result = await query(
      `INSERT INTO bulletin_webhook_settings
         (id, enabled, endpoint_url, headers_json, payload_template, timeout_seconds, updated_by, updated_at)
       VALUES (1, $1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
       ON CONFLICT (id) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         endpoint_url = EXCLUDED.endpoint_url,
         headers_json = EXCLUDED.headers_json,
         payload_template = EXCLUDED.payload_template,
         timeout_seconds = EXCLUDED.timeout_seconds,
         updated_by = EXCLUDED.updated_by,
         updated_at = CURRENT_TIMESTAMP
       RETURNING *`,
      [
        Boolean(p.enabled),
        p.endpointUrl || null,
        p.headersJson || null,
        p.payloadTemplate,
        Number(p.timeoutSeconds),
        p.updatedBy || null,
      ]
    );
    return result.rows[0];
  },
};

export default webhookModel;
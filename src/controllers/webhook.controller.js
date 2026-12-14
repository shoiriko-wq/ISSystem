/**
 * ISSystem Bulletin Webhook Settings Controller
 * 掲示 Webhook 通知設定の API (systemadmin=ADMIN 限定・ルート側 requireAdminRole)。
 * GET/PUT /api/bulletins/webhook/settings, POST .../reset-template, POST .../test
 */
import { webhookService } from '../services/webhook.service.js';

export const webhookController = {
  /** GET /api/bulletins/webhook/settings — 設定取得 (ADMIN) */
  async getSettings(req, res, next) {
    try {
      const settings = await webhookService.getSettings();
      res.json({ success: true, data: settings, settings });
    } catch (err) {
      next(err);
    }
  },

  /** PUT /api/bulletins/webhook/settings — 設定更新 (ADMIN) */
  async updateSettings(req, res, next) {
    try {
      const settings = await webhookService.updateSettings(req.body || {}, req.user);
      res.json({ success: true, message: 'Webhook 通知設定を保存しました。', data: settings, settings });
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/bulletins/webhook/settings/reset-template — 既定テンプレート復元 (ADMIN) */
  async resetTemplate(req, res, next) {
    try {
      const settings = await webhookService.resetTemplate(req.user);
      res.json({ success: true, message: '既定テンプレート (Power Automate Adaptive Card) に戻しました。', data: settings, settings });
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/bulletins/webhook/settings/test — テンプレート送信テスト (ADMIN) */
  async testSend(req, res, next) {
    try {
      const result = await webhookService.testSend(req.user);
      res.json({
        success: true,
        message: result.ok ? `テスト送信が成功しました (HTTP ${result.status})` : `送信先が HTTP ${result.status} を返しました`,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  },
};

export default webhookController;
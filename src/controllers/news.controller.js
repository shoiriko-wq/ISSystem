/**
 * ISSystem Education News & System Health Controller
 * 外部教育ニュース・天気予報データ・システムヘルスチェックAPI
 */

import newsService from '../services/news.service.js';
import { ApiError } from '../middlewares/error.middleware.js';

export const newsController = {
  /**
   * 外部教育ニュース一覧の取得 (TTLキャッシュ適用)
   * GET /api/news
   */
  async getEducationNews(req, res, next) {
    try {
      const { refresh } = req.query;
      const forceRefresh = refresh === 'true';

      const result = await newsService.getEducationNews(forceRefresh);

      return res.status(200).json({
        success: true,
        cached: result.cached,
        lastFetchedAt: result.lastFetchedAt,
        items: result.items,
      });
    } catch (error) {
      next(error);
    }
  },

  /**
   * 地域別天気予報データの取得
   * GET /api/news/weather
   * locationCode は JMA 都道府県コードの上書き（既定は .env の config.weather.areaCode。
   * 緯度経度・表示地名・警報文言はサーバー設定の1値なので locationCode で変わらない）
   */
  async getWeatherForecast(req, res, next) {
    try {
      const { locationCode, refresh } = req.query;
      const forceRefresh = refresh === 'true';
      const code = String(locationCode ?? '').trim() || undefined;

      if (code && !/^\d{5,6}$/.test(code)) {
        throw new ApiError(400, 'locationCode は気象庁の都道府県コード（5〜6桁の数字）で指定してください');
      }

      const result = await newsService.getWeatherForecast(
        code,
        forceRefresh
      );

      return res.status(200).json({
        success: true,
        cached: result.cached,
        // 外部取得に失敗して設定値フォールバック（mock）で応答した場合は degraded を載せる
        ...(result.error ? { degraded: true } : {}),
        lastFetchedAt: result.lastFetchedAt,
        weather: result.weather,
      });
    } catch (error) {
      next(error);
    }
  },

  /**
   * 職員室トップ画面・ダッシュボードウィジェット用フィード統合取得
   * GET /api/news/dashboard-widget
   */
  async getDashboardWidgetFeed(req, res, next) {
    try {
      const feed = await newsService.getDashboardWidgetFeed();

      return res.status(200).json({
        success: true,
        data: feed,
      });
    } catch (error) {
      next(error);
    }
  },

  /**
   * システムヘルスチェック・稼働状況API
   * GET /api/news/health
   */
  async checkHealth(req, res, next) {
    try {
      const uptime = process.uptime();
      const memoryUsage = process.memoryUsage();

      return res.status(200).json({
        success: true,
        status: 'UP',
        system: 'ISSystem Backend API',
        timestamp: new Date().toISOString(),
        uptimeSeconds: Math.floor(uptime),
        memoryUsage: {
          rssMB: Math.round((memoryUsage.rss / 1024 / 1024) * 100) / 100,
          heapTotalMB: Math.round((memoryUsage.heapTotal / 1024 / 1024) * 100) / 100,
          heapUsedMB: Math.round((memoryUsage.heapUsed / 1024 / 1024) * 100) / 100,
        },
      });
    } catch (error) {
      next(error);
    }
  },

  /**
   * ニュース・天気予報キャッシュの強制全クリア (管理者向け)
   * POST /api/news/cache/clear
   */
  async clearCache(req, res, next) {
    try {
      const user = req.user;

      const result = await newsService.clearCache(user);

      return res.status(200).json({
        success: true,
        message: result.message,
      });
    } catch (error) {
      next(error);
    }
  },

  /**
   * 共有リンク一覧の取得（ピノックアップ教育ニュースに共有された記事URLとタイトル）
   * GET /api/news/links
   */
  async getSharedLinks(req, res, next) {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit, 10) : 50;

      const result = await newsService.getSharedLinks({ limit });

      return res.status(200).json({
        success: true,
        count: result.links.length,
        links: result.links,
      });
    } catch (error) {
      next(error);
    }
  },

  /**
   * 記事を共有する（ピノックアップ教育ニュースへリンクを追加する。チャット投稿はしない）
   * POST /api/news/links
   */
  async addSharedLink(req, res, next) {
    try {
      const url = req.body?.url || req.body?.articleUrl || req.body?.article_url;

      const { item, titleFrom } = await newsService.addSharedLink({ url, user: req.user });

      return res.status(201).json({
        success: true,
        data: item,
        link: item,
        titleFrom,
      });
    } catch (error) {
      next(error);
    }
  },

};

export default newsController;
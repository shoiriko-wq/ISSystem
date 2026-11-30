/**
 * ISSystem Scheduled Cron Jobs
 * 3分無操作編集ロックのバックグラウンド自動解放 & 外部教育ニュース/天気予報の定期TTL自動更新ジョブ
 */

import cron from 'node-cron';
import config from '../../config/default.js';
import auditModel from '../models/audit.model.js';
import newsService from '../services/news.service.js';
import { cleanupAccessLogs } from './access-log.js';
import { mailService } from '../services/mail.service.js';
import { runRetentionPurge } from '../services/retention.service.js';

/**
 * MAIL_ACTIVE_SYNC_MS を node-cron の実行周期へ変換する (15秒未満は 15秒へ丸める)
 * cron は接続中アカウント集合の照合（IDLE セッション開始/停止）だけ行う。実受信は常時 IDLE ループ (2026-11-14)
 */
export function mailPollCronPattern(intervalMs) {
  const seconds = Math.max(15, Math.round((intervalMs ?? 60000) / 1000));
  return seconds >= 60 ? '0 * * * * *' : `*/${seconds} * * * * *`;
}


/**
 * ISSystem 定期バックグラウンドタスクの初期化
 * @param {import('socket.io').Server} [io] - オプションのSocket.ioインスタンス (リアルタイム通知用)
 */
export function initializeCronJobs(io = null) {

  console.log('[Cron Jobs] 定期バックグラウンドタスクを初期化しています...');

  /**
   * 1. 無操作3分経過編集ロックの自動解放タスク
   * 実行周期: 毎分 (0秒時点)
   */
  cron.schedule('0 * * * * *', async () => {
    try {
      // 3分(180秒)以上更新がないアクティブな編集ロックを取得
      const expiredLocks = await auditModel.getExpiredEditingLocks(180);

      if (expiredLocks && expiredLocks.length > 0) {
        for (const lock of expiredLocks) {
          // DB上のロックを解放
          await auditModel.releaseEditingLock(lock.resource_type, lock.resource_id);

          console.log(
            `[Cron Lock Auto-Release] 無操作タイムアウトにより編集ロックを自動解放しました: ${lock.resource_type}:${lock.resource_id}`
          );

          // Socket.ioでリアルタイム全一斉通知 (クライアントの編集モード自動解除用)
          if (io) {
            io.emit('lock:status_changed', {
              resourceType: lock.resource_type,
              resourceId: lock.resource_id,
              isLocked: false,
              isTimeout: true,
              message: '3分間無操作のため、編集ロックがシステムにより自動解放されました。',
            });
          }
        }
      }
    } catch (error) {
      console.error('[Cron Job Error] 編集ロック自動解放処理中にエラーが発生しました:', error);
    }
  });

  /**
   * 2. 外部教育ニュース & 天気予報データの定期TTL自動更新タスク
   * 実行周期: 毎時0分 (1時間ごと)
   */
  cron.schedule('0 0 * * * *', async () => {
    try {
      console.log('[Cron News Refresher] 外部教育ニュースおよび天気予報データを自動更新しています...');

      // キャッシュを強制更新 (forceRefresh = true)。天気は設定地域（.env WEATHER_AREA_CODE）だけ
      await newsService.getEducationNews(true);
      const weatherResult = await newsService.getWeatherForecast(newsService.defaultLocationCode(), true);

      console.log('[Cron News Refresher] 教育ニュースおよび天気予報のキャッシュ更新が完了しました。');

      // ★ ピノックアップ教育ニュースのタイトル再取得（共有時にページが開けずドメイン名になった行だけ）
      //   学校の環境は学校プロキシ＋node --use-system-ca が必須（titleFetchEnvStatus が環境の揃い方を出す）
      const env = newsService.titleFetchEnvStatus();
      if (!env.ready) {
        console.warn('[Cron News Refresher] タイトル再取得をスキップ: プロキシ設定と --use-system-ca が揃っていない',
          JSON.stringify(env));
      } else {
        const refill = await newsService.refreshSharedLinkTitles({ limit: 20 });
        if (refill.checked > 0) {
          console.log(`[Cron News Refresher] ドメイン名タイトルの再取得: 対象=${refill.checked} 更新=${refill.updated} 失敗=${refill.failed}`);
        }
      }

      // 接続中のクライアントへリアルタイムプッシュ通知
      if (io) {
        io.emit('weather:updated', {
          weather: weatherResult.weather,
          lastFetchedAt: weatherResult.lastFetchedAt,
        });
        console.log('[Cron News Refresher] 接続中のクライアントへ天気情報の自動更新をブロードキャストしました。');
      }
    } catch (error) {
      console.error('[Cron Job Error] 外部ニュース・天気予報自動更新中にエラーが発生しました:', error);
    }
  });

  /**
   * 3. 古い監査ログ・アクセスログのクリーンアップタスク
   * 保持期間: AUDIT_RETENTION_DAYS (config.limits.auditRetentionDays、既定 90日)
   * 実行周期: 毎日深夜 3:00 AM
   */
  cron.schedule('0 0 3 * * *', async () => {
    const retentionDays = config.limits.auditRetentionDays;
    try {
      console.log(`[Cron Maintenance] ${retentionDays}日以上の監査ログ (audit_logs / system_audit_logs) を整理します...`);
      
      const cleanedCount = await auditModel.cleanOldAuditLogs(retentionDays);
      console.log(`[Cron Maintenance] 古い監査ログ ${cleanedCount} 件を正常にクリーンアップしました。`);
    } catch (error) {
      console.error('[Cron Job Error] 監査ログ定期クリーンアップ中にエラーが発生しました:', error);
    }

    // v3.0.8 (§15 #5): アクセスログファイル data/logs/access-*.log も同一日数で保持
    try {
      const removedFiles = cleanupAccessLogs(retentionDays);
      console.log(`[Cron Maintenance] 保持期間超過のアクセスログ ${removedFiles.length} ファイルを削除しました。`);
    } catch (error) {
      console.error('[Cron Job Error] アクセスログ定期クリーンアップ中にエラーが発生しました:', error);
    }
  });

  /**
   * 4. メール常時接続 (IMAP IDLE) のアクティブ照合タスク
   * 実行周期: MAIL_ACTIVE_SYNC_MS (既定 30000 = 30秒ごと)
   * 接続中ユーザのアカウントのみ常時接続し、開いている間の新着は IDLE が即受信する (2〜3秒)。
   * 本 cron はセッションの開始/停止の照合のみ行い、IMAP 取得はしない (実受信は IDLE ループ)。
   */
  const reconcilePattern = mailPollCronPattern(config.mail.activeSyncMs);

  cron.schedule(reconcilePattern, async () => {
    try {
      await mailService.reconcileActiveWatchCron(io);
    } catch (error) {
      console.error('[Cron Mail Watch] アクティブ監視の照合中にエラーが発生しました:', error);
    }
  });

  /**
   * 5. 古すぎるメール本文のクリーンアップ (本文は body_cache_days 日で本文のみ削除、ヘッダと添付メタは残す)
   * 実行周期: 毎日深夜 3:00 AM
   */
  cron.schedule('0 0 3 * * *', async () => {
    try {
      const result = await mailService.cleanupBodies();
      console.log(`[Cron Mail Cleanup] ${config.mail.bodyCacheDays}日超のメール本文 ${result.removed} 件を削除しました。`);
    } catch (error) {
      console.error('[Cron Job Error] メール本文クリーンアップ中にエラーが発生しました:', error);
    }
  });


  /**
   * 6. 保持期間パージ (仕様書 §7.2)
   * 実行周期: 毎日深夜 3:10 AM (監査ログ 3:00 とは別ジョブで競合させない)
   * 本文・実体ファイル・空チャット部屋を config.limits の保持日数で削除する。
   * RETENTION_DRY_RUN=true では削除せず対象件数と監査だけ出す。
   */
  cron.schedule('0 10 3 * * *', async () => {
    try {
      await runRetentionPurge(io);
    } catch (error) {
      console.error('[Cron Retention] 保持期間パージ中にエラーが発生しました:', error);
    }
  });


  console.log('[Cron Jobs] 全定期タスクの登録が完了しました。');
}

export default initializeCronJobs;

/**
 * PostgreSQL 接続エラーの日本語翻訳（初期設定CLI・サーバー起動・CAページ共通）
 * 2026-11-25: セットアップウィザード廃止に伴い src/services/setup.service.js から移した。
 */

/** pg の接続エラーを初心者向けの日本語案内へ翻訳する */
export const friendlyDbError = (msg) => {
  const m = String(msg || '');
  if (/password authentication failed/i.test(m))
    return 'PostgreSQL のユーザー名・パスワードが一致しません。.env の DB_USER と DB_PASSWORD を確認してください。';
  if (/database .* does not exist/i.test(m))
    return 'データベースが存在しません。`npm run db:create` と `npm run db:init` を実行してください。';
  if (/ECONNREFUSED|connect ETSC|getaddrinfo|ENOENT|stream sock/i.test(m))
    return 'PostgreSQL に接続できません。PostgreSQL が起動していること、.env の DB_HOST / DB_PORT（既定 5432）を確認してください。';
  if (/permis|denied|not allowed to connect/i.test(m))
    return 'PostgreSQL が接続を拒否しました。pg_hba.conf とサーバー管理者の権限を確認してください。';
  return m;
};

export default friendlyDbError;

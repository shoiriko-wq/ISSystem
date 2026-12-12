/**
 * Tailwind CSS v3.4.17 ビルド設定（2026-12-10: cdn.tailwindcss.com Play CDN → 自前ビルド配信へ切替）
 *
 * バージョン選定: Play CDN (cdn.tailwindcss.com) が実配信している 3.4.17 に完全ピン留め
 *   （curl -sI https://cdn.tailwindcss.com → 302 Location: /3.4.17 を実測）。
 *   v4 系は設定モデル（CSS ファースト）とデフォルト（border 色・パレット等）が異なるため、
 *   px 実測スイート 47 本が v3 出力に最適化された既存レイアウトを崩すリスクがあり不採用。
 * theme 拡張なし: 従来も index.html にインライン tailwind.config は存在せず Play CDN は
 *   既定設定で動作していた（grep 実測 2026-12-10）ため、カスタムクラス
 *   (bg-main/text-muted/badge 等) はすべて public/css/*.css 側の定義。
 * safelist 不要: 動的クラスはすべてソース内リテラルまたはソース内 lookup 表
 *   （CHIP_PALETTE/CAT_PALETTE/meta.bgClass 等・完全クラス文字列）であり、
 *   content スキャンで網羅（public/js 全体 grep 実測 2026-12-10）。
 */
export default {
  content: [
    './public/index.html',
    './public/js/**/*.js',
    './scripts/fixtures/*.html',
  ],
};
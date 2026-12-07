# 人間の環境での確認項目（human-checks）

スクリプトで自動化できない項目（実メールサーバー・OS 信頼ストア・2端末での socket 受信・人間の環境の通信環境など）の確認手順。コード起因の検証は README の §UI条 と `ISSystem仕様書.md` §14・§17 に実測値として記録する。第1〜6節（メール設定、2端末 socket 受信（第3節）、チャットのファイル添付（第6節））の運用は人間側で継続する。

## 第7節: 施設カテゴリタブの追加・削除 UI と socket 追従（2026-12-04 追加）

前提: `npm start`（HTTPS/WSS 3443）稼働、`npm run db:seed` 後、OS 信頼ストアに `certs/issystem-ca.crt` を登録済み、Chromium/Edge を 1280×900 で開く。ADMIN・KYOMU・TEACHER の3アカウントを使う（第3節と同じ2端末手順）。UI 側（chips・ADMIN 追加/削除・タイムラインとミニカレンダーの絞り込み）は `npm run test:ui:facility`（43項目 ALL PASSED）で自動化済み。人間は実画面の色分け・追従・2端末 socket を見る。

1. ADMIN（職員番号 T2026000）で施設予約画面を開き、日程バーの1行下の `#facility-cat-chip-row` を見る。チップは「すべて」＋カテゴリ10件の11個（ADMIN の「カテゴリ管理」区画のカテゴリ行数と一致）。**選択チップは accent 系实心（bg `--accent-soft`・枠 `--accent-border`・font-weight 700・ring 2px・☑、高 39px）、未選択チップは薄色（opacity 0.85・中立枠 `--border-main`・font-weight 500、高 36px）、全チップの角丸は完全円（`rounded-full`）で枠は 2px 実線**（§14 の寸法・色分けが目視で一致すること。`components.css` の破線は `readability.css` の `!important` 実線に負ける）。チップの件数数字はカテゴリの施設数（実測 すべて17・教室7・特別教室10・残り0）。
2. 端末A（ADMIN）で「カテゴリ管理」（`#facility-cat-admin-btn`）を開き、追加フォーム（`#facility-cat-add-form`・`#facility-cat-add-name`）へ日本語名だけ（例 `武道場検証カテゴリ`）を入れて追加 → code は `CAT_1` が自動採番され、ADMIN 一覧の行と削除ボタンが増える。端末B（ADMIN）の chips が**リロードなしで 11→12 へ追従**すること（socket `facility:master_changed` の `action:'category'`・`actionType:'created'`。B の DevTools console は error 0）。
3. `教室`（ROOM）を選ぶ → 選択チップが accent 系实心へ変わり「すべて」は薄色・中立枠へ戻る。タイムラインの施設行が ROOM の施設だけへ絞られ、ミニカレンダーの「●」は ROOM の予約件数だけになる（他カテゴリの ● は消える）。**チップの件数数字は施設数なのでカテゴリ選択で動かない**。
4. 施設が残る `教室`（ROOM、実測7件）を ADMIN 一覧の削除ボタンで消そうとする → **削除できない（API 409）がエラー toast になり、チップ数と ADMIN 一覧はそのまま**（削除で施設を移動しない＝施設を持つカテゴリは消せない。`その他`（OTHER）も seed 施設7件を持つので同じ）。
5. 追加した空カテゴリ（`武道場検証カテゴリ`）を削除 → chips が 12→11 へ戻り ADMIN 一覧も1減る。端末B へ `facility:master_changed`（`action:'category'`・`actionType:'deleted'`）が届き、B も同じ数へ追従（console 0 error）。
6. KYOMU と TEACHER でログインし、**「カテゴリ管理」ボタンが出ないこと**を確認（チップの閲覧・選択・絞り込みは全教職員に動く）。API は KYOMU/TEACHER の `POST /api/facilities/categories` と `DELETE /api/facilities/categories/:code` が 403（`test/facility.test.js` で検証済み）。
7. 後片付け: 追加したカテゴリを削除し、`npm run db:seed` で状態を戻す（全ゲートは `npm run db:seed` 後で走る）。

## 第8節: テーマ設定（サイズ4プリセット + 配色18テーマ）（2026-12-05 追加）

前提: `npm start`（HTTPS/WSS 3443）稼働、`npm run db:seed` 後、Chromium/Edge を 1280×900 で開く。ADMIN（職員番号 T2026000）でログイン。UI 側（DOM 順・px 寸法・localStorage の独立保存・4閉じ方）は `npm run test:ui:theme-size`（**25項目 ALL OK・410行**）で自動化済み。人間は実画面の読みやすさ・追従・保存を見る。

1. アカウント名ドロップダウン（`#user-menu-btn`）を開き「テーマ設定」（`#menu-theme-btn`、Lucide `settings-2`）をクリック → モーダル `#theme-modal`（タイトル「テーマ設定」）が開く。**サイズ区画（`#size-modal-grid`・ボタン4：コンパクト/標準/大きめ/EXTRA LARGE）が配色区画（`#theme-modal-grid`・ボタン24（light 12・dark 12）より前に来る**（UI条9＝モーダルに常設説明文 `p` と「〜してください」文言は無い）。ボタン面板は角丸0.75rem・枠2px実線1枚（破線・影なし）、既定は「標準」と `light-azure` が pressed。
2. 「コンパクト」をクリック → 画面全体が縮む（html `font-size` 15.75px・CSS 変数 `--size-scale` 0.9）。収納バー幅 67.25→60.52px、`main` 左余白 73.5→66.15px（**コンテンツ左端は収納バー右端より右で重ならない**）、ヘッダー高 70→63px、`h2` 31.5→28.35px、サイドバータイル svg 26.25→23.625px、共有リンク見出し 17.5→15.75px、未読メール行 74→66.6px、未読マーカ 14→12.6px（**文字が読める・未読バッヂはタイル右上角に残る**）。トースト「サイズを「コンパクト」に切り替えました」。**配色 pressed は現行テーマ（`light-azure`）のまま**。
3. 「EXTRA LARGE」→ 収納バー幅 80.69px、`main` 左余白 88.2px、未読マーカ 16.8px（大きめの文字で読みやすい）。**リロード後もサイズと配色が両方維持**（キー `is_system_size_preference_v1` と `is_system_theme_preference_v251`）。
4. 配色（例 `dark-amber`）を変えてもサイズ pressed は EXTRA LARGE のまま、サイズを「標準」へ戻しても配色 pressed は `dark-amber` のまま（両キー独立）。`html` に `data-ui-size` と `data-theme-mode` / `data-chrome` が同時に見られる。
5. 閉じ方4つ（X・フッター「閉じる」・ESC・背景クリック）で閉じ、その後はボタン押下でのみ開く（UI条9）。後片付け: 「標準」へ戻し、`npm run db:seed` で状態を戻す。

## 第9節: ダッシュボード労いカードの粒子が枠内に収まる（最小高さ锚）（2026-12-05 追加）

前提: `npm start`（HTTPS/WSS 3443）稼働、`npm run db:seed` 後、Chromium/Edge を 1280×900 で開く。ADMIN（職員番号 T2026000）でログイン。UI 側（粒子の top 帯・keyframes 50% の最下点・下半分3個以上・最小高さ锚の静的項目）は `npm run test:ui:fx`（**62項目 ALL OK・628行**）で自動化済み。人間は実画面の粒子の動きを見る。

1. ダッシュボード上段の労いカード（`.dash-fx-card`）を見る。粒子（絵文字10個）は**カードの枠内に収まる**（カードの下端から絵文字がはみ出ない・枠の外で消えない）。瞬き系（陽光・日傘・海・お正月・夜の星）は粒子が枠全体（上端から下端まで）に広がり、**下半分にも粒子が出る**。
2. 隣カード（「年休等・出張」）が薄い状態（その日の年休が0件で内容が短い）でも労いカードは**最低 160px（`--size-scale` に応じ 144/160/179.2/192px）の高さを保ち**、粒子は枠内に収まる（`min-height: calc(160px * var(--size-scale, 1))`）。
3. サイズ設定（第8節）で「コンパクト」「標準」「大きめ」「EXTRA LARGE」へ変えると**粒子の大きさと落下・上昇距離も一緒に伸縮**し（`--size-scale` と `--fx-drop` 実測追従）、労いカードは縮んでも最小高さで粒子が枠内に残る。
4. 梅雨（降り注ぎ系）は絵文字が傾き固定（14〜24deg、回転なし）で下に降るのがカード底まで届く。`prefers-reduced-motion: reduce` の端末では粒子レイヤーが消え（静的スウォッチでテーマを確認できる）。
5. 後片付け: `npm run db:seed` で状態を戻す。


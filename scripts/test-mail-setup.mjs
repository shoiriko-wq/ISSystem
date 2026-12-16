/**
 * サイドメニュー順序とメール接続設定 (body 直下のモーダル + アカウント chips) の実ブラウザ検証
 *
 * 検証項目:
 *  1. サイドメニューの順序が ダッシュボード / 職員掲示板 / 職員チャット / メール /
 *     スケジュール / 施設物品予約 / 簡易承認 / 座席表 / 定期考査 である
 *  1b. メールタブを開かなくても裏で読み込む（未設定時は設定フォームではなく案内カード。新着トースト無し）
 *  2. メールタブの初期表示は通常画面（受信箱 / 未設定の案内カード）で、接続設定フォームはビュー内に描画しない
 *  2a. 「メール設定…」で #modal-container のモーダルが開き、「設定するアカウント」chips と接続設定フォームが並ぶ。
 *      新規追加フォームのメールアドレスはユーザー情報からプリフィルされ、IMAP / SMTP 欄は空（＝サーバーの .env 初期値で補完）
 *  2b. 保存済みアカウントを選ぶと chips の選択が切り替わり、そのアカウントの保存値がフォームへ流し込まれる
 *  3. 不正メールアドレスの送信はブラウザ入力検証で弾かれ、モーダルは開いたままフォームも残る
 *  4. 正常な設定保存でモーダルは開いたまま（保存済みパスワード判定が最新化され）、裏の画面が受信箱へ切り替わる。
 *     アカウントタブにアドレスが表示される（ヘッダーの接続アカウント行は廃止）
 *  4a. ヘッダーデザインは職員掲示板・施設物品予約と同一（ツールバー面＋text-base タイトル＋w-4 アイコン、
 *      コントロール高さは 2.4rem に統一。メール設定と再読み込みは 2.4rem 正方形のアイコンのみ）。
 *      ヘッダーに接続テストボタンは無く、「設定保存済み（未接続確認）」バッヂも出ない
 *  4f. 接続テストはモーダル内の「接続テスト」だけで実行し、結果パネルはモーダル内（フォーム直下・#mail-test-slot）に出す。
 *      受信箱面（#view-mail）には結果パネルも接続フォームも描画しない
 *  4f-2. 保存済みパスワードの保持: パスワード空欄の接続テストは保存済み暗号文へフォールバックして実行される
 *      （「パスワードが必要」トーストは出ない）。空欄まま再保存しても DB の password_enc は改写されず、
 *      API レスポンスにも平文・復号値が出ない（has_password 真偽だけ）。別アカウントの「＋ 新規追加」ではパスワード必須
 *  4f-3. 「選択に戻す」で編集内容だけ破棄され（保存値へ戻す）、モーダルは開いたまま・DB も改写されない
 *  4f-4. X / 「閉じる」でモーダルが消え、元のメール画面（受信箱）へ戻る
 *  4g. 受信/送信済みタブ: 検証用メッセージを DB へ直接登録し、タブ切替で受信1ページ目50件（DB総件数118）・
 *      送信済み1ページ目50件（DB総件数60）と右本文を実測。左一覧の初期選択・未読バッジ (26->25) も実測
 *  4g3. 無限スクロール: 受信・送信ボックスとも最下部スクロールで50件ずつAppendする。受信はDBの118件で尽きた後、
 *      IMAP 依頼（到達不能サーバー）で失敗トーストとなり表示は止まる。「これより過去のメールはありません」は真的に尽きた時だけ
 *      （IMAP の残存が未判定 inboxImapMore=null は「なし」と断定せず「過去のメールは未取り込み（IMAP に到達できない）」と
 *      「過去のメールを読む」ボタン #mail-older-retry-btn を出し、30秒クールダウン後とボタンクリックで自動再試行する）。
 *      受信ボタンのIMAP失敗も表示を止めない。件数表示はDB総件数、ボックス切替は先頭へ、ページAppendは表示位置そのまま、
 *      定期受信は1ページ目を更新し読み込み済み過去ページは重複のみ置換する（過去ページを消さない）
 *  4g2. 「新規作成」モーダル: #modal-container に常設し、スクリーンは画面全体を覆いカードは画面内に収まる
 *      （タブビューの fadeIn transform を包含ボックスにするとタイトルバーがクリップされる）。宛先・件名・本文欄が
 *      並び、SMTP 到達不能で送信は失敗トースト、閉じるで消える。アカウント全削除では未設定の案内画面へ戻る
 *  5. ページ再読み込み後も設定済み状態 (フォームは出ない・モーダルも閉じてある) が続き、テスト失敗状態と既読状態 (未読2) が残る
 *  6a. 上級設定（<details>）の下書き・ごみ箱・送信済みフォルダ欄は保存値とラベル・プレースホルダ
 *  6b. フォルダ一覧 (IMAP LIST): 上級設定に「フォルダ一覧を取得」ボタン、パスワード空欄でも保存済み暗号文で実行される
 *      （「パスワードが必要」警告トーストは出ない）。到達不能ホストは失敗パネルと警告トースト
 *      （各フォルダ欄の保存値は作り替えない。DB も書き換えない）
 *  6c. モーダル内の「このアカウントの設定を削除」は window.confirm を出し、承諾で未設定の案内画面へ戻る
 *      （モーダルごと撤去。後続検証のため DB も未設定状態へ戻す）
 *  6d. 未設定状態での接続テスト: パスワード空欄はサーバーが 409（「登録してください」）で拒否し、
 *      フォーム値とパスワードがあれば結果パネルがモーダル内に出る（アカウントが無いので status は書き込まれない）
 * 実行: node scripts/test-mail-setup.mjs   （ISSystem サーバーが必要）
 *  options: UI_BASE  UI_USER  UI_PASS  CHROME_PATH
 * 出力: scripts/output/mail-setup.png  / NG が 1 件でもあれば exit code 1
 *  注意: 実 IMAP/SMTP は外部サーバーなので検証では到達不能。一覧表示は検証用メッセージを
 *        DB（mail_messages）へ直接登録して DB 読み出しの描画を実測する。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import config from '../config/default.js';
import { query, pool } from '../config/database.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'scripts', 'output');
const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const USER = process.env.UI_USER || 'T2026001';
const PASS = process.env.UI_PASS || 'password123';

// .env（Git にコミットしない秘匿情報）のメールサーバー初期値 == フォームのプリフィル期待値
const MAIL_DEFAULTS = {
  imapHost: config.mail.imapHost,
  imapPort: config.mail.imapPort,
  smtpHost: config.mail.smtpHost,
  smtpPort: config.mail.smtpPort,
};

const EXPECTED_ORDER = [
  'ダッシュボード',
  '職員掲示板',
  '職員チャット',
  'メール',
  'スケジュール',
  '施設物品予約',
  '簡易承認',
  '座席表',
  '定期考査',
];

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error('Chrome/Chromium が見つかりません。CHROME_PATH を指定してください。');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (name, ok, detail = null) => {
  if (!ok) failures.push(name);
  console.log(`  ${ok ? 'PASS' : 'FAIL'} - ${name}${detail !== null ? ` -> ${JSON.stringify(detail)}` : ''}`);
};

/**
 * 受信箱と送信済みボックスの検証用メッセージを DB (mail_messages) へ直接登録する。
 * 実 IMAP は外部サーバーで検証では到達不能なため、一覧は DB 読み出しで表示される。
 * 受信は 118件 (1ページ目50件 + 過去ページ68件。2025-01-01 からの過去分115件 + 最新3件で、
 * 「UI検証メール3」(2026-06-03) が最新 = 初期選択)、未読は SEED_INBOX_UNREAD件。
 * 送信済みは 60件 (1ページ目50件 + 過去ページ10件)。受信・送信ボックスの50件ずつの無限スクロールを実測する。
 * user_id はログイン staff_code T2026001 のユーザーレコード id 'kyomu01'（FK が users(id) を指すため）。
 * account_id は UI で保存された接続アカウント（mail_accounts の 1件目）の id を実参照する。
 */
const pad2 = (n) => String(n).padStart(2, '0');
const PAGE = 50;              // モジュールの PAGE_SIZE と同じ（1ページ表示件数）
const SEED_INBOX_TOTAL = 118; // 受信ボックスのDB総件数（件数表示はこれ、一覧は50件ずつAppend）
const SEED_SENT_TOTAL = 60;   // 送信ボックスのDB総件数
const SEED_INBOX_UNREAD = 92 + 3; // 過去分115件の未読92件 + 最新3件（全て未読）

async function seedMailMessages() {
  await query(`DELETE FROM mail_messages WHERE user_id = 'kyomu01'`);
  const acc = await query(
    `SELECT id FROM mail_accounts WHERE user_id = 'kyomu01' ORDER BY created_at, id LIMIT 1`
  );
  const accountId = acc.rows[0]?.id;
  if (!accountId) throw new Error('seedMailMessages: 接続アカウント (mail_accounts) が見つかりません');

  const insertInbox = (id, uid, senderName, senderEmail, subject, body, isRead, receivedAt) =>
    query(
      `INSERT INTO mail_messages (id, user_id, account_id, folder, uid, sender_name, sender_email, subject, body, is_read, received_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [id, 'kyomu01', accountId, 'inbox', uid, senderName, senderEmail, subject, body, isRead, receivedAt]
    );
  const insertSent = (id, subject, recipients, body, receivedAt) =>
    query(
      `INSERT INTO mail_messages (id, user_id, account_id, folder, sender_name, sender_email, recipients, subject, body, is_read, received_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [id, 'kyomu01', accountId, 'sent', '田中太郎', 'tanaka.ui@issystem.example', recipients, subject, body, 1, receivedAt]
    );

  // 最新3件（初期選択と既読テスト用。「UI検証メール3」が最新で listItems[0] になる）
  const newestRows = [
    ['mail_kyomu01_inbox_9001', '9001', '山田太郎', 'yamada@issystem.example', 'UI検証メール1',
      '本文一: 左一覧の1ページ目に現れる受信検証メッセージです。右ペインの本文表示を確認する文章です。', 0, '2026-06-01 09:00:00'],
    ['mail_kyomu01_inbox_9002', '9002', '佐藤花子', 'sato@issystem.example', 'UI検証メール2',
      '本文二: 2件目の受信メッセージです。選んだメールが既読扱いになり未読バッジが減ることを確認します。', 0, '2026-06-02 10:00:00'],
    ['mail_kyomu01_inbox_9003', '9003', '教務室', 'kyomu@issystem.example', 'UI検証メール3',
      '本文三: 最新の受信メッセージです。初期選択で右ペインにこの本文が出ることを確認します。', 0, '2026-06-03 11:00:00'],
  ];
  for (const [id, uid, senderName, senderEmail, subject, body, isRead, receivedAt] of newestRows) {
    await insertInbox(id, uid, senderName, senderEmail, subject, body, isRead, receivedAt);
  }

  // 過去分115件（2025-01-01 から1日刻みで1件ずつ、UID は IMAP の UID が古い順に採番される順序に合わせる）
  for (let i = 0; i < 115; i++) {
    const d = new Date(2025, 0, 1 + i, 7 + (i % 10), i % 60, 0);
    await insertInbox(
      `mail_kyomu01_inbox_${1100 + i}`, String(1100 + i),
      `過去差出人${i + 1}`, `older${i + 1}@issystem.example`,
      `過去メール${i + 1}`,
      `過去メールの本文${i + 1}: 1ページ目の50件を越えた過去ページ。スクロールAppendで最下位が入れ替わる。`,
      i < 68 && i % 3 === 0 ? 1 : 0, // 過去分(古い68件)に既読23件。1ページ目の直近47件は全て未読
      `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:00`
    );
  }

  // 送信ボックスの60件（既存2件 + 過去分58件。1ページ目は2026-06-04 の分刻み50件）
  await insertSent('mail_kyomu01_seed_sent1', '送信済みメール1', 'yamada@issystem.example',
    '本文一: 送信済みボックスの1件目です。タブ切替で表示されることを確認します。', '2026-06-01 15:00:00');
  await insertSent('mail_kyomu01_seed_sent2', '送信済みメール2', 'sato@issystem.example',
    '本文二: 送信済みボックスの2件目です。初期選択で右ペインに出ることを確認します。', '2026-06-02 16:00:00');
  for (let i = 0; i < 58; i++) {
    const d = new Date(2026, 5, 4, 9, i, 0);
    await insertSent(
      `mail_kyomu01_seed_sent${i + 3}`, `送信済みメール${i + 3}`, 'yamada@issystem.example',
      `送信済み過去メールの本文${i + 3}: 送信ボックスも50件ずつAppendする。`,
      `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:00`
    );
  }
}

/** サイドメニューのラベル順・メールタブの状態スナップショット */
const snapshot = (page) => page.evaluate(() => {
  const labels = [...document.querySelectorAll('.app-sidebar .nav-item')]
    .filter((n) => !n.classList.contains('hidden'))
    .map((n) => (n.querySelector('.nav-label')?.textContent || '').trim());
  const view = document.getElementById('view-mail');
  const toasts = [...document.querySelectorAll('#toast-container .toast')].map((t) => t.textContent.replace(/\s+/g, ' ').trim());
  const items = [...document.querySelectorAll('#mail-inbox-list [data-mail-id]')].map((b) => ({
    id: b.getAttribute('data-mail-id'),
    subject: (b.querySelector('.font-bold')?.textContent || '').trim(),
    time: (b.querySelector('.font-mono')?.textContent || '').trim(),
    selected: b.classList.contains('bg-accent-soft'),
    readDot: (b.querySelector('.rounded-full')?.className || '').includes('bg-divider'),
  }));
  const badge = document.getElementById('mail-unread-count');
  const settingsModal = document.getElementById('mail-settings-modal');
  const snapMail = window.__mailSnap ? window.__mailSnap() : null;
  return {
    labels,
    viewActive: view ? view.classList.contains('active') : null,
    // 接続設定フォームは #modal-container のメール設定モーダル内に置かれる（#view-mail 内には描画しない）
    hasForm: !!document.getElementById('mail-setup-form'),
    formInMailView: !!document.querySelector('#view-mail #mail-setup-form'),
    formInSettingsModal: !!(settingsModal && settingsModal.querySelector('#mail-setup-form')),
    // 未設定時の案内カード（「メール設定…」ボタン。初回フォームの代替）
    unconfiguredCard: !!document.getElementById('mail-btn-open-settings'),
    unconfiguredCardText: (document.querySelector('#view-mail .card')?.textContent || '').replace(/\s+/g, ' ').trim(),
    emailValue: document.getElementById('mail-setup-email')?.value || '',
    emailPlaceholder: document.getElementById('mail-setup-email')?.getAttribute('placeholder') || '',
    imapHostValue: document.getElementById('mail-setup-imap-host')?.value || '',
    imapHostPlaceholder: document.getElementById('mail-setup-imap-host')?.getAttribute('placeholder') || '',
    imapPortValue: document.getElementById('mail-setup-imap-port')?.value || '',
    imapPortPlaceholder: document.getElementById('mail-setup-imap-port')?.getAttribute('placeholder') || '',
    smtpHostValue: document.getElementById('mail-setup-smtp-host')?.value || '',
    smtpHostPlaceholder: document.getElementById('mail-setup-smtp-host')?.getAttribute('placeholder') || '',
    smtpPortValue: document.getElementById('mail-setup-smtp-port')?.value || '',
    smtpPortPlaceholder: document.getElementById('mail-setup-smtp-port')?.getAttribute('placeholder') || '',
    imapFolderValue: document.getElementById('mail-setup-imap-folder')?.value || '',
    imapFolderPlaceholder: document.getElementById('mail-setup-imap-folder')?.getAttribute('placeholder') || '',
    displayValue: document.getElementById('mail-setup-display')?.value || '',
    draftFolderValue: document.getElementById('mail-setup-draft-folder')?.value || '',
    trashFolderValue: document.getElementById('mail-setup-trash-folder')?.value || '',
    sentFolderValue: document.getElementById('mail-setup-sent-folder')?.value || '',
    imapTlsValue: document.getElementById('mail-setup-imap-tls')?.value || '',
    smtpTlsValue: document.getElementById('mail-setup-smtp-tls')?.value || '',
    // 上級設定は <details>（開閉でフォルダ一覧パネルの有無が決まる）
    advancedOpen: (() => {
      const d = document.querySelector('#mail-settings-form-slot details');
      return d ? d.open === true : null;
    })(),
    hasRemoveBtn: !!document.getElementById('mail-btn-remove'),
    removeBtnText: (document.getElementById('mail-btn-remove')?.textContent || '').replace(/\s+/g, ' ').trim(),
    hasFolderBtn: !!document.getElementById('mail-btn-list-folders'),
    passwordField: !!document.getElementById('mail-setup-password'),
    passwordRequired: document.getElementById('mail-setup-password')?.required === true,
    passwordPlaceholder: document.getElementById('mail-setup-password')?.getAttribute('placeholder') || '',
    passwordValue: document.getElementById('mail-setup-password')?.value || '',
    hasInbox: !!document.getElementById('mail-inbox-list'),
    settingsBtn: (document.getElementById('mail-btn-settings')?.textContent || '').replace(/\s+/g, ' ').trim(),
    settingsAriaLabel: document.getElementById('mail-btn-settings')?.getAttribute('aria-label') || '',
    settingsIconClass: (document.querySelector('#mail-btn-settings svg')?.getAttribute('class') || ''),
    hasHeaderTestBtn: !!document.getElementById('mail-btn-test'),
    statusBadgeText: (document.getElementById('mail-status-badge')?.textContent || '').trim(),
    // 接続テスト結果パネルはメール設定モーダル内にある（受信箱面には出ない）
    resultInSettings: !!document.getElementById('mail-test-result')
      && !!document.querySelector('#mail-settings-modal #mail-test-result')
      && !document.querySelector('#view-mail #mail-test-result'),
    testResultText: (document.getElementById('mail-test-result')?.textContent || '').replace(/\s+/g, ' ').trim(),
    formTestBtnText: (document.getElementById('mail-btn-test-form')?.textContent || '').replace(/\s+/g, ' ').trim(),
    // メール設定モーダル（body 直下 #modal-container）の状態
    settingsModal: (() => {
      const m = document.getElementById('mail-settings-modal');
      if (!m) return { mounted: false, open: false, host: null, chips: [], chipCount: 0, formTitle: '', savedBadge: '' };
      const chips = [...m.querySelectorAll('#mail-settings-accounts [data-mail-settings-account]')].map((b) => ({
        value: b.getAttribute('data-mail-settings-account'),
        selected: b.getAttribute('aria-selected') === 'true',
        text: (b.textContent || '').replace(/\s+/g, ' ').trim(),
      }));
      const card = m.querySelector('.modal-card');
      const mr = m.getBoundingClientRect();
      const cr = card?.getBoundingClientRect();
      const cx = cr ? cr.x + cr.width / 2 : 0;
      const cy = cr ? cr.y + cr.height / 2 : 0;
      const top = document.elementFromPoint(cx, cy);
      return {
        mounted: true,
        open: !m.classList.contains('hidden'),
        host: m.parentElement?.id || null,
        chips,
        chipCount: chips.length,
        formTitle: (m.querySelector('#mail-settings-form-slot h3')?.textContent || '').replace(/\s+/g, ' ').trim(),
        savedBadge: (m.querySelector('#mail-settings-form-slot .badge')?.textContent || '').trim(),
        geo: {
          parent: m.parentElement?.id || null,
          overlay: { x: Math.round(mr.x), y: Math.round(mr.y), w: Math.round(mr.width), h: Math.round(mr.height) },
          card: cr ? { x: Math.round(cr.x), y: Math.round(cr.y), w: Math.round(cr.width), h: Math.round(cr.height) } : null,
          viewport: { w: innerWidth, h: innerHeight },
          centerHit: top && top.closest ? !!top.closest('#mail-settings-modal') : false,
        },
      };
    })(),
    listItems: items,
    pageText: (document.getElementById('mail-list-foot')?.textContent || '').replace(/\s+/g, ' ').trim(),
    loaderText: (document.getElementById('mail-list-loader')?.textContent || '').replace(/\s+/g, ' ').trim(),
    retryBtnText: (document.getElementById('mail-older-retry-btn')?.textContent || '').replace(/\s+/g, ' ').trim(),
    listScrollTop: document.getElementById('mail-inbox-list')?.scrollTop ?? -1,
    detailSubject: (document.getElementById('mail-detail-subject')?.textContent || '').trim(),
    detailDatetime: (document.getElementById('mail-detail-datetime')?.textContent || '').trim(),
    detailBody: (document.getElementById('mail-detail-body')?.textContent || '').trim(),
    unreadBadgeText: badge ? badge.textContent.trim() : '',
    unreadBadgeHidden: badge ? badge.classList.contains('hidden') : null,
    tabs: (() => {
      const ti = document.getElementById('mail-tab-inbox');
      const ts = document.getElementById('mail-tab-sent');
      const cb = document.getElementById('mail-btn-compose');
      return {
        inboxText: (ti?.textContent || '').trim(),
        sentText: (ts?.textContent || '').trim(),
        inboxActive: ti ? ti.getAttribute('aria-selected') === 'true' : null,
        sentActive: ts ? ts.getAttribute('aria-selected') === 'true' : null,
        composeText: (cb?.textContent || '').trim(),
      };
    })(),
    modalOpen: (() => {
      const m = document.getElementById('mail-compose-modal');
      return !!m && !m.classList.contains('hidden');
    })(),
    modalFields: (() => {
      const m = document.getElementById('mail-compose-modal');
      if (!m) return false;
      return !!m.querySelector('#mail-compose-to') && !!m.querySelector('#mail-compose-subject') &&
        !!m.querySelector('#mail-compose-body') && !!m.querySelector('#mail-compose-form button[type="submit"]');
    })(),
    composeMounted: (() => {
      const m = document.getElementById('mail-compose-modal');
      return m ? (m.parentElement?.id || null) : null; // #modal-container に常設されているか
    })(),
    modalGeo: (() => {
      const m = document.getElementById('mail-compose-modal');
      if (!m) return null;
      const card = m.querySelector('.modal-card');
      const mr = m.getBoundingClientRect(), cr = card.getBoundingClientRect();
      const cx = cr.x + cr.width / 2, cy = cr.y + cr.height / 2;
      const top = document.elementFromPoint(cx, cy);
      return {
        parent: m.parentElement?.id || null,
        overlay: { x: Math.round(mr.x), y: Math.round(mr.y), w: Math.round(mr.width), h: Math.round(mr.height) },
        card: { x: Math.round(cr.x), y: Math.round(cr.y), w: Math.round(cr.width), h: Math.round(cr.height) },
        viewport: { w: innerWidth, h: innerHeight },
        centerHit: top && top.closest ? !!top.closest('#mail-compose-modal') : false,
      };
    })(),
    headerText: (document.getElementById('view-mail')?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160),
    fullViewText: document.getElementById('view-mail')?.textContent || '',
    accountTabsText: (document.getElementById('mail-account-tabs')?.textContent || '').replace(/\s+/g, ' ').trim(),
    accountTabCount: document.querySelectorAll('#mail-account-tabs [data-mail-account]').length,
    accountTabActive: (document.querySelector('#mail-account-tabs [data-mail-account][aria-selected="true"] .font-bold')?.textContent || '').trim(),
    addAccountBtn: !!document.getElementById('mail-btn-add-account'),
    accountTabsAboveBox: (() => {
      const at = document.getElementById('mail-account-tabs');
      const bt = document.getElementById('mail-box-tabs');
      if (!at || !bt) return null;
      return at.getBoundingClientRect().bottom <= bt.getBoundingClientRect().top + 1;
    })(),
    // 2026-12-16 追加35: 枠間の隙間（1rem統一）と下部2枠の flex-fill（掲示板と同じ高さ基準）
    frameGaps: (() => {
      const R = (el) => (el ? el.getBoundingClientRect() : null);
      const tb = R(document.querySelector('#view-mail > div'));
      const at = R(document.getElementById('mail-account-tabs'));
      const bt = R(document.getElementById('mail-box-tabs'));
      const gr = R(document.querySelector('#mail-box-area > .grid'));
      const lc = gr ? R(document.querySelector('#mail-box-area > .grid').children[0]) : null;
      const dc = gr ? R(document.querySelector('#mail-box-area > .grid').children[1]) : null;
      return {
        titleBarToAccount: tb && at ? Math.round((at.top - tb.bottom) * 10) / 10 : null,
        accountToBox: at && bt ? Math.round((bt.top - at.bottom) * 10) / 10 : null,
        boxToGrid: bt && gr ? Math.round((gr.top - bt.bottom) * 10) / 10 : null,
        listToDetail: lc && dc ? Math.round((dc.left - lc.right) * 10) / 10 : null,
      };
    })(),
    frameFill: (() => {
      const main = document.querySelector('main');
      const mcs = getComputedStyle(main);
      const gr = document.querySelector('#mail-box-area > .grid');
      if (!gr || !main) return null;
      const r = gr.getBoundingClientRect();
      const contentBottom = main.getBoundingClientRect().bottom - parseFloat(mcs.paddingBottom);
      const hs = [...gr.children].map((c) => Math.round(c.getBoundingClientRect().height * 10) / 10);
      return {
        deadSpace: Math.round((contentBottom - r.bottom) * 10) / 10,
        bottomMargin: Math.round((window.innerHeight - r.bottom) * 10) / 10,
        mainPadBottom: parseFloat(mcs.paddingBottom),
        viewDisplay: getComputedStyle(document.getElementById('view-mail')).display,
        cardsEqualH: hs.length === 2 && Math.abs(hs[0] - hs[1]) <= 1,
        cardH: hs,
      };
    })(),
    refreshIconClass: (document.querySelector('#mail-btn-refresh svg')?.getAttribute('class') || ''),
    boxCountText: (document.getElementById('mail-box-count')?.textContent || '').trim(),
    inboxTabCountText: (document.getElementById('mail-inbox-count')?.textContent || '').trim(),
    sentTabCountText: (document.getElementById('mail-sent-count')?.textContent || '').trim(),
    listMarker: document.querySelector('#mail-inbox-list[data-ui-marker]')?.getAttribute('data-ui-marker') || '',
    tabsMarker: document.querySelector('#mail-box-tabs[data-ui-marker]')?.getAttribute('data-ui-marker') || '',
    tabUnreadMap: (() => {
      const map = {};
      document.querySelectorAll('#view-mail [data-mail-tab-unread]').forEach((el) => {
        map[el.getAttribute('data-mail-tab-unread')] = el.textContent.trim();
      });
      return map;
    })(),
    mailSnap: snapMail ? { clientPollMs: snapMail.clientPollMs, clientPolling: snapMail.clientPolling, serverPollMs: snapMail.serverPollMs,
        idleReconnectMinMs: snapMail.idleReconnectMinMs, idleReconnectMaxMs: snapMail.idleReconnectMaxMs,
        socketBound: snapMail.socketBound, activeAccountId: snapMail.activeAccountId, pageSize: snapMail.pageSize,
        pagination: snapMail.pagination, accounts: snapMail.accounts, compose: snapMail.compose,
        settings: snapMail.settings } : null,
    headerInfo: (() => {
      const h = document.querySelector('#view-mail > div');
      if (!h) return null;
      const rootFont = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const h2 = h.querySelector('h2');
      const sb = document.getElementById('mail-btn-settings');
      const cb = document.getElementById('mail-btn-compose');
      const rb = document.getElementById('mail-btn-refresh');
      const px = (el) => (el ? Math.round(parseFloat(getComputedStyle(el).height) * 10) / 10 : null);
      const wx = (el) => (el ? Math.round(parseFloat(getComputedStyle(el).width) * 10) / 10 : null);
      return {
        toolbar: h.classList.contains('bg-surface-strong') && h.classList.contains('rounded-xl') && h.classList.contains('border'),
        isCard: h.classList.contains('card'),
        h2Text: (h2?.textContent || '').replace(/\s+/g, ' ').trim(),
        h2Class: h2?.className || '',
        h2Size: h2 ? Math.round(parseFloat(getComputedStyle(h2).fontSize) * 10) / 10 : null,
        iconClass: h2?.querySelector('i[data-lucide], svg')?.getAttribute('class') || '',
        settingsH: px(sb),
        settingsW: wx(sb),
        composeH: px(cb),
        refreshH: px(rb),
        refreshW: wx(rb),
        targetH: Math.round(rootFont * 2.4 * 10) / 10,
      };
    })(),
    // 4フォルダタブ (下書き・ごみ箱) とフォルダ別の操作ボタン、ヘッダーアイコンの aria-label
    draftsTabText: (document.getElementById('mail-tab-drafts')?.textContent || '').replace(/\s+/g, ' ').trim(),
    trashTabText: (document.getElementById('mail-tab-trash')?.textContent || '').replace(/\s+/g, ' ').trim(),
    draftsTabActive: document.getElementById('mail-tab-drafts')?.getAttribute('aria-selected') === 'true',
    trashTabActive: document.getElementById('mail-tab-trash')?.getAttribute('aria-selected') === 'true',
    actionButtons: (() => {
      const map = {};
      document.querySelectorAll('#view-mail [data-mail-action]').forEach((el) => {
        map[el.getAttribute('data-mail-action')] = (el.textContent || '').replace(/\s+/g, ' ').trim();
      });
      return map;
    })(),
    clearBtnAria: document.getElementById('mail-imap-clear-btn')?.getAttribute('aria-label') || '',
    refreshBtnAria: document.getElementById('mail-btn-refresh')?.getAttribute('aria-label') || '',
    saveDraftBtnText: (document.getElementById('mail-save-draft-btn')?.textContent || '').replace(/\s+/g, ' ').trim(),
    detailBadgeText: (document.querySelector('#mail-detail .badge')?.textContent || '').trim(),
    composeTitleText: (document.getElementById('mail-compose-title')?.textContent || '').replace(/\s+/g, ' ').trim(),
    // ヘッダーの下書きタブ切り替えボタン（下書き保存と受信ボタンの間・高さ2.4rem・左右余白）
    folderBtn: (() => {
      const hb = document.getElementById('mail-btn-folder');
      const sd = document.getElementById('mail-save-draft-btn');
      const rb = document.getElementById('mail-btn-refresh');
      const r = hb?.getBoundingClientRect();
      const a = sd?.getBoundingClientRect();
      const b = rb?.getBoundingClientRect();
      const cs = hb ? getComputedStyle(hb) : null;
      const rootFont = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const card = document.querySelector('#view-mail > div');
      return {
        text: (hb?.textContent || '').replace(/\s+/g, ' ').trim(),
        aria: hb?.getAttribute('aria-label') || '',
        h: cs ? Math.round(parseFloat(cs.height) * 10) / 10 : null,
        targetH: Math.round(rootFont * 2.4 * 10) / 10,
        gapLeft: r && a ? Math.round((r.x - (a.x + a.width)) * 10) / 10 : null,
        gapRight: r && b ? Math.round((b.x - (r.x + r.width)) * 10) / 10 : null,
        rightInset: r && card ? Math.round((card.getBoundingClientRect().right - (r.x + r.width)) * 10) / 10 : null,
        saveDraftH: sd ? Math.round(parseFloat(getComputedStyle(sd).height) * 10) / 10 : null,
        refreshH: rb ? Math.round(parseFloat(getComputedStyle(rb).height) * 10) / 10 : null,
      };
    })(),
    // 4フォルダタブが面板の右端まで埋まるか（等幅・2px区切り線・右端到達）
    boxTabGeo: (() => {
      const c = document.getElementById('mail-box-tabs');
      if (!c) return null;
      const cs = getComputedStyle(c);
      const cr = c.getBoundingClientRect();
      const tabs = [...c.querySelectorAll('[data-mail-folder]')];
      const widths = tabs.map((t) => Math.round(t.getBoundingClientRect().width * 10) / 10);
      const bl = tabs.map((t) => Math.round((parseFloat(getComputedStyle(t).borderLeftWidth) || 0) * 10) / 10);
      const gap = parseFloat(cs.columnGap) || 0;
      const inner = cr.width - (parseFloat(cs.borderLeftWidth) || 0) - (parseFloat(cs.borderRightWidth) || 0)
        - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      const sum = widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, tabs.length - 1);
      const lastR = tabs.length ? Math.round(tabs[tabs.length - 1].getBoundingClientRect().right * 10) / 10 : null;
      return {
        tabCount: tabs.length, widths, bl, gap,
        fillRatio: sum > 0 ? Math.round((inner / sum) * 1000) / 1000 : null,
        lastRightGap: lastR !== null ? Math.round((cr.right - lastR) * 10) / 10 : null,
        containerW: Math.round(cr.width * 10) / 10,
      };
    })(),
    // 長い件名・1語の長い本文が面板幅で折り返し、右へ見切れしない（スクロール幅 == 表示幅）
    longText: (() => {
      const card = document.getElementById('mail-detail');
      const bodyEl = document.getElementById('mail-detail-body');
      const subject = document.getElementById('mail-detail-subject');
      const view = document.getElementById('view-mail');
      const cs = bodyEl ? getComputedStyle(bodyEl) : null;
      return {
        bodyClientW: bodyEl ? bodyEl.clientWidth : null,
        bodyScrollW: bodyEl ? bodyEl.scrollWidth : null,
        bodyWrap: cs ? cs.overflowWrap : null,
        cardClientW: card ? card.clientWidth : null,
        cardScrollW: card ? card.scrollWidth : null,
        subjectClientW: subject ? subject.clientWidth : null,
        subjectScrollW: subject ? subject.scrollWidth : null,
        viewScrollW: view ? view.scrollWidth : null,
        viewClientW: view ? view.clientWidth : null,
      };
    })(),
    // raw HTML 本文がタグ文字として出ず、テキスト化と警告bannerが出る
    htmlBody: (() => {
      const bodyEl = document.getElementById('mail-detail-body');
      const t = bodyEl?.textContent || '';
      const bannerEl = document.querySelector('#mail-detail .text-warning');
      return {
        rawTag: t.includes('<p>') || t.includes('</p>'),
        banner: (bannerEl?.textContent || '').replace(/\s+/g, ' ').trim(),
        head: t.slice(0, 40),
      };
    })(),
    // 上級設定の下書き・ごみ箱・送信済みフォルダ欄（保存値が戻り、IMAP既定名がプレースホルダ）
    formFolderFields: (() => {
      const d = document.getElementById('mail-setup-draft-folder');
      const t = document.getElementById('mail-setup-trash-folder');
      const s = document.getElementById('mail-setup-sent-folder');
      return {
        draft: d ? d.value : null, trash: t ? t.value : null, sent: s ? s.value : null,
        draftPh: d?.getAttribute('placeholder') || '',
        trashPh: t?.getAttribute('placeholder') || '',
        sentPh: s?.getAttribute('placeholder') || '',
        draftLabel: (d?.previousElementSibling?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24),
        trashLabel: (t?.previousElementSibling?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24),
      };
    })(),
    // 作成モーダル・フッターのボタン間隔と右端余白
    modalFooter: (() => {
      const f = document.querySelector('#mail-compose-modal .modal-footer');
      if (!f) return null;
      const cs = getComputedStyle(f);
      const r = f.getBoundingClientRect();
      const last = f.querySelector('button:last-of-type');
      const lr = last?.getBoundingClientRect();
      return {
        gap: parseFloat(cs.columnGap) || 0,
        rightInset: lr ? Math.round((r.right - lr.right) * 10) / 10 : null,
        padTop: parseFloat(cs.paddingTop) || 0,
        padBottom: parseFloat(cs.paddingBottom) || 0,
        buttons: f.querySelectorAll('button').length,
      };
    })(),
    // フォルダ一覧ボタン (上級設定欄の下) と結果パネル («この名前を使う»ボタン実数)。上級設定欄の受信箱フォルダ値も含める
    folderListBtnText: (document.getElementById('mail-btn-list-folders')?.textContent || '').replace(/\s+/g, ' ').trim(),
    folderListBtnTitle: document.getElementById('mail-btn-list-folders')?.getAttribute('title') || '',
    folderSlotText: (document.getElementById('mail-folder-slot')?.textContent || '').replace(/\s+/g, ' ').trim(),
    folderPickButtons: [...(document.getElementById('mail-folder-slot')?.querySelectorAll('button[data-mail-set-folder]') ?? [])]
      .map((b) => b.textContent.replace(/\s+/g, ' ').trim()),
    toasts,
  };
});

// 検証開始前に kyomu01（staff_code T2026001）のメール設定とメッセージを消し、既知の開始状態（未設定・受信箱空）を作る
await query(`DELETE FROM mail_messages WHERE user_id = 'kyomu01'`);
await query(`DELETE FROM mail_accounts WHERE user_id = 'kyomu01'`);

fs.mkdirSync(OUT_DIR, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: findChrome(), headless: 'new', ignoreHTTPSErrors: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'],
});

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
// モーダル内の「選択中のアカウントを削除」は window.confirm を使う（Puppeteer は既定で dismiss するため accept する）
const confirms = [];
page.on('dialog', async (d) => { confirms.push(d.message()); await d.accept(); });

await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
await page.type('#login-userid', USER);
await page.type('#login-password', PASS);
await page.evaluate(() => window.handleLoginClick());
await page.waitForSelector('#app-container:not(.hidden)', { timeout: 10000 });
await sleep(1200);

// 1. サイドメニューの順序
const first = await snapshot(page);
check('サイドメニューの順序', JSON.stringify(first.labels) === JSON.stringify(EXPECTED_ORDER), first.labels);

// 1b. ログイン直後、メールタブがアクティブでなくても裏で読み込む (未設定でも案内カードは出ず通常メール画面。新着トーストは出ない)
check('ログイン直後はメールタブ外でも裏で読み込む（未設定でも案内カードなしの通常メール画面・新着トースト無し）',
  first.hasForm === false && first.formInMailView === false && first.unconfiguredCard === false &&
  first.hasInbox === true && first.hasHeaderTestBtn === false &&
  first.toasts.some((t) => t.includes('ログインしました')) && !first.toasts.some((t) => t.includes('新着メール')),
  { hasForm: first.hasForm, inView: first.formInMailView, card: first.unconfiguredCard, inbox: first.hasInbox, toasts: first.toasts });

// 2. メールタブの初期表示は通常画面 (未設定でも案内カードではなくボックスUI。接続設定フォームはビュー内に描画しない)
await page.click('.app-sidebar [data-tab="mail"]');
await sleep(1200);
const setup = await snapshot(page);
check('メールタブ表示', setup.viewActive === true, setup.viewActive);
check('初回は通常メール画面（ヘッダー＋アカウント追加「+」タブ＋4フォルダタブ）で、設定フォームはビュー内に描画されない',
  setup.hasForm === false && setup.formInMailView === false && setup.unconfiguredCard === false &&
  setup.settingsModal.mounted === false && setup.addAccountBtn === true &&
  setup.accountTabCount === 0 && setup.accountTabActive === '',
  { hasForm: setup.hasForm, inView: setup.formInMailView, card: setup.unconfiguredCard, modal: setup.settingsModal.mounted,
    addBtn: setup.addAccountBtn, tabs: setup.accountTabCount, active: setup.accountTabActive });
check('4フォルダタブ（受信箱・送信ボックス・下書き・ごみ箱）が未設定でも出て、一覧は0件',
  setup.hasInbox === true && setup.inboxTabCountText === '0件' &&
  /受信ボックス/.test(setup.tabs.inboxText) && /送信ボックス/.test(setup.tabs.sentText) &&
  /下書き/.test(setup.draftsTabText) && /ごみ箱/.test(setup.trashTabText),
  { inbox: setup.hasInbox, inboxCount: setup.inboxTabCountText, tabs: setup.tabs,
    drafts: setup.draftsTabText, trash: setup.trashTabText });

// 2026-12-16 追加35: 枠間の隙間はダッシュボード基準（1rem）で一定、下部2枠は掲示板と同じ flex-fill
const fs1280 = 17.5; // ルート font-size（1280×900 実測）＝ 1rem
check('メールmain部の枠間隔は1remで一定（タイトルバー→アカウントタブ→ボックスタブ→grid・一覧↔本文）',
  setup.frameGaps && Object.values(setup.frameGaps).every((v) => v !== null && Math.abs(v - fs1280) <= 0.5),
  setup.frameGaps);
check('メール下部2枠は掲示板と同じ flex-fill（1280px・死区0・下余白=main padding・2枠同高・viewはflex-col）',
  setup.frameFill && setup.frameFill.deadSpace === 0 &&
  Math.abs(setup.frameFill.bottomMargin - setup.frameFill.mainPadBottom) <= 1 &&
  setup.frameFill.cardsEqualH === true && setup.frameFill.viewDisplay === 'flex',
  setup.frameFill);

// 2a. ヘッダーの「メール設定」ボタンで body 直下のモーダルが開き、「設定するアカウント」chips と接続設定フォームが並ぶ
await page.click('#mail-btn-settings');
await sleep(900);
const modalOpened = await snapshot(page);
const ph = await page.evaluate(() => ({
  ih: document.getElementById('mail-setup-imap-host')?.getAttribute('placeholder') || '',
  ihp: document.getElementById('mail-setup-imap-port')?.getAttribute('placeholder') || '',
  sh: document.getElementById('mail-setup-smtp-host')?.getAttribute('placeholder') || '',
  shp: document.getElementById('mail-setup-smtp-port')?.getAttribute('placeholder') || '',
}));
check('ヘッダーの「メール設定」ボタンで #modal-container のモーダルが開く（タブビュー内ではない）',
  modalOpened.settingsModal.mounted === true && modalOpened.settingsModal.open === true &&
  modalOpened.settingsModal.host === 'modal-container',
  modalOpened.settingsModal.geo);
check('モーダルは画面全体を覆い、カードは画面内に収まる（中央がモーダルにヒット）',
  modalOpened.settingsModal.geo.overlay.w === 1280 && modalOpened.settingsModal.geo.overlay.h === 900 &&
  modalOpened.settingsModal.geo.centerHit === true &&
  modalOpened.settingsModal.geo.card.x >= 0 && modalOpened.settingsModal.geo.card.y >= 0 &&
  modalOpened.settingsModal.geo.card.x + modalOpened.settingsModal.geo.card.w <= 1280,
  modalOpened.settingsModal.geo);
check('「設定するアカウント」chips は「新規追加」1つで選択中',
  modalOpened.settingsModal.chipCount === 1 &&
  modalOpened.settingsModal.chips[0]?.value === '__new__' &&
  modalOpened.settingsModal.chips[0]?.selected === true &&
  modalOpened.settingsModal.chips[0]?.text.includes('新規追加'),
  modalOpened.settingsModal.chips);
check('新規追加フォーム（接続設定の追加）が chips の下に出る',
  modalOpened.formInSettingsModal === true && modalOpened.settingsModal.formTitle === '接続設定の追加',
  { inModal: modalOpened.formInSettingsModal, title: modalOpened.settingsModal.formTitle });
check('メールアドレスはユーザー情報からプリフィル', modalOpened.emailValue.includes('@'), modalOpened.emailValue);
check('新規追加のパスワード欄は必須（空欄保存はブラウザでblock）', modalOpened.passwordRequired === true, { required: modalOpened.passwordRequired });
check('IMAP/SMTP 欄は空（未入力ならサーバーの .env 初期値で補完）。秘匿設定値は画面へ出さず、例名だけをプレースホルダに出す',
  modalOpened.imapHostValue === '' && modalOpened.imapPortValue === '' &&
  modalOpened.smtpHostValue === '' && modalOpened.smtpPortValue === '' &&
  ph.ih === '例: imap.example.ac.jp' && ph.ihp === '993' &&
  ph.sh === '例: smtp.example.ac.jp' && ph.shp === '465' &&
  !ph.ih.includes(MAIL_DEFAULTS.imapHost) && !ph.sh.includes(MAIL_DEFAULTS.smtpHost) &&
  !JSON.stringify(modalOpened).includes(MAIL_DEFAULTS.imapHost),
  { values: { imap: `${modalOpened.imapHostValue}:${modalOpened.imapPortValue}`, smtp: `${modalOpened.smtpHostValue}:${modalOpened.smtpPortValue}` },
    placeholders: ph, secretLeak: false });

// 2b. ヘッダーデザイン（職員掲示板・施設物品予約と同一のツールバー。card 枠ではない）
const hi = setup.headerInfo;
check('メールヘッダーはツールバー面（bg-surface-strong + 実枠。card 枠ではない）',
  hi && hi.toolbar === true && hi.isCard === false,
  { toolbar: hi?.toolbar, isCard: hi?.isCard });
check('メールタイトルは text-base と w-4 アイコン',
  hi && hi.h2Text === 'メール' && hi.h2Class.includes('text-base') && /\bw-4\b/.test(hi.iconClass),
  { h2Text: hi?.h2Text, h2Class: hi?.h2Class, h2Size: hi?.h2Size, iconClass: hi?.iconClass });
check('初回の案内文（はじめてご利用…暗号化して保存されます）は表示されない',
  !/はじめてご利用|暗号化して保存/.test(setup.fullViewText),
  { fullViewText: setup.fullViewText.slice(0, 120) });

// 3a. ブラウザ側バリデーション: 明らかな不正メールは送信がblockされ、モーダルとフォームは残る
await page.evaluate(() => {
  document.getElementById('mail-setup-email').value = 'bad-mail-address';
  document.getElementById('mail-setup-password').value = 'abcdef';
  document.getElementById('mail-setup-form').requestSubmit();
});
await sleep(900);
const blocked = await snapshot(page);
const htmlInvalid = await page.evaluate(() => document.getElementById('mail-setup-email').checkValidity() === false);
check('ブラウザ側で不正メールを送信block（モーダルは開いたまま・裏は未設定の通常メール画面）',
  htmlInvalid === true && blocked.formInSettingsModal === true && blocked.settingsModal.open === true &&
  blocked.hasInbox === true && blocked.unconfiguredCard === false,
  { htmlInvalid, formInModal: blocked.formInSettingsModal, modalOpen: blocked.settingsModal.open, card: blocked.unconfiguredCard });

// 3b. サーバー検証: ブラウザは通すがサーバーが拒否する形式はエラートーストになりモーダルとフォームが残る
await page.evaluate(() => {
  document.getElementById('mail-setup-email').value = 'a@b.c';
  document.getElementById('mail-setup-password').value = 'abcdef';
  document.getElementById('mail-setup-form').requestSubmit();
});
await sleep(1200);
const bad = await snapshot(page);
const badToast = bad.toasts.some((t) => t.includes('メールアドレス'));
check('サーバー検証でエラートースト', badToast === true, bad.toasts);
check('不正メール後はモーダルとフォーム維持（裏は未設定の通常メール画面のまま）',
  bad.formInSettingsModal === true && bad.settingsModal.open === true &&
  bad.hasInbox === true && bad.unconfiguredCard === false,
  { formInModal: bad.formInSettingsModal, modalOpen: bad.settingsModal.open, hasInbox: bad.hasInbox, card: bad.unconfiguredCard });


// 4. 正常な設定保存 -> モーダルは開いたまま、裏の画面が受信箱へ
await page.evaluate(() => {
  document.getElementById('mail-setup-email').value = 'tanaka.ui@issystem.example';
  document.getElementById('mail-setup-password').value = 'ui-secret-123';
  document.getElementById('mail-setup-imap-host').value = 'imap.issystem.example';
  document.getElementById('mail-setup-imap-port').value = '993';
  document.getElementById('mail-setup-form').requestSubmit();
});
await sleep(1500);
const savedModal = await snapshot(page);
const dbAfterSave = await query(
  `SELECT id, email_address, status, password_enc FROM mail_accounts WHERE user_id = 'kyomu01' ORDER BY created_at, id LIMIT 1`
);
check('保存でモーダルは閉じず、chips に保存済みアカウントが並ぶ',
  savedModal.settingsModal.open === true && savedModal.settingsModal.chipCount === 2 &&
  savedModal.settingsModal.chips[0].value !== '__new__' && savedModal.settingsModal.chips[0].selected === true &&
  savedModal.settingsModal.chips[0].text.includes('tanaka.ui@issystem.example') &&
  savedModal.settingsModal.chips[0].text.includes('パスワード設定済み') &&
  savedModal.settingsModal.chips[1].value === '__new__',
  savedModal.settingsModal.chips);
check('保存済みアカウントのフォームへ切り替わり、パスワード欄は空欄・任意（平文を返さない）',
  savedModal.passwordValue === '' && savedModal.passwordRequired === false &&
  savedModal.passwordPlaceholder.includes('変更する場合のみ入力') &&
  savedModal.emailValue === 'tanaka.ui@issystem.example' &&
  savedModal.imapHostValue === 'imap.issystem.example',
  { passwordValue: savedModal.passwordValue, required: savedModal.passwordRequired, ph: savedModal.passwordPlaceholder, email: savedModal.emailValue });
check('保存済みパスワード判定は DB の暗号文から出し、平文・復号値を返さない',
  dbAfterSave.rows[0]?.password_enc && dbAfterSave.rows[0].password_enc.length > 20 &&
  !JSON.stringify(savedModal).includes('ui-secret-123'),
  { encLen: dbAfterSave.rows[0]?.password_enc?.length, status: dbAfterSave.rows[0]?.status });
check('保存で裏の画面が受信箱へ切り替わる（モーダルは手前のまま）', savedModal.hasInbox === true, { hasInbox: savedModal.hasInbox });
// 検証用メッセージを DB へ登録し、再読み込みで「DB 読み出しの一覧表示」を实測する（実IMAPは到達不能）
await seedMailMessages();
await page.reload({ waitUntil: 'networkidle2' });
await sleep(1200);

// 4a0. ページ再読み込み後はメールタブを開く前から受信箱が裏で読み込まれている (メールタブはダッシュボードのまま)
const preLoad = await snapshot(page);
check('メールタブを開く前から受信箱の1ページ目と未読バッジが裏で読めている（ページ再読み込み時）',
  preLoad.mailSnap && preLoad.mailSnap.pagination?.loadedInbox === PAGE &&
  preLoad.unreadBadgeText === String(SEED_INBOX_UNREAD) && preLoad.unreadBadgeHidden === false &&
  preLoad.toasts.every((t) => !t.includes('受信できませんでした')),
  { loadedInbox: preLoad.mailSnap?.pagination?.loadedInbox, badge: preLoad.unreadBadgeText, hidden: preLoad.unreadBadgeHidden });

// 4a0b. prime 通知 (ログイン直後の未読1ページ分) の「ストア未作成」分岐を実測する:
//       ストアを作り1ページ目を DB から読み、件数・未読だけ更新し、prime はトーストを出さない
const primeAccountId = preLoad.mailSnap?.accounts[0]?.id;
await page.evaluate(() => window.__mailClearStore());
const primeApplied = await page.evaluate(async (accountId) => {
  const mod = await import('/js/modules/mail.module.js');
  return await mod.applyMailSocketUpdate({ account_id: accountId, folder: 'inbox', added: 1, prime: true, newest_subject: 'prime' });
}, primeAccountId);
await sleep(600);
const primeSnap = await snapshot(page);
const primeStore = await page.evaluate((accountId) => {
  const s = window.__mailSnap(accountId);
  return { loadedInbox: s.pagination.loadedInbox, inboxTotal: s.pagination.inboxTotal, unread: s.accounts.find((a) => a.id === accountId)?.unread ?? null };
}, primeAccountId);
check('prime 通知はストア未作成でも1ページ目を DB から作り、新着トーストを出さない',
  primeApplied === true && primeStore.loadedInbox === PAGE && primeStore.inboxTotal === SEED_INBOX_TOTAL &&
  primeStore.unread === SEED_INBOX_UNREAD && primeSnap.unreadBadgeText === String(SEED_INBOX_UNREAD) &&
  primeSnap.toasts.every((t) => !t.includes('新着メール')),
  { applied: primeApplied, store: primeStore, badge: primeSnap.unreadBadgeText, toasts: primeSnap.toasts.slice(-1) });

// 画面状態をクリーンへ戻す (ストアを空にしてメールタブ開来の通常ロード経路で4フォルダを読み直させる)
await page.evaluate(() => window.__mailClearStore());
await page.click('.app-sidebar [data-tab="mail"]');
await sleep(1800);
const configured = await snapshot(page);
check('保存で受信箱へ切り替わる', configured.hasInbox === true && configured.hasForm === false, { hasInbox: configured.hasInbox, hasForm: configured.hasForm });
check('アカウントタブに接続アカウントのアドレスが表示される（ヘッダーの接続アカウント行は廃止）',
  configured.accountTabCount === 1 && configured.accountTabActive === 'tanaka.ui@issystem.example' &&
  configured.accountTabsText.includes('tanaka.ui@issystem.example') &&
  !/接続アカウント|最終受信確認/.test(configured.fullViewText),
  { count: configured.accountTabCount, active: configured.accountTabActive, text: configured.accountTabsText.slice(0, 120) });

// 4a2. ヘッダーコントロール高さは掲示板・施設物品予約と同じ 2.4rem に統一（メール設定と再読み込みは 2.4rem 正方形）
const hc = configured.headerInfo;
check('メール設定・新規作成・再読み込みボタンは 2.4rem 高に統一（メール設定と再読み込みは 2.4rem 正方形）',
  hc && hc.settingsH === hc.targetH && hc.settingsW === hc.targetH && hc.composeH === hc.targetH &&
  hc.refreshH === hc.targetH && hc.refreshW === hc.targetH,
  { settingsH: hc?.settingsH, settingsW: hc?.settingsW, composeH: hc?.composeH,
    refreshH: hc?.refreshH, refreshW: hc?.refreshW, targetH: hc?.targetH });
check('設定済みヘッダーに受信箱案内文は出ない',
  !/はじめてご利用|暗号化して保存/.test(configured.fullViewText),
  { fullViewText: configured.fullViewText.slice(0, 120) });

// 4a3. 受信ボタンはダウンロードアイコン（リロード表示から変更。2.4rem 正方形の寸法は維持）
check('受信ボタンはダウンロードアイコン（refresh-cw アイコンは使わない）',
  configured.refreshIconClass.includes('lucide-download') && !configured.refreshIconClass.includes('lucide-refresh-cw'),
  { refreshIconClass: configured.refreshIconClass });

// 4a4. ヘッダーの下書きタブ切り替えボタン（下書き保存と受信ボタンの間・高さ2.4rem・左右余白は他ヘッダーボタンと同一）
const hf = configured.folderBtn;
check('ヘッダーの下書きタブボタンは下書き保存と受信の間に並び、高2.4rem・左右余白8px以上',
  hf && hf.text === '下書き' && hf.aria.includes('下書き') && hf.h === hf.targetH &&
  hf.saveDraftH === hf.targetH && hf.refreshH === hf.targetH &&
  hf.gapLeft >= 8 && hf.gapRight >= 8 && hf.rightInset > 0,
  { text: hf?.text, aria: hf?.aria, h: hf?.h, targetH: hf?.targetH, saveDraftH: hf?.saveDraftH,
    refreshH: hf?.refreshH, gapLeft: hf?.gapLeft, gapRight: hf?.gapRight, rightInset: hf?.rightInset });

// 4a5. 4フォルダタブは面板の右端まで埋まり、2番目以降に2pxの区切り線（区切り線はタブ面内。右端の隙は面板枠2pxだけ）
const btg = configured.boxTabGeo;
check('4フォルダタブは面板の右端まで埋まり、2番目以降に2px区切り線（右端到達・幅差2px以下・隙間0）',
  btg && btg.tabCount === 4 && btg.fillRatio === 1 && btg.gap === 0 && btg.bl[0] === 0 &&
  btg.bl.slice(1).every((b) => b === 2) &&
  (Math.max(...btg.widths) - Math.min(...btg.widths)) <= 2 && btg.lastRightGap === 2,
  { tabCount: btg?.tabCount, widths: btg?.widths, bl: btg?.bl, fillRatio: btg?.fillRatio,
    lastRightGap: btg?.lastRightGap, containerW: btg?.containerW });

// 4a4. アカウントタブの配置（受信ボックス・送信ボックスタブの上にアカウントタブ、末尾に追加 (+) タブ）
check('アカウントタブが受信ボックス・送信ボックスタブより上にある',
  configured.accountTabsAboveBox === true, { accountTabsAboveBox: configured.accountTabsAboveBox });
check('アカウントタブの末尾にアカウント追加 (+) タブがある',
  configured.addAccountBtn === true, { addAccountBtn: configured.addAccountBtn });

// 4a5. サーバー側cron受信による WSS 通知フック（クライアント自律受信は廃止済み 2026/11/13）
check('設定済みで WSS 通知ハンドラが登録される（受信は常時 IMAP IDLE。クライアント側 setInterval も60秒cron受信も無し。再接続窓は25〜29分）',
  configured.mailSnap && configured.mailSnap.clientPollMs === null && configured.mailSnap.clientPolling === false &&
  configured.mailSnap.serverPollMs === null &&
  configured.mailSnap.idleReconnectMinMs === 1500000 && configured.mailSnap.idleReconnectMaxMs === 1740000 &&
  configured.mailSnap.socketBound === true &&
  configured.mailSnap.activeAccountId === configured.mailSnap.accounts[0]?.id &&
  configured.toasts.every((t) => !t.includes('受信できませんでした')) &&
  configured.hasInbox === true && configured.listItems.length >= 3,
  { mailSnap: configured.mailSnap, toasts: configured.toasts.slice(-2), items: configured.listItems.length });

// 4a-test. ヘッダーに接続テストボタンは無い（接続テストはメール設定メニューに統合済み）
check('ヘッダーに接続テストボタンは無い（接続テストはメール設定メニューへ統合）',
  configured.hasHeaderTestBtn === false, { hasHeaderTestBtn: configured.hasHeaderTestBtn });
check('メール設定ボタンはアイコンのみ（文字なし・aria-label・settings アイコン・2.4rem 正方形）',
  configured.settingsBtn === '' && configured.settingsAriaLabel.includes('メール設定') &&
  configured.settingsIconClass.includes('lucide-settings') &&
  hc && hc.settingsH === hc.targetH && hc.settingsW === hc.targetH,
  { settingsBtn: configured.settingsBtn, aria: configured.settingsAriaLabel, icon: configured.settingsIconClass,
    settingsH: hc?.settingsH, settingsW: hc?.settingsW });
check('「設定保存済み（未接続確認）」バッヂは出ない（未接続確認ではヘッダーにバッヂが無い）',
  configured.statusBadgeText === '' && !/未接続確認|設定保存済み/.test(configured.fullViewText),
  { statusBadgeText: configured.statusBadgeText, headerText: configured.headerText.slice(0, 110) });
// 4f-2 でメール設定メニュー内の「接続テスト」を実行する（受信箱表示と右本文はそのまま続く）

// 4b. 「メール設定」ボタン（アイコンのみ）と受信箱案内文
check('設定済みヘッダーの右端にメール設定ボタン（アイコンのみ）と受信ボタンが並ぶ',
  configured.settingsBtn === '' && configured.settingsAriaLabel.includes('メール設定') &&
  configured.refreshIconClass.includes('lucide-download'),
  { settingsBtn: configured.settingsBtn, aria: configured.settingsAriaLabel, icon: configured.refreshIconClass });

// 4c. 左ペイン: タイトルと日時
const timeRe = /^\d{2}\/\d{2} \d{2}:\d{2}$/;
check('左一覧にタイトルと日時が並ぶ',
  configured.listItems.length >= 3 && configured.listItems.every((i) => i.subject.length > 0 && timeRe.test(i.time)),
  configured.listItems.map((i) => `${i.subject} | ${i.time}`));

// 4d. 右ペイン: 初期選択の本文
check('初期選択で右ペインに本文',
  configured.listItems[0]?.selected === true &&
  configured.detailSubject === configured.listItems[0]?.subject &&
  configured.detailBody.length > 40 &&
  /\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}/.test(configured.detailDatetime),
  { detailSubject: configured.detailSubject, detailDatetime: configured.detailDatetime, bodyLen: configured.detailBody.length });

// 4e. 2件目を選ぶと右ペインが切り替わり既読になる
const secondId = configured.listItems[1]?.id;
await page.evaluate((id) => document.querySelector(`#mail-inbox-list [data-mail-id="${id}"]`)?.click(), secondId);
await sleep(900);
const afterSelect = await snapshot(page);
check('別メールを選ぶと右本文が切り替わる',
  afterSelect.detailSubject === configured.listItems[1]?.subject && afterSelect.detailBody.length > 40,
  { detailSubject: afterSelect.detailSubject });
check('選んだメールが既読扱い (未読バッジ 26->25。読み込み済みページだけでなく全履歴の未読を使う)',
  afterSelect.unreadBadgeText === String(SEED_INBOX_UNREAD - 1) && afterSelect.unreadBadgeHidden === false,
  { badge: afterSelect.unreadBadgeText, dots: afterSelect.listItems.map((i) => (i.readDot ? 'read' : 'unread')) });

// 4g. 受信/送信済みタブの切替（DB の folder='sent' を1ページ目50件と右本文で表示する。件数表示はDB総件数）
await page.click('#mail-tab-sent');
await sleep(600);
const sentView = await snapshot(page);
check('受信タブはDB総件数118件・送信済みタブはDB総件数60件を表示する（スクロール位置は先頭へ）',
  sentView.tabs.sentActive === true && sentView.tabs.inboxActive === false &&
  sentView.tabs.inboxText.includes(`全 ${SEED_INBOX_TOTAL}件`) && sentView.tabs.sentText.includes(`全 ${SEED_SENT_TOTAL}件`) &&
  sentView.listScrollTop === 0 && sentView.listItems.length === PAGE &&
  sentView.listItems.every((i) => i.subject.startsWith('送信済みメール')) &&
  sentView.detailSubject.startsWith('送信済みメール'),
  { tabs: sentView.tabs, items: sentView.listItems.length, scrollTop: sentView.listScrollTop, detail: sentView.detailSubject });
check('送信ボックス1ページ目は50件、カーソルは表示中ボックス最古の行（受信・送信ボックス共通のkeyset）',
  sentView.mailSnap?.pagination?.folder === 'sent' && sentView.mailSnap?.pagination?.loadedSent === PAGE &&
  sentView.mailSnap?.pagination?.sentTotal === SEED_SENT_TOTAL && sentView.mailSnap?.pagination?.sentHasMore === true &&
  sentView.mailSnap?.pagination?.oldest.endsWith(`+${sentView.listItems[PAGE - 1].id}`),
  { pagination: sentView.mailSnap?.pagination, oldestItem: sentView.listItems[PAGE - 1]?.id });

// 4g2. 「新規作成」モーダル（SMTP が到達不能なため送信は失敗トーストになり、モーダルは開いたまま）
check('新規作成ボタンがある', sentView.tabs.composeText.includes('新規作成'), sentView.tabs.composeText);
await page.click('#mail-btn-compose');
await sleep(500);
const composed = await snapshot(page);
check('新規作成モーダルに宛先・件名・本文欄と送信ボタンが並ぶ',
  composed.modalOpen === true && composed.modalFields === true,
  { modalOpen: composed.modalOpen, fields: composed.modalFields });
// モーダルは #modal-container 常設でスクリーンが画面全体を覆い、カードは画面内に収まる
// （#view-mail の fadeIn transform を包含ボックスにするとスクリムがタブ面だけになりカード上部が切れる）
check('新規作成モーダルは画面全体を覆い、カードは画面内に収まる（タイトルバーがクリップされない）',
  composed.modalGeo && composed.modalGeo.parent === 'modal-container' &&
  composed.modalGeo.overlay.x === 0 && composed.modalGeo.overlay.y === 0 &&
  composed.modalGeo.overlay.w === composed.modalGeo.viewport.w &&
  composed.modalGeo.overlay.h === composed.modalGeo.viewport.h &&
  composed.modalGeo.card.y >= 0 &&
  composed.modalGeo.card.y + composed.modalGeo.card.h <= composed.modalGeo.viewport.h &&
  composed.modalGeo.centerHit === true,
  { modalGeo: composed.modalGeo, modalMounted: composed.composeMounted });
await page.evaluate(() => {
  document.getElementById('mail-compose-to').value = 'yamada@issystem.example';
  document.getElementById('mail-compose-subject').value = 'UI検証送信';
  document.getElementById('mail-compose-body').value = '新規作成モーダルからの検証本文です。';
  document.querySelector('#mail-compose-form button[type="submit"]').click();
});
await sleep(2500);
const sendFailed = await snapshot(page);
check('SMTP 到達不能で送信は失敗トーストになりモーダルは開いたまま',
  sendFailed.toasts.some((t) => t.includes('送信できませんでした')) && sendFailed.modalOpen === true,
  { toasts: sendFailed.toasts.slice(-1), modalOpen: sendFailed.modalOpen });
await page.click('#mail-compose-modal button.modal-close');
await sleep(400);
const closed = await snapshot(page);
check('閉じるボタンで新規作成モーダルが消える', closed.modalOpen === false, { modalOpen: closed.modalOpen });
// 受信箱タブへ戻す（次のセクションは受信箱表示で検証する。先読みタイマー 300ms が発火する前に1ページ目を実測する）
await page.click('#mail-tab-inbox');
await sleep(150);

// 4g3. 受信・送信ボックスの50件ずつの無限スクロール（DB総件数表示・keysetカーソル・Append表示位置・IMAP過去分）
const scrollListToBottom = async (ms = 1200) => {
  await page.evaluate(() => {
    const el = document.getElementById('mail-inbox-list');
    el.scrollTop = el.scrollHeight;
  });
  await sleep(ms);
};

// 1ページ目は50件、件数表示はDB総件数、has_more=true、カーソルは最古の行（受信・送信ボックス共通のkeyset）
const page1Inbox = await snapshot(page);
check('受信箱1ページ目は50件・件数表示はDB総件数118件・has_more=true・カーソルは最古の行・先読みウィンドウは2ページ分100件',
  page1Inbox.listItems.length === PAGE && page1Inbox.tabs.inboxText.includes(`全 ${SEED_INBOX_TOTAL}件`) &&
  page1Inbox.mailSnap?.pageSize === PAGE && page1Inbox.mailSnap?.pagination?.folder === 'inbox' &&
  page1Inbox.mailSnap?.pagination?.loadedInbox === PAGE && page1Inbox.mailSnap?.pagination?.inboxTotal === SEED_INBOX_TOTAL &&
  page1Inbox.mailSnap?.pagination?.inboxHasMore === true && page1Inbox.mailSnap?.pagination?.canLoadOlder === true &&
  page1Inbox.mailSnap?.pagination?.inboxImapMore === null &&
  page1Inbox.mailSnap?.pagination?.prefetchPages === 2 && page1Inbox.mailSnap?.pagination?.aheadRows === PAGE * 2 &&
  page1Inbox.mailSnap?.pagination?.rowHeight > 0 &&
  page1Inbox.mailSnap?.pagination?.aheadPx === Math.round(PAGE * 2 * page1Inbox.mailSnap?.pagination?.rowHeight) &&
  page1Inbox.mailSnap?.pagination?.needsPrefetch === true &&
  page1Inbox.mailSnap?.pagination?.oldest.endsWith(`+${page1Inbox.listItems[PAGE - 1].id}`),
  { items: page1Inbox.listItems.length, tab: page1Inbox.tabs.inboxText, pagination: page1Inbox.mailSnap?.pagination });

// 裏先読み: viewport の下に2ページ分 (100件) のバッファを維持するため、スクロールしなくてもDBの過去ページをAppendする。
// バッファが足りるまで1ページずつ読み進める (50件単位の読み込み待ちを出さない)。DB尽きはIMAP過去分を依頼するが到達不能でトースト、
// 表示は止まらず「過去のメールは未取り込み（IMAP に到達できない）」と再試行ボタンを出す (到達不能を「尽きた」と断定しない)
await sleep(3600);
const prefetched = await snapshot(page);
check('スクロールなしの裏先読みが受信箱を全件 (118件) までAppendする（表示位置は先頭のまま、IMAP到達不能は未取り込み表示と再試行ボタン）',
  prefetched.listItems.length === SEED_INBOX_TOTAL &&
  prefetched.mailSnap?.pagination?.loadedInbox === SEED_INBOX_TOTAL &&
  prefetched.mailSnap?.pagination?.inboxHasMore === false &&
  prefetched.mailSnap?.pagination?.inboxImapMore === null &&
  prefetched.mailSnap?.pagination?.canLoadOlder === true &&
  prefetched.mailSnap?.pagination?.loadingOlder === false &&
  prefetched.mailSnap?.pagination?.footMode === 'retry' &&
  prefetched.mailSnap?.pagination?.imapRetryBtn === true &&
  prefetched.mailSnap?.pagination?.imapRetryCooldownMs === 30000 &&
  prefetched.mailSnap?.pagination?.imapRetryMs > 20000 &&
  prefetched.listScrollTop === 0 && prefetched.loaderText === '' &&
  prefetched.pageText.includes('過去のメールは未取り込み') &&
  prefetched.retryBtnText === '過去のメールを読む' &&
  prefetched.listItems[0].subject === 'UI検証メール3' &&
  prefetched.toasts.some((t) => t.includes('過去のメールを取得できませんでした')),
  { items: prefetched.listItems.length, scrollTop: prefetched.listScrollTop, loader: prefetched.loaderText,
    pageText: prefetched.pageText, retryBtn: prefetched.retryBtnText, toasts: prefetched.toasts.slice(-1),
    pagination: prefetched.mailSnap?.pagination });

// 最下部スクロール: 先読み済みの全行がそのまま表示され、表示位置はスクロールに追従する（Appendで先頭へ戻さない）
await scrollListToBottom();
const bottomInbox = await snapshot(page);
check('最下部スクロールでは先読み済みの118件がそのまま表示され、表示位置はスクロール位置に追従する（末尾行は最古の過去メールと再試行ボタン）',
  bottomInbox.listItems.length === SEED_INBOX_TOTAL && bottomInbox.listScrollTop > 0 &&
  bottomInbox.listScrollTop === bottomInbox.mailSnap?.pagination?.scrollTop &&
  bottomInbox.listItems[SEED_INBOX_TOTAL - 1].subject === '過去メール1' &&
  bottomInbox.mailSnap?.pagination?.oldest.endsWith(`+${bottomInbox.listItems[SEED_INBOX_TOTAL - 1].id}`) &&
  bottomInbox.mailSnap?.pagination?.footMode === 'retry' &&
  bottomInbox.mailSnap?.pagination?.imapRetryBtn === true &&
  bottomInbox.mailSnap?.pagination?.imapRetryMs > 0 &&
  bottomInbox.detailBody.length > 40 && bottomInbox.hasInbox === true,
  { items: bottomInbox.listItems.length, scrollTop: bottomInbox.listScrollTop, pageText: bottomInbox.pageText,
    pagination: bottomInbox.mailSnap?.pagination });

// 再試行ボタン（#mail-older-retry-btn）はクールダウンを解いて即 IMAP へ過去分を再依頼する (到達不能は失敗トースト、表示はそのまま)
// クールダウンの再設定 (imapRetryMs が再試行後の30秒へ進む) を再試行発生の実測根拠とする
// /mail/inbox/older の呼び出し回数を実測する (ボタンが保留タイマーを待たずに即IMAPへ叩く根拠)
await page.evaluate(() => {
  window.__olderCalls = 0;
  const orig = window.fetch;
  window.fetch = function (...args) {
    if (String(args[0]).includes('/mail/inbox/older')) window.__olderCalls += 1;
    return orig.apply(this, args);
  };
});
const retryMsBefore = bottomInbox.mailSnap?.pagination?.imapRetryMs;
const topBeforeRetry = bottomInbox.listScrollTop;
await page.click('#mail-older-retry-btn');
await sleep(1600);
const retryInbox = await snapshot(page);
const olderCalls = await page.evaluate(() => window.__olderCalls);
check('「過去のメールを読む」ボタンはクールダウンを解いて IMAP を再依頼する（到達不能は失敗トースト、118件と表示位置はそのまま、クールダウンが30秒へ再設定）',
  retryInbox.toasts.some((t) => t.includes('過去のメールを取得できませんでした')) &&
  retryInbox.listItems.length === SEED_INBOX_TOTAL && retryInbox.listScrollTop === topBeforeRetry &&
  retryInbox.loaderText === '' && olderCalls > 0 &&
  retryInbox.mailSnap?.pagination?.inboxImapMore === null &&
  retryInbox.mailSnap?.pagination?.footMode === 'retry' &&
  retryInbox.mailSnap?.pagination?.imapRetryBtn === true &&
  retryInbox.mailSnap?.pagination?.imapRetryMs > 20000 &&
  retryInbox.mailSnap?.pagination?.imapRetryMs > retryMsBefore - 2000 &&
  retryInbox.pageText.includes('過去のメールを読む'),
  { items: retryInbox.listItems.length, scrollTop: retryInbox.listScrollTop, pageText: retryInbox.pageText,
    loader: retryInbox.loaderText, retryMsBefore, olderCalls,
    toasts: retryInbox.toasts.slice(-2), pagination: retryInbox.mailSnap?.pagination });

// クールダウン中にスクロールしても IMAP を叩く読み込みは発生しない（表示位置と118件はそのまま、再試行ボタンが残る）
const topBeforeIdle = retryInbox.listScrollTop;
await scrollListToBottom();
const idleInbox = await snapshot(page);
check('IMAP未取り込みの受信箱をクールダウン中にスクロールしても読み込みは発生せず表示はそのまま（118件・表示位置不変・再試行ボタン）',
  idleInbox.listItems.length === SEED_INBOX_TOTAL && idleInbox.mailSnap?.pagination?.loadingOlder === false &&
  idleInbox.listScrollTop === topBeforeIdle && idleInbox.pageText.includes('過去のメールを読む') &&
  idleInbox.mailSnap?.pagination?.footMode === 'retry' && idleInbox.mailSnap?.pagination?.imapRetryMs > 0,
  { items: idleInbox.listItems.length, scrollTop: idleInbox.listScrollTop, pageText: idleInbox.pageText,
    pagination: idleInbox.mailSnap?.pagination });

// 受信ボタン（リフレッシュ）のIMAP失敗も表示を止めない（118件と右本文が残り、追加読み込みも発生しない）
// IMAP 失敗のトーストはサーバーの接続試行が終わって出る。固定 sleep だと負荷で応答が遅れ
// トーストを取り逃して失敗するので、トーストが出るまで polling する（最大12秒）
await page.click('#mail-btn-refresh');
let refreshFail = await snapshot(page);
for (let i = 0; i < 40 && !refreshFail.toasts.some((t) => t.includes('受信できませんでした')); i++) {
  await sleep(300);
  refreshFail = await snapshot(page);
}
check('受信ボタンのIMAP失敗はトーストだけ（118件と右本文・再試行ボタンはそのまま、追加読み込みなし）',
  refreshFail.toasts.some((t) => t.includes('受信できませんでした')) &&
  refreshFail.listItems.length === SEED_INBOX_TOTAL && refreshFail.detailBody.length > 40 &&
  refreshFail.pageText.includes('過去のメールを読む') &&
  refreshFail.mailSnap?.pagination?.loadingOlder === false,
  { toasts: refreshFail.toasts.slice(-1), items: refreshFail.listItems.length });

// 送信ボックスの過去ページ（50件 -> スクロールで60件、尽きたら「これより過去のメールはありません」）
await page.click('#mail-tab-sent');
await sleep(600);
await scrollListToBottom();
const sentPage2 = await snapshot(page);
check('送信ボックスはスクロールで60件Append（総件数60件でhas_more=false・尽きた終了表示・表示位置そのまま）',
  sentPage2.listItems.length === SEED_SENT_TOTAL && sentPage2.mailSnap?.pagination?.loadedSent === SEED_SENT_TOTAL &&
  sentPage2.mailSnap?.pagination?.sentHasMore === false && sentPage2.mailSnap?.pagination?.canLoadOlder === false &&
  sentPage2.mailSnap?.pagination?.footMode === 'exhausted' &&
  sentPage2.pageText === 'これより過去のメールはありません' && sentPage2.listScrollTop > 0 &&
  sentPage2.tabs.sentText.includes(`全 ${SEED_SENT_TOTAL}件`),
  { items: sentPage2.listItems.length, pagination: sentPage2.mailSnap?.pagination, pageText: sentPage2.pageText });

// 受信ボックスタブへ戻すと先頭表示（スクロール位置は引き継がない。読み込み済みの過去ページは保持）
await page.click('#mail-tab-inbox');
await sleep(600);
const backTopInbox = await snapshot(page);
check('受信ボックスタブへ戻すと先頭表示（スクロール位置は先頭。読み込み済みの過去ページは保持し118件）',
  backTopInbox.listScrollTop === 0 && backTopInbox.listItems.length === SEED_INBOX_TOTAL &&
  backTopInbox.listItems[0].subject === 'UI検証メール3' &&
  backTopInbox.mailSnap?.pagination?.loadedInbox === SEED_INBOX_TOTAL &&
  backTopInbox.mailSnap?.pagination?.inboxTotal === SEED_INBOX_TOTAL,
  { scrollTop: backTopInbox.listScrollTop, items: backTopInbox.listItems.length, loaded: backTopInbox.mailSnap?.pagination?.loadedInbox });

// 4f. ヘッダーの「メール設定」（アイコンのみ）で body 直下 #modal-container の接続設定モーダルが開く
await page.click('#mail-btn-settings');
await sleep(600);
const opened = await snapshot(page);
check('メール設定ボタン（アイコンのみ）で #modal-container のモーダルが開く（タブビュー内ではない）',
  opened.hasForm === true && opened.formInSettingsModal === true && opened.formInMailView === false &&
  opened.settingsModal.mounted === true && opened.settingsModal.open === true &&
  opened.settingsModal.host === 'modal-container',
  { hasForm: opened.hasForm, inModal: opened.formInSettingsModal, host: opened.settingsModal.host });
check('モーダルは画面全体を覆い、カードは画面内に収まる（中央がモーダルへヒット）',
  opened.settingsModal.geo.centerHit === true &&
  opened.settingsModal.geo.overlay.w === 1280 && opened.settingsModal.geo.overlay.h === 900 &&
  opened.settingsModal.geo.card.x >= 0 && opened.settingsModal.geo.card.y >= 0 &&
  opened.settingsModal.geo.card.x + opened.settingsModal.geo.card.w <= 1280,
  opened.settingsModal.geo);
check('開いた時点の選択は表示中アカウントで、フォームは「接続設定の編集」',
  opened.emailValue === 'tanaka.ui@issystem.example' &&
  opened.mailSnap.settings.targetEmail === 'tanaka.ui@issystem.example' &&
  opened.settingsModal.formTitle.includes('接続設定の編集'),
  { email: opened.emailValue, title: opened.settingsModal.formTitle, target: opened.mailSnap.settings.targetEmail });
check('「設定するアカウント」chips は保存済み1件と「新規追加」の2個で、保存済みアカウントが選択中',
  opened.settingsModal.chipCount === 2 &&
  opened.settingsModal.chips[0].value !== '__new__' && opened.settingsModal.chips[0].selected === true &&
  opened.settingsModal.chips[0].text.includes('tanaka.ui@issystem.example') &&
  opened.settingsModal.chips[0].text.includes('パスワード設定済み') &&
  opened.settingsModal.chips[1].value === '__new__' && opened.settingsModal.chips[1].selected === false,
  opened.settingsModal.chips);
check('保存済みパスワードは空欄・任意入力で平文を返さず、「保存済み」バッヂと空欄の案内が出る',
  opened.passwordValue === '' && opened.passwordRequired === false &&
  opened.passwordPlaceholder.includes('変更する場合のみ入力') &&
  opened.passwordPlaceholder.includes('空欄なら保存済みのまま') &&
  opened.settingsModal.savedBadge.includes('保存済み') &&
  opened.mailSnap.settings.targetHasPassword === true &&
  !JSON.stringify(opened).includes('ui-secret-123'),
  { value: opened.passwordValue, required: opened.passwordRequired, badge: opened.settingsModal.savedBadge });
check('上級設定は閉じた <details> で、その中にフォルダ一覧ボタンとフォルダスロットがある',
  opened.advancedOpen === false && opened.hasFolderBtn === true && opened.hasRemoveBtn === true &&
  opened.folderListBtnText === 'フォルダ一覧を取得' && opened.folderSlotText === '',
  { advanced: opened.advancedOpen, folderBtn: opened.hasFolderBtn, removeBtn: opened.hasRemoveBtn });
check('フォーム直下に「接続テスト」ボタンがあり、結果スロットはまだ空（テスト結果はモーダル専用）',
  opened.formTestBtnText.includes('接続テスト') && opened.testResultText === '' &&
  opened.resultInSettings === false && opened.mailSnap.settings.testText === '',
  { btn: opened.formTestBtnText, test: opened.mailSnap.settings.testText });
check('メール設定モーダルを開いても「設定保存済み（未接続確認）」バッヂは出ない',
  opened.statusBadgeText === '' && !/未接続確認|設定保存済み/.test(opened.fullViewText),
  { statusBadgeText: opened.statusBadgeText, headerText: opened.headerText.slice(0, 110) });

// 4f-2. 保存済みパスワードの保持 (1): 空欄ままの再保存でも DB の password_enc は改写されない。
//       API レスポンスにも平文・復号値は出ない（has_password 真偽だけ）。
//       保存は status を UNVERIFIED へ戻すため、接続テスト (4f-2b) はこのあとに実行して FAILED を残す
const encBefore = (await query(
  `SELECT password_enc FROM mail_accounts WHERE email_address = 'tanaka.ui@issystem.example'`
)).rows[0]?.password_enc;
await page.evaluate(() => {
  // パスワードはあえて空欄のまま =「変更しない」（サーバー側が保存済み暗号文へフォールバックする）
  document.getElementById('mail-setup-password').value = '';
  document.getElementById('mail-setup-imap-host').value = 'imap.issystem.example';
  document.getElementById('mail-setup-imap-port').value = '993';
  document.getElementById('mail-setup-smtp-host').value = 'smtp.issystem.example';
  document.getElementById('mail-setup-smtp-port').value = '465';
});
await page.evaluate(() => document.getElementById('mail-setup-form').requestSubmit());
await sleep(1800);
const resaved = await snapshot(page);
const encAfter = (await query(
  `SELECT password_enc FROM mail_accounts WHERE email_address = 'tanaka.ui@issystem.example'`
)).rows[0]?.password_enc;
check('空欄パスワードでの再保存も保存済み暗号文をそのまま据え置く（password_enc は改写されない）',
  !!encBefore && !!encAfter && encAfter === encBefore && encAfter.length > 20,
  { beforeLen: encBefore?.length, afterLen: encAfter?.length, same: encAfter === encBefore });
check('再保存の API レスポンスにも平文・復号値は出ず、has_password 真偽だけが返る',
  resaved.mailSnap.accounts.find((a) => a.email === 'tanaka.ui@issystem.example')?.has_password === true &&
  resaved.mailSnap.settings.targetHasPassword === true &&
  resaved.passwordValue === '' && resaved.settingsModal.savedBadge.includes('保存済み') &&
  !JSON.stringify(resaved).includes('ui-secret-123'),
  { hasPassword: resaved.mailSnap.settings.targetHasPassword, badge: resaved.settingsModal.savedBadge, pw: resaved.passwordValue });
check('再保存でもモーダルは開いたまま・裏の画面は受信箱のままで、保存で status は UNVERIFIED へ戻りバッヂは消える',
  resaved.settingsModal.open === true && resaved.hasInbox === true && resaved.hasForm === true &&
  resaved.statusBadgeText === '',
  { modalOpen: resaved.settingsModal.open, inbox: resaved.hasInbox, form: resaved.hasForm, badge: resaved.statusBadgeText });

// 4f-2b. 保存済みパスワードの保持 (2): 空欄の接続テストは保存済み暗号文へフォールバックして実行される
//        （「パスワードが必要」トーストは出ない）。到達不能サーバーなので IMAP/SMTP とも NG になり、
//        編集中のアカウントのテストなので成否は status=FAILED に記録され、ヘッダーバッヂが「接続失敗」へ更新される
await page.click('#mail-btn-test-form');
await sleep(600);
const formTesting = await snapshot(page);
check('接続テスト実行中の案内トースト', formTesting.toasts.some((t) => t.includes('接続テストを実行しています')), formTesting.toasts.slice(-2));
await sleep(2400);
const formTested = await snapshot(page);
check('パスワード空欄でも保存済み暗号文で接続テストが実行される（「パスワードが必要」の警告は出ない）',
  !formTested.toasts.some((t) => t.includes('パスワードが必要') || t.includes('登録してください') || t.includes('実行できません')),
  { toasts: formTested.toasts.slice(-2), test: formTested.mailSnap.settings.testText.slice(0, 140) });
check('テスト結果パネルはモーダル内の #mail-test-slot だけに出る（受信箱面 #view-mail には出さない）',
  formTested.formInSettingsModal === true && formTested.formInMailView === false &&
  formTested.resultInSettings === true && formTested.hasInbox === true &&
  formTested.mailSnap.settings.testText.includes('接続テスト結果'),
  { inModal: formTested.formInSettingsModal, inView: formTested.formInMailView,
    result: formTested.resultInSettings, inbox: formTested.hasInbox });
check('テスト結果パネルに IMAP / SMTP が並び、入力値のサーバー:ポートが実測される',
  formTested.testResultText.includes('接続テスト結果') &&
  formTested.testResultText.includes('imap.issystem.example:993') &&
  formTested.testResultText.includes('smtp.issystem.example:465') &&
  formTested.testResultText.includes('IMAP (受信): 接続 NG') &&
  formTested.testResultText.includes('SMTP (送信): 接続 NG'),
  { testResultText: formTested.testResultText.slice(0, 200) });
check('編集中のアカウントのテスト成否は status=FAILED に記録され、ヘッダーバッヂが「接続失敗」へ更新される',
  formTested.statusBadgeText === '接続失敗' && formTested.headerText.includes('接続失敗') &&
  formTested.mailSnap.accounts.find((a) => a.email === 'tanaka.ui@issystem.example')?.status === 'FAILED' &&
  formTested.toasts.some((t) => t.includes('接続テスト: 接続失敗')),
  { statusBadgeText: formTested.statusBadgeText, headerText: formTested.headerText.slice(0, 110), toasts: formTested.toasts.slice(-1) });
check('結果表示で設定フォームは消えず、入力値と空欄パスワードは無再描画でそのまま残る',
  formTested.hasForm === true && formTested.emailValue === 'tanaka.ui@issystem.example' &&
  formTested.imapHostValue === 'imap.issystem.example' && formTested.imapPortValue === '993' &&
  formTested.smtpHostValue === 'smtp.issystem.example' && formTested.smtpPortValue === '465' &&
  formTested.passwordValue === '',
  { email: formTested.emailValue, imap: `${formTested.imapHostValue}:${formTested.imapPortValue}`,
    smtp: `${formTested.smtpHostValue}:${formTested.smtpPortValue}`, pw: formTested.passwordValue });

// 4f-3. 「選択戻す」は編集内容だけを破棄して保存値へ戻す（保存はしない・モーダルは開いたまま）
await page.evaluate(() => {
  document.getElementById('mail-setup-imap-host').value = 'edited.issystem.example';
  document.getElementById('mail-setup-display').value = '編集中の表示名';
  document.getElementById('mail-setup-password').value = 'typed-but-not-saved';
});
await page.click('#mail-btn-cancel-edit');
await sleep(600);
const discarded = await snapshot(page);
check('「選択戻す」で編集内容だけ破棄され保存値へ戻る（モーダルは開いたまま・DB も改写されない）',
  discarded.settingsModal.open === true && discarded.hasForm === true &&
  discarded.imapHostValue === 'imap.issystem.example' && discarded.imapPortValue === '993' &&
  discarded.smtpHostValue !== 'edited.issystem.example' &&
  discarded.mailSnap.settings.targetEmail === 'tanaka.ui@issystem.example',
  { modalOpen: discarded.settingsModal.open, imap: discarded.imapHostValue, target: discarded.mailSnap.settings.targetEmail });
check('「選択戻す」でも未保存のパスワード入力と編集済み表示名は破棄される（平文を保存・返却しない）',
  discarded.passwordValue === '' &&
  !JSON.stringify(discarded).includes('typed-but-not-saved') &&
  !JSON.stringify(discarded).includes('ui-secret-123'),
  { pw: discarded.passwordValue, display: discarded.displayValue });

// 4f-4. X / 「閉じる」でモーダルが消え、元のメール画面（受信箱）へ戻る
await page.click('#mail-btn-close-settings');
await sleep(600);
const closedModal = await snapshot(page);
check('X でモーダルが消え、元のメール画面（受信箱）へ戻る（フォームはビュー内に再描画しない）',
  closedModal.settingsModal.mounted === false && closedModal.hasForm === false &&
  closedModal.formInSettingsModal === false && closedModal.formInMailView === false &&
  closedModal.hasInbox === true && closedModal.listItems.length >= 3,
  { mounted: closedModal.settingsModal.mounted, form: closedModal.hasForm,
    inModal: closedModal.formInSettingsModal, inbox: closedModal.hasInbox, items: closedModal.listItems.length });
check('テスト失敗状態 (status=FAILED) は受信箱面のヘッダーバッヂとして残る',
  closedModal.statusBadgeText === '接続失敗', { statusBadgeText: closedModal.statusBadgeText });
check('モーダルを閉じてもテスト結果パネルは受信箱面へ持ち出されない',
  closedModal.testResultText === '' && closedModal.resultInSettings === false &&
  !closedModal.fullViewText.includes('接続テスト結果'),
  { testResultText: closedModal.testResultText.slice(0, 60), inView: closedModal.resultInSettings });

// 4h. 複数アカウントの同時表示: 「+」タブでモーダルを新規追加モードで開き 2件目を追加し、アカウントタブで切り替える
await page.click('#mail-btn-add-account');
await sleep(600);
const adding = await snapshot(page);
check('「+」タブでモーダルが新規追加モードで開く（chips の末尾が「新規追加」選択・パスワードは必須）',
  adding.settingsModal.open === true && adding.mailSnap.settings.targetId === null &&
  adding.hasForm === true && adding.formInSettingsModal === true &&
  adding.settingsModal.chipCount === 2 &&
  adding.settingsModal.chips[1].value === '__new__' && adding.settingsModal.chips[1].selected === true &&
  adding.passwordRequired === true &&
  adding.passwordPlaceholder === 'メールサービスのパスワード',
  { open: adding.settingsModal.open, target: adding.mailSnap.settings.targetId,
    chips: adding.settingsModal.chips, required: adding.passwordRequired,
    ph: adding.passwordPlaceholder });
await page.evaluate(() => {
  document.getElementById('mail-setup-email').value = 'second.ui@issystem.example';
  document.getElementById('mail-setup-password').value = 'ui-secret-456';
  document.getElementById('mail-setup-imap-host').value = 'imap.issystem.example';
  document.getElementById('mail-setup-imap-port').value = '993';
  document.getElementById('mail-setup-form').requestSubmit();
});
await sleep(2000);
const addedSecond = await snapshot(page);
check('2件目の保存でもモーダルは開いたままで、保存済み判定が最新化され chips が3個になる（平文は返さない）',
  addedSecond.settingsModal.open === true && addedSecond.hasForm === true &&
  addedSecond.settingsModal.chipCount === 3 &&
  addedSecond.settingsModal.chips[2].value === '__new__' && addedSecond.settingsModal.chips[2].selected === false &&
  addedSecond.settingsModal.chips.some((c) => c.text.includes('second.ui@issystem.example') && c.text.includes('パスワード設定済み')) &&
  addedSecond.passwordValue === '' &&
  !JSON.stringify(addedSecond).includes('ui-secret-456'),
  { chips: addedSecond.settingsModal.chips, pw: addedSecond.passwordValue });
// ヘッダーの「メール設定」アイコンはモーダル背景に覆われるため、一旦閉じてからタブ面を検証する
await page.click('#mail-btn-close-settings');
await sleep(600);
const twoAccounts = await snapshot(page);
check('「+」タブで追加した 2件目のアカウントタブが増える',
  twoAccounts.accountTabCount === 2 && twoAccounts.accountTabsText.includes('second.ui@issystem.example') &&
  twoAccounts.accountTabActive === 'second.ui@issystem.example',
  { count: twoAccounts.accountTabCount, active: twoAccounts.accountTabActive, text: twoAccounts.accountTabsText.slice(0, 200) });
check('追加後は新アカウントの受信箱（空）を表示し、1件目の未読25は全アカウント合計のバッジに残る（サーバーの全履歴未読）',
  twoAccounts.listItems.length === 0 && twoAccounts.unreadBadgeText === String(SEED_INBOX_UNREAD - 1) &&
  twoAccounts.mailSnap.accounts.find((a) => a.email === 'tanaka.ui@issystem.example')?.unread === SEED_INBOX_UNREAD - 1,
  { items: twoAccounts.listItems.length, badge: twoAccounts.unreadBadgeText, snap: twoAccounts.mailSnap });

// 1件目のアカウントタブへ切り替えると読み込み済みの受信118件と右本文が戻る（切替時に受信問い合わせる）
const firstId = twoAccounts.mailSnap.accounts.find((a) => a.email === 'tanaka.ui@issystem.example').id;
await page.evaluate((id) => document.querySelector(`#mail-account-tabs [data-mail-account="${id}"]`).click(), firstId);
await sleep(1800);
const backFirst = await snapshot(page);
check('アカウントタブ切替で1件目の受信ボックス（読み込み済み118件・スクロール位置は先頭）と右本文が戻る',
  backFirst.accountTabActive === 'tanaka.ui@issystem.example' && backFirst.listItems.length === SEED_INBOX_TOTAL &&
  backFirst.listScrollTop === 0 && backFirst.detailBody.length > 40 &&
  backFirst.mailSnap?.pagination?.loadedInbox === SEED_INBOX_TOTAL,
  { active: backFirst.accountTabActive, items: backFirst.listItems.length, scrollTop: backFirst.listScrollTop,
    detail: backFirst.detailSubject, pagination: backFirst.mailSnap?.pagination });

// 4i. サーバー側cron受信 → WSS (mail:new_messages) 通知で一覧だけが無再描画に更新される
// (実 IMAP は到達不能なので、cron が受信して DB へ保存した状態を DB 側で再現する)
const wssAccountId = twoAccounts.mailSnap.accounts.find((a) => a.email === 'tanaka.ui@issystem.example').id;
await page.evaluate((id) => document.querySelector(`#mail-account-tabs [data-mail-account="${id}"]`).click(), wssAccountId);
await sleep(1200);
// WSS 検証節だけ受信ボックスを 4件（未読3）に整える（118件のシードは件数表示の検証用。節末で seedMailMessages() が戻る）
await query(`DELETE FROM mail_messages WHERE user_id = 'kyomu01' AND folder = 'inbox' AND account_id = '${wssAccountId}'`);
const wssSeedRows = [
  ['mail_kyomu01_wss_seed1', '9101', 'WSS 検証差出人1', 'wss1@issystem.example', 'WSS検証メール1',
    'WSS 検証用に整えた受信ボックスの1件目（既読）。件数表示と未読バッジの実測用本文です。', 1, '2026-11-10 09:00:00'],
  ['mail_kyomu01_wss_seed2', '9102', 'WSS 検証差出人2', 'wss2@issystem.example', 'WSS検証メール2',
    'WSS 検証用に整えた受信ボックスの2件目（未読）。件数表示と未読バッジの実測用本文です。', 0, '2026-11-11 10:00:00'],
  ['mail_kyomu01_wss_seed3', '9103', 'WSS 検証差出人3', 'wss3@issystem.example', 'WSS検証メール3',
    'WSS 検証用に整えた受信ボックスの3件目（未読）。件数表示と未読バッジの実測用本文です。', 0, '2026-11-12 11:00:00'],
];
for (const [id, uid, senderName, senderEmail, subject, body, isRead, receivedAt] of wssSeedRows) {
  await query(`INSERT INTO mail_messages (id, user_id, account_id, folder, uid, sender_name, sender_email, subject, body, is_read, received_at)
    VALUES ($1, 'kyomu01', $2, 'inbox', $3, $4, $5, $6, $7, $8, $9)`,
    [id, wssAccountId, uid, senderName, senderEmail, subject, body, isRead, receivedAt]);
}
// cron が受信して DB へ保存した状態を DB 側で再現する（実 IMAP は到達不能）
await query(`INSERT INTO mail_messages (id, user_id, account_id, folder, uid, sender_name, sender_email, subject, body, is_read, received_at)
  VALUES ('mail_kyomu01_wss', 'kyomu01', '${wssAccountId}', 'inbox', '9501', 'WSS 通知者', 'wss@issystem.example', 'WSS新着メール',
    'サーバー側cronが受信してDBへ保存した新着メール。WSS通知で一覧だけが無再描画に更新されることを確認する本文です。', 0, '2026-11-13 09:00:00')`);

// ノード作り替え (Animation 再発火) を実測するため一覧コンテナとタブ面へ識別マーカーを仕込む
await page.evaluate(() => {
  document.getElementById('mail-inbox-list').setAttribute('data-ui-marker', 'list');
  document.getElementById('mail-box-tabs').setAttribute('data-ui-marker', 'tabs');
});
const appliedWss = await page.evaluate((payload) => window.__mailApply(payload), {
  account_id: wssAccountId, user_id: 'kyomu01', account_email: 'tanaka.ui@issystem.example',
  added: 1, unread: 3, total: 4, newest_subject: 'WSS新着メール', newest_sender: 'WSS 通知者',
});
await sleep(400);
const afterWss = await snapshot(page);
check('WSS 通知で受信ボックスが DB の最新へ更新される (4件・未読3・件数表示も追従)',
  appliedWss === true && afterWss.listItems.length === 4 && afterWss.unreadBadgeText === '3' &&
  afterWss.boxCountText.includes('全 4件 / 未読 3件') && afterWss.inboxTabCountText === '4件' &&
  afterWss.listItems.some((i) => i.subject === 'WSS新着メール'),
  { applied: appliedWss, items: afterWss.listItems.length, badge: afterWss.unreadBadgeText,
    box: afterWss.boxCountText, tab: afterWss.inboxTabCountText });
check('WSS 更新は一覧カードの中身だけを差し替える (一覧コンテナとタブ面のノードは無傷 = Animation 再発火なし)',
  afterWss.listMarker === 'list' && afterWss.tabsMarker === 'tabs' && afterWss.detailBody.length > 40 &&
  afterWss.tabUnreadMap[wssAccountId] === '3',
  { listMarker: afterWss.listMarker, tabsMarker: afterWss.tabsMarker, tabUnread: afterWss.tabUnreadMap,
    detail: afterWss.detailSubject });

// 後続チェック（アカウント削除後・再読み込み後の 1ページ目50件と未読94）のため受信シード118件を戻し、1件だけ既読にする
await seedMailMessages();
await query(`UPDATE mail_messages SET is_read = 1 WHERE id = 'mail_kyomu01_inbox_9002'`);
// アカウント削除は表示中アカウントだけ（2件目を削除すると1件目が残る）
const secondMailId = twoAccounts.mailSnap.accounts.find((a) => a.email === 'second.ui@issystem.example').id;
await page.evaluate((id) => document.querySelector(`#mail-account-tabs [data-mail-account="${id}"]`).click(), secondMailId);
await sleep(1800);
await page.click('#mail-btn-settings');
await sleep(600);
const delTarget = await snapshot(page);
check('削除ボタンはモーダル内にあり、選択中アカウント（2件目）を対象にする',
  delTarget.settingsModal.open === true && delTarget.hasForm === true &&
  delTarget.hasRemoveBtn === true && delTarget.removeBtnText.includes('削除') &&
  delTarget.mailSnap.settings.targetEmail === 'second.ui@issystem.example',
  { modalOpen: delTarget.settingsModal.open, removeBtn: delTarget.removeBtnText,
    target: delTarget.mailSnap.settings.targetEmail });
const confirmsBefore = confirms.length;
await page.click('#mail-btn-remove');
await sleep(1600);
const afterDelete = await snapshot(page);
check('「このアカウントの設定を削除」は window.confirm を出し、承諾して実行される',
  confirms.length === confirmsBefore + 1 &&
  confirms[confirmsBefore].includes('second.ui@issystem.example') &&
  confirms[confirmsBefore].includes('削除します'),
  { confirms: confirms.slice(confirmsBefore) });
check('表示中アカウントの削除は2件目だけが消え、1件目の受信ボックス（1ページ目50件）と未読バッジ25が残る',
  afterDelete.accountTabCount === 1 && afterDelete.accountTabActive === 'tanaka.ui@issystem.example' &&
  afterDelete.listItems.length === PAGE && afterDelete.unreadBadgeText === String(SEED_INBOX_UNREAD - 1),
  { count: afterDelete.accountTabCount, active: afterDelete.accountTabActive, items: afterDelete.listItems.length,
    badge: afterDelete.unreadBadgeText });
check('削除でモーダルごと撤去され、ビュー内に接続設定フォームを再描画しない（残った1件目の受信箱へ戻る）',
  afterDelete.settingsModal.mounted === false && afterDelete.hasForm === false &&
  afterDelete.formInSettingsModal === false && afterDelete.formInMailView === false &&
  afterDelete.hasInbox === true && !afterDelete.unconfiguredCard,
  { mounted: afterDelete.settingsModal.mounted, form: afterDelete.hasForm,
    inModal: afterDelete.formInSettingsModal, inView: afterDelete.formInMailView,
    inbox: afterDelete.hasInbox, card: afterDelete.unconfiguredCard });
check('削除のトーストが出て、API 応答にも平文を出さない',
  afterDelete.toasts.some((t) => t.includes('削除しました')) &&
  !JSON.stringify(afterDelete).includes('ui-secret-456'),
  { toasts: afterDelete.toasts.slice(-2) });

// 5. ページ再読み込み後も受信箱 (左一覧 + 右本文) が続く
await page.reload({ waitUntil: 'networkidle2' });
await sleep(1200);
await page.click('.app-sidebar [data-tab="mail"]');
await sleep(1200);
const reloaded = await snapshot(page);
check('再読み込み後も設定済みで、モーダルは閉じたまま（フォームはビュー内に再描画しない）',
  reloaded.hasInbox === true && reloaded.hasForm === false && reloaded.settingsModal.mounted === false &&
  reloaded.formInSettingsModal === false && reloaded.formInMailView === false,
  { hasInbox: reloaded.hasInbox, hasForm: reloaded.hasForm, mounted: reloaded.settingsModal.mounted });
check('再読み込み後も左一覧と右本文',
  reloaded.listItems.length >= 3 && reloaded.detailSubject.length > 0 && reloaded.detailBody.length > 40,
  { titles: reloaded.listItems.map((i) => i.subject), detail: reloaded.detailSubject });
check('再読み込み後もアカウントタブ・WSS 通知ハンドラ・ダウンロードアイコン',
  reloaded.accountTabActive === 'tanaka.ui@issystem.example' && reloaded.accountTabCount === 1 &&
  reloaded.mailSnap?.socketBound === true && reloaded.mailSnap?.clientPollMs === null &&
  reloaded.mailSnap?.serverPollMs === null &&
  reloaded.mailSnap?.idleReconnectMinMs === 1500000 && reloaded.mailSnap?.idleReconnectMaxMs === 1740000 &&
  reloaded.refreshIconClass.includes('lucide-download'),
  { active: reloaded.accountTabActive, mailSnap: reloaded.mailSnap, icon: reloaded.refreshIconClass });
check('接続テストの失敗状態 (status=FAILED) は再読み込み後もヘッダーバッヂとして残り、テスト結果パネルは出ない（設定メニュー専用）',
  reloaded.headerText.includes('接続失敗') && reloaded.statusBadgeText === '接続失敗' && reloaded.testResultText === '',
  { headerText: reloaded.headerText.slice(0, 110), statusBadgeText: reloaded.statusBadgeText, testResultText: reloaded.testResultText.slice(0, 60) });
check('再読み込み後も既読状態が DB に残る (受信118件中1件既読・未読バッジ 25。1ページ目50件表示)',
  reloaded.listItems.length === PAGE && reloaded.unreadBadgeText === String(SEED_INBOX_UNREAD - 1) &&
  reloaded.listItems.filter((i) => i.readDot).length === 1,
  { badge: reloaded.unreadBadgeText, dots: reloaded.listItems.map((i) => (i.readDot ? 'read' : 'unread')) });

await page.screenshot({ path: path.join(OUT_DIR, 'mail-setup.png'), fullPage: false });

// 4g4. 4フォルダタブ（受信・送信・下書き・ごみ箱）、下書き保存、下書きのごみ箱移動と復元、
//      ごみ箱の完全削除、IMAPデータ消去。実 IMAP は到達不能なので下書き2件・ごみ箱1件を DB へ直接登録し、
//      DB 読み出しの描画と件数表示を実測する（IMAP 側の操作は到達不能で失敗トーストになる）
const SEED_DRAFTS = 2;
const SEED_TRASH = 1;
const folderAccountId = backTopInbox.mailSnap.activeAccountId;
const seedDraft = async (id, subject, body, receivedAt) => query(
  `INSERT INTO mail_messages (id, user_id, account_id, folder, sender_name, sender_email, recipients, subject, body, is_read, received_at)
   VALUES ($1, 'kyomu01', $2, 'drafts', '田中太郎', 'tanaka.ui@issystem.example', 'yamada@issystem.example', $3, $4, 1, $5)`,
  [id, folderAccountId, subject, body, receivedAt]
);
const seedTrashRow = async (id, uid, subject, body, receivedAt) => query(
  `INSERT INTO mail_messages (id, user_id, account_id, folder, uid, sender_name, sender_email, subject, body, is_read, received_at)
   VALUES ($1, 'kyomu01', $2, 'trash', $3, '山田太郎', 'yamada@issystem.example', $4, $5, 0, $6)`,
  [id, folderAccountId, uid, subject, body, receivedAt]
);
await seedDraft('mail_kyomu01_draft1', '下書きメール1',
  '下書き1の本文です。下書きタブの表示と「下書き保存」で増える件数を実測する文章です。', '2026-06-05 09:00:00');
await seedDraft('mail_kyomu01_draft2', '下書きメール2',
  '下書き2の本文です。この下書きをごみ箱へ移動して受信箱へ復元する流れを実測する文章です。', '2026-06-06 10:00:00');
await seedTrashRow('mail_kyomu01_trash1', '7101', 'ごみ箱メール1',
  'ごみ箱の本文です。完全に削除（IMAP からも削除）とIMAPデータ消去を実測する文章です。', '2026-05-20 12:00:00');

// ごみ箱移動・完全削除・IMAPデータ消去は window.confirm を出す。冒頭の dialog ハンドラが確認文を confirms[]
// へ記録して承諾するため、ここで二重登録しない（同一ダイアログを二度 accept して失敗する）
const clickMailRow = async (id) => page.evaluate((mid) => {
  const el = document.querySelector(`#mail-inbox-list [data-mail-id="${mid}"]`);
  if (el) el.click();
}, id);
const countsOf = (snap) => snap.mailSnap?.pagination?.counts || {};

await page.reload({ waitUntil: 'networkidle2' });
await sleep(1200);
await page.click('.app-sidebar [data-tab="mail"]');
await sleep(1800);
const foldersView = await snapshot(page);
check('4フォルダタブが並び件数表示される（受信118・送信60・下書き2・ごみ箱1）',
  foldersView.tabs.inboxText.includes(`全 ${SEED_INBOX_TOTAL}件`) &&
  foldersView.tabs.sentText.includes(`全 ${SEED_SENT_TOTAL}件`) &&
  foldersView.draftsTabText.includes(`下書き 全 ${SEED_DRAFTS}件`) &&
  foldersView.trashTabText.includes(`ごみ箱 全 ${SEED_TRASH}件`) &&
  countsOf(foldersView).drafts === SEED_DRAFTS && countsOf(foldersView).trash === SEED_TRASH &&
  foldersView.saveDraftBtnText.includes('下書き保存'),
  { inbox: foldersView.tabs.inboxText, sent: foldersView.tabs.sentText, drafts: foldersView.draftsTabText,
    trash: foldersView.trashTabText, counts: countsOf(foldersView), saveDraft: foldersView.saveDraftBtnText });

// 下書きタブ：2件と「下書き」バッヂ、操作は「この下書きを送信」とごみ箱（復元・完全削除は出ない）
await page.click('#mail-tab-drafts');
await sleep(600);
await clickMailRow('mail_kyomu01_draft2');
await sleep(600);
const draftView = await snapshot(page);
check('下書きタブは2件と「下書き」バッヂ、「この下書きを送信」とごみ箱ボタン（復元・完全削除は出ない）',
  draftView.draftsTabActive === true && draftView.tabs.inboxActive === false &&
  draftView.listItems.length === SEED_DRAFTS &&
  draftView.listItems.every((i) => i.subject.startsWith('下書きメール')) &&
  draftView.detailSubject === '下書きメール2' && draftView.detailBadgeText === '下書き' &&
  draftView.detailBody.includes('下書き2の本文') &&
  (draftView.actionButtons['send-draft'] || '').includes('この下書きを送信') &&
  (draftView.actionButtons['trash'] || '').includes('ごみ箱') &&
  !draftView.actionButtons['restore'] && !draftView.actionButtons['purge'],
  { items: draftView.listItems.length, detail: draftView.detailSubject, badge: draftView.detailBadgeText,
    buttons: draftView.actionButtons, draftsActive: draftView.draftsTabActive,
    inboxActive: draftView.tabs.inboxActive, bodyLen: draftView.detailBody.length });

// 下書き保存：新規作成モーダルの内容で保存し、件数が増える（IMAP 下書きフォルダは到達不能なので警告付き）
await page.evaluate(() => document.getElementById('mail-btn-compose')?.click());
await sleep(600);
const composeOpen = await snapshot(page);
check('下書きタブで新規作成モーダルが開く', composeOpen.modalOpen === true,
  { modalOpen: composeOpen.modalOpen, toasts: composeOpen.toasts });
await page.evaluate(() => {
  document.getElementById('mail-compose-to').value = 'sato@issystem.example';
  document.getElementById('mail-compose-subject').value = 'UI検証下書き3';
  document.getElementById('mail-compose-body').value = '下書き保存ボタンで作成する3件目の下書きの本文です。';
});
await page.evaluate(() => document.getElementById('mail-compose-save-draft-btn')?.click());
await sleep(1800);
const draftSaved = await snapshot(page);
check('「下書き保存」で下書きが3件へ増え、IMAP下書きフォルダ到達不能の警告付きトーストが出る',
  draftSaved.toasts.some((t) => t.includes('下書きを保存しました')) && countsOf(draftSaved).drafts === SEED_DRAFTS + 1 &&
  draftSaved.listItems.some((i) => i.subject === 'UI検証下書き3'),
  { toasts: draftSaved.toasts.slice(-1), drafts: countsOf(draftSaved).drafts,
    subjects: draftSaved.listItems.map((i) => i.subject), modalOpen: draftSaved.modalOpen });
await page.evaluate(() => document.querySelector('#mail-compose-modal button.modal-close')?.click());
await sleep(400);

// 下書きタブの再取得（IMAP同期）は到達不能で失敗トーストだけ。表示は止まらず3件と右本文が残る
await clickMailRow('mail_kyomu01_draft2');
await sleep(400);
const draftAria = (await snapshot(page)).refreshBtnAria;
await page.click('#mail-btn-refresh');
await sleep(2500);
const draftSyncFail = await snapshot(page);
check('下書きタブの再取得ボタンはIMAP下書きフォルダを閲覧できず失敗トーストだけ（3件と右本文はそのまま）',
  draftAria.includes('IMAP の下書きから再取得') &&
  draftSyncFail.toasts.some((t) => t.includes('IMAP フォルダ') && t.includes('閲覧できません')) &&
  draftSyncFail.listItems.length === SEED_DRAFTS + 1 && draftSyncFail.detailBody.includes('下書き2の本文'),
  { aria: draftAria, toasts: draftSyncFail.toasts.slice(-1), items: draftSyncFail.listItems.length });

// 下書きをごみ箱へ移動（IMAP のごみ箱移動は到達不能で警告付き）→ ごみ箱2件、表示はごみ箱タブへ
await clickMailRow('mail_kyomu01_draft2');
await sleep(400);
await page.evaluate(() => document.querySelector('#view-mail [data-mail-action="trash"]').click());
await sleep(1800);
const draftToTrash = await snapshot(page);
check('下書きをごみ箱へ移動するとごみ箱2件・下書き2件へ更新され、表示はごみ箱タブへ切り替わる',
  draftToTrash.toasts.some((t) => t.includes('ごみ箱へ移動しました')) &&
  countsOf(draftToTrash).trash === SEED_TRASH + 1 && countsOf(draftToTrash).drafts === SEED_DRAFTS &&
  draftToTrash.trashTabActive === true && draftToTrash.listItems.length === SEED_TRASH + 1 &&
  draftToTrash.detailSubject === '下書きメール2',
  { toasts: draftToTrash.toasts.slice(-1), counts: countsOf(draftToTrash),
    active: draftToTrash.trashTabActive, detail: draftToTrash.detailSubject });

// ごみ箱から受信箱へ復元（IMAP のコピーは到達不能で警告付き）→ 受信箱119件・ごみ箱1件、表示は受信箱タブへ
await page.evaluate(() => document.querySelector('#view-mail [data-mail-action="restore"]').click());
await sleep(1800);
const restored = await snapshot(page);
check('ごみ箱から受信箱へ復元すると受信箱119件・ごみ箱1件へ更新され、表示は受信箱タブへ切り替わる',
  restored.toasts.some((t) => t.includes('受信箱へ復元しました')) &&
  countsOf(restored).inbox === SEED_INBOX_TOTAL + 1 && countsOf(restored).trash === SEED_TRASH &&
  countsOf(restored).drafts === SEED_DRAFTS && restored.tabs.inboxActive === true,
  { toasts: restored.toasts.slice(-1), counts: countsOf(restored), inboxActive: restored.tabs.inboxActive });

// ごみ箱タブ：1件と「ごみ箱」バッヂ、操作は「受信箱へ復元」と「完全に削除」（下書き送信・ごみ箱ボタンは出ない）
await page.click('#mail-tab-trash');
await sleep(600);
await clickMailRow('mail_kyomu01_trash1');
await sleep(600);
const trashView = await snapshot(page);
check('ごみ箱タブは1件と「ごみ箱」バッヂ、「受信箱へ復元」と「完全に削除」ボタン（下書き送信・ごみ箱は出ない）',
  trashView.trashTabActive === true && trashView.listItems.length === SEED_TRASH &&
  trashView.listItems[0].subject === 'ごみ箱メール1' &&
  trashView.detailBadgeText === 'ごみ箱' && trashView.detailBody.includes('ごみ箱の本文') &&
  (trashView.actionButtons['restore'] || '').includes('受信箱へ復元') &&
  (trashView.actionButtons['purge'] || '').includes('完全に削除') &&
  !trashView.actionButtons['send-draft'] && !trashView.actionButtons['trash'],
  { items: trashView.listItems.length, badge: trashView.detailBadgeText, buttons: trashView.actionButtons });

// ごみ箱の完全削除（IMAP 削除は到達不能で警告付き）→ ごみ箱0件、表示はごみ箱タブのまま
await page.evaluate(() => document.querySelector('#view-mail [data-mail-action="purge"]').click());
await sleep(1800);
const purged = await snapshot(page);
check('ごみ箱の完全削除でDB行が消えごみ箱0件（IMAP到達不能の警告付きトースト、表示はごみ箱タブのまま）',
  purged.toasts.some((t) => t.includes('完全に削除しました')) && countsOf(purged).trash === 0 &&
  purged.trashTabActive === true && purged.listItems.length === 0,
  { toasts: purged.toasts.slice(-1), trash: countsOf(purged).trash, items: purged.listItems.length });

// IMAPデータ消去（ごみ箱）：aria-label はごみ箱用、消去後は0件。IMAP削除フラグは到達不能で 0件（警告付き）
const trashClearAria = (await snapshot(page)).clearBtnAria;
await page.click('#mail-imap-clear-btn');
await sleep(1800);
const trashCleared = await snapshot(page);
check('ごみ箱のIMAPデータ消去は表示とDBキャッシュを消す（トーストに削除フラグ0件とIMAP到達不能の警告、0件へ）',
  trashClearAria.includes('ごみ箱の表示とDBキャッシュ') &&
  trashCleared.toasts.some((t) => t.includes('ごみ箱の表示とDBキャッシュを消し') && t.includes('IMAPの削除フラグ 0件')) &&
  countsOf(trashCleared).trash === 0,
  { aria: trashClearAria, toasts: trashCleared.toasts.slice(-1), trash: countsOf(trashCleared).trash });

// IMAPデータ消去（下書き）：aria-label は下書き用、消去後は0件（IMAPの下書き削除は到達不能で 0件）
await page.click('#mail-tab-drafts');
await sleep(600);
const draftClearAria = (await snapshot(page)).clearBtnAria;
await page.click('#mail-imap-clear-btn');
await sleep(1800);
const draftCleared = await snapshot(page);
check('下書きのIMAPデータ消去は表示とDBキャッシュとIMAP下書きを消す（3件→0件、IMAP到達不能の警告付き）',
  draftClearAria.includes('下書きの表示とDBキャッシュ') &&
  draftCleared.toasts.some((t) => t.includes('下書きの表示とDBキャッシュを消し')) &&
  countsOf(draftCleared).drafts === 0 && countsOf(draftCleared).trash === 0,
  { aria: draftClearAria, toasts: draftCleared.toasts.slice(-1), drafts: countsOf(draftCleared).drafts });

// 受信箱タブへ戻す（後続の設定削除検証は受信箱面から行う）
await page.click('#mail-tab-inbox');
await sleep(600);

// 7a. ヘッダーの下書きタブボタン、長い件名・1語の長い本文の折り返し、raw HTML本文のテキスト化表示
await page.click('#mail-btn-folder');
await sleep(600);
const folderSwitch = await snapshot(page);
check('ヘッダーの下書きタブボタンで下書きタブへ切り替わる（受信箱タブは非アクティブ）',
  folderSwitch.draftsTabActive === true && folderSwitch.tabs.inboxActive === false &&
  folderSwitch.refreshBtnAria.includes('下書き'),
  { draftsActive: folderSwitch.draftsTabActive, inboxActive: folderSwitch.tabs.inboxActive,
    refreshAria: folderSwitch.refreshBtnAria });

// 作成モーダルのフッターはボタン間隔16px以上・右端余白16px以上（上下余白は上下線のある余白領域）
await page.evaluate(() => document.getElementById('mail-btn-compose')?.click());
await sleep(600);
const footer = (await snapshot(page)).modalFooter;
check('作成モーダル・フッターのボタン間隔は16px以上、右端余白16px以上、フッターは上下線のある余白領域',
  footer && footer.gap >= 16 && footer.rightInset >= 16 && footer.buttons === 3 &&
  footer.padTop >= 12 && footer.padBottom >= 12,
  { gap: footer?.gap, rightInset: footer?.rightInset, buttons: footer?.buttons,
    padTop: footer?.padTop, padBottom: footer?.padBottom });

// 長い件名と1語の長い本文の下書きを作り、右面板幅で折り返して右へ見切れしないことを実測
const LONG_SUBJECT = '超長件名の検証'.repeat(12) + 'x'.repeat(60);
const LONG_BODY = 'supercalifragilisticexpialidocious'.repeat(12);
await page.evaluate((subj, body) => {
  document.getElementById('mail-compose-to').value = 'sato@issystem.example';
  document.getElementById('mail-compose-subject').value = subj;
  document.getElementById('mail-compose-body').value = body;
  document.getElementById('mail-compose-save-draft-btn').click();
}, LONG_SUBJECT, LONG_BODY);
await sleep(1800);
await page.evaluate(() => document.querySelector('#mail-compose-modal button.modal-close')?.click());
await sleep(400);
await page.evaluate(() => document.querySelector('#mail-inbox-list [data-mail-id]')?.click());
await sleep(600);
const longView = await snapshot(page);
check('長い件名と1語の長い本文は右面板幅で折り返し、右へ見切れ・水平スクロールが出ない',
  longView.detailSubject === LONG_SUBJECT && longView.longText.bodyScrollW === longView.longText.bodyClientW &&
  longView.longText.subjectScrollW === longView.longText.subjectClientW &&
  longView.longText.cardScrollW === longView.longText.cardClientW &&
  longView.longText.viewScrollW === longView.longText.viewClientW &&
  longView.longText.bodyClientW > 0 && longView.longText.bodyClientW <= longView.longText.cardClientW - 32 &&
  longView.longText.bodyWrap.includes('anywhere'),
  { subjectLen: longView.detailSubject.length, bodyLen: longView.detailBody.length,
    bodyClientW: longView.longText?.bodyClientW, bodyScrollW: longView.longText?.bodyScrollW,
    cardClientW: longView.longText?.cardClientW, cardScrollW: longView.longText?.cardScrollW,
    subjectClientW: longView.longText?.subjectClientW, subjectScrollW: longView.longText?.subjectScrollW,
    viewScrollW: longView.longText?.viewScrollW, viewClientW: longView.longText?.viewClientW,
    wrap: longView.longText?.bodyWrap });

// raw HTML の下書きは DB に cached_html で入り、表示はタグ文字を出さずテキスト化と警告バッヂ
const HTML_BODY = '<p>alpha</p><p>beta<br>gamma</p>';
await page.evaluate((body) => {
  document.getElementById('mail-compose-to').value = 'sato@issystem.example';
  document.getElementById('mail-compose-subject').value = 'HTML検証下書き';
  document.getElementById('mail-compose-body').value = body;
  document.getElementById('mail-compose-save-draft-btn').click();
}, HTML_BODY);
await sleep(1800);
await page.evaluate(() => document.querySelector('#mail-compose-modal button.modal-close')?.click());
await sleep(400);
await page.evaluate(() => document.querySelector('#mail-inbox-list [data-mail-id]')?.click());
await sleep(600);
const htmlView = await snapshot(page);
check('raw HTML本文はタグ文字を出さずテキスト化して表示し「タグを除去して表示」bannerが出る',
  htmlView.detailSubject === 'HTML検証下書き' && htmlView.htmlBody.rawTag === false &&
  htmlView.htmlBody.banner.includes('タグを除去して表示') &&
  htmlView.detailBody.startsWith('alpha\n\nbeta\ngamma'),
  { rawTag: htmlView.htmlBody.rawTag, banner: htmlView.htmlBody.banner,
    head: htmlView.htmlBody.head, detail: htmlView.detailBody.slice(0, 40) });

// ヘッダーボタン2回目で受信箱タブへ戻る（後続の返信・転送検証は受信箱面から行う）
await page.click('#mail-btn-folder');
await sleep(600);
const folderBack = await snapshot(page);
check('ヘッダーの下書きタブボタン2回目で受信箱タブへ戻る',
  folderBack.tabs.inboxActive === true && folderBack.draftsTabActive === false,
  { inboxActive: folderBack.tabs.inboxActive, draftsActive: folderBack.draftsTabActive });

// 7. 返信・転送ボタン: 受信箱メールの操作ボタン、プレフィル内容、SMTP到達不能の送信トースト、状態クリア
await clickMailRow('mail_kyomu01_inbox_9003');
await sleep(700);
const replyButtons = await snapshot(page);
check('受信箱のメールに「返信」「全員に返信」「転送」ボタンが出る（ごみ箱ボタンも残り下書き送信は出ない）',
  (replyButtons.actionButtons['reply'] || '').includes('返信') &&
  (replyButtons.actionButtons['reply-all'] || '').includes('全員に返信') &&
  (replyButtons.actionButtons['forward'] || '').includes('転送') &&
  (replyButtons.actionButtons['trash'] || '').includes('ごみ箱') &&
  !replyButtons.actionButtons['send-draft'],
  { buttons: replyButtons.actionButtons });

// 「返信」は確認ダイアログを出さず作成フォームを開き、差出人・Re:・引用文をプレフィルする
await page.evaluate(() => document.querySelector('#view-mail [data-mail-action="reply"]')?.click());
await sleep(1200);
const replyOpen = await snapshot(page);
const replyCompose = replyOpen.mailSnap?.compose || {};
check('「返信」で作成フォームが開き宛先・Re: 件名・引用本文と「メール返信」タイトルがプレフィルされる',
  replyOpen.modalOpen === true && replyOpen.composeTitleText.includes('メール返信') &&
  replyCompose.mode === 'reply' && replyCompose.reply_to_id === 'mail_kyomu01_inbox_9003' &&
  replyCompose.to === 'kyomu@issystem.example' && replyCompose.subject === 'Re: UI検証メール3' &&
  replyCompose.body.includes('> 本文三') &&
  replyOpen.toasts.some((t) => t.includes('返信の作成フォームを開きました')),
  { title: replyOpen.composeTitleText, compose: replyCompose, toasts: replyOpen.toasts.slice(-2) });

// 送信はSMTP到達不能で失敗トースト。フォームは開いたまま入力を保持し、送信ボックス件数は増えない
await page.evaluate(() => document.querySelector('#mail-compose-form button[type="submit"]')?.click());
await sleep(2000);
const replySent = await snapshot(page);
const sentCompose = replySent.mailSnap?.compose || {};
check('返信送信はSMTP到達不能で失敗トースト（送信ボックス60件と入力はそのまま、返信状態も保持）',
  replySent.toasts.some((t) => t.includes('返信を送信中')) &&
  replySent.toasts.some((t) => t.includes('送信できませんでした')) &&
  countsOf(replySent).sent === SEED_SENT_TOTAL && sentCompose.mode === 'reply' &&
  sentCompose.to === 'kyomu@issystem.example' && sentCompose.body.includes('> 本文三'),
  { toasts: replySent.toasts.slice(-2), sent: countsOf(replySent).sent, compose: sentCompose });

// 閉じると返信状態がクリアされ、新規作成は空フォームと「メール新規作成」タイトルへ戻る
await page.evaluate(() => document.querySelector('#mail-compose-modal button.modal-close')?.click());
await sleep(400);
const closedCompose = await snapshot(page);
check('閉じると返信状態がクリアされ、新規作成は空フォームと「メール新規作成」タイトルへ戻る',
  closedCompose.modalOpen === false && closedCompose.mailSnap?.compose?.mode === null &&
  closedCompose.mailSnap?.compose?.to === '' && closedCompose.mailSnap?.compose?.body === '' &&
  closedCompose.mailSnap?.compose?.reply_to_id === null &&
  closedCompose.composeTitleText.includes('メール新規作成'),
  { compose: closedCompose.mailSnap?.compose, title: closedCompose.composeTitleText });

// 「転送」は Fwd: 件名・転送ヘッダ・引用文をプレフィルする（宛先は空のまま）
await page.evaluate(() => document.querySelector('#view-mail [data-mail-action="forward"]')?.click());
await sleep(1200);
const fwdOpen = await snapshot(page);
const fwdCompose = fwdOpen.mailSnap?.compose || {};
check('「転送」で作成フォームが開き Fwd: 件名・転送ヘッダ・引用本文と「メール転送」タイトルがプレフィルされる',
  fwdOpen.modalOpen === true && fwdOpen.composeTitleText.includes('メール転送') &&
  fwdCompose.mode === 'forward' && fwdCompose.reply_to_id === 'mail_kyomu01_inbox_9003' &&
  fwdCompose.subject === 'Fwd: UI検証メール3' && fwdCompose.to === '' &&
  fwdCompose.body.includes('---------- 転送されたメッセージ ----------') &&
  fwdCompose.body.includes('> 本文三') &&
  fwdOpen.toasts.some((t) => t.includes('転送の作成フォームを開きました')),
  { title: fwdOpen.composeTitleText, compose: fwdCompose });
await page.evaluate(() => document.querySelector('#mail-compose-modal button.modal-close')?.click());
await sleep(400);

// 6. 上級設定のフォルダ欄とフォルダ一覧 (IMAP LIST) はアカウント削除前に検証する (検証後に DB を未設定状態へ戻す)
await page.click('#mail-btn-settings');
await sleep(600);
// 6a. 上級設定 (<details>) の下書き・ごみ箱・送信済みフォルダ欄は保存値とラベル・プレースホルダ。
//     フォルダ一覧ボタンとフォルダスロットも <details> の内にあるので、先に開いてから実測する
await page.evaluate(() => {
  const d = document.querySelector('#mail-settings-form-slot details');
  if (d) d.open = true;
});
await sleep(300);
const advForm = await snapshot(page);
const folderFields = advForm.formFolderFields;
check('上級設定を開くと下書き・ごみ箱・送信済みフォルダ欄は保存値（既定名 Sent/[Drafts]/[Trash]）とラベル・プレースホルダ',
  folderFields && folderFields.draft === '[Drafts]' && folderFields.trash === '[Trash]' &&
  folderFields.sent === 'Sent' && folderFields.draftLabel.includes('下書きフォルダ') &&
  folderFields.trashLabel.includes('ごみ箱フォルダ') && folderFields.draftPh === '[Drafts]' &&
  folderFields.trashPh === '[Trash]' && folderFields.sentPh === 'Sent',
  { draft: folderFields?.draft, trash: folderFields?.trash, sent: folderFields?.sent,
    draftPh: folderFields?.draftPh, trashPh: folderFields?.trashPh, sentPh: folderFields?.sentPh,
    draftLabel: folderFields?.draftLabel, trashLabel: folderFields?.trashLabel });
check('上級設定に「フォルダ一覧を取得」ボタンが並び、title に LIST と自動入力の説明が出る（パネルはまだ空）',
  advForm.advancedOpen === true &&
  advForm.folderListBtnText === 'フォルダ一覧を取得' && advForm.folderListBtnTitle.includes('LIST') &&
  advForm.folderListBtnTitle.includes('自動で埋めます') && advForm.folderSlotText === '',
  { advanced: advForm.advancedOpen, btn: advForm.folderListBtnText,
    title: advForm.folderListBtnTitle.slice(0, 70), slot: advForm.folderSlotText.slice(0, 30) });
check('上級設定を開いても保存済みパスワードは空欄・任意入力のままで、平文は返らない',
  advForm.passwordValue === '' && advForm.passwordRequired === false &&
  advForm.mailSnap.settings.targetHasPassword === true &&
  advForm.mailSnap.settings.savedBadge.includes('保存済み') &&
  !JSON.stringify(advForm).includes('ui-secret-123'),
  { pw: advForm.passwordValue, required: advForm.passwordRequired,
    badge: advForm.mailSnap.settings.savedBadge });

// 6b. フォルダ一覧 (IMAP LIST): パスワード空欄でも保存済み暗号文へフォールバックして実行される
//     （「パスワードが必要」の警告トーストは出ない）。到達不能ホストなので失敗パネルと警告トーストだけ
await page.evaluate(() => {
  // 到達不能ホストをフォーム値として与える（.env の実ホストだと TCP タイムアウトでパネルが遅れる）
  document.getElementById('mail-setup-imap-host').value = 'imap.issystem.example';
  document.getElementById('mail-setup-imap-port').value = '993';
  // パスワードは空欄のまま =「変更しない」（サーバー側が保存済み暗号文へフォールバックする）
  document.getElementById('mail-setup-password').value = '';
});
await page.click('#mail-btn-list-folders');
await sleep(600);
const folderLoading = await snapshot(page);
check('フォルダ一覧取得中の案内トースト',
  folderLoading.toasts.some((t) => t.includes('IMAP フォルダ一覧を取得しています')), folderLoading.toasts.slice(-2));
await sleep(2200);
const folderFail = await snapshot(page);
check('フォルダ一覧はパスワード空欄でも保存済み暗号文で実行される（「パスワードが必要」の警告は出ない）',
  !folderFail.toasts.some((t) => t.includes('メールパスワードが必要') || t.includes('登録してください') || t.includes('復号できません')),
  { toasts: folderFail.toasts.slice(-2), slot: folderFail.folderSlotText.slice(0, 120) });
check('到達不能ホストのフォルダ一覧は失敗パネルと警告トースト（この名前を使うボタンは出ない）',
  folderFail.folderSlotText.includes('IMAP フォルダ一覧が取れません') &&
  folderFail.folderSlotText.includes('このサーバーの実名を入力してください') &&
  folderFail.toasts.some((t) => t.includes('フォルダ一覧が取れません')) &&
  folderFail.folderPickButtons.length === 0,
  { slot: folderFail.folderSlotText.slice(0, 120), toasts: folderFail.toasts.slice(-1),
    pickCount: folderFail.folderPickButtons.length });
check('フォルダ一覧の失敗は各フォルダ欄の保存値を作り替えず、モーダルも開いたまま',
  folderFail.formFolderFields.draft === '[Drafts]' && folderFail.formFolderFields.trash === '[Trash]' &&
  folderFail.formFolderFields.sent === 'Sent' &&
  folderFail.settingsModal.open === true && folderFail.hasForm === true && folderFail.passwordValue === '',
  { fields: folderFail.formFolderFields, modalOpen: folderFail.settingsModal.open, pw: folderFail.passwordValue });
const folderDb = await query(`SELECT count(*) AS n FROM mail_accounts WHERE user_id = 'kyomu01'`);
check('フォルダ一覧は DB を書き換えない（アカウントは 1 件のまま）', String(folderDb.rows[0].n) === '1', { n: folderDb.rows[0].n });

// 6c. 接続設定の削除: window.confirm → アカウントとメール履歴を消し、未設定の通常メール画面（0件タブ）へ戻る
const dbBefore = await query(`SELECT count(*) AS n FROM mail_accounts WHERE user_id = 'kyomu01'`);
check('削除前のアカウントは 1 件', String(dbBefore.rows[0].n) === '1', { n: dbBefore.rows[0].n });
const confirmsBeforeDel = confirms.length;
await page.click('#mail-btn-remove');
await sleep(1600);
const reset = await snapshot(page);
check('「このアカウントの設定を削除」は window.confirm を出し、承諾して実行される',
  confirms.length === confirmsBeforeDel + 1 &&
  confirms[confirmsBeforeDel].includes('tanaka.ui@issystem.example') &&
  confirms[confirmsBeforeDel].includes('削除します'),
  { confirms: confirms.slice(confirmsBeforeDel) });
check('設定削除で一覧は0件になっても、未設定の案内カードではなく通常メール画面（「+」タブ＋4フォルダ0件）へ戻る。ビュー内にフォームは再描画しない',
  reset.hasInbox === true && reset.hasForm === false && reset.formInMailView === false &&
  reset.unconfiguredCard === false && reset.addAccountBtn === true &&
  reset.accountTabCount === 0 && reset.inboxTabCountText === '0件' &&
  reset.sentTabCountText === '0件' && reset.draftsTabText.includes('0件') && reset.trashTabText.includes('0件'),
  { inbox: reset.hasInbox, form: reset.hasForm, inView: reset.formInMailView,
    card: reset.unconfiguredCard, addBtn: reset.addAccountBtn, tabs: reset.accountTabCount,
    counts: `${reset.inboxTabCountText}/${reset.sentTabCountText}/${reset.draftsTabText}/${reset.trashTabText}` });
check('削除でモーダルが撤去され、アカウントタブ・削除ボタン・フォルダ一覧ボタンも消える',
  reset.settingsModal.mounted === false && reset.accountTabCount === 0 &&
  reset.hasRemoveBtn === false && reset.hasFolderBtn === false && reset.hasHeaderTestBtn === false,
  { mounted: reset.settingsModal.mounted, tabs: reset.accountTabCount,
    removeBtn: reset.hasRemoveBtn, folderBtn: reset.hasFolderBtn, testBtn: reset.hasHeaderTestBtn });
check('削除で未読バッジと状態バッヂが消える',
  reset.unreadBadgeHidden === true && reset.statusBadgeText === '',
  { badge: reset.unreadBadgeText, hidden: reset.unreadBadgeHidden, status: reset.statusBadgeText });
check('アカウント全削除では新規作成モーダルも撤去される', reset.composeMounted === null, { composeMounted: reset.composeMounted });
check('削除のトーストが出て、API 応答にも平文を出さない',
  reset.toasts.some((t) => t.includes('削除しました')) &&
  !JSON.stringify(reset).includes('ui-secret-123'),
  { toasts: reset.toasts.slice(-2) });
const dbAfter = await query(`SELECT count(*) AS n FROM mail_accounts WHERE user_id = 'kyomu01'`);
const msgAfter = await query(`SELECT count(*) AS n FROM mail_messages WHERE user_id = 'kyomu01'`);
check('削除で DB のメール接続設定 0 件・メール履歴 0 件へ戻る',
  String(dbAfter.rows[0].n) === '0' && String(msgAfter.rows[0].n) === '0',
  { accounts: dbAfter.rows[0].n, messages: msgAfter.rows[0].n });
const auditRows = await query(
  `SELECT count(*) AS n FROM audit_logs WHERE user_id = 'kyomu01' AND action = 'MAIL_ACCOUNT_DELETE'`
);
check('削除は監査ログ (MAIL_ACCOUNT_DELETE) に記録される', Number(auditRows.rows[0].n) >= 1, { n: auditRows.rows[0].n });

await browser.close();

// 後続検証のため kyomu01 のメール設定と検証用メッセージを DB から消す（設定は UI の削除で消えている）
await query(`DELETE FROM mail_messages WHERE user_id = 'kyomu01'`);
await pool.end();

console.log('--- mail UI result ---');
console.log(failures.length === 0 ? 'ALL PASS' : `NG: ${failures.join(', ')}`);
process.exit(failures.length === 0 ? 0 : 1);

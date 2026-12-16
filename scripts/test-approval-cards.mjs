/**
 * 職員室向け簡易承認カード UI 検証（実ブラウザ2端末・Socket 追従・チャット惰性作成）
 *
 * 検証項目（67項目）:
 *  0. メイン部のタイトルバー（h2「簡易承認」・件数表示撤廃、「カードを作る」はバーの右端。メールのバーと同一の背景・枠・角丸・文字寸法を px で実測。旧決裁申請 UI は撤廃済み）
 *  1. 一覧描画（種別バッヂ・タイトル16px太字・下段3列（起案者・回答数・期限）の x 揃え・行高72px・幅100%＝タイトルバーと同一幅・行クリックのリング3px・左帯4pxの起案者色分け（自分の起案=info青＋info-soft、他人=border-main）・状態バッヂ（要返答=黄・完了=緑・処理済み=淡色））
 *  2. 作成モーダルの7条件（種類・タイトル・内容・選択肢・全員に送る・送信対象名簿・作成ボタン）
 *  3. 送信対象の個別チェック（実マウスクリックで押下でき、押下は保持される。個別だけのカードは選んだ N 名だけ＝DB の target 行と一覧行 0/N、選ばれた者だけ MY_PENDING に出り API 行は can_respond、起案者は MY_PENDING に出ない）
 *  3b. 3ページ同時（各ページの state は各自のログインユーザー。共有 localStorage の最終トークンに流されない）
 *  4. フィルタ（承認 / 自分が未回答 / 自分の起案）
 *  5. 詳細（起案者：未回答者一覧／対象者：回答ボタンは選択まで無効）
 *  6. 回答確定（回答一覧に自分の行、二回答は 409＝UNIQUE(card_id,user_id)）
 *  7. Socket 追従（card:responded で相手の詳細が 1/N に自動追従、card:chat_opened で部屋が並ぶ）
 *  8. チャット惰性作成（【承認】接頭辞の WORKFLOW 部屋、DB に card_id、チャットタブで開く、発言が双方向追従）
 *  9. 出欠のボタン語（参加／欠席）と期限経過後の回答フォーム非表示、選択肢式アンケート、記述式アンケート
 *  10. 処理済み（回答後の「処理済み」ボタンで自分の一覧から隠す／自分の一覧の行数が 1 減る（件数表示は撤廃済み）／他人の一覧は影響しない／「処理済み」フィルタで復元表示／「処理済みから戻す」で元へ戻す）
 *  11. Socket card:dismissed は処理済みした本人の部屋だけへ届く（他人の部屋は届かない＝個人マーク）。後片付けで simple_card_dismissals の残を 0 にする
 *
 * 必要環境: puppeteer-core と Chrome/Chromium、サーバー稼働（https://127.0.0.1:3443）、certs/issystem-ca.crt
 * 実行: node scripts/test-approval-cards.mjs   （先に npm run db:seed）
 *  options: UI_BASE=https://127.0.0.1:3443 UI_PASS=password123 CHROME_PATH=/usr/bin/google-chrome
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { Client } from 'pg';
import config from '../config/default.js';
import './no-proxy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const PASS = process.env.UI_PASS || 'password123';
const CA = fs.readFileSync(path.join(ROOT, 'certs', 'issystem-ca.crt'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error('Chrome/Chromium が見つかりません。CHROME_PATH 環境変数でパスを指定してください。');
}

const failures = [];
const check = (name, ok, detail) => {
  const suffix = detail ? ' -> ' + JSON.stringify(detail) : '';
  console.log('  ' + (ok ? 'PASS' : 'FAIL') + ' - ' + name + suffix);
  if (!ok) failures.push(name);
};

/** 実測色（`rgb(...)` と Tailwind v4 の `color(srgb r g b)`）を rgb 3組へ正規化する */
const rgbOf = (s) => {
  if (!s) return null;
  const sm = s.match(/color\(srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\)/);
  if (sm) return [Math.round(sm[1] * 255), Math.round(sm[2] * 255), Math.round(sm[3] * 255)];
  const rm = s.match(/rgb\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*\)/);
  if (rm) return [Math.round(rm[1]), Math.round(rm[2]), Math.round(rm[3])];
  return null;
};
/** 2色の最大チャンネル差（6以下＝同一系の淡色。oklch 系と hex の丸め差を吸収する） */
const rgbDist = (a, b) => (a && b ? Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) : 999);

/** CA を渡す API 呼び出し（自己署名チェーンを弾かない） */
function api(pathname, opts) {
  const u = new URL(BASE + pathname);
  const method = (opts && opts.method) || 'GET';
  const payload = opts && opts.body ? JSON.stringify(opts.body) : null;
  const headers = { 'Content-Type': 'application/json' };
  if (payload) headers['Content-Length'] = String(Buffer.byteLength(payload));
  if (opts && opts.token) headers.Authorization = 'Bearer ' + opts.token;
  return new Promise((resolve, reject) => {
    const req = https.request(
      { hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method, headers, ca: [CA] },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const t = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, json: t ? JSON.parse(t) : null });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.end(payload);
    else req.end();
  });
}

/** 在籍中の非管理者を2名（起案者 A・送信対象 B）実 DB から選ぶ（UI_USER / UI_USER2 で指名可） */
async function discoverUsers() {
  const db = new Client(config.db);
  await db.connect();
  const rows = await db.query(
    "SELECT id, staff_code, name FROM users WHERE COALESCE(is_active, true) AND role <> 'ADMIN' ORDER BY staff_code"
  );
  const u1 = process.env.UI_USER ? rows.rows.find((r) => r.staff_code === process.env.UI_USER) : rows.rows[0];
  const u2 = process.env.UI_USER2 ? rows.rows.find((r) => r.staff_code === process.env.UI_USER2) : rows.rows[1];
  return { a: u1, b: u2, db, rows: rows.rows };
}

const login = async (browser, staffCode, context = null) => {
  const page = context ? await context.newPage() : await browser.newPage();
  page.on('pageerror', (e) => console.log('[page js error] ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('[console error] ' + m.text());
  });
  page.on('response', async (r) => {
    if (r.request().method() === 'POST' && r.url().includes('/api/approvals/cards')) {
      const body = await r.json().catch(() => null);
      console.log('  [POST ' + r.status() + '] ' + JSON.stringify(body).slice(0, 120));
    }
  });
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(BASE, { waitUntil: 'networkidle2' });
  console.log('  login: page loaded for ' + staffCode);
  // ブラウザコンテキスト共有のフォーム自動入力が前のログインの値を残すため、実入力前に欄を空にする
  await page.evaluate(() => {
    const u = document.getElementById('login-userid');
    const p = document.getElementById('login-password');
    if (u) u.value = '';
    if (p) p.value = '';
  });
  // 背景タブでは keyboard type が届かないため value セット＋input/change で実入力する
  await fill(page, 'login-userid', staffCode);
  await fill(page, 'login-password', PASS);
  const vals = await page.evaluate(() => ({ u: document.getElementById('login-userid').value, p: document.getElementById('login-password').value }));
  const probe = await page.evaluate(async (u, p) => {
    const r = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ staff_code: u, password: p }) });
    return { status: r.status, body: JSON.stringify(await r.json()).slice(0, 130) };
  }, vals.u, vals.p);
  console.log('  login fields ' + JSON.stringify(vals) + ' probe ' + probe.status + ' ' + probe.body);
  await page.evaluate(() => window.handleLoginClick());
  await page.waitForSelector('#app-container:not(.hidden)', { timeout: 10000 });
  await sleep(1400);
  return page;
};

/** ページ側の socketClient（同じモジュールインスタンス）にリッスンを足して受信を記録する */
const hookEvents = async (page, evs) => {
  await page.evaluate(async (evs) => {
    const mod = await import('/js/socket.js');
    window.__ev = [];
    for (const e of evs) mod.socketClient.on(e, (d) => window.__ev.push({ e: e, d: d }));
    window.__evFind = (e) => window.__ev.filter((x) => x.e === e);
  }, evs);
};

const snap = (page) => page.evaluate(() => window.__cardsSnap());
const rowTexts = (page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('#cards-list [data-card-id]')).map((r) => r.textContent.replace(/\s+/g, ' ').trim())
  );
const openApprovalTab = (page) => page.evaluate(() => document.querySelector('a[data-tab="approval"]').click());
const openChatTab = (page) => page.evaluate(() => document.querySelector('a[data-tab="chat"]').click());
const filterBy = async (page, f) => {
  await page.evaluate((f) => document.querySelector('.card-filter-btn[data-card-filter="' + f + '"]').click(), f);
  await sleep(400);
  const s = await snap(page);
  return { filter: s.filter, rows: s.rows.length, texts: await rowTexts(page) };
};
const detailState = (page) =>
  page.evaluate(() => ({
    open: !document.getElementById('card-detail-modal').classList.contains('hidden'),
    title: document.getElementById('card-detail-title').textContent.replace(/\s+/g, ' ').trim(),
    meta: document.getElementById('card-detail-meta').textContent.replace(/\s+/g, ' ').trim(),
    formVisible: !document.getElementById('card-respond-form').classList.contains('hidden'),
    choices: Array.from(document.querySelectorAll('#card-choice-area .card-choice-btn')).map((b) => b.textContent.trim()),
    respondDisabled: document.getElementById('card-respond-btn').disabled,
    responses: Array.from(document.querySelectorAll('#card-responses > div')).map((d) => d.textContent.replace(/\s+/g, ' ').trim()),
    unansVisible: !document.getElementById('card-unanswered').classList.contains('hidden'),
    unans: document.getElementById('card-unanswered').textContent.replace(/\s+/g, ' ').trim(),
    // 処理済み（個人の一覧から隠す）ボタン
    dismissHidden: document.getElementById('card-dismiss-btn').classList.contains('hidden'),
    dismissText: document.getElementById('card-dismiss-btn').textContent.replace(/\s+/g, ' ').trim(),
    // 回答CSVダウンロード（起案者だけ・回答1件以上で表示。回答者のIDは載せない）
    csvHidden: document.getElementById('card-csv-btn').classList.contains('hidden'),
  }));
const chatState = (page) =>
  page.evaluate(() => ({
    chatActive: !!document.getElementById('view-chat') && document.getElementById('view-chat').classList.contains('active'),
    channels: Array.from(document.querySelectorAll('#chat-channels-list button[data-channel-id]')).map((b) => ({
      id: b.getAttribute('data-channel-id'),
      name: b.textContent.replace(/\s+/g, ' ').trim(),
      active: b.classList.contains('active'),
    })),
    activeTitle: (document.getElementById('chat-active-title') || {}).textContent || '',
    messages: Array.from(document.querySelectorAll('#chat-messages-container [data-msg-id]')).map((m) =>
      m.textContent.replace(/\s+/g, ' ').trim()
    ),
  }));

/** 作成モーダルを実クリック・実入力で送る（モーダル内で実マウス、フォームは requestSubmit） */
/** トーストは右上固定でクリックの妨害になり得るため、実クリック前に片付ける（UI の検証対象ではない） */
const clearToasts = (page) =>
  page.evaluate(() => {
    const c = document.getElementById('toast-container');
    if (c) Array.from(c.children).forEach((n) => n.remove());
  });

/** 実入力（value セット＋input 送出）。背景タブでも届くため keyboard type を使わない */
const fill = (page, id, value) =>
  page.evaluate(
    (id, v) => {
      const el = document.getElementById(id);
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    },
    id,
    value
  );

/** 行クリック（詳細を開く）は DOM クリックで十分（描画安定待ち不要） */
const clickRow = (page, id) =>
  page.evaluate((id) => { const el = document.querySelector('#cards-list [data-card-id="' + id + '"]'); if (el === null) { window.__missing = id; return; } el.click(); window.__lastClick = id; }, id);

async function createCard(page, opt) {
  await page.bringToFront();
  await clearToasts(page);
  await openApprovalTab(page);
  await sleep(500);
  await page.keyboard.press('Escape');
  await sleep(250);
  await page.click('#card-create-btn');
  await page.waitForSelector('#card-create-modal:not(.hidden)', { timeout: 8000 });
  await page.select('#card-type', opt.type);
  // 名簿は取得後に非同期で描画される（cold fetch では入力を挟んでも収まらないことがあり、
  // 取得前に targetState を取ると total:0 で flaky になる → 描画待ってから対象操作へ進む。
  // タイムアウト時は従来どおり空一覧で FAIL する動作を維持する）
  await page
    .waitForFunction(() => document.querySelectorAll('#card-target-list input').length > 0, { timeout: 8000 })
    .catch(() => {});
  const area = await page.evaluate(() => ({
    labelHidden: document.getElementById('card-options-label').classList.contains('hidden'),
    textareaHidden: document.getElementById('card-options').classList.contains('hidden'),
  }));
  await fill(page, 'card-title', opt.title);
  await fill(page, 'card-body', opt.body);
  if (opt.due) await fill(page, 'card-due-at', opt.due);
  if (opt.options) {
    if (area.labelHidden) throw new Error('SURVEY で選択肢欄が現れない');
    await fill(page, 'card-options', opt.options);
  }
  if (opt.all)
    await page.evaluate(() => {
      const c = document.getElementById('card-target-all');
      if (!c.checked) c.click();
    });
  let want = null;
  if (opt.picks) {
    // 全員に送るを外して個別チェックを実マウスクリックで押下する（押下が保持されることの検証）
    await page.evaluate(() => {
      const c = document.getElementById('card-target-all');
      if (c.checked) c.click();
    });
    // 名簿に過去の UI スイートが作ったアカウント（soft-disable や作られたての間）が混じると
    // サーバーの在籍者検証（`is_active = true`）で 400 になり、3ページ目のログインもできない。
    // シードされた在籍者（`discoverUsers` の rows）だけを選ぶ（実マウスクリックはそのまま）。
    const allowed = opt.allowedIds || null;
    want = await page.evaluate((allow) => {
      const boxes = Array.from(document.querySelectorAll('#card-target-list input'));
      const usable = allow === null ? boxes : boxes.filter((c) => allow.includes(c.id.replace('card-target-', '')));
      return { picked: usable.slice(0, 2).map((c) => c.id), missing: usable.length >= 2 ? [] : usable.map((c) => c.id) };
    }, allowed);
    for (const boxId of want.picked) {
      // 実マウスクリック（CSS.escape で id セレクタを作る）で押下する
      const sel = await page.evaluate((cid) => '#' + CSS.escape(cid), boxId);
      await page.click(sel);
      const st = await page.evaluate((cid) => {
        const el = document.getElementById(cid);
        const r = el.getBoundingClientRect();
        return { checked: el.checked, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      }, boxId);
      // 列表がスクロールして位置が動いた場合は今の中心を実マウスで再度押す
      if (!st.checked) await page.mouse.click(st.x, st.y);
      await sleep(150);
    }
  }
  const targetState = await page.evaluate(() => {
    const boxes = Array.from(document.querySelectorAll('#card-target-list input'));
    return {
      total: boxes.length,
      allChecked: boxes.length > 0 && boxes.every((c) => c.checked && c.disabled),
      checkedCount: boxes.filter((c) => c.checked).length,
      disabledCount: boxes.filter((c) => c.disabled).length,
      checkedIds: boxes.filter((c) => c.checked).map((c) => c.id),
    };
  });
  await page.click('#card-create-form button[type=submit]');
  await sleep(1500);
  return { area, targetState, picked: want ? want.picked : [], pickedMissing: want ? want.missing : [] };
}

/** 処理済みボタン（詳細フッター）を実クリックする（押下で自分の一覧から隠す／元へ戻す） */
const clickDismiss = (page) =>
  page.evaluate(() => {
    document.getElementById('card-dismiss-btn').click();
    return document.getElementById('card-dismiss-btn').textContent.replace(/\s+/g, ' ').trim();
  });

/** タイトルバーの件数表示（全N件／未回答N件）は撤廃済み（#cards-count 不在を実測する） */
const countBarGone = (page) => page.evaluate(() => !document.getElementById('cards-count'));

const pickChoice = (page, label) =>
  page.evaluate((label) => {
    const bs = Array.from(document.querySelectorAll('#card-choice-area .card-choice-btn'));
    const b = bs.find((x) => x.textContent.trim() === label);
    b.click();
    return { active: b.classList.contains('active'), disabled: document.getElementById('card-respond-btn').disabled };
  }, label);

const sendResponse = (page, comment) =>
  page.evaluate((c) => {
    const input = document.getElementById('card-comment');
    input.value = c;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('card-respond-form').requestSubmit();
  }, comment);

const chatSend = (page, text) =>
  page.evaluate((t) => {
    const ta = document.getElementById('chat-input-message');
    ta.value = t;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('chat-send-form').requestSubmit();
  }, text);

/** チャットの一覧から特定部屋を選ぶ（DOM クリック） */
const openChannel = (page, roomId) =>
  page.evaluate(
    (id) => {
      const btn = document.querySelector('#chat-channels-list button[data-channel-id="' + id + '"]');
      if (btn) btn.click();
      return !!btn;
    },
    roomId
  );

/** 承認カード固定バナー（#chat-card-banner）の状態を実測する */
const bannerState = (page) =>
  page.evaluate(() => {
    const el = document.getElementById('chat-card-banner');
    if (!el) return { exists: false };
    const q = (s) => el.querySelector(s);
    const txt = (s) => (q(s)?.textContent || '').replace(/\s+/g, ' ').trim();
    return {
      exists: true,
      hidden: el.classList.contains('hidden'),
      type: txt('.chat-card-banner-type'),
      status: txt('.chat-card-banner-status'),
      count: txt('.chat-card-banner-count'),
      title: txt('.chat-card-banner-title'),
      detailHidden: q('#chat-card-banner-detail')?.classList.contains('hidden'),
      body: txt('.chat-card-banner-body'),
      unans: txt('.chat-card-banner-unans'),
      toggleLabel: txt('#chat-card-banner-toggle-label'),
      ariaExpanded: q('#chat-card-banner-toggle')?.getAttribute('aria-expanded'),
      openBtn: !!q('#chat-card-banner-open'),
    };
  });

const toastTexts = (page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('#toast-container > div')).map((t) => t.textContent.replace(/\s+/g, ' ').trim())
  );
// トークンはページ内（state）で読む。ブラウザコンテキスト共有の localStorage は最後のログインが全ページに写るため使わない
const tokenOf = (page) => page.evaluate(() => window.__cardsSnap().token);
const who = (page) => page.evaluate(() => window.__cardsSnap().me);
const rowFor = async (page, title) => (await rowTexts(page)).find((t) => t.includes(title)) || null;
const evOf = (page, e) => page.evaluate((e) => window.__evFind(e), e);

const users = await discoverUsers();
const usersReady = Boolean(users.a && users.b);
if (!usersReady) {
  console.log('FAIL - 検証用ユーザーが2名見つかりません（先に npm run db:seed）');
  await users.db.end();
  process.exitCode = 1;
}

// 全員に送る（target_all）の送信対象数 = 在籍中の教職員数（サーバー側の対象計算と同じ）
const activeCount = Number((await users.db.query('SELECT COUNT(*)::int AS n FROM users WHERE COALESCE(is_active, true)', [])).rows[0].n);

const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: 'new',
  ignoreHTTPSErrors: true,
  protocolTimeout: 600000,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'],
});

const pageA = await login(browser, users.a.staff_code);
console.log('login A ok:', users.a.staff_code, users.a.name);
// 起案者（B）は別のブラウザコンテキストでログインする（localStorage 共有によるパーソナルルームの混線を避け、Socket の部屋を厳密に分離する）
const ctxB = await browser.createBrowserContext();
const pageB = await login(browser, users.b.staff_code, ctxB);
console.log('login B ok:', users.b.staff_code, users.b.name);
await hookEvents(pageA, ['card:created', 'card:responded', 'card:chat_opened', 'card:dismissed']);
await hookEvents(pageB, ['card:created', 'card:responded', 'card:dismissed']);
console.log('hooks installed');
await openApprovalTab(pageA);
await sleep(900);
console.log('A on approval tab');
await openApprovalTab(pageB);
await sleep(900);
console.log('B on approval tab');

pageA.on('pageerror', (e) => console.log('PAGEERROR A:', e.message));
pageB.on('pageerror', (e) => console.log('PAGEERROR B:', e.message));

// 実マウス操作は前面のタブ（pageB）で行い、pageA は背景として Socket 追従と状態実測の役割にする
const CREATOR = pageB;
const RESP = pageA;

const main = async () => {
const ts = Date.now();
const TITLE = 'UI検証承認 ' + ts;
const before = await snap(CREATOR);

// ---- 0. メイン部のタイトルバー（他の機能と同一の形・寸法。「カードを作る」ボタンはそのバーの右端）----
const head = await CREATOR.evaluate(() => {
  const header = document.querySelector('#cards-section > div.bg-surface-strong');
  const h2 = document.querySelector('#cards-section h2');
  const btn = document.getElementById('card-create-btn');
  const mailHeader = document.querySelector('#view-mail > div.bg-surface-strong');
  const mailH2 = document.querySelector('#view-mail h2');
  const g = (el) => (el ? getComputedStyle(el) : null);
  const csHeader = g(header), csH2 = g(h2), csMailHeader = g(mailHeader), csMailH2 = g(mailH2);
  const hr = header ? header.getBoundingClientRect() : null;
  const h2r = h2 ? h2.getBoundingClientRect() : null;
  return {
    headerText: header ? header.textContent.replace(/\s+/g, ' ').trim() : '',
    headerBg: csHeader.backgroundColor,
    headerBorder: csHeader.borderTopWidth + ' ' + csHeader.borderTopStyle,
    headerRadius: csHeader.borderTopLeftRadius,
    headerPad: csHeader.paddingTop + ' ' + csHeader.paddingBottom,
    headerH: hr ? Math.round(hr.height) : 0,
    h2H: h2r ? Math.round(h2r.height) : 0,
    btnH: btn ? Math.round(btn.getBoundingClientRect().height) : 0,
    btnInsetDiff: btn ? Math.round((hr.right - btn.getBoundingClientRect().right) - parseFloat(csHeader.paddingRight) - parseFloat(csHeader.borderRightWidth)) : 99,
    mailPad: csMailHeader.paddingTop + ' ' + csMailHeader.paddingBottom,
    h2Size: csH2.fontSize,
    h2Weight: csH2.fontWeight,
    mailBg: csMailHeader.backgroundColor,
    mailBorder: csMailHeader.borderTopWidth + ' ' + csMailHeader.borderTopStyle,
    mailRadius: csMailHeader.borderTopLeftRadius,
    mailSize: csMailH2.fontSize,
    mailWeight: csMailH2.fontWeight,
    btnInHeader: !!header && header.contains(btn),
    countAbsent: !document.getElementById('cards-count'),
    legacySection: !!document.getElementById('approval-legacy-section'),
    legacyList: !!document.getElementById('approval-list-container'),
    legacyTitle: document.body.textContent.includes('決裁申請'),
  };
});
check(
  '簡易承認のメイン部にはタイトルバーがあり（h2「簡易承認」・件数表示撤廃）、「カードを作る」はそのバーの右端。メールのバーと同一の背景・枠・角丸・余白・文字寸法',
  head.headerText.includes('簡易承認') &&
    head.countAbsent &&
    head.headerText.includes('カードを作る') &&
    head.btnInHeader &&
    head.headerBg === head.mailBg &&
    head.headerBorder === head.mailBorder &&
    head.headerBorder.startsWith('2px solid') &&
    head.headerRadius === head.mailRadius &&
    head.headerPad === head.mailPad &&
    head.h2Size === head.mailSize &&
    Number(head.h2Weight) >= 700 &&
    head.h2Weight === head.mailWeight &&
    head.headerH >= head.h2H + 24 &&
    head.headerH <= head.h2H + 48 &&
    Math.abs(head.btnInsetDiff) <= 1 &&
    head.btnH > 0 &&
    head.btnH <= head.headerH,
  head
);
check('旧決裁申請 UI（#approval-legacy-section・#approval-list-container・「決裁申請」見出し）は撤廃され、簡易承認カードだけが描画される', !head.legacySection && !head.legacyList && !head.legacyTitle, head);

// ---- 1. 作成（承認カード・全員対象）----
const made = await createCard(CREATOR, { type: 'APPROVAL', title: TITLE, body: '運動場使用の承認申請', all: true });
const modalClosed = await CREATOR.evaluate(() => document.getElementById('card-create-modal').classList.contains('hidden'));
check('承認カードでは選択肢欄（注釈欄）が非表示', made.area.labelHidden && made.area.textareaHidden, made.area);
check('全員に送るで個別チェックは全チェック＋押下不可', made.targetState.allChecked, made.targetState);
check('作成後にモーダルが閉じる', modalClosed);

const after = await snap(CREATOR);
const newId = after.rows.find((id) => !before.rows.includes(id));
check('作成で一覧に1件増える', after.count === before.count + 1 && !!newId, { before: before.count, after: after.count });

// タイトルバーの件数表示（全N件／未回答N件）は撤廃済み（#cards-count 不在を実測）
check('タイトルバーの件数表示（全N件／未回答N件）は撤廃され #cards-count は存在しない', await countBarGone(CREATOR), {});

const rowA = await rowFor(CREATOR, TITLE);
check('起案者も対象に自動加入するので自分の起案行は「要返答」バッヂ＋回答数0', rowA && rowA.includes('要返答') && /\b0\//.test(rowA), rowA);

const css = await CREATOR.evaluate(() => {
  const el = document.querySelector('#cards-list [data-card-title]');
  const cs = getComputedStyle(el);
  return {
    fontSize: cs.fontSize,
    weight: cs.fontWeight,
    rowH: Math.round(el.closest('[data-card-id]').getBoundingClientRect().height),
  };
});
check('タイトルは16px・太字（700以上）', css.fontSize === '16px' && Number(css.weight) >= 700, css);
check('カード行の高さは72px（2段分の高さ）', css.rowH === 72, css);

// ---- 2. カード行クリックのリング（3px）と行の寸法（高72px・幅100%）----
const rowSel = '#cards-list [role="button"]';
await CREATOR.click(rowSel);   // 実マウスクリック（:focus が入る）
await sleep(700);
const ringCss = await CREATOR.evaluate(() => {
  const row = document.querySelector('#cards-list [role="button"]:focus');
  if (!row) return { focused: false };
  const cs = getComputedStyle(row);
  const list = document.getElementById('cards-list');
  const rowRect = row.getBoundingClientRect();
  return {
    focused: true,
    outline: cs.outlineWidth,
    outlineStyle: cs.outlineStyle,
    offset: cs.outlineOffset,
    border: cs.borderTopWidth + ' ' + cs.borderTopStyle,
    radius: cs.borderTopLeftRadius,
    bg: cs.backgroundColor,
    rowH: Math.round(rowRect.height),
    widthRatio: Math.round((rowRect.width / list.getBoundingClientRect().width) * 100),
    detailOpen: !document.getElementById('card-detail-modal').classList.contains('hidden'),
  };
});
check(
  'カード行クリックのリングは3px（outline-offset 2px）。カード枠（2px実線）と角丸（13.125px＝0.75rem）・背景面は変わらない',
  ringCss.focused &&
    ringCss.outline === '3px' &&
    ringCss.outlineStyle !== 'none' &&
    ringCss.offset === '2px' &&
    ringCss.border === '2px solid' &&
    ringCss.radius === '13.125px' &&
    ringCss.bg !== 'rgba(0, 0, 0, 0)',
  ringCss
);
check(
  'カード行はタイトルバーと同一幅（列幅100%）、高さは72px、クリックで詳細モーダルが開く',
  ringCss.widthRatio === 100 && ringCss.rowH === 72 && ringCss.detailOpen,
  ringCss
);
await CREATOR.evaluate(() => document.querySelector('#card-detail-modal .modal-close').click());
await sleep(500);

// ---- 2b. 起案者色分け・2段寸法・状態バッヂ（要返答）を実測する（下段3列の縦揃えは RESP 側の3行で後に実測）----
const layout = await CREATOR.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#cards-list [role="button"]'));
  const own = document.querySelector('#cards-list [role="button"][data-own="1"]');
  const bar = document.querySelector('#cards-section > div.bg-surface-strong');
  const g = (el) => (el ? getComputedStyle(el) : null);
  const csOwn = g(own);
  const row0 = rows[0];
  // テーマ変数を resolved color に展開した基準色（Tailwind の後読み順に依存しない実測基準）
  const ref = (prop, v) => {
    const d = document.createElement('div');
    d.style.display = 'none';
    d.style[prop] = 'var(' + v + ')';
    document.body.appendChild(d);
    const out = getComputedStyle(d)[prop];
    d.remove();
    return out;
  };
  const statusStyle = rows.map((r) => {
    const st = r.querySelector('.card-status');
    const cs = getComputedStyle(st);
    return {
      text: st.textContent.replace(/\s+/g, ' ').trim(),
      bg: cs.backgroundColor,
      color: cs.color,
      h: Math.round(st.getBoundingClientRect().height * 100) / 100,
      radius: cs.borderTopLeftRadius,
    };
  });
  return {
    rows: rows.length,
    rowW: Math.round(row0.getBoundingClientRect().width),
    barW: Math.round(bar.getBoundingClientRect().width),
    ownBorder: csOwn.borderLeftWidth + ' ' + csOwn.borderLeftColor,
    ownTop: csOwn.borderTopWidth + ' ' + csOwn.borderTopStyle + ' ' + csOwn.borderTopLeftRadius,
    ownBg: csOwn.backgroundColor,
    status: rows.map((r) => (r.querySelector('.card-status') || {}).textContent.replace(/\s+/g, ' ').trim()),
    statusStyle,
    typeBg: rows.map((r) => getComputedStyle(r.querySelector('span.badge:not(.card-status)')).backgroundColor),
    expInfoBand: ref('borderLeftColor', '--info'),
    expInfoBg: ref('backgroundColor', '--info-soft'),
    expBorderMain: ref('borderLeftColor', '--border-main'),
    expWarnBg: ref('backgroundColor', '--warning-soft'),
    expWarnText: ref('color', '--text-warning-strong'),
    expSuccBg: ref('backgroundColor', '--success-soft'),
    expSuccText: ref('color', '--text-success-strong'),
    expMutedBg: ref('backgroundColor', '--bg-surface-strong'),
    expMutedText: ref('color', '--text-muted'),
    expAccentBg: ref('backgroundColor', '--accent-soft'),
    upperH: Math.round(row0.querySelector('div:nth-child(1)').getBoundingClientRect().height),
    metaH: Math.round(row0.querySelector('.card-meta').getBoundingClientRect().height),
    titleSize: g(row0.querySelector('[data-card-title]')).fontSize,
    metaSize: g(row0.querySelector('.card-meta')).fontSize,
  };
});
check('カード幅はタイトルバー（ヘッダー）と同一幅（±2px）', Math.abs(layout.barW - layout.rowW) <= 2, { barW: layout.barW, rowW: layout.rowW });
check(
  '自分の起案行は info 青の左帯4px＋info-soft 系の淡色背景（#e0e9fc＝info-soft と最大チャンネル差6以下、他人行の白と違う）。カード枠は 2px 実線・角丸 13.125px。上段26px（種別バッヂ高＝アイコン駆動で標題拡大でも不変）＋下段15pxの2段・タイトル16px・下段12px',
  layout.ownBorder === '4px ' + layout.expInfoBand &&
    rgbDist(rgbOf(layout.ownBg), rgbOf(layout.expInfoBg)) <= 6 &&
    rgbOf(layout.ownBg)[2] > rgbOf(layout.ownBg)[0] &&
    layout.ownBg !== 'rgb(255, 255, 255)' &&
    layout.ownTop === '2px solid 13.125px' &&
    layout.upperH === 26 &&
    layout.metaH === 15 &&
    layout.titleSize === '16px' &&
    layout.metaSize === '12px',
  { ownBorder: layout.ownBorder, expInfoBand: layout.expInfoBand, ownBg: layout.ownBg, expInfoBg: layout.expInfoBg, ownBgRgb: rgbOf(layout.ownBg), expInfoBgRgb: rgbOf(layout.expInfoBg), dist: rgbDist(rgbOf(layout.ownBg), rgbOf(layout.expInfoBg)), ownTop: layout.ownTop, upperH: layout.upperH, metaH: layout.metaH, titleSize: layout.titleSize, metaSize: layout.metaSize }
);
check(
  '自分が未回答のカード行は「要返答」バッヂ（黄＝warning-soft と text-warning-strong）が上段右に出る',
  layout.status.filter((s) => s === '要返答').length >= 1 &&
    layout.statusStyle.some((s) => s.text === '要返答' && s.bg === layout.expWarnBg && s.color === layout.expWarnText),
  { rows: layout.rows, status: layout.status, statusStyle: layout.statusStyle, expWarnBg: layout.expWarnBg, expWarnText: layout.expWarnText }
);
check(
  '種別バッヂの背景はプロジェクトのテーマパレット（承認=warning 黄・アンケート=success 緑・情報=info 淡青・出欠=accent 淡紫）で Tailwind の固定色ではない',
  layout.typeBg.length >= 1 &&
    layout.typeBg.every((b) => [layout.expWarnBg, layout.expSuccBg, layout.expInfoBg, layout.expAccentBg].includes(b)),
  { typeBg: layout.typeBg, palette: [layout.expWarnBg, layout.expSuccBg, layout.expInfoBg, layout.expAccentBg] }
);

// ---- 3. 作成モーダルの7条件（種類・タイトル・内容・選択肢・全員に送る・送信対象名簿・作成ボタン）----
await CREATOR.evaluate(() => document.getElementById('card-create-btn').click());
await sleep(600);
const form = await CREATOR.evaluate(() => {
  const ids = ['card-type', 'card-title', 'card-body', 'card-options', 'card-target-all', 'card-target-list', 'card-create-btn'];
  return {
    missing: ids.filter((id) => !document.getElementById(id)),
    modalOpen: !document.getElementById('card-create-modal').classList.contains('hidden'),
    targets: document.querySelectorAll('#card-target-list input[type="checkbox"]').length,
  };
});
check(
  'カード作成モーダルは7条件が揃い、送信対象名簿のチェック（user:<id>）が並ぶ',
  form.missing.length === 0 && form.modalOpen && form.targets > 0,
  form
);
await CREATOR.evaluate(() => document.querySelector('#card-create-modal .modal-close').click());

// ---- 3b. 送信対象の個別チェック（実マウスクリックで押下でき、押下は保持される）----
const IND = 'UI検証個別 ' + ts;
// 3ページ目は実ログインするので、シードされた在籍者（`usr_<ts>` 以外の id＝`scripts/seed.js` の password123 で入れない者）から
// 起案者（users.b）と回答者（users.a）を除いた者を選ぶ。過去の UI スイートで作られたアカウントは名簿に混じるが選まない。
const allowedTargets = users.rows.filter((r) => !String(r.id).startsWith('usr_') && r.id !== users.b.id && r.id !== users.a.id).map((r) => r.id);
const madeInd = await createCard(CREATOR, { type: 'APPROVAL', title: IND, body: '個別対象の承認検証', picks: true, allowedIds: allowedTargets });
const pickedIds = madeInd.picked.map((id) => id.replace('card-target-', ''));
check(
  '個別チェックは実マウスクリックで押下され、全員に送るを外すと個別選択が使える（押下は保持される）',
  madeInd.targetState.total > 2 &&
    madeInd.picked.length === 2 &&
    madeInd.pickedMissing.length === 0 &&
    madeInd.targetState.allChecked === false &&
    madeInd.targetState.checkedCount === 2 &&
    madeInd.targetState.disabledCount === 0 &&
    madeInd.targetState.checkedIds.length === 2,
  { total: madeInd.targetState.total, checkedCount: madeInd.targetState.checkedCount, disabledCount: madeInd.targetState.disabledCount, picked: madeInd.picked }
);
const rowInd = await rowFor(CREATOR, IND);
const afterInd = await snap(CREATOR);
const indId = afterInd.rows.find((id) => !after.rows.includes(id));
const indTargets = await users.db.query('SELECT user_id FROM simple_card_targets WHERE card_id = $1', [indId]);
const fIndCreator = await filterBy(CREATOR, 'MY_PENDING');
check(
  '個別選択だけのカードは対象が選んだ 2 名だけ（DB の target 行は選んだ id と一致、行は 0/2、起案者は対象外で自分の未回答には出ない）',
  !!indId &&
    indTargets.rows.length === 2 &&
    pickedIds.every((pid) => indTargets.rows.some((r) => String(r.user_id) === String(pid))) &&
    !!rowInd &&
    rowInd.includes('0/2') &&
    !fIndCreator.texts.some((t) => t.includes(IND)),
  { n: indTargets.rows.length, pickedIds, rowInd, rows: fIndCreator.rows }
);
// 選ばれた相手（1名目の対象者）の実ページで「自分が未回答」に出ることを実測する（3ページ目は共有 localStorage を使わない）
const targetUser = (await users.db.query('SELECT staff_code FROM users WHERE id = $1', [pickedIds[0]])).rows[0];
const pageC = await login(browser, targetUser.staff_code);
const ids = { creator: await who(CREATOR), resp: await who(RESP), target: await who(pageC) };
check(
  '3ページの state は各自のログインユーザー（ブラウザコンテキスト共有の localStorage に流されない）',
  ids.creator === users.b.id && ids.resp === users.a.id && ids.target === pickedIds[0],
  { ...ids, want: { creator: users.b.id, resp: users.a.id, target: pickedIds[0] } }
);
await openApprovalTab(pageC);
await sleep(900);
const fIndTarget = await filterBy(pageC, 'MY_PENDING');
const allIndTarget = await filterBy(pageC, 'ALL');
const sysRows = await pageC.evaluate(async (t) => {
  const r = await fetch('/api/approvals/cards', { headers: { Authorization: 'Bearer ' + window.__cardsSnap().token } });
  const j = await r.json();
  return (j.cards || []).filter((c) => c.title.includes(t)).map((c) => ({ creator_id: c.creator_id, creator_name: c.creator_name, can_respond: c.can_respond, accept_state: c.accept_state, target_count: c.target_count, response_count: c.response_count, is_creator: c.is_creator }));
}, IND);
console.log('  target page API rows for IND:', JSON.stringify(sysRows));
check(
  '個別に選ばれた相手（1名目の対象者）の未回答に出る（選ばれていない者は対象外）',
  fIndTarget.texts.some((t) => t.includes(IND)) && sysRows.length === 1 && sysRows[0].can_respond === true && sysRows[0].is_creator === false,
  { staff: targetUser.staff_code, myPending: fIndTarget.texts, all: allIndTarget.texts, sysRows }
);
await pageC.close();
await filterBy(CREATOR, 'ALL');

// ---- 4. フィルタ ----
const fA = await filterBy(CREATOR, 'APPROVAL');
check('承認フィルタは承認カードのみ', fA.filter === 'APPROVAL' && fA.rows >= 1 && fA.texts.every((t) => t.includes('承認')), fA);
const fMine = await filterBy(CREATOR, 'MY_CREATED');
check('自分の起案フィルタに新カードが入る', fMine.texts.some((t) => t.includes(TITLE)), { rows: fMine.rows });
const fP = await filterBy(RESP, 'MY_PENDING');
check('B の「自分が未回答」に新カードが入る', fP.texts.some((t) => t.includes(TITLE)), fP.texts.length);
await filterBy(CREATOR, 'ALL');
await filterBy(RESP, 'ALL');

// ---- 3. 起案者の詳細 ----
await clickRow(CREATOR, newId);
await sleep(1100);
const dA = await detailState(CREATOR);
check('起案者の詳細にタイトル・起案者・対象人数', dA.open && dA.title.includes(TITLE) && dA.meta.includes('起案者') && dA.meta.includes('名'), { meta: dA.meta });
check('起案者も回答できる（起案者は対象に自動加入・承認／戻すボタンが出る）', dA.formVisible && dA.choices.includes('承認') && dA.choices.includes('戻す'), { formVisible: dA.formVisible, choices: dA.choices });
check('起案者には未回答者一覧が出、相手の氏名が並ぶ', dA.unansVisible && dA.unans.includes('未回答') && dA.unans.includes(users.a.name), dA.unans);
check('起案者の詳細でCSVボタンは回答0件のうちは隠れる', dA.csvHidden === true, { csvHidden: dA.csvHidden });

// ---- 4. 対象者の詳細と回答ボタン ----
await clickRow(RESP, newId);
await sleep(1100);
const dB = await detailState(RESP);
check('B の詳細に承認／戻すボタン', dB.formVisible && dB.choices.includes('承認') && dB.choices.includes('戻す'), dB.choices);
check('回答者の詳細ではCSVボタンが出ない（起案者だけ）', dB.csvHidden === true, { csvHidden: dB.csvHidden });
check('選択前は「送る」が無効', dB.respondDisabled === true);
const picked = await pickChoice(RESP, '承認');
check('選択で「送る」が有効化', picked.active && picked.disabled === false, picked);

// ---- 5. 回答確定 ----
await sendResponse(RESP, '使用日時を守ります');
await sleep(1400);
const dB2 = await detailState(RESP);
check(
  '回答後はフォームが消え、回答一覧に自分の行とコメント',
  !dB2.formVisible && dB2.responses.some((r) => r.includes(users.a.name) && r.includes('承認') && r.includes('使用日時を守ります')),
  dB2.responses
);
check('回答成功トースト', (await toastTexts(RESP)).some((t) => t.includes('回答しました')));
const rowB = await rowFor(RESP, TITLE);
check('B の一覧行のマーカが未回答→承認', rowB && rowB.includes('承認') && !rowB.includes('未回答'), rowB);

const res = await api('/api/approvals/cards/' + newId + '/respond', {
  method: 'POST',
  body: { choice: 'APPROVE' },
  token: await tokenOf(RESP),
});
check(
  '二回答は 409（回答は1回きり。DB の UNIQUE(card_id,user_id) が守る）',
  res.status === 409,
  { status: res.status, body: res.json }
);
// ---- 6. Socket 追従（B の回答が A の開いている詳細に届く）----
await sleep(1200);
const evResp = await evOf(CREATOR, 'card:responded');
check('A に card:responded が届く', evResp.length >= 1, { n: evResp.length });
const dA2 = await detailState(CREATOR);
check(
  `A の詳細が Socket で自動追従し回答 1/${activeCount} と未回答 ${activeCount - 1} へ戻る（在籍教職員 ${activeCount} 名）`,
  dA2.meta.includes(`回答: 1名済／全${activeCount}名`) && dA2.unans.includes(`未回答 ${activeCount - 1}`),
  { meta: dA2.meta, unans: dA2.unans, activeCount }
);

// ---- 6b. 起案者の回答CSVダウンロード（氏名のみ・回答者のIDなし）----
check('回答が入ると起案者のCSVボタンが出る', dA2.csvHidden === false, { csvHidden: dA2.csvHidden });
await CREATOR.evaluate(() => {
  window.__csvBlob = null;
  const orig = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (b) => { window.__csvBlob = b; return orig(b); };
});
await clearToasts(CREATOR);
await CREATOR.click('#card-csv-btn');
await sleep(400);
const csvText = await CREATOR.evaluate(async () => (window.__csvBlob ? await window.__csvBlob.text() : ''));
const csvHead = await CREATOR.evaluate(async () => (window.__csvBlob ? Array.from(new Uint8Array(await window.__csvBlob.arrayBuffer())).slice(0, 3) : []));
const csvLines = csvText.split(String.fromCharCode(10)).filter(Boolean);
const csvRows = csvLines.slice(1).map((l) => l.split(','));
const cBom = csvHead[0] === 0xEF && csvHead[1] === 0xBB && csvHead[2] === 0xBF;
const cHdr = csvLines[0] === '氏名,回答,コメント,回答日時';
const cRow = csvRows.some((f) => f[0] === users.a.name && f[1] === '承認' && f[2] === '使用日時を守ります');
const cNoId = csvRows.every((f) => f.length === 4 && !f.includes(users.a.staff_code) && !f.includes(String(users.a.id)) && !f.includes(users.b.staff_code) && !f.includes(String(users.b.id)));
check(
  'CSVは氏名・回答・コメント・日時を含み回答者のID（staff_code・user id）は載せない（BOMバイトEF BB BF・見出し4列）',
  cBom && cHdr && cRow && cNoId,
  { cBom, cHdr, cRow, cNoId, csv: csvText.slice(0, 140), hdr: csvLines[0], row0: csvRows[0], resp: users.a.name, aStaff: users.a.staff_code, aId: String(users.a.id), bStaff: users.b.staff_code, bId: String(users.b.id) }
);

// ---- 7. チャット惰性作成（起案者が実クリックで開き、相手へ Socket で届く）----
const chatOpenCount = (await evOf(RESP, 'card:chat_opened')).length;
await CREATOR.bringToFront();
await clearToasts(CREATOR);
await sleep(200);
await CREATOR.click('#card-open-chat-btn');
await sleep(2600);
const csCreate = await chatState(CREATOR);
const roomId = 'chat_card_' + newId;
const roomCreate = csCreate.channels.find((c) => c.id === roomId);
check('起案者のチャットタブで専用部屋が開く（部屋名に【承認】・ヘッダーはカードタイトル）', csCreate.chatActive && !!roomCreate && roomCreate.name.includes('【承認】') && roomCreate.active && csCreate.activeTitle.includes(TITLE), {
  chatActive: csCreate.chatActive,
  room: roomCreate && roomCreate.name,
  activeTitle: csCreate.activeTitle,
});

// ---- 7b. 承認カード固定バナー（起案者側）----
await sleep(600);
const bannerStatusExp = activeCount > 1 ? '受付中' : '完了'; // 全員回答済みなら完了バッジ
const bnCreate = await bannerState(CREATOR);
check(
  `起案者の専用部屋でバナーが常時表示（種別＝承認・${bannerStatusExp}・回答 1/${activeCount}）`,
  bnCreate.exists && bnCreate.hidden === false && bnCreate.type.includes('承認') && bnCreate.status === bannerStatusExp && bnCreate.count === `回答 1/${activeCount}`,
  bnCreate
);
check('部屋名（【承認】＋タイトル）と重複するためバナーのタイトル欄は省かれる', bnCreate.title === '', { title: bnCreate.title });
check('初期は詳細（本文・未回答者）が畳まれている', bnCreate.detailHidden === true && bnCreate.toggleLabel === '展開', bnCreate);
await CREATOR.click('#chat-card-banner-toggle');
await sleep(400);
const bnCreateExp = await bannerState(CREATOR);
const unansExp = activeCount > 1 ? `未回答 ${activeCount - 1}名` : '全員回答済み';
check(
  `展開で本文と未回答者数が出る（本文・${unansExp}・ボタンは畳む・aria-expanded=true）`,
  bnCreateExp.detailHidden === false && bnCreateExp.body.includes('運動場使用の承認申請') && bnCreateExp.unans.includes(unansExp) && bnCreateExp.toggleLabel === '畳む' && bnCreateExp.ariaExpanded === 'true' && bnCreateExp.openBtn === true,
  bnCreateExp
);
await CREATOR.click('#chat-card-banner-open');
await sleep(1200);
const bnModal = await CREATOR.evaluate(() => ({
  open: !document.getElementById('card-detail-modal').classList.contains('hidden'),
  title: (document.getElementById('card-detail-title')?.textContent || '').replace(/\s+/g, ' ').trim(),
}));
check('「カードの詳細を開く」で CustomEvent 橋渡しにより詳細モーダルが開く', bnModal.open && bnModal.title.includes(TITLE), bnModal);
await CREATOR.evaluate(() => document.querySelector('#card-detail-modal .modal-close').click());
await sleep(400);

const dbRow = await users.db.query(
  'SELECT c.chat_channel_id, ch.card_id, ch.type FROM simple_cards c JOIN chat_channels ch ON ch.id = c.chat_channel_id WHERE c.id = $1',
  [newId]
);
check(
  'DB に専用部屋が刻まれる（chat_card_ の id・card_id・WORKFLOW）',
  dbRow.rows.length === 1 &&
    dbRow.rows[0].chat_channel_id === roomId &&
    dbRow.rows[0].card_id === newId &&
    dbRow.rows[0].type === 'WORKFLOW',
  dbRow.rows[0]
);

await sleep(1600);
const evChatResp = await evOf(RESP, 'card:chat_opened');
const csResp = await chatState(RESP);
const roomResp = csResp.channels.find((c) => c.id === roomId);
check(
  '相手に card:chat_opened が届き、同じ部屋が一覧へ並ぶ',
  evChatResp.length > chatOpenCount && !!roomResp && roomResp.name.includes('【承認】'),
  { n: evChatResp.length, room: roomResp && roomResp.name }
);

// ---- 8. 部屋での発言が相手へ追従 ----
await openChatTab(RESP);
await sleep(900);
const opened = await openChannel(RESP, roomId);
await sleep(1200);
const say = 'チャット検証 ' + ts;
await chatSend(RESP, say);
await sleep(1800);
const msResp = (await chatState(RESP)).messages;
const msCreate = (await chatState(CREATOR)).messages;
check('相手が部屋を選んで発言でき、自分の部屋に出る', opened && msResp.some((m) => m.includes(say)), { opened, n: msResp.length });
check('起案者の同じ部屋へ発言が追従する', msCreate.some((m) => m.includes(say)), { n: msCreate.length });

// ---- 8b. 承認カード固定バナー（応答者側・通常部屋では非表示）----
const bnResp = await bannerState(RESP);
check(
  `応答者側でもバナーが常時表示（種別＝承認・${bannerStatusExp}・回答 1/${activeCount}）`,
  bnResp.exists && bnResp.hidden === false && bnResp.type.includes('承認') && bnResp.status === bannerStatusExp && bnResp.count === `回答 1/${activeCount}`,
  bnResp
);
const openedKyomu = await openChannel(RESP, 'kyomu'); // 通常チャンネル（card_id なし）へ切り替えてバナーが消えることを確認
await sleep(1400);
const bnNormal = await bannerState(RESP);
check('通常チャンネル（kyomu）ではバナーが非表示になり中身も空になる（resetCardBanner）', openedKyomu && bnNormal.exists && bnNormal.hidden === true && bnNormal.type === '' && bnNormal.count === '', { openedKyomu, ...bnNormal });
await openChannel(RESP, roomId); // 専用部屋へ戻れば再描画される
await sleep(1400);
const bnBack = await bannerState(RESP);
check('専用部屋へ戻るとバナーが再描画される（部屋入場のたび loadMessages から描画）', bnBack.exists && bnBack.hidden === false && bnBack.count === `回答 1/${activeCount}` && bnBack.detailHidden === true, bnBack);

// ---- 9. アンケート（記述式→選択肢式）----
const SURVEY_D = 'UI検証記述アンケート ' + ts;
await createCard(CREATOR, { type: 'SURVEY', title: SURVEY_D, body: '記述式アンケート', all: true });
const afterSurveyD = await snap(CREATOR);
const surveyDId = afterSurveyD.rows.find((id) => !after.rows.includes(id));
check('記述式アンケートカードが作成される', !!surveyDId, { n: afterSurveyD.rows.length, before: after.rows.length });
await clickRow(CREATOR, surveyDId);
await sleep(1000);
const dSurveyD = await detailState(CREATOR);
check('記述式アンケートは選択ボタンが無く「送る」が無効', dSurveyD.choices.length === 0 && dSurveyD.formVisible && dSurveyD.respondDisabled, dSurveyD.choices);
await sendResponse(CREATOR, '記述の回答');
await sleep(1200);
const dSurveyD2 = await detailState(CREATOR);
check('記述式アンケートはコメントだけで回答できる', !dSurveyD2.formVisible && dSurveyD2.responses.some((r) => r.includes(users.b.name) && r.includes('記述の回答')), dSurveyD2.responses);

const SURVEY = 'UI検証アンケート ' + ts;
await createCard(CREATOR, { type: 'SURVEY', title: SURVEY, body: '任意アンケート', options: 'はい\nいいえ', all: true });
const afterSurvey = await snap(CREATOR);
const surveyId = afterSurvey.rows.find((id) => !afterSurveyD.rows.includes(id));
check('選択肢付きアンケートカードが作成される', !!surveyId, { surveyId });
await clickRow(CREATOR, surveyId);
await sleep(1000);
const dSurvey = await detailState(CREATOR);
check('選択肢式アンケートは選択肢ボタンが出、選択前は「送る」が無効', dSurvey.choices.length === 2 && dSurvey.choices.includes('はい') && dSurvey.choices.includes('いいえ') && dSurvey.formVisible && dSurvey.respondDisabled, dSurvey.choices);
const pickOption = await CREATOR.evaluate(() => {
  const b = document.querySelector('#card-choice-area [data-option-id]');
  b.click();
  return { label: b.textContent.trim(), disabled: document.getElementById('card-respond-btn').disabled };
});
check('選択肢式アンケートは選択肢ラベルで選べる', pickOption.label === 'はい' && pickOption.disabled === false, pickOption);
await sendResponse(CREATOR, '');
await sleep(1400);
const dSurvey2 = await detailState(CREATOR);
check('選択肢式アンケートはボタンだけで回答できる', !dSurvey2.formVisible && dSurvey2.responses.some((r) => r.includes(users.b.name) && r.includes('はい')), dSurvey2.responses);

// ---- 10. 出欠（参加／欠席のボタン語）----
const ATT = 'UI検証出欠 ' + ts;
await createCard(CREATOR, { type: 'ATTENDANCE', title: ATT, body: '出欠確認', all: true });
const afterAtt = await snap(CREATOR);
const attId = afterAtt.rows.find((id) => !afterSurvey.rows.includes(id));
await clickRow(RESP, attId);
await sleep(1000);
const dAtt = await detailState(RESP);
check('出欠カードは参加／欠席ボタン', dAtt.choices.includes('参加') && dAtt.choices.includes('欠席'), dAtt.choices);
await pickChoice(RESP, '欠席');
await sendResponse(RESP, '');
await sleep(1400);
const rowAtt = await rowFor(RESP, ATT);
check('出欠の回答マーカは欠席', rowAtt && rowAtt.includes('欠席'), rowAtt);

// ---- 11. 期限経過後は回答フォーム非表示 ----
const EXP = 'UI検証期限 ' + ts;
const future = new Date(Date.now() + 2 * 60000).toLocaleString('sv-SE', { timeZone: 'Asia/Tokyo' }).substring(0, 16).replace(' ', 'T');
await createCard(CREATOR, { type: 'ACKNOWLEDGE', title: EXP, body: '期限切れ検証', all: true, due: future });
const afterExp = await snap(CREATOR);
const expId = afterExp.rows.find((id) => !afterAtt.rows.includes(id));
check('期限付きカードが作成される', !!expId, { expId, nExp: afterExp.rows.length, nAtt: afterAtt.rows.length });
await users.db.query("UPDATE simple_cards SET due_at = (now() at time zone 'utc') - interval '1 hour' WHERE id = $1", [expId]);
await filterBy(RESP, 'ALL');
const expRow = await rowFor(RESP, 'UI検証期限');
await clickRow(RESP, expId);
await sleep(1100);
const dExp = await detailState(RESP);
check('期限経過のカードは回答フォームが出ず期限切れ表示', !dExp.formVisible && dExp.meta.includes('期限切れ'), { dExp, expRow, toast: (await toastTexts(RESP))[0] });

// ---- 12. 作成通知の追従 ----
const evCreatedB = await evOf(pageB, 'card:created');
check('B に card:created が届く（新カードの通知）', evCreatedB.length >= 1, { n: evCreatedB.length });

// ---- 13. 処理済み（回答後に自分の一覧から隠す／「処理済み」で復元表示／他人の一覧は影響しない）----
const DISM = 'UI検証処理済み ' + ts;
await createCard(CREATOR, { type: 'APPROVAL', title: DISM, body: '処理済み検証', all: true });
const afterDism = await snap(CREATOR);
const dismId = afterDism.rows.find((id) => !afterExp.rows.includes(id));
await filterBy(RESP, 'ALL');
const dismBefore = await snap(RESP);

// 13a. 未回答の自分は「処理済み」ボタンが出ない（回答後に押せる）
await clickRow(RESP, dismId);
await sleep(1100);
const dDism0 = await detailState(RESP);
check('未回答の自分は「処理済み」ボタンが出ない（回答後に押せる）', !!dismId && dDism0.open && dDism0.dismissHidden, { dDism0, dismId });

// 13b. 回答後は詳細フッターに「処理済み」ボタン、押下で自分の一覧から行が消え行数も 1 減る（件数表示は撤廃済み）
await pickChoice(RESP, '承認');
await sendResponse(RESP, '処理済み検証');
await sleep(1400);
const dDism1 = await detailState(RESP);
check('回答後の詳細フッターに「処理済み」ボタン（未回答の自分は押せない）', !dDism1.dismissHidden && dDism1.dismissText === '処理済み（一覧から隠す）', { resp: dDism1.dismissText });

// 13c. 起案者は未回答でも処理済みできる（自分の一覧から行が消える。相手の一覧は影響しない）。戻すで行が戻る
await clearToasts(CREATOR);
await filterBy(CREATOR, 'ALL');
const creatorBefore = await snap(CREATOR);
await clickRow(CREATOR, dismId);
await sleep(1100);
const dDismC = await detailState(CREATOR);
await clickDismiss(CREATOR);
await sleep(1500);
const creatorAfter = await snap(CREATOR);
const rowRespDism = await rowFor(RESP, DISM);
check(
  '未回答の起案者も処理済みできる（自分の行が消える。件数表示は撤廃済み）。対象者（回答済み）の一覧へ行が残る',
  !dDismC.dismissHidden &&
    dDismC.dismissText === '処理済み（一覧から隠す）' &&
    creatorAfter.count === creatorBefore.count - 1 &&
    (await rowFor(CREATOR, DISM)) === null &&
    rowRespDism !== null,
  { respRow: rowRespDism, before: creatorBefore.count, after: creatorAfter.count }
);
await clickDismiss(CREATOR);   // 処理済みから戻す（詳細は開いたまま）
await sleep(1200);
const creatorRestored = await snap(CREATOR);
check('起案者の「処理済みから戻す」で自分の行が戻り一覧の行数も元へ戻る', (await rowFor(CREATOR, DISM)) !== null && creatorRestored.count === creatorBefore.count, { count: creatorRestored.count, before: creatorBefore.count });

// 13d. 対象者（回答済み）が処理済み → 自分の一覧から行が消え行数も 1 減る。他人（起案者）はそのまま
await clearToasts(RESP);
await clickDismiss(RESP);
await sleep(1500);
const dismAfter = await snap(RESP);
const rowCreatorDism = await rowFor(CREATOR, DISM);
const toastDis = (await toastTexts(RESP))[0];
check(
  '処理済みで自分の一覧から行が消える。他人（起案者）の行はそのまま＝処理済みは個人マーク（件数表示は撤廃済み）',
  dismAfter.count === dismBefore.count - 1 &&
    (await rowFor(RESP, DISM)) === null &&
    rowCreatorDism !== null &&
    toastDis.includes('処理済みとして自分の一覧から隠しました'),
  { toast: toastDis, before: dismBefore.count, after: dismAfter.count }
);

// 13c. 「処理済み」フィルタに行が復元表示され行数も一致、詳細のボタンは「処理済みから戻す」
const fDism = await filterBy(RESP, 'DISMISSED');
await clickRow(RESP, dismId);
await sleep(1100);
const dDism2 = await detailState(RESP);
check(
  '「処理済み」フィルタに行が復元表示され、詳細のボタンは「処理済みから戻す」',
  fDism.filter === 'DISMISSED' &&
    fDism.rows === 1 &&
    fDism.texts.some((t) => t.includes(DISM)) &&
    dDism2.dismissText === '処理済みから戻す',
  { dismissText: dDism2.dismissText, rows: fDism.rows }
);

// 「処理済み」行の上段右バッヂは淡色（bg-surface-strong と text-muted＝中立の消えた色）
const dismBadge = await RESP.evaluate((t) => {
  const row = Array.from(document.querySelectorAll('#cards-list [role="button"]')).find((r) => r.textContent.includes(t));
  const st = row && row.querySelector('.card-status');
  const cs = st && getComputedStyle(st);
  const ref = (prop, v) => {
    const d = document.createElement('div');
    d.style.display = 'none';
    d.style[prop] = 'var(' + v + ')';
    document.body.appendChild(d);
    const out = getComputedStyle(d)[prop];
    d.remove();
    return out;
  };
  return {
    text: st ? st.textContent.replace(/\s+/g, ' ').trim() : '',
    bg: cs ? cs.backgroundColor : '',
    color: cs ? cs.color : '',
    expMutedBg: ref('backgroundColor', '--bg-surface-strong'),
    expMutedText: ref('color', '--text-muted'),
  };
}, DISM);
check(
  '処理済み（復元表示）行の上段右は淡色「処理済み」バッヂ（bg-surface-strong と text-muted）',
  dismBadge.text === '処理済み' && dismBadge.bg === dismBadge.expMutedBg && dismBadge.color === dismBadge.expMutedText,
  dismBadge
);

// 13d. 「処理済みから戻す」で行が自分の一覧へ戻り、行数も処理済み前へ戻る
await clearToasts(RESP);
await clickDismiss(RESP);
await sleep(1500);
const fAllBack = await filterBy(RESP, 'ALL');
const snapBack = await snap(RESP);
check(
  '「処理済みから戻す」で行が自分の一覧へ戻り一覧の行数も処理済み前へ戻る（トースト「処理済みを取り消し、一覧へ戻しました」）',
  fAllBack.rows === dismBefore.count &&
    fAllBack.texts.some((t) => t.includes(DISM)) &&
    (await toastTexts(RESP))[0].includes('処理済みを取り消し、一覧へ戻しました'),
  { rows: fAllBack.rows, before: dismBefore.count }
);

// ---- 13e. 他人の起案行の色分け・下段3列の縦揃え・状態バッヂ（RESP 側の3行で実測）----
// 実測は RESP が承認タブを開いている状態で行う（タブ外の行は display:none で box が 0 になるため、box が実在ことを条件に含める）
await openApprovalTab(RESP);
await sleep(900);
const layoutR = await RESP.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#cards-list [role="button"]'));
  const metaOf = (row) => {
    const c = row.querySelector('.card-meta-creator').getBoundingClientRect();
    const k = row.querySelector('.card-meta-count').getBoundingClientRect();
    const d = row.querySelector('.card-meta-due').getBoundingClientRect();
    return { cx: Math.round(c.x), kx: Math.round(k.x), dx: Math.round(d.x), cw: Math.round(c.width), kw: Math.round(k.width), dw: Math.round(d.width) };
  };
  const cs = getComputedStyle(document.querySelector('#cards-list [role="button"][data-own="0"]'));
  const ref = (prop, v) => {
    const d = document.createElement('div');
    d.style.display = 'none';
    d.style[prop] = 'var(' + v + ')';
    document.body.appendChild(d);
    const out = getComputedStyle(d)[prop];
    d.remove();
    return out;
  };
  return {
    rows: rows.length,
    metas: rows.map(metaOf),
    otherBorder: cs.borderLeftWidth + ' ' + cs.borderLeftColor,
    otherTop: cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopLeftRadius,
    otherBg: cs.backgroundColor,
    status: rows.map((r) => (r.querySelector('.card-status') || {}).textContent.replace(/\s+/g, ' ').trim()),
    statusStyle: rows.map((r) => {
      const st = r.querySelector('.card-status');
      const s = getComputedStyle(st);
      return { text: st.textContent.replace(/\s+/g, ' ').trim(), bg: s.backgroundColor, color: s.color };
    }),
    expBorderMain: ref('borderLeftColor', '--border-main'),
    expWarnBg: ref('backgroundColor', '--warning-soft'),
    expWarnText: ref('color', '--text-warning-strong'),
    expSuccBg: ref('backgroundColor', '--success-soft'),
    expSuccText: ref('color', '--text-success-strong'),
    expMutedBg: ref('backgroundColor', '--bg-surface-strong'),
    expMutedText: ref('color', '--text-muted'),
    expInfoBg: ref('backgroundColor', '--info-soft'),
    expAccentBg: ref('backgroundColor', '--accent-soft'),
  };
});
check(
  '他人の起案行（RESP が受領したカード）は border-main の中立帯4px。カード枠（2px 実線・角丸 13.125px）は自分の起案行と同一で、帯の色と背景は自分の起案行と違う',
  layoutR.otherBorder === '4px ' + layoutR.expBorderMain &&
    layoutR.otherTop === '2px solid 13.125px' &&
    layoutR.otherBorder !== layout.ownBorder &&
    layoutR.otherBg !== layout.ownBg,
  { ownBorder: layout.ownBorder, ownBg: layout.ownBg, otherBorder: layoutR.otherBorder, otherBg: layoutR.otherBg, expBorderMain: layoutR.expBorderMain }
);
check(
  '下段3列（起案者 104px・回答数 56px・期限 78px）は他人の3行以上で同じ x 位置に縦揃え（box が実在＝cx>10px）',
  layoutR.metas.length >= 3 &&
    layoutR.metas.every((m) => m.cx > 10 && m.cx === layoutR.metas[0].cx && m.kx === layoutR.metas[0].kx && m.dx === layoutR.metas[0].dx) &&
    layoutR.metas.every((m) => m.cw === 104 && m.kw === 56 && m.dw === 78),
  layoutR.metas
);
check(
  'RESP の未回答行（個別選択カード）は「要返答」バッヂ（黄＝warning-soft と text-warning-strong）、回答済みの行は回答ラベル（承認）、他人の起案行のバッヂ色はプロジェクトのテーマパレット（黄・緑・淡青・淡紫）のどれか',
  layoutR.status.includes('要返答') &&
    layoutR.status.includes('承認') &&
    layoutR.statusStyle.some((s) => s.text === '要返答' && s.bg === layoutR.expWarnBg && s.color === layoutR.expWarnText) &&
    layoutR.statusStyle.every((s) => [layoutR.expWarnBg, layoutR.expSuccBg, layoutR.expInfoBg, layoutR.expAccentBg, layoutR.expMutedBg].includes(s.bg)),
  { status: layoutR.status, statusStyle: layoutR.statusStyle, expWarnBg: layoutR.expWarnBg, palette: [layoutR.expWarnBg, layoutR.expSuccBg, layoutR.expInfoBg, layoutR.expAccentBg, layoutR.expMutedBg] }
);

// ---- 13f. 「完了」バッヂ（全対象が回答すると緑の完了バッヂへ変わる）----
const DONE = 'UI検証完了 ' + ts;
const beforeDone = await snap(CREATOR);
await createCard(CREATOR, { type: 'APPROVAL', title: DONE, body: '完了バッヂの検証', picks: true, allowedIds: pickedIds });
const afterDone = await snap(CREATOR);
const doneId = afterDone.rows.find((id) => !beforeDone.rows.includes(id));
const staffOf = async (id) => (await users.db.query('SELECT staff_code FROM users WHERE id = $1', [id])).rows[0].staff_code;
const toks = [];
for (const pid of pickedIds) {
  const ctx = await browser.createBrowserContext();
  const p = await login(browser, await staffOf(pid), ctx);
  toks.push(await tokenOf(p));
  await p.close();
  await ctx.close();
}
const rDone0 = await api('/api/approvals/cards/' + doneId + '/respond', { method: 'POST', body: { choice: 'APPROVE' }, token: toks[0] });
const rDone1 = await api('/api/approvals/cards/' + doneId + '/respond', { method: 'POST', body: { choice: 'APPROVE' }, token: toks[1] });
await sleep(1400);
const rowDone = await rowFor(CREATOR, DONE);
const doneStatus = await CREATOR.evaluate((t) => {
  const row = Array.from(document.querySelectorAll('#cards-list [role="button"]')).find((r) => r.textContent.includes(t));
  const st = row && row.querySelector('.card-status');
  const cs = st && getComputedStyle(st);
  const ref = (prop, v) => {
    const d = document.createElement('div');
    d.style.display = 'none';
    d.style[prop] = 'var(' + v + ')';
    document.body.appendChild(d);
    const out = getComputedStyle(d)[prop];
    d.remove();
    return out;
  };
  return {
    text: st ? st.textContent.replace(/\s+/g, ' ').trim() : '',
    bg: cs ? cs.backgroundColor : '',
    color: cs ? cs.color : '',
    expSuccBg: ref('backgroundColor', '--success-soft'),
    expSuccText: ref('color', '--text-success-strong'),
    rowH: Math.round(row.getBoundingClientRect().height),
  };
}, DONE);
check(
  '全対象（2名）が回答したカードは行が 2/2 になり上段右が「完了」バッヂ（緑＝success-soft と text-success-strong）へ変わる（回答2件は 201、行高 72px）',
  rDone0.status === 201 &&
    rDone1.status === 201 &&
    !!rowDone &&
    rowDone.includes('2/2') &&
    doneStatus.text === '完了' &&
    doneStatus.bg === doneStatus.expSuccBg &&
    doneStatus.color === doneStatus.expSuccText &&
    doneStatus.rowH === 72,
  { r0: rDone0.status, r1: rDone1.status, rowDone, doneStatus }
);

// ---- 14. Socket card:dismissed は本人のパーソナルルームだけに届く（他人の処理済みは届かない＝個人マーク）----
const meResp = await who(RESP);
const meCreator = await who(CREATOR);
const evDisResp = await evOf(RESP, 'card:dismissed');
const evDisCreator = await evOf(CREATOR, 'card:dismissed');
const respSelfOnly = evDisResp.every((e) => e.d.user_id === meResp);
const creatorSelfOnly = evDisCreator.every((e) => e.d.user_id === meCreator);
check(
  'Socket card:dismissed は本人の部屋だけに届く（ RESP 届く user_id は RESP のみ、起案者に届く user_id は起案者のみ＝個人マーク）。起案者は RESP の処理済みを受け取らない',
  evDisResp.length >= 2 &&
    evDisResp[0].d.card_id === dismId &&
    respSelfOnly &&
    creatorSelfOnly &&
    evDisCreator.length >= 2 &&
    evDisCreator[0].d.card_id === dismId,
  { respEvents: evDisResp.length, creatorEvents: evDisCreator.length, meResp, meCreator, respSelfOnly, creatorSelfOnly }
);

console.log('='.repeat(60));
console.log(failures.length === 0 ? 'ALL UI CHECKS PASSED' : failures.length + ' 件の失敗');
failures.forEach((f) => console.log('  FAIL: ' + f));

await browser.close();
await users.db.query("DELETE FROM simple_cards WHERE title LIKE 'UI検証%' AND created_at >= now() - interval '10 minutes'");
await users.db.query("DELETE FROM chat_channels WHERE card_id IS NOT NULL AND name LIKE '%UI検証%'");
// 後片付け（このスイートが作った処理済みマークを消し、共有 DB の残を 0 にする。simple_cards の CASCADE でも消える）
await users.db.query('DELETE FROM simple_card_dismissals WHERE user_id = $1 OR user_id = $2', [users.a.id, users.b.id]);
const dismLeft = await users.db.query(
  'SELECT COUNT(*)::int AS n FROM simple_card_dismissals WHERE user_id = $1 OR user_id = $2',
  [users.a.id, users.b.id]
);
check('後片付けでこのスイートの処理済みマークは DB に残らない（残0）', dismLeft.rows[0].n === 0, dismLeft.rows[0]);
await users.db.end();
process.exitCode = failures.length > 0 ? 1 : 0;


};

if (usersReady) {
  main().catch(async (e) => {
    console.log('CRASH:', e.message);
    console.log((e.stack || '').split('\n').slice(0, 6).join('\n'));
    try {
      await browser.close();
    } catch {}
    await users.db.end();
    process.exitCode = 1;
  });
}


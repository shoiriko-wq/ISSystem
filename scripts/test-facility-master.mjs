/**
 * 施設・備品マスタ CRUD (教務部 KYOMU) の実ブラウザ検証
 *
 * 検証項目:
 *  1. 教務部 (KYOMU) にはヘッダーに「施設管理」ボタンがありマスタ管理モーダルが開く
 *  2. 教務部以外 (TEACHER) にはボタンが出ず、マスタ一覧も描画されない
 *  3. 新規追加 → マスタ行・タイムライン行・予約フォーム select へ即反映
 *  4. 改名 → マスタ行・タイムライン行・予約 select へ即反映
 *  5. 有効予約が残る施設は削除できない (エラートースト、行は残る)
 *  6. 予約をキャンセルすると削除でき、マスタ・タイムライン・select から消える
 *  7. socket 通知で他クライアント (TEACHER) のタイムラインと select が自動更新されトーストが出る
 *  8. 施設カテゴリタブは全教職員 (KYOMU・TEACHER) が見える。タブでタイムライン行を絞り込める。
 *     カテゴリの追加・削除は ADMIN のみ (KYOMU・TEACHER の API は 403)。施設が残るカテゴリは削除できない
 * 実行: node scripts/test-facility-master.mjs   （ISSystem サーバーが必要）
 *  options: UI_BASE=http://host:port  UI_USER=T2026001  UI_PASS=password123  UI_TEACHER=T2026002  UI_ADMIN=T2026000  CHROME_PATH=...
 * 出力: scripts/output/facility-master.png
 *       NG が 1 件でもあれば exit code 1 (テスト後に追加施設・カテゴリは削除して元へ戻す)
 */
import puppeteer from 'puppeteer-core';
import './no-proxy.mjs';

const BASE = process.env.UI_BASE || 'https://127.0.0.1:3443';
const USER = process.env.UI_USER || 'T2026001';
const PASS = process.env.UI_PASS || 'password123';
const TEACHER = process.env.UI_TEACHER || 'T2026002';
const ADMIN = process.env.UI_ADMIN || 'T2026000';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const OUT_DIR = `${import.meta.dirname}/output`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
const log = (name, val) => console.log(`${name} = ${JSON.stringify(val)}`);
const check = (name, ok, detail = null) => {
  if (!ok) failures.push(name);
  console.log(`  ${ok ? 'PASS' : 'FAIL'} - ${name}${detail !== null ? ` -> ${JSON.stringify(detail)}` : ''}`);
};

/** 色文字列（#hex / rgb() / color(srgb ...)）を [r,g,b] へ解決する（Tailwind v4 の srgb 表記対応） */
const parseColor = (s) => {
  const str = String(s).trim();
  if (str.startsWith('#')) {
    const h = str.slice(1);
    const n = h.length === 3 ? h.split('').map((c) => c + c) : h.slice(0, 6);
    return [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16)];
  }
  const rgb = str.match(/rgba?\(([^)]+)\)/);
  if (rgb) return rgb[1].split(/[ ,/]+/).map(Number).slice(0, 3);
  const srgb = str.match(/color\(srgb ([^)]+)\)/);
  if (srgb) return srgb[1].split(/[ ,/]+/).map((v) => Math.round(Number(v) * 255)).slice(0, 3);
  return null;
};

/** 2色の最大チャンネル差が 6 以下なら「同じ色」とみなす（プロジェクトの丸め許容） */
const colorClose = (a, b, tol = 6) => {
  const pa = parseColor(a), pb = parseColor(b);
  if (!pa || !pb) return false;
  return pa.every((v, i) => Math.abs(v - pb[i]) <= tol);
};

/** マスタ一覧・タイムライン・予約 select・トーストの状態スナップショット */
const snapshot = (page) => page.evaluate(() => {
  const rows = [...document.querySelectorAll('#facility-master-list .facility-master-row')];
  const matrix = [...document.querySelectorAll('#facility-matrix-body [data-facility-row]')];
  const modal = document.getElementById('facility-master-modal');
  return {
    masterRows: rows.length,
    masterNames: rows.map((r) => r.querySelector('[data-field=name]').value.trim()),
    masterBadges: rows.map((r) => (r.querySelector('[data-badge]')?.textContent || '').replace(/\s+/g, ' ').trim()),
    masterPositions: rows.map((r) => Number(r.querySelector('[data-pos]')?.textContent)),
    upDisabled: rows.map((r) => r.querySelector('[data-action=up]')?.disabled === true),
    downDisabled: rows.map((r) => r.querySelector('[data-action=down]')?.disabled === true),
    matrixRows: matrix.length,
    matrixNames: matrix.map((r) => r.querySelector('span')?.textContent.trim()),
    matrixChips: document.querySelectorAll('#facility-matrix-body [data-res-id]').length,
    selectOptions: [...document.querySelectorAll('#facility-select option')].map((o) => o.textContent.trim()),
    modalHidden: modal ? modal.classList.contains('hidden') : null,
    hasManageBtn: !!document.getElementById('facility-btn-manage'),
    catChips: [...document.querySelectorAll('#facility-cat-chip-row .facility-cat-chip')].map((b) => b.getAttribute('data-facility-category')),
    catChipLabels: [...document.querySelectorAll('#facility-cat-chip-row .facility-cat-chip')].map((b) => b.textContent.replace(/\s+/g, ' ').trim()),
    catChipSelected: [...document.querySelectorAll('#facility-cat-chip-row .facility-cat-chip-selected')].map((b) => b.getAttribute('data-facility-category')),
    catChipCounts: Object.fromEntries([...document.querySelectorAll('#facility-cat-chip-row .facility-cat-chip')]
      .map((b) => [b.getAttribute('data-facility-category'), Number((b.querySelector('.font-mono')?.textContent || '0').trim())])),
    hasCatAdminBtn: !!document.getElementById('facility-cat-admin-btn'),
    hasCatAdminSection: !!document.querySelector('#facility-master-modal #facility-cat-admin-section'),
    catRowCodes: [...document.querySelectorAll('#facility-cat-list .facility-cat-row')].map((r) => r.getAttribute('data-facility-category-code')),
    calHidden: document.getElementById('facility-mini-cal')?.classList.contains('hidden') ?? null,
    calMonth: (document.querySelector('#facility-mini-cal .sched-month-label-btn')?.textContent || '').replace(/\s+/g, ' ').trim(),
    // 各日セルの aria-label「YYYY-MM-DD 曜 予約 n 件」から件数を読む（● と件数の一致確認用）
    calDots: Object.fromEntries([...document.querySelectorAll('#facility-mini-cal [data-cal-date]')]
      .map((b) => [b.getAttribute('data-cal-date'), Number((b.getAttribute('aria-label').match(/予約 (\d+)/) || [0, 0])[1])])),
    chipCss: [...document.querySelectorAll('#facility-cat-chip-row .facility-cat-chip')].map((b) => {
      const s = getComputedStyle(b);
      return {
        code: b.getAttribute('data-facility-category'),
        selected: b.classList.contains('facility-cat-chip-selected'),
        height: Math.round(b.getBoundingClientRect().height),
        radius: s.borderTopLeftRadius,
        borderW: s.borderTopWidth,
        borderStyle: s.borderStyle,
        fontWeight: s.fontWeight,
        opacity: Number(s.opacity),
        ring: Number((s.boxShadow.match(/0px 0px 0px (\d+)px/) || [0, 0])[1]),
        fontSize: s.fontSize,
        bg: s.backgroundColor,
        text: s.color,
        border: s.borderTopColor,
      };
    }),
    cssVars: (() => {
      const probe = document.createElement('span');
      probe.style.display = 'none';
      document.documentElement.appendChild(probe);
      const rvColor = (n) => { probe.style.color = `var(${n})`; const v = getComputedStyle(probe).color; probe.style.color = ''; return v; };
      const rvBg = (n) => { probe.style.backgroundColor = `var(${n})`; const v = getComputedStyle(probe).backgroundColor; probe.style.backgroundColor = ''; return v; };
      const out = {
        accentSoft: rvBg('--accent-soft'),
        accentPrimary: rvColor('--accent-primary'),
        accentBorder: rvColor('--accent-border'),
        bgSurface: rvBg('--bg-surface'),
        borderMain: rvColor('--border-main'),
        textMain: rvColor('--text-main'),
      };
      probe.remove();
      return out;
    })(),
    toastTexts: [...document.querySelectorAll('#toast-container .toast')].map((t) => t.textContent.replace(/\s+/g, ' ').trim()),
  };
});

/** バッジ文字列から有効予約件数を取り出す */
const activeCount = (badge) => Number((badge.match(/有効予約 (\d+)/) || [])[1]);

/** JST 基準の YYYY-MM-DD (オフセット日数) */
const jstDate = (offset = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const todayJst = () => jstDate(0);
const tomorrowJst = () => jstDate(1);
const dayAfterJst = () => jstDate(2);

/** ページを開いてログインし、施設タブへ移動する */
async function setup(browser, user) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log(`  [page js error] ${e.message}`));
  page.on('dialog', (d) => d.accept());
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
  // 前ページのセッション (localStorage) を消して未ログイン状態から開始する (ページ間共有対策)
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle2' });
  await sleep(400);
  await page.type('#login-userid', user);
  await page.type('#login-password', PASS);
  await page.evaluate(() => window.handleLoginClick());
  await page.waitForSelector('#app-container:not(.hidden)', { timeout: 10000 });
  await sleep(1200);
  // ページ間で localStorage が共有されるため、このページのトークンを控え置く
  page.__token = await page.evaluate(() => localStorage.getItem('is_system_jwt_token_v251'));
  await page.evaluate(() => document.querySelector('a[data-tab="facility"]').click());
  await sleep(1600);
  return page;
}

/** マスタ追加フォームを送信する */
const addFacility = (page, name, category) => page.evaluate((n, c) => {
  document.getElementById('facility-master-add-name').value = n;
  document.getElementById('facility-master-add-category').value = c;
  document.getElementById('facility-master-add-form').requestSubmit();
}, name, category);

/** カテゴリ追加フォームを送信する (マスタ管理モーダルが閉じていれば ADMIN の「カテゴリ管理」から開く) */
const addCategory = (page, name) => page.evaluate((n) => {
  const modal = document.getElementById('facility-master-modal');
  if (modal && modal.classList.contains('hidden')) document.getElementById('facility-cat-admin-btn').click();
  document.getElementById('facility-cat-add-name').value = n;
  document.getElementById('facility-cat-add-form').requestSubmit();
}, name);

/** カテゴリタブ（チップ）を選ぶ。code='' は「すべて」 */
const clickCatChip = (page, code) => page.evaluate((c) => {
  const btn = document.querySelector(`#facility-cat-chip-row .facility-cat-chip[data-facility-category="${c}"]`);
  if (!btn) return 'NOT_FOUND';
  btn.click();
  return 'OK';
}, code);

/** カテゴリ一覧行の削除ボタンを押す (confirm は page.on('dialog') で自動承認) */
const deleteCatRow = (page, code) => page.evaluate((c) => {
  const row = document.querySelector(`#facility-cat-list .facility-cat-row[data-facility-category-code="${c}"]`);
  if (!row) return 'NOT_FOUND';
  row.querySelector('[data-action=delete-cat]').click();
  return 'CLICKED';
}, code);

/** 名前を指定してマスタ行のボタンをクリックする (行が無ければ NOT_FOUND) */
const rowAction = (page, name, action) => page.evaluate((n, a) => {
  const row = [...document.querySelectorAll('#facility-master-list .facility-master-row')]
    .find((r) => r.querySelector('[data-field=name]').value.trim() === n);
  if (!row) return 'NOT_FOUND';
  row.querySelector(`[data-action=${a}]`).click();
  return row.dataset.facilityMasterId;
}, name, action);

/** マスタ行を改名・カテゴリ変更して保存する */
const renameRow = (page, oldName, newName, category) => page.evaluate((o, n, c) => {
  const row = [...document.querySelectorAll('#facility-master-list .facility-master-row')]
    .find((r) => r.querySelector('[data-field=name]').value.trim() === o);
  if (!row) return 'NOT_FOUND';
  row.querySelector('[data-field=name]').value = n;
  row.querySelector('[data-field=category]').value = c;
  row.querySelector('[data-action=save]').click();
  return row.dataset.facilityMasterId;
}, oldName, newName, category);

/** 予約作成フォームを埋めて送信する */
const createReservation = (page, { facilityName, date, start, end, purpose }) => page.evaluate((f, d, s, e, p) => {
  const sel = document.getElementById('facility-select');
  const opt = [...sel.options].find((o) => o.textContent.trim() === f);
  if (!opt) return 'OPTION_NOT_FOUND';
  sel.value = opt.value;
  document.getElementById('facility-date-input').value = d;
  document.getElementById('facility-start-time').value = s;
  document.getElementById('facility-end-time').value = e;
  document.getElementById('facility-purpose-input').value = p;
  document.getElementById('facility-form').requestSubmit();
  return 'OK';
}, facilityName, date, start, end, purpose);

/** ミニカレンダーで表示日を選ぶ（‹ [日付読み上げ] › は職員掲示板と同一。native date input は撤廃済み）。
 *  月をまたぐ対象日は ‹ › ボタンで表示月を進めてから日付セルをクリックする */
const setFacilityDate = (page, date) => page.evaluate(async (d) => {
  const readout = document.getElementById('facility-day-current');
  const cal = document.getElementById('facility-mini-cal');
  if (cal.classList.contains('hidden')) readout.click();
  await new Promise((r) => setTimeout(r, 400));
  const targetMonth = d.slice(0, 7);   // 'YYYY-MM'
  for (let i = 0; i < 26; i++) {
    const cell = document.querySelector(`#facility-mini-cal [data-cal-date="${d}"]`);
    if (cell) { cell.click(); return 'OK'; }
    const label = document.querySelector('#facility-mini-cal .sched-month-label-btn').textContent.trim();
    const m = label.match(/(\d{4})年(\d{1,2})月/);
    const curKey = `${m[1]}-${String(Number(m[2])).padStart(2, '0')}`;
    const diff = (Number(targetMonth.slice(0, 4)) - Number(curKey.slice(0, 4))) * 12
      + (Number(targetMonth.slice(5, 7)) - Number(curKey.slice(5, 7)));
    const dir = diff > 0 ? 1 : -1;
    document.querySelector(`#facility-mini-cal [data-cal-month="${dir}"]`).click();
    await new Promise((r) => setTimeout(r, 350));
  }
  return 'MONTH_NOT_REACHED';
}, date);


/** ミニカレンダーを開いたまま表示月を 'YYYY-MM' へ合わせる（カテゴリ変更時の ● 再取得を確認する） */
const gotoCalendarMonth = (page, monthKey) => page.evaluate(async (mk) => {
  const readout = document.getElementById('facility-day-current');
  const cal = document.getElementById('facility-mini-cal');
  if (cal.classList.contains('hidden')) readout.click();
  for (let i = 0; i < 26; i++) {
    const label = (document.querySelector('#facility-mini-cal .sched-month-label-btn')?.textContent || '').trim();
    const m = label.match(/(\d{4})年(\d{1,2})月/);
    if (!m) { await new Promise((r) => setTimeout(r, 300)); continue; }
    const curKey = `${m[1]}-${String(Number(m[2])).padStart(2, '0')}`;
    if (curKey === mk) return 'OK';
    const diff = (Number(mk.slice(0, 4)) - Number(curKey.slice(0, 4))) * 12
      + (Number(mk.slice(5, 7)) - Number(curKey.slice(5, 7)));
    document.querySelector(`#facility-mini-cal [data-cal-month="${diff > 0 ? 1 : -1}"]`).click();
    await new Promise((r) => setTimeout(r, 350));
  }
  return 'MONTH_NOT_REACHED';
}, monthKey);

/** 予約を作成する (時間帯衝突で 409 なら次の時間帯を試す)。成功時は {id, slot} を返す */
const bookSlot = async (page, facilityId, title, date, slots) => {
  for (const [s, e] of slots) {
    const book = await apiFetch(page, 'POST', '/facilities/reservations',
      { facility_id: facilityId, title, target_date: date, start_time: s, end_time: e });
    if (book.status === 201) return { id: String(book.json?.reservation?.id || book.json?.id), slot: `${s}-${e}` };
  }
  return null;
};

/** ページ内で API を叩く (予約作成・キャンセルの確認用)。そのページのログイントークンを渡す */
const apiFetch = (page, method, path, body) => page.evaluate(async (tok, m, p, b) => {
  const res = await fetch(`/api${p}`, {
    method: m,
    headers: { 'Content-Type': 'application/json', Authorization: tok ? `Bearer ${tok}` : '' },
    body: b ? JSON.stringify(b) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { /* flash レスポンス等 */ }
  return { status: res.status, json };
}, page.__token, method, path, body);

/** daily-overview 応答から (施設ID → 有効予約ID) を集める */
const collectReservations = (overviewJson, facilityId) => {
  const items = Array.isArray(overviewJson) ? overviewJson
    : (overviewJson?.facilitiesOverview || overviewJson?.overview || overviewJson?.facilities || overviewJson?.data || []);
  const ids = [];
  items.forEach((f) => {
    const fid = String(f.facility?.id || f.facility?.facility_id || f.facility_id || f.id || '');
    if (facilityId && fid !== facilityId) return;
    (f.reservations || []).forEach((r) => {
      if (r.id && Number(r.is_cancelled) !== 1) ids.push(String(r.id));
    });
  });
  return ids;
};

/** 過去の実行で作成した UI 検証用施設を API で撤去する (取り消し予約込み) */
const cleanUiLeftovers = async (page) => {
  const list = await apiFetch(page, 'GET', '/facilities');
  const facilities = list.json?.facilities || list.json?.data || [];
  const prefixes = ['UI検証室', 'UI同期室', 'UI権限確認部屋'];
  const leftovers = facilities.filter((f) => prefixes.some((p) => String(f.name || f.facility_name || '').startsWith(p)));
  const removed = [];
  for (const f of leftovers) {
    const fid = String(f.id || f.facility_id);
    for (const d of [todayJst(), tomorrowJst(), dayAfterJst()]) {
      const ov = await apiFetch(page, 'GET', `/facilities/daily-overview?date=${d}`);
      for (const rid of collectReservations(ov.json, fid)) {
        await apiFetch(page, 'DELETE', `/facilities/reservations/${rid}`);
      }
    }
    const del = await apiFetch(page, 'DELETE', `/facilities/${fid}`);
    removed.push(`${f.name}:${del.status}:${(del.json && (del.json.message || del.json.error)) || ''}`);
  }
  return removed;
};

/** 過去の実行で作成した UI 検証用カテゴリを API で撤去する (ADMIN のトークンが必要) */
const cleanUiCategories = async (page) => {
  const list = await apiFetch(page, 'GET', '/facilities/categories');
  const cats = list.json?.categories || list.json?.data || [];
  const catPrefixes = [CAT_NAME, 'UI検証カテゴリ', 'Jest検証カテゴリ', 'Jest英字確認', '検証のみのカテゴリ'];
  const removed = [];
  for (const c of cats) {
    if (catPrefixes.some((p) => String(c.name || '').startsWith(p))) {
      const del = await apiFetch(page, 'DELETE', `/facilities/categories/${c.code}`);
      removed.push(`${c.code}:${del.status}`);
    }
  }
  return removed;
};

const NEW_NAME = 'UI検証室A';
const RENAMED_NAME = 'UI検証室B';
const SYNC_NAME = 'UI同期室A';
const CAT_NAME = '武道場検証カテゴリ';   // 日本語のみの名 → code は CAT_n 采番
/** 既定 10 カテゴリの表示名（カテゴリタブに出る。code は ROOM/GYM/...） */
const DEFAULT_CATEGORY_NAMES = ['教室', '体育館', 'ホール', '会議室', '工作室・ラボ', '特別教室', '屋外', '備品', '車両', 'その他'];

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new', ignoreHTTPSErrors: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors'],
});

const kyomu = await setup(browser, USER);
const teacher = await setup(browser, TEACHER);
const admin = await setup(browser, ADMIN);

// 教務部でマスタ管理モーダルを開いて基準値を測る (TEACHER はボタンもマスタ一覧を持たない)
log('kyomu-auth', { role: kyomu.__token ? 'token-captured' : 'missing', len: (kyomu.__token || '').length });
const cleanup = await cleanUiLeftovers(kyomu);
log('cleanup-leftovers', cleanup);
const catCleanup = await cleanUiCategories(admin);
log('cleanup-categories', catCleanup);
await sleep(400);
const baseTeacher = await snapshot(teacher);
await kyomu.evaluate(() => document.getElementById('facility-btn-manage').click());
await sleep(600);
await setFacilityDate(kyomu, todayJst());
await sleep(900);
const base = await snapshot(kyomu);
log('baseline-kyomu', { masterRows: base.masterRows, matrixRows: base.matrixRows, selectCount: base.selectOptions.length });

check('教務部ヘッダーに施設管理ボタンが出る', base.hasManageBtn === true, { hasManageBtn: base.hasManageBtn });
check('施設管理モーダルが開く', base.modalHidden === false, { modalHidden: base.modalHidden });
check('教務部以外 (TEACHER) に施設管理ボタンは出ない', baseTeacher.hasManageBtn === false, { hasManageBtn: baseTeacher.hasManageBtn });
check('TEACHER はマスタ一覧を持たない (モーダルも閉じたまま)', baseTeacher.masterRows === 0 && baseTeacher.modalHidden === true, { masterRows: baseTeacher.masterRows, modalHidden: baseTeacher.modalHidden });

// ---- 新規追加 ----
await addFacility(kyomu, NEW_NAME, 'GYM');
await sleep(1600);
const afterAdd = await snapshot(kyomu);
check('追加でマスタ行・タイムライン行・select が増える',
  afterAdd.masterRows === base.masterRows + 1 && afterAdd.matrixRows === base.matrixRows + 1 && afterAdd.selectOptions.includes(NEW_NAME),
  { before: base.masterRows, after: afterAdd.masterRows, matrixRows: afterAdd.matrixRows });
check('追加成功トースト', afterAdd.toastTexts.some((t) => t.includes(NEW_NAME) && t.includes('追加')), { toastTexts: afterAdd.toastTexts.slice(0, 2) });
await kyomu.screenshot({ path: `${OUT_DIR}/facility-master.png` });

// ---- 改名 ----
const renameRes = await renameRow(kyomu, NEW_NAME, RENAMED_NAME, 'ROOM');
await sleep(1600);
const afterRename = await snapshot(kyomu);
check('改名がマスタ行へ反映', renameRes !== 'NOT_FOUND' && afterRename.masterNames.includes(RENAMED_NAME) && !afterRename.masterNames.includes(NEW_NAME), { masterNames: afterRename.masterNames });
check('改名がタイムライン行と予約 select へ反映', afterRename.matrixNames.includes(RENAMED_NAME) && afterRename.selectOptions.includes(RENAMED_NAME), { matrixNames: afterRename.matrixNames, selectOptions: afterRename.selectOptions });

// ---- socket 通知 (TEACHER 側へ自動反映) ----
const socketBefore = await snapshot(teacher);
await addFacility(kyomu, SYNC_NAME, 'ROOM');
await sleep(1800);
const socketAfter = await snapshot(teacher);
check('socket 通知で TEACHER のタイムライン行と select が増える',
  socketAfter.matrixRows === socketBefore.matrixRows + 1 && socketAfter.selectOptions.includes(SYNC_NAME),
  { before: socketBefore.matrixRows, after: socketAfter.matrixRows });
check('socket 通知トースト (TEACHER)', socketAfter.toastTexts.some((t) => t.includes('施設を新規追加')), { toastTexts: socketAfter.toastTexts.slice(0, 3) });

// ---- 予約作成 → 有効予約バッジとタイムラインバンド ----
const date = tomorrowJst();
await setFacilityDate(kyomu, date);
await sleep(1200);
const bookRes = await createReservation(kyomu, { facilityName: RENAMED_NAME, date, start: '09:00', end: '10:00', purpose: 'UI検証予約' });
await sleep(1700);
const withRes = await snapshot(kyomu);
const badge = withRes.masterBadges[withRes.masterNames.indexOf(RENAMED_NAME)] || '';
check('予約作成でタイムラインにバンドと有効予約 1 件',
  bookRes === 'OK' && activeCount(badge) === 1 && withRes.matrixChips > 0,
  { bookRes, badge, matrixChips: withRes.matrixChips });

// ---- 削除ガード (有効予約が残る) ----
const blockedId = await rowAction(kyomu, RENAMED_NAME, 'delete');
await sleep(1000);
const blocked = await snapshot(kyomu);
check('有効予約が残る施設は削除できない (行は残る)',
  blockedId !== 'NOT_FOUND' && blocked.masterRows === withRes.masterRows && blocked.modalHidden === false,
  { masterRows: blocked.masterRows });
check('削除ガードのエラートースト', blocked.toastTexts.some((t) => t.includes('削除できません') && t.includes('有効な予約')), { toastTexts: blocked.toastTexts.slice(0, 3) });

// ---- 予約をキャンセル → 削除可能になる ----
const overview = await apiFetch(kyomu, 'GET', `/facilities/daily-overview?date=${date}`);
const resIds = renameRes === 'NOT_FOUND' ? [] : collectReservations(overview.json, renameRes);
const cancels = [];
for (const rid of resIds) {
  const r = await apiFetch(kyomu, 'DELETE', `/facilities/reservations/${rid}`);
  cancels.push(r.status);
}
await sleep(1300);
const afterCancel = await snapshot(kyomu);
const cancelBadge = afterCancel.masterBadges[afterCancel.masterNames.indexOf(RENAMED_NAME)] || '';
check('予約キャンセルで有効予約 0 件に戻る',
  resIds.length > 0 && cancels.every((s) => s < 400) && activeCount(cancelBadge) === 0,
  { resIds, cancels, cancelBadge });

const deleted = await rowAction(kyomu, RENAMED_NAME, 'delete');
await sleep(1600);
const afterDelete = await snapshot(kyomu);
check('予約無し施設は削除できる (マスタ・タイムライン・select から消える)',
  deleted !== 'NOT_FOUND' && afterDelete.masterRows === base.masterRows + 1
  && afterDelete.matrixRows === base.matrixRows + 1 && !afterDelete.selectOptions.includes(RENAMED_NAME),
  { masterRows: afterDelete.masterRows, matrixRows: afterDelete.matrixRows });

// ---- socket 削除通知 ----
const socketDelBefore = await snapshot(teacher);
await rowAction(kyomu, SYNC_NAME, 'delete');
await sleep(1800);
const socketDelAfter = await snapshot(teacher);
check('socket 削除通知で TEACHER の行と select が戻る',
  socketDelAfter.matrixRows === socketDelBefore.matrixRows - 1 && !socketDelAfter.selectOptions.includes(SYNC_NAME),
  { before: socketDelBefore.matrixRows, after: socketDelAfter.matrixRows });

// ---- TEACHER は API を叩けない (403) ----
const teacherStatus = await teacher.evaluate(async (tok) => {
  const res = await fetch('/api/facilities', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: tok ? `Bearer ${tok}` : '' },
    body: JSON.stringify({ name: 'UI権限確認部屋', category: 'ROOM' }),
  });
  return res.status;
}, teacher.__token);
log('teacher-POST-facilities', teacherStatus);
check('TEACHER の POST /api/facilities は 403', teacherStatus === 403, { status: teacherStatus });

// ---- 施設カテゴリタブ（全教職員が表示。追加・削除は ADMIN のみ） ----
await admin.evaluate(() => document.getElementById('facility-cat-admin-btn').click());
await sleep(700);
const adminBase = await snapshot(admin);
log('cat-baseline', {
  kyomu: base.catChips, teacher: baseTeacher.catChips, admin: adminBase.catChips,
  adminBtn: { kyomu: base.hasCatAdminBtn, teacher: baseTeacher.hasCatAdminBtn, admin: adminBase.hasCatAdminBtn },
  adminSection: adminBase.hasCatAdminSection, adminCatRows: adminBase.catRowCodes.length,
});

check('KYOMU に施設カテゴリタブが出る（先頭は「すべて」）',
  base.catChips.length >= 2 && base.catChips[0] === '' && base.catChipLabels[0].includes('すべて'),
  { chips: base.catChips, labels: base.catChipLabels.slice(0, 2) });
check('10 既定カテゴリ（教室・体育館・ホール…その他）がカテゴリタブに出る',
  base.catChips.length >= 11 && DEFAULT_CATEGORY_NAMES.every((n) => base.catChipLabels.some((l) => l.startsWith(n))),
  { chipCount: base.catChips.length, labels: base.catChipLabels });
check('TEACHER にも同一のカテゴリタブが出る（タブ閲覧は全教職員）',
  baseTeacher.catChips.length === base.catChips.length && baseTeacher.catChips[0] === '',
  { teacherChips: baseTeacher.catChips, kyomuChips: base.catChips });
check('「カテゴリ管理」ボタンは ADMIN のみに出る',
  adminBase.hasCatAdminBtn === true && base.hasCatAdminBtn === false && baseTeacher.hasCatAdminBtn === false,
  { admin: adminBase.hasCatAdminBtn, kyomu: base.hasCatAdminBtn, teacher: baseTeacher.hasCatAdminBtn });
check('ADMIN のカテゴリ管理区画（追加フォーム＋削除ボタン付き一覧）が開く',
  adminBase.hasCatAdminSection === true && adminBase.catRowCodes.length >= 10,
  { section: adminBase.hasCatAdminSection, catRows: adminBase.catRowCodes.length });

// ---- カテゴリチップの寸法・形・色分け・件数・順（UI 十条。スケジュール部署チップと同一の形）----
const selChips = base.chipCss.filter((c) => c.selected);
const unselChips = base.chipCss.filter((c) => !c.selected);
const chipShapeOk = (c) => parseFloat(c.radius) >= c.height && parseFloat(c.borderW) === 2;
const chipSelectedOk = (c, v) => c.selected === true && c.borderStyle === 'solid' && Number(c.fontWeight) === 700
  && c.ring === 2 && colorClose(c.bg, v.accentSoft) && colorClose(c.border, v.accentBorder)
  && colorClose(c.text, v.textMain);
const chipUnselectedOk = (c, v) => c.selected === false && c.borderStyle === 'solid'
  && Math.abs(c.opacity - 0.85) < 0.01 && Number(c.fontWeight) === 500
  && colorClose(c.bg, v.bgSurface) && colorClose(c.border, v.borderMain)
  && colorClose(c.text, v.textMain);
check('カテゴリチップは完全円角丸・枠 2px（radius ≧ 高さ）',
  base.chipCss.length >= 11 && base.chipCss.every(chipShapeOk),
  { sample: base.chipCss.slice(0, 2) });
check('選択チップは实心枠・太字700・accent ring 2px・bg accent-soft・枠 accent-border・文字 text-main',
  selChips.length >= 1 && selChips.every((c) => chipSelectedOk(c, base.cssVars)),
  { sel: selChips.slice(0, 1), vars: base.cssVars });
check('未選択チップは薄色(opacity 0.85)・font-weight 500・bg bg-surface・枠 border-main・文字 text-main（readability の !important で枠は实心 2px）',
  unselChips.length >= 10 && unselChips.every((c) => chipUnselectedOk(c, base.cssVars)),
  { unsel: unselChips.slice(0, 1), vars: base.cssVars });
const facRowsBase = (await apiFetch(kyomu, 'GET', '/facilities')).json?.facilities
  || (await apiFetch(kyomu, 'GET', '/facilities')).json?.data || [];
const roomCatCount = facRowsBase.filter((f) => String(f.category).toUpperCase() === 'ROOM').length;
check('チップの件数数字は API の施設数と一致（すべて = 全施設・ROOM = 教室の施設数）',
  base.catChipCounts[''] === facRowsBase.length && base.catChipCounts['ROOM'] === roomCatCount,
  { chipAll: base.catChipCounts[''], apiAll: facRowsBase.length,
    chipRoom: base.catChipCounts['ROOM'], apiRoom: roomCatCount });
check('チップ順は ADMIN 一覧（sort_order）の code 順と一致',
  base.catChips.length === adminBase.catRowCodes.length + 1
  && base.catChips.slice(1).join(',') === adminBase.catRowCodes.join(','),
  { chips: base.catChips, adminRows: adminBase.catRowCodes });

// ---- ADMIN 以外のカテゴリ API は 403 ----
const kyomuCatPost = await apiFetch(kyomu, 'POST', '/facilities/categories', { name: CAT_NAME });
log('kyomu-POST-categories', kyomuCatPost.status);
check('KYOMU の POST /api/facilities/categories は 403', kyomuCatPost.status === 403, { status: kyomuCatPost.status });
const teacherCatDelete = await apiFetch(teacher, 'DELETE', '/facilities/categories/ROOM');
log('teacher-DELETE-categories', teacherCatDelete.status);
check('TEACHER の DELETE /api/facilities/categories/:code は 403', teacherCatDelete.status === 403,
  { status: teacherCatDelete.status });

// ---- 施設が残るカテゴリは ADMIN でも削除できない ----
const guarded = await deleteCatRow(admin, 'ROOM');
await sleep(1200);
const adminAfterGuard = await snapshot(admin);
check('施設が残るカテゴリは削除できない（タブ数はそのまま）',
  guarded === 'CLICKED' && adminAfterGuard.catChips.length === adminBase.catChips.length,
  { guarded, chips: adminAfterGuard.catChips.length });
check('カテゴリ削除ガードのエラートースト',
  adminAfterGuard.toastTexts.some((t) => t.includes('削除できません') && t.includes('施設')),
  { toastTexts: adminAfterGuard.toastTexts.slice(0, 3) });

// ---- ADMIN がカテゴリを追加 → 全クライアントのタブへ即反映 (socket) ----
const catCountBase = adminBase.catChips.length;
await addCategory(admin, CAT_NAME);
await sleep(1800);
const adminAfterAdd = await snapshot(admin);
const kyomuAfterAdd = await snapshot(kyomu);
const teacherAfterAdd = await snapshot(teacher);
check('ADMIN の追加でカテゴリタブが全クライアントへ増える',
  adminAfterAdd.catChips.length === catCountBase + 1 && kyomuAfterAdd.catChips.length === catCountBase + 1
  && teacherAfterAdd.catChips.length === catCountBase + 1,
  { before: catCountBase, admin: adminAfterAdd.catChips.length, kyomu: kyomuAfterAdd.catChips.length, teacher: teacherAfterAdd.catChips.length });
const newCatCode = adminAfterAdd.catChips[adminAfterAdd.catChips.length - 1];
log('new-category', { code: newCatCode, labels: adminAfterAdd.catChipLabels.slice(-2) });
// 日本語のみの名は CAT_n へ采番される (CAT_シリーズの 1 件目 = CAT_1)
const catSeries = adminAfterAdd.catRowCodes
  .map((c) => Number((c.match(/^CAT_(\d+)$/) || [])[1]))
  .filter((n) => Number.isFinite(n));
check('code は日本語名のみから CAT_n を自動採番・削除ボタン行も増える',
  /^CAT_\d+$/.test(newCatCode) && Number(newCatCode.slice(4)) === catSeries.length
  && adminAfterAdd.catRowCodes.includes(newCatCode)
  && adminAfterAdd.catChipLabels.some((l) => l.startsWith(CAT_NAME)),
  { code: newCatCode, catSeries, labels: adminAfterAdd.catChipLabels.slice(-2) });

// ---- カテゴリタブでタイムライン行を絞り込む ----
const roomCount = kyomuAfterAdd.catChipCounts['ROOM'];
const pickRoom = await clickCatChip(kyomu, 'ROOM');
await sleep(800);
const kyomuRoom = await snapshot(kyomu);
check('カテゴリタブでタイムライン行を選択カテゴリの施設へ絞り込む',
  pickRoom === 'OK' && kyomuRoom.catChipSelected.includes('ROOM') && kyomuRoom.matrixRows === roomCount,
  { matrixRows: kyomuRoom.matrixRows, roomCount });
const roomChip = kyomuRoom.chipCss.find((c) => c.code === 'ROOM');
const allChipAfter = kyomuRoom.chipCss.find((c) => c.code === '');
check('ROOM を選んだチップは accent 系实心（ring 2px・bg accent-soft・枠 accent-border）へ変わり、「すべて」は薄色・中立枠へ戻る',
  chipSelectedOk(roomChip, kyomuRoom.cssVars) && chipUnselectedOk(allChipAfter, kyomuRoom.cssVars),
  { roomChip, allChipAfter });
await clickCatChip(kyomu, '');
await sleep(700);

// ---- ミニカレンダーの ● はカテゴリタブの絞り込みへ追従する (category 件数 API と一致) ----
const facRowsForCal = (await apiFetch(kyomu, 'GET', '/facilities')).json?.facilities
  || (await apiFetch(kyomu, 'GET', '/facilities')).json?.data || [];
const roomFac = facRowsForCal.find((f) => String(f.category).toUpperCase() === 'ROOM');
// 体育館 (GYM) は seed に施設が無いので UI 検証用の施設を作る（このブロックの終りで削除する）
const gymAdd = await apiFetch(kyomu, 'POST', '/facilities', { name: 'UI検証室C', category: 'GYM' });
const gymFac = gymAdd.json?.facility || gymAdd.json?.data || {};
check('カレンダー追従用に GYM 施設を作成（体育館は施設 0 のカテゴリ）',
  gymAdd.status === 201 && !!gymFac.id, { status: gymAdd.status, gymFacId: gymFac.id });
const calDate = todayJst();
const calMonth = calDate.slice(0, 7);
const roomBook = await bookSlot(kyomu, String(roomFac.id || roomFac.facility_id), 'UI件数ROOM', calDate,
  [['10:00', '11:00'], ['15:00', '16:00'], ['20:00', '21:00']]);
const gymBook = await bookSlot(kyomu, String(gymFac.id || gymFac.facility_id), 'UI件数GYM', calDate,
  [['11:00', '12:00'], ['16:00', '17:00'], ['21:00', '22:00']]);
check('カレンダー追従用の ROOM・GYM 予約を作成', !!roomBook && !!gymBook, { roomBook, gymBook });

// 表示日（本日）の件数を実予約へ更新してカレンダーを開く
await setFacilityDate(kyomu, calDate);
await sleep(1200);
const calAt = await gotoCalendarMonth(kyomu, calMonth);
await sleep(1300);
const snapAll = await snapshot(kyomu);
const allCounts = (await apiFetch(kyomu, 'GET', `/facilities/month-counts?date=${calDate}`)).json?.counts || {};
const dotsMatchAll = Object.entries(snapAll.calDots).every(([d, n]) => (allCounts[d] || 0) === n);
log('cal-all', { calMonth: snapAll.calMonth, dotAt: snapAll.calDots[calDate], apiAt: allCounts[calDate] });
check('ミニカレンダーの ● は「すべて」の全予約件数と一致（本日分も実件数）',
  calAt === 'OK' && snapAll.calHidden === false && dotsMatchAll
  && (snapAll.calDots[calDate] || 0) >= 2,
  { calMonth: snapAll.calMonth, dotAt: snapAll.calDots[calDate], apiAt: allCounts[calDate] });

await clickCatChip(kyomu, 'ROOM');
await sleep(1400);
const snapRoom = await snapshot(kyomu);
const roomCounts = (await apiFetch(kyomu, 'GET', `/facilities/month-counts?date=${calDate}&category=ROOM`)).json?.counts || {};
const dotsMatchRoom = Object.entries(snapRoom.calDots).every(([d, n]) => (roomCounts[d] || 0) === n);
log('cal-room', { dotAt: snapRoom.calDots[calDate], apiAt: roomCounts[calDate] });
check('ROOM 選択では ● が ROOM の予約件数へ絞り込まれる',
  dotsMatchRoom && (snapRoom.calDots[calDate] || 0) === (roomCounts[calDate] || 0)
  && snapRoom.calHidden === false && snapRoom.catChipSelected.includes('ROOM'),
  { dotAt: snapRoom.calDots[calDate], apiAt: roomCounts[calDate], selected: snapRoom.catChipSelected });

await clickCatChip(kyomu, 'GYM');
await sleep(1400);
const snapGym = await snapshot(kyomu);
const gymCounts = (await apiFetch(kyomu, 'GET', `/facilities/month-counts?date=${calDate}&category=GYM`)).json?.counts || {};
const dotsMatchGym = Object.entries(snapGym.calDots).every(([d, n]) => (gymCounts[d] || 0) === n);
log('cal-gym', { dotAt: snapGym.calDots[calDate], apiAt: gymCounts[calDate] });
check('GYM 選択では ● が GYM の予約件数へ絞り込まれる（ROOM の分は消える）',
  dotsMatchGym && (snapGym.calDots[calDate] || 0) === (gymCounts[calDate] || 0),
  { dotAt: snapGym.calDots[calDate], apiAt: gymCounts[calDate] });

// 後片付け (予約と GYM 検証施設を消して ● が基準件数へ戻る。新カテゴリはキャッシュされていないので実件数で再取得される)
for (const b of [roomBook, gymBook]) {
  if (b) await apiFetch(kyomu, 'DELETE', `/facilities/reservations/${b.id}`);
}
await apiFetch(kyomu, 'DELETE', `/facilities/${gymFac.id}`);
await setFacilityDate(kyomu, calDate);
await sleep(1200);
await gotoCalendarMonth(kyomu, calMonth);
await clickCatChip(kyomu, 'VEHICLE');
await sleep(1400);
const snapAfterDel = await snapshot(kyomu);
const vehCounts = (await apiFetch(kyomu, 'GET', `/facilities/month-counts?date=${calDate}&category=VEHICLE`)).json?.counts || {};
const dotsMatchVeh = Object.entries(snapAfterDel.calDots).every(([d, n]) => (vehCounts[d] || 0) === n);
log('cal-after-del', { dotAt: snapAfterDel.calDots[calDate], vehApiAt: vehCounts[calDate], allApiAt: allCounts[calDate] });
check('予約削除後の ● は基準件数へ戻る（VEHICLE の件数は実件数と一致し、UI 予約は残らない）',
  dotsMatchVeh && !Object.keys(snapAfterDel.calDots).some((d) => snapAfterDel.calDots[d] > (vehCounts[d] || 0))
  && !vehCounts[calDate],
  { dotAt: snapAfterDel.calDots[calDate], vehApiAt: vehCounts[calDate] });

// チップ選択は「すべて」へ戻して以降のチェックの基準状態を守る
await clickCatChip(kyomu, '');
await sleep(600);

// ---- 空カテゴリは削除でき、タブは全クライアントで基準数へ戻る ----
const delNew = await deleteCatRow(admin, newCatCode);
await sleep(1800);
const adminAfterDel = await snapshot(admin);
const kyomuAfterDel = await snapshot(kyomu);
const teacherAfterDel = await snapshot(teacher);
check('空カテゴリは削除でき、タブは全クライアントで基準数へ戻る',
  delNew === 'CLICKED' && adminAfterDel.catChips.length === catCountBase
  && kyomuAfterDel.catChips.length === catCountBase && teacherAfterDel.catChips.length === catCountBase,
  { before: catCountBase, admin: adminAfterDel.catChips.length, kyomu: kyomuAfterDel.catChips.length, teacher: teacherAfterDel.catChips.length });

await admin.screenshot({ path: `${OUT_DIR}/facility-master-admin.png` });
await teacher.screenshot({ path: `${OUT_DIR}/facility-master-teacher.png` });

const finalBase = await snapshot(kyomu);
check('テスト後にマスタ・タイムラインは基準数へ戻る',
  finalBase.masterRows === base.masterRows && finalBase.matrixRows === base.matrixRows,
  { masterRows: finalBase.masterRows, matrixRows: finalBase.matrixRows });

await browser.close();
console.log(`\n${failures.length === 0 ? 'ALL PASSED' : `${failures.length} FAILURES`}`);
process.exit(failures.length === 0 ? 0 : 1);
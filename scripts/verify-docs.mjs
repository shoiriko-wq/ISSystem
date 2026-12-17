/**
 * 実装とドキュメントの矛盾を検出する検証ゲート（AGENTS.md 第12条）
 * 実行: node scripts/verify-docs.mjs  （順序の最后。server が起動済みで health を実測する）
 *
 * 検査項目:
 *  1. README に番号付き契約項目（UI十条＋禁则）があり、機能制約の意味が揃う
 *     （AGENTS.md との文言一致は検査しない — AGENTS.md は README を参照する）
 *  2. AGENTS.md は README を参照し、検証階層・Jest直列・共有DB衝突・CA・Git衛生を書く
 *  3. package.json: pretest（init-db + seed）, npm test と test:one の --runInBand（直列）,
 *     api:check, db:drop-general-chat, npm script に NODE_EXTRA_CA_CERTS を埋め込まない,
 *     puppeteer を使う scripts/test-*.mjs が test:ui:all に漏れなく含まれる
 *  4. サイドバーの現実（収納67.25px・せり出し16.3rem・main の余白常時確保・is-focus）が
 *     CSS・JS・README で一致する（AGENTS.md は寸法を書かない）
 *  5. API スモークが src/routes/index.js の全トップレベルAPIセグメントを叩く + health 実測
 *  6. 仕様書に必須節（既知の課題・意図された非実装・改訂履歴・検証の実行順序）がある
 *  7. general チャット参照の完全除去（migrate*.js の注释は許す）
 *  8. CHANGELOG がある + 検証用一時成果物を Git が追跡していない
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import './no-proxy.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Git の追跡状態を読む（失敗時は空文字 = 検査対象外）
const execGit = (args) => {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
};

// 文字コード自動認識: UTF-8 で失敗すれば Shift-JIS で読む（README・AGENTS.md・仕様書は Windows 日本語）
const sjis = new TextDecoder('shift_jis');
const read = (p) => {
  const buf = fs.readFileSync(path.join(ROOT, p));
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  try {
    return utf8.decode(buf);
  } catch {
    return sjis.decode(buf);
  }
};

const results = [];
const record = (name, pass, detail = '') => results.push({ name, pass, detail });

// --- 1. README: UI十条の存在（正典）と機能制約の意味 ---
// 文書の文言一致（AGENTS.md との書き写し）は検査しない。AGENTS.md は README を参照する。
const readme = read('README.md');
const uiTenSection = readme.split(/\r?\n/).filter((l) => /^\d+\.\s/.test(l.trim()));
record('README に番号付き契約項目が10以上（UI十条＋禁则）', uiTenSection.length >= 10, `項目数=${uiTenSection.length}`);

// README が正典として守る意味（機能制約）: 文書の文言一致ではなく、実在する約束を検査する
const prohibitions = [
  ['テストの削除・スキップ禁止', /テストの削除.*禁止/],
  ['UIテストは px 実測', /px で実測/],
  ['CA環境変数を npm script に埋め込まない', /NODE_EXTRA_CA_CERTS.*埋め込まない/],
  ['DB破壊禁止（テスト失敗時にテーブル・レコードを消すな）', /レコードを消せ.*禁止|DB破壊/],
  ['general チャットは全廃（テスト・fixture にも残さない）', /general は全廃/],
  ['チャットは発言者以外が読み書き（server 側で members 検証）', /発言者以外/],
  ['メールはメールボックスのみ', /メールボックス/],
  ['追加の権限なし（教務と校長のみ）', /追加の権限.*禁止/],
  ['検証の階層（開発中は該当スイート・コミット前は全ゲート）', /検証の階層/],
  ['サーバーを再起動しないで UI テストを走らせない', /サーバーを再起動/],
];
prohibitions.forEach(([n, re]) => record(`README 禁则: ${n}`, re.test(readme)));

// --- 2. AGENTS.md: README を参照し、検証階層の要点を書く ---
const agents = read('AGENTS.md');
record('AGENTS.md は UI十条の正典を README に置いている', /README.*UI十条|UI十条.*README/.test(agents));
record('AGENTS.md に検証階層（開発中・全ゲート）', /開発中/.test(agents) && /全ゲート/.test(agents));
record('AGENTS.md に Jest 直列（--runInBand）と共有DB衝突の警告', /--runInBand/.test(agents) && /衝突/.test(agents));
record('AGENTS.md に CA を npm script に埋め込まない', /NODE_EXTRA_CA_CERTS.*埋め込まない/.test(agents));
record('AGENTS.md に検証用一時成果物をコミットしない', /\.gitignore/.test(agents));

// --- 3. package.json ---
const pkg = JSON.parse(read('package.json'));
const scripts = pkg.scripts || {};
const joined = Object.values(scripts).join(' && ');
record('pretest が init-db + seed を実行', /init-db/.test(scripts.pretest || '') && /seed/.test(scripts.pretest || ''));
record('npm test は --runInBand（Jest を1プロセス直列）', /--runInBand/.test(scripts.test || ''));
record('api:check（api-smoke-test.js）', /api-smoke-test/.test(scripts['api:check'] || ''));
record('db:drop-general-chat（第11条）', /drop-general/.test(scripts['db:drop-general-chat'] || ''));
record('test:one（開発中の単スイート・--runInBand）', /--runInBand/.test(scripts['test:one'] || ''));
record('npm script に NODE_EXTRA_CA_CERTS を埋め込まない', !/NODE_EXTRA_CA_CERTS/.test(joined));

// puppeteer を使う scripts/test-*.mjs が test:ui:all に漏れなく含まれる
const uiFiles = fs
  .readdirSync(path.join(ROOT, 'scripts'))
  .filter((f) => /^test-.*\.mjs$/.test(f) && read(path.join('scripts', f)).includes('puppeteer-core'));
const allScript = scripts['test:ui:all'] || '';
uiFiles.forEach((f) => {
  const keys = Object.keys(scripts).filter((k) => new RegExp('scripts[/\\\\]' + f).test(scripts[k]));
  const wired = keys.length > 0 && keys.some((k) => allScript.includes('npm run ' + k));
  record(`test:ui:all に ${f}`, wired, keys.length ? keys.join(',') : 'npm script 未登録');
});

// --- 4. サイドバーの現実（AGENTS.md 第8条）: CSS・JS と README・AGENTS.md の一致 ---
const layouts = read('public/css/layouts.css');
const mainJs = read('public/js/main.js');
// 寸法はテーマ設定のサイズ係数（--size-scale）で伸縮する（標準は係数1＝UI十条の実測値）
record('CSS 収納幅 calc(67.25px * var(--size-scale, 1)) !important',
  /width:\s*calc\(67\.25px\s*\*\s*var\(--size-scale,\s*1\)\)\s*!important/.test(layouts));
record('CSS main 余白 calc(67.25px * var(--size-scale, 1) + 1.5rem) !important',
  /padding-left:\s*calc\(67\.25px\s*\*\s*var\(--size-scale,\s*1\)\s*\+\s*1\.5rem\)\s*!important/.test(layouts));
record('CSS せり出し calc(16.3rem + 1.5rem)（広幅の main 追従・左右均等）', /padding-left:\s*calc\(16\.3rem\s*\+\s*1\.5rem\)\s*!important/.test(layouts));
record('CSS #app-body は position: relative（オーバーレイ）', /#app-body\s*\{[^}]*position:\s*relative/s.test(layouts));
record('CSS は :hover と is-hover/is-focus を併用', /:hover/.test(layouts) && /is-hover/.test(layouts) && /is-focus/.test(layouts));
record('JS は is-hover と is-focus を管理', /is-hover/.test(mainJs) && /is-focus/.test(mainJs));
record('README のサイドバー記述は現実（67.25px・16.3rem）', readme.includes('67.25px') && readme.includes('16.3rem'));
// AGENTS.md は寸法を書かない（正典は README と layouts.css）

// --- 5. API スモークの網羅 + health 実測 ---
const routes = read('src/routes/index.js');
const segments = new Set();
const segRe = /router\.(get|post|put|delete|patch)\(\s*'\/([^/'"]+)/g;
let m;
while ((m = segRe.exec(routes))) segments.add(m[2]);
const smoke = read('scripts/api-smoke-test.js');
segments.forEach((seg) => record(`API スモーク被覆 /api/${seg}`, new RegExp('/' + seg + '(?![A-Za-z0-9-])').test(smoke)));

// TLS セッションキャッシュ無効化（Node24+プライベートCAの握手不良対策 — scripts/tls-compat.mjs）
import { disableTlsSessionCache } from './tls-compat.mjs';
disableTlsSessionCache();

const ca = fs.readFileSync(path.join(ROOT, 'certs', 'issystem-ca.crt'));
const health = await new Promise((resolve) => {
  const req = https.request({ host: '127.0.0.1', port: 3443, path: '/api/health', method: 'GET', ca: [ca], timeout: 4000 }, (res) => resolve(res.statusCode));
  req.on('error', (e) => resolve('ERR ' + (e.code || e.message)));
  req.end();
});
record('health 実測（server 起動済み・200）', health === 200, String(health));
// --- 5b. 天気の地域設定（.env/config → サーバー → UI。東京ハードコード禁止）と文書の件数実測 ---
const weatherService = read('src/services/news.service.js');
const weatherController = read('src/controllers/news.controller.js');
const cronJobs = read('src/utils/cron.jobs.js');
const dashModule = read('public/js/modules/dashboard.module.js');
const envBootstrap = read('src/utils/env-bootstrap.js');
const envExample = read('.env.example');
const envAdvExample = read('.env.advanced.example');
const weatherTest = read('test/weather-location.test.js');
const weatherUi = read('scripts/test-weather-location.mjs');

const weatherKeys = ['WEATHER_LAT', 'WEATHER_LON', 'WEATHER_AREA_CODE', 'WEATHER_LOCATION_NAME', 'WEATHER_WARNING_OFFICE', 'WEATHER_REGION_NAME'];
const keyCount = (t) => weatherKeys.filter((k) => t.includes(k)).length;
record('env-bootstrap の weather キー6（テンプレは東京値のプレースホルダー）', keyCount(envBootstrap) === 6 && envBootstrap.includes('WEATHER_AREA_CODE=130000'), `キー数=${keyCount(envBootstrap)}`);
record('.env テンプレ2種の weather キー6', keyCount(envExample) === 6 && keyCount(envAdvExample) === 6, `${keyCount(envExample)}+${keyCount(envAdvExample)}`);
record('config weather の6項目', ['lat:', 'lon:', 'areaCode:', 'locationName:', 'warningOffice:', 'regionName:'].every((k) => read('config/default.js').includes(k)));
const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
record('news.service は WEATHER 6項目を読み、130000 と東京固定文言なし', ['WEATHER.locationName', 'WEATHER.warningOffice', 'WEATHER.regionName', 'WEATHER.lat', 'WEATHER.lon', 'WEATHER.areaCode'].every((k) => weatherService.includes(k)) && !weatherService.includes('130000') && !stripComments(weatherService).includes('東京'), `キー実在と 130000/東京 0`);
record('news.controller は locationCode を5〜6桁で検証し degraded を載せ、130000/東京なし', weatherController.includes('/^\\d{5,6}$/') && weatherController.includes('degraded: true') && weatherController.includes('config.weather.areaCode') && !weatherController.includes('130000') && !stripComments(weatherController).includes('東京'));
record('cron は設定地域だけ更新（defaultLocationCode・毎時0分0秒・東京なし）', cronJobs.includes('newsService.defaultLocationCode()') && cronJobs.includes("'0 0 * * * *'") && !cronJobs.includes('130000') && !stripComments(cronJobs).includes('東京'));
const weatherIds = ['weather-forecast-heading', 'warning-location-heading', 'jma-forecast-link', 'jma-forecast-label', 'jma-radar-link', 'weather-widget-btn', 'weather-widget'];
const uiHtml = read('public/index.html');
record('ダッシュボードUI は応答値でラベルを作り7要素が実在、静的HTML に東京値なし', weatherIds.every((id) => uiHtml.includes(`id="${id}"`) && stripComments(dashModule).includes(`'${id}'`)) && !stripComments(dashModule).includes('東京') && !uiHtml.includes('130000') && !uiHtml.includes('東京都') && !uiHtml.includes('東京地域') && !uiHtml.includes('35.68') && !uiHtml.includes('139.69'));
record('天気テスト12項目とUIテスト7項目（削除・スキップなし）', (weatherTest.match(/^\s*test\(/gm) || []).length === 12 && (weatherUi.match(/^\s*check\(/gm) || []).length === 7, `Jest=${(weatherTest.match(/^\s*test\(/gm) || []).length} UI=${(weatherUi.match(/^\s*check\(/gm) || []).length}`);
record('README 天気の .env キーとUI検証の記述', weatherKeys.every((k) => readme.includes(k)) && readme.includes('test:ui:weather') && readme.includes('test/weather-location.test.js'));
const specText = read('ISSystem仕様書.md');
record('仕様書 天気の地域設定（6項目・degraded・UI表示）', weatherKeys.every((k) => specText.includes(k)) && specText.includes('degraded') && specText.includes('test:ui:weather'));

// README と package.json の件数はコード・スクリプト実測値と一致する
const suiteFiles = [];
const walkTest = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkTest(p);
    else if (e.name.endsWith('.test.js')) suiteFiles.push(p);
  }
};
walkTest(path.join(ROOT, 'test'));
const testRe = new RegExp('^\\s*(test|it)(\\.[A-Za-z]+)*\\(', 'gm');
const testDefs = suiteFiles.reduce((n, f) => n + (fs.readFileSync(f, 'utf8').match(testRe) || []).length, 0);
// v3.2.2追加21: test:ui:all の先頭に `npm run build:css`（ビルド手順＝UIスクリプトではない）が入ったため、
// スクリプト数は `npm run test:ui:` の出現数だけ数える（従来は `npm run ` 全数で build:css を誤計上していた）
const uiCount = (allScript.match(/npm run test:ui:/g) || []).length;
record(`README のスイート数一致（実測 ${suiteFiles.length}スイート）`, readme.includes(`${suiteFiles.length}スイート`));
record(`README のテスト数一致（実測 ${testDefs}テスト）`, readme.includes(`${testDefs}テスト`));
record(`README の UI スクリプト数一致（実測 ${uiCount}スクリプト）`, readme.includes(`${uiCount}スクリプト`));
record(`仕様書の UI スクリプト数一致（実測 ${uiCount}スクリプト）`, specText.includes(`${uiCount}スクリプト`));


// --- 6. 仕様書の必須節 ---
const spec = read('ISSystem仕様書.md');
record('仕様書: 既知の課題', /既知の課題/.test(spec));
record('仕様書: 意図された非実装', /意図された非実装/.test(spec));
record('仕様書: 改訂履歴', /改訂履歴/.test(spec));
record('仕様書: 検証の実行順序と制約', /テスト実行の順序と制約/.test(spec));

// --- 7. general チャット参照の完全除去（migrate*.js の注释は許す） ---
const generalHits = [];
const walk = (dir) => {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return;
  for (const e of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) {
      walk(rel);
      continue;
    }
    if (!/\.(js|mjs)$/.test(e.name) || /^migrate/.test(e.name)) continue;
    if (path.join(dir, e.name).split(path.sep).join('/') === 'scripts/verify-docs.mjs') continue; // ゲート自身の検査語を除外
    const content = read(rel);
    content.split(/\r?\n/g).forEach((line, i) => {
      if (/chat\/channels\/general|'general'|"general"|`general`/.test(line)) {
        generalHits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 110)}`);
      }
    });
  }
};
walk('public/js');
walk('src');
walk('scripts');
record('general チャット参照の完全除去', generalHits.length === 0, generalHits.slice(0, 20).join(' | '));

// --- 8. CHANGELOG と Git 追跡の衛生（AGENTS.md 第10条） ---
record('CHANGELOG.md がある', fs.existsSync(path.join(ROOT, 'CHANGELOG.md')));

// 検証用一時成果物が Git に追跡されていないこと（data/・ui*.txt・nohup.out 等）
const tracked = execGit(['ls-files']);
const junk = tracked.split(/\r?\n/).filter((f) => {
  const p = f.split(path.sep).join('/');
  if (p.startsWith('data/') || p === 'nohup.out') return true;
  const base = p.split('/').pop();
  return /^(ui|t|vd|api|mail-|smoke|npmtest|test_out).*\.txt$/.test(base)
    || ['prompt.txt', 'health.json', 'audit-resolve.json'].includes(base)
    || /\.tmp$/.test(base) || base === 'tmp-probe.mjs';
});
record('検証用一時成果物を Git が追跡していない', junk.length === 0, junk.slice(0, 15).join(' | '));

// --- 9. 簡易承認カードの処理済み（一覧からの個人dismissal。v3.2.1追加16・2026-11-30） ---
// 処理済みは自分用の個人マーク＝カード本体・回答・専用チャットを消さない（非破壊）。socket は本人ルームのみ（全体 io.emit なし）
const uiRows = readme.split(/\r?\n/);
const cardsUiRow = uiRows.find((l) => l.includes('test:ui:cards')) || '';
const socketUiRow = uiRows.find((l) => l.includes('test:ui:card-socket')) || '';
const apiCardsRow = uiRows.find((l) => l.includes('/api/approvals/cards') && l.includes('simplecard.controller.js')) || '';

record('README cards 実測値+処理済み条（1,259行・79項目・回答CSVダウンロード4項目・DISMISSED・#card-dismiss-btn・broadcastPrivate・include_dismissed・badge-needresp/badge-done）',
  cardsUiRow.includes('1,259行') && cardsUiRow.includes('79項目') && cardsUiRow.includes('回答CSVダウンロード4項目') && cardsUiRow.includes('処理済み') &&
  cardsUiRow.includes('DISMISSED') && cardsUiRow.includes('#card-dismiss-btn') && cardsUiRow.includes('broadcastPrivate') &&
  cardsUiRow.includes('include_dismissed') &&
  cardsUiRow.includes('badge-needresp') && cardsUiRow.includes('badge-done') &&
  cardsUiRow.includes('#cards-list .border.border-info') && cardsUiRow.includes('#cards-list .border.border-main'));

// --- 9b. チャット承認カード固定バナー（#chat-card-banner。v3.2.2追加25・2026-12-13） ---
// card_id を持つ専用部屋だけヘッダー直下に出す静的バナー（chat.module.js の renderCardBanner が hidden を付け外し、
// cards.module.js が chat:card-banner-open-detail で詳細モーダルを開く。行高を変えない flex-shrink:0 帯）
const chatModuleText = read('public/js/modules/chat.module.js');
const cardsModuleText = read('public/js/modules/cards.module.js');
const compCssText = read('public/css/components.css');
record('README/仕様書にチャット承認カード固定バナー（#chat-card-banner）の記述がある（追加25）',
  readme.includes('#chat-card-banner') && specText.includes('#chat-card-banner'));
record('バナー配線: chat.module.js の renderCardBanner/resetCardBanner・cards.module.js の chat:card-banner-open-detail・components.css の .chat-card-banner rule',
  chatModuleText.includes('renderCardBanner') && chatModuleText.includes('resetCardBanner') &&
  cardsModuleText.includes('chat:card-banner-open-detail') && compCssText.includes('.chat-card-banner'));

record('README card-socket 実測値+処理済み条（318行・16項目・card:dismissed・user:<id> のみ）',
  socketUiRow.includes('318行') && socketUiRow.includes('16項目') && socketUiRow.includes('card:dismissed') &&
  socketUiRow.includes('user:<id>'));

record('README APIカード 処理済み条（simple_card_dismissals・/dismiss・include_dismissed・非破壊）',
  apiCardsRow.includes('simple_card_dismissals') && apiCardsRow.includes('/dismiss') &&
  apiCardsRow.includes('include_dismissed') && apiCardsRow.includes('非破壊'));

record('仕様書 処理済み条（simple_card_dismissals・処理済み・card:dismissed・broadcastPrivate・UNIQUE (card_id, user_id)・v3.2.1追加16）',
  spec.includes('simple_card_dismissals') && spec.includes('処理済み（一覧からの個人dismissal）') &&
  spec.includes('card:dismissed') && spec.includes('broadcastPrivate') &&
  spec.includes('UNIQUE (card_id, user_id)') && spec.includes('v3.2.1追加16'));

const changelogText = read('CHANGELOG.md');
record('CHANGELOG 処理済み条（2026-11-30・処理済み・simple_card_dismissals・card:dismissed・broadcastPrivate・include_dismissed）',
  changelogText.includes('2026-11-30') && changelogText.includes('処理済み') && changelogText.includes('simple_card_dismissals') &&
  changelogText.includes('card:dismissed') && changelogText.includes('broadcastPrivate') &&
  changelogText.includes('include_dismissed'));

record('コードの処理済み実在（simple_card_dismissals・POST/DELETE /dismiss・broadcastPrivate・DISMISSED フィルタ）',
  fs.readFileSync(path.join(ROOT, 'db/schema.sql'), 'utf8').includes('simple_card_dismissals') &&
  fs.readFileSync(path.join(ROOT, 'src/routes/index.js'), 'utf8').includes('/approvals/cards/:id/dismiss') &&
  fs.readFileSync(path.join(ROOT, 'src/controllers/simplecard.controller.js'), 'utf8').includes('broadcastPrivate') &&
  fs.readFileSync(path.join(ROOT, 'public/js/modules/cards.module.js'), 'utf8').includes('data-card-filter="DISMISSED"'));

// --- 10. 施設カテゴリタブ（chips）の実装と文档の一致（2026-12-04） ---
// chips は日程バーの1行下、件数はカテゴリの施設数、ミニカレンダーの ● は選択カテゴリの予約件数へ絞る。
const routesSrc = read('src/routes/index.js');
const idxMonth = routesSrc.indexOf("'/facilities/month-counts'");
const idxFidRes = routesSrc.indexOf("'/facilities/:facilityId/reservations'");
const idxOrder = routesSrc.indexOf("'/facilities/order'");
const idxFid = routesSrc.indexOf("'/facilities/:facilityId'");
record('施設: routes の登録順と権限（month-counts と order は :facilityId より前、categories POST/DELETE は requireAdminRole）',
  idxMonth >= 0 && idxFidRes >= 0 && idxMonth < idxFidRes && idxOrder >= 0 && idxFid >= 0 && idxOrder < idxFid &&
  routesSrc.includes("router.get('/facilities/categories', authenticateToken") &&
  routesSrc.includes("router.post('/facilities/categories', authenticateToken, requireAdminRole") &&
  routesSrc.includes("router.delete('/facilities/categories/:code', authenticateToken, requireAdminRole"));

const schemaSrc = read('db/schema.sql');
const catCodes = ['ROOM', 'GYM', 'HALL', 'MEETING', 'LAB', 'SPECIAL', 'OUTDOOR', 'EQUIPMENT', 'VEHICLE', 'OTHER'];
record('施設: schema の facility_categories（code/name UNIQUE・lower(code)・sort index・既定10件）',
  schemaSrc.includes('CREATE TABLE IF NOT EXISTS facility_categories') &&
  schemaSrc.includes('uniq_facility_category_code') && schemaSrc.includes('idx_facility_categories_sort') &&
  catCodes.every((c) => schemaSrc.includes(`('${c}',`)));

const facilityUi = read('public/js/modules/facility.module.js');
const calendarUi = read('public/js/modules/facility-calendar.js');
record('施設: UI の chips・ADMIN 区画・カテゴリ件数パラメータ（facility-cat-chip-row・facility-cat-admin-btn・params.category）',
  facilityUi.includes('facility-cat-chip-row') && facilityUi.includes('facility-cat-chip') &&
  facilityUi.includes('facility-cat-admin-btn') && facilityUi.includes('facility-cat-add-form') &&
  facilityUi.includes('renderCategoryChips') && calendarUi.includes('params.category = catCode()'));

const facilityChipRow = uiRows.find((l) => l.includes('#facility-cat-chip-row')) || '';
record('README chips 実測値条（11個・9999px・高39/36px・枠2px実線・700/500・opacity0.85・font-size14.35px・categoryChipHtml L183-193・件数数字なし）',
  facilityChipRow.includes('11個') && facilityChipRow.includes('9999px') && facilityChipRow.includes('39px') &&
  facilityChipRow.includes('36px') && facilityChipRow.includes('2px 実線') && facilityChipRow.includes('700') &&
  facilityChipRow.includes('500') && facilityChipRow.includes('0.85') && facilityChipRow.includes('14.35px') &&
  facilityChipRow.includes('`categoryChipHtml` L183-193') && facilityChipRow.includes('件数数字は表示しない'));

const facilityGateRow = uiRows.find((l) => l.includes('test:ui:facility') && l.includes('全ゲート実測')) || '';
record('README 全ゲート条（test:ui:facility 687行・43項目 ALL PASSED・CHECK 7項目 OK・1,172行・341テスト）',
  facilityGateRow.includes('687行') && facilityGateRow.includes('43項目 ALL PASSED') &&
  facilityGateRow.includes('`CHECK` 7項目 OK') && facilityGateRow.includes('1,172行') &&
  facilityGateRow.includes('341テスト'));

const facilityTestRow = uiRows.find((l) => l.startsWith('| `test/facility.test.js`')) || '';
record('README facility テスト条（32項目 ALL PASS・/api/facilities/categories・CAT_n 採番）',
  facilityTestRow.includes('32項目 ALL PASS') && facilityTestRow.includes('CAT_n') &&
  facilityTestRow.includes('/api/facilities/categories'));

record('仕様書 chips・絞り込み・DB・API（visibleFacilities・markDayCount・193インデックス・L190/L195・32項目・43項目）',
  spec.includes('visibleFacilities()') && spec.includes('markDayCount()') &&
  spec.includes('params.category') && spec.includes('catCode()') && spec.includes('193インデックス') &&
  spec.includes('`src/routes/index.js` L190') && spec.includes('L176') && spec.includes('L186') &&
  spec.includes('32項目 ALL PASS') && spec.includes('43項目 ALL PASSED') &&
  spec.includes('adminCatRows 10'));

const humanChecks = read('human-checks.md');
record('human-checks 第7節（施設カテゴリ追加・削除・socket facility:master_changed・CAT_n 採番・施設残409）',
  humanChecks.includes('第7節') && humanChecks.includes('facility:master_changed') &&
  humanChecks.includes('CAT_') && humanChecks.includes('409') &&
  humanChecks.includes('facility-cat-admin-btn'));

// --- 11. テーマ設定のサイズ（html root font-size のプリセットと px 锚の係数。2026-12-05） ---
// サイズは html の font-size（rem の基準）で全寸法が伸縮し、px 直書きの锚は --size-scale で同じ係数で動く。
const readabilityCss = read('public/css/readability.css');
const componentsCss = read('public/css/components.css');
const configJs = read('public/js/config.js');
const stateJs = read('public/js/state.js');
const themeJs = read('public/js/theme.js');
const sizeTest = read('scripts/test-ui-theme-size.mjs');

const sizeClassLines = [
  'html.ui-size-compact  { font-size: 15.75px; --size-scale: 0.9; }',
  'html.ui-size-standard { font-size: 17.5px;  --size-scale: 1; }',
  'html.ui-size-large    { font-size: 19.6px;  --size-scale: 1.12; }',
  'html.ui-size-xl       { font-size: 21px;    --size-scale: 1.2; }',
];
record('readability §1 のサイズクラス4（15.75/17.5/19.6/21px と --size-scale 0.9/1/1.12/1.2）',
  sizeClassLines.every((s) => readabilityCss.includes(s)), sizeClassLines.filter((s) => readabilityCss.includes(s)).length + '/4');

record('px 锚は calc(px * var(--size-scale, 1))（共有リンク見出し 17.5px・未読メール行 74px・未読マーカ 14px・収納時バッヂ 8.2px）',
  readabilityCss.includes('font-size: calc(17.5px * var(--size-scale, 1)) !important;') &&
  componentsCss.includes('height: calc(74px * var(--size-scale, 1));') &&
  componentsCss.includes('font-size: calc(14px * var(--size-scale, 1))') &&
  layouts.includes('font-size: calc(8.2px * var(--size-scale, 1)) !important;'));

record('config の既定サイズ standard と STORAGE_KEYS.SIZE_PREF（is_system_size_preference_v1）',
  configJs.includes("DEFAULT_SIZE: 'standard'") && configJs.includes("SIZE_PREF: 'is_system_size_preference_v1'"));

record('state.js の setSizeState（SIZE_PREF へ保存）と currentSize、theme.js の applySize（読み込み時に適用）',
  stateJs.includes('export function setSizeState(sizeId)') && stateJs.includes('currentSize: storedSize') &&
  themeJs.includes('export function applySize(sizeId)') && themeJs.includes('applySize(state.currentSize)'));

const sizePresets = [['compact', '15.75', '0.9'], ['standard', '17.5', '1'], ['large', '19.6', '1.12'], ['xl', '21', '1.2']];
record('SIZE_PRESETS 4件（compact 15.75/0.9・standard 17.5/1・large 19.6/1.12・xl 21/1.2）',
  sizePresets.every(([id, px, sc]) => themeJs.includes(`id: '${id}'`) && themeJs.includes(`px: ${px}`) && themeJs.includes(`scale: ${sc}`)));

record('index.html のテーマ設定モーダル（サイズ grid が配色 grid より前・タイトルはテーマ設定）',
  uiHtml.includes('id="size-modal-grid"') && uiHtml.includes('id="theme-modal-grid"') &&
  uiHtml.indexOf('id="size-modal-grid"') < uiHtml.indexOf('id="theme-modal-grid"') && uiHtml.includes('テーマ設定'));

const sizeChecks = (sizeTest.match(/^\s*check\(/gm) || []).length;
const sizeLines = sizeTest.split(/\r?\n/).length;
record('サイズテスト25項目と412行（wc 411行・split 412、削除・スキップなし）', sizeChecks === 25 && sizeLines === 412, `check=${sizeChecks} 行数=${sizeLines}`);

record(`README と仕様書のサイズ記述（is_system_size_preference_v1・test:ui:theme-size・${uiCount}スクリプト）`,
  readme.includes('is_system_size_preference_v1') && readme.includes('test:ui:theme-size') &&
  readme.includes(`${uiCount}スクリプト`) && specText.includes('is_system_size_preference_v1') &&
  specText.includes('test:ui:theme-size') && specText.includes(`${uiCount}スクリプト`));

record('CHANGELOG のサイズ条（テーマ設定・is_system_size_preference_v1・25項目）',
  changelogText.includes('テーマ設定') && changelogText.includes('is_system_size_preference_v1') &&
  changelogText.includes('25項目'));

const mailTest = fs.readFileSync('scripts/test-mail-setup.mjs', 'utf8');
const columnsTest = fs.readFileSync('scripts/test-exam-basic-columns.mjs', 'utf8');
const fxTest = fs.readFileSync('scripts/test-dash-fx.mjs', 'utf8');

record('施設タイムライン名称列の局所锚（`#view-facility .facility-name-cell` width min(10rem,100%) !important と内側 min-width:880px）',
  componentsCss.includes('width: min(10rem, 100%) !important') &&
  componentsCss.includes('#view-facility .timeline-scroll-container > div') &&
  componentsCss.includes('min-width: 880px'));

record('README と仕様書の局所锚記述（components.css L1850/L1853・標準で名称列 175px）',
  readme.includes('L1850') && readme.includes('L1853') && readme.includes('175px') &&
  specText.includes('L1850') && specText.includes('L1853') && specText.includes('175px'));

record('メール受信ボタンのIMAP失敗トーストは polling（固定 sleep 2.5秒ではない）',
  mailTest.includes("t.includes('受信できませんでした')") && mailTest.includes('for (let i = 0; i < 40'));

record('考査基本チップクリックは clicked 条件（中央→角の elementFromPoint 確認・クリックと Shift 範囲選択で clickedA/clickedB を期待値へ込む）',
  columnsTest.includes('onA && clickedA') && columnsTest.includes('rangeOn && clickedB') &&
  columnsTest.includes('elementFromPoint(p.x, p.y)') &&
  columnsTest.includes('hit?.dataset?.cc === cid'));

record('労いカード粒子枠の最小高さ锚（`components.css` L2017・`--size-scale` 追従の局所 rule・UI条第9条）',
  componentsCss.includes('min-height: calc(160px * var(--size-scale, 1));') &&
  specText.includes('min-height: calc(160px * var(--size-scale, 1))') &&
  readme.includes('min-height: calc(160px * var(--size-scale, 1))') &&
  fxTest.includes('min-height calc(160px * var(--size-scale, 1))'));

// --- 13. 年休等・出張モーダルの「再読み込み」ボタン撤廃と socket live 更新（v3.2.2追加13・2026-12-06） ---
// モーダルに再読み込みボタンは無い（UI条第3条）。最新化は 開店直後の再取得・自操作直後の再取得・absence:updated。
const absenceUi = read('public/js/modules/absence.module.js');
const socketUi = read('public/js/socket.js');
const absenceCtrl = read('src/controllers/absence.controller.js');
const socketEventsTest = read('scripts/test-socket-events.mjs');
const seChecks = (socketEventsTest.match(/^\s*check\(/gm) || []).length;
record('年休等・出張: 再読み込みボタンは HTML/JS 0件、live 更新の配線（isAbsenceModalOpen / refreshAbsenceLive / scheduleAbsenceLiveRefresh と socket.js のモーダル開店中判定・再接続追従、server の io.emit）',
  !uiHtml.includes('absence-btn-refresh') && !uiHtml.includes('再読込') &&
  !absenceUi.includes('absence-btn-refresh') &&
  absenceUi.includes('export function isAbsenceModalOpen()') &&
  absenceUi.includes('export function refreshAbsenceLive()') &&
  absenceUi.includes('export function scheduleAbsenceLiveRefresh()') &&
  socketUi.includes('isAbsenceModalOpen()') &&
  socketUi.includes('scheduleAbsenceLiveRefresh()') &&
  socketUi.includes('refreshAbsenceLive()') &&
  absenceCtrl.includes("io.emit('absence:updated'"));
record('年休等・出張の live 検証18項目（test-socket-events.mjs の check 実測）と README・仕様書の撤廃記述',
  seChecks === 18 && readme.includes('absence-btn-refresh') && specText.includes('absence-btn-refresh') &&
  readme.includes('isAbsenceModalOpen') && specText.includes('isAbsenceModalOpen') &&
  readme.includes('scheduleAbsenceLiveRefresh') && specText.includes('scheduleAbsenceLiveRefresh') &&
  fxTest.includes('absence-btn-refresh'));

// --- 14. ヘッダーの1行固定と段階的非表示（天気 → 日時 → 更新履歴＝v3.2.2追加14・2026-12-06） ---
// 幅が狭くなったら header-layout.js が px 実測で 天気 → 日時 → 更新履歴 を隠す（可逆・しきい値ハードコードなし）。
const headerLayoutJs = read('public/js/header-layout.js');
const headerLayoutTest = read('scripts/test-header-layout.mjs');
const hlChecks = (headerLayoutTest.match(/^\s*check\(/gm) || []).length;
record('ヘッダー1行固定 CSS（.app-header flex-wrap:nowrap + overflow:hidden・ツールバー min-width:0・data-header-hidden は自前 display:none !important）',
  /app-header\s*\{[^}]*flex-wrap:\s*nowrap[^}]*overflow:\s*hidden/.test(componentsCss) &&
  componentsCss.includes('.header-toolbar') && componentsCss.includes('min-width: 0') &&
  componentsCss.includes('[data-header-hidden="true"]') && componentsCss.includes('display: none !important'));
record('header-layout.js は tier0..3 の必要幅をすべて実測し、内側幅に収まる最初の tier を選ぶ（しきい値ハードコードなし・アカウント枠は隠さない・ui-size-changed で再測測・snap 公開）',
  headerLayoutJs.includes('const HEADER_TIER_ITEMS = [') &&
  headerLayoutJs.includes('const MAX_TIER = 3;') &&
  headerLayoutJs.includes("const HEADER_USER_ID = 'header-user';") &&
  headerLayoutJs.includes('for (let t = 0; t <= MAX_TIER; t++)') &&
  headerLayoutJs.includes('neededTiers[t] = Math.round') &&
  headerLayoutJs.includes('if (neededTiers[t] <= avail) { tier = t; break; }') &&
  headerLayoutJs.includes("'ui-size-changed'") &&
  headerLayoutJs.includes('window.__headerLayoutSnap'));
const headerTierOrder = [...uiHtml.matchAll(/id="([^"]+)"[^>]*data-header-tier="(\d)"/g)]
  .map((m) => [m[1], Number(m[2])]).filter(([id]) => id !== 'app-header');
record('index.html の隠す順（天気 1 → 日時 2 → 更新履歴 3）とアカウント枠は tier なし、main.js の initHeaderLayout() 初期化',
  headerTierOrder.length === 3 &&
  headerTierOrder[0][0] === 'weather-widget-btn' && headerTierOrder[0][1] === 1 &&
  headerTierOrder[1][0] === 'header-clock' && headerTierOrder[1][1] === 2 &&
  headerTierOrder[2][0] === 'header-notifications' && headerTierOrder[2][1] === 3 &&
  /id="app-header"[^>]*data-header-tier="0"/.test(uiHtml) &&
  uiHtml.includes('id="header-user"') && !/id="header-user"[^>]*data-header-tier/.test(uiHtml) &&
  mainJs.includes('initHeaderLayout()') && mainJs.includes("from './header-layout.js'"));
record('モバイルのヘッダー折り返し（flex-wrap:wrap）と height:auto、天気枠 display:none ハードコードは撤去済み（layouts.css）',
  !/\.app-header\s*\{[^}]*flex-wrap:\s*wrap/.test(layouts) &&
  !/\.app-header\s*\{[^}]*height:\s*auto/.test(layouts) &&
  !/weather-widget-btn\s*\{[^}]*display:\s*none/.test(layouts));
record('ヘッダー検証36項目（15 check 呼び出し・削除なし）と README・仕様書の段階記述',
  hlChecks === 15 &&
  scripts['test:ui:header-layout'] === 'node scripts/test-header-layout.mjs' &&
  readme.includes('test:ui:header-layout') && specText.includes('test:ui:header-layout') &&
  readme.includes('36項目 ALL PASSED') && specText.includes('36項目 ALL PASSED') &&
  readme.includes('needed[0..3]') && specText.includes('needed[0..3]') &&
  readme.includes('data-header-hidden') && specText.includes('data-header-hidden') &&
  readme.includes('header-layout.js') && specText.includes('header-layout.js'));


// --- 15. ヘッダーのドロップダウンは body 直下 z-70 のレイヤの子で、アンカー枠の px 実測に置く（v3.2.2追加16・2026-12-06） ---
// ヘッダーは h-16 固定高 + overflow:hidden + z-30 の stacking context。面板をヘッダー markup に置くと
// クリップされ本体コンテンツに覆われる。body 直下 #header-dropdown-layer（z-70・pe:none）の子とし、
// 位置はアンカー枠 getBoundingClientRect() 実測（しきい値ハードコードなし）。
const headerDropdownTest = read('scripts/test-header-dropdown.mjs');
const hdChecks = (headerDropdownTest.match(/^\s*check\(/gm) || []).length;
const headerMark = uiHtml.slice(uiHtml.indexOf('id="app-header"'), uiHtml.indexOf('</header>') + 9);
const layerStart = uiHtml.indexOf('<div id="header-dropdown-layer"');
record('ドロップダウン2枚はヘッダー markup に無く body 直下 #header-dropdown-layer の子（アンカー属性 data-header-anchor）',
  layerStart > 0 && headerMark.length > 0 &&
  !headerMark.includes('notification-dropdown-menu') && !headerMark.includes('user-dropdown-menu') &&
  uiHtml.indexOf('id="notification-dropdown-menu"') > layerStart &&
  uiHtml.indexOf('id="user-dropdown-menu"') > layerStart &&
  uiHtml.includes('data-header-anchor="notification-btn"') &&
  uiHtml.includes('data-header-anchor="user-menu-btn"'));
record('#header-dropdown-layer（fixed・inset:0・z-70・pointer-events:none）と .header-dropdown（fixed・z-70 !important・pointer-events:auto）',
  /#header-dropdown-layer\s*\{[^}]*position:\s*fixed[^}]*inset:\s*0[^}]*z-index:\s*70[^}]*pointer-events:\s*none/.test(componentsCss) &&
  /\.header-dropdown\s*\{[^}]*position:\s*fixed[^}]*z-index:\s*70\s*!important[^}]*pointer-events:\s*auto/.test(componentsCss));
record('header-layout.js はアンカー2組の px 実測（getBoundingClientRect・html font-size 0.5分・右辺揃え・viewport clamp）と header tier 再計算での reanchor',
  headerLayoutJs.includes('const HEADER_DROPDOWNS = [') &&
  headerLayoutJs.includes("dropdown: 'notification-dropdown-menu', button: 'notification-btn'") &&
  headerLayoutJs.includes("dropdown: 'user-dropdown-menu', button: 'user-menu-btn'") &&
  headerLayoutJs.includes('getBoundingClientRect') &&
  headerLayoutJs.includes('export function anchorHeaderDropdown') &&
  headerLayoutJs.includes('export function reanchorOpenDropdowns') &&
  headerLayoutJs.includes('reanchorOpenDropdowns();'));
const uiHelpersJs = read('public/js/ui-helpers.js');
record('main.js と ui-helpers.js はドロップダウンを開いたとき position 実測を呼ぶ（テーマ設定モーダルはアカウントメニューを閉じる）',
  mainJs.includes("import { initHeaderLayout, anchorHeaderDropdown } from './header-layout.js';") &&
  mainJs.includes("anchorHeaderDropdown('user-dropdown-menu')") &&
  uiHelpersJs.includes("import { anchorHeaderDropdown } from './header-layout.js';") &&
  uiHelpersJs.includes("anchorHeaderDropdown('notification-dropdown-menu')"));
record('ヘッダードロップダウン検証37項目（削除・弱化なし）と README・仕様書の記述',
  hdChecks === 37 &&
  scripts['test:ui:header-dropdown'] === 'node scripts/test-header-dropdown.mjs' &&
  readme.includes('test:ui:header-dropdown') && specText.includes('test:ui:header-dropdown') &&
  readme.includes('37項目 ALL PASSED') && specText.includes('37項目 ALL PASSED') &&
  readme.includes('#header-dropdown-layer') && specText.includes('#header-dropdown-layer') &&
  readme.includes('data-header-anchor') && specText.includes('data-header-anchor'));

// --- 16. 労い文の純関数化と特別な日 19 期間ウィンドウ（v3.2.2追加19・2026-12-09） ---
// 労い文は DOM 非依存: 純関数 buildDashEncouragementMessage() が「主文＋副文」の2文だけを組み立てる。
// 特別な日は DASH_EVENT_PERIODS の 19 期間ウィンドウを单一来源で選ぶ（全メッセージ＝4組37文＝時刻帯5＋曜日7＋季節6＋特別19）。
const dashJs = read('public/js/modules/dashboard.module.js');
const fxChecks = (fxTest.match(/^\s*check\(/gm) || []).length;
record('労い文の純関数 buildDashEncouragementMessage と特別な日 19 期間ウィンドウ DASH_EVENT_PERIODS（dashboard.module.js）、fx 検証の check 28 実測と README・仕様書の記述',
  dashJs.includes('function buildDashEncouragementMessage(') &&
  dashJs.includes('const DASH_EVENT_PERIODS = [') &&
  fxChecks === 28 &&
  readme.includes('buildDashEncouragementMessage') && specText.includes('buildDashEncouragementMessage') &&
  readme.includes('DASH_EVENT_PERIODS') && specText.includes('DASH_EVENT_PERIODS'));

// --- 17. 外部CDN依存の撤去: Tailwind/Socket.IO 自前配信（v3.2.2追加20・21・2026-12-10） ---
// 外部CDNの配信依存はゼロ: cdn.tailwindcss.com / cdn.socket.io / unpkg / jsdelivr / Google Fonts は
// index.html と fixture に出してはいけない。Tailwind v3.4.17（Play CDN の実配信版にピン留め・
// curl -sI https://cdn.tailwindcss.com → 302 /3.4.17 を実測）を tailwindcss CLI（npm run build:css）で
// ビルドし public/css/tailwind.css を配信。link は head 末尾（readability.css の後）に置き、
// Play CDN が head 末尾へ注入していた <style>（実測: head の最終子要素）と同一カスケード順を再現する。
// Socket.IO クライアントはサーバー同梱の /socket.io/socket.io.js（4.8.4＝サーバーと同一バージョン）。
const twCss = read('public/css/tailwind.css');
const twConfig = read('tailwind.config.js');
const twInput = read('tailwind.input.css');
const framesFixture = read('scripts/fixtures/dashboard-frames-fixture.html');
const cdnPatterns = ['cdn.tailwindcss.com', 'cdn.socket.io', 'unpkg.com', 'jsdelivr', 'fonts.googleapis', 'fonts.gstatic'];
const cdnHits = cdnPatterns.filter((p) => uiHtml.includes(p) || framesFixture.includes(p));
record('外部CDN参照ゼロ（index.html と dashboard-frames fixture で cdn.tailwindcss/cdn.socket.io/unpkg/jsdelivr/Google Fonts = 0件）＋自前パスの配置（/socket.io/socket.io.js、css/tailwind.css、fixture は /public/css/tailwind.css）',
  cdnHits.length === 0 &&
  uiHtml.includes('<script src="/socket.io/socket.io.js"></script>') &&
  uiHtml.includes('<link rel="stylesheet" href="css/tailwind.css">') &&
  framesFixture.includes('<link rel="stylesheet" href="/public/css/tailwind.css">'),
  cdnHits.length ? cdnHits.join(',') : '');
record('Tailwind v3.4.17 ビルド構成（config の content 3 globs、input のディレクティブ3種、tailwind.css に v3.4.17 ヘッダ、package.json の build:css と devDeps ピン留め 3.4.17、test:ui:all 先頭の build:css）',
  twConfig.includes("'./public/index.html'") &&
  twConfig.includes("'./public/js/**/*.js'") &&
  twConfig.includes("'./scripts/fixtures/*.html'") &&
  twInput.includes('@tailwind base;') && twInput.includes('@tailwind components;') && twInput.includes('@tailwind utilities;') &&
  twCss.includes('tailwindcss v3.4.17') &&
  scripts['build:css'] === 'tailwindcss -c tailwind.config.js -i tailwind.input.css -o public/css/tailwind.css' &&
  (pkg.devDependencies || {}).tailwindcss === '3.4.17' &&
  allScript.startsWith('npm run build:css &&'));
record('仕様書 §17・§18 と README に v3.2.2追加21（Tailwind/Socket.IO 自前配信と build:css ビルド手順）の記述',
  specText.includes('v3.2.2追加21') && specText.includes('build:css') &&
  readme.includes('v3.2.2追加21') && readme.includes('build:css'));

// --- 18. リバースプロキシの信頼（TRUST_PROXY_HOPS → req.ip / req.protocol。v3.2.2追加22・2026-12-11） ---
// 80/443 の前面に Nginx/Caddy 等のリバースプロキシを置く構成ではソケットの直接アドレスがプロキシのアドレスになる。
// parseTrustProxyHops は正の整数のみ受け入れ（0・負数・小数・非数値・空 → false＝直接接続、X-Forwarded-For / X-Forwarded-Proto を一切信用しない）。
// applyTrustProxy は正の整数のときだけ app.set('trust proxy', n) を呼ぶ（src/app.js と src/app.insecure.js の両方）。
// logger.logFromRequest は req.ip を使う（生 XFF チェーンは読まない＝偽造チェーン文字列の混入を防止）。
const trustProxyUtil = read('src/utils/trust-proxy.js');
const trustProxyTest = read('test/trust-proxy.test.js');
const trustItDefs = (trustProxyTest.match(/^\s*(test|it)(\.[A-Za-z]+)*\(/gm) || []).length;
record('parseTrustProxyHops は正の整数のみ受理（config/default.js）＋applyTrustProxy が app.js と app.insecure.js の両方に適用（src/utils/trust-proxy.js）',
  read('config/default.js').includes('export function parseTrustProxyHops') &&
  read('config/default.js').includes('trustProxyHops: parseTrustProxyHops(process.env.TRUST_PROXY_HOPS)') &&
  trustProxyUtil.includes('export function applyTrustProxy') &&
  read('src/app.js').includes('applyTrustProxy(app)') &&
  read('src/app.insecure.js').includes('applyTrustProxy(insecureApp)'));
record('README に TRUST_PROXY_HOPS の環境変数表行＋リバースプロキシ（Nginx）節＋テストスイート表の trust-proxy 行（25項目）',
  readme.includes('TRUST_PROXY_HOPS') &&
  readme.includes('parseTrustProxyHops') &&
  readme.includes('applyTrustProxy') &&
  readme.includes('リバースプロキシ（Nginx') &&
  readme.split('\n').some((l) => l.startsWith('| `test/trust-proxy.test.js`') && l.includes('25項目 ALL PASS')));
record('仕様書 §5 のミドルウェア順・レート制限と §17/§18 に TRUST_PROXY_HOPS（v3.2.2追加22）の記述',
  specText.includes('TRUST_PROXY_HOPS') &&
  specText.includes('applyTrustProxy') &&
  specText.includes('v3.2.2追加22'));
record('.env テンプレ両方に TRUST_PROXY_HOPS の記載＋test/trust-proxy.test.js は 25 項目',
  read('.env.example').includes('TRUST_PROXY_HOPS') &&
  read('.env.advanced.example').includes('TRUST_PROXY_HOPS') &&
  trustItDefs === 25);

// --- CAようこそページはアプリのデザイントークンに揃える（2026-12-17） ---
const caServiceSrc = read('src/services/ca.service.js');
record('ca.service.js の buildCaPage がアプリのデザイントークン（#4f46e5/#f4f6fa/#1e293b/#16a34a/#e11d48・system-ui スタック・3pxリング・旧ティール #037A71 撤去）',
  caServiceSrc.includes('--brand:#4f46e5') && caServiceSrc.includes('--bg:#f4f6fa') && caServiceSrc.includes('--text:#1e293b') &&
  caServiceSrc.includes('--success:#16a34a') && caServiceSrc.includes('--danger:#e11d48') &&
  caServiceSrc.includes('system-ui,-apple-system,BlinkMacSystemFont') &&
  caServiceSrc.includes('outline:3px solid var(--brand)') && !caServiceSrc.includes('#037A71'),
  { teal: caServiceSrc.includes('#037A71') });

// --- 表示 ---
console.log('=== ドキュメント検証レポート ===');
for (const r of results) {
  console.log(`${r.pass ? 'OK' : 'NG'}: ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
const fails = results.filter((r) => !r.pass);
console.log(`\n合計 ${results.length} 項目、失敗 ${fails.length} 項目`);
if (fails.length > 0) process.exit(1);

/**
 * 天気予報の地域設定検証（.env → config.weather。2026-11-30）
 * 学校の緯度経度・JMA 都道府県コード・表示地名はサーバー1値（.env の deployment 設定・第12条秘匿情報）。
 * server は応答に location / lat / lon / areaCode を載せ、UI はこの値から見出し・気象庁リンク・
 * ウィジェット title を組み立てる（UI 側で地名をハードコードしない）。
 * locationCode は JMA 都道府県コードの上書きだけ（緯度経度と表示地名は設定1値のまま）。
 * 実行: npm run test:one -- test/weather-location.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import app from '../src/app.js';
import config from '../config/default.js';
import newsService, { buildMockWeather } from '../src/services/news.service.js';
import { closePool, bearer, loginToken } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const WEATHER_KEYS = [
  'WEATHER_LAT', 'WEATHER_LON', 'WEATHER_AREA_CODE',
  'WEATHER_LOCATION_NAME', 'WEATHER_WARNING_OFFICE', 'WEATHER_REGION_NAME',
];

describe('天気予報の地域設定 (GET /api/news/weather)', () => {
  let kyomuToken = '';
  const realFetch = global.fetch;

  const getWeather = (query = '') =>
    request(app).get(`/api/news/weather${query}`).set('Authorization', bearer(kyomuToken));

  beforeAll(async () => {
    kyomuToken = await loginToken(app);
    // 外部 JMA 経路を失敗させてフォールバック（buildMockWeather＝server 設定値）を実測する
    // （開発機は学校の外部通信に到達できない環境。第12条は設定1値の追従が検証対象）
    global.fetch = async () => { throw new Error('offline-test-fetch'); };
  });

  afterAll(async () => {
    global.fetch = realFetch;
    await closePool();
  });

  test('設定値 config.weather は検証済み（lat -90..90・lon -180..180・areaCode は5〜6桁数字・地名は空でない）', () => {
    expect(config.weather.lat).toBeGreaterThanOrEqual(-90);
    expect(config.weather.lat).toBeLessThanOrEqual(90);
    expect(config.weather.lon).toBeGreaterThanOrEqual(-180);
    expect(config.weather.lon).toBeLessThanOrEqual(180);
    expect(config.weather.areaCode).toMatch(/^\d{5,6}$/);
    expect(config.weather.locationName.length).toBeGreaterThan(0);
    expect(config.weather.warningOffice.length).toBeGreaterThan(0);
    expect(config.weather.regionName.length).toBeGreaterThan(0);
  });

  test('未認証では 401（天気も認証必須）', async () => {
    const res = await request(app).get('/api/news/weather');
    expect(res.statusCode).toBe(401);
  });

  test('応答は設定地域を載せる（location・lat・lon・areaCode・警報と災害文言の地名）', async () => {
    const res = await getWeather();
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    const w = res.body.weather;
    expect(w.location).toBe(config.weather.locationName);
    expect(w.lat).toBe(config.weather.lat);
    expect(w.lon).toBe(config.weather.lon);
    expect(w.areaCode).toBe(config.weather.areaCode);
    expect(w.warning?.text).toContain(config.weather.locationName);
    expect(w.disaster?.text).toContain(config.weather.regionName);
  });

  test('locationCode は JMA 都道府県コードの上書きだけ（緯度経度と表示地名はサーバー1値）', async () => {
    const other = config.weather.areaCode === '260000' ? '130000' : '260000';
    const res = await getWeather(`?locationCode=${other}&refresh=true`);
    expect(res.statusCode).toBe(200);
    const w = res.body.weather;
    expect(w.areaCode).toBe(other);
    expect(w.location).toBe(config.weather.locationName);
    expect(w.lat).toBe(config.weather.lat);
    expect(w.lon).toBe(config.weather.lon);
    expect(w.warning?.text).toContain(config.weather.locationName);
  });

  test('locationCode が5〜6桁数字でないは 400（1234 と abc と 130000a）', async () => {
    for (const bad of ['1234', 'abc', '130000a']) {
      const res = await getWeather(`?locationCode=${bad}`);
      expect(res.statusCode).toBe(400);
      expect(JSON.stringify(res.body)).toContain('locationCode');
    }
  });

  test('TTL 内はキャッシュ応答（2回目は cached:true で同じ地域の値）', async () => {
    const first = await getWeather();
    const second = await getWeather();
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.body.cached).toBe(true);
    expect(second.body.weather.location).toBe(config.weather.locationName);
    expect(second.body.weather.areaCode).toBe(config.weather.areaCode);
    expect(second.body.weather.lat).toBe(config.weather.lat);
  });

  test('cron 定期更新は設定地域だけ使う（defaultLocationCode と refreshCache）', async () => {
    expect(newsService.defaultLocationCode()).toBe(config.weather.areaCode);
    await newsService.refreshCache();
    const w = await newsService.getWeatherForecast();
    expect(w.weather.areaCode).toBe(config.weather.areaCode);
    expect(w.weather.location).toBe(config.weather.locationName);
    expect(w.weather.lat).toBe(config.weather.lat);
    expect(w.weather.warning?.text).toContain(config.weather.locationName);
  });

  test('キャッシュクリア後は再取得経路へ戻る（cached:false か外部通信失敗のフォールバック）', async () => {
    const clear = await request(app).post('/api/news/cache/clear')
      .set('Authorization', bearer(kyomuToken));
    expect(clear.statusCode).toBe(200);
    const res = await getWeather();
    expect(res.statusCode).toBe(200);
    expect(res.body.cached === false || res.body.degraded === true).toBe(true);
    expect(res.body.weather.location).toBe(config.weather.locationName);
  });

  test('モックフォールバックは設定地域から構築する（buildMockWeather は .env 値。静的東京値なし）', () => {
    const w = buildMockWeather('260000');
    expect(w.location).toBe(config.weather.locationName);
    expect(w.lat).toBe(config.weather.lat);
    expect(w.lon).toBe(config.weather.lon);
    expect(w.areaCode).toBe('260000');
    expect(w.warning.text).toContain(config.weather.locationName);
    expect(w.disaster.text).toContain(config.weather.regionName);
    expect(w.forecasts.length).toBeGreaterThan(1);
    expect(w.forecasts[0].dateLabel).toMatch(/^\d+日\(.+\)$/);
    expect(w.forecasts[0].icon).toBeTruthy();
  });

  test('外部取得経路の文言は設定地名と発表機関名から組み立てる（JMA 形式の fetch stub 実測）', async () => {
    global.fetch = async (url) => {
      if (url.includes('jma.go.jp/bosai/warning/data/warning/')) {
        return {
          ok: true,
          json: async () => ({
            headlineText: '乾燥注意報を発表しています',
            reportDatetime: '2026-11-30T10:00:00+09:00',
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          current: { temperature_2m: 18 },
          daily: {
            time: ['2026-11-30', '2026-12-01'],
            weather_code: [1, 2],
            temperature_2m_max: [20, 19],
            temperature_2m_min: [10, 9],
            precipitation_probability_max: [10, 20],
          },
        }),
      };
    };

    const res = await getWeather('?refresh=true');
    expect(res.statusCode).toBe(200);
    expect(res.body.degraded).toBeUndefined();
    const w = res.body.weather;
    expect(w.location).toBe(config.weather.locationName);
    expect(w.lat).toBe(config.weather.lat);
    expect(w.lon).toBe(config.weather.lon);
    expect(w.areaCode).toBe(config.weather.areaCode);
    expect(w.warning.text).toContain(config.weather.locationName);
    expect(w.warning.text).toContain(config.weather.warningOffice);
    expect(w.disaster.text).toContain(config.weather.regionName);
    expect(w.forecasts.length).toBe(2);
    expect(w.forecasts[0].isToday).toBe(true);
    expect(w.currentTemp).toBe(18);

    // 以後の項目は外部通信フォールバック（設定値 mock）を実測する
    global.fetch = async () => { throw new Error('offline-test-fetch'); };
  });

  test('.env テンプレートは6項目を持つ（実値は .env のみ・第12条。テンプレは東京値のプレースホルダー）', () => {
    const example = read('.env.example');
    const advanced = read('.env.advanced.example');
    const minimal = read('src/utils/env-bootstrap.js'); // MINIMAL_ENV テンプレート（4行テンプレのコピー元）
    WEATHER_KEYS.forEach((key) => {
      expect(example.includes(`${key}=`)).toBe(true);
      expect(advanced.includes(`${key}=`)).toBe(true);
      expect(minimal.includes(`${key}=`)).toBe(true);
    });
    expect(example.includes('WEATHER_LAT=35.68')).toBe(true);
    expect(example.includes('WEATHER_AREA_CODE=130000')).toBe(true);
  });

  test('東京ハードコードなし（server 側の4ファイル・ダッシュボードUI・静的HTML。東京値は config/default.js と .env テンプレの既定値だけ）', () => {
    ['src/services/news.service.js', 'src/controllers/news.controller.js',
      'src/utils/cron.jobs.js', 'public/js/modules/dashboard.module.js', 'public/index.html'].forEach((f) => {
      expect(read(f).includes('130000')).toBe(false);
    });
    const ui = read('public/js/modules/dashboard.module.js');
    const html = read('public/index.html');
    expect(ui.includes('東京都')).toBe(false);
    expect(ui.includes('関東地方')).toBe(false);
    expect(ui.includes('東京地方気象台')).toBe(false);
    expect(html.includes('東京都')).toBe(false);
    expect(html.includes('東京地域')).toBe(false);
    expect(html.includes('35.68')).toBe(false);
    expect(html.includes('139.69')).toBe(false);
    expect(read('src/services/news.service.js').includes('東京地方気象台')).toBe(false);
    expect(read('config/default.js').includes('130000')).toBe(true);
    expect(read('src/utils/env-bootstrap.js').includes('WEATHER_AREA_CODE=130000')).toBe(true);
    ['weather-forecast-heading', 'warning-location-heading', 'jma-forecast-link',
      'jma-forecast-label', 'jma-radar-link', 'weather-widget-btn', 'weather-widget'].forEach((id) => {
      expect(html.includes(`id="${id}"`)).toBe(true);
    });
  });
});

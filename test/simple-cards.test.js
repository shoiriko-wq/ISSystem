/**
 * 職員室向け簡易承認カード API 統合テスト (/api/approvals/cards)
 * 4種のカード作成・回答確定（一言コメント付帯）・未回答者一覧・専用チャットの惰性作成を検証する
 */
import request from 'supertest';
import app from '../src/app.js';
import simpleCardModel from '../src/models/simplecard.model.js';
import { loginToken, bearer, closePool } from './helpers.js';

const SEED_PASSWORD = 'password123';

describe('Simple Cards API (/api/approvals/cards)', () => {
  let kyomuToken;
  let tanakaToken;
  let satoToken;
  let suzukiToken;
  let approvalCardId = null;
  let surveyCardId = null;
  let descriptiveCardId = null;
  let channelId = null;

  beforeAll(async () => {
    kyomuToken = await loginToken(app);
    tanakaToken = await loginToken(app, { staff_code: 'T2026002', password: SEED_PASSWORD });
    satoToken = await loginToken(app, { staff_code: 'T2026003', password: SEED_PASSWORD });
    suzukiToken = await loginToken(app, { staff_code: 'T2026004', password: SEED_PASSWORD });
  });

  afterAll(async () => {
    await closePool();
  });

  const get = (path, token) => request(app).get(path).set('Authorization', bearer(token));
  const post = (path, token, body) => request(app).post(path).set('Authorization', bearer(token)).send(body);

  it('未認証では 401 で拒否されること', async () => {
    const res = await request(app).get('/api/approvals/cards');
    expect(res.statusCode).toBe(401);
  });

  it('POST /api/approvals/cards - 承認カードを作成できること（この時点でチャットグループは作らない）', async () => {
    const res = await post('/api/approvals/cards', kyomuToken, {
      card_type: 'APPROVAL',
      title: 'Jest 研修参加の承認',
      body: '12月の校外研修への参加について承認を求めます。',
      targetUserIds: ['t-tanaka', 't-sato'],
      target_all: false,
      due_at: '2099-01-01T17:00',
    });
    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    approvalCardId = res.body.card.id;
    expect(res.body.card.card_type).toBe('APPROVAL');
    expect(res.body.card.title).toBe('Jest 研修参加の承認');
    expect(res.body.card.target_count).toBe(2);
    expect(res.body.card.response_count).toBe(0);
    expect(res.body.card.chat_opened).toBe(false);
    expect(res.body.card.chat_channel_id).toBeNull();
    expect(res.body.card.allowed_choices).toEqual(['APPROVE', 'RETURN']);
  });

  it('POST - 不正なカード種別は 400 / 承認カードに選択肢は 400 / 対象ゼロは 400', async () => {
    const bad = await post('/api/approvals/cards', kyomuToken, {
      card_type: 'MAYBE', title: 'x', body: 'y', targetUserIds: ['t-tanaka'],
    });
    expect(bad.statusCode).toBe(400);

    const opt = await post('/api/approvals/cards', kyomuToken, {
      card_type: 'APPROVAL', title: 'x', body: 'y', targetUserIds: ['t-tanaka'], options: ['A', 'B'],
    });
    expect(opt.statusCode).toBe(400);

    const noTarget = await post('/api/approvals/cards', kyomuToken, {
      card_type: 'ACKNOWLEDGE', title: 'x', body: 'y', targetUserIds: [], target_all: false,
    });
    expect(noTarget.statusCode).toBe(400);

    const unknown = await post('/api/approvals/cards', kyomuToken, {
      card_type: 'ACKNOWLEDGE', title: 'x', body: 'y', targetUserIds: ['ghost-user'],
    });
    expect(unknown.statusCode).toBe(400);

    const pastDue = await post('/api/approvals/cards', kyomuToken, {
      card_type: 'ACKNOWLEDGE', title: 'x', body: 'y', target_all: true, due_at: '2020-01-01T10:00',
    });
    expect(pastDue.statusCode).toBe(400);
  });

  it('POST - 選択肢付きアンケートと記述式アンケートを作成できること', async () => {
    const dup = await post('/api/approvals/cards', kyomuToken, {
      card_type: 'SURVEY', title: '重複検証', body: 'b', target_all: true, options: ['A', 'A'],
    });
    expect(dup.statusCode).toBe(400);

    const withOptions = await post('/api/approvals/cards', kyomuToken, {
      card_type: 'SURVEY',
      title: 'Jest 職員旅行の行き先',
      body: '行き先を選んでください。',
      target_all: true,
      options: ['京都', '沖縄', '北海道'],
    });
    expect(withOptions.statusCode).toBe(201);
    surveyCardId = withOptions.body.card.id;
    expect(withOptions.body.card.options.length).toBe(3);
    expect(withOptions.body.card.is_descriptive_survey).toBe(false);

    const descriptive = await post('/api/approvals/cards', kyomuToken, {
      card_type: 'SURVEY',
      title: 'Jest 研修の感想',
      body: '自由記述で一言どうぞ。',
      target_all: true,
      options: [],
    });
    expect(descriptive.statusCode).toBe(201);
    descriptiveCardId = descriptive.body.card.id;
    expect(descriptive.body.card.is_descriptive_survey).toBe(true);
    expect(descriptive.body.card.options.length).toBe(0);
  });

  it('GET /api/approvals/cards - 対象メンバーは自分の受信箱にカードを受け取り、起案者でもない第三者は 403', async () => {
    const list = await get('/api/approvals/cards', tanakaToken);
    expect(list.statusCode).toBe(200);
    const mine = list.body.cards.find((c) => c.id === approvalCardId);
    expect(mine).toBeTruthy();
    expect(mine.can_respond).toBe(true);
    expect(mine.is_creator).toBe(false);
    expect(mine.my_response).toBeNull();
    expect(mine.unanswered_count).toBe(2);

    const detail = await get(`/api/approvals/cards/${approvalCardId}`, suzukiToken);
    expect(detail.statusCode).toBe(403);

    const missing = await get('/api/approvals/cards/card_not_exist', kyomuToken);
    expect(missing.statusCode).toBe(404);
  });

  it('POST - 対象外の回答は 403 / 不正なボタン値は 400 / 回答は 201 で確定する', async () => {
    const notTarget = await post(`/api/approvals/cards/${approvalCardId}/respond`, suzukiToken, {
      choice: 'APPROVE',
    });
    expect(notTarget.statusCode).toBe(403);

    const badChoice = await post(`/api/approvals/cards/${approvalCardId}/respond`, tanakaToken, {
      choice: 'MAYBE',
    });
    expect(badChoice.statusCode).toBe(400);

    const ok = await post(`/api/approvals/cards/${approvalCardId}/respond`, tanakaToken, {
      choice: 'APPROVE',
      comment: '  承認します。資料を持参します。  ',
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.body.response.choice).toBe('APPROVE');
    expect(ok.body.response.comment).toBe('承認します。資料を持参します。');
    expect(ok.body.card.response_count).toBe(1);
    expect(ok.body.card.unanswered_count).toBe(1);
  });

  it('POST - 二回答は 409（1回きりの確定。修正・取り消し API は存在しない）', async () => {
    const again = await post(`/api/approvals/cards/${approvalCardId}/respond`, tanakaToken, {
      choice: 'RETURN',
    });
    expect(again.statusCode).toBe(409);
    expect(again.body.success).toBe(false);
  });

  it('GET /api/approvals/cards/:id - 回答結果と一言コメントが回答一覧へ横並びで出る', async () => {
    const detail = await get(`/api/approvals/cards/${approvalCardId}`, kyomuToken);
    expect(detail.statusCode).toBe(200);
    expect(detail.body.card.responses.length).toBe(1);
    expect(detail.body.card.responses[0].user_name).toBe('田中 先生');
    expect(detail.body.card.responses[0].comment).toBe('承認します。資料を持参します。');
    expect(detail.body.card.my_response).toBeNull();
    expect(detail.body.card.accept_state).toBe('OPEN');
    expect(detail.body.card.unanswered_count).toBe(1);
  });

  it('GET - 未回答者一覧は起案者 ONLY（田中は回答済み、佐藤は未回答）', async () => {
    const notCreator = await get(`/api/approvals/cards/${approvalCardId}/unanswered`, tanakaToken);
    expect(notCreator.statusCode).toBe(403);

    const res = await get(`/api/approvals/cards/${approvalCardId}/unanswered`, kyomuToken);
    expect(res.statusCode).toBe(200);
    expect(res.body.count).toBe(1);
    expect(res.body.unanswered.map((u) => u.id)).toEqual(['t-sato']);
  });

  it('POST - アンケートは選択肢回答と記述回答を受け付け、空送信は 400', async () => {
    const detail = await get(`/api/approvals/cards/${surveyCardId}`, kyomuToken);
    const okyo = detail.body.card.options.find((o) => o.label === '沖縄');

    const noAnswer = await post(`/api/approvals/cards/${surveyCardId}/respond`, tanakaToken, {
      comment: '   ',
    });
    expect(noAnswer.statusCode).toBe(400);

    const pick = await post(`/api/approvals/cards/${surveyCardId}/respond`, tanakaToken, {
      optionId: okyo.id,
      comment: '沖縄がよいです',
    });
    expect(pick.statusCode).toBe(201);
    expect(pick.body.response.option_label).toBe('沖縄');

    const badOption = await post(`/api/approvals/cards/${surveyCardId}/respond`, satoToken, {
      optionId: 'option_not_exist',
    });
    expect(badOption.statusCode).toBe(400);

    const free = await post(`/api/approvals/cards/${descriptiveCardId}/respond`, satoToken, {
      comment: '学びの多い研修でした。',
    });
    expect(free.statusCode).toBe(201);
    expect(free.body.response.choice).toBeNull();
    expect(free.body.response.comment).toBe('学びの多い研修でした。');
  });

  it('チャット惰性作成 - 未生成時は opened=false、POST /chat で生成（メンバーは起案者＋送信対象）、冪等', async () => {
    const before = await get(`/api/approvals/cards/${approvalCardId}/chat`, kyomuToken);
    expect(before.statusCode).toBe(200);
    expect(before.body.opened).toBe(false);
    expect(before.body.channel).toBeNull();

    const forbidden = await post(`/api/approvals/cards/${approvalCardId}/chat`, suzukiToken, {});
    expect(forbidden.statusCode).toBe(403);

    const opened = await post(`/api/approvals/cards/${approvalCardId}/chat`, tanakaToken, {});
    expect(opened.statusCode).toBe(201);
    expect(opened.body.opened).toBe(true);
    expect(opened.body.reused).toBe(false);
    channelId = opened.body.channel.id;
    expect(channelId).toBe(`chat_card_${approvalCardId}`);
    expect(opened.body.channel.name).toBe('【承認】Jest 研修参加の承認');
    expect(opened.body.channel.type).toBe('WORKFLOW');
    expect(opened.body.member_ids.sort()).toEqual(['kyomu01', 't-sato', 't-tanaka']);

    const again = await post(`/api/approvals/cards/${approvalCardId}/chat`, tanakaToken, {});
    expect(again.statusCode).toBe(200);
    expect(again.body.reused).toBe(true);
    expect(again.body.channel.id).toBe(channelId);

    const after = await get(`/api/approvals/cards/${approvalCardId}/chat`, kyomuToken);
    expect(after.body.opened).toBe(true);
    expect(after.body.channel.id).toBe(channelId);

    // 専用スレッドは通常のチャット一覧にも現れる（UI のチャット画面からアクセスできる）
    const channels = await get('/api/chat/channels', tanakaToken);
    expect(channels.body.channels.some((c) => c.id === channelId)).toBe(true);
  });

  it('専用チャットで送受信できる（カード詳細の冒頭に本文が固定表示されるデータの源がある）', async () => {
    const sent = await post(`/api/chat/channels/${channelId}/messages`, tanakaToken, {
      messageText: '資料の準備を進めます。',
    });
    expect(sent.statusCode).toBeLessThan(300);

    const history = await get(`/api/approvals/cards/${approvalCardId}/chat/messages`, kyomuToken);
    expect(history.statusCode).toBe(200);
    expect(history.body.opened).toBe(true);
    expect(history.body.card.title).toBe('Jest 研修参加の承認');
    expect(history.body.messages.some((m) => m.message === '資料の準備を進めます。')).toBe(true);

    const outsider = await get(`/api/approvals/cards/${approvalCardId}/chat/messages`, suzukiToken);
    expect(outsider.statusCode).toBe(403);
  });

  it('期限経過後のカードは回答できない（409 で受付終了）', async () => {
    const expired = await simpleCardModel.createCard({
      card_type: 'ACKNOWLEDGE',
      title: 'Jest 期限切れカード',
      body: '期限経過後の回答拒否検証',
      creator_id: 'kyomu01',
      target_all: false,
      due_at: '2020-01-01 10:00:00',
      targetUserIds: ['t-tanaka'],
      options: [],
    });
    const detail = await get(`/api/approvals/cards/${expired.id}`, kyomuToken);
    expect(detail.body.card.accept_state).toBe('EXPIRED');

    const res = await post(`/api/approvals/cards/${expired.id}/respond`, tanakaToken, {
      choice: 'ACKNOWLEDGE',
    });
    expect(res.statusCode).toBe(409);
  });

  it('旧決裁 API (/api/approvals) は撤廃されておらず簡易カードと共存する', async () => {
    const legacy = await get('/api/approvals', kyomuToken);
    expect(legacy.statusCode).toBe(200);
    expect(Array.isArray(legacy.body.approvals)).toBe(true);
    expect(legacy.body.approvals.length).toBeGreaterThanOrEqual(3);
  });

  it('GET /api/approvals/cards は一覧であり /api/approvals/:id に食われていないこと', async () => {
    const res = await get('/api/approvals/cards', kyomuToken);
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.body.cards)).toBe(true);
    expect(res.body.cards.some((c) => c.id === approvalCardId)).toBe(true);
  });
});


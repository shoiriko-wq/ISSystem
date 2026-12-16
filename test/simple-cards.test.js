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
  let expiredCardId = null;
  let channelId = null;
  let tanakaCountBefore = null;   // 処理済みマーク前の田中の一覧件数（復元で一致させる）
  let dismissedAt = null;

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
  const del = (path, token) => request(app).delete(path).set('Authorization', bearer(token));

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

  it('GET - 既定で回答者は自分の回答だけ見られる（他人の回答内容は隠し、件数だけ出す）', async () => {
    const tanakaDetail = await get(`/api/approvals/cards/${approvalCardId}`, tanakaToken);
    expect(tanakaDetail.statusCode).toBe(200);
    expect(tanakaDetail.body.card.responses.length).toBe(1);          // 自分の行だけ
    expect(tanakaDetail.body.card.responses[0].user_id).toBe('t-tanaka');
    expect(tanakaDetail.body.card.responses_hidden_count).toBe(0);    // 田中は唯一の回答者

    const satoDetail = await get(`/api/approvals/cards/${approvalCardId}`, satoToken);
    expect(satoDetail.statusCode).toBe(200);
    expect(satoDetail.body.card.responses.length).toBe(0);            // 未回答の他人は中身を見られない
    expect(satoDetail.body.card.responses_hidden_count).toBe(1);      // 非表示件数だけ分かる
    expect(satoDetail.body.card.response_count).toBe(1);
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
    expiredCardId = expired.id;
    const detail = await get(`/api/approvals/cards/${expired.id}`, kyomuToken);
    expect(detail.body.card.accept_state).toBe('EXPIRED');

    const res = await post(`/api/approvals/cards/${expired.id}/respond`, tanakaToken, {
      choice: 'ACKNOWLEDGE',
    });
    expect(res.statusCode).toBe(409);
  });

  it('POST /api/approvals/cards/:id/dismiss - 回答済みの田中は処理済みマークを付けられる（201）。冪等（2回目 200 reused・dismissed_at 不変）', async () => {
    tanakaCountBefore = (await get('/api/approvals/cards', tanakaToken)).body.count;

    const first = await post(`/api/approvals/cards/${approvalCardId}/dismiss`, tanakaToken, {});
    expect(first.statusCode).toBe(201);
    expect(first.body.success).toBe(true);
    expect(first.body.dismissed).toBe(true);
    expect(first.body.reused).toBe(false);
    expect(first.body.card.id).toBe(approvalCardId);
    dismissedAt = first.body.dismissed_at;

    const second = await post(`/api/approvals/cards/${approvalCardId}/dismiss`, tanakaToken, {});
    expect(second.statusCode).toBe(200);
    expect(second.body.reused).toBe(true);
    expect(second.body.dismissed_at).toBe(dismissedAt);

    const detail = await get(`/api/approvals/cards/${approvalCardId}`, tanakaToken);
    expect(detail.body.card.is_dismissed).toBe(true);
    expect(detail.body.card.dismissed_at).toBe(dismissedAt);
    expect(detail.body.card.can_dismiss).toBe(false);   // 処理済みマークの者は「戻す」しかできない
  });

  it('処理済みカードは自分の一覧と件数バーから消える（他人の一覧は影響しない。「処理済み」は include_dismissed=true で読める）', async () => {
    const list = await get('/api/approvals/cards', tanakaToken);
    expect(list.body.cards.some((c) => c.id === approvalCardId)).toBe(false);
    expect(list.body.count).toBe(tanakaCountBefore - 1);

    const dismissed = await get('/api/approvals/cards?include_dismissed=true', tanakaToken);
    const row = dismissed.body.cards.find((c) => c.id === approvalCardId);
    expect(row).toBeTruthy();
    expect(row.is_dismissed).toBe(true);
    expect(row.my_response.choice).toBe('APPROVE');
    expect(dismissed.body.cards.some((c) => c.id === surveyCardId && c.is_dismissed)).toBe(false);

    // 対象メンバーの佐藤・起案者の教務主任の一覧は田中の処理済みマークで変わらない
    const satoList = await get('/api/approvals/cards', satoToken);
    expect(satoList.body.cards.some((c) => c.id === approvalCardId)).toBe(true);
    const kyomuList = await get('/api/approvals/cards', kyomuToken);
    expect(kyomuList.body.cards.some((c) => c.id === approvalCardId)).toBe(true);
  });

  it('未回答で受付中の対象メンバーは処理済みできない（409）。対象外は 403。起案者は未回答でも処理済みできる（201）', async () => {
    const satoTry = await post(`/api/approvals/cards/${approvalCardId}/dismiss`, satoToken, {});
    expect(satoTry.statusCode).toBe(409);
    expect(satoTry.body.success).toBe(false);

    const outsider = await post(`/api/approvals/cards/${approvalCardId}/dismiss`, suzukiToken, {});
    expect(outsider.statusCode).toBe(403);

    const kyomuDetail = await get(`/api/approvals/cards/${approvalCardId}`, kyomuToken);
    expect(kyomuDetail.body.card.can_dismiss).toBe(true);
    expect(kyomuDetail.body.card.is_dismissed).toBe(false);

    const creatorDismiss = await post(`/api/approvals/cards/${approvalCardId}/dismiss`, kyomuToken, {});
    expect(creatorDismiss.statusCode).toBe(201);
    expect(creatorDismiss.body.reused).toBe(false);
  });

  it('受付終了（期限切れ）のカードは未回答の田中も処理済みできる（回答は 409 で拒否されるが処理済みは 201）', async () => {
    const respond = await post(`/api/approvals/cards/${expiredCardId}/respond`, tanakaToken, {
      choice: 'ACKNOWLEDGE',
    });
    expect(respond.statusCode).toBe(409);

    const detail = await get(`/api/approvals/cards/${expiredCardId}`, tanakaToken);
    expect(detail.body.card.accept_state).toBe('EXPIRED');
    expect(detail.body.card.can_respond).toBe(false);
    expect(detail.body.card.can_dismiss).toBe(true);

    const res = await post(`/api/approvals/cards/${expiredCardId}/dismiss`, tanakaToken, {});
    expect(res.statusCode).toBe(201);
    expect(res.body.dismissed).toBe(true);
  });

  it('DELETE /api/approvals/cards/:id/dismiss で処理済みを取り消すと一覧へ戻り、マーク無しは 404。後片付けでマークを全消し（残0）', async () => {
    const del1 = await del(`/api/approvals/cards/${approvalCardId}/dismiss`, tanakaToken);
    expect(del1.statusCode).toBe(200);
    expect(del1.body.dismissed).toBe(false);

    // 田中は受付終了カードも処理済みしていたので戻す（一覧件数を処理済みマーク前の件数へ一致させる）
    const del2 = await del(`/api/approvals/cards/${expiredCardId}/dismiss`, tanakaToken);
    expect(del2.statusCode).toBe(200);

    const back = await get('/api/approvals/cards', tanakaToken);
    expect(back.body.cards.some((c) => c.id === approvalCardId)).toBe(true);
    expect(back.body.count).toBe(tanakaCountBefore);

    const again = await del(`/api/approvals/cards/${approvalCardId}/dismiss`, tanakaToken);
    expect(again.statusCode).toBe(404);

    const outsiderDel = await del(`/api/approvals/cards/${expiredCardId}/dismiss`, suzukiToken);
    expect(outsiderDel.statusCode).toBe(403);

    // 後片付け（このスイートが作った処理済みマークを消し、共有 DB の残を 0 にする）
    for (const uid of ['t-tanaka', 'kyomu01']) {
      const marked = await simpleCardModel.listDismissedCardIds(uid);
      for (const cid of marked) {
        await simpleCardModel.deleteDismissal(cid, uid);
      }
    }
    expect((await simpleCardModel.listDismissedCardIds('t-tanaka')).length).toBe(0);
    expect((await simpleCardModel.listDismissedCardIds('kyomu01')).length).toBe(0);
  });

  it('旧決裁 API (/api/approvals) は簡易承認カードへ吸収され撤廃（404。seed のダミー申請も無い）', async () => {
    const legacy = await get('/api/approvals', kyomuToken);
    expect(legacy.statusCode).toBe(404);
    const legacyCreate = await post('/api/approvals', kyomuToken, {
      title: '撤廃確認',
      category: 'PURCHASE',
      description: '旧決裁 API は撤廃された',
    });
    expect(legacyCreate.statusCode).toBe(404);
  });

  it('GET /api/approvals/cards は一覧（旧決裁の :id ルートは存在せず cards だけが /api/approvals 配下に残る）', async () => {
    const res = await get('/api/approvals/cards', kyomuToken);
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.body.cards)).toBe(true);
    expect(res.body.cards.some((c) => c.id === approvalCardId)).toBe(true);
  });
});


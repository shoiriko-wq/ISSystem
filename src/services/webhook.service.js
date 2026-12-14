/**
 * ISSystem Bulletin Webhook Notification Service
 * 新規掲示の HTTP POST 通知 (Power Automate HTTP trigger が JSON を受け取る)。
 * 設定 (送信先URL・ヘッダー・JSONテンプレート・タイムアウト) は systemadmin (ADMIN) 限定で編集される。
 * プレースホルダー: {{title}} {{author}} {{targetDate}} {{content}} {{fileName}} {{fileBase64}} {{hasFile}}
 * - 文字列プレースホルダーは JSON エスケープしてテンプレートの引用付き位置に埋め込む。
 * - {{hasFile}} は true/false: 引用内なら文字列 "true"/"false"、引用外ならブール値 true/false (どちらも有効な JSON)。
 * - {{fileName}} は添付の stored_name (att_<uuid>.<拡張子>。UUID 付きで一意・拡張子保持)。添付なしは ''。
 * - {{fileBase64}} は添付実体の素の base64 (data URI 接頭辞なし)。添付なし・実体消去済みは ''。
 */
import fs from 'node:fs';
import { webhookModel } from '../models/webhook.model.js';
import bulletinModel from '../models/bulletin.model.js';
import { auditModel } from '../models/audit.model.js';
import { resolveStoredPath } from './upload.service.js';
import { ApiError } from '../middlewares/error.middleware.js';

/** テンプレートで使用できるプレースホルダー (この集合外の {{...}} は 400) */
export const PLACEHOLDER_KEYS = ['title', 'author', 'targetDate', 'content', 'fileName', 'fileBase64', 'hasFile'];

const DEFAULT_TIMEOUT_SECONDS = 8;

/** 既定 payload テンプレート = Power Automate の Adaptive Card (message + attachments) 形式 */
export const DEFAULT_PAYLOAD_TEMPLATE = JSON.stringify({
  type: 'message',
  attachments: [
    {
      contentType: 'application/vnd.microsoft.card.adaptive',
      content: {
        type: 'AdaptiveCard',
        version: '1.4',
        body: [
          { type: 'TextBlock', text: '{{title}}', weight: 'Bolder', size: 'Medium', wrap: true },
          { type: 'TextBlock', text: '{{content}}', wrap: true },
          {
            type: 'FactSet',
            facts: [
              { title: '投稿者', value: '{{author}}' },
              { title: '対象日', value: '{{targetDate}}' },
            ],
          },
        ],
        $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
      },
    },
  ],
});
/** 値を JSON 引用内へ安全に埋め込むためのエスケープ (改行・quote・バックスラッシュを有効化) */
function jsonEscape(value) {
  return JSON.stringify(value === null || value === undefined ? '' : String(value)).slice(1, -1);
}

/** JSONテンプレート検証: JSON.parse 可能であること + {{プレースホルダー}} は既知集合のみ */
function validatePayloadTemplate(template) {
  if (typeof template !== 'string' || !template.trim()) {
    throw new ApiError(400, 'JSONテンプレートは必須です。');
  }
  try {
    JSON.parse(template);
  } catch {
    throw new ApiError(400, 'JSONテンプレートが不正です（有効な JSON 文字列で指定してください）。');
  }
  const unknown = [...new Set([...template.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))]
    .filter((key) => !PLACEHOLDER_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new ApiError(400, `不明なプレースホルダー {{${unknown.join('}, {{')}}。使用可能: ${PLACEHOLDER_KEYS.map((k) => '{{' + k + '}}').join(', ')}`);
  }
  return template;
}

/** ヘッダー検証: JSONオブジェクト（値は文字列）。null/空は「ヘッダーなし」 */
function normalizeHeaders(headers) {
  if (headers === null || headers === undefined) return null;
  if (typeof headers === 'string') {
    if (!headers.trim()) return null;
    try {
      headers = JSON.parse(headers);
    } catch {
      throw new ApiError(400, 'ヘッダーは JSON オブジェクトで指定してください。');
    }
  }
  if (typeof headers !== 'object' || Array.isArray(headers)) {
    throw new ApiError(400, 'ヘッダーは JSON オブジェクトで指定してください。');
  }
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    if (typeof v !== 'string') throw new ApiError(400, `ヘッダー "${k}" の値は文字列で指定してください。`);
    out[k] = v;
  }
  return out;
}
/** 送信先URL検証: https:// のみ・ホスト名必須。required=true で空は 400 */
function normalizeEndpointUrl(url, required) {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) {
    if (required) throw new ApiError(400, '有効な場合は送信先 URL (https://) が必須です。');
    return null;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ApiError(400, '送信先 URL が不正です。');
  }
  if (parsed.protocol !== 'https:') throw new ApiError(400, '送信先 URL は https:// で指定してください。');
  if (!parsed.hostname) throw new ApiError(400, '送信先 URL にホスト名が含まれていません。');
  return trimmed;
}

/** タイムアウト検証: 1〜120秒の整数。未指定は既定 8秒 */
function normalizeTimeout(value) {
  if (value === null || value === undefined || value === '') return DEFAULT_TIMEOUT_SECONDS;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 120) {
    throw new ApiError(400, 'タイムアウトは 1〜120 秒の整数で指定してください。');
  }
  return n;
}

/**
 * テンプレートへプレースホルダーを埋め込む（純粋関数・テスト可能）。
 * 文字列は JSON エスケープ、{{hasFile}} は true/false（引用内・外どちらも有効な JSON になる）。
 * 展開結果が有効な JSON でなければ 400。
 */
export function renderPayload(template, fields) {
  const escaped = {
    title: jsonEscape(fields.title),
    author: jsonEscape(fields.author),
    targetDate: jsonEscape(fields.targetDate),
    content: jsonEscape(fields.content),
    fileName: jsonEscape(fields.fileName),
    fileBase64: jsonEscape(fields.fileBase64),
  };
  const rendered = template.replace(/\{\{(\w+)\}\}/g, (_m, key) => {
    if (key === 'hasFile') return fields.hasFile ? 'true' : 'false';
    return escaped[key] ?? '';
  });
  try {
    JSON.parse(rendered);
  } catch {
    throw new ApiError(400, 'テンプレートの展開結果が有効な JSON になりません。');
  }
  return rendered;
}
/** HTTP POST 送信（AbortController タイムアウト。2xx 以外でも ok/status を返す） */
async function postJson({ url, headers, body, timeoutSeconds }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutSeconds * 1000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(headers || {}) },
      body,
      signal: controller.signal,
    });
    return { ok: response.ok, status: response.status, statusText: response.statusText || '' };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(`送信がタイムアウトしました（${timeoutSeconds}秒）`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** DB行 → 管理画面用ビュー（ヘッダーはオブジェクトへ復元） */
function toAdminView(row) {
  if (!row) {
    return { enabled: false, endpointUrl: '', headers: {}, payloadTemplate: DEFAULT_PAYLOAD_TEMPLATE, timeoutSeconds: DEFAULT_TIMEOUT_SECONDS };
  }
  let headers = {};
  if (row.headers_json) {
    try {
      headers = JSON.parse(row.headers_json);
    } catch {
      headers = {};
    }
  }
  return {
    enabled: Boolean(row.enabled),
    endpointUrl: row.endpoint_url || '',
    headers,
    payloadTemplate: row.payload_template || DEFAULT_PAYLOAD_TEMPLATE,
    timeoutSeconds: Number(row.timeout_seconds) || DEFAULT_TIMEOUT_SECONDS,
  };
}
export const webhookService = {
  /** 管理画面用設定取得（行が無ければ既定値で生成して返す） */
  async getSettings() {
    let row = await webhookModel.getSettings();
    if (!row) {
      row = await webhookModel.upsertSettings({
        enabled: false,
        endpointUrl: null,
        headersJson: null,
        payloadTemplate: DEFAULT_PAYLOAD_TEMPLATE,
        timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
      });
    }
    return toAdminView(row);
  },

  /**
   * 設定更新（部分指定可・未指定項目は現行値を維持）。systemadmin (ADMIN) 限定。
   * @param {Object} payload - { enabled, endpointUrl, headers, payloadTemplate, timeoutSeconds }
   * @param {Object} actor - req.user
   */
  async updateSettings(payload = {}, actor = {}) {
    const current = toAdminView(await webhookModel.getSettings());
    const enabled = payload.enabled === undefined ? current.enabled : Boolean(payload.enabled);
    const endpointUrl = payload.endpointUrl === undefined
      ? current.endpointUrl
      : normalizeEndpointUrl(payload.endpointUrl, enabled);
    const headers = payload.headers === undefined ? current.headers : normalizeHeaders(payload.headers);
    const payloadTemplate = (payload.payloadTemplate === undefined || payload.payloadTemplate === null || payload.payloadTemplate === '')
      ? current.payloadTemplate
      : validatePayloadTemplate(payload.payloadTemplate);
    const timeoutSeconds = normalizeTimeout(payload.timeoutSeconds);

    const row = await webhookModel.upsertSettings({
      enabled,
      endpointUrl,
      headersJson: headers && Object.keys(headers).length ? JSON.stringify(headers) : null,
      payloadTemplate,
      timeoutSeconds,
      updatedBy: actor.staff_code || actor.id || actor.name || null,
    });
    try {
      await auditModel.logAction({
        userId: actor.id,
        userName: actor.name,
        action: 'UPDATE_BULLETIN_WEBHOOK_SETTINGS',
        targetEntity: 'BULLETIN_WEBHOOK',
        targetId: 'settings',
        changesJson: JSON.stringify({ enabled, endpointUrl, timeoutSeconds }),
      });
    } catch (auditErr) {
      console.warn('[Audit Log Warning]', auditErr.message);
    }
    return toAdminView(row);
  },

  /** 既定テンプレート（Power Automate Adaptive Card）へ戻す。他の設定項目は維持 */
  async resetTemplate(actor = {}) {
    const current = toAdminView(await webhookModel.getSettings());
    const row = await webhookModel.upsertSettings({
      enabled: current.enabled,
      endpointUrl: current.endpointUrl || null,
      headersJson: Object.keys(current.headers || {}).length ? JSON.stringify(current.headers) : null,
      payloadTemplate: DEFAULT_PAYLOAD_TEMPLATE,
      timeoutSeconds: current.timeoutSeconds,
      updatedBy: actor.staff_code || actor.id || actor.name || null,
    });
    try {
      await auditModel.logAction({
        userId: actor.id,
        userName: actor.name,
        action: 'RESTORE_BULLETIN_WEBHOOK_TEMPLATE',
        targetEntity: 'BULLETIN_WEBHOOK',
        targetId: 'settings',
      });
    } catch (auditErr) {
      console.warn('[Audit Log Warning]', auditErr.message);
    }
    return toAdminView(row);
  },

  /** テンプレート検証（UI の事前チェック用） */
  validateTemplate(template) {
    return validatePayloadTemplate(template);
  },
  /**
   * テンプレート送信テスト（現行設定でサンプル payload を POST）。URL 未設定は 400。
   * @param {Object} actor - req.user
   */
  async testSend(actor = {}) {
    const view = await this.getSettings();
    if (!view.endpointUrl) {
      throw new ApiError(400, '送信先 URL が設定されていません。https:// URL を登録してください。');
    }
    const fields = {
      title: '【テスト】掲示 Webhook 通知',
      author: actor.name || 'テスト',
      targetDate: new Date().toISOString().slice(0, 10),
      content: 'これは Webhook 通知のテスト送信です。',
      fileName: 'webhook-test.txt',
      fileBase64: Buffer.from('ISSystem webhook test').toString('base64'),
      hasFile: true,
    };
    const body = renderPayload(view.payloadTemplate, fields);
    let result;
    try {
      result = await postJson({ url: view.endpointUrl, headers: view.headers, body, timeoutSeconds: view.timeoutSeconds });
    } catch (err) {
      throw new ApiError(502, `テスト送信に失敗しました: ${err.message}`);
    }
    try {
      await auditModel.logAction({
        userId: actor.id,
        userName: actor.name,
        action: 'TEST_BULLETIN_WEBHOOK',
        targetEntity: 'BULLETIN_WEBHOOK',
        targetId: 'settings',
        changesJson: JSON.stringify({ ok: result.ok, status: result.status }),
      });
    } catch (auditErr) {
      console.warn('[Audit Log Warning]', auditErr.message);
    }
    return result;
  },

  /**
   * 掲示新規投稿後の通知（fire-and-forget。例外を投げない）。
   * 設定が無効・URL 未設定ならスキップ。添付は先頭1件を fileName/fileBase64 へ使う。
   * @param {Object} p - { created, user }
   */
  async notifyBulletinCreated({ created, user } = {}) {
    try {
      if (!created || !created.id) return { skipped: true };
      const row = await webhookModel.getSettings();
      if (!row || !row.enabled || !row.endpoint_url) return { skipped: true };

      const attachments = await bulletinModel.listAttachments(created.id);
      const first = (attachments || [])[0] || null;
      let fileName = '';
      let fileBase64 = '';
      if (first && !first.file_removed_at) {
        fileName = first.stored_name || '';
        try {
          const abs = resolveStoredPath(first.stored_name);
          if (fs.existsSync(abs)) fileBase64 = fs.readFileSync(abs).toString('base64');
        } catch (fileErr) {
          console.warn('[WebhookService] 添付実体の読み込み失敗:', fileErr.message);
        }
      }

      let headers = {};
      if (row.headers_json) {
        try {
          headers = JSON.parse(row.headers_json);
        } catch {
          headers = {};
        }
      }
      const fields = {
        title: created.title || '',
        author: created.authorName || created.author_name || user?.name || '',
        targetDate: created.targetDate || created.target_date || created.postedDay || '',
        content: created.content || '',
        fileName,
        fileBase64,
        hasFile: (attachments || []).length > 0,
      };
      const body = renderPayload(row.payload_template, fields);
      const result = await postJson({ url: row.endpoint_url, headers, body, timeoutSeconds: row.timeout_seconds });
      try {
        await auditModel.logAction({
          userId: user?.id,
          userName: user?.name,
          action: 'SEND_BULLETIN_WEBHOOK',
          targetEntity: 'BULLETIN_WEBHOOK',
          targetId: String(created.id),
          changesJson: JSON.stringify({ ok: result.ok, status: result.status }),
        });
      } catch (auditErr) {
        console.warn('[Audit Log Warning]', auditErr.message);
      }
      return result;
    } catch (err) {
      console.warn('[WebhookService] 掲示 Webhook 通知失敗:', err.message);
      try {
        await auditModel.logAction({
          userId: user?.id,
          userName: user?.name,
          action: 'SEND_BULLETIN_WEBHOOK',
          targetEntity: 'BULLETIN_WEBHOOK',
          targetId: String(created?.id || ''),
          changesJson: JSON.stringify({ ok: false, error: err.message }),
        });
      } catch (auditErr) {
        console.warn('[Audit Log Warning]', auditErr.message);
      }
      return { ok: false, error: err.message };
    }
  },
};

export default webhookService;
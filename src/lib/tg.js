const TG_API_BASE = 'https://api.telegram.org';

export class TgApiError extends Error {
  constructor(method, code, description, parameters = {}) {
    super(description || `Telegram API error on ${method}`);
    this.name = 'TgApiError';
    this.method = method;
    this.code = code;
    this.description = description || '';
    this.parameters = parameters || {};
  }
}

// Escape karakter khusus sesuai spesifikasi Rich HTML Telegram Bot API 10.5
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export async function callApi(token, method, params = {}) {
  const res = await fetch(`${TG_API_BASE}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });

  const data = await res.json().catch(() => null);
  if (!data || !data.ok) {
    throw new TgApiError(
      method,
      data?.error_code ?? res.status,
      data?.description ?? `HTTP ${res.status}`,
      data?.parameters ?? {}
    );
  }
  return data.result;
}

export async function safeApi(token, method, params = {}, label = method) {
  try {
    return await callApi(token, method, params);
  } catch (err) {
    const desc = String(err?.description || err?.message || '');
    if (!desc.toLowerCase().includes('message is not modified')) {
      console.error(`[TG:${label}]`, err?.code, desc);
    }
    return null;
  }
}

// Mengirim pesan berformat murni Rich Message (Bot API 10.3+ sendRichMessage)
export async function sendRich(token, chatId, html, extra = {}) {
  const payload = {
    chat_id: chatId,
    rich_message: { html },
    ...extra,
  };
  return safeApi(token, 'sendRichMessage', payload, 'sendRichMessage');
}

// Mengubah pesan Rich Message di tempat (in-place) tanpa mengirim bubble baru
export async function editRich(token, chatId, messageId, html, extra = {}) {
  const payload = {
    chat_id: chatId,
    message_id: messageId,
    rich_message: { html },
    ...extra,
  };
  return safeApi(token, 'editMessageText', payload, 'editRichMessage');
}

// Mengirim preview animasi sementara memakai sendRichMessageDraft (dengan tag <tg-thinking>)
export async function sendRichDraft(
  token,
  chatId,
  draftId,
  thinkingText,
  bodyHtml = '',
  extra = {}
) {
  const parts = [];
  if (thinkingText) {
    parts.push(`<tg-thinking>${escapeHtml(thinkingText)}</tg-thinking>`);
  }
  if (bodyHtml) {
    parts.push(bodyHtml);
  }
  const html = parts.join('\n') || '<tg-thinking>Memproses...</tg-thinking>';

  return safeApi(
    token,
    'sendRichMessageDraft',
    {
      chat_id: chatId,
      draft_id: draftId,
      rich_message: { html },
      ...extra,
    },
    'sendRichMessageDraft'
  );
}

// Mengirim preview draft teks ringan memakai sendMessageDraft
export async function sendTextDraft(token, chatId, draftId, text = '', extra = {}) {
  return safeApi(
    token,
    'sendMessageDraft',
    {
      chat_id: chatId,
      draft_id: draftId,
      text,
      ...extra,
    },
    'sendMessageDraft'
  );
}

export function makeDraftId() {
  return Math.floor(100000 + Math.random() * 900000000);
}

export function isUserBlockedError(err) {
  const code = err?.code;
  const text = String(err?.description || err?.message || '').toLowerCase();
  return (
    code === 403 ||
    text.includes('bot was blocked') ||
    text.includes('user is deactivated') ||
    text.includes('chat not found') ||
    text.includes("bot can't initiate conversation")
  );
}

export function isThreadNotFoundError(err) {
  const text = String(err?.description || err?.message || '').toLowerCase();
  return (
    text.includes('message thread not found') ||
    text.includes('topic_deleted') ||
    text.includes('topic not found')
  );
}

export function isTopicClosedError(err) {
  const text = String(err?.description || err?.message || '').toLowerCase();
  return text.includes('topic_closed');
}

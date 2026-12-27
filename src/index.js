import { callApi, safeApi } from './lib/tg.js';
import {
  deriveMotherWebhookSecret,
  timingSafeEqualStr,
  decryptBotToken,
} from './lib/crypto.js';
import { getChildBotById, cleanupExpiredData } from './lib/db.js';
import { handleMotherUpdate } from './mother/handler.js';
import { handleChildUpdate } from './child/handler.js';

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const baseOrigin = url.origin;

    // 1. Health check endpoint
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      return jsonResponse({
        ok: true,
        service: 'reply-bot-induk',
        status: 'ready',
      });
    }

    // 2. One-click Setup Endpoint untuk mengaktifkan webhook & menu Bot Induk
    // Buka di browser: https://<nama-worker>.workers.dev/setup?key=<SETUP_SECRET>
    if (request.method === 'GET' && url.pathname === '/setup') {
      if (!env.MOTHER_BOT_TOKEN || !env.SETUP_SECRET) {
        return jsonResponse(
          {
            ok: false,
            error: 'Set MOTHER_BOT_TOKEN dan SETUP_SECRET terlebih dahulu di Cloudflare Worker Secrets.',
          },
          500
        );
      }

      const providedKey = url.searchParams.get('key') || '';
      if (!timingSafeEqualStr(providedKey, String(env.SETUP_SECRET))) {
        return jsonResponse({ ok: false, error: 'Unauthorized setup key.' }, 401);
      }

      const me = await callApi(env.MOTHER_BOT_TOKEN, 'getMe');
      const motherSecret = await deriveMotherWebhookSecret(env.MOTHER_BOT_TOKEN);
      const webhookUrl = `${baseOrigin}/wh/mother`;

      await callApi(env.MOTHER_BOT_TOKEN, 'setWebhook', {
        url: webhookUrl,
        secret_token: motherSecret,
        allowed_updates: ['message', 'callback_query', 'managed_bot'],
      });

      await safeApi(
        env.MOTHER_BOT_TOKEN,
        'setMyCommands',
        {
          commands: [
            { command: 'start', description: 'Buka Reply Bot Console' },
            { command: 'bots', description: 'Daftar bot anak Anda (My Bots)' },
            { command: 'add', description: 'Hubungkan bot anak baru (Add Bot)' },
            { command: 'cancel', description: 'Batalkan input saat ini' },
          ],
          scope: { type: 'all_private_chats' },
        },
        'mother-setMyCommands'
      );

      return jsonResponse({
        ok: true,
        mother_bot: {
          id: me.id,
          username: me.username,
          first_name: me.first_name,
        },
        webhook_url: webhookUrl,
        message: 'Bot Induk berhasil diaktifkan. Silakan buka /start di Telegram.',
      });
    }

    // 3. Webhook Bot Induk (Mother Bot)
    if (request.method === 'POST' && url.pathname === '/wh/mother') {
      if (!env.MOTHER_BOT_TOKEN) {
        return jsonResponse({ ok: false }, 500);
      }
      const expectedSecret = await deriveMotherWebhookSecret(env.MOTHER_BOT_TOKEN);
      const headerSecret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
      if (!timingSafeEqualStr(headerSecret, expectedSecret)) {
        return jsonResponse({ ok: false, error: 'Forbidden' }, 403);
      }

      const update = await request.json().catch(() => null);
      if (update) {
        ctx.waitUntil(
          handleMotherUpdate(update, baseOrigin, env, ctx).catch((err) =>
            console.error('[MotherWebhookError]', err)
          )
        );
      }
      return jsonResponse({ ok: true });
    }

    // 4. Webhook Multi-Tenant Bot Anak (/wh/child/:botId)
    const childMatch =
      request.method === 'POST' && url.pathname.match(/^\/wh\/child\/(\d+)$/);
    if (childMatch) {
      const botId = Number(childMatch[1]);
      const botRecord = await getChildBotById(env.DB, botId);
      if (!botRecord || !Number(botRecord.is_active)) {
        return jsonResponse({ ok: true, ignored: 'unknown_or_inactive_bot' });
      }

      const headerSecret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
      if (!timingSafeEqualStr(headerSecret, String(botRecord.webhook_secret))) {
        return jsonResponse({ ok: false, error: 'Forbidden' }, 403);
      }

      const update = await request.json().catch(() => null);
      if (update) {
        ctx.waitUntil(
          (async () => {
            const childToken = await decryptBotToken(
              botRecord.token_cipher,
              env.ENCRYPTION_KEY
            );
            await handleChildUpdate(update, botRecord, childToken, env, ctx);
          })().catch((err) => console.error(`[ChildWebhookError:${botId}]`, err))
        );
      }
      return jsonResponse({ ok: true });
    }

    return jsonResponse({ ok: false, error: 'Not Found' }, 404);
  },

  // Cron harian pembersihan link pesan lama (>30 hari) & cache rate-limit kedaluwarsa
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(cleanupExpiredData(env.DB, 30));
  },
};

import {
  callApi,
  safeApi,
  sendRich,
  editRich,
  sendRichDraft,
  makeDraftId,
  escapeHtml,
  isUserBlockedError,
} from '../lib/tg.js';
import {
  generateRandomSecret,
  encryptBotToken,
  decryptBotToken,
} from '../lib/crypto.js';
import {
  DEFAULT_CHILD_START,
  BROADCAST_BATCH_SIZE,
  getChildBotById,
  listChildBotsByOwner,
  getOwnerOverview,
  upsertChildBot,
  updateChildBotSettings,
  deleteChildBot,
  getOwnerSession,
  setOwnerSession,
  clearOwnerSession,
  getChildBotStats,
  getBroadcastBatch,
  updateChildUser,
} from '../lib/db.js';
import {
  renderMotherHome,
  renderAddBotPrompt,
  renderBotConnectedSuccess,
  renderMyBotsList,
  renderBotControlPanel,
  renderGroupConfigView,
  renderManualGroupPrompt,
  renderStartMessageView,
  renderStartEditPrompt,
  renderOfflineModeView,
  renderOfflineEditPrompt,
  renderStatsStationView,
  renderBroadcastPrompt,
  renderBroadcastConfirm,
  renderBroadcastProgressTable,
  renderDisconnectConfirm,
} from '../lib/views.js';

const TOKEN_REGEX = /^\d{6,15}:[A-Za-z0-9_-]{30,}$/;

function extractMotherBotId(motherToken) {
  const head = String(motherToken || '').split(':')[0];
  return Number(head) || 0;
}

export async function configureChildGroupMenu(childToken, groupId) {
  const groupAdminCmds = [
    { command: 'info', description: 'Profil dan status pengguna di topic ini' },
    { command: 'note', description: 'Simpan atau lihat catatan internal' },
    { command: 'ban', description: 'Blokir pengguna dari bot' },
    { command: 'unban', description: 'Cabut blokir pengguna' },
    { command: 'del', description: 'Hapus pesan di grup dan chat user (reply)' },
    { command: 'close', description: 'Tutup topic pengguna' },
    { command: 'reopen', description: 'Buka kembali topic pengguna' },
    { command: 'link', description: 'Hubungkan topic ke ID pengguna' },
    { command: 'broadcast', description: 'Kirim siaran dari grup' },
    { command: 'stats', description: 'Lihat metrik pengguna bot' },
    { command: 'help', description: 'Daftar perintah admin grup' },
  ];

  await safeApi(
    childToken,
    'setMyCommands',
    {
      commands: groupAdminCmds,
      scope: { type: 'chat_administrators', chat_id: groupId },
    },
    'child-setGroupAdminMenu'
  );
}

async function registerAndConnectChildToken({
  rawToken,
  ownerId,
  chatId,
  motherToken,
  baseOrigin,
  env,
}) {
  const draftId = makeDraftId();
  await sendRichDraft(
    motherToken,
    chatId,
    draftId,
    'Memvalidasi token bot pada server Telegram...'
  );

  let me;
  try {
    me = await callApi(rawToken, 'getMe');
  } catch (err) {
    await sendRich(
      motherToken,
      chatId,
      [
        '<h3>Token Invalid</h3>',
        `<p>Telegram menolak token tersebut (<code>${escapeHtml(err.description || 'Unauthorized')}</code>). Pastikan token disalin utuh dari <code>@BotFather</code>.</p>`,
        '<tg-button-row align="left"><tg-button type="callback_data" style="primary" data="m:add">Try Again</tg-button><tg-button type="callback_data" style="link" data="m:home">Back</tg-button></tg-button-row>',
      ].join('\n')
    );
    return;
  }

  if (Number(me.id) === extractMotherBotId(motherToken)) {
    await sendRich(
      motherToken,
      chatId,
      [
        '<h3>Action Refused</h3>',
        '<p>Token yang Anda kirimkan adalah token <b>Bot Induk</b> sendiri. Gunakan token bot lain sebagai Bot Anak.</p>',
        '<tg-button-row align="left"><tg-button type="callback_data" style="link" data="m:home">Back to Console</tg-button></tg-button-row>',
      ].join('\n')
    );
    return;
  }

  // Cegah pengambilalihan bot milik user lain yang masih aktif kecuali token memang dipegang pemilik
  await sendRichDraft(
    motherToken,
    chatId,
    draftId,
    `Mengaktifkan webhook dan menu perintah untuk @${me.username}...`
  );

  const webhookSecret = generateRandomSecret(24);
  const webhookUrl = `${baseOrigin}/wh/child/${me.id}`;

  try {
    await callApi(rawToken, 'setWebhook', {
      url: webhookUrl,
      secret_token: webhookSecret,
      allowed_updates: [
        'message',
        'edited_message',
        'message_reaction',
        'my_chat_member',
      ],
    });
  } catch (err) {
    await sendRich(
      motherToken,
      chatId,
      [
        '<h3>Webhook Configuration Failed</h3>',
        `<p>Gagal mendaftarkan webhook untuk <code>@${escapeHtml(me.username)}</code>: <code>${escapeHtml(err.description || err.message)}</code></p>`,
        '<tg-button-row align="left"><tg-button type="callback_data" style="link" data="m:home">Back</tg-button></tg-button-row>',
      ].join('\n')
    );
    return;
  }

  await safeApi(
    rawToken,
    'setMyCommands',
    {
      commands: [{ command: 'start', description: 'Mulai percakapan' }],
      scope: { type: 'all_private_chats' },
    },
    'child-setPrivateMenu'
  );

  const tokenCipher = await encryptBotToken(rawToken, env.ENCRYPTION_KEY);
  const saved = await upsertChildBot(env.DB, {
    botId: me.id,
    ownerId,
    username: me.username || `bot_${me.id}`,
    firstName: me.first_name || 'Reply Bot',
    tokenCipher,
    webhookSecret,
  });

  await clearOwnerSession(env.DB, ownerId);
  await sendRich(motherToken, chatId, renderBotConnectedSuccess(saved));
}

async function runMotherBroadcastTask({
  bot,
  childToken,
  motherToken,
  ownerChatId,
  broadcastText,
  totalTarget,
  env,
}) {
  const draftId = makeDraftId();
  let cursor = 0;
  let sent = 0;
  let blocked = 0;
  let failed = 0;

  await sendRichDraft(
    motherToken,
    ownerChatId,
    draftId,
    `Mengirimkan siaran pada @${bot.username}...`,
    renderBroadcastProgressTable({
      processed: 0,
      total: totalTarget,
      sent: 0,
      blocked: 0,
      failed: 0,
    })
  );

  for (;;) {
    const userIds = await getBroadcastBatch(
      env.DB,
      bot.bot_id,
      cursor,
      BROADCAST_BATCH_SIZE
    );
    if (!userIds.length) break;

    for (const uid of userIds) {
      try {
        await callApi(childToken, 'sendMessage', {
          chat_id: uid,
          text: broadcastText,
        });
        sent += 1;
        cursor = uid;
      } catch (err) {
        const retryAfter = Number(err?.parameters?.retry_after || 0);
        if (retryAfter > 0 && retryAfter <= 15) {
          await new Promise((r) => setTimeout(r, retryAfter * 1000));
          try {
            await callApi(childToken, 'sendMessage', {
              chat_id: uid,
              text: broadcastText,
            });
            sent += 1;
            cursor = uid;
            continue;
          } catch (retryErr) {
            if (isUserBlockedError(retryErr)) {
              blocked += 1;
              await updateChildUser(env.DB, bot.bot_id, uid, { isBlocked: 1 });
            } else {
              failed += 1;
            }
            cursor = uid;
            continue;
          }
        }

        if (isUserBlockedError(err)) {
          blocked += 1;
          await updateChildUser(env.DB, bot.bot_id, uid, { isBlocked: 1 });
        } else {
          failed += 1;
        }
        cursor = uid;
      }
    }

    const processed = sent + blocked + failed;
    await sendRichDraft(
      motherToken,
      ownerChatId,
      draftId,
      `Menyiarkan pesan ke pelanggan @${bot.username} (${processed}/${totalTarget})...`,
      renderBroadcastProgressTable({
        processed,
        total: totalTarget,
        sent,
        blocked,
        failed,
      })
    );
  }

  const processed = sent + blocked + failed;
  const finalHtml = [
    renderBroadcastProgressTable({
      processed,
      total: Math.max(totalTarget, processed),
      sent,
      blocked,
      failed,
      done: true,
    }),
    `<footer>Siaran pada @${escapeHtml(bot.username)} selesai diproses.</footer>`,
    `<tg-button-row align="left"><tg-button type="callback_data" style="primary" data="b:view:${bot.bot_id}">Back to Bot Panel</tg-button></tg-button-row>`,
  ].join('\n');

  await sendRich(motherToken, ownerChatId, finalHtml);
}

export async function handleMotherUpdate(update, baseOrigin, env, ctx) {
  const motherToken = env.MOTHER_BOT_TOKEN;

  // Dukungan native ManagedBotUpdated (Bot API 10.x) bila user membuat bot baru langsung lewat Telegram
  if (update.managed_bot && update.managed_bot.user && update.managed_bot.bot) {
    const ownerId = update.managed_bot.user.id;
    const managedBotId = update.managed_bot.bot.id;
    const fetchedToken = await safeApi(
      motherToken,
      'getManagedBotToken',
      { user_id: managedBotId },
      'getManagedBotToken'
    );
    if (fetchedToken) {
      await registerAndConnectChildToken({
        rawToken: fetchedToken,
        ownerId,
        chatId: ownerId,
        motherToken,
        baseOrigin,
        env,
      });
    }
    return;
  }

  if (update.callback_query) {
    await handleMotherCallback(update.callback_query, baseOrigin, env, ctx);
    return;
  }

  if (update.message) {
    await handleMotherMessage(update.message, baseOrigin, env, ctx);
  }
}

async function requireOwnedBot(db, botId, ownerId) {
  const bot = await getChildBotById(db, botId);
  if (!bot || Number(bot.owner_id) !== Number(ownerId)) return null;
  return bot;
}

async function handleMotherCallback(cb, baseOrigin, env, ctx) {
  const motherToken = env.MOTHER_BOT_TOKEN;
  const userId = cb.from?.id;
  const chatId = cb.message?.chat?.id;
  const messageId = cb.message?.message_id;
  const data = String(cb.data || '');

  await safeApi(
    motherToken,
    'answerCallbackQuery',
    { callback_query_id: cb.id },
    'answerCallbackQuery'
  );

  if (!userId || !chatId || !messageId) return;

  const renderInPlace = async (html) => {
    const edited = await editRich(motherToken, chatId, messageId, html);
    if (!edited) {
      await sendRich(motherToken, chatId, html);
    }
  };

  if (data === 'm:home') {
    await clearOwnerSession(env.DB, userId);
    const overview = await getOwnerOverview(env.DB, userId);
    await renderInPlace(renderMotherHome(overview));
    return;
  }

  if (data === 'm:add') {
    await setOwnerSession(env.DB, userId, 'await_token', null, {});
    await renderInPlace(renderAddBotPrompt());
    return;
  }

  if (data.startsWith('m:list:')) {
    await clearOwnerSession(env.DB, userId);
    const page = Number(data.split(':')[2] || 0) || 0;
    const bots = await listChildBotsByOwner(env.DB, userId);
    await renderInPlace(renderMyBotsList(bots, page));
    return;
  }

  const parts = data.split(':');
  if (parts[0] !== 'b') return;

  const action = parts[1];
  const botId = Number(parts[2] || 0);
  const bot = await requireOwnedBot(env.DB, botId, userId);

  if (!bot) {
    const bots = await listChildBotsByOwner(env.DB, userId);
    await renderInPlace(renderMyBotsList(bots, 0));
    return;
  }

  if (action === 'view') {
    await clearOwnerSession(env.DB, userId);
    const stats = await getChildBotStats(env.DB, bot.bot_id);
    await renderInPlace(renderBotControlPanel(bot, stats));
    return;
  }

  if (action === 'grp') {
    await clearOwnerSession(env.DB, userId);
    await renderInPlace(renderGroupConfigView(bot));
    return;
  }

  if (action === 'grpid') {
    await setOwnerSession(env.DB, userId, 'await_group_id', bot.bot_id, {});
    await renderInPlace(renderManualGroupPrompt(bot));
    return;
  }

  if (action === 'grpunlink') {
    const updated = await updateChildBotSettings(env.DB, bot.bot_id, {
      groupId: null,
      groupTitle: '',
    });
    await renderInPlace(renderGroupConfigView(updated));
    return;
  }

  if (action === 'start') {
    await clearOwnerSession(env.DB, userId);
    await renderInPlace(renderStartMessageView(bot));
    return;
  }

  if (action === 'startedit') {
    await setOwnerSession(env.DB, userId, 'await_start_text', bot.bot_id, {});
    await renderInPlace(renderStartEditPrompt(bot));
    return;
  }

  if (action === 'startreset') {
    const updated = await updateChildBotSettings(env.DB, bot.bot_id, {
      startMessage: DEFAULT_CHILD_START,
    });
    await renderInPlace(renderStartMessageView(updated));
    return;
  }

  if (action === 'off') {
    await clearOwnerSession(env.DB, userId);
    await renderInPlace(renderOfflineModeView(bot));
    return;
  }

  if (action === 'offedit') {
    await setOwnerSession(env.DB, userId, 'await_offline_text', bot.bot_id, {});
    await renderInPlace(renderOfflineEditPrompt(bot));
    return;
  }

  if (action === 'offclear') {
    const updated = await updateChildBotSettings(env.DB, bot.bot_id, {
      offlineMessage: '',
    });
    await renderInPlace(renderOfflineModeView(updated));
    return;
  }

  if (action === 'stat') {
    await clearOwnerSession(env.DB, userId);
    const stats = await getChildBotStats(env.DB, bot.bot_id);
    await renderInPlace(renderStatsStationView(bot, stats));
    return;
  }

  if (action === 'bc') {
    const stats = await getChildBotStats(env.DB, bot.bot_id);
    if (stats.activeUsers > 0) {
      await setOwnerSession(env.DB, userId, 'await_broadcast_text', bot.bot_id, {});
    } else {
      await clearOwnerSession(env.DB, userId);
    }
    await renderInPlace(renderBroadcastPrompt(bot, stats));
    return;
  }

  if (action === 'bcconfirm') {
    const session = await getOwnerSession(env.DB, userId);
    const broadcastText = session?.payload?.text;
    if (!broadcastText || Number(session?.targetBotId) !== bot.bot_id) {
      const stats = await getChildBotStats(env.DB, bot.bot_id);
      await renderInPlace(renderBotControlPanel(bot, stats));
      return;
    }

    await clearOwnerSession(env.DB, userId);
    const stats = await getChildBotStats(env.DB, bot.bot_id);
    const childToken = await decryptBotToken(bot.token_cipher, env.ENCRYPTION_KEY);

    await renderInPlace(
      [
        `<h3>Broadcast Queued &mdash; @${escapeHtml(bot.username)}</h3>`,
        `<p>Pengiriman pesan ke <b>${stats.activeUsers} pengguna aktif</b> sedang berlangsung di latar belakang. Pantau progres melalui draft di bawah.</p>`,
      ].join('\n')
    );

    ctx.waitUntil(
      runMotherBroadcastTask({
        bot,
        childToken,
        motherToken,
        ownerChatId: chatId,
        broadcastText,
        totalTarget: stats.activeUsers,
        env,
      })
    );
    return;
  }

  if (action === 'disc') {
    await clearOwnerSession(env.DB, userId);
    const stats = await getChildBotStats(env.DB, bot.bot_id);
    await renderInPlace(renderDisconnectConfirm(bot, stats));
    return;
  }

  if (action === 'discexec') {
    const mode = parts[3] === 'purge' ? 'purge' : 'keep';
    const draftId = makeDraftId();
    await sendRichDraft(
      motherToken,
      chatId,
      draftId,
      `Mencabut webhook dan memutus sambungan @${bot.username}...`
    );

    try {
      const childToken = await decryptBotToken(bot.token_cipher, env.ENCRYPTION_KEY);
      if (childToken) {
        await safeApi(
          childToken,
          'deleteWebhook',
          { drop_pending_updates: false },
          'child-deleteWebhook'
        );
      }
    } catch (err) {
      console.error('[Disconnect decrypt error]', err?.message || err);
    }

    await deleteChildBot(env.DB, bot.bot_id, { purgeData: mode === 'purge' });
    await clearOwnerSession(env.DB, userId);

    await renderInPlace(
      [
        '<h3>Bot Disconnected</h3>',
        `<p>Instance <code>@${escapeHtml(bot.username)}</code> telah diputus dari sistem${mode === 'purge' ? ' beserta seluruh data penggunanya' : ' (data pemetaan topic tetap disimpan)'}.</p>`,
        '<tg-button-row align="left"><tg-button type="callback_data" style="primary" data="m:list:0">My Bots</tg-button><tg-button type="callback_data" style="link" data="m:home">Console Home</tg-button></tg-button-row>',
      ].join('\n')
    );
  }
}

async function handleMotherMessage(msg, baseOrigin, env) {
  if (!msg || msg.chat?.type !== 'private') return;
  const motherToken = env.MOTHER_BOT_TOKEN;
  const userId = msg.from?.id;
  const chatId = msg.chat.id;
  if (!userId) return;

  const text = String(msg.text || '').trim();

  // Perintah navigasi cepat
  if (/^\/start(?:@\w+)?(?:\s|$)/i.test(text)) {
    await clearOwnerSession(env.DB, userId);
    const overview = await getOwnerOverview(env.DB, userId);
    await sendRich(motherToken, chatId, renderMotherHome(overview));
    return;
  }

  if (/^\/bots(?:@\w+)?$/i.test(text)) {
    await clearOwnerSession(env.DB, userId);
    const bots = await listChildBotsByOwner(env.DB, userId);
    await sendRich(motherToken, chatId, renderMyBotsList(bots, 0));
    return;
  }

  if (/^\/add(?:@\w+)?$/i.test(text)) {
    await setOwnerSession(env.DB, userId, 'await_token', null, {});
    await sendRich(motherToken, chatId, renderAddBotPrompt());
    return;
  }

  if (/^\/cancel(?:@\w+)?$/i.test(text)) {
    await clearOwnerSession(env.DB, userId);
    const overview = await getOwnerOverview(env.DB, userId);
    await sendRich(motherToken, chatId, renderMotherHome(overview));
    return;
  }

  // Deteksi langsung token BotFather (baik sedang di dalam menu Add Bot maupun langsung tempel)
  if (TOKEN_REGEX.test(text)) {
    await safeApi(
      motherToken,
      'deleteMessage',
      { chat_id: chatId, message_id: msg.message_id },
      'delete-raw-token-msg'
    );
    await registerAndConnectChildToken({
      rawToken: text,
      ownerId: userId,
      chatId,
      motherToken,
      baseOrigin,
      env,
    });
    return;
  }

  const session = await getOwnerSession(env.DB, userId);
  if (!session) {
    const overview = await getOwnerOverview(env.DB, userId);
    await sendRich(motherToken, chatId, renderMotherHome(overview));
    return;
  }

  if (session.state === 'await_token') {
    await sendRich(
      motherToken,
      chatId,
      [
        '<h3>Invalid Token Format</h3>',
        '<p>Format token tidak dikenali. Pastikan token berbentuk seperti <code>123456789:AAH...</code> dari <code>@BotFather</code>.</p>',
        '<tg-button-row align="left"><tg-button type="callback_data" style="link" data="m:home">Cancel</tg-button></tg-button-row>',
      ].join('\n')
    );
    return;
  }

  const bot = session.targetBotId
    ? await requireOwnedBot(env.DB, session.targetBotId, userId)
    : null;

  if (!bot) {
    await clearOwnerSession(env.DB, userId);
    const overview = await getOwnerOverview(env.DB, userId);
    await sendRich(motherToken, chatId, renderMotherHome(overview));
    return;
  }

  if (session.state === 'await_start_text') {
    if (!text) return;
    const trimmed = text.slice(0, 2000);
    const updated = await updateChildBotSettings(env.DB, bot.bot_id, {
      startMessage: trimmed,
    });
    await clearOwnerSession(env.DB, userId);
    await sendRich(motherToken, chatId, renderStartMessageView(updated));
    return;
  }

  if (session.state === 'await_offline_text') {
    if (!text) return;
    const trimmed = text.slice(0, 2000);
    const updated = await updateChildBotSettings(env.DB, bot.bot_id, {
      offlineMessage: trimmed,
    });
    await clearOwnerSession(env.DB, userId);
    await sendRich(motherToken, chatId, renderOfflineModeView(updated));
    return;
  }

  if (session.state === 'await_group_id') {
    if (!/^-100\d{5,}$/.test(text)) {
      await sendRich(
        motherToken,
        chatId,
        [
          '<h3>Invalid Group ID</h3>',
          '<p>ID Supergroup Forum harus diawali dengan <code>-100</code> diikuti deretan angka (contoh: <code>-1005707934372</code>).</p>',
          `<tg-button-row align="left"><tg-button type="callback_data" style="link" data="b:grp:${bot.bot_id}">Back</tg-button></tg-button-row>`,
        ].join('\n')
      );
      return;
    }

    const targetGroupId = Number(text);
    const draftId = makeDraftId();
    await sendRichDraft(
      motherToken,
      chatId,
      draftId,
      'Memeriksa status Forum Topics dan hak administrator di grup tersebut...'
    );

    const childToken = await decryptBotToken(bot.token_cipher, env.ENCRYPTION_KEY);
    let groupChat;
    try {
      groupChat = await callApi(childToken, 'getChat', { chat_id: targetGroupId });
    } catch {
      await sendRich(
        motherToken,
        chatId,
        [
          '<h3>Group Not Accessible</h3>',
          `<p>Bot <code>@${escapeHtml(bot.username)}</code> belum berada di dalam grup <code>${targetGroupId}</code>. Masukkan bot ke grup dan jadikan Administrator terlebih dahulu.</p>`,
          `<tg-button-row align="left"><tg-button type="callback_data" style="link" data="b:grp:${bot.bot_id}">Back</tg-button></tg-button-row>`,
        ].join('\n')
      );
      return;
    }

    if (groupChat.type !== 'supergroup' || !groupChat.is_forum) {
      await sendRich(
        motherToken,
        chatId,
        [
          '<h3>Topics Not Enabled</h3>',
          `<p>Grup <b>${escapeHtml(groupChat.title || String(targetGroupId))}</b> belum mengaktifkan fitur <b>Topics (Forum)</b>. Aktifkan Topics di pengaturan grup terlebih dahulu.</p>`,
          `<tg-button-row align="left"><tg-button type="callback_data" style="link" data="b:grp:${bot.bot_id}">Back</tg-button></tg-button-row>`,
        ].join('\n')
      );
      return;
    }

    const botMember = await safeApi(
      childToken,
      'getChatMember',
      { chat_id: targetGroupId, user_id: bot.bot_id },
      'verify-bot-member'
    );
    if (!botMember || botMember.status !== 'administrator' || !botMember.can_manage_topics) {
      await sendRich(
        motherToken,
        chatId,
        [
          '<h3>Missing Administrator Rights</h3>',
          `<p>Bot <code>@${escapeHtml(bot.username)}</code> wajib berstatus <b>Administrator</b> dengan izin <b>Manage Topics</b> aktif di grup <b>${escapeHtml(groupChat.title)}</b>.</p>`,
          `<tg-button-row align="left"><tg-button type="callback_data" style="link" data="b:grp:${bot.bot_id}">Back</tg-button></tg-button-row>`,
        ].join('\n')
      );
      return;
    }

    const ownerMember = await safeApi(
      childToken,
      'getChatMember',
      { chat_id: targetGroupId, user_id: userId },
      'verify-owner-member'
    );
    if (
      !ownerMember ||
      (ownerMember.status !== 'creator' && ownerMember.status !== 'administrator')
    ) {
      await sendRich(
        motherToken,
        chatId,
        [
          '<h3>Permission Denied</h3>',
          '<p>Anda harus berstatus Creator atau Administrator pada grup forum tersebut untuk menautkannya.</p>',
          `<tg-button-row align="left"><tg-button type="callback_data" style="link" data="b:grp:${bot.bot_id}">Back</tg-button></tg-button-row>`,
        ].join('\n')
      );
      return;
    }

    await configureChildGroupMenu(childToken, targetGroupId);
    const updated = await updateChildBotSettings(env.DB, bot.bot_id, {
      groupId: targetGroupId,
      groupTitle: groupChat.title || String(targetGroupId),
    });
    await clearOwnerSession(env.DB, userId);
    await sendRich(motherToken, chatId, renderGroupConfigView(updated));
    return;
  }

  if (session.state === 'await_broadcast_text') {
    if (!text) return;
    const stats = await getChildBotStats(env.DB, bot.bot_id);
    await setOwnerSession(env.DB, userId, 'confirm_broadcast', bot.bot_id, {
      text: text.slice(0, 4000),
    });
    await sendRich(
      motherToken,
      chatId,
      renderBroadcastConfirm(bot, text, stats.activeUsers)
    );
  }
}

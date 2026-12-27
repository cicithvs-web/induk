import {
  callApi,
  safeApi,
  sendRich,
  sendRichDraft,
  makeDraftId,
  escapeHtml,
  isUserBlockedError,
  isThreadNotFoundError,
  isTopicClosedError,
} from '../lib/tg.js';
import {
  OFFLINE_COOLDOWN_SEC,
  BROADCAST_BATCH_SIZE,
  updateChildBotSettings,
  getChildUserById,
  getChildUserByTopic,
  createChildUser,
  upsertChildTopicLink,
  updateChildUser,
  incrementChildUserMessages,
  getChildBotStats,
  getBroadcastBatch,
  saveChildMessageLink,
  findChildLinkByUserMsg,
  findChildLinkByGroupMsg,
  deleteChildLinkById,
  tryAcquireLock,
  releaseLock,
  checkChildRateLimit,
} from '../lib/db.js';
import {
  renderChildUserCard,
  renderChildGroupHelp,
  renderBroadcastProgressTable,
} from '../lib/views.js';
import { configureChildGroupMenu } from '../mother/handler.js';

const SERVICE_FIELDS = [
  'new_chat_members',
  'left_chat_member',
  'new_chat_title',
  'new_chat_photo',
  'delete_chat_photo',
  'group_chat_created',
  'supergroup_chat_created',
  'channel_chat_created',
  'message_auto_delete_timer_changed',
  'migrate_to_chat_id',
  'migrate_from_chat_id',
  'pinned_message',
  'forum_topic_created',
  'forum_topic_edited',
  'forum_topic_closed',
  'forum_topic_reopened',
  'general_forum_topic_hidden',
  'general_forum_topic_unhidden',
  'video_chat_scheduled',
  'video_chat_started',
  'video_chat_ended',
  'video_chat_participants_invited',
  'boost_added',
  'chat_background_set',
  'giveaway_created',
  'giveaway_completed',
  'write_access_allowed',
];

function isServiceMessage(msg) {
  if (!msg) return true;
  return SERVICE_FIELDS.some((f) => msg[f] !== undefined);
}

function hasMediaPayload(msg) {
  return Boolean(
    msg?.photo ||
      msg?.video ||
      msg?.document ||
      msg?.audio ||
      msg?.animation ||
      msg?.voice ||
      msg?.video_note
  );
}

function formatFullName(from) {
  if (!from) return 'Tanpa Nama';
  const full = [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
  return full || (from.username ? `@${from.username}` : `User ${from.id}`);
}

function makeTopicTitle(from) {
  const base = formatFullName(from).replace(/[\r\n\t]+/g, ' ').trim();
  const title = base || `User ${from?.id ?? 'Baru'}`;
  return title.length > 120 ? `${title.slice(0, 117)}...` : title;
}

function detectChatAction(msg) {
  if (msg.photo) return 'upload_photo';
  if (msg.video) return 'upload_video';
  if (msg.video_note) return 'upload_video_note';
  if (msg.document || msg.animation || msg.audio) return 'upload_document';
  if (msg.voice) return 'upload_voice';
  if (msg.sticker) return 'choose_sticker';
  if (msg.location || msg.venue) return 'find_location';
  return 'typing';
}

function isSameGroup(chatId, groupId) {
  return Boolean(groupId) && String(chatId) === String(groupId);
}

function isAnonymousGroupAdmin(msg, groupId) {
  return Boolean(msg?.sender_chat && isSameGroup(msg.sender_chat.id, groupId));
}

async function isAuthorizedChildAdmin(childToken, bot, msg) {
  if (isAnonymousGroupAdmin(msg, bot.group_id)) return true;
  const uid = msg?.from?.id;
  if (!uid) return false;
  if (Number(uid) === Number(bot.owner_id)) return true;
  if (!bot.group_id) return false;
  const member = await safeApi(
    childToken,
    'getChatMember',
    { chat_id: bot.group_id, user_id: uid },
    'child-getChatMember'
  );
  return Boolean(
    member && (member.status === 'administrator' || member.status === 'creator')
  );
}

// ================== ENTRY POINT BOT ANAK ==================

export async function handleChildUpdate(update, bot, childToken, env, ctx) {
  if (update.my_chat_member) {
    await handleChildChatMember(update.my_chat_member, bot, childToken, env);
    return;
  }

  if (update.message) {
    await handleChildMessage(update.message, bot, childToken, env, ctx);
    return;
  }

  if (update.edited_message) {
    await handleChildEditedMessage(update.edited_message, bot, childToken, env);
    return;
  }

  if (update.message_reaction) {
    await handleChildReaction(update.message_reaction, bot, childToken, env);
  }
}

// Otomatis menautkan Grup Forum saat Owner menambahkan Bot Anak lewat tombol Select Forum Group
async function handleChildChatMember(memberUpdate, bot, childToken, env) {
  const chat = memberUpdate.chat;
  const actorId = memberUpdate.from?.id;
  const newState = memberUpdate.new_chat_member;

  if (!chat || !actorId || Number(actorId) !== Number(bot.owner_id)) return;
  if (newState?.status !== 'administrator') return;

  if (chat.type !== 'supergroup' || !chat.is_forum) {
    if (env.MOTHER_BOT_TOKEN) {
      await sendRich(
        env.MOTHER_BOT_TOKEN,
        bot.owner_id,
        [
          `<h3>Topics Required &mdash; @${escapeHtml(bot.username)}</h3>`,
          `<p>Bot telah ditambahkan ke grup <b>${escapeHtml(chat.title || String(chat.id))}</b>, namun fitur <b>Topics (Forum)</b> belum diaktifkan pada grup tersebut.</p>`,
          '<p>Aktifkan Topics di pengaturan grup, lalu jalankan perintah <code>/connect</code> di dalam grup.</p>',
        ].join('\n')
      );
    }
    return;
  }

  if (!newState.can_manage_topics) {
    if (env.MOTHER_BOT_TOKEN) {
      await sendRich(
        env.MOTHER_BOT_TOKEN,
        bot.owner_id,
        [
          `<h3>Manage Topics Required &mdash; @${escapeHtml(bot.username)}</h3>`,
          `<p>Aktifkan izin <b>Manage Topics</b> untuk <code>@${escapeHtml(bot.username)}</code> pada grup <b>${escapeHtml(chat.title)}</b>, lalu ketik <code>/connect</code> di dalam grup.</p>`,
        ].join('\n')
      );
    }
    return;
  }

  await bindGroupToChildBot(bot, childToken, chat, env);
}

async function bindGroupToChildBot(bot, childToken, chat, env) {
  await updateChildBotSettings(env.DB, bot.bot_id, {
    groupId: chat.id,
    groupTitle: chat.title || String(chat.id),
  });
  await configureChildGroupMenu(childToken, chat.id);

  await sendRich(
    childToken,
    chat.id,
    [
      `<h4>Forum Group Connected &mdash; @${escapeHtml(bot.username)}</h4>`,
      `<p>Grup <b>${escapeHtml(chat.title || String(chat.id))}</b> kini aktif sebagai pusat balasan pesan pelanggan.</p>`,
      '<footer>Gunakan /help untuk melihat daftar perintah admin pada grup ini.</footer>',
    ].join('\n')
  );

  if (env.MOTHER_BOT_TOKEN) {
    await sendRich(
      env.MOTHER_BOT_TOKEN,
      bot.owner_id,
      [
        `<h3>Forum Group Linked &mdash; @${escapeHtml(bot.username)}</h3>`,
        '<table bordered compact>',
        '<tr><th>Parameter</th><th>Nilai</th></tr>',
        `<tr><td>Nama Grup</td><td><b>${escapeHtml(chat.title || 'Forum Group')}</b></td></tr>`,
        `<tr><td>Group ID</td><td><code>${chat.id}</code></td></tr>`,
        '<tr><td>Status Routing</td><td><b>Active</b></td></tr>',
        '</table>',
        `<tg-button-row align="left"><tg-button type="callback_data" style="primary" data="b:view:${bot.bot_id}">Open Bot Panel</tg-button></tg-button-row>`,
      ].join('\n')
    );
  }
}

async function handleChildMessage(msg, bot, childToken, env, ctx) {
  if (!msg || !msg.chat) return;

  // Sinkronisasi tutup/buka topic dari tombol UI Telegram
  if (
    msg.chat.type === 'supergroup' &&
    isSameGroup(msg.chat.id, bot.group_id) &&
    msg.message_thread_id &&
    (msg.forum_topic_closed !== undefined || msg.forum_topic_reopened !== undefined)
  ) {
    const topicUser = await getChildUserByTopic(
      env.DB,
      bot.bot_id,
      msg.message_thread_id
    );
    if (topicUser) {
      await updateChildUser(env.DB, bot.bot_id, topicUser.user_id, {
        isClosed: msg.forum_topic_closed !== undefined,
      });
    }
    return;
  }

  if (isServiceMessage(msg)) return;

  // Perintah /connect atau /id di grup mana pun tempat Bot Anak berada
  if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') {
    const trimmed = String(msg.text || '').trim();

    if (/^\/(?:connect|start@\w+\s+bind_\d+)(?:@\w+)?$/i.test(trimmed)) {
      const actorId = msg.from?.id;
      const isOwnerOrAnon =
        Number(actorId) === Number(bot.owner_id) ||
        (isAnonymousGroupAdmin(msg, msg.chat.id) && isSameGroup(msg.chat.id, bot.group_id));

      if (!isOwnerOrAnon) {
        const ownerCheck = await safeApi(
          childToken,
          'getChatMember',
          { chat_id: msg.chat.id, user_id: bot.owner_id },
          'connect-verify-owner'
        );
        if (
          !ownerCheck ||
          (ownerCheck.status !== 'creator' && ownerCheck.status !== 'administrator')
        ) {
          return;
        }
      }

      if (msg.chat.type !== 'supergroup' || !msg.chat.is_forum) {
        await sendRich(
          childToken,
          msg.chat.id,
          '<h4>Topics Not Enabled</h4><p>Aktifkan fitur <b>Topics (Forum)</b> pada pengaturan grup ini terlebih dahulu, lalu jalankan <code>/connect</code> kembali.</p>',
          msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}
        );
        return;
      }

      const botMember = await safeApi(
        childToken,
        'getChatMember',
        { chat_id: msg.chat.id, user_id: bot.bot_id },
        'connect-bot-member'
      );
      if (!botMember || botMember.status !== 'administrator' || !botMember.can_manage_topics) {
        await sendRich(
          childToken,
          msg.chat.id,
          '<h4>Missing Permission</h4><p>Jadikan bot sebagai <b>Administrator</b> dengan izin <b>Manage Topics</b> dan <b>Delete Messages</b> terlebih dahulu.</p>',
          msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}
        );
        return;
      }

      await bindGroupToChildBot(bot, childToken, msg.chat, env);
      return;
    }

    if (/^\/id(?:@\w+)?$/i.test(trimmed)) {
      await sendRich(
        childToken,
        msg.chat.id,
        [
          '<h4>Group Diagnostics</h4>',
          '<table bordered compact>',
          '<tr><th>Parameter</th><th>Nilai</th></tr>',
          `<tr><td>Chat ID</td><td><code>${msg.chat.id}</code></td></tr>`,
          `<tr><td>Tipe</td><td>${escapeHtml(msg.chat.type)}</td></tr>`,
          `<tr><td>Forum Topics</td><td><b>${msg.chat.is_forum ? 'Active' : 'Disabled'}</b></td></tr>`,
          `<tr><td>Terhubung ke Bot</td><td><b>${isSameGroup(msg.chat.id, bot.group_id) ? 'Yes' : 'No'}</b></td></tr>`,
          '</table>',
        ].join('\n'),
        msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}
      );
      return;
    }
  }

  if (msg.chat.type === 'private') {
    await handleChildPrivateMessage(msg, bot, childToken, env);
  } else if (msg.chat.type === 'supergroup' && isSameGroup(msg.chat.id, bot.group_id)) {
    await handleChildGroupMessage(msg, bot, childToken, env, ctx);
  }
}

// ================== PRIVATE USER -> FORUM TOPIC ==================

async function ensureUserTopic(from, bot, childToken, env, existingUser = null) {
  const userId = from.id;
  const fullname = formatFullName(from);
  const username = from.username || '-';
  const lockKey = `tlock:${bot.bot_id}:${userId}`;

  if (!existingUser) {
    const acquired = await tryAcquireLock(env.DB, lockKey, 15);
    if (!acquired) {
      // Tunggu sebentar jika foto album paralel sedang membuat topic pada saat bersamaan
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => setTimeout(r, 400));
        const ready = await getChildUserById(env.DB, bot.bot_id, userId);
        if (ready) return ready;
      }
    }
  }

  try {
    const topic = await safeApi(
      childToken,
      'createForumTopic',
      {
        chat_id: bot.group_id,
        name: makeTopicTitle(from),
      },
      'child-createForumTopic'
    );
    if (!topic) return null;

    const newTopicId = topic.message_thread_id;

    if (existingUser) {
      await updateChildUser(env.DB, bot.bot_id, userId, {
        topicId: newTopicId,
        fullname,
        username,
        isClosed: 0,
      });
      const updated = await getChildUserById(env.DB, bot.bot_id, userId);
      await sendRich(
        childToken,
        bot.group_id,
        renderChildUserCard(updated, { recreated: true }),
        { message_thread_id: newTopicId }
      );
      return updated;
    }

    const saved = await createChildUser(env.DB, {
      botId: bot.bot_id,
      userId,
      topicId: newTopicId,
      fullname,
      username,
    });

    if (saved && Number(saved.topic_id) !== Number(newTopicId)) {
      await safeApi(
        childToken,
        'deleteForumTopic',
        { chat_id: bot.group_id, message_thread_id: newTopicId },
        'cleanup-dup-topic'
      );
      return saved;
    }

    if (saved) {
      await sendRich(childToken, bot.group_id, renderChildUserCard(saved), {
        message_thread_id: newTopicId,
      });
    }
    return saved;
  } finally {
    if (!existingUser) {
      await releaseLock(env.DB, lockKey);
    }
  }
}

async function handleChildPrivateMessage(msg, bot, childToken, env) {
  const userId = msg.from?.id;
  if (!userId) return;

  if (msg.text && /^\/start(?:@\w+)?(?:\s|$)/i.test(msg.text.trim())) {
    await safeApi(
      childToken,
      'sendMessage',
      { chat_id: msg.chat.id, text: bot.start_message },
      'child-start'
    );
    return;
  }

  if (msg.text && msg.text.startsWith('/')) return;

  if (!bot.group_id) {
    await safeApi(
      childToken,
      'sendMessage',
      {
        chat_id: msg.chat.id,
        text: 'Layanan pesan sedang dalam tahap konfigurasi oleh pemilik bot.',
      },
      'child-no-group'
    );
    return;
  }

  if (Number(userId) !== Number(bot.owner_id)) {
    const rl = await checkChildRateLimit(
      env.DB,
      bot.bot_id,
      userId,
      msg.media_group_id || null
    );
    if (rl.limited) {
      if (rl.shouldWarn) {
        await safeApi(
          childToken,
          'sendMessage',
          {
            chat_id: msg.chat.id,
            text: 'Pengiriman pesan terlalu cepat. Mohon tunggu beberapa detik.',
          },
          'child-rl-warn'
        );
      }
      return;
    }
  }

  let user = await getChildUserById(env.DB, bot.bot_id, userId);
  if (user && Number(user.is_banned)) return;

  if (!user) {
    user = await ensureUserTopic(msg.from, bot, childToken, env);
    if (!user) {
      await safeApi(
        childToken,
        'sendMessage',
        {
          chat_id: msg.chat.id,
          text: 'Terjadi kendala saat meneruskan pesan. Silakan coba sesaat lagi.',
        },
        'child-topic-fail'
      );
      return;
    }
  } else {
    const currentName = formatFullName(msg.from);
    const currentUsername = msg.from.username || '-';
    if (user.fullname !== currentName || user.username !== currentUsername) {
      await updateChildUser(env.DB, bot.bot_id, userId, {
        fullname: currentName,
        username: currentUsername,
      });
      if (Number(bot.auto_rename_topic) && user.fullname !== currentName) {
        await safeApi(
          childToken,
          'editForumTopic',
          {
            chat_id: bot.group_id,
            message_thread_id: user.topic_id,
            name: makeTopicTitle(msg.from),
          },
          'child-rename-topic'
        );
      }
      user = { ...user, fullname: currentName, username: currentUsername };
    }

    if (Number(user.is_closed)) {
      await safeApi(
        childToken,
        'reopenForumTopic',
        { chat_id: bot.group_id, message_thread_id: user.topic_id },
        'child-proactive-reopen'
      );
      await updateChildUser(env.DB, bot.bot_id, userId, { isClosed: 0 });
      user = { ...user, is_closed: 0 };
    }
  }

  const copyPayload = {
    chat_id: bot.group_id,
    from_chat_id: msg.chat.id,
    message_id: msg.message_id,
    message_thread_id: user.topic_id,
  };

  if (msg.reply_to_message) {
    const link = await findChildLinkByUserMsg(
      env.DB,
      bot.bot_id,
      userId,
      msg.reply_to_message.message_id
    );
    if (link) {
      copyPayload.reply_parameters = {
        message_id: link.group_msg_id,
        allow_sending_without_reply: true,
      };
    }
  }

  await safeApi(
    childToken,
    'sendChatAction',
    {
      chat_id: bot.group_id,
      message_thread_id: user.topic_id,
      action: detectChatAction(msg),
    },
    'child-typing-group'
  );

  let sent = null;
  try {
    sent = await callApi(childToken, 'copyMessage', copyPayload);
  } catch (err) {
    if (isThreadNotFoundError(err)) {
      const recreated = await ensureUserTopic(msg.from, bot, childToken, env, user);
      if (recreated) {
        copyPayload.message_thread_id = recreated.topic_id;
        delete copyPayload.reply_parameters;
        sent = await safeApi(childToken, 'copyMessage', copyPayload, 'retry-recreated');
      }
    } else if (isTopicClosedError(err)) {
      await safeApi(
        childToken,
        'reopenForumTopic',
        { chat_id: bot.group_id, message_thread_id: user.topic_id },
        'retry-reopen'
      );
      await updateChildUser(env.DB, bot.bot_id, userId, { isClosed: 0 });
      sent = await safeApi(childToken, 'copyMessage', copyPayload, 'retry-after-reopen');
    } else {
      console.error('[Child copy-to-group]', err?.description || err);
    }
  }

  if (sent) {
    await saveChildMessageLink(
      env.DB,
      bot.bot_id,
      userId,
      msg.message_id,
      sent.message_id
    );
    await incrementChildUserMessages(env.DB, bot.bot_id, userId);
  }

  if (bot.offline_message && bot.offline_message.trim()) {
    const firstNotice = await tryAcquireLock(
      env.DB,
      `off:${bot.bot_id}:${userId}`,
      OFFLINE_COOLDOWN_SEC
    );
    if (firstNotice) {
      await safeApi(
        childToken,
        'sendMessage',
        { chat_id: msg.chat.id, text: bot.offline_message },
        'child-offline-reply'
      );
    }
  }
}

// ================== FORUM TOPIC -> PRIVATE USER ==================

async function handleChildGroupMessage(msg, bot, childToken, env, ctx) {
  if (msg.from?.is_bot && !isAnonymousGroupAdmin(msg, bot.group_id)) return;

  const rawCommand = String(msg.text || msg.caption || '').trim();
  if (rawCommand.startsWith('/')) {
    await handleChildGroupCommand(msg, rawCommand, bot, childToken, env, ctx);
    return;
  }

  const threadId = msg.message_thread_id;
  if (!threadId || threadId === 1) return;

  const user = await getChildUserByTopic(env.DB, bot.bot_id, threadId);
  if (!user) {
    const warnOnce = await tryAcquireLock(
      env.DB,
      `unlinked:${bot.bot_id}:${threadId}`,
      300
    );
    if (warnOnce) {
      await sendRich(
        childToken,
        bot.group_id,
        '<h4>Unlinked Topic</h4><p>Topic ini belum terhubung ke pengguna mana pun di database. Gunakan <code>/link &lt;user_id&gt;</code> untuk menautkannya atau tunggu pengguna mengirim pesan baru.</p>',
        { message_thread_id: threadId }
      );
    }
    return;
  }

  const copyPayload = {
    chat_id: user.user_id,
    from_chat_id: bot.group_id,
    message_id: msg.message_id,
  };

  if (msg.reply_to_message) {
    const link = await findChildLinkByGroupMsg(
      env.DB,
      bot.bot_id,
      msg.reply_to_message.message_id
    );
    if (link) {
      copyPayload.reply_parameters = {
        message_id: link.user_msg_id,
        allow_sending_without_reply: true,
      };
    }
  }

  await safeApi(
    childToken,
    'sendChatAction',
    { chat_id: user.user_id, action: detectChatAction(msg) },
    'child-typing-user'
  );

  try {
    const sent = await callApi(childToken, 'copyMessage', copyPayload);
    if (sent) {
      await saveChildMessageLink(
        env.DB,
        bot.bot_id,
        user.user_id,
        sent.message_id,
        msg.message_id
      );
      if (Number(user.is_blocked)) {
        await updateChildUser(env.DB, bot.bot_id, user.user_id, { isBlocked: 0 });
      }
    }
  } catch (err) {
    if (isUserBlockedError(err)) {
      await updateChildUser(env.DB, bot.bot_id, user.user_id, { isBlocked: 1 });
      await sendRich(
        childToken,
        bot.group_id,
        '<h4>Delivery Failed</h4><p>Pesan tidak terkirim karena pengguna telah memblokir bot.</p>',
        { message_thread_id: threadId }
      );
    } else {
      await sendRich(
        childToken,
        bot.group_id,
        `<h4>Delivery Error</h4><p>Gagal meneruskan pesan: <code>${escapeHtml(err.description || 'Unknown error')}</code></p>`,
        { message_thread_id: threadId }
      );
    }
  }
}

async function handleChildGroupCommand(msg, rawText, bot, childToken, env, ctx) {
  const match = rawText.match(/^\/([a-zA-Z0-9_]+)(?:@\w+)?(?:\s+([\s\S]+))?$/);
  if (!match) return;

  const cmd = match[1].toLowerCase();
  const arg = (match[2] || '').trim();
  const threadId = msg.message_thread_id || null;

  const known = new Set([
    'help',
    'stats',
    'broadcast',
    'info',
    'note',
    'ban',
    'unban',
    'del',
    'close',
    'reopen',
    'link',
  ]);
  if (!known.has(cmd)) return;

  const replyRich = (html) =>
    sendRich(
      childToken,
      bot.group_id,
      html,
      threadId ? { message_thread_id: threadId } : {}
    );

  const authorized = await isAuthorizedChildAdmin(childToken, bot, msg);
  if (!authorized) {
    await replyRich('<h4>Access Denied</h4><p>Perintah ini hanya dapat dijalankan oleh administrator grup.</p>');
    return;
  }

  if (cmd === 'help') {
    await replyRich(renderChildGroupHelp(bot.username));
    return;
  }

  if (cmd === 'stats') {
    const s = await getChildBotStats(env.DB, bot.bot_id);
    await replyRich(
      [
        `<h4>Statistics &mdash; @${escapeHtml(bot.username)}</h4>`,
        '<table bordered striped compact>',
        '<tr><th>Metrik</th><th>Jumlah</th></tr>',
        `<tr><td>Total Pengguna</td><td><b>${s.totalUsers}</b></td></tr>`,
        `<tr><td>Pengguna Aktif</td><td><b>${s.activeUsers}</b></td></tr>`,
        `<tr><td>Memblokir Bot</td><td><b>${s.blockedUsers}</b></td></tr>`,
        `<tr><td>Diblokir Admin</td><td><b>${s.bannedUsers}</b></td></tr>`,
        `<tr><td>Total Pesan Masuk</td><td><b>${s.totalMessages}</b></td></tr>`,
        '</table>',
      ].join('\n')
    );
    return;
  }

  if (cmd === 'broadcast') {
    const replied = msg.reply_to_message;
    const directMedia = !replied && hasMediaPayload(msg);
    if (!arg && !replied && !directMedia) {
      await replyRich(
        '<h4>Broadcast Format</h4><p>Gunakan <code>/broadcast &lt;pesan&gt;</code>, reply pesan/media dengan <code>/broadcast</code>, atau kirim media dengan caption <code>/broadcast [caption]</code>.</p>'
      );
      return;
    }

    const s = await getChildBotStats(env.DB, bot.bot_id);
    if (s.activeUsers === 0) {
      await replyRich('<h4>No Active Subscribers</h4><p>Belum ada pengguna aktif untuk menerima broadcast.</p>');
      return;
    }

    await replyRich(
      `<h4>Broadcast Started</h4><p>Menyiarkan pesan ke <b>${s.activeUsers} pengguna aktif</b> di latar belakang.</p>`
    );

    const spec = replied
      ? { mode: 'copy', sourceMessageId: replied.message_id }
      : directMedia
        ? { mode: 'copy', sourceMessageId: msg.message_id, customCaption: arg }
        : { mode: 'text', text: arg };

    ctx.waitUntil(
      runGroupBroadcast({
        bot,
        childToken,
        spec,
        threadId,
        totalTarget: s.activeUsers,
        env,
      })
    );
    return;
  }

  if (!threadId || threadId === 1) {
    await replyRich(`<h4>Topic Required</h4><p>Perintah <code>/${escapeHtml(cmd)}</code> hanya dapat digunakan di dalam topic pengguna.</p>`);
    return;
  }

  if (cmd === 'link') {
    if (!/^\d+$/.test(arg)) {
      await replyRich('<h4>Link Format</h4><p>Gunakan format <code>/link &lt;user_id&gt;</code> (contoh: <code>/link 123456789</code>).</p>');
      return;
    }
    const targetUid = Number(arg);
    const chatInfo = await safeApi(
      childToken,
      'getChat',
      { chat_id: targetUid },
      'child-link-getChat'
    );
    const fullname = chatInfo
      ? formatFullName({ ...chatInfo, id: targetUid })
      : `User ${targetUid}`;
    const username = chatInfo?.username || '-';

    const { user: linked, conflictUser } = await upsertChildTopicLink(env.DB, {
      botId: bot.bot_id,
      userId: targetUid,
      topicId: threadId,
      fullname,
      username,
    });

    if (conflictUser) {
      await replyRich(
        `<h4>Topic Conflict</h4><p>Topic ini sudah terhubung dengan pengguna lain: <b>${escapeHtml(conflictUser.fullname)}</b> (<code>${conflictUser.user_id}</code>).</p>`
      );
      return;
    }

    await replyRich(renderChildUserCard(linked));
    return;
  }

  const user = await getChildUserByTopic(env.DB, bot.bot_id, threadId);
  if (!user) {
    await replyRich('<h4>Unlinked Topic</h4><p>Topic ini belum terhubung ke pengguna mana pun. Gunakan <code>/link &lt;user_id&gt;</code>.</p>');
    return;
  }

  if (cmd === 'info') {
    await replyRich(renderChildUserCard(user));
    return;
  }

  if (cmd === 'note') {
    if (!arg) {
      await replyRich(
        `<h4>Admin Note</h4><blockquote>${escapeHtml(user.admin_note || '(Kosong)')}</blockquote><footer>Ubah dengan /note &lt;catatan&gt; atau hapus dengan /note clear.</footer>`
      );
      return;
    }
    const nextNote = arg.toLowerCase() === 'clear' ? '' : arg;
    await updateChildUser(env.DB, bot.bot_id, user.user_id, { adminNote: nextNote });
    await replyRich(
      nextNote
        ? '<h4>Note Updated</h4><p>Catatan internal berhasil disimpan.</p>'
        : '<h4>Note Cleared</h4><p>Catatan internal telah dihapus.</p>'
    );
    return;
  }

  if (cmd === 'ban') {
    if (Number(user.user_id) === Number(bot.owner_id)) {
      await replyRich('<h4>Action Refused</h4><p>Pemilik bot tidak dapat diblokir.</p>');
      return;
    }
    await updateChildUser(env.DB, bot.bot_id, user.user_id, { isBanned: 1 });
    await replyRich(
      `<h4>User Banned</h4><p><b>${escapeHtml(user.fullname)}</b> (<code>${user.user_id}</code>) telah diblokir dari bot ini.</p>`
    );
    return;
  }

  if (cmd === 'unban') {
    await updateChildUser(env.DB, bot.bot_id, user.user_id, { isBanned: 0 });
    await replyRich(
      `<h4>User Unbanned</h4><p>Blokir untuk <b>${escapeHtml(user.fullname)}</b> (<code>${user.user_id}</code>) telah dicabut.</p>`
    );
    return;
  }

  if (cmd === 'del') {
    const replied = msg.reply_to_message;
    if (!replied) {
      await replyRich('<h4>Reply Required</h4><p>Reply pesan yang ingin dihapus lalu kirimkan <code>/del</code>.</p>');
      return;
    }
    const link = await findChildLinkByGroupMsg(env.DB, bot.bot_id, replied.message_id);
    if (!link) {
      await replyRich('<h4>Link Not Found</h4><p>Pesan tersebut tidak memiliki pasangan di chat pengguna.</p>');
      return;
    }

    const delUserOk = await safeApi(
      childToken,
      'deleteMessage',
      { chat_id: link.user_id, message_id: link.user_msg_id },
      'del-user'
    );
    await safeApi(
      childToken,
      'deleteMessage',
      { chat_id: bot.group_id, message_id: link.group_msg_id },
      'del-group'
    );
    await safeApi(
      childToken,
      'deleteMessage',
      { chat_id: bot.group_id, message_id: msg.message_id },
      'del-cmd'
    );
    await deleteChildLinkById(env.DB, link.id);

    if (!delUserOk) {
      await replyRich(
        '<h4>Partial Delete</h4><p>Pesan di grup telah dihapus, namun pesan di sisi pengguna gagal dihapus (kemungkinan sudah melewati batas 48 jam).</p>'
      );
    }
    return;
  }

  if (cmd === 'close') {
    await safeApi(
      childToken,
      'closeForumTopic',
      { chat_id: bot.group_id, message_thread_id: threadId },
      'child-closeTopic'
    );
    await updateChildUser(env.DB, bot.bot_id, user.user_id, { isClosed: 1 });
    if (arg) {
      await safeApi(
        childToken,
        'sendMessage',
        { chat_id: user.user_id, text: arg },
        'child-close-notify'
      );
    }
    return;
  }

  if (cmd === 'reopen') {
    await safeApi(
      childToken,
      'reopenForumTopic',
      { chat_id: bot.group_id, message_thread_id: threadId },
      'child-reopenTopic'
    );
    await updateChildUser(env.DB, bot.bot_id, user.user_id, { isClosed: 0 });
    await replyRich('<h4>Topic Reopened</h4><p>Topic pengguna dibuka kembali.</p>');
  }
}

async function runGroupBroadcast({
  bot,
  childToken,
  spec,
  threadId,
  totalTarget,
  env,
}) {
  let cursor = 0;
  let sent = 0;
  let blocked = 0;
  let failed = 0;

  for (;;) {
    const batch = await getBroadcastBatch(
      env.DB,
      bot.bot_id,
      cursor,
      BROADCAST_BATCH_SIZE
    );
    if (!batch.length) break;

    for (const uid of batch) {
      try {
        if (spec.mode === 'copy') {
          const params = {
            chat_id: uid,
            from_chat_id: bot.group_id,
            message_id: spec.sourceMessageId,
          };
          if (typeof spec.customCaption === 'string') {
            params.caption = spec.customCaption;
          }
          await callApi(childToken, 'copyMessage', params);
        } else {
          await callApi(childToken, 'sendMessage', {
            chat_id: uid,
            text: spec.text,
          });
        }
        sent += 1;
        cursor = uid;
      } catch (err) {
        if (isUserBlockedError(err)) {
          blocked += 1;
          await updateChildUser(env.DB, bot.bot_id, uid, { isBlocked: 1 });
        } else {
          failed += 1;
        }
        cursor = uid;
      }
    }
  }

  const processed = sent + blocked + failed;
  await sendRich(
    childToken,
    bot.group_id,
    renderBroadcastProgressTable({
      processed,
      total: Math.max(totalTarget, processed),
      sent,
      blocked,
      failed,
      done: true,
    }),
    threadId ? { message_thread_id: threadId } : {}
  );
}

// ================== SINKRONISASI EDIT & REAKSI ==================

async function handleChildEditedMessage(msg, bot, childToken, env) {
  if (!msg || !msg.chat || !bot.group_id) return;

  if (msg.chat.type === 'private') {
    const uid = msg.from?.id || msg.chat.id;
    const user = await getChildUserById(env.DB, bot.bot_id, uid);
    if (user && Number(user.is_banned)) return;

    const link = await findChildLinkByUserMsg(
      env.DB,
      bot.bot_id,
      uid,
      msg.message_id
    );
    if (!link) return;
    await syncEditPayload(childToken, msg, bot.group_id, link.group_msg_id);
  } else if (msg.chat.type === 'supergroup' && isSameGroup(msg.chat.id, bot.group_id)) {
    const raw = String(msg.text || msg.caption || '').trim();
    if (raw.startsWith('/')) return;

    const link = await findChildLinkByGroupMsg(env.DB, bot.bot_id, msg.message_id);
    if (!link) return;
    await syncEditPayload(childToken, msg, link.user_id, link.user_msg_id);
  }
}

async function syncEditPayload(childToken, msg, targetChatId, targetMsgId) {
  if (typeof msg.text === 'string') {
    const payload = {
      chat_id: targetChatId,
      message_id: targetMsgId,
      text: msg.text,
    };
    if (Array.isArray(msg.entities) && msg.entities.length) {
      payload.entities = msg.entities;
    }
    await safeApi(childToken, 'editMessageText', payload, 'child-editText');
    return;
  }

  if (hasMediaPayload(msg)) {
    const payload = {
      chat_id: targetChatId,
      message_id: targetMsgId,
      caption: msg.caption || '',
    };
    if (Array.isArray(msg.caption_entities) && msg.caption_entities.length) {
      payload.caption_entities = msg.caption_entities;
    }
    await safeApi(childToken, 'editMessageCaption', payload, 'child-editCaption');
  }
}

async function handleChildReaction(reactionUpdate, bot, childToken, env) {
  if (!reactionUpdate?.chat || !bot.group_id) return;
  if (reactionUpdate.user?.is_bot) return;

  const allowed = (Array.isArray(reactionUpdate.new_reaction)
    ? reactionUpdate.new_reaction
    : []
  )
    .filter((r) => r && r.type === 'emoji')
    .slice(0, 1);

  if (reactionUpdate.chat.type === 'private') {
    const uid = reactionUpdate.user?.id || reactionUpdate.chat.id;
    const user = await getChildUserById(env.DB, bot.bot_id, uid);
    if (user && Number(user.is_banned)) return;

    const link = await findChildLinkByUserMsg(
      env.DB,
      bot.bot_id,
      uid,
      reactionUpdate.message_id
    );
    if (!link) return;

    await safeApi(
      childToken,
      'setMessageReaction',
      {
        chat_id: bot.group_id,
        message_id: link.group_msg_id,
        reaction: allowed,
      },
      'child-react-to-group'
    );
  } else if (
    reactionUpdate.chat.type === 'supergroup' &&
    isSameGroup(reactionUpdate.chat.id, bot.group_id)
  ) {
    const link = await findChildLinkByGroupMsg(
      env.DB,
      bot.bot_id,
      reactionUpdate.message_id
    );
    if (!link) return;

    await safeApi(
      childToken,
      'setMessageReaction',
      {
        chat_id: link.user_id,
        message_id: link.user_msg_id,
        reaction: allowed,
      },
      'child-react-to-user'
    );
  }
}

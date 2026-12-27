export const DEFAULT_CHILD_START =
  'Silakan kirim pesan Anda. Tim kami akan membalas secepatnya.';

export const RATE_LIMIT_MAX = 6;
export const RATE_LIMIT_WINDOW_SEC = 5;
export const OFFLINE_COOLDOWN_SEC = 1800; // 30 menit
export const BROADCAST_BATCH_SIZE = 25;

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

// ================== CHILD BOTS ==================

export async function getChildBotById(db, botId) {
  return (
    (await db
      .prepare('SELECT * FROM child_bots WHERE bot_id = ?1')
      .bind(Number(botId))
      .first()) || null
  );
}

export async function listChildBotsByOwner(db, ownerId) {
  const { results } = await db
    .prepare(
      `SELECT b.*,
        (SELECT COUNT(*) FROM child_users u WHERE u.bot_id = b.bot_id) AS total_users,
        (SELECT COUNT(*) FROM child_users u WHERE u.bot_id = b.bot_id AND u.is_banned = 0 AND u.is_blocked = 0) AS active_users,
        (SELECT COUNT(*) FROM child_users u WHERE u.bot_id = b.bot_id AND u.is_blocked = 1) AS blocked_users
       FROM child_bots b
       WHERE b.owner_id = ?1
       ORDER BY b.created_at DESC`
    )
    .bind(Number(ownerId))
    .all();
  return results || [];
}

export async function getOwnerOverview(db, ownerId) {
  const row = await db
    .prepare(
      `SELECT
        COUNT(*) AS total_bots,
        COALESCE(SUM(CASE WHEN group_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS linked_groups,
        (
          SELECT COUNT(*)
          FROM child_users u
          INNER JOIN child_bots cb ON cb.bot_id = u.bot_id
          WHERE cb.owner_id = ?1 AND u.is_banned = 0 AND u.is_blocked = 0
        ) AS active_subscribers
       FROM child_bots
       WHERE owner_id = ?1`
    )
    .bind(Number(ownerId))
    .first();

  return {
    totalBots: Number(row?.total_bots || 0),
    linkedGroups: Number(row?.linked_groups || 0),
    activeSubscribers: Number(row?.active_subscribers || 0),
  };
}

export async function upsertChildBot(
  db,
  { botId, ownerId, username, firstName, tokenCipher, webhookSecret }
) {
  const now = nowSec();
  await db
    .prepare(
      `INSERT INTO child_bots (
        bot_id, owner_id, username, first_name, token_cipher, webhook_secret, is_active, created_at, updated_at
      ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)
      ON CONFLICT(bot_id) DO UPDATE SET
        owner_id = excluded.owner_id,
        username = excluded.username,
        first_name = excluded.first_name,
        token_cipher = excluded.token_cipher,
        webhook_secret = excluded.webhook_secret,
        is_active = 1,
        updated_at = excluded.updated_at`
    )
    .bind(
      Number(botId),
      Number(ownerId),
      String(username || ''),
      String(firstName || 'Bot'),
      String(tokenCipher),
      String(webhookSecret),
      now
    )
    .run();

  return getChildBotById(db, botId);
}

export async function updateChildBotSettings(db, botId, patch) {
  const allowed = {
    username: 'username',
    firstName: 'first_name',
    groupId: 'group_id',
    groupTitle: 'group_title',
    startMessage: 'start_message',
    offlineMessage: 'offline_message',
    autoRenameTopic: 'auto_rename_topic',
    isActive: 'is_active',
  };

  const sets = [];
  const values = [];
  let idx = 1;

  for (const [key, col] of Object.entries(allowed)) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      sets.push(`${col} = ?${idx++}`);
      values.push(patch[key]);
    }
  }
  if (!sets.length) return getChildBotById(db, botId);

  sets.push(`updated_at = ?${idx++}`);
  values.push(nowSec());
  values.push(Number(botId));

  await db
    .prepare(`UPDATE child_bots SET ${sets.join(', ')} WHERE bot_id = ?${idx}`)
    .bind(...values)
    .run();

  return getChildBotById(db, botId);
}

export async function deleteChildBot(db, botId, { purgeData = false } = {}) {
  const id = Number(botId);
  if (purgeData) {
    await db.batch([
      db.prepare('DELETE FROM child_message_links WHERE bot_id = ?1').bind(id),
      db.prepare('DELETE FROM child_users WHERE bot_id = ?1').bind(id),
      db.prepare('DELETE FROM child_bots WHERE bot_id = ?1').bind(id),
    ]);
  } else {
    await db.prepare('DELETE FROM child_bots WHERE bot_id = ?1').bind(id).run();
  }
}

// ================== OWNER WIZARD SESSIONS ==================

export async function getOwnerSession(db, ownerId) {
  const row = await db
    .prepare('SELECT * FROM owner_sessions WHERE owner_id = ?1')
    .bind(Number(ownerId))
    .first();
  if (!row) return null;
  let payload = {};
  try {
    payload = JSON.parse(row.payload_json || '{}');
  } catch {
    payload = {};
  }
  return {
    ownerId: row.owner_id,
    state: row.state,
    targetBotId: row.target_bot_id,
    payload,
    updatedAt: row.updated_at,
  };
}

export async function setOwnerSession(
  db,
  ownerId,
  state,
  targetBotId = null,
  payload = {}
) {
  await db
    .prepare(
      `INSERT INTO owner_sessions (owner_id, state, target_bot_id, payload_json, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(owner_id) DO UPDATE SET
         state = excluded.state,
         target_bot_id = excluded.target_bot_id,
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`
    )
    .bind(
      Number(ownerId),
      String(state),
      targetBotId != null ? Number(targetBotId) : null,
      JSON.stringify(payload || {}),
      nowSec()
    )
    .run();
}

export async function clearOwnerSession(db, ownerId) {
  await db
    .prepare('DELETE FROM owner_sessions WHERE owner_id = ?1')
    .bind(Number(ownerId))
    .run();
}

// ================== CHILD USERS & TOPICS ==================

export async function getChildUserById(db, botId, userId) {
  return (
    (await db
      .prepare('SELECT * FROM child_users WHERE bot_id = ?1 AND user_id = ?2')
      .bind(Number(botId), Number(userId))
      .first()) || null
  );
}

export async function getChildUserByTopic(db, botId, topicId) {
  return (
    (await db
      .prepare('SELECT * FROM child_users WHERE bot_id = ?1 AND topic_id = ?2')
      .bind(Number(botId), Number(topicId))
      .first()) || null
  );
}

export async function createChildUser(
  db,
  { botId, userId, topicId, fullname, username }
) {
  const now = nowSec();
  await db
    .prepare(
      `INSERT INTO child_users (
        bot_id, user_id, topic_id, fullname, username,
        is_banned, is_blocked, is_closed, message_count, admin_note, created_at, last_active_at
      ) VALUES (?1, ?2, ?3, ?4, ?5, 0, 0, 0, 0, '', ?6, ?6)
      ON CONFLICT(bot_id, user_id) DO NOTHING`
    )
    .bind(
      Number(botId),
      Number(userId),
      Number(topicId),
      String(fullname),
      String(username || '-'),
      now
    )
    .run();

  return getChildUserById(db, botId, userId);
}

export async function upsertChildTopicLink(
  db,
  { botId, userId, topicId, fullname, username }
) {
  const conflict = await getChildUserByTopic(db, botId, topicId);
  if (conflict && Number(conflict.user_id) !== Number(userId)) {
    return { user: null, conflictUser: conflict };
  }

  const existing = await getChildUserById(db, botId, userId);
  if (existing) {
    await updateChildUser(db, botId, userId, {
      topicId,
      fullname: fullname || existing.fullname,
      username: username || existing.username,
      isClosed: 0,
      lastActiveAt: nowSec(),
    });
  } else {
    await createChildUser(db, { botId, userId, topicId, fullname, username });
  }

  return { user: await getChildUserById(db, botId, userId), conflictUser: null };
}

export async function updateChildUser(db, botId, userId, patch) {
  const allowed = {
    topicId: 'topic_id',
    fullname: 'fullname',
    username: 'username',
    isBanned: 'is_banned',
    isBlocked: 'is_blocked',
    isClosed: 'is_closed',
    adminNote: 'admin_note',
    lastActiveAt: 'last_active_at',
  };

  const sets = [];
  const vals = [];
  let idx = 1;
  for (const [k, col] of Object.entries(allowed)) {
    if (Object.prototype.hasOwnProperty.call(patch, k)) {
      sets.push(`${col} = ?${idx++}`);
      const v = patch[k];
      vals.push(typeof v === 'boolean' ? (v ? 1 : 0) : v);
    }
  }
  if (!sets.length) return;

  vals.push(Number(botId), Number(userId));
  await db
    .prepare(
      `UPDATE child_users SET ${sets.join(', ')} WHERE bot_id = ?${idx} AND user_id = ?${idx + 1}`
    )
    .bind(...vals)
    .run();
}

export async function incrementChildUserMessages(db, botId, userId) {
  await db
    .prepare(
      `UPDATE child_users
       SET message_count = message_count + 1,
           last_active_at = ?3,
           is_blocked = 0
       WHERE bot_id = ?1 AND user_id = ?2`
    )
    .bind(Number(botId), Number(userId), nowSec())
    .run();
}

export async function getChildBotStats(db, botId) {
  const id = Number(botId);
  const row = await db
    .prepare(
      `SELECT
        COUNT(*) AS total_users,
        COALESCE(SUM(CASE WHEN is_banned = 0 AND is_blocked = 0 THEN 1 ELSE 0 END), 0) AS active_users,
        COALESCE(SUM(CASE WHEN is_blocked = 1 THEN 1 ELSE 0 END), 0) AS blocked_users,
        COALESCE(SUM(CASE WHEN is_banned = 1 THEN 1 ELSE 0 END), 0) AS banned_users,
        COALESCE(SUM(CASE WHEN is_closed = 1 THEN 1 ELSE 0 END), 0) AS closed_topics,
        COALESCE(SUM(message_count), 0) AS total_messages
       FROM child_users
       WHERE bot_id = ?1`
    )
    .bind(id)
    .first();

  const linkRow = await db
    .prepare('SELECT COUNT(*) AS total_links FROM child_message_links WHERE bot_id = ?1')
    .bind(id)
    .first();

  return {
    totalUsers: Number(row?.total_users || 0),
    activeUsers: Number(row?.active_users || 0),
    blockedUsers: Number(row?.blocked_users || 0),
    bannedUsers: Number(row?.banned_users || 0),
    closedTopics: Number(row?.closed_topics || 0),
    totalMessages: Number(row?.total_messages || 0),
    totalLinks: Number(linkRow?.total_links || 0),
  };
}

export async function getBroadcastBatch(db, botId, cursor = 0, limit = BROADCAST_BATCH_SIZE) {
  const { results } = await db
    .prepare(
      `SELECT user_id FROM child_users
       WHERE bot_id = ?1 AND user_id > ?2 AND is_banned = 0 AND is_blocked = 0
       ORDER BY user_id ASC
       LIMIT ?3`
    )
    .bind(Number(botId), Number(cursor), Number(limit))
    .all();
  return (results || []).map((r) => Number(r.user_id));
}

// ================== MESSAGE LINKS ==================

export async function saveChildMessageLink(db, botId, userId, userMsgId, groupMsgId) {
  await db
    .prepare(
      `INSERT INTO child_message_links (bot_id, user_id, user_msg_id, group_msg_id, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5)`
    )
    .bind(
      Number(botId),
      Number(userId),
      Number(userMsgId),
      Number(groupMsgId),
      nowSec()
    )
    .run();
}

export async function findChildLinkByUserMsg(db, botId, userId, userMsgId) {
  return (
    (await db
      .prepare(
        `SELECT * FROM child_message_links
         WHERE bot_id = ?1 AND user_id = ?2 AND user_msg_id = ?3
         ORDER BY id DESC LIMIT 1`
      )
      .bind(Number(botId), Number(userId), Number(userMsgId))
      .first()) || null
  );
}

export async function findChildLinkByGroupMsg(db, botId, groupMsgId) {
  return (
    (await db
      .prepare(
        `SELECT * FROM child_message_links
         WHERE bot_id = ?1 AND group_msg_id = ?2
         ORDER BY id DESC LIMIT 1`
      )
      .bind(Number(botId), Number(groupMsgId))
      .first()) || null
  );
}

export async function deleteChildLinkById(db, id) {
  await db
    .prepare('DELETE FROM child_message_links WHERE id = ?1')
    .bind(Number(id))
    .run();
}

// ================== EPHEMERAL ATOMIC LOCKS & RATE LIMIT ==================

// Operasi lock atomik (mengembalikan true hanya jika kunci belum ada atau sudah kedaluwarsa)
export async function tryAcquireLock(db, key, ttlSeconds) {
  const now = nowSec();
  const expiresAt = now + Math.max(1, Math.floor(ttlSeconds));
  const res = await db
    .prepare(
      `INSERT INTO ephemeral_locks (lock_key, counter, expires_at)
       VALUES (?1, 1, ?2)
       ON CONFLICT(lock_key) DO UPDATE SET
         counter = 1,
         expires_at = excluded.expires_at
       WHERE ephemeral_locks.expires_at <= ?3`
    )
    .bind(String(key), expiresAt, now)
    .run();

  return Number(res?.meta?.changes || 0) > 0;
}

export async function releaseLock(db, key) {
  await db
    .prepare('DELETE FROM ephemeral_locks WHERE lock_key = ?1')
    .bind(String(key))
    .run();
}

async function atomicIncrWindow(db, key, ttlSeconds) {
  const now = nowSec();
  const expiresAt = now + Math.max(1, Math.floor(ttlSeconds));
  const row = await db
    .prepare(
      `INSERT INTO ephemeral_locks (lock_key, counter, expires_at)
       VALUES (?1, 1, ?2)
       ON CONFLICT(lock_key) DO UPDATE SET
         counter = CASE WHEN ephemeral_locks.expires_at <= ?3 THEN 1 ELSE ephemeral_locks.counter + 1 END,
         expires_at = CASE WHEN ephemeral_locks.expires_at <= ?3 THEN excluded.expires_at ELSE ephemeral_locks.expires_at END
       RETURNING counter`
    )
    .bind(String(key), expiresAt, now)
    .first();

  return Number(row?.counter || 1);
}

// Anti-spam per Bot Anak & User (1 album foto/video media_group_id dihitung sebagai 1 kiriman)
export async function checkChildRateLimit(db, botId, userId, mediaGroupId = null) {
  if (mediaGroupId) {
    const firstInAlbum = await tryAcquireLock(
      db,
      `mg:${botId}:${userId}:${String(mediaGroupId).slice(0, 64)}`,
      Math.max(10, RATE_LIMIT_WINDOW_SEC * 2)
    );
    if (!firstInAlbum) {
      return { limited: false, shouldWarn: false };
    }
  }

  const count = await atomicIncrWindow(
    db,
    `rl:${botId}:${userId}`,
    RATE_LIMIT_WINDOW_SEC
  );
  if (count <= RATE_LIMIT_MAX) {
    return { limited: false, shouldWarn: false };
  }

  const shouldWarn = await tryAcquireLock(
    db,
    `rlw:${botId}:${userId}`,
    RATE_LIMIT_WINDOW_SEC
  );
  return { limited: true, shouldWarn };
}

export async function cleanupExpiredData(db, maxLinkAgeDays = 30) {
  const now = nowSec();
  const linkCutoff = now - maxLinkAgeDays * 86400;
  await db.batch([
    db.prepare('DELETE FROM ephemeral_locks WHERE expires_at <= ?1').bind(now),
    db.prepare('DELETE FROM child_message_links WHERE created_at < ?1').bind(linkCutoff),
  ]);
}

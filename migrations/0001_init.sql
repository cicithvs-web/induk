-- Skema Database Multi-Tenant Bot Induk & Bot Anak (Cloudflare D1 / SQLite)

-- 1. Daftar Bot Anak yang didaftarkan user melalui Bot Induk
CREATE TABLE IF NOT EXISTS child_bots (
  bot_id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  first_name TEXT NOT NULL,
  token_cipher TEXT NOT NULL,
  webhook_secret TEXT NOT NULL,
  group_id INTEGER DEFAULT NULL,
  group_title TEXT NOT NULL DEFAULT '',
  start_message TEXT NOT NULL DEFAULT 'Silakan kirim pesan Anda. Tim kami akan membalas secepatnya.',
  offline_message TEXT NOT NULL DEFAULT '',
  auto_rename_topic INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_child_bots_owner ON child_bots(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_child_bots_group ON child_bots(group_id);

-- 2. State percakapan/wizard user di dalam Bot Induk (mis. menunggu input token, teks start, broadcast, dll.)
CREATE TABLE IF NOT EXISTS owner_sessions (
  owner_id INTEGER PRIMARY KEY,
  state TEXT NOT NULL,
  target_bot_id INTEGER DEFAULT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- 3. Daftar pelanggan/user per Bot Anak beserta pemetaan topic di grup forum masing-masing
CREATE TABLE IF NOT EXISTS child_users (
  bot_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  topic_id INTEGER NOT NULL,
  fullname TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '-',
  is_banned INTEGER NOT NULL DEFAULT 0,
  is_blocked INTEGER NOT NULL DEFAULT 0,
  is_closed INTEGER NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  admin_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_active_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (bot_id, user_id),
  UNIQUE (bot_id, topic_id)
);

CREATE INDEX IF NOT EXISTS idx_child_users_topic ON child_users(bot_id, topic_id);
CREATE INDEX IF NOT EXISTS idx_child_users_broadcast ON child_users(bot_id, is_banned, is_blocked, user_id);

-- 4. Pasangan ID pesan (untuk fitur reply dua arah, edit pesan, /del, dan sinkronisasi reaksi)
CREATE TABLE IF NOT EXISTS child_message_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  user_msg_id INTEGER NOT NULL,
  group_msg_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_links_user_msg ON child_message_links(bot_id, user_id, user_msg_id);
CREATE INDEX IF NOT EXISTS idx_links_group_msg ON child_message_links(bot_id, group_msg_id);
CREATE INDEX IF NOT EXISTS idx_links_created_at ON child_message_links(created_at);

-- 5. Kunci atomik sementara (rate limit, deduplikasi album media_group_id, cooldown offline, lock pembuatan topic)
CREATE TABLE IF NOT EXISTS ephemeral_locks (
  lock_key TEXT PRIMARY KEY,
  counter INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ephemeral_expires ON ephemeral_locks(expires_at);

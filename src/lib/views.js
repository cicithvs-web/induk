import { escapeHtml } from './tg.js';
import { DEFAULT_CHILD_START } from './db.js';

// Helper pembuat tombol <tg-button> & <tg-button-row> dalam format murni Rich HTML (tanpa emoji)
function btnCallback(label, data, style = '') {
  const styleAttr = style ? ` style="${escapeHtml(style)}"` : '';
  return `<tg-button type="callback_data"${styleAttr} data="${escapeHtml(data)}">${escapeHtml(label)}</tg-button>`;
}

function btnUrl(label, url, style = '') {
  const styleAttr = style ? ` style="${escapeHtml(style)}"` : '';
  return `<tg-button type="url"${styleAttr} url="${escapeHtml(url)}">${escapeHtml(label)}</tg-button>`;
}

function btnCopy(label, textToCopy, style = '') {
  const styleAttr = style ? ` style="${escapeHtml(style)}"` : '';
  return `<tg-button type="copy_text"${styleAttr} text="${escapeHtml(textToCopy)}">${escapeHtml(label)}</tg-button>`;
}

function btnRow(buttons, align = 'left') {
  return `<tg-button-row align="${align}">${buttons.join('')}</tg-button-row>`;
}

function truncate(str, max = 140) {
  const s = String(str || '').trim();
  return s.length > max ? `${s.slice(0, max - 1)}&hellip;` : escapeHtml(s);
}

// ================== TAMPILAN BOT INDUK (MOTHER BOT) ==================

export function renderMotherHome(overview) {
  return [
    '<h2>Reply Bot Console</h2>',
    '<p>Panel terpusat untuk menghubungkan dan mengelola bot balasan berbasis Forum Topic. Setiap bot beroperasi mandiri tanpa perlu mengatur <code>OWNER_ID</code> atau menulis kode.</p>',
    '<hr/>',
    '<table bordered compact>',
    '<tr><th>Indikator</th><th>Nilai</th></tr>',
    `<tr><td>Bot Terdaftar</td><td><b>${overview.totalBots}</b></td></tr>`,
    `<tr><td>Grup Forum Terhubung</td><td><b>${overview.linkedGroups}</b></td></tr>`,
    `<tr><td>Total Pelanggan Aktif</td><td><b>${overview.activeSubscribers}</b></td></tr>`,
    '</table>',
    btnRow([
      btnCallback('Add Bot', 'm:add', 'primary'),
      btnCallback('My Bots', 'm:list:0'),
    ]),
    '<footer>Pilih Add Bot untuk mendaftarkan token BotFather baru, atau My Bots untuk mengatur bot yang sudah ada.</footer>',
  ].join('\n');
}

export function renderAddBotPrompt() {
  return [
    '<h3>Add New Bot</h3>',
    '<p>Kirimkan <b>Bot API Token</b> dari <code>@BotFather</code> pada percakapan ini untuk membuat instance reply-bot baru.</p>',
    '<details open><summary>Langkah Pendaftaran</summary>',
    '<ol>',
    '<li>Buka <code>@BotFather</code>, buat bot baru melalui <code>/newbot</code> atau pilih bot yang sudah ada lewat <code>/mybots</code>.</li>',
    '<li>Salin token berformat <code>123456789:AAH...</code> lalu kirimkan langsung ke chat ini.</li>',
    '<li>Pesan token Anda akan dihapus otomatis dari riwayat chat segera setelah divalidasi.</li>',
    '</ol>',
    '</details>',
    btnRow([
      btnUrl('Open BotFather', 'https://t.me/BotFather'),
      btnCallback('Cancel', 'm:home', 'link'),
    ]),
  ].join('\n');
}

export function renderBotConnectedSuccess(bot) {
  const deepLink = `https://t.me/${encodeURIComponent(bot.username)}?startgroup=bind_${bot.owner_id}&admin=manage_topics+delete_messages+pin_messages`;
  return [
    '<h3>Bot Connected</h3>',
    `<p>Instance <b>${escapeHtml(bot.first_name)}</b> (<code>@${escapeHtml(bot.username)}</code>) berhasil dihubungkan dan webhook telah aktif.</p>`,
    '<hr/>',
    '<table bordered compact>',
    '<tr><th>Parameter</th><th>Status</th></tr>',
    `<tr><td>Bot ID</td><td><code>${bot.bot_id}</code></td></tr>`,
    '<tr><td>Webhook</td><td><b>Active</b></td></tr>',
    '<tr><td>Forum Group</td><td>Belum dihubungkan</td></tr>',
    '</table>',
    '<p>Langkah selanjutnya: hubungkan bot ini ke <b>Grup Forum (Topics Aktif)</b> tempat tim Anda membalas pesan masuk.</p>',
    btnRow([
      btnUrl('Select Forum Group', deepLink, 'primary'),
      btnCallback('Open Bot Settings', `b:view:${bot.bot_id}`),
    ]),
    btnRow([btnCallback('Back to My Bots', 'm:list:0', 'link')]),
  ].join('\n');
}

export function renderMyBotsList(bots, page = 0, pageSize = 6) {
  if (!bots.length) {
    return [
      '<h3>My Bots</h3>',
      '<p>Anda belum memiliki bot anak yang terhubung pada akun ini.</p>',
      btnRow([
        btnCallback('Add Bot', 'm:add', 'primary'),
        btnCallback('Back', 'm:home', 'link'),
      ]),
    ].join('\n');
  }

  const totalPages = Math.max(1, Math.ceil(bots.length / pageSize));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const slice = bots.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const tableRows = slice
    .map((b) => {
      const grp = b.group_id
        ? escapeHtml(b.group_title || String(b.group_id))
        : '<i>Unlinked</i>';
      const usersText = `${Number(b.active_users || 0)} aktif / ${Number(b.blocked_users || 0)} block`;
      return `<tr><td><code>@${escapeHtml(b.username)}</code></td><td>${grp}</td><td>${usersText}</td></tr>`;
    })
    .join('');

  const botButtons = [];
  for (let i = 0; i < slice.length; i += 2) {
    const pair = slice.slice(i, i + 2).map((b) =>
      btnCallback(
        `@${b.username}`,
        `b:view:${b.bot_id}`,
        b.group_id ? 'primary' : ''
      )
    );
    botButtons.push(btnRow(pair));
  }

  const navRow = [];
  if (safePage > 0) {
    navRow.push(btnCallback('Previous', `m:list:${safePage - 1}`));
  }
  if (safePage < totalPages - 1) {
    navRow.push(btnCallback('Next', `m:list:${safePage + 1}`));
  }

  return [
    '<h3>My Bots</h3>',
    `<p>Menampilkan <b>${slice.length}</b> dari <b>${bots.length}</b> bot terdaftar (Halaman ${safePage + 1}/${totalPages}). Pilih salah satu bot di bawah untuk membuka pengaturan.</p>`,
    '<table bordered striped compact>',
    '<tr><th>Bot</th><th>Grup Forum</th><th>Pelanggan</th></tr>',
    tableRows,
    '</table>',
    ...botButtons,
    ...(navRow.length ? [btnRow(navRow)] : []),
    btnRow([
      btnCallback('Add Bot', 'm:add'),
      btnCallback('Back to Console', 'm:home', 'link'),
    ]),
  ].join('\n');
}

export function renderBotControlPanel(bot, stats) {
  const hasGroup = Boolean(bot.group_id);
  const groupText = hasGroup
    ? `${escapeHtml(bot.group_title || 'Forum Group')} (<code>${bot.group_id}</code>)`
    : 'Belum dihubungkan';
  const isCustomStart =
    bot.start_message &&
    bot.start_message.trim() &&
    bot.start_message.trim() !== DEFAULT_CHILD_START;
  const offlineActive = Boolean(bot.offline_message && bot.offline_message.trim());

  return [
    `<h3>@${escapeHtml(bot.username)}</h3>`,
    `<p><b>${escapeHtml(bot.first_name)}</b> &mdash; Instance ID <code>${bot.bot_id}</code></p>`,
    '<hr/>',
    '<table bordered compact>',
    '<tr><th>Konfigurasi</th><th>Nilai Saat Ini</th></tr>',
    `<tr><td>Status Routing</td><td><b>${hasGroup ? 'Active' : 'Awaiting Forum Group'}</b></td></tr>`,
    `<tr><td>Grup Forum</td><td>${groupText}</td></tr>`,
    `<tr><td>Pesan /start</td><td>${isCustomStart ? 'Custom' : 'Default'}</td></tr>`,
    `<tr><td>Mode Offline</td><td>${offlineActive ? '<b>Enabled</b>' : 'Off'}</td></tr>`,
    `<tr><td>Pelanggan</td><td><b>${stats.activeUsers}</b> aktif / <b>${stats.totalUsers}</b> total (<b>${stats.blockedUsers}</b> block)</td></tr>`,
    '</table>',
    `<details><summary>Pratinjau Pesan /start</summary><blockquote>${escapeHtml(bot.start_message || DEFAULT_CHILD_START)}</blockquote></details>`,
    btnRow([
      btnCallback('Forum Group', `b:grp:${bot.bot_id}`, hasGroup ? '' : 'primary'),
      btnCallback('Statistics', `b:stat:${bot.bot_id}`),
    ]),
    btnRow([
      btnCallback('Start Message', `b:start:${bot.bot_id}`),
      btnCallback('Offline Reply', `b:off:${bot.bot_id}`),
    ]),
    btnRow([
      btnCallback('Broadcast', `b:bc:${bot.bot_id}`, 'primary'),
      btnCallback('Refresh', `b:view:${bot.bot_id}`),
    ]),
    btnRow([
      btnCallback('Back to My Bots', 'm:list:0', 'link'),
      btnCallback('Disconnect Bot', `b:disc:${bot.bot_id}`, 'danger'),
    ]),
  ].join('\n');
}

export function renderGroupConfigView(bot) {
  const deepLink = `https://t.me/${encodeURIComponent(bot.username)}?startgroup=bind_${bot.owner_id}&admin=manage_topics+delete_messages+pin_messages`;
  const currentGroup = bot.group_id
    ? `${escapeHtml(bot.group_title || 'Forum Group')} (<code>${bot.group_id}</code>)`
    : 'Belum ada grup terhubung';

  const rows = [
    btnRow([
      btnUrl('Select Forum Group', deepLink, 'primary'),
      btnCallback('Input Group ID', `b:grpid:${bot.bot_id}`),
    ]),
  ];
  if (bot.group_id) {
    rows.push(
      btnRow([
        btnCopy('Copy Group ID', String(bot.group_id)),
        btnCallback('Unlink Group', `b:grpunlink:${bot.bot_id}`, 'danger'),
      ])
    );
  }
  rows.push(btnRow([btnCallback('Back to Bot Panel', `b:view:${bot.bot_id}`, 'link')]));

  return [
    `<h3>Forum Group &mdash; @${escapeHtml(bot.username)}</h3>`,
    '<p>Setiap pelanggan yang mengirim pesan ke bot anak akan dibuatkan topic khusus di dalam grup forum ini.</p>',
    '<table bordered compact>',
    '<tr><th>Parameter</th><th>Detail</th></tr>',
    `<tr><td>Grup Saat Ini</td><td>${currentGroup}</td></tr>`,
    '<tr><td>Syarat Grup</td><td>Supergroup dengan fitur <b>Topics</b> aktif</td></tr>',
    '<tr><td>Izin Bot Wajib</td><td>Administrator (<code>Manage Topics</code> &amp; <code>Delete Messages</code>)</td></tr>',
    '</table>',
    '<details><summary>Cara Menghubungkan Grup</summary>',
    '<ol>',
    '<li>Pastikan fitur <b>Topics</b> pada pengaturan grup sudah diaktifkan terlebih dahulu.</li>',
    '<li>Tekan tombol <b>Select Forum Group</b> di bawah lalu pilih grup Anda, maka grup akan tersambung otomatis.</li>',
    '<li>Atau jika bot sudah menjadi admin di grup, ketik <code>/connect</code> di dalam grup tersebut atau gunakan <b>Input Group ID</b>.</li>',
    '</ol>',
    '</details>',
    ...rows,
  ].join('\n');
}

export function renderManualGroupPrompt(bot) {
  return [
    `<h3>Input Group ID &mdash; @${escapeHtml(bot.username)}</h3>`,
    '<p>Kirimkan ID Supergroup Forum (diawali <code>-100...</code>) tempat bot ini sudah dijadikan Administrator dengan izin <b>Manage Topics</b>.</p>',
    '<footer>Anda juga dapat mengetik perintah /connect langsung di dalam grup forum tujuan.</footer>',
    btnRow([btnCallback('Cancel', `b:grp:${bot.bot_id}`, 'link')]),
  ].join('\n');
}

export function renderStartMessageView(bot) {
  const current = bot.start_message || DEFAULT_CHILD_START;
  return [
    `<h3>Start Message &mdash; @${escapeHtml(bot.username)}</h3>`,
    '<p>Teks di bawah ini dikirimkan otomatis setiap kali pengguna baru menekan tombol <code>/start</code> pada bot anak.</p>',
    `<blockquote>${escapeHtml(current)}</blockquote>`,
    btnRow([
      btnCallback('Edit Message', `b:startedit:${bot.bot_id}`, 'primary'),
      btnCallback('Reset Default', `b:startreset:${bot.bot_id}`),
    ]),
    btnRow([btnCallback('Back to Bot Panel', `b:view:${bot.bot_id}`, 'link')]),
  ].join('\n');
}

export function renderStartEditPrompt(bot) {
  return [
    `<h3>Edit Start Message &mdash; @${escapeHtml(bot.username)}</h3>`,
    '<p>Kirimkan teks sambutan baru yang ingin ditampilkan saat pengguna menjalankan <code>/start</code> (maksimal 2.000 karakter).</p>',
    btnRow([btnCallback('Cancel', `b:start:${bot.bot_id}`, 'link')]),
  ].join('\n');
}

export function renderOfflineModeView(bot) {
  const active = Boolean(bot.offline_message && bot.offline_message.trim());
  return [
    `<h3>Offline Auto-Reply &mdash; @${escapeHtml(bot.username)}</h3>`,
    '<p>Saat diaktifkan, pelanggan yang mengirim pesan akan menerima balasan otomatis (dengan jeda cooldown 30 menit per pengguna agar tidak berulang).</p>',
    '<table bordered compact>',
    '<tr><th>Status</th><th>Cooldown</th></tr>',
    `<tr><td><b>${active ? 'Enabled' : 'Disabled'}</b></td><td>30 menit / user</td></tr>`,
    '</table>',
    active
      ? `<blockquote>${escapeHtml(bot.offline_message)}</blockquote>`
      : '<footer>Belum ada teks mode offline yang aktif.</footer>',
    btnRow([
      btnCallback('Set Offline Text', `b:offedit:${bot.bot_id}`, 'primary'),
      ...(active
        ? [btnCallback('Turn Off', `b:offclear:${bot.bot_id}`, 'danger')]
        : []),
    ]),
    btnRow([btnCallback('Back to Bot Panel', `b:view:${bot.bot_id}`, 'link')]),
  ].join('\n');
}

export function renderOfflineEditPrompt(bot) {
  return [
    `<h3>Set Offline Auto-Reply &mdash; @${escapeHtml(bot.username)}</h3>`,
    '<p>Kirimkan pesan balasan otomatis yang ingin dikirimkan kepada pelanggan ketika tim sedang offline.</p>',
    btnRow([btnCallback('Cancel', `b:off:${bot.bot_id}`, 'link')]),
  ].join('\n');
}

export function renderStatsStationView(bot, stats) {
  const deliveryRate =
    stats.totalUsers > 0
      ? `${((stats.activeUsers / stats.totalUsers) * 100).toFixed(1)}%`
      : '0.0%';

  return [
    `<h3>Statistics &mdash; @${escapeHtml(bot.username)}</h3>`,
    '<p>Data jangkauan audiens, status pemblokiran, dan aktivitas pesan secara real-time.</p>',
    '<hr/>',
    '<table bordered striped compact>',
    '<tr><th>Metrik</th><th>Jumlah</th></tr>',
    `<tr><td>Total Pengguna Terdaftar</td><td><b>${stats.totalUsers}</b></td></tr>`,
    `<tr><td>Pengguna Aktif (Reachable)</td><td><b>${stats.activeUsers}</b> (${deliveryRate})</td></tr>`,
    `<tr><td>Memblokir Bot (Blocked by User)</td><td><b>${stats.blockedUsers}</b></td></tr>`,
    `<tr><td>Diblokir Admin (Banned)</td><td><b>${stats.bannedUsers}</b></td></tr>`,
    `<tr><td>Topik Ditutup (Closed Topics)</td><td><b>${stats.closedTopics}</b></td></tr>`,
    `<tr><td>Total Pesan Masuk</td><td><b>${stats.totalMessages}</b></td></tr>`,
    `<tr><td>Riwayat Link Pesan Aktif</td><td><b>${stats.totalLinks}</b></td></tr>`,
    '</table>',
    '<footer>Angka Memblokir Bot diperbarui otomatis ketika pesan balasan atau broadcast ditolak oleh Telegram (HTTP 403), dan kembali aktif jika pengguna memulai chat ulang.</footer>',
    btnRow([
      btnCallback('Refresh Metrics', `b:stat:${bot.bot_id}`, 'primary'),
      btnCallback('Broadcast', `b:bc:${bot.bot_id}`),
    ]),
    btnRow([btnCallback('Back to Bot Panel', `b:view:${bot.bot_id}`, 'link')]),
  ].join('\n');
}

export function renderBroadcastPrompt(bot, stats) {
  if (stats.activeUsers === 0) {
    return [
      `<h3>Broadcast &mdash; @${escapeHtml(bot.username)}</h3>`,
      '<p>Belum ada pengguna aktif yang dapat menerima broadcast pada bot ini.</p>',
      btnRow([btnCallback('Back to Bot Panel', `b:view:${bot.bot_id}`, 'link')]),
    ].join('\n');
  }

  return [
    `<h3>Broadcast &mdash; @${escapeHtml(bot.username)}</h3>`,
    `<p>Kirimkan <b>pesan teks</b> pada chat ini untuk disiarkan ke <b>${stats.activeUsers} pengguna aktif</b> pada <code>@${escapeHtml(bot.username)}</code>.</p>`,
    '<footer>Tips: Untuk mengirim broadcast berupa foto, video, atau dokumen, Anda juga dapat menjalankan perintah /broadcast langsung dari dalam grup forum bot anak.</footer>',
    btnRow([btnCallback('Cancel', `b:view:${bot.bot_id}`, 'link')]),
  ].join('\n');
}

export function renderBroadcastConfirm(bot, textPreview, activeUsers) {
  return [
    `<h3>Confirm Broadcast &mdash; @${escapeHtml(bot.username)}</h3>`,
    `<p>Pesan berikut akan dikirimkan ke <b>${activeUsers} pengguna aktif</b>:</p>`,
    `<blockquote>${truncate(textPreview, 600)}</blockquote>`,
    btnRow([
      btnCallback('Send Broadcast Now', `b:bcconfirm:${bot.bot_id}`, 'primary'),
      btnCallback('Cancel', `b:view:${bot.bot_id}`, 'link'),
    ]),
  ].join('\n');
}

export function renderBroadcastProgressTable({ processed, total, sent, blocked, failed, done = false }) {
  return [
    ...(done ? ['<h3>Broadcast Completed</h3>'] : []),
    '<table bordered compact>',
    '<tr><th>Status</th><th>Jumlah</th></tr>',
    `<tr><td>Diproses</td><td><b>${processed}</b> / ${total}</td></tr>`,
    `<tr><td>Terkirim</td><td><b>${sent}</b></td></tr>`,
    `<tr><td>Memblokir Bot</td><td><b>${blocked}</b></td></tr>`,
    `<tr><td>Gagal Lain</td><td><b>${failed}</b></td></tr>`,
    '</table>',
  ].join('\n');
}

export function renderDisconnectConfirm(bot, stats) {
  return [
    `<h3>Disconnect Bot &mdash; @${escapeHtml(bot.username)}</h3>`,
    '<p>Tindakan ini akan mencabut webhook Telegram pada bot anak sehingga bot berhenti menerima dan meneruskan pesan.</p>',
    '<table bordered compact>',
    '<tr><th>Data Tersimpan</th><th>Jumlah</th></tr>',
    `<tr><td>Total Pengguna &amp; Topik</td><td><b>${stats.totalUsers}</b></td></tr>`,
    `<tr><td>Riwayat Pasangan Pesan</td><td><b>${stats.totalLinks}</b></td></tr>`,
    '</table>',
    '<p>Pilih <b>Disconnect Only</b> jika suatu saat ingin menyambungkan ulang bot ini tanpa kehilangan pemetaan topic lama, atau <b>Disconnect &amp; Purge Data</b> untuk menghapus seluruh riwayatnya.</p>',
    btnRow([
      btnCallback('Disconnect Only', `b:discexec:${bot.bot_id}:keep`, 'danger'),
      btnCallback('Disconnect & Purge Data', `b:discexec:${bot.bot_id}:purge`, 'danger'),
    ]),
    btnRow([btnCallback('Cancel', `b:view:${bot.bot_id}`, 'link')]),
  ].join('\n');
}

// ================== TAMPILAN BOT ANAK DI GRUP FORUM ==================

export function renderChildUserCard(user, { recreated = false } = {}) {
  const flags = [];
  if (Number(user.is_banned)) flags.push('Banned');
  if (Number(user.is_blocked)) flags.push('Blocked Bot');
  if (Number(user.is_closed)) flags.push('Topic Closed');
  const statusText = flags.length ? flags.join(', ') : 'Active';

  const uname =
    user.username && user.username !== '-'
      ? `@${escapeHtml(user.username)}`
      : '&mdash;';
  const note = user.admin_note ? escapeHtml(user.admin_note) : '&mdash;';

  return [
    `<h4>${recreated ? 'Topic Recreated &mdash; User Profile' : 'User Profile'}</h4>`,
    '<table bordered compact>',
    '<tr><th>Atribut</th><th>Detail</th></tr>',
    `<tr><td>Nama</td><td><b>${escapeHtml(user.fullname)}</b></td></tr>`,
    `<tr><td>Username</td><td>${uname}</td></tr>`,
    `<tr><td>User ID</td><td><code>${user.user_id}</code></td></tr>`,
    `<tr><td>Status</td><td><b>${escapeHtml(statusText)}</b></td></tr>`,
    `<tr><td>Total Pesan</td><td>${Number(user.message_count || 0)}</td></tr>`,
    `<tr><td>Catatan Admin</td><td>${note}</td></tr>`,
    '</table>',
    btnRow([
      btnCopy('Copy User ID', String(user.user_id)),
      btnUrl('Mention User', `tg://user?id=${user.user_id}`),
    ]),
  ].join('\n');
}

export function renderChildGroupHelp(botUsername) {
  return [
    `<h4>Admin Commands &mdash; @${escapeHtml(botUsername)}</h4>`,
    '<table bordered striped compact>',
    '<tr><th>Perintah</th><th>Fungsi</th></tr>',
    '<tr><td><code>/stats</code></td><td>Ringkasan total pengguna, aktif, block, dan ban</td></tr>',
    '<tr><td><code>/broadcast &lt;teks&gt;</code></td><td>Siarkan teks atau reply media dengan <code>/broadcast</code></td></tr>',
    '<tr><td><code>/connect</code></td><td>Tetapkan grup forum ini sebagai tujuan routing bot</td></tr>',
    '<tr><td><code>/info</code></td><td>Tampilkan kartu profil pengguna pada topic ini</td></tr>',
    '<tr><td><code>/note &lt;teks|clear&gt;</code></td><td>Simpan atau hapus catatan internal admin</td></tr>',
    '<tr><td><code>/ban</code> / <code>/unban</code></td><td>Blokir atau buka blokir pengguna pada topic ini</td></tr>',
    '<tr><td><code>/del</code></td><td>Reply pesan untuk menghapus di grup dan chat user</td></tr>',
    '<tr><td><code>/close [pesan]</code></td><td>Tutup topic (opsional kirim pesan penutup)</td></tr>',
    '<tr><td><code>/reopen</code></td><td>Buka kembali topic pengguna</td></tr>',
    '<tr><td><code>/link &lt;user_id&gt;</code></td><td>Hubungkan topic manual ke ID pengguna</td></tr>',
    '</table>',
    '<footer>Pengaturan pesan /start, mode offline, dan disconnect dikelola terpusat melalui Bot Induk.</footer>',
  ].join('\n');
}

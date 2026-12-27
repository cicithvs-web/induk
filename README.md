# Reply Bot Induk (Multi-Tenant Bot Builder)

Platform **Bot Induk (`Mother Bot`) + Bot Anak (`Child Reply-Bots`)** tanpa VPS berbasis **Cloudflare Workers + D1 SQLite** (100% Free Tier), dengan estetika antarmuka murni **Telegram Rich Message (`sendRichMessage` / `editMessageText` `rich_message`)** dan **Draft Message (`sendRichMessageDraft`)** tanpa emoji berlebihan.

---

## Fitur Utama

1. **Estetika Murni Rich Message & Draft Message (Bot API 10.5)**
   - Tanpa dekorasi emoji berlebihan: menggunakan tipografi `<h2>`/`<h3>`/`<h4>`, `<hr/>`, tabel native `<table bordered striped compact>`, blok `<details>`, `<blockquote>`, `<footer>`, serta tombol `<tg-button>` bergaya (`primary`, `danger`, `link`).
   - Animasi status *real-time* menggunakan `sendRichMessageDraft` (`<tg-thinking>`) saat memvalidasi token BotFather, memverifikasi grup forum, memutus koneksi bot, dan menyiarkan *broadcast*.

2. **Tanpa Hardcode `OWNER_ID` atau `GROUP_ID`**
   - Siapa pun yang mendaftarkan token di menu **Add Bot** otomatis tercatat sebagai pemilik bot anak tersebut.
   - Menghubungkan grup forum cukup 1 klik lewat tombol **Select Forum Group** (*deep-link* admin otomatis) atau perintah `/connect` di dalam grup.

3. **Panel Kontrol Lengkap per Bot Anak (`My Bots`)**
   - **Forum Group**: tautkan, ganti, salin ID, atau lepaskan grup forum.
   - **Start Message**: atur pesan sambutan `/start` khusus masing-masing bot anak atau reset ke default.
   - **Offline Reply**: aktifkan/matikan balasan otomatis saat tim sedang offline (cooldown 30 menit per pelanggan).
   - **Broadcast**: kirim pesan massal ke pelanggan aktif dengan pratinjau konfirmasi & *live progress table* via `sendRichMessageDraft`.
   - **Statistics**: pantau jumlah *Total Pengguna*, *Pengguna Aktif*, *Memblokir Bot (Blocked)*, *Diblokir Admin (Banned)*, *Topik Ditutup*, dan *Total Pesan*.
   - **Disconnect Bot**: cabut webhook dengan pilihan *Disconnect Only* (simpan pemetaan topic) atau *Disconnect & Purge Data* (hapus seluruh data).

4. **Mesin Reply-Bot Kelas Produksi untuk Setiap Bot Anak**
   - Otomatis membuat Forum Topic per pelanggan + kartu profil Rich Message + tombol *Copy User ID*.
   - Mendukung **Admin Anonim (*Remain Anonymous*)**, sinkronisasi **Edit Pesan** dua arah, sinkronisasi **Reaksi** dua arah, anti-spam atomik yang aman untuk kiriman **Album Foto/Video (`media_group_id`)**, serta perintah admin grup (`/info`, `/note`, `/ban`, `/unban`, `/del`, `/close`, `/reopen`, `/link`, `/stats`, `/broadcast`).
   - Enkripsi token Bot Anak di database menggunakan **AES-256-GCM** (`ENCRYPTION_KEY`) + validasi kriptografis `X-Telegram-Bot-Api-Secret-Token` pada setiap webhook.

---

## Cara Deploy (Gratis di Cloudflare Workers + D1)

> [!NOTE]
> Jika ingin memakai `@LessSrvBot` sebagai **Bot Induk**, matikan dulu fitur **Serverless** pada `@LessSrvBot` di `@BotFather` (atau gunakan bot baru untuk Bot Induk agar `@LessSrvBot` yang sekarang tetap berjalan).

### 1. Install Dependencies & Login Cloudflare
```bash
npm install
npx wrangler login
```

### 2. Buat Database SQLite D1
```bash
npx wrangler d1 create reply_bot_hub_db
```
Salin `database_id` yang muncul di terminal, lalu tempelkan ke `database_id` di dalam file `wrangler.jsonc`.

### 3. Jalankan Migrasi Tabel Database
```bash
npm run db:init:remote
```

### 4. Pasang Secrets Keamanan
```bash
npx wrangler secret put MOTHER_BOT_TOKEN
# Tempelkan token BotFather milik Bot Induk

npx wrangler secret put SETUP_SECRET
# Isi password bebas (misal: rahasia-setup-123) untuk aktivasi awal

npx wrangler secret put ENCRYPTION_KEY
# Isi kunci acak bebas untuk mengenkripsi semua token Bot Anak di database D1
```

### 5. Deploy & Aktifkan Webhook Bot Induk
```bash
npm run deploy
```
Setelah selesai dan mendapatkan URL `https://reply-bot-induk.<subdomain>.workers.dev`, buka sekali di browser:
```text
https://reply-bot-induk.<subdomain>.workers.dev/setup?key=PASSWORD_SETUP_SECRET_KAMU
```
Jika muncul `"ok": true`, buka Bot Induk di Telegram lalu ketik `/start`!

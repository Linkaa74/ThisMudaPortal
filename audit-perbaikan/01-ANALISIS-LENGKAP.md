# Analisis Lengkap Perbaikan — Muda Group / ThisMudaPortal

Tanggal audit: **2026-12-24**
Lingkup: `server.js` (2.721 baris), `api/index.js`, `js/*.js`, `supabase/migrations/*.sql`, `supabase/seed.sql`, `scripts/*`, `vercel.json`, `package.json`, dan struktur direktori.

---

## Ringkasan Kesehatan Saat Ini
- ✅ Sintaks JS lolos `node --check` untuk `server.js`, `api/*.js`, `scripts/*.mjs`, dan semua `js/*.js`.
- ✅ Unit test skema (`node --test tests/portal-schema.test.mjs`): **16/16 lulus**.
- ⚠️ `node_modules/` belum terpasang, sehingga `tests/server-state.test.mjs` dan `npm run build` belum dapat dijalankan sebelum `npm ci`.
- ⚠️ `git` / `gh` tidak tersedia dan tidak ada `.git` repository, sehingga belum bisa auto-push ke GitHub.

---

## P0 — Kritis (Wajib Diperbaiki Pertama)

### P0-1. Endpoint Backend Tanpa Autentikasi yang Memakai `service_role` (Bypass RLS)
- **Lokasi:** [server.js](../server.js)
  - `GET /api/portal-sync` (`L1690–L1785`)
  - `GET /api/chats` (`L1319–L1339`), `POST /api/chats` (`L1341–L1379`), `PATCH /api/chats/:id` (`L1381–L1417`), `DELETE /api/chats/:id` (`L1419–L1445`), `DELETE /api/chats` (`L1447–L1470`)
  - `GET /api/user-signatures` (`L1561–L1583`) — termasuk query `?all=1`
  - `GET /api/validations` (`L1472–L1487`)
  - `GET /api/visit-schedules` (`L1241–L1256`)
  - `GET /api/client-recommendations` (`L1107–L1120`)
  - `GET /api/client-monitoring` (`L1173–L1186`)
  - `GET /api/planner-feedback` (`L411–L448`) & `POST /api/planner-feedback` (`L450–L489`)
- **Akar masalah:** Endpoint di atas tidak memanggil `authorizePortalMutation(...)` (atau malah mempercayai header `x-portal-user` / `x-portal-role` mentah bahkan di produksi pada route `/api/chats`), tetapi menggunakan `getServiceRoleSupabase()` yang melewati seluruh RLS Supabase.
- **Dampak:**
  - Pengunjung anonim dapat mengunduh data `app_users`, `clients`, **`finance_records`**, `kol_details`, `content_calendar`, `workspace_chats`, `document_validations`, `user_signatures` (gambar TTD), jadwal visit, dan snapshot `shared_ext_snapshot` (`employees`, `pph21`, `clientSalaries`).
  - Siapa pun dapat menghapus seluruh riwayat chat (`DELETE /api/chats`) tanpa mengirim header apa pun.
  - Siapa pun dapat menulis/menimpa catatan revisi klien via `POST /api/planner-feedback`.
- **Solusi:** Wajibkan `authorizePortalMutation` (atau helper `authorizeAuthenticatedUser` khusus endpoint yang juga boleh diakses Klien seperti chat/planner-feedback/read data miliknya), filter hasil berdasarkan `role` & `brand`/`client_id`, dan jangan pernah mempercayai `x-portal-*` di produksi. Tambahkan header auth pada panggilan frontend `fetchPlannerFeedback` & `submitPlannerFeedback` di [js/supabase-client.js](../js/supabase-client.js#L1554-L1600).

### P0-2. User Baru di Luar Whitelist `app_users` Diperlakukan sebagai Staff/PIC
- **Lokasi:**
  - [server.js](../server.js#L90-L92): `const role = row ? String(row.role || '') : 'PIC';`
  - [00005_functions_and_triggers.sql](../supabase/migrations/00005_functions_and_triggers.sql#L19-L30): `current_client_brand()` mengembalikan `NULL` jika user belum ada di `app_users` atau `active = false`.
  - [00007_rls_policies.sql](../supabase/migrations/00007_rls_policies.sql): hampir semua policy staff mengecek `public.current_client_brand() is null and auth.role() = 'authenticated'`.
- **Dampak:** Karena `signUpClient` menggunakan Supabase Auth `signUp`, akun baru yang belum dimasukkan ke `app_users` (atau akun yang dinonaktifkan `active = false` / brand kosong) otomatis dianggap **STAFF**, sehingga bisa membaca/menulis `content_calendar`, `clients`, `app_users`, `kol_details`, `client_incidents`, `visit_schedules`, `client_recommendations`, `client_monitoring`, `document_validations`, serta mengunggah file ke Storage `content-media`.
- **Solusi:**
  1. Di `server.js`, tolak (`403 Forbidden`) jika `!row` atau `row.active === false` (kecuali rute khusus registrasi/profil awal).
  2. Di SQL (migrasi baru `00011_security_hardening.sql`), tambahkan fungsi `public.is_active_staff()` yang memverifikasi `exists (select 1 from public.app_users where lower(email) = lower(coalesce(auth.jwt()->>'email','')) and active = true and role <> 'Client')`.
  3. Ganti seluruh pengecekan `current_client_brand() is null and auth.role() = 'authenticated'` di `00007_rls_policies.sql` dengan `public.is_active_staff()`.

### P0-3. Snapshot Global `portal_records` (`shared_ext_snapshot`) Bocor & Bisa Ditimpa Lintas Peran
- **Lokasi:**
  - [00007_rls_policies.sql](../supabase/migrations/00007_rls_policies.sql#L128-L140): policy `portal_records_read_write` mengizinkan `auth.role() = 'authenticated' and (pic_email is null or ...)`.
  - [server.js](../server.js#L1787-L1850) (`POST /api/portal-sync`): hanya memeriksa `{ requireAdmin: false }`, sehingga semua PIC dapat menimpa `shared_ext_snapshot`.
  - [js/supabase-client.js](../js/supabase-client.js#L1408-L1418): menyimpan `employees`, `pph21`, `clientSalaries`, `suratList`, `clientProfiles` di dalam `shared_ext_snapshot` dengan `pic_email: null`.
- **Dampak:** Bahkan akun **Client** (melalui REST API Supabase langsung) maupun PIC non-keuangan dapat membaca dan mengubah data gaji, karyawan, PPh 21, dan profil klien!
- **Solusi:**
  - Pisahkan data sensitif (`employees`, `clientSalaries`, `pph21`, `suratList`) ke tabel/scope khusus `SUPER_ADMIN` / `SEKRETARIS` (jangan gabung dalam `portal_records` dengan `pic_email: null`).
  - Batasi RLS `portal_records` dan `POST /api/portal-sync` per peran dan per `scope`.

### P0-4. Policy RLS `workspace_chats` Terlalu Terbuka (Lintas Klien & Lintas Pengirim)
- **Lokasi:** [00007_rls_policies.sql](../supabase/migrations/00007_rls_policies.sql#L261-L265)
- **Akar masalah:** `workspace_chats_auth_all` memakai `for all using (auth.role() = 'authenticated') with check (auth.role() = 'authenticated')`.
- **Dampak:** Klien mana pun bisa membaca pesan dari room klien lain (`#klien-brandlain`), serta mengedit/menghapus pesan milik Direktur/staff.
- **Solusi:** Pecah policy per command (`select`, `insert`, `update`, `delete`):
  - `select`: staff aktif boleh semua room; klien aktif hanya `#global-tim` (jika diizinkan) dan `#klien-<brand-miliknya>`.
  - `insert`: `lower(sender_email) = lower(auth.jwt()->>'email')` dan sesuai room yang berhak diakses.
  - `update`/`delete`: hanya pengirim asli atau `is_super_admin()` (atau `MANAJER_OPERASIONAL` bila diinginkan).

### P0-5. Policy RLS `user_signatures` Membuka Semua Tanda Tangan ke Semua User Login
- **Lokasi:** [00007_rls_policies.sql](../supabase/migrations/00007_rls_policies.sql#L337-L343)
- **Akar masalah:** Terdapat klausa `or auth.role() = 'authenticated'` pada `user_signatures_read`.
- **Dampak:** Semua user (termasuk Klien) dapat mengambil gambar tanda tangan digital Direktur dan staff.
- **Solusi:** Hapus `or auth.role() = 'authenticated'`; batasi hanya untuk pemilik (`lower(owner_email) = lower(auth.jwt()->>'email')`) dan `is_super_admin()`.

---

## P1 — Tinggi (Bug Fungsional Kritis & Penyalahgunaan Endpoint)

### P1-1. Fitur WA Blast (`POST /api/fonnte/blast`) 100% Gagal (Mismatch Payload & Response)
- **Lokasi:** [js/tp-ext.js](../js/tp-ext.js#L2438-L2472) vs [server.js](../server.js#L1949-L1983).
- **Akar masalah:**
  - Frontend mengirim `{ messages: [{ target, message }] }`, server membaca `b.recipients` (dengan `wa_number`, `name`, `message`). Akibatnya server **selalu mengembalikan HTTP 400** (`"Pilih minimal 1 penerima WhatsApp."`).
  - Frontend membaca `d.sent` & `d.failed`, server mengembalikan `d.sentCount` & `d.failedCount`.
- **Solusi:** Samakan kontrak di `js/tp-ext.js` (atau dukung keduanya secara konsisten dan rapikan response ke satu nama baku). Lihat [03-TEMUAN-PAYLOAD-DAN-KONTRAK-API.md](./03-TEMUAN-PAYLOAD-DAN-KONTRAK-API.md).

### P1-2. Pembuatan Invoice PDF (`POST /api/invoices`) Kehilangan Nomor, Deskripsi, WA, & Total Jadi Rp 0
- **Lokasi:** [js/tp-ext.js](../js/tp-ext.js#L2380-L2412) vs [server.js](../server.js#L1985-L2035).
- **Akar masalah:**
  - Frontend mengirim `invoiceNumber`, `items: [{ description, qty, unitPrice, total }]`, dan tidak menyertakan `waNumber`.
  - Server membaca `b.invoiceNo`, `b.waNumber`, dan `items: [{ desc, qty, price }]`.
  - Frontend membaca `d.invoice.invoiceNumber` (menghasilkan `undefined`), server mengembalikan `d.invoice.invoiceNo`.
- **Dampak:** Semua invoice dari UI tercatat dengan total **Rp 0**, deskripsi default `"Layanan Agensi Digital"`, nomor invoice user diabaikan, dan pesan WA menampilkan nomor invoice `undefined`.
- **Solusi:** Samakan nama field (`invoiceNo`, `waNumber`, `items[].desc`, `items[].price`) antara frontend dan backend.

### P1-3. Bug `POST /api/document-settings` — Field Alamat, Tagline, & Direktur Terbuang
- **Lokasi:** [js/tp.js](../js/tp.js#L3983-L3995) vs [server.js](../server.js#L840-L867).
- **Akar masalah:** Frontend mengirim `company_tagline`, `company_address`, `director_name`; server hanya membaca `company_name`, `letterhead_logo_url`, `address`, `contact_line`.
- **Dampak:** Perubahan alamat perusahaan, tagline, dan nama direktur di halaman Pengaturan Admin tidak pernah tersimpan ke server/PDF.
- **Solusi:** Samakan skema field `document_settings` antara form UI, `server.js`, dan tabel SQL (jika perlu tambahkan kolom atau simpan field secara konsisten).

### P1-4. Typo Fungsi di Catch Block `tpDeletePortfolioItem`
- **Lokasi:** [js/tp.js](../js/tp.js#L3254-L3256).
- **Akar masalah:** Tertulis `mgPortfolios(mgPortfolios().filter(...))` alih-alih `mgSavePortfolios(mgPortfolios().filter(...))`.
- **Dampak:** Saat hapus portofolio gagal jaringan, item tetap muncul (tidak terhapus di state lokal).

### P1-5. Tidak Ada Cek Kepemilikan / Role pada Operasi Hapus & Edit Staff
- **Lokasi:** [server.js](../server.js):
  - `DELETE /api/user-signatures/:id` (`L1670`) & `PATCH /api/user-signatures/:id/default` (`L1637`): staff mana pun bisa menghapus atau mengubah default TTD milik Direktur!
  - `DELETE /api/kol-details/:id` (`L1089`), `DELETE /api/client-recommendations/:id` (`L1156`), `DELETE /api/client-monitoring/:id` (`L1223`), `DELETE /api/visit-schedules/:id` (`L1300`), `DELETE /api/validations/:id` (`L1539`), `POST /api/fonnte/send` (`L1935`), `POST /api/fonnte/blast` (`L1949`), `POST /api/invoices` (`L1985`).
- **Solusi:** Tambahkan pemeriksaan `owner_email === auth.email` atau peran spesifik (`SUPER_ADMIN`, `SEKRETARIS`, `KOL`, `MARCOM`, dll.) sesuai matriks RBAC di `PortalSchema`.

### P1-6. Endpoint Publik Tanpa Rate Limit / Auth (`assistant`, `report-pdf`, `inquiries`)
- **Lokasi:**
  - `POST /api/assistant` (`server.js:2236`) — risiko kuota Gemini API habis oleh bot.
  - `POST /api/report-pdf` (`server.js:2493`) — risiko DoS CPU/memori lewat payload besar ke PDFKit; dan [js/tp-ui.js](../js/tp-ui.js#L2094) belum mengirim header auth.
  - `POST /api/inquiries` (`server.js:379`) — risiko spam ke `contact_inquiries`.
- **Solusi:** Tambahkan autentikasi pada `/api/report-pdf` (dan kirim `buildAuthHeaders()` dari `tpDownloadPdf`), rate limiting (per IP/user, gunakan penyimpanan shared/Upstash atau Vercel Firewall WAF di produksi), validasi ukuran `sections`/`rows`/`blocks` PDF, dan proteksi anti-spam (honeypot/rate limit/BotID) di `/api/inquiries`.

### P1-7. `POST /api/uploads` Mengabaikan Error Supabase Storage & Tidak Mengembalikan `storagePath`
- **Lokasi:** [server.js](../server.js#L312-L333) vs [js/tp-uploads.js](../js/tp-uploads.js#L169).
- **Akar masalah:**
  - Jika upload ke Supabase Storage gagal, error ditelan `catch {}` dan server tetap mengembalikan URL `/uploads/...` (hilang saat container serverless Vercel reset).
  - Server tidak mengembalikan properti `storagePath`, sementara `tp-uploads.js` membaca `data.storagePath || ''`.
- **Solusi:** Di produksi/Vercel, kembalikan `502` jika upload ke Supabase Storage gagal (jangan diam-diam fallback ke `/tmp`). Tambahkan `storagePath` ke response JSON agar penghapusan file di Storage bekerja.

---

## P2 — Sedang (Reliabilitas Serverless, Error Handling, & Hardening)

### P2-1. False-Positive Success Toast saat API Gagal di Frontend
- **Lokasi:**
  - [js/tp.js](../js/tp.js#L2666) (`admin-logo-clear`)
  - [js/tp.js](../js/tp.js#L3091) (`tpPersistFrontConfigPatch`)
  - [js/tp.js](../js/tp.js#L3247) (`tpDeletePortfolioItem`)
  - [js/tp.js](../js/tp.js#L3312) (`tpDeleteSubsidiary`)
  - [js/tp.js](../js/tp.js#L3891) (`sub-save`)
  - [js/tp.js](../js/tp.js#L3995) (`admin-doc-settings`)
  - [js/tp.js](../js/tp.js#L4028) (`admin-portfolio`)
  - [js/supabase-client.js](../js/supabase-client.js#L1702-L2120) (berbagai `upsert*` dan `delete*` mengembalikan `{ ok: true }` / `true` walau fetch/Supabase error).
- **Solusi:** Selalu periksa `if (!res.ok || data.error)` sebelum menutup modal, mengubah state lokal, atau menampilkan toast sukses.

### P2-2. `stateHydrate()` Berjalan di Hampir Semua Request `/api/*`
- **Lokasi:** [server.js](../server.js#L13-L17) & `L540-L553`.
- **Akar masalah:** Setiap panggilan API menarik 5 baris `server_state` dari Supabase lalu memanggil `fs.writeFileSync` ke `/tmp`.
- **Dampak:** Menambah latensi, memboroskan request Supabase, dan berisiko race condition antar request paralel.
- **Solusi:** Baca/tulis langsung dari Supabase (tabel relasional atau `server_state` per key dengan cache pendek in-memory + TTL), bukan menulis file JSON setiap request.

### P2-3. `STATE_FILES` Tidak Mencakup Semua File JSON Fallback
- **Lokasi:** [server.js](../server.js#L540).
- **Akar masalah:** Kode memanggil `readJsonData`/`writeJsonData` untuk **16 file JSON**, tetapi `STATE_FILES` hanya mencakup 5 file (`portal-tp-shared.json`, `portal-ext-shared.json`, `fonnte-config.json`, `invoices.json`, `planner-feedback.json`).
- **Solusi:** Pastikan semua data persisten di produksi selalu bersumber dari tabel Supabase dan gagal secara eksplisit (bukan diam-diam menulis ke `/tmp`) jika Supabase error di Vercel.

### P2-4. `/api/health` Hanya Memeriksa 9 dari 20 Tabel
- **Lokasi:** [server.js](../server.js#L194-L204).
- **Dampak:** Dapat melaporkan `schemaReady: true` walaupun 11 tabel (`finance_records`, `kol_details`, `document_settings`, `landing_portfolios`, `workspace_chats`, `document_validations`, `client_recommendations`, `client_monitoring`, `visit_schedules`, `user_signatures`, `server_state`) belum dibuat.
- **Solusi:** Tambahkan seluruh tabel aplikasi (kecuali rahasia yang dicek via service role saja) ke daftar pemeriksaan `/api/health`.

### P2-5. Inkonsistensi Aturan `requireAdmin` di `authorizePortalMutation`
- **Lokasi:** [server.js](../server.js#L92) vs `L122`.
- **Akar masalah:** Pada mode Bearer hanya mengizinkan `SUPER_ADMIN`, sedangkan pada mode dev header juga mengizinkan `manajer` / `manajer_operasional`.
- **Solusi:** Samakan aturan role antara mode dev dan produksi agar hasil pengujian lokal sesuai produksi.

### P2-6. `drawPdfHeader` Tidak Bisa Menampilkan Logo Kop dari Supabase Storage / WebP
- **Lokasi:** [server.js](../server.js#L2380-L2400).
- **Akar masalah:** Hanya menerima path lokal `/uploads/`, `images/`, `logos/`, `brand/` dengan ekstensi PNG/JPG. URL `https://...` dari Supabase Storage atau file `.webp` / `/public/assets/` diabaikan diam-diam.
- **Solusi:** Tambahkan dukungan fetch buffer gambar dari URL aman (allowlist host Supabase project) atau validasi format di UI upload logo kop (khusus PNG/JPG).

### P2-7. Belum Ada `Content-Security-Policy` (CSP) & Audit Sink `innerHTML`
- **Lokasi:** [vercel.json](../vercel.json#L32-L50) & banyak file frontend (`pic-data.js`: 15, `tp-ui.js`: 13, `widgets.js`: 11, `ui.js`: 7, `pic.js`: 7, `tp.js`: 6).
- **Solusi:** Audit seluruh string template yang masuk ke `innerHTML` agar memakai `esc()` / `PortalSchema.safeExternalUrl()`, lalu terapkan header CSP bertahap (`Content-Security-Policy-Report-Only` terlebih dahulu).

### P2-8. `DEMO_USERS` dan Hash SHA-256 `Demo1234!` Ikut Terkirim ke Browser Produksi
- **Lokasi:** [js/data.js](../js/data.js#L472-L505).
- **Akar masalah:** Walau dihapus di runtime jika bukan `localhost`, daftar email internal & hash sandi demo tetap terlihat oleh siapa pun yang membuka file JS publik.
- **Solusi:** Pindahkan akun demo ke file terpisah `js/dev-demo.js` yang tidak disalin oleh `scripts/build-dist.mjs` ke `dist/` (atau dikendalikan saat build).

### P2-9. Batas Upload Berbeda antara Bucket SQL (50 MB), Server Lokal (25 MB), dan Vercel (4 MB)
- **Lokasi:** [00008_storage_buckets.sql](../supabase/migrations/00008_storage_buckets.sql) (50 MB), [server.js](../server.js#L267-L272) (4 MB Vercel / 25 MB lokal).
- **Solusi:** Implementasikan signed upload URL (direct-to-Supabase Storage) untuk file >4 MB di Vercel, dan tampilkan pesan batas ukuran yang sesuai di UI upload.

---

## P3 — Kecil (Kebersihan Proyek, DevX, Performa, & Maintainability)

### P3-1. Folder `.aistudio/` Memakan 22,49 MB (55% Ukuran Proyek)
- **Lokasi:** `.aistudio/` (140 file artefak/screenshot lama).
- **Akar masalah:** Tidak tercantum di `.gitignore` maupun `.vercelignore`.
- **Solusi:** Hapus `.aistudio/` dari repo dan tambahkan `.aistudio/` ke `.gitignore` & `.vercelignore`.

### P3-2. Struktur Folder Bersarang Dua Kali
- **Lokasi:** `D:\ThisMudaPortal-main\ThisMudaPortal-main`.
- **Solusi:** Pindahkan isi folder ke satu level (`D:\ThisMudaPortal-main\`) agar path proyek lebih rapi.

### P3-3. Duplikasi Lockfile (`package-lock.json` & `bun.lock`)
- **Solusi:** Hapus `bun.lock` (karena [vercel.json](../vercel.json) menggunakan `npm ci` dan `package-lock.json`).

### P3-4. ESLint Tidak Mengecek Kode Utama
- **Lokasi:** [eslint.config.mjs](../eslint.config.mjs) mengabaikan `js/**/*`, `server.js`, dan `tests/**/*`.
- **Solusi:** Aktifkan rule ESLint dasar (mis. `no-undef`, `no-unused-vars`, `no-redeclare`) agar bug seperti typo `mgPortfolios(...)` langsung tertangkap saat lint.

### P3-5. Optimasi Ukuran Gambar di `src/assets/images/` & `public/assets/aistudio/`
- **Ukuran saat ini:** `src/` **6,58 MB** (9 file), `public/` **3,02 MB** (7 file), `images/` **4,99 MB** (56 file).
- **Solusi:** Kompres ke WebP/AVIF responsif (target <150–250 KB per foto portofolio) dan hapus duplikasi gambar yang tidak terpakai.

### P3-6. Skrip `npm run db:verify` Hanya Bash (`scripts/verify-migrations.sh`)
- **Solusi:** Tambahkan alternatif skrip Node (`scripts/verify-migrations.mjs`) atau jalankan via GitHub Actions CI (Linux) agar verifikasi migrasi jalan otomatis lintas OS.

### P3-7. Modularisasi File Monolitik & Pembersihan Dokumentasi Lama
- `js/tp.js` (4.260 baris), `js/tp-ui.js` (3.285 baris), `server.js` (2.721 baris), `js/tp-ext.js` (2.610 baris), `js/supabase-client.js` (2.185 baris) — pecah bertahap per domain (routes auth, finance, chats, uploads, pdf, cms).
- Rapikan `DAFTAR-FILE.txt` dan `README.txt` (27 KB) vs `README.md` (448 B) agar dokumentasi tidak bercabang.
- Pertimbangkan migrasi kolom ID relasi dari `text default ''` menjadi nullable FK di masa depan (seperti dicatat di `SUPABASE_SETUP.md`).

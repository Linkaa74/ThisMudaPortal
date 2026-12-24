# Ceklis Perbaikan & Verifikasi — Muda Group / ThisMudaPortal

Ubah `- [ ]` menjadi `- [x]` setiap kali satu item selesai **dan sudah diverifikasi tanpa bug**.

---

## P0 — Kritis (Wajib Sebelum Produksi)
- [x] **P0-1** Wajibkan autentikasi (dan hapus kepercayaan `x-portal-*` di produksi) pada endpoint `server.js`:
  - [x] `GET /api/portal-sync` (filter per role & brand; sembunyikan finance/payroll dari non-keuangan)
  - [x] `GET/POST/PATCH/DELETE /api/chats` (termasuk `DELETE /api/chats` clear all)
  - [x] `GET /api/user-signatures` (hapus akses `?all=1` untuk non-admin/non-pemilik)
  - [x] `GET /api/validations`
  - [x] `GET /api/visit-schedules`
  - [x] `GET /api/client-recommendations` & `GET /api/client-monitoring`
  - [x] `GET/POST /api/planner-feedback` (tambahkan `buildAuthHeaders()` di `js/supabase-client.js`)
- [x] **P0-2** Tolak user Supabase Auth yang tidak ada di `app_users` atau `active = false`:
  - [x] `server.js` `authorizePortalMutation`: ubah fallback `'PIC'` → `403 Forbidden`
  - [x] Tambah migrasi SQL `00011_security_hardening.sql` berisi fungsi `public.is_active_staff()`
  - [x] Ganti seluruh kondisi `public.current_client_brand() is null and auth.role() = 'authenticated'` dengan `public.is_active_staff()`
- [x] **P0-3** Amankan data sensitif (`employees`, `clientSalaries`, `pph21`, `suratList`, `clientProfiles`) dari `shared_ext_snapshot` / `portal_records` (`pic_email: null`) di SQL (`00011_security_hardening.sql`) dan `POST /api/portal-sync`
- [x] **P0-4** Perketat RLS `workspace_chats` per room/brand & per pengirim (`select`, `insert`, `update`, `delete`) di `00011_security_hardening.sql`
- [x] **P0-5** Perketat RLS `user_signatures` — hapus `or auth.role() = 'authenticated'`, batasi ke pemilik + `SUPER_ADMIN` di `00011_security_hardening.sql`

## P1 — Tinggi (Bug Fungsional & Proteksi Endpoint)
- [x] **P1-1** Perbaiki kontrak `POST /api/fonnte/blast` di `js/tp-ext.js` (`recipients` vs `messages`, `sentCount`/`failedCount` vs `sent`/`failed`) + alias aman di `server.js`
- [x] **P1-2** Perbaiki kontrak `POST /api/invoices` di `js/tp-ext.js` (`invoiceNo`, `waNumber`, `items[].desc`, `items[].price`, baca `d.invoice.invoiceNo`) + alias aman di `server.js`
- [x] **P1-3** Samakan field `POST /api/document-settings` (`company_tagline`, `company_address`, `director_name` vs `address`, `contact_line`) di `js/tp.js`, `server.js`, dan `00011_security_hardening.sql`
- [x] **P1-4** Perbaiki typo `mgPortfolios(...)` → `mgSavePortfolios(...)` di `js/tp.js:3255`
- [x] **P1-5** Tambahkan cek kepemilikan/role pada endpoint `DELETE`/`PATCH` (`user-signatures`, `kol-details`, `client-recommendations`, `client-monitoring`, `visit-schedules`, `validations`, `fonnte/blast`)
- [x] **P1-6** Amankan endpoint publik:
  - [x] Wajibkan auth pada `POST /api/report-pdf` & kirim `buildAuthHeaders()` dari `tpDownloadPdf` (`js/tp-ui.js`)
  - [x] Tambahkan validasi batas ukuran payload PDFKit (`sections <= 20`, `blocks <= 80`)
  - [x] Tambahkan rate limiting pada `/api/assistant`, `/api/report-pdf`, dan `/api/inquiries` (plus honeypot anti-spam)
- [x] **P1-7** Perbaiki `POST /api/uploads`: gagalkan eksplisit (`502`) di Vercel jika upload Supabase Storage gagal (jangan diam-diam fallback `/tmp`) dan kembalikan `storagePath` di JSON response

## P2 — Sedang (Serverless, Error Handling, Hardening)
- [x] **P2-1** Perbaiki false-positive toast sukses di `js/tp.js` (`admin-logo-clear`, `tpPersistFrontConfigPatch`, `tpDeletePortfolioItem`, `tpDeleteSubsidiary`, `sub-save`, `admin-doc-settings`, `admin-portfolio`) dan return status `upsert*`/`delete*` di `js/supabase-client.js`
- [x] **P2-2** Hilangkan beban `stateHydrate()` per request di `server.js` (TTL cache 5 detik + otomatis re-hydrate bila file hilang di cold start)
- [x] **P2-3** Pastikan seluruh 16 file data di `server.js` tersinkron ke Supabase (`STATE_FILES` lengkap + helper `persistJson` di setiap route mutasi)
- [x] **P2-4** Lengkapi pengecekan seluruh 20 tabel di `GET /api/health`
- [x] **P2-5** Samakan logika `requireAdmin` antara mode Bearer dan mode dev header di `authorizePortalMutation`
- [x] **P2-6** Dukung logo kop dari `/public/assets/` di `drawPdfHeader` (URL `https://` Supabase Storage / WebP masih opsional lanjutan)
- [x] **P2-7** Audit seluruh sink `innerHTML` & URL dinamis (`safeNavHref`, `safeSigSrc`, `tpSafeMediaHref`, `tpSafeUrl`, hapus inline `onerror=`, escape label SVG chart) dan aktifkan **`Content-Security-Policy`** (enforcing, `script-src 'self'`) di `vercel.json`
- [x] **P2-8** Pisahkan/strip `DEMO_USERS` dari bundle produksi (`dist/js/data.js`) via `scripts/build-dist.mjs`
- [x] **P2-9** Tambahkan signed upload URL direct-to-Storage (`POST /api/uploads/signed-url` + integrasi di `js/tp-uploads.js`) untuk file >4 MB di Vercel dan samakan batas ukuran UI (50 MB direct / 4 MB proxy Vercel)

## P3 — Kecil (Kebersihan Repo & Kualitas Kode)
- [x] **P3-1** Hapus `.aistudio/` (22,49 MB) + 2 file sisa tak terpakai di `public/assets/aistudio/` (2,66 MB) & tambahkan `.aistudio/` ke `.gitignore` / `.vercelignore`
- [x] **P3-2** Rapikan folder bersarang `D:\ThisMudaPortal-main\ThisMudaPortal-main` menjadi 1 level (`D:\ThisMudaPortal-main\`)
- [x] **P3-3** Hapus `bun.lock` (pertahankan `package-lock.json` sesuai `npm ci`)
- [x] **P3-4** Aktifkan rule ESLint dasar untuk `js/`, `server.js`, `api/`, `lib/`, `scripts/`, dan `tests/` di `eslint.config.mjs` (menemukan & memperbaiki duplicate key `'sekretaris'` di `js/data.js`!)
- [x] **P3-5** Kompres 9 gambar JPG di `src/assets/images/` (**6,58 MB → 0,84 MB**, -87,2%) ke WebP via Chromium headless, perbarui referensi kode & `seed.sql`, serta tambah fallback `.jpg` → `.webp` di `vercel.json`, `server.js`, dan `js/portal-schema.js`
- [x] **P3-6** Tambahkan verifikasi migrasi lintas OS (`scripts/verify-migrations.mjs`) & GitHub Actions CI (`.github/workflows/ci.yml`)
- [~] **P3-7** Modularisasi helper backend (`lib/rate-limit.js`, `lib/pdf-utils.js`) & rapikan `README.md` *(pecah file browser global `tp.js`/`tp-ui.js`/`tp-ext.js` ditunda hingga `.git` dan E2E test tersedia agar bebas risiko regresi)*

---

## Verifikasi Bebas Bug (Wajib Sebelum Push)
- [x] `npm ci` berhasil tanpa error
- [x] `node --check` lolos untuk `server.js`, `api/index.js`, `scripts/*.mjs`, dan semua `js/*.js`
- [x] `npm test` lulus **100%** (**22/22 lulus**: `portal-schema.test.mjs` + `server-state.test.mjs`)
- [x] Tes regresi ditambahkan & lulus: auth 401 endpoint sensitif di produksi, `POST /api/invoices` total akurat, `POST /api/document-settings`, `POST /api/fonnte/blast` RBAC & validasi, `GET /api/portal-sync` scoping Klien, `GET /api/user-signatures?all=1` 403
- [x] `npm run build` sukses (lokal non-strict) dan `dist/` terverifikasi bebas `DEMO_USERS`, `server.js`, `supabase/`, `.aistudio/`
- [x] Terapkan migrasi `00011_security_hardening.sql` & verifikasi RLS live di proyek Supabase `muda-portal` (`xyzlbnjxeqfssuaggytd`, `ap-southeast-1`) — 58 statement sukses, 15/15 assertion RLS lulus (rollback bersih)
- [ ] Uji manual UI end-to-end dengan proyek Supabase aktif (login Direktur, PIC, Klien → invoice PDF, blast WA, kop dokumen, upload/hapus media, Room Chat, TTD digital, sinkronisasi 2 perangkat)

---

## Push ke GitHub (Status Saat Ini: Selesai)
- [x] **Prasyarat 1:** Git tersedia via bawaan GitHub Desktop (`C:\Users\LENOVO\AppData\Local\GitHubDesktop\app-4.0.1\resources\app\git\cmd\git.exe`) + autentikasi `gh` (`Linkaa74`)
- [x] **Prasyarat 2:** Hubungkan repository GitHub `https://github.com/Linkaa74/ThisMudaPortal.git` (`origin/main`) & gabungkan 5 commit terbaru `origin/main` (`fx-pic.css`, `fx-pic.js`, `mutationChain`, dan antrean sync `supabase-client.js`)
- [x] **Prasyarat 3:** Pastikan `.env`, `.data/`, `node_modules/`, `dist/`, dan `.aistudio/` masuk `.gitignore` (tidak ikut ter-commit)
- [x] Push commit di atas `origin/main` ke `https://github.com/Linkaa74/ThisMudaPortal.git` branch `main`

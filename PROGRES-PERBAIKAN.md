# Progres Perbaikan — Muda Group / ThisMudaPortal

Terakhir diperbarui: **2026-12-24 13:45 WIB**
Lokasi root proyek (sudah dirapikan 1 level): **`D:\ThisMudaPortal-main`**
Repository GitHub: **`https://github.com/Linkaa74/ThisMudaPortal.git`** (branch `main`)
Folder detail analisis teknis: **`D:\ThisMudaPortal-main\audit-perbaikan\`**

---

## Ringkasan Status Saat Ini

| Bagian | Selesai | Sebagian | Belum | Catatan |
|---|---:|---:|---:|---|
| **P0 — Kritis (Keamanan & RLS)** | 5/5 | 0 | 0 | Selesai + migrasi `00011` live di Supabase `muda-portal` |
| **P1 — Tinggi (Bug & Endpoint)** | 7/7 | 0 | 0 | WA Blast, Invoice PDF, Kop Dokumen, Typo, Auth & Upload selesai |
| **P2 — Sedang (Serverless & Hardening)** | 9/9 | 0 | 0 | Semua 16 state file + signed upload 50 MB + **CSP Enforcing** + strip `DEMO_USERS` |
| **P3 — Kecil (Kebersihan & CI)** | 6/7 | 1 | 0 | `P3-5` WebP selesai (-87,2%); split JS browser di `P3-7` ditunda sampai E2E aktif |
| **Verifikasi Otomatis & Live DB** | 7/8 | 0 | 1 | Audit `innerHTML`/CSP selesai; sisa uji manual UI E2E & revoke token `sbp_` |
| **Push ke GitHub** | 1/1 | 0 | 0 | Berhasil ter-push ke `https://github.com/Linkaa74/ThisMudaPortal.git` (`main`, auth via `gh` sebagai `Linkaa74`) |

**Hasil Pengukuran Terakhir:**
- Ukuran sumber proyek: **41,22 MB → 10,42 MB** (~75% lebih kecil; 9 foto `src/assets/images/` **6,58 MB → 0,84 MB** WebP)
- `npm run lint` (`node --check` + `eslint .`): **0 error, 0 warning**
- `npm test`: **22/22 lulus**
- `npm run build`: **OK** (`dist/` bebas `DEMO_USERS`, `lib/`, `server.js`, `.aistudio/`, & bebas `.jpg` lama di `src/assets/images/`)
- Supabase **`muda-portal`** (`xyzlbnjxeqfssuaggytd`, `ap-southeast-1`): migrasi **`00011_security_hardening.sql`** (58 statement) **sukses** + **15/15 assertion RLS lulus** (rollback bersih). Proyek lama `xgvdmiirghasqkpbvwmk` **tidak disentuh**.

---

## Ceklis Lengkap

### P0 — Kritis
- [x] **P0-1** Auth wajib & hapus kepercayaan `x-portal-*` di produksi pada `/api/portal-sync`, `/api/chats`, `/api/user-signatures`, `/api/validations`, `/api/visit-schedules`, `/api/client-recommendations`, `/api/client-monitoring`, `/api/planner-feedback`.
- [x] **P0-2** Tolak user di luar whitelist `app_users` / nonaktif (`403` di `server.js` + fungsi SQL `public.is_active_staff()`).
- [x] **P0-3** Isolasi data sensitif (`employees`, gaji, PPh 21) di `shared_ext_snapshot` khusus `SUPER_ADMIN` & `SEKRETARIS`.
- [x] **P0-4** Perketat RLS `workspace_chats` per room/brand & per pengirim.
- [x] **P0-5** Perketat RLS `user_signatures` khusus pemilik + `SUPER_ADMIN`.

### P1 — Tinggi
- [x] **P1-1** Perbaiki kontrak `POST /api/fonnte/blast` (`recipients`, `sentCount`/`failedCount`) di `js/tp-ext.js` + alias di `server.js`.
- [x] **P1-2** Perbaiki kontrak `POST /api/invoices` (`invoiceNo`, `waNumber`, `items[].desc`, `items[].price`) di `js/tp-ext.js` + alias di `server.js`.
- [x] **P1-3** Samakan field `POST /api/document-settings` (`company_tagline`, `company_address`/`address`, `director_name`) di `js/tp.js`, `server.js`, & SQL.
- [x] **P1-4** Perbaiki typo `mgPortfolios(...)` → `mgSavePortfolios(...)` di `js/tp.js`.
- [x] **P1-5** Tambah cek kepemilikan/peran pada `DELETE`/`PATCH` (`user-signatures`, `validations`, `kol-details`, `client-recommendations`, `client-monitoring`, `visit-schedules`, `fonnte/blast`, `chats`).
- [x] **P1-6** Auth di `POST /api/report-pdf` (+ `buildAuthHeaders()` di `js/tp-ui.js`), batas payload PDFKit, dan rate limiter + honeypot (`/api/assistant`, `/api/report-pdf`, `/api/inquiries`).
- [x] **P1-7** `POST /api/uploads`: gagalkan eksplisit (`502`) di Vercel bila Storage gagal & kembalikan `storagePath`.

### P2 — Sedang
- [x] **P2-1** Hapus toast sukses palsu di `js/tp.js` & status `{ ok: true }` palsu di `js/supabase-client.js`.
- [x] **P2-2** Optimasi `stateHydrate()` dengan cache TTL 5 detik + auto re-hydrate saat cold start.
- [x] **P2-3** Sinkronkan seluruh 16 file JSON di `STATE_FILES` ke Supabase (`persistJson`).
- [x] **P2-4** Lengkapi pengecekan seluruh **20 tabel** di `GET /api/health`.
- [x] **P2-5** Samakan aturan `requireAdmin` antara mode Bearer & dev header.
- [x] **P2-6** Dukung logo kop dari `/public/assets/` di `drawPdfHeader`.
- [x] **P2-7** Audit sink `innerHTML` & aktifkan **`Content-Security-Policy`** (enforcing, `script-src 'self'` tanpa `'unsafe-inline'`, 0 inline handler `onerror=`) di `vercel.json`.
- [x] **P2-8** Strip `DEMO_USERS` dari `dist/js/data.js` saat `scripts/build-dist.mjs`.
- [x] **P2-9** Tambah `POST /api/uploads/signed-url` (direct Storage 50 MB) + dukungan di `js/tp-uploads.js` & update label batas ukuran UI.

### P3 — Kecil
- [x] **P3-1** Hapus `.aistudio/` (22,49 MB) + 2 file sisa tak terpakai di `public/assets/aistudio/` (2,66 MB) & update `.gitignore` / `.vercelignore`.
- [x] **P3-2** Rapikan folder bersarang `D:\ThisMudaPortal-main\ThisMudaPortal-main` → `D:\ThisMudaPortal-main`.
- [x] **P3-3** Hapus `bun.lock` (sisakan `package-lock.json`).
- [x] **P3-4** Aktifkan ESLint (`eslint.config.mjs`) — menemukan & memperbaiki duplicate key `'sekretaris'` di `js/data.js`.
- [x] **P3-5** Kompres 9 gambar JPG di `src/assets/images/` (**6,58 MB → 0,84 MB**, -87,2%) ke WebP via Chromium headless + perbarui referensi di kode & `seed.sql` + tambah fallback `.jpg` → `.webp` di `vercel.json`, `server.js`, & `js/portal-schema.js`.
- [x] **P3-6** Tambah verifikasi migrasi lintas OS (`scripts/verify-migrations.mjs`) & GitHub Actions CI (`.github/workflows/ci.yml`).
- [~] **P3-7** Ekstrak helper backend (`lib/rate-limit.js`, `lib/pdf-utils.js`) & rapikan `README.md`. *(Pemecahan file browser `tp.js`/`tp-ui.js`/`tp-ext.js` ditunda sampai `.git` & E2E test aktif.)*

### Verifikasi & Deployment
- [x] `npm ci`, `npm run lint`, `npm test` (22/22), `npm run build`
- [x] Migrasi `00011_security_hardening.sql` diterapkan & 15/15 cek RLS lulus di Supabase **`muda-portal`** (`xyzlbnjxeqfssuaggytd`)
- [ ] **Uji manual UI end-to-end** dengan Supabase & Vercel aktif (login Direktur, PIC, Klien → invoice PDF, blast WA, kop dokumen, upload/hapus media >4 MB, Room Chat, TTD digital, sinkronisasi 2 perangkat)
- [ ] **Revoke/rotate token Supabase `sbp_...`** yang sempat dikirim di chat (*Supabase Dashboard → Account → Access Tokens*)
- [x] **Audit akhir `innerHTML`** (hapus inline `onerror=`, sanitasi `safeNavHref`/`safeSigSrc`/`tpSafeMediaHref`/`tpSafeUrl` di seluruh sink URL dinamis, escape SVG chart labels) & naikkan `Content-Security-Policy-Report-Only` → **`Content-Security-Policy`** (enforcing) di `vercel.json`
- [x] **Push ke GitHub** — tersinkron & ter-push di atas `origin/main` (`b48f08e`, mempertahankan `fx-pic.css`, `fx-pic.js`, `mutationChain`, dan antrean sinkronisasi `supabase-client.js`) ke `https://github.com/Linkaa74/ThisMudaPortal.git` branch `main`

---

## Repository GitHub
- Remote `origin`: `https://github.com/Linkaa74/ThisMudaPortal.git` (branch `main`)
- Git bawaan **GitHub Desktop**: `C:\Users\LENOVO\AppData\Local\GitHubDesktop\app-4.0.1\resources\app\git\cmd\git.exe` (`linkaa74` / `narukiazaruka8b@gmail.com`)

Untuk commit & push perubahan berikutnya dari `D:\ThisMudaPortal-main`:
```powershell
$git = "C:\Users\LENOVO\AppData\Local\GitHubDesktop\app-4.0.1\resources\app\git\cmd\git.exe"
cd D:\ThisMudaPortal-main
& $git status
& $git add .
& $git commit -m "<pesan commit>"
& $git push origin main
```

---

## File Referensi Detail
- [audit-perbaikan/README.md](./audit-perbaikan/README.md) — Indeks folder audit
- [audit-perbaikan/01-ANALISIS-LENGKAP.md](./audit-perbaikan/01-ANALISIS-LENGKAP.md) — Analisis detail akar masalah & nomor baris
- [audit-perbaikan/02-CEKLIS-PERBAIKAN.md](./audit-perbaikan/02-CEKLIS-PERBAIKAN.md) — Ceklis rinci
- [audit-perbaikan/03-TEMUAN-PAYLOAD-DAN-KONTRAK-API.md](./audit-perbaikan/03-TEMUAN-PAYLOAD-DAN-KONTRAK-API.md) — Tabel kontrak API Frontend ↔ Backend
- [supabase/migrations/00011_security_hardening.sql](./supabase/migrations/00011_security_hardening.sql) — Migrasi RLS yang sudah diterapkan ke `muda-portal`

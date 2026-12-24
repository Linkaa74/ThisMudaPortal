# Muda Group — Website & Portal Transparansi

Website profil agensi digital sekaligus Portal Transparansi multi-peran (Direktur, Sekretaris, Manajer Operasional, PIC, dan Klien) untuk **PT Muda Utama Teknologi (Muda Group)**.

## Dokumentasi Utama
- **Supabase** (database, migrasi `00001`–`00011`, RLS, Storage, Realtime, Auth): [`SUPABASE_SETUP.md`](SUPABASE_SETUP.md)
- **Vercel** (deploy statis `dist/` + fungsi serverless `api/index.js`): [`VERCEL_SETUP.md`](VERCEL_SETUP.md)
- **Audit & Ceklis Perbaikan**: [`audit-perbaikan/README.md`](audit-perbaikan/README.md) & [`audit-perbaikan/02-CEKLIS-PERBAIKAN.md`](audit-perbaikan/02-CEKLIS-PERBAIKAN.md)
- **Konfigurasi Environment**: salin [`.env.example`](.env.example) → `.env` untuk pengembangan lokal

## Perintah Penting
```bash
npm ci              # install dependensi
npm run dev         # jalankan server lokal (http://localhost:3000)
npm run lint        # node --check + eslint
npm test            # unit test skema & integrasi server
npm run db:verify   # uji migrasi + RLS lintas OS (butuh PGURL Postgres lokal)
npm run build       # validasi env, compile Tailwind CSS, dan bangun dist/
```

## Modul Backend Helper
- `lib/rate-limit.js` — pembatas frekuensi request in-memory (AI, PDF, inquiry)
- `lib/pdf-utils.js` — sanitasi teks & nama file PDF

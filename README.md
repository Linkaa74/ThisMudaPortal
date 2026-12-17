# Muda-Group
---
## Backend & deployment (new infrastructure)
- **Supabase** (database, RLS, Storage, Realtime, Auth): see [`SUPABASE_SETUP.md`](SUPABASE_SETUP.md). SQL lives in `supabase/migrations/` + `supabase/seed.sql`.
- **Vercel**: see [`VERCEL_SETUP.md`](VERCEL_SETUP.md). Copy `.env.example` → `.env` for local dev.
- Tests: `npm test` (portal-schema + server integration), `npm run db:verify` (migrations + RLS on a throwaway Postgres).

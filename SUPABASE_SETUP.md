# SUPABASE_SETUP.md — Fresh Supabase backend for Muda Group Portal

Everything needed to build the backend from an **empty** Supabase project is in `supabase/`. Nothing is created by hand in the dashboard except the project itself, Auth settings, and your first admin user.

```
supabase/
├── config.toml                          local CLI config (auth redirect URLs, realtime)
├── migrations/
│   ├── 00001_extensions_and_helpers.sql   pgcrypto, set_updated_at(), bump_row_version()
│   ├── 00002_core_schema.sql              19 application tables (PKs, defaults, CHECKs)
│   ├── 00003_server_state_and_versions.sql server_state table + `version` columns
│   ├── 00004_indexes.sql
│   ├── 00005_functions_and_triggers.sql   RBAC helpers + updated_at/version triggers
│   ├── 00006_enable_rls.sql               RLS on every table
│   ├── 00007_rls_policies.sql             explicit per-command policies + grants
│   ├── 00008_storage_buckets.sql          `content-media` bucket (50 MB, mime allowlist)
│   ├── 00009_storage_policies.sql
│   └── 00010_realtime_configuration.sql   REPLICA IDENTITY FULL + publication
├── seed.sql                             non-secret bootstrap data (NO passwords)
└── tests/                               local verification (stubs + RLS assertions)
```
All migrations are idempotent (`if not exists`, `drop … if exists`, `on conflict`). They were applied twice in a row to an empty PostgreSQL 16 database as part of verification.

## 1. Create the project
1. https://supabase.com/dashboard → **New project**. Pick the region closest to your users (e.g. Singapore for Indonesia).
2. Set and **save** a strong database password. Wait until the project is healthy.
3. **Project Settings → API** (or **API Keys**): note
   - **Project URL** → `SUPABASE_URL`
   - **Publishable / anon key** → `SUPABASE_ANON_KEY` (safe for browsers)
   - **Secret / service_role key** → `SUPABASE_SERVICE_ROLE_KEY` (**server only**, never in frontend code)

## 2. Before you run the seed: put YOUR admin emails in `seed.sql`
`app_users` is the role whitelist consulted by RLS (`is_super_admin()` etc.). `seed.sql` ships with the original team's emails. **Edit them to your real addresses before running the seed in production**, or run the fix-up in §5.

## 3. Run the SQL (pick one)
### Option A — Supabase CLI (recommended)
```bash
npm i -g supabase            # or: npx supabase ...
supabase login
supabase link --project-ref <your-project-ref>
supabase db push             # applies supabase/migrations/* in order
psql "<Session pooler or direct connection string from Dashboard > Connect>" -f supabase/seed.sql
```
### Option B — SQL Editor (no CLI)
Open **SQL Editor** and run, **in this order**, the full contents of `00001` … `00010`, then `seed.sql`. Stop on the first error and fix it before continuing.

## 4. Authentication
**Authentication → Providers → Email**: enabled. The app uses `signInWithPassword` and `signUp` (client registration).
- Decide **Confirm email**. If ON, configure SMTP (**Authentication → Emails → SMTP**) — the built-in mailer is heavily rate-limited and not for production.
- **Authentication → URL Configuration**
  - **Site URL**: your production URL, e.g. `https://portal.example.com`
  - **Redirect URLs** (one per line):
    ```
    https://portal.example.com/**
    https://<your-vercel-project>-*.vercel.app/**
    http://localhost:3000/**
    ```
    The app redirects to `window.location.origin + pathname` after OAuth, so every origin you use must be listed.
- **Google sign-in (optional, only for Google Workspace features)**: **Providers → Google** → add OAuth client ID/secret from Google Cloud Console; add the callback `https://<project-ref>.supabase.co/auth/v1/callback` to Google's authorized redirect URIs.
- **No device limits**: do not enable any session timebox/inactivity limit you don't want; Supabase Auth allows many concurrent sessions per user by default. The application enforces no device cap.

## 5. Create the first real admin (no demo accounts exist in production)
Production login is **Supabase Auth only**. The built-in demo accounts and the default-password fallback are disabled on any host other than `localhost`.
1. **Authentication → Users → Add user → Create new user**: your admin email + a strong password, **Auto Confirm User** ON.
2. Make sure the same email is a SUPER_ADMIN in `app_users` (SQL Editor):
```sql
insert into public.app_users (email, name, full_name, role, portal_role_id, active)
values ('you@yourcompany.com', 'Your Name', 'Your Full Name', 'SUPER_ADMIN', 'direktur', true)
on conflict (email) do update set role = 'SUPER_ADMIN', portal_role_id = 'direktur', active = true;
```
3. Remove any seeded whitelist rows you don't want: `delete from public.app_users where email in (...)`.
4. Add other staff the same way (Auth user + `app_users` row with the right `role`/`portal_role_id`).

## 6. Storage
Migration `00008` creates the public-read bucket **`content-media`** (50 MB per file; JPG/PNG/WEBP/GIF/MP4/WEBM/MOV/PDF). `00009` allows public read, staff uploads, and admin deletes.
- Verify: **Storage → content-media** exists. Note the **global** upload size limit also applies (**Storage → Settings**; free plan max 50 MB).
- The server uploads with the service-role key into `portal-uploads/`.

## 7. Realtime
Migration `00010` sets `REPLICA IDENTITY FULL` and adds all application tables to the `supabase_realtime` publication (RLS is applied to Realtime events). Verify: **Database → Publications → supabase_realtime** lists the tables. The client (`js/supabase-client.js`) subscribes to them, auto-resubscribes with exponential backoff, and re-syncs on reconnect, `online`, and tab `visibilitychange`.
`server_state` and `contact_inquiries` are intentionally **not** published.

## 8. Verify RLS
**Locally (fast, no Supabase needed)** — throwaway PostgreSQL with stubbed `auth`/`storage`:
```bash
PGURL=postgres://postgres:<pw>@localhost:5432/postgres npm run db:verify
```
It applies every migration + seed **twice** and asserts: anon cannot read finance/app_users/inquiries/server_state, anon can read public portfolios and submit the contact form, PIC/Client cannot read finance, Secretary/Director can, a Client sees only their own brand, `updated_at`/`version` triggers fire, and Realtime membership.

**On the real project** (SQL Editor):
```sql
begin;
select set_config('request.jwt.claims', '{"role":"authenticated","email":"someone@x.id"}', true);
set local role authenticated;
select count(*) from public.finance_records;   -- expect 0 unless that email is SUPER_ADMIN/SEKRETARIS
rollback;
```
And from outside, with only the anon key: `curl "$SUPABASE_URL/rest/v1/finance_records?select=*" -H "apikey: $SUPABASE_ANON_KEY"` must return `[]` or a permission error — never rows. `server_state` must also never return rows.

## 9. TypeScript types
`types/database.ts` is committed (generated from these exact migrations, `tsc --strict` clean). To regenerate against your live project:
```bash
npx supabase gen types typescript --project-id <your-project-ref> > types/database.ts
```
Helpers: `Tables<'clients'>`, `TablesInsert<'clients'>`, `TablesUpdate<'clients'>`.

## 10. Concurrency & multi-device design
- **No device quota**: `portal_sessions` and the 3-device cap were removed (DB, API, client).
- **Same database for all devices**; isolation is enforced by RLS.
- **Optimistic concurrency**: hot tables (`content_calendar`, `portal_records`, `workspace_chats`, `media_assets`, `clients`, `finance_records`, `kol_details`, `visit_schedules`, `client_incidents`, `server_state`) have a `version` column incremented by trigger on every UPDATE. To avoid overwriting another device's edit, update with a guard: `update … set … where id = $1 and version = $2` and treat 0 rows as a conflict. *The column and trigger are in place; existing UI code still uses last-write-wins until it adopts the guard.*
- Real limits still apply (not enforced by the app): Realtime concurrent connections / messages per second, database connections (use the pooler), bandwidth, and storage — see your Supabase plan's quotas.

## 11. Design notes & limitations
- **Foreign keys**: the data model references other rows by text id with `''` defaults (e.g. `client_id text default ''`). Hard FKs would reject those rows, so relationships are enforced in RLS/application code. Introducing FKs requires a data-model change (nullable refs) and is out of scope here.
- `seed.sql` contains no passwords and no secrets.
- Vercel function body limit (~4.5 MB) caps uploads that go through `/api/uploads`; see `VERCEL_SETUP.md`.

## 12. Initialization checklist
- [ ] Project created, keys saved  - [ ] admin emails edited in `seed.sql`  - [ ] migrations 00001–00010 applied  - [ ] seed applied
- [ ] Email provider + SMTP + Site URL + Redirect URLs set  - [ ] first admin created in Auth **and** `app_users`
- [ ] `content-media` bucket present  - [ ] publication lists the tables  - [ ] anon-key curl returns no private rows

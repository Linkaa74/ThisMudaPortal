# VERCEL_SETUP.md — Deploying to a brand-new Vercel project

Architecture: static front-end (`dist/`, built by `npm run build`) + one Node serverless function (`api/index.js` → `server.js`, Express) for `/api/*`, `/uploads/*`, `/vendor/*`. Data lives in the new Supabase project (see `SUPABASE_SETUP.md`). Do **that first**.

## 1. Create the project & connect the repo
1. Push this repository to GitHub.
2. Vercel Dashboard → **Add New… → Project** → import the repo.
3. Framework Preset: **Other**. Leave **Build Command / Output Directory / Install Command** as detected from `vercel.json` (`npm run build`, `dist`, `npm ci`). Node.js version: 20.x or newer.
4. **Do not click Deploy yet** — set the environment variables first (the build intentionally fails without them).

## 2. Environment variables
Project → **Settings → Environment Variables**. Never commit values; `.env.example` lists names only.

| Variable | Required | Envs | Notes |
|---|---|---|---|
| `SUPABASE_URL` | yes | Prod, Preview | `https://<ref>.supabase.co` |
| `SUPABASE_ANON_KEY` | yes | Prod, Preview | publishable/anon key. Served to browsers by `/api/supabase-config` |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Prod, Preview | **server-only** secret. Mark as **Sensitive**. Needed for `server_state`, Storage uploads, admin ops. Never use a `VITE_`/`NEXT_PUBLIC_` prefix |
| `APP_PUBLIC_URL` | recommended | Prod | `https://portal.example.com` (invoice links) |
| `GEMINI_API_KEY` | optional | Prod, Preview | AI assistant |
| `FONNTE_TOKEN` | optional | Prod | WhatsApp gateway; can instead be set in the app (stored in `server_state`) |
| `ALLOW_HEADER_AUTH` | **never** | — | re-enables forgeable header auth; the build fails if set to `1` |

**Preview vs Production**: ideally point Preview at a **separate Supabase project** (staging) so test data never touches production — set different values per environment. If Preview shares Production's project, add the preview URL pattern to Supabase **Redirect URLs** and understand that preview users write real data.

### Build-time validation
`scripts/validate-env.mjs` runs in `npm run build`. On Vercel it **fails the build** if `SUPABASE_URL`, `SUPABASE_ANON_KEY` or `SUPABASE_SERVICE_ROLE_KEY` is missing/placeholder, if the anon key is actually a `service_role`/`sb_secret_` key, or if a privileged key uses a public prefix. At runtime the server additionally refuses to serve a privileged key as the public key.

## 3. Deploy
Click **Deploy** (or push to the connected branch). `main` → Production; other branches/PRs → Preview.

## 4. Domains
Project → **Settings → Domains** → add your domain, set the DNS records Vercel shows (A/CNAME), wait for the certificate. Then update in Supabase: **Site URL** and **Redirect URLs** (`https://your-domain/**`) and `APP_PUBLIC_URL` in Vercel, and **redeploy**.

## 5. Connect the new Supabase project (checklist)
- [ ] `SUPABASE_URL` matches the **new** project ref (no old `xgvdmiirghasqkpbvwmk` anywhere — the code has no default URL anymore)
- [ ] Redirect URLs include the Vercel production and preview origins
- [ ] Migrations + seed applied; first admin created (Auth user **and** `app_users` row)

## 6. Verify production
```bash
curl -s https://<domain>/api/supabase-config      # {"url":"https://<ref>.supabase.co","configured":true,...}; no service key
curl -s https://<domain>/api/health               # Supabase reachable / schema ready
curl -sI https://<domain>/server.js               # must NOT return source (SPA HTML only)
curl -s -X POST https://<domain>/api/auth/session/acquire -o /dev/null -w "%{http_code}\n"   # 404 (no device cap)
curl -s -X POST https://<domain>/api/invoices -H 'x-portal-user: a' -H 'x-portal-role: direktur' -d '{}' -w "%{http_code}\n"  # 401 (header auth disabled)
```
Then in the browser: log in as your admin, open the portal from two different devices/browsers simultaneously, change a content-calendar item on one and confirm the other updates without refresh; upload a small image and confirm it appears (served from Supabase Storage).

## 7. Platform limits to know (not enforced by the app)
- **Serverless body limit ≈ 4.5 MB**: uploads through `/api/uploads` are capped at 4 MB on Vercel (clear error returned). Larger media needs direct-to-Storage upload (signed upload URLs) — recommended follow-up.
- **Ephemeral disk**: `/tmp` is per-instance; all durable state is in Supabase (`server_state` + tables). `/api/events` (SSE) returns 204 on Vercel; live sync uses Supabase Realtime.
- Function `maxDuration` is 30 s (see `vercel.json`); plan limits for bandwidth, builds and function invocations apply.

## 8. Deployment checklist
- [ ] Supabase project fully initialized  - [ ] all env vars set (Prod + Preview)  - [ ] `SUPABASE_SERVICE_ROLE_KEY` marked Sensitive
- [ ] First deploy green (env validation passed)  - [ ] domain + HTTPS  - [ ] Supabase Site/Redirect URLs updated
- [ ] Verification commands in §6 pass  - [ ] two-device sync test passed  - [ ] `.data/` and `.env` not in the repository

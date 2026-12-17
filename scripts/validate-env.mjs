// Production environment validation. Runs during `npm run build`.
// On Vercel (or NODE_ENV=production / CHECK_ENV=1) a problem FAILS the build; locally it only warns.
const strict = Boolean(process.env.VERCEL || process.env.CHECK_ENV === '1' || process.env.NODE_ENV === 'production')
const env = process.env
const errors = []
const warnings = []

const url = String(env.SUPABASE_URL || '').trim()
const anon = String(env.SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY || '').trim()
const svc = String(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY || '').trim()

function jwtRole(k) {
  const p = k.split('.')
  if (p.length !== 3) return ''
  try { return JSON.parse(Buffer.from(p[1], 'base64url').toString('utf8')).role || '' } catch { return '' }
}
const isPlaceholder = (v) => !v || /TEMPEL_|YOUR_|CHANGE_?ME|xxxx/i.test(v)

if (isPlaceholder(url)) errors.push('SUPABASE_URL belum diisi (format https://<project-ref>.supabase.co).')
else if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(url)) warnings.push('SUPABASE_URL tidak berpola *.supabase.co (OK jika memakai custom domain/self-host).')
if (isPlaceholder(anon)) errors.push('SUPABASE_ANON_KEY (publishable/anon) belum diisi.')
else if (/^sb_secret_/i.test(anon) || jwtRole(anon) === 'service_role') errors.push('SUPABASE_ANON_KEY berisi kunci PRIVILEGED (service_role/secret). Gunakan publishable/anon key.')
if (isPlaceholder(svc)) errors.push('SUPABASE_SERVICE_ROLE_KEY belum diisi. Wajib di server agar server_state, upload, dan operasi admin berfungsi di Vercel.')
else if (anon && svc === anon) errors.push('SUPABASE_SERVICE_ROLE_KEY sama dengan anon key.')
for (const k of Object.keys(env)) {
  if (/^(VITE_|NEXT_PUBLIC_).*(SERVICE_ROLE|SECRET)/i.test(k)) errors.push(`${k}: kunci privileged tidak boleh memakai prefix variabel publik.`)
}
if (env.ALLOW_HEADER_AUTH === '1') errors.push('ALLOW_HEADER_AUTH=1 membuka autentikasi header yang dapat dipalsukan. Jangan aktifkan di produksi.')
if (!env.APP_PUBLIC_URL) warnings.push('APP_PUBLIC_URL kosong (tautan invoice memakai host permintaan).')
if (!env.GEMINI_API_KEY) warnings.push('GEMINI_API_KEY kosong: fitur Asisten AI nonaktif.')
if (!env.FONNTE_TOKEN) warnings.push('FONNTE_TOKEN kosong: dapat diisi dari menu Pengaturan WhatsApp (disimpan di server_state).')

for (const w of warnings) console.warn('[env] WARN ', w)
for (const e of errors) console[strict ? 'error' : 'warn'](`[env] ${strict ? 'ERROR' : 'WARN '} `, e)
if (errors.length && strict) { console.error(`\n[env] ${errors.length} masalah konfigurasi. Build dihentikan.`); process.exit(1) }
console.log(`[env] validasi selesai (${strict ? 'strict' : 'lokal, hanya peringatan'}).`)

// Copies ONLY the public front-end into dist/ (Vercel outputDirectory). Anything not listed here is never published:
// server.js, api/, supabase/, scripts/, tests/, .data, .env*, package files.
import { cpSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(root, 'dist')
const ALLOW = ['index.html', 'favicon.ico', 'css', 'js', 'images', 'public', 'src', 'templates']

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
for (const item of ALLOW) {
  const from = resolve(root, item)
  if (!existsSync(from)) { console.warn(`[build-dist] skip (missing): ${item}`); continue }
  cpSync(from, resolve(out, item), { recursive: true })
}
// Strip DEMO_USERS entries from the production bundle so internal demo emails/hashes never ship publicly.
const distDataJs = resolve(out, 'js/data.js')
if (existsSync(distDataJs)) {
  const src = readFileSync(distDataJs, 'utf8')
  const stripped = src.replace(/const DEMO_USERS = \{[\s\S]*?\n\}/, 'const DEMO_USERS = {}')
  if (stripped !== src) {
    writeFileSync(distDataJs, stripped, 'utf8')
    console.log('[build-dist] stripped DEMO_USERS from dist/js/data.js')
  }
}
// Browser copy of supabase-js. Served as a STATIC file so it never depends on a serverless function tracing node_modules.
const umd = resolve(root, 'node_modules/@supabase/supabase-js/dist/umd/supabase.js')
if (!existsSync(umd)) {
  console.error('[build-dist] ERROR: supabase-js UMD bundle not found. Run `npm ci` first.')
  process.exit(1)
}
mkdirSync(resolve(out, 'vendor'), { recursive: true })
cpSync(umd, resolve(out, 'vendor/supabase-js.js'))
console.log(`[build-dist] dist/ ready: ${ALLOW.join(', ')}`)

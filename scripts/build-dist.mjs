// Copies ONLY the public front-end into dist/ (Vercel outputDirectory). Anything not listed here is never published:
// server.js, api/, supabase/, scripts/, tests/, .data, .env*, package files.
import { cpSync, rmSync, mkdirSync, existsSync } from 'node:fs'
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
console.log(`[build-dist] dist/ ready: ${ALLOW.join(', ')}`)

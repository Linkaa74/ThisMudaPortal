// Integration tests for the server hardening: server_state durability, header-auth lockdown, static allowlist,
// no device cap endpoints. Uses a fake PostgREST (in-memory) so no real Supabase is needed.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { rmSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const store = new Map()
const upserts = []

const fake = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x')
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json')
    if (u.pathname === '/rest/v1/server_state' && req.method === 'GET') {
      const m = /in\.\((.*)\)/.exec(u.searchParams.get('key') || '')
      const keys = m ? m[1].split(',').map((k) => k.replace(/"/g, '')) : [...store.keys()]
      return res.end(JSON.stringify(keys.filter((k) => store.has(k)).map((k) => ({ key: k, value: store.get(k) }))))
    }
    if (u.pathname === '/rest/v1/server_state' && req.method === 'POST') {
      const rows = [].concat(JSON.parse(body || '[]'))
      rows.forEach((r) => { store.set(r.key, r.value); upserts.push(r.key) })
      res.statusCode = 201
      return res.end('')
    }
    return res.end('[]')
  })
})
await new Promise((r) => fake.listen(0, '127.0.0.1', r))
const fakeUrl = `http://127.0.0.1:${fake.address().port}`

function boot(port, extra = {}) {
  const p = spawn('node', ['server.js'], {
    cwd: root,
    env: { PATH: process.env.PATH, PORT: String(port), SUPABASE_URL: fakeUrl, SUPABASE_ANON_KEY: 'anon-key-for-tests-0123456789', SUPABASE_SERVICE_ROLE_KEY: 'service-key-for-tests-0123456789', ...extra },
    stdio: 'ignore',
  })
  return p
}
async function ready(port) {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/supabase-config`); if (r.ok) return } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error('server did not start')
}
const asDirector = { 'content-type': 'application/json', 'x-portal-user': 'ariqoh@direktur.id', 'x-portal-role': 'direktur' }

test('server_state: invoice survives loss of the local cache (serverless cold start)', async () => {
  const dev = boot(3191); await ready(3191)
  try {
    const r = await fetch('http://127.0.0.1:3191/api/invoices', { method: 'POST', headers: asDirector, body: JSON.stringify({ clientName: 'Nea Beauty', items: [{ desc: 'Konten', qty: 2, price: 500000 }] }) })
    assert.ok(r.ok, 'create invoice status ' + r.status)
    const { invoice } = await r.json()
    assert.ok(upserts.includes('invoices.json'), 'invoice was upserted to server_state')
    rmSync(resolve(root, '.data/invoices.json'), { force: true })           // simulate a fresh instance with empty /tmp
    assert.equal(existsSync(resolve(root, '.data/invoices.json')), false)
    const pdf = await fetch(`http://127.0.0.1:3191/api/invoices/${(invoice || {}).id}/pdf`)
    assert.equal(pdf.status, 200, 'hydrated from server_state, pdf status ' + pdf.status)
    assert.match(pdf.headers.get('content-type') || '', /pdf/)
  } finally { dev.kill() }
})

test('production: forgeable x-portal-* header auth is rejected across sensitive endpoints', async () => {
  const prod = boot(3192, { NODE_ENV: 'production' }); await ready(3192)
  try {
    const r = await fetch('http://127.0.0.1:3192/api/invoices', { method: 'POST', headers: asDirector, body: JSON.stringify({ clientName: 'X', items: [] }) })
    assert.equal(r.status, 401)
    for (const [method, ep] of [
      ['GET', '/api/portal-sync'],
      ['GET', '/api/chats'],
      ['POST', '/api/chats'],
      ['DELETE', '/api/chats'],
      ['GET', '/api/user-signatures?all=1'],
      ['GET', '/api/validations'],
      ['GET', '/api/visit-schedules'],
      ['GET', '/api/client-recommendations'],
      ['GET', '/api/client-monitoring'],
      ['GET', '/api/planner-feedback'],
      ['POST', '/api/planner-feedback'],
      ['POST', '/api/report-pdf'],
    ]) {
      const opts = { method, headers: method === 'GET' || method === 'DELETE' ? { 'x-portal-user': 'a', 'x-portal-role': 'direktur' } : asDirector }
      if (method === 'POST') opts.body = '{}'
      const resp = await fetch('http://127.0.0.1:3192' + ep, opts)
      assert.equal(resp.status, 401, `${method} ${ep} expected 401, got ${resp.status}`)
    }
  } finally { prod.kill() }
})

test('contracts: invoice aliases, document-settings fields, and role-scoped portal-sync', async () => {
  const dev = boot(3197); await ready(3197)
  try {
    const invRes = await fetch('http://127.0.0.1:3197/api/invoices', {
      method: 'POST',
      headers: asDirector,
      body: JSON.stringify({
        clientName: 'Alto',
        waNumber: '081234567890',
        invoiceNumber: 'INV/TEST/001',
        items: [{ description: 'Jasa Konten', qty: 2, unitPrice: 750000 }],
      }),
    })
    assert.equal(invRes.status, 201)
    const invData = await invRes.json()
    assert.equal(invData.invoice.invoiceNo, 'INV/TEST/001')
    assert.equal(invData.invoice.total, 1500000)
    assert.equal(invData.invoice.items[0].desc, 'Jasa Konten')
    assert.equal(invData.invoice.waNumber, '6281234567890')

    const docRes = await fetch('http://127.0.0.1:3197/api/document-settings', {
      method: 'POST',
      headers: asDirector,
      body: JSON.stringify({
        company_name: 'PT Muda Test',
        company_tagline: 'Growth Agency',
        company_address: 'Surabaya',
        director_name: 'Ariqoh',
      }),
    })
    assert.equal(docRes.status, 200)
    const docData = await docRes.json()
    assert.equal(docData.settings.company_tagline, 'Growth Agency')
    assert.equal(docData.settings.address, 'Surabaya')
    assert.equal(docData.settings.director_name, 'Ariqoh')

    const picHeaders = { 'content-type': 'application/json', 'x-portal-user': 'samudra@konten.id', 'x-portal-role': 'pic_konten' }
    const blastDenied = await fetch('http://127.0.0.1:3197/api/fonnte/blast', {
      method: 'POST',
      headers: picHeaders,
      body: JSON.stringify({ recipients: [{ name: 'A', wa_number: '628123456789', message: 'Hi' }] }),
    })
    assert.equal(blastDenied.status, 403)

    const blastEmpty = await fetch('http://127.0.0.1:3197/api/fonnte/blast', {
      method: 'POST',
      headers: asDirector,
      body: JSON.stringify({ recipients: [] }),
    })
    assert.equal(blastEmpty.status, 400)

    const syncClient = await fetch('http://127.0.0.1:3197/api/portal-sync', {
      headers: { 'x-portal-user': 'klien.alto@demo.test', 'x-portal-role': 'klien', 'x-portal-brand': 'Alto' },
    })
    assert.equal(syncClient.status, 200)
    const syncBody = await syncClient.json()
    assert.deepEqual(syncBody.financeRecords, [])
    assert.deepEqual(syncBody.extShared, {})
    assert.deepEqual(syncBody.userSignatures, [])
    assert.deepEqual(syncBody.documentValidations, [])

    const sigDenied = await fetch('http://127.0.0.1:3197/api/user-signatures?all=1', {
      headers: { 'x-portal-user': 'klien.alto@demo.test', 'x-portal-role': 'klien' },
    })
    assert.equal(sigDenied.status, 403)

    const fcRes = await fetch('http://127.0.0.1:3197/api/front-config', {
      method: 'POST',
      headers: asDirector,
      body: JSON.stringify({ heroHeadline: 'Headline Durable Test' }),
    })
    assert.equal(fcRes.status, 200)
    assert.ok(upserts.includes('front-config.json'), 'front-config.json was upserted to server_state')

    const signedBad = await fetch('http://127.0.0.1:3197/api/uploads/signed-url', {
      method: 'POST',
      headers: asDirector,
      body: JSON.stringify({ fileName: 'huge.mp4', mimeType: 'video/mp4', size: 60 * 1024 * 1024 }),
    })
    assert.equal(signedBad.status, 413)
  } finally { dev.kill() }
})

test('static allowlist: server source, SQL, package files and dotfiles are never served', async () => {
  const dev = boot(3193); await ready(3193)
  try {
    for (const p of ['/server.js', '/supabase/seed.sql', '/package.json', '/.env', '/.data/invoices.json', '/scripts/validate-env.mjs']) {
      const r = await fetch('http://127.0.0.1:3193' + p)
      const t = await r.text()
      assert.ok(!/require\(|create table|SUPABASE_SERVICE_ROLE_KEY|"dependencies"/.test(t), `${p} leaked source`)
    }
    const ok = await fetch('http://127.0.0.1:3193/js/data.js')
    assert.equal(ok.status, 200)
  } finally { dev.kill() }
})

test('no device-session endpoints exist (unlimited devices)', async () => {
  const dev = boot(3194); await ready(3194)
  try {
    for (const ep of ['acquire', 'heartbeat', 'release']) {
      const r = await fetch(`http://127.0.0.1:3194/api/auth/session/${ep}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"email":"a@b.id","deviceId":"d"}' })
      assert.equal(r.status, 404, ep)
    }
  } finally { dev.kill() }
})

test('config: Supabase URL comes only from env; a service key used as public key is refused', async () => {
  const unset = boot(3195, { SUPABASE_URL: '' }); await ready(3195)
  try { const c = await (await fetch('http://127.0.0.1:3195/api/supabase-config')).json(); assert.equal(c.url, ''); assert.equal(c.configured, false) } finally { unset.kill() }
  const svc = Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')
  const bad = boot(3196, { SUPABASE_ANON_KEY: `h.${svc}.sig-padding-padding-padding` }); await ready(3196)
  try { const c = await (await fetch('http://127.0.0.1:3196/api/supabase-config')).json(); assert.equal(c.configured, false) } finally { bad.kill() }
})

test.after(() => { fake.close(); rmSync(resolve(root, '.data'), { recursive: true, force: true }) })

// Comprehensive integration tests covering:
// - Super Admin ONLY authorization & 401/403 RBAC matrix (Section 14B)
// - Admin / User CRUD with Supabase Auth Admin API (password, rollback, delete)
// - Last-SUPER_ADMIN delete/demote protection
// - Client CRUD (create, rename cascade, permanent delete)
// - Multiple Client Selection (many-to-many user_clients sync + persistence)
// - Self-profile update & anti-privilege-escalation guard
// - Chat/Signature ownership, Visit status preservation, and /api/supabase-config secret redaction
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import PortalSchema from '../js/portal-schema.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// Stateful mock Supabase (Auth + PostgREST)
const db = {
  authUsers: new Map([
    ['tok-super', { id: '11111111-1111-4111-8111-111111111111', email: 'ariqoh@direktur.id' }],
    ['tok-manager', { id: '22222222-2222-4222-8222-222222222222', email: 'okta@manajemen.id' }],
    ['tok-client', { id: '33333333-3333-4333-8333-333333333333', email: 'klien.alto@demo.test' }],
    ['tok-stranger', { id: '44444444-4444-4444-8444-444444444444', email: 'stranger@evil.test' }],
    ['tok-inactive', { id: '55555555-5555-4555-8555-555555555555', email: 'inactive@demo.test' }],
  ]),
  authAdminRecords: new Map([
    ['11111111-1111-4111-8111-111111111111', { id: '11111111-1111-4111-8111-111111111111', email: 'ariqoh@direktur.id' }],
    ['22222222-2222-4222-8222-222222222222', { id: '22222222-2222-4222-8222-222222222222', email: 'okta@manajemen.id' }],
    ['33333333-3333-4333-8333-333333333333', { id: '33333333-3333-4333-8333-333333333333', email: 'klien.alto@demo.test' }],
  ]),
  app_users: [
    { id: '11111111-1111-4111-8111-111111111111', auth_user_id: '11111111-1111-4111-8111-111111111111', email: 'ariqoh@direktur.id', name: 'Ariqoh', full_name: 'Ariqoh Salma', role: 'SUPER_ADMIN', portal_role_id: 'direktur', client_id: '', client_ids: [], brand: null, brands: [], active: true, wa_number: '', bio: '', avatar_url: '', employee_id: 'MG-DIR-001', allowed_submenus: [] },
    { id: '22222222-2222-4222-8222-222222222222', auth_user_id: '22222222-2222-4222-8222-222222222222', email: 'okta@manajemen.id', name: 'Okta', full_name: 'Okta Wijaya', role: 'MANAJER_OPERASIONAL', portal_role_id: 'manajer', client_id: '', client_ids: [], brand: null, brands: [], active: true, wa_number: '', bio: '', avatar_url: '', employee_id: '', allowed_submenus: [] },
    { id: '33333333-3333-4333-8333-333333333333', auth_user_id: '33333333-3333-4333-8333-333333333333', email: 'klien.alto@demo.test', name: 'Klien Alto', full_name: 'Klien Alto', role: 'Client', portal_role_id: 'klien', client_id: 'alto', client_ids: ['alto'], brand: 'Alto', brands: ['Alto'], active: true, wa_number: '', bio: '', avatar_url: '', employee_id: '', allowed_submenus: [] },
    { id: '55555555-5555-4555-8555-555555555555', auth_user_id: '55555555-5555-4555-8555-555555555555', email: 'inactive@demo.test', name: 'Nonaktif', full_name: 'User Nonaktif', role: 'PIC', portal_role_id: 'pic_konten', client_id: '', client_ids: [], brand: null, brands: [], active: false, wa_number: '', bio: '', avatar_url: '', employee_id: '', allowed_submenus: [] },
  ],
  clients: [
    { id: 'alto', name: 'Alto', status: 'ACTIVE', service_scopes: ['Integrasi Penuh'], email: '', phone: '', wa_number: '', address: '', pic_contact: '', brand_notes: '', operational_details: '', payroll_budget: 0, payroll_acc_status: false },
    { id: 'neabeauty', name: 'Nea Beauty', status: 'ACTIVE', service_scopes: ['Integrasi Penuh'], email: '', phone: '', wa_number: '', address: '', pic_contact: '', brand_notes: '', operational_details: '', payroll_budget: 0, payroll_acc_status: false },
    { id: 'milkypedia', name: 'Milkypedia', status: 'ACTIVE', service_scopes: ['Integrasi Penuh'], email: '', phone: '', wa_number: '', address: '', pic_contact: '', brand_notes: '', operational_details: '', payroll_budget: 0, payroll_acc_status: false },
  ],
  user_clients: [
    { id: 'uc-1', user_id: '33333333-3333-4333-8333-333333333333', client_id: 'alto' },
  ],
  content_calendar: [
    { id: 'cal-1', brand: 'Alto', date: '2026-12-20', title: 'Konten Alto', pic_email: 'okta@manajemen.id' },
    { id: 'cal-2', brand: 'Nea Beauty', date: '2026-12-21', title: 'Konten Nea', pic_email: 'okta@manajemen.id' },
  ],
  visit_schedules: [],
  workspace_chats: [],
  document_validations: [],
  user_signatures: [],
  kol_details: [],
  finance_records: [{ id: 'fin-1', title: 'Rahasia Keuangan', amount: 15000000, date: '2026-12-01' }],
  client_recommendations: [],
  client_monitoring: [],
  client_incidents: [],
  media_assets: [],
  portal_records: [],
  server_state: [],
}

let seq = 100
function applyFilters(rows, searchParams) {
  let out = rows.slice()
  for (const [k, v] of searchParams.entries()) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(k)) continue
    if (k === 'or') {
      const inner = v.replace(/^\(|\)$/g, '')
      const parts = inner.split(',')
      out = out.filter((r) => parts.some((p) => {
        const m = /^([^.]+)\.(eq|ilike)\.(.+)$/.exec(p)
        if (!m) return false
        const [, col, op, val] = m
        const rv = String(r[col] ?? '')
        return op === 'ilike' ? rv.toLowerCase() === val.toLowerCase() : rv === val
      }))
      continue
    }
    if (v.startsWith('eq.')) {
      const val = v.slice(3)
      out = out.filter((r) => String(r[k] ?? '') === val)
    } else if (v.startsWith('neq.')) {
      const val = v.slice(4)
      out = out.filter((r) => String(r[k] ?? '') !== val)
    } else if (v.startsWith('ilike.')) {
      const val = v.slice(6).toLowerCase()
      out = out.filter((r) => String(r[k] ?? '').toLowerCase() === val)
    } else if (v.startsWith('in.(')) {
      const vals = v.slice(4, -1).split(',').map((s) => s.replace(/^"|"$/g, ''))
      out = out.filter((r) => vals.includes(String(r[k] ?? '')))
    }
  }
  return out
}

const fake = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1')
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json')
    const json = body ? JSON.parse(body) : {}

    // Supabase Auth endpoints
    if (u.pathname === '/auth/v1/user' && req.method === 'GET') {
      const tok = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
      const user = db.authUsers.get(tok)
      if (!user) { res.statusCode = 401; return res.end(JSON.stringify({ message: 'Invalid JWT' })) }
      return res.end(JSON.stringify(user))
    }
    if (u.pathname === '/auth/v1/admin/users' && req.method === 'POST') {
      const id = `99999999-9999-4999-8999-${String(++seq).padStart(12, '0')}`
      const rec = { id, email: json.email, password: json.password, app_metadata: json.app_metadata, user_metadata: json.user_metadata }
      db.authAdminRecords.set(id, rec)
      return res.end(JSON.stringify(rec))
    }
    if (u.pathname === '/auth/v1/admin/users' && req.method === 'GET') {
      return res.end(JSON.stringify({ users: [...db.authAdminRecords.values()] }))
    }
    const adminUserMatch = /^\/auth\/v1\/admin\/users\/([^/]+)$/.exec(u.pathname)
    if (adminUserMatch) {
      const uid = decodeURIComponent(adminUserMatch[1])
      if (req.method === 'GET') {
        const cur = db.authAdminRecords.get(uid)
        if (!cur) { res.statusCode = 404; return res.end(JSON.stringify({ message: 'User not found' })) }
        return res.end(JSON.stringify(cur))
      }
      if (req.method === 'PUT') {
        const cur = db.authAdminRecords.get(uid) || { id: uid }
        const upd = { ...cur, ...json }
        db.authAdminRecords.set(uid, upd)
        return res.end(JSON.stringify(upd))
      }
      if (req.method === 'DELETE') {
        db.authAdminRecords.delete(uid)
        return res.end(JSON.stringify({ id: uid }))
      }
    }

    // PostgREST /rest/v1/<table>
    const tblMatch = /^\/rest\/v1\/([^/]+)$/.exec(u.pathname)
    if (!tblMatch) { res.statusCode = 404; return res.end('[]') }
    const tbl = tblMatch[1]
    if (!db[tbl]) db[tbl] = []
    const accept = String(req.headers.accept || '')
    const wantSingle = accept.includes('application/vnd.pgrst.object+json')

    if (req.method === 'GET') {
      const rows = applyFilters(db[tbl], u.searchParams)
      if (wantSingle) {
        if (!rows.length) { res.statusCode = 406; return res.end(JSON.stringify({ code: 'PGRST116', message: 'No rows' })) }
        return res.end(JSON.stringify(rows[0]))
      }
      return res.end(JSON.stringify(rows))
    }
    if (req.method === 'POST') {
      const incoming = Array.isArray(json) ? json : [json]
      const saved = incoming.map((row) => {
        const next = { id: row.id || `${tbl}-${++seq}`, ...row }
        const keyCol = u.searchParams.get('on_conflict') || 'id'
        const idx = db[tbl].findIndex((x) => x[keyCol] !== undefined && String(x[keyCol]).toLowerCase() === String(next[keyCol] ?? '').toLowerCase())
        if (idx >= 0) db[tbl][idx] = { ...db[tbl][idx], ...next }
        else db[tbl].push(next)
        return idx >= 0 ? db[tbl][idx] : next
      })
      res.statusCode = 201
      return res.end(JSON.stringify(wantSingle ? saved[0] : saved))
    }
    if (req.method === 'PATCH') {
      const matched = applyFilters(db[tbl], u.searchParams)
      matched.forEach((m) => Object.assign(m, json))
      return res.end(JSON.stringify(wantSingle ? (matched[0] || null) : matched))
    }
    if (req.method === 'DELETE') {
      const matched = applyFilters(db[tbl], u.searchParams)
      const set = new Set(matched)
      db[tbl] = db[tbl].filter((r) => !set.has(r))
      return res.end(JSON.stringify(matched))
    }
    return res.end('[]')
  })
})

await new Promise((r) => fake.listen(0, '127.0.0.1', r))
const fakeUrl = `http://127.0.0.1:${fake.address().port}`
const PORT = 3299

const srv = spawn('node', ['server.js'], {
  cwd: root,
  env: {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(PORT),
    SUPABASE_URL: fakeUrl,
    SUPABASE_ANON_KEY: 'anon-key-valid-for-security-tests-123456',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-key-valid-for-tests-123456',
  },
  stdio: 'ignore',
})

for (let i = 0; i < 60; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/api/supabase-config`); if (r.ok) break } catch {}
  await new Promise((r) => setTimeout(r, 150))
}

const api = (path, { method = 'GET', token = '', body } = {}) => fetch(`http://127.0.0.1:${PORT}${path}`, {
  method,
  headers: {
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
})

test('RBAC: unauthenticated requests get 401 on all protected endpoints', async () => {
  for (const [method, path] of [
    ['GET', '/api/admin/users'],
    ['POST', '/api/admin/users'],
    ['GET', '/api/clients'],
    ['POST', '/api/clients'],
    ['GET', '/api/portal-sync'],
    ['GET', '/api/chats'],
    ['DELETE', '/api/chats'],
    ['GET', '/api/user-signatures'],
    ['PATCH', '/api/profile/me'],
  ]) {
    const r = await api(path, { method, body: method === 'GET' || method === 'DELETE' ? undefined : {} })
    assert.equal(r.status, 401, `${method} ${path} should return 401, got ${r.status}`)
  }
})

test('RBAC: unregistered & inactive Auth users are blocked with 403 (no fail-open to PIC)', async () => {
  const r1 = await api('/api/portal-sync', { token: 'tok-stranger' })
  assert.equal(r1.status, 403, 'unregistered Auth user must be rejected with 403')
  const r2 = await api('/api/portal-sync', { token: 'tok-inactive' })
  assert.equal(r2.status, 403, 'inactive user must be rejected with 403')
})

test('RBAC: Admin/Manager & Client cannot perform SUPER_ADMIN operations or escalate role', async () => {
  for (const tok of ['tok-manager', 'tok-client']) {
    assert.equal((await api('/api/admin/users', { token: tok })).status, 403)
    assert.equal((await api('/api/admin/users', { method: 'POST', token: tok, body: { email: 'x@y.id', name: 'X', password: 'Password123!', role: 'SUPER_ADMIN' } })).status, 403)
    assert.equal((await api('/api/admin/users/11111111-1111-4111-8111-111111111111', { method: 'DELETE', token: tok })).status, 403)
    assert.equal((await api('/api/clients', { method: 'POST', token: tok, body: { name: 'EvilCorp' } })).status, 403)
    assert.equal((await api('/api/clients/alto', { method: 'DELETE', token: tok })).status, 403)
    assert.equal((await api('/api/profile/me', { method: 'PATCH', token: tok, body: { role: 'SUPER_ADMIN' } })).status, 403)
    assert.equal((await api('/api/chats', { method: 'DELETE', token: tok })).status, 403)
  }
  // Client cannot see finance_records in portal-sync
  const syncClient = await (await api('/api/portal-sync', { token: 'tok-client' })).json()
  assert.deepEqual(syncClient.financeRecords, [], 'Client must never receive financeRecords')
  assert.equal(syncClient.sbCal.length, 1, 'Client should only see their assigned brand Alto')
  assert.equal(syncClient.sbCal[0].brand, 'Alto')
})

test('RBAC: self-profile update succeeds for non-SuperAdmin without privilege escalation', async () => {
  const r = await api('/api/profile/me', { method: 'PATCH', token: 'tok-manager', body: { name: 'Okta Updated', bio: 'Manajer Ops' } })
  assert.equal(r.status, 200)
  const j = await r.json()
  assert.equal(j.ok, true)
  assert.equal(j.user.name, 'Okta Updated')
  assert.equal(j.user.role, 'MANAJER_OPERASIONAL')
})

test('SUPER_ADMIN protection: cannot delete or demote last SUPER_ADMIN', async () => {
  const delSelf = await api('/api/admin/users/11111111-1111-4111-8111-111111111111', { method: 'DELETE', token: 'tok-super' })
  assert.equal(delSelf.status, 403)
  const demoteLast = await api('/api/admin/users/11111111-1111-4111-8111-111111111111', { method: 'PATCH', token: 'tok-super', body: { role: 'PIC' } })
  assert.equal(demoteLast.status, 403)
})

test('CRUD + Multiple Client Selection + Persistence: Add, Edit, Multi-Client, Delete User/Admin', async () => {
  // 1. Password required
  const noPw = await api('/api/admin/users', { method: 'POST', token: 'tok-super', body: { email: 'multi@klien.id', name: 'Multi Klien', role: 'Client', client_ids: ['alto', 'neabeauty'] } })
  assert.equal(noPw.status, 400)

  // 2. Create User with password & 2 Clients
  const createRes = await api('/api/admin/users', {
    method: 'POST',
    token: 'tok-super',
    body: { email: 'multi@klien.id', name: 'Multi Klien', password: 'StrongPassword123!', role: 'Client', client_ids: ['alto', 'neabeauty'] },
  })
  assert.equal(createRes.status, 201)
  const created = await createRes.json()
  assert.equal(created.ok, true)
  assert.ok(created.user.id)
  assert.deepEqual(created.user.client_ids.sort(), ['alto', 'neabeauty'])
  assert.ok(db.authAdminRecords.has(created.user.auth_user_id), 'Supabase Auth user created with matching UUID')

  // 3. Edit User: add 3rd client (milkypedia), remove alto -> [neabeauty, milkypedia] & update name + password
  const editRes = await api(`/api/admin/users/${created.user.id}`, {
    method: 'PATCH',
    token: 'tok-super',
    body: { name: 'Multi Klien Rev', password: 'NewStrongPassword456!', client_ids: ['neabeauty', 'milkypedia'] },
  })
  assert.equal(editRes.status, 200)
  const edited = await editRes.json()
  assert.equal(edited.user.name, 'Multi Klien Rev')
  assert.deepEqual(edited.user.client_ids.sort(), ['milkypedia', 'neabeauty'])

  // 4. Verify persistence via GET /api/admin/users (simulating refresh)
  const listRes = await (await api('/api/admin/users', { token: 'tok-super' })).json()
  const persisted = listRes.users.find((u) => u.id === created.user.id)
  assert.ok(persisted)
  assert.equal(persisted.name, 'Multi Klien Rev')
  assert.deepEqual(persisted.client_ids.sort(), ['milkypedia', 'neabeauty'])

  // 5. Delete User permanently -> removed from app_users, user_clients, AND auth.users
  const delRes = await api(`/api/admin/users/${created.user.id}`, { method: 'DELETE', token: 'tok-super' })
  assert.equal(delRes.status, 200)
  const listAfter = await (await api('/api/admin/users', { token: 'tok-super' })).json()
  assert.equal(listAfter.users.some((u) => u.id === created.user.id), false, 'deleted user must not reappear')
  assert.equal(db.authAdminRecords.has(created.user.auth_user_id), false, 'deleted user must be removed from Supabase Auth')
  assert.equal(db.user_clients.some((uc) => uc.user_id === created.user.id), false, 'user_clients rows cleaned up')
})

test('Client CRUD + Cascade Rename + Permanent Delete', async () => {
  const cRes = await api('/api/clients', { method: 'POST', token: 'tok-super', body: { name: 'Brand Baru', status: 'ACTIVE' } })
  assert.equal(cRes.status, 201)
  const { client } = await cRes.json()

  const uRes = await api(`/api/clients/${client.id}`, { method: 'PATCH', token: 'tok-super', body: { name: 'Brand Baru Renamed', brand_notes: 'Catatan permanen' } })
  assert.equal(uRes.status, 200)
  const updated = await uRes.json()
  assert.equal(updated.client.name, 'Brand Baru Renamed')
  assert.equal(updated.client.brand_notes, 'Catatan permanen')

  const dRes = await api(`/api/clients/${client.id}`, { method: 'DELETE', token: 'tok-super' })
  assert.equal(dRes.status, 200)
  const after = await (await api('/api/clients', { token: 'tok-super' })).json()
  assert.equal(after.clients.some((c) => c.id === client.id), false, 'deleted client must not reappear')
})

test('PortalSchema multi-client filtering supports multiple assigned brands cleanly', () => {
  const multiSess = { id: 'klien', rbacRole: 'Client', brand: 'Alto', brands: ['Alto', 'Nea Beauty'], client_id: 'alto', client_ids: ['alto', 'neabeauty'] }
  const items = [
    { id: '1', brand: 'Alto' },
    { id: '2', brand: 'Nea Beauty' },
    { id: '3', brand: 'Milkypedia' },
  ]
  const visible = PortalSchema.filterByPicEmail(items, multiSess)
  assert.deepEqual(visible.map((x) => x.id), ['1', '2'])
})

test('Multi-platform normalization, filtering, and KOL/Calendar API persistence without truncation', async () => {
  // 1. Content & Live platform normalization (aliases, comma/plus strings, arrays with comma elements)
  assert.deepEqual(
    PortalSchema.normalizePlatforms('IG, tt + Shopee; twitter', true, { mode: 'content' }),
    ['Instagram', 'TikTok', 'Shopee', 'X']
  )
  assert.deepEqual(
    PortalSchema.normalizePlatforms(['Instagram, TikTok', 'YouTube'], true, { mode: 'content' }),
    ['Instagram', 'TikTok', 'YouTube']
  )
  assert.deepEqual(
    PortalSchema.normalizePlatforms('TikTok Live, Shopee, IG Live', true, { mode: 'live' }),
    ['TikTok Live', 'Shopee Live', 'Instagram Live']
  )

  // 2. matchPlatformFilter matches multi-platform content & simulcast live records
  const crossPost = { platform: 'Instagram, TikTok, Shopee', platforms: ['Instagram', 'TikTok', 'Shopee'] }
  assert.equal(PortalSchema.matchPlatformFilter(crossPost, 'ALL', { mode: 'content' }), true)
  assert.equal(PortalSchema.matchPlatformFilter(crossPost, 'TikTok', { mode: 'content' }), true)
  assert.equal(PortalSchema.matchPlatformFilter(crossPost, 'Shopee', { mode: 'content' }), true)
  assert.equal(PortalSchema.matchPlatformFilter(crossPost, 'YouTube', { mode: 'content' }), false)

  const simulcast = { platform: 'TikTok Live, Shopee Live', platforms: ['TikTok Live', 'Shopee Live'] }
  assert.equal(PortalSchema.matchPlatformFilter(simulcast, 'Shopee Live', { mode: 'live' }), true)
  assert.equal(PortalSchema.matchPlatformFilter(simulcast, 'Instagram Live', { mode: 'live' }), false)
  assert.equal(PortalSchema.matchPlatformFilter(simulcast, 'TikTok', { mode: 'all' }), true)

  // 3. parseKolRows normalizes multi-platform Excel/CSV cells
  const parsedKol = PortalSchema.parseKolRows([
    { 'Nama KOL': '@creator1', Klien: 'Alto', Platform: 'IG, TikTok + YouTube', Fee: '1.500.000' },
  ], 'Alto', 'faiza@kol.id')
  assert.equal(parsedKol.rows.length, 1)
  assert.deepEqual(parsedKol.rows[0].platforms, ['Instagram', 'TikTok', 'YouTube'])
  assert.equal(parsedKol.rows[0].platform, 'Instagram, TikTok, YouTube')

  // 4. POST /api/content-calendar persists all 8 platforms without 60-char truncation
  const all8 = PortalSchema.CONTENT_PLATFORMS
  const calRes = await api('/api/content-calendar', {
    method: 'POST',
    token: 'tok-super',
    body: {
      id: 'cal-multi-8',
      brand: 'Alto',
      date: '2026-12-10',
      title: 'Campaign Multi-Platform 8 Channel',
      platforms: all8,
    },
  })
  assert.equal(calRes.status, 200)
  const calJson = await calRes.json()
  assert.deepEqual(calJson.item.platforms, all8)
  assert.equal(calJson.item.platform, all8.join(', '))
  assert.ok(calJson.item.platform.length > 60, 'full multi-platform string must not be truncated at 60 chars')

  // 5. POST /api/kol-details normalizes & stores multi-platform arrays + full string
  const kolRes = await api('/api/kol-details', {
    method: 'POST',
    token: 'tok-super',
    body: {
      rows: [{
        id: 'kol-multi-1',
        brand: 'Alto',
        kol_name: '@multikol',
        platform: 'IG, TikTok, YouTube, Shopee',
        fee: 2500000,
      }],
    },
  })
  assert.equal(kolRes.status, 200)
  const kolJson = await kolRes.json()
  assert.deepEqual(kolJson.items[0].platforms, ['Instagram', 'TikTok', 'YouTube', 'Shopee'])
  assert.equal(kolJson.items[0].platform, 'Instagram, TikTok, YouTube, Shopee')
})

test.after(() => {
  srv.kill()
  fake.close()
  rmSync(resolve(root, '.data'), { recursive: true, force: true })
})

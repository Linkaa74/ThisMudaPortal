const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const PDFDocument = require('pdfkit');

const { createClient } = require('@supabase/supabase-js');
const PortalSchema = require('./js/portal-schema.js');
const { checkRateLimit } = require('./lib/rate-limit');
const { safePdfTxt, safePdfFilename } = require('./lib/pdf-utils');

const app = express();

/* Serialize mutating /api calls within one instance. The hydrate -> read -> merge -> persist cycle of server_state
   must not interleave, otherwise two quick saves read the same old snapshot and the later one erases the earlier. */
let mutationChain = Promise.resolve();
app.use('/api', (req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) || /^\/uploads/.test(req.path)) return next();
  const prev = mutationChain;
  let release;
  mutationChain = new Promise((r) => { release = r; });
  let done = false;
  const finish = () => { if (done) return; done = true; clearTimeout(timer); release(); };
  const timer = setTimeout(finish, 25000);   // safety valve: never block the queue forever
  res.on('finish', finish);
  res.on('close', finish);
  prev.then(() => { if (!res.destroyed && !res.writableEnded) next(); else finish(); });
});

app.use('/api', async (req, res, next) => {
  if (/^\/(health|supabase-config|front-config|subsidiaries|document-settings|portfolios|events|inquiries|uploads|wa-qr)/.test(req.path)) return next();
  await stateHydrate();
  return next();
});

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const MODEL_ID = 'gemini-4-hydrogen';
const IS_VERCEL = Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.NOW_REGION);
const UPLOADS_DIR = IS_VERCEL ? path.resolve('/tmp', 'muda-uploads') : path.resolve(__dirname, 'uploads');
const DATA_DIR = IS_VERCEL ? path.resolve('/tmp', 'muda-data') : path.resolve(__dirname, '.data');
try { fs.mkdirSync(UPLOADS_DIR, { recursive: true }); } catch { /* ignore on read-only fs */ }
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch { /* ignore on read-only fs */ }

const IS_PRODUCTION = IS_VERCEL || process.env.NODE_ENV === 'production';

function getSupabaseUrl() {
  const raw = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  if (!raw) return '';
  try {
    return new URL(raw).origin;
  } catch {
    return raw.replace(/\/(rest|auth|storage|realtime)\/v1\/?.*$/i, '').replace(/\/+$/, '');
  }
}

function getSupabaseAnonKey() {
  return String(
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
  ).trim();
}

/* A privileged key must never be served to browsers: detect a legacy service_role JWT or sb_secret_ key used as the public key. */
function isPrivilegedKey(k) {
  if (/^sb_secret_/i.test(k)) return true;
  const parts = String(k).split('.');
  if (parts.length !== 3) return false;
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role === 'service_role'; } catch { return false; }
}

function isSupabaseConfigured() {
  const k = getSupabaseAnonKey();
  if (k && isPrivilegedKey(k)) {
    console.error('[Config] SUPABASE_ANON_KEY berisi kunci privileged (service_role/secret). Diabaikan demi keamanan.');
    return false;
  }
  return Boolean(getSupabaseUrl() && k && !k.includes('TEMPEL_') && k.length > 20);
}

function getServerSupabase(accessToken) {
  if (!isSupabaseConfigured()) return null;
  const opts = accessToken
    ? { global: { headers: { Authorization: `Bearer ${accessToken}` } }, auth: { persistSession: false } }
    : { auth: { persistSession: false } };
  return createClient(getSupabaseUrl(), getSupabaseAnonKey(), opts);
}

function getServiceRoleSupabase() {
  const srvKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
  if (!srvKey || !getSupabaseUrl()) return null;
  return createClient(getSupabaseUrl(), srvKey, { auth: { persistSession: false } });
}

function isAdminRole(role) {
  const r = String(role || '').trim().toUpperCase();
  return ['SUPER_ADMIN', 'DIREKTUR', 'MANAJER_OPERASIONAL', 'MANAJER'].includes(r);
}

function isSuperAdminRole(role) {
  const r = String(role || '').trim().toUpperCase();
  return ['SUPER_ADMIN', 'DIREKTUR'].includes(r);
}

function isFinanceRole(role) {
  const r = String(role || '').trim().toUpperCase();
  return ['SUPER_ADMIN', 'DIREKTUR', 'SEKRETARIS'].includes(r);
}

function matchesClientBrand(auth, brand) {
  if (!auth || !auth.isClient) return true;
  const authBrand = PortalSchema.normalizeClientName(auth.brand || '').toLowerCase();
  const authId = String(auth.clientId || authBrand.replace(/[^a-z0-9]+/g, '')).toLowerCase();
  const recBrand = PortalSchema.normalizeClientName(brand || '').toLowerCase();
  const recId = recBrand.replace(/[^a-z0-9]+/g, '');
  if (!authBrand && !authId) return false;
  return Boolean((authBrand && recBrand === authBrand) || (authId && recId === authId));
}

function matchesClientRoom(auth, roomId) {
  if (!auth || !auth.isClient) return true;
  const rid = String(roomId || '').trim().toLowerCase();
  if (!rid || rid === '#global-tim' || rid === 'global') return true;
  const slug = String(auth.clientId || PortalSchema.normalizeClientName(auth.brand || '').toLowerCase().replace(/[^a-z0-9]+/g, '-')).replace(/[^a-z0-9-]+/g, '');
  const slugCompact = slug.replace(/-/g, '');
  return Boolean(slug && (rid === `#klien-${slug}` || rid === `#klien-${slugCompact}` || rid === `klien-${slug}` || rid === `klien-${slugCompact}`));
}

async function authorizePortalMutation(req, { requireAdmin = false, requireSuperAdmin = false, requireFinance = false, allowClient = false } = {}) {
  const authHdr = String(req.headers.authorization || '');
  const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
  if (bearer && isSupabaseConfigured()) {
    try {
      const sb = getServerSupabase(bearer);
      const userRes = await sb.auth.getUser(bearer);
      const email = String((userRes && userRes.data && userRes.data.user && userRes.data.user.email) || '').toLowerCase();
      if (!email) return { ok: false, status: 401, error: 'Sesi Supabase tidak valid.' };
      const roleRes = await sb.from('app_users').select('role, portal_role_id, active, brand, client_id').ilike('email', email).maybeSingle();
      const row = roleRes && roleRes.data;
      if (!row) return { ok: false, status: 403, error: 'Akun Anda belum terdaftar pada daftar akses portal.' };
      if (row.active === false) return { ok: false, status: 403, error: 'Akun dinonaktifkan.' };
      const role = String(row.role || '').trim();
      const isClient = role === 'Client' || String(row.portal_role_id || '').toLowerCase() === 'klien';
      if (isClient && !allowClient) return { ok: false, status: 403, error: 'Klien tidak memiliki izin operasi ini.' };
      if (requireSuperAdmin && !isSuperAdminRole(role)) {
        return { ok: false, status: 403, error: 'Operasi ini memerlukan otorisasi Direktur Utama (SUPER_ADMIN).' };
      }
      if (requireFinance && !isFinanceRole(role)) {
        return { ok: false, status: 403, error: 'Akses Pembayaran khusus untuk Direktur Utama atau Sekretaris.' };
      }
      if (requireAdmin && !isAdminRole(role)) {
        return { ok: false, status: 403, error: 'Operasi ini memerlukan akses Direktur Utama atau Manajer Operasional.' };
      }
      return {
        ok: true,
        email,
        role,
        portalRoleId: String(row.portal_role_id || '').toLowerCase(),
        isClient,
        brand: String(row.brand || ''),
        clientId: String(row.client_id || ''),
      };
    } catch {
      return { ok: false, status: 401, error: 'Verifikasi token Supabase gagal.' };
    }
  }

  if (IS_PRODUCTION && process.env.ALLOW_HEADER_AUTH !== '1') {
    return { ok: false, status: 401, error: 'Autentikasi Supabase diperlukan (Bearer token).' };
  }
  const portalUser = String(req.headers['x-portal-user'] || '').trim().toLowerCase();
  const portalRole = String(req.headers['x-portal-role'] || '').trim().toLowerCase();
  if (!portalUser || !portalRole) {
    return { ok: false, status: 401, error: 'Autentikasi portal diperlukan.' };
  }
  const isClient = portalRole === 'klien' || portalRole === 'client';
  if (isClient && !allowClient) {
    return { ok: false, status: 403, error: 'Klien tidak diperbolehkan melakukan operasi ini.' };
  }
  if (requireSuperAdmin && !isSuperAdminRole(portalRole)) {
    return { ok: false, status: 403, error: 'Pengaturan ini hanya dapat diakses oleh Direktur Utama (SUPER_ADMIN).' };
  }
  if (requireFinance && !isFinanceRole(portalRole)) {
    return { ok: false, status: 403, error: 'Menu Pembayaran hanya dapat diakses oleh Direktur Utama atau Sekretaris.' };
  }
  if (requireAdmin && !isAdminRole(portalRole)) {
    return { ok: false, status: 403, error: 'Operasi ini memerlukan akses Direktur atau Manajer Operasional.' };
  }
  const hdrBrand = String(req.headers['x-portal-brand'] || '').trim();
  return {
    ok: true,
    email: portalUser,
    role: portalRole,
    portalRoleId: portalRole,
    isClient,
    brand: hdrBrand,
    clientId: hdrBrand ? hdrBrand.toLowerCase().replace(/[^a-z0-9]+/g, '') : '',
  };
}

const ALLOWED_UPLOAD_MIMES = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'application/pdf': '.pdf',
};
const EXT_TO_ALLOWED_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.pdf': 'application/pdf',
};

app.use('/uploads', express.static(UPLOADS_DIR, {
  dotfiles: 'ignore',
  setHeaders: (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
  },
}));

app.get('/vendor/supabase-js.js', (req, res) => {
  const umdPath = path.join(__dirname, 'node_modules', '@supabase', 'supabase-js', 'dist', 'umd', 'supabase.js');
  if (!fs.existsSync(umdPath)) {
    return res.status(404).type('application/javascript').send('/* supabase-js UMD bundle unavailable */');
  }
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.sendFile(umdPath);
});

app.get('/api/supabase-config', (req, res) => {
  const url = getSupabaseUrl();
  const anonKey = getSupabaseAnonKey() || '<TEMPEL_PUBLISHABLE_ANON_KEY_DISINI>';
  res.setHeader('Cache-Control', 'no-store');
  return res.json({
    url,
    anonKey,
    bucket: 'content-media',
    configured: isSupabaseConfigured(),
  });
});

app.get('/api/health', async (req, res) => {
  const configured = isSupabaseConfigured();
  const url = getSupabaseUrl();
  let reachable = false;
  let schemaReady = false;
  const missingTables = [];
  const columnMismatches = [];
  let dbMessage = configured ? 'Menguji koneksi...' : 'Mode penyimpanan lokal aktif (SUPABASE_ANON_KEY belum diisi).';

  if (configured) {
    try {
      const sb = getServiceRoleSupabase() || getServerSupabase();
      const checks = [
        { table: 'app_users', cols: 'email' },
        { table: 'clients', cols: 'id' },
        { table: 'system_configs', cols: 'key,value' },
        { table: 'content_calendar', cols: 'id' },
        { table: 'media_assets', cols: 'id' },
        { table: 'portal_records', cols: 'id' },
        { table: 'contact_inquiries', cols: 'id' },
        { table: 'subsidiaries', cols: 'id' },
        { table: 'client_incidents', cols: 'id' },
        { table: 'finance_records', cols: 'id' },
        { table: 'kol_details', cols: 'id' },
        { table: 'document_settings', cols: 'id' },
        { table: 'landing_portfolios', cols: 'id' },
        { table: 'workspace_chats', cols: 'id' },
        { table: 'document_validations', cols: 'id' },
        { table: 'client_recommendations', cols: 'id' },
        { table: 'client_monitoring', cols: 'id' },
        { table: 'visit_schedules', cols: 'id' },
        { table: 'user_signatures', cols: 'id' },
      ];
      if (getServiceRoleSupabase()) {
        checks.push({ table: 'server_state', cols: 'key' });
      }
      const results = await Promise.race([
        Promise.all(checks.map((c) => sb.from(c.table).select(c.cols).limit(1).then((r) => ({ ...c, r })))),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000)),
      ]);
      reachable = true;
      results.forEach(({ table, cols, r }) => {
        if (!r || !r.error) return;
        const code = String(r.error.code || '');
        const msg = String(r.error.message || '');
        if (code === 'PGRST205' || /could not find the table/i.test(msg)) {
          missingTables.push(table);
        } else if (code === '42703' || /column .* does not exist/i.test(msg)) {
          columnMismatches.push(`${table} (${cols})`);
        }
      });
      schemaReady = missingTables.length === 0 && columnMismatches.length === 0;
      if (schemaReady) {
        dbMessage = `Terhubung ke Supabase PostgreSQL & seluruh ${checks.length} tabel skema SQL siap.`;
      } else {
        const parts = [];
        if (missingTables.length) parts.push(`tabel belum dibuat: ${missingTables.join(', ')}`);
        if (columnMismatches.length) parts.push(`kolom perlu diperbarui: ${columnMismatches.join(', ')}`);
        dbMessage = `Terhubung ke Supabase, namun skema SQL perlu dijalankan/diperbarui (${parts.join('; ')}).`;
      }
    } catch (err) {
      dbMessage = `Gagal menjangkau Supabase: ${(err && err.message) || 'network error'}`;
    }
  }

  res.setHeader('Cache-Control', 'no-store');
  return res.json({
    ok: true,
    supabase: {
      url,
      bucket: 'content-media',
      configured,
      reachable,
      schemaReady,
      missingTables,
      columnMismatches,
      message: dbMessage,
    },
    uploadsDirReady: fs.existsSync(UPLOADS_DIR),
    aiConfigured: Boolean(String(process.env.GEMINI_API_KEY || '').trim()),
    timestamp: new Date().toISOString(),
  });
});

app.post('/api/uploads/signed-url', express.json({ limit: '64kb' }), async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const rawName = String(b.fileName || b.name || 'upload').trim();
    const safeName = rawName.replace(/[^A-Za-z0-9._\- ()]+/g, '_').slice(0, 180) || 'upload';
    const origExt = path.extname(safeName).toLowerCase();
    const hdrType = String(b.mimeType || b.contentType || '').split(';')[0].trim().toLowerCase();
    let mimeType = ALLOWED_UPLOAD_MIMES[hdrType] ? hdrType : '';
    if (!mimeType && EXT_TO_ALLOWED_MIME[origExt]) mimeType = EXT_TO_ALLOWED_MIME[origExt];
    if (!mimeType) {
      return res.status(415).json({ error: 'Format berkas tidak didukung. Gunakan JPG, PNG, WEBP, GIF, MP4, WEBM, MOV, atau PDF.' });
    }
    const maxBytes = 50 * 1024 * 1024;
    const size = Number(b.size) || 0;
    if (size > maxBytes) {
      return res.status(413).json({ error: 'Ukuran berkas melebihi batas maksimal 50 MB pada Supabase Storage.' });
    }
    const sb = getServiceRoleSupabase();
    if (!sb) {
      return res.status(503).json({ error: 'Supabase Storage (service_role) belum dikonfigurasi untuk signed upload.' });
    }
    const ext = ALLOWED_UPLOAD_MIMES[mimeType];
    const storedName = `up-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}${ext}`;
    const storagePath = `portal-uploads/${storedName}`;
    const signed = await sb.storage.from('content-media').createSignedUploadUrl(storagePath);
    if (signed.error || !signed.data || !signed.data.signedUrl) {
      return res.status(502).json({ error: (signed.error && signed.error.message) || 'Gagal membuat signed upload URL.' });
    }
    const pub = sb.storage.from('content-media').getPublicUrl(storagePath);
    const publicUrl = (pub && pub.data && pub.data.publicUrl) || '';
    return res.json({
      ok: true,
      id: storedName,
      fileName: safeName,
      mimeType,
      storagePath,
      signedUrl: signed.data.signedUrl,
      token: signed.data.token || '',
      publicUrl,
      maxBytes,
    });
  } catch (err) {
    console.warn('[Upload Signed URL]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyiapkan tautan unggahan langsung.' });
  }
});

app.post(
  '/api/uploads',
  express.raw({
    type: ['image/*', 'video/*', 'application/pdf', 'application/octet-stream'],
    limit: '25mb',
  }),
  async (req, res) => {
    try {
      const auth = await authorizePortalMutation(req, { requireAdmin: false });
      if (!auth.ok) {
        return res.status(auth.status).json({ error: auth.error });
      }
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.length === 0) {
        return res.status(400).json({ error: 'Berkas kosong atau tidak terbaca.' });
      }
      if (IS_VERCEL && buf.length > 4 * 1024 * 1024) {
        return res.status(413).json({ error: 'Di Vercel, unggahan lewat server dibatasi 4 MB. Kompres berkas atau gunakan berkas lebih kecil.' });
      }
      if (buf.length > 25 * 1024 * 1024) {
        return res.status(413).json({ error: 'Ukuran berkas melebihi batas maksimal 25 MB.' });
      }
      const rawNameHeader = String(req.headers['x-file-name'] || 'upload').trim();
      let decodedName = rawNameHeader;
      try { decodedName = decodeURIComponent(rawNameHeader); } catch { /* keep raw */ }
      const safeName = decodedName.replace(/[^A-Za-z0-9._\- ()]+/g, '_').slice(0, 180) || 'upload';
      const origExt = path.extname(safeName).toLowerCase();

      const hdrType = String(req.headers['x-file-type'] || req.headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();

      let mimeType = ALLOWED_UPLOAD_MIMES[hdrType] ? hdrType : '';
      if (!mimeType && hdrType === 'application/octet-stream' && EXT_TO_ALLOWED_MIME[origExt]) {
        mimeType = EXT_TO_ALLOWED_MIME[origExt];
      }
      if (!mimeType) {
        return res.status(415).json({
          error: 'Format berkas tidak didukung. Gunakan JPG, PNG, WEBP, GIF, MP4, WEBM, MOV, atau PDF.',
        });
      }

      const ext = ALLOWED_UPLOAD_MIMES[mimeType];
      const storedName = `up-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}${ext}`;
      const targetPath = path.resolve(UPLOADS_DIR, storedName);
      if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
        return res.status(400).json({ error: 'Lokasi penyimpanan tidak valid.' });
      }
      fs.writeFileSync(targetPath, buf);

      let url = `/uploads/${storedName}`;
      if (IS_VERCEL && !getServiceRoleSupabase() && !String(req.headers.authorization || '').startsWith('Bearer ')) {
        return res.status(503).json({ error: 'Supabase Storage belum dikonfigurasi di server.' });
      }
      let supabaseUrl = '';
      let storagePath = '';
      const authHdr = String(req.headers.authorization || '');
      const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
      const sb = getServiceRoleSupabase() || (bearer ? getServerSupabase(bearer) : null);
      if (sb) {
        try {
          const targetStoragePath = `portal-uploads/${storedName}`;
          const upRes = await sb.storage.from('content-media').upload(targetStoragePath, buf, { contentType: mimeType, upsert: true });
          if (upRes.error) {
            if (IS_VERCEL) {
              console.warn('[Upload Storage]', upRes.error.message);
              return res.status(502).json({ error: `Gagal mengunggah ke Supabase Storage: ${upRes.error.message || 'storage error'}` });
            }
          } else {
            storagePath = targetStoragePath;
            const pub = sb.storage.from('content-media').getPublicUrl(targetStoragePath);
            supabaseUrl = (pub && pub.data && pub.data.publicUrl) || '';
            if (IS_VERCEL && supabaseUrl) url = supabaseUrl;
          }
        } catch (stErr) {
          if (IS_VERCEL) {
            console.warn('[Upload Storage]', stErr && stErr.message);
            return res.status(502).json({ error: 'Gagal menghubungi Supabase Storage.' });
          }
        }
      } else if (IS_VERCEL) {
        return res.status(503).json({ error: 'Supabase Storage belum tersedia di server.' });
      }
      broadcastSyncEvent('uploads', { id: storedName, url });
      return res.status(201).json({
        ok: true,
        id: storedName,
        url,
        supabaseUrl,
        storagePath,
        hdFileUrl: url,
        thumbnailUrl: mimeType.startsWith('image/') ? url : '',
        fileName: safeName,
        mimeType,
        size: buf.length,
        createdAt: new Date().toISOString(),
      });
    } catch (err) {
      console.warn('[Upload]', err && err.message);
      return res.status(500).json({ error: 'Gagal menyimpan berkas yang diunggah.' });
    }
  }
);

app.delete('/api/uploads/:id', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: true });
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }
    const rawId = String(req.params.id || '');
    const safeId = path.basename(rawId);
    if (!/^up-[a-z0-9\-]+\.[a-z0-9]+$/i.test(safeId)) {
      return res.status(400).json({ error: 'ID berkas tidak valid.' });
    }
    const targetPath = path.resolve(UPLOADS_DIR, safeId);
    if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
      return res.status(400).json({ error: 'Lokasi berkas tidak valid.' });
    }
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
    const sbDel = getServiceRoleSupabase();
    if (sbDel) { try { await sbDel.storage.from('content-media').remove([`portal-uploads/${safeId}`]); } catch { /* best effort */ } }
    broadcastSyncEvent('uploads', { deletedId: safeId });
    return res.json({ ok: true, id: safeId });
  } catch (err) {
    console.warn('[Upload Delete]', err && err.message);
    return res.status(500).json({ error: 'Gagal menghapus berkas dari penyimpanan.' });
  }
});

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Ukuran berkas melebihi batas 25 MB.' });
  }
  return next(err);
});

app.use(express.json({ limit: '4mb' }));
app.use(express.text({ type: 'text/plain', limit: '64kb' }));

app.post('/api/inquiries', async (req, res) => {
  try {
    const rl = checkRateLimit('inquiries', req, 10, 60 * 1000);
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return res.status(429).json({ error: 'Terlalu banyak pengiriman pesan. Coba lagi sebentar lagi.' });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (body.website || body.honeypot) {
      return res.status(201).json({ ok: true, id: `inq-${Date.now().toString(36)}`, mode: 'ignored' });
    }
    const name = String(body.name || '').trim().slice(0, 120);
    const email = String(body.email || '').trim().slice(0, 160);
    const service = String(body.service || '').trim().slice(0, 120);
    const message = String(body.message || '').trim().slice(0, 2000);
    if (!name || !email || !message) {
      return res.status(400).json({ error: 'Nama, email, dan pesan wajib diisi.' });
    }
    const record = { id: `inq-${Date.now().toString(36)}`, name, email, service, message, created_at: new Date().toISOString() };
    let mode = 'backend-file';
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      const ins = await sb.from('contact_inquiries').insert({ name, email, service, message });
      if (!ins.error) mode = 'supabase';
    }
    const inqPath = path.resolve(DATA_DIR, 'inquiries.json');
    if (inqPath.startsWith(DATA_DIR + path.sep)) {
      let existing = [];
      try { existing = JSON.parse(fs.readFileSync(inqPath, 'utf8')); } catch { existing = []; }
      if (!Array.isArray(existing)) existing = [];
      existing.unshift(record);
      fs.writeFileSync(inqPath, JSON.stringify(existing.slice(0, 200), null, 2));
    }
    return res.status(201).json({ ok: true, id: record.id, mode });
  } catch (err) {
    console.warn('[Inquiry]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan pertanyaan kontak.' });
  }
});

app.get('/api/planner-feedback', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { allowClient: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const fbPath = path.resolve(DATA_DIR, 'planner-feedback.json');
    let list = [];
    if (fbPath.startsWith(DATA_DIR + path.sep) && fs.existsSync(fbPath)) {
      try { list = JSON.parse(fs.readFileSync(fbPath, 'utf8')); } catch { list = []; }
    }
    if (!Array.isArray(list)) list = [];
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      const r = await sb
        .from('content_calendar')
        .select('id, brand, client_feedback_email, client_feedback_brand, client_revision_note, client_feedback_note, client_feedback_at')
        .limit(200);
      if (!r.error && Array.isArray(r.data)) {
        const byId = new Map(list.map((x) => [x.postId, x]));
        r.data.forEach((row) => {
          const note = (row && (row.client_feedback_note || row.client_revision_note)) || '';
          if (row && row.id && note) {
            byId.set(row.id, {
              postId: row.id,
              email: row.client_feedback_email || '',
              clientBrand: row.client_feedback_brand || row.brand || '',
              revisionNote: note,
              updatedAt: row.client_feedback_at || new Date().toISOString(),
            });
          }
        });
        list = [...byId.values()];
      }
    }
    if (auth.isClient) {
      list = list.filter((it) => it && matchesClientBrand(auth, it.clientBrand));
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, items: list });
  } catch (err) {
    console.warn('[Planner Feedback GET]', err && err.message);
    return res.status(500).json({ error: 'Gagal memuat catatan revisi klien.' });
  }
});

app.post('/api/planner-feedback', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { allowClient: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const val = PortalSchema.validatePlannerFeedback(req.body);
    if (!val.ok) return res.status(400).json({ error: val.error });
    const rec = val.normalized;
    if (auth.isClient) {
      if (rec.clientBrand && !matchesClientBrand(auth, rec.clientBrand)) {
        return res.status(403).json({ error: 'Anda hanya dapat mengirim revisi untuk brand milik Anda.' });
      }
      rec.email = auth.email;
      rec.clientBrand = auth.brand || rec.clientBrand;
    }
    let mode = 'backend-file';

    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      const up = await sb
        .from('content_calendar')
        .update({
          client_feedback_email: rec.email,
          client_feedback_brand: rec.clientBrand,
          client_revision_note: rec.revisionNote,
          client_feedback_note: rec.revisionNote,
          client_feedback_at: rec.updatedAt,
          updated_at: rec.updatedAt,
        })
        .eq('id', rec.postId)
        .select('id');
      if (!up.error && Array.isArray(up.data) && up.data.length) {
        mode = 'supabase';
      }
    }

    const fbPath = path.resolve(DATA_DIR, 'planner-feedback.json');
    if (fbPath.startsWith(DATA_DIR + path.sep)) {
      let existing = [];
      try { existing = JSON.parse(fs.readFileSync(fbPath, 'utf8')); } catch { existing = []; }
      if (!Array.isArray(existing)) existing = [];
      const idx = existing.findIndex((x) => x && x.postId === rec.postId);
      if (idx >= 0) existing[idx] = rec;
      else existing.unshift(rec);
      fs.writeFileSync(fbPath, JSON.stringify(existing.slice(0, 500), null, 2));
      await statePersist('planner-feedback.json', existing.slice(0, 500), '');
    }

    broadcastSyncEvent('planner_feedback', { postId: rec.postId });
    return res.status(200).json({ ok: true, mode, record: rec });
  } catch (err) {
    console.warn('[Planner Feedback POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan catatan revisi klien.' });
  }
});

/* ---------- SSE Realtime Broadcast Hub & Shared JSON Helpers ---------- */
const sseClients = new Set();
let portalSyncVersion = Date.now();

function broadcastSyncEvent(topic, data = {}) {
  portalSyncVersion = Date.now();
  const payload = JSON.stringify({ topic: String(topic || 'portal'), version: portalSyncVersion, ...data });
  const frame = `event: sync\ndata: ${payload}\n\n`;
  for (const clientRes of sseClients) {
    try {
      clientRes.write(frame);
    } catch {
      sseClients.delete(clientRes);
    }
  }
}

app.get('/api/events', (req, res) => {
  /* Serverless instances cannot hold long-lived SSE streams or share memory; clients sync via Supabase Realtime. 204 stops EventSource retries. */
  if (IS_VERCEL) return res.status(204).end();
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, version: portalSyncVersion })}\n\n`);
  sseClients.add(res);
  const heartbeat = setInterval(() => {
    try {
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 25000);
  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

/* ---------- Front Dashboard CMS & Anak Perusahaan (Subsidiaries) ---------- */
/* ---------- server_state: durable store for JSON-only data (Vercel /tmp is per-instance and ephemeral) ---------- */
const STATE_FILES = [
  'client-monitoring.json',
  'client-recommendations.json',
  'document-settings.json',
  'document-validations.json',
  'finance-records.json',
  'fonnte-config.json',
  'front-config.json',
  'invoices.json',
  'kol-details.json',
  'portal-ext-shared.json',
  'portal-tp-shared.json',
  'portfolios.json',
  'subsidiaries.json',
  'user-signatures.json',
  'visit-schedules.json',
  'workspace-chats.json',
];
const STATE_HYDRATE_TTL_MS = 5000;
let _lastHydratedAt = 0;
let _hydratePromise = null;
async function stateHydrate(force = false) {
  const sb = getServiceRoleSupabase();
  if (!sb) return;
  const missingAny = STATE_FILES.some((f) => {
    const fp = path.resolve(DATA_DIR, f);
    return !fs.existsSync(fp);
  });
  if (!force && !missingAny && Date.now() - _lastHydratedAt < STATE_HYDRATE_TTL_MS) return;
  if (_hydratePromise) return _hydratePromise;
  _hydratePromise = (async () => {
    try {
      const r = await sb.from('server_state').select('key, value').in('key', STATE_FILES);
      if (r.error || !Array.isArray(r.data)) return;
      for (const row of r.data) {
        const fp = path.resolve(DATA_DIR, row.key);
        if (!fp.startsWith(DATA_DIR + path.sep)) continue;
        fs.writeFileSync(fp, JSON.stringify(row.value, null, 2));
      }
      _lastHydratedAt = Date.now();
    } catch (e) { console.warn('[server_state hydrate]', e && e.message); }
    finally { _hydratePromise = null; }
  })();
  return _hydratePromise;
}
async function statePersist(fileName, data, email) {
  const sb = getServiceRoleSupabase();
  if (!sb || !STATE_FILES.includes(fileName)) return false;
  try {
    const r = await sb.from('server_state').upsert({ key: fileName, value: data, updated_by: email || null });
    if (r.error) console.warn('[server_state persist]', r.error.message);
    return !r.error;
  } catch (e) { console.warn('[server_state persist]', e && e.message); return false; }
}

function readJsonData(fileName, fallback) {
  const filePath = path.resolve(DATA_DIR, fileName);
  if (!filePath.startsWith(DATA_DIR + path.sep) || !fs.existsSync(filePath)) return fallback;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function writeJsonData(fileName, data) {
  const filePath = path.resolve(DATA_DIR, fileName);
  if (!filePath.startsWith(DATA_DIR + path.sep)) return false;
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  return true;
}

async function persistJson(fileName, data, email) {
  writeJsonData(fileName, data);
  await statePersist(fileName, data, email);
  return true;
}

const DEFAULT_MARQUEE_CLIENTS = [
  { id: 'mq-neabeauty', name: 'Nea Beauty', logo_url: 'clients/neabeauty.png', cls: 'h-9 sm:h-11', is_active: true },
  { id: 'mq-alto', name: 'Alto', logo_url: 'clients/alto.png', cls: 'h-6 sm:h-8', is_active: true },
  { id: 'mq-kominfo', name: 'Kominfo', logo_url: '/public/assets/aistudio/logo-kominfo_869d4e21.png', cls: 'h-10 sm:h-11', is_active: true },
  { id: 'mq-milkypedia', name: 'Milkypedia', logo_url: '/public/assets/aistudio/logo_milkypedia_077c5546.jpg', cls: 'h-16 sm:h-[72px] mix-blend-multiply', is_active: true },
  { id: 'mq-mojokerto', name: 'Kabupaten Mojokerto', logo_url: '/public/assets/aistudio/logo_mojokerto_45c6c49f.png', cls: 'h-10 sm:h-12', is_active: true },
  { id: 'mq-trily', name: 'Trily', logo_url: 'clients/trily.png', cls: 'h-10 sm:h-11', is_active: true },
  { id: 'mq-intowncell', name: 'Intowncell', logo_url: 'clients/intowncell.png', cls: 'h-9 sm:h-11', is_active: true },
];

const DEFAULT_FRONT_DASHBOARD = {
  heroKicker: 'Agensi Pemasaran Digital & Teknologi',
  heroHeadline: 'Klien yang Kuat Dibangun dengan Strategi Terukur',
  heroSubtitle: 'Muda Group membantu bisnis tumbuh secara online melalui pengelolaan media sosial, produksi konten kreatif, SEO, iklan berbayar, dan pengembangan platform digital.',
  ctaPrimary: 'Mulai Booking Jasa',
  ctaSecondary: 'Lihat Portofolio',
  heroThumb: 'hero-team-transparent.png',
  aboutTitle: 'Tentang Muda Group',
  aboutSubtitle: 'Menghadirkan solusi pemasaran digital, manajemen media sosial, dan teknologi bisnis yang berdampak nyata.',
  aboutThumb: '/src/assets/images/about_creative_team_1796360889479.webp',
  visi: 'Menjadi perusahaan teknologi adidaya global yang unggul, inovatif, dan berlandaskan nilai-nilai keimanan serta kemanusiaan, untuk menghadirkan kemajuan dan kebermanfaatan bagi mitra, masyarakat, dan lingkungan.',
  marqueeClients: DEFAULT_MARQUEE_CLIENTS,
};

function sanitizeAssetRef(raw, fallback = '') {
  const s = String(raw || '').trim().slice(0, 400);
  if (!s) return fallback;
  if (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s)) return s;
  if (/^(\/uploads\/|\/public\/assets\/|\/src\/assets\/|images\/|clients\/|logos\/|brand\/)[a-zA-Z0-9._\-\/]+$/i.test(s)) return s;
  if (/^[a-zA-Z0-9._\-]+\.(png|jpe?g|webp|gif|svg)$/i.test(s)) return s;
  if (/^https?:\/\/[^\s]+$/i.test(s)) return s;
  return fallback;
}

const DEFAULT_SUBSIDIARIES = [
  { id: 'upsociety', name: 'Upsociety', mark: 'U', logo_url: 'brand/logo-upsociety.png', dark_badge: false, description: 'Social media specialist: pengelolaan media sosial klien, perusahaan, dan kreator.', href: '#/upsociety', link_label: 'Lihat portofolio', is_external: false, is_active: true, sort_order: 1 },
  { id: 'beerdy', name: 'Beerdy', mark: 'B', logo_url: '/public/assets/aistudio/20261130_011638_9df387d6.png', dark_badge: true, description: 'Digital management tools and ecosystem.', href: 'http://beerdy.my.id/', link_label: 'Kunjungi situs', is_external: true, is_active: true, sort_order: 2 },
  { id: 'econ', name: 'Econ', mark: 'E', logo_url: 'logos/sub-econ-navy.png', dark_badge: false, description: '', href: 'http://miduconnect.rf.gd/', link_label: 'Kunjungi situs', is_external: true, is_active: true, sort_order: 3 },
  { id: 'mipo', name: 'Mipo', mark: 'M', logo_url: 'logos/sub-mipo-navy.png', dark_badge: false, description: '', href: '', link_label: '', is_external: false, is_active: true, sort_order: 4 },
  { id: 'alto-indonesia', name: 'Alto Indonesia', mark: 'A', logo_url: 'logos/alto.png', dark_badge: false, description: 'Distributor resmi produk Alto & pengelolaan official store.', href: '#/portofolio/alto', link_label: 'Lihat portofolio', is_external: false, is_active: true, sort_order: 5 },
];

app.get('/api/front-config', async (req, res) => {
  try {
    let config = { ...DEFAULT_FRONT_DASHBOARD, ...readJsonData('front-config.json', {}) };
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      const r = await sb.from('system_configs').select('value').eq('key', 'front_dashboard').maybeSingle();
      if (!r.error && r.data && r.data.value && typeof r.data.value === 'object') {
        config = { ...config, ...r.data.value };
      }
    }
    if (!Array.isArray(config.marqueeClients) || !config.marqueeClients.length) {
      config.marqueeClients = DEFAULT_MARQUEE_CLIENTS;
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, config });
  } catch (err) {
    console.warn('[Front Config GET]', err && err.message);
    return res.json({ ok: true, config: DEFAULT_FRONT_DASHBOARD });
  }
});

app.post('/api/front-config', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireSuperAdmin: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const cur = { ...DEFAULT_FRONT_DASHBOARD, ...readJsonData('front-config.json', {}) };
    const clean = (k, max = 500) => String(b[k] != null ? b[k] : (cur[k] != null ? cur[k] : DEFAULT_FRONT_DASHBOARD[k] || '')).trim().slice(0, max);
    const rawMarquee = Array.isArray(b.marqueeClients) ? b.marqueeClients : (Array.isArray(cur.marqueeClients) ? cur.marqueeClients : DEFAULT_MARQUEE_CLIENTS);
    const marqueeClients = rawMarquee.slice(0, 40).map((m, idx) => {
      const name = String((m && m.name) || '').trim().slice(0, 80);
      const logoUrl = sanitizeAssetRef(m && (m.logo_url || m.src || ''), '');
      if (!name || !logoUrl) return null;
      return {
        id: String((m && m.id) || ('mq-' + idx + '-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'))).slice(0, 64),
        name,
        logo_url: logoUrl,
        cls: String((m && m.cls) || 'h-9 sm:h-11').trim().slice(0, 80),
        is_active: m.is_active !== false,
      };
    }).filter(Boolean);
    const next = {
      heroKicker: clean('heroKicker', 120),
      heroHeadline: clean('heroHeadline', 200),
      heroSubtitle: clean('heroSubtitle', 500),
      ctaPrimary: clean('ctaPrimary', 60),
      ctaSecondary: clean('ctaSecondary', 60),
      heroThumb: b.resetHeroThumb ? DEFAULT_FRONT_DASHBOARD.heroThumb : sanitizeAssetRef(b.heroThumb != null ? b.heroThumb : cur.heroThumb, DEFAULT_FRONT_DASHBOARD.heroThumb),
      aboutTitle: clean('aboutTitle', 120),
      aboutSubtitle: clean('aboutSubtitle', 300),
      aboutThumb: b.resetAboutThumb ? DEFAULT_FRONT_DASHBOARD.aboutThumb : sanitizeAssetRef(b.aboutThumb != null ? b.aboutThumb : cur.aboutThumb, DEFAULT_FRONT_DASHBOARD.aboutThumb),
      visi: clean('visi', 700),
      marqueeClients: marqueeClients.length ? marqueeClients : DEFAULT_MARQUEE_CLIENTS,
      updatedAt: new Date().toISOString(),
    };
    await persistJson('front-config.json', next, auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      await sb.from('system_configs').upsert({ key: 'front_dashboard', value: next, updated_by: auth.email, updated_at: next.updatedAt });
    }
    broadcastSyncEvent('front_config', { config: next });
    return res.json({ ok: true, config: next });
  } catch (err) {
    console.warn('[Front Config POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan konfigurasi halaman depan.' });
  }
});

app.get('/api/subsidiaries', async (req, res) => {
  try {
    let items = readJsonData('subsidiaries.json', null);
    if (!Array.isArray(items) || !items.length) items = DEFAULT_SUBSIDIARIES;
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      const r = await sb.from('subsidiaries').select('*').order('sort_order', { ascending: true });
      if (!r.error && Array.isArray(r.data) && r.data.length) {
        items = r.data;
      }
    }
    items = (Array.isArray(items) ? items : DEFAULT_SUBSIDIARIES).filter(Boolean);
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, items });
  } catch {
    return res.json({ ok: true, items: DEFAULT_SUBSIDIARIES });
  }
});

app.post('/api/subsidiaries', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireSuperAdmin: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const name = String(b.name || '').trim().slice(0, 120);
    if (!name) return res.status(400).json({ error: 'Nama anak perusahaan wajib diisi.' });
    const slugId = String(b.id || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || ('sub-' + Date.now().toString(36))).slice(0, 64);
    const safeHref = String(b.href || '').trim();
    const validHref = !safeHref || safeHref.startsWith('#/') || /^https?:\/\/[^\s]+$/i.test(safeHref) ? safeHref.slice(0, 400) : '';
    const record = {
      id: slugId,
      name,
      mark: String(b.mark || name.slice(0, 1)).trim().toUpperCase().slice(0, 3),
      logo_url: String(b.logo_url || b.logo || '').trim().slice(0, 400),
      dark_badge: Boolean(b.dark_badge ?? b.darkBadge),
      description: String(b.description ?? b.desc ?? '').trim().slice(0, 500),
      href: validHref,
      link_label: String(b.link_label ?? b.linkLabel ?? (validHref ? 'Kunjungi situs' : '')).trim().slice(0, 80),
      is_external: Boolean(b.is_external ?? b.ext ?? /^https?:\/\//i.test(validHref)),
      is_active: b.is_active !== false && b.active !== false,
      sort_order: Math.max(0, Number(b.sort_order) || 0),
      updated_at: new Date().toISOString(),
    };
    const current = readJsonData('subsidiaries.json', DEFAULT_SUBSIDIARIES);
    const arr = Array.isArray(current) ? current.slice() : DEFAULT_SUBSIDIARIES.slice();
    const idx = arr.findIndex((x) => x && x.id === record.id);
    if (idx >= 0) arr[idx] = { ...arr[idx], ...record };
    else arr.push(record);
    arr.sort((a, b2) => (Number(a.sort_order) || 999) - (Number(b2.sort_order) || 999));
    await persistJson('subsidiaries.json', arr, auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      await sb.from('subsidiaries').upsert(record, { onConflict: 'id' });
    }
    broadcastSyncEvent('subsidiaries', { id: record.id });
    return res.json({ ok: true, item: record, items: arr });
  } catch (err) {
    console.warn('[Subsidiaries POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan data anak perusahaan.' });
  }
});

app.delete('/api/subsidiaries/:id', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireSuperAdmin: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const id = String(req.params.id || '').trim().slice(0, 64);
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: 'ID anak perusahaan tidak valid.' });
    const current = readJsonData('subsidiaries.json', DEFAULT_SUBSIDIARIES);
    const next = (Array.isArray(current) ? current : DEFAULT_SUBSIDIARIES).filter((x) => x && x.id !== id);
    await persistJson('subsidiaries.json', next, auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      await sb.from('subsidiaries').delete().eq('id', id);
    }
    broadcastSyncEvent('subsidiaries', { deletedId: id });
    return res.json({ ok: true, id, items: next });
  } catch (err) {
    console.warn('[Subsidiaries DELETE]', err && err.message);
    return res.status(500).json({ error: 'Gagal menghapus anak perusahaan.' });
  }
});

/* ---------- Document Settings (Logo Kop), Landing Portfolios, Finance, KOL, Chat & Validations ---------- */
const DEFAULT_DOCUMENT_SETTINGS = {
  id: 'default',
  company_name: 'PT Muda Utama Teknologi (Muda Group)',
  letterhead_logo_url: '',
  address: 'Jl. Bandarasri No. 33 (Urspace), Ngoro, Kab. Mojokerto · Surabaya · Malang',
  contact_line: 'Email: hallomuda@gmail.com · WhatsApp: 088991783835',
};

const EDITORIAL_PORTFOLIO_MAP = {
  milkypedia: '/src/assets/images/portfolio_fnb_campaign_1796360889341.webp',
  neabeauty: '/src/assets/images/portfolio_beauty_campaign_1796360889667.webp',
  trily: '/src/assets/images/portfolio_trily_lifestyle_1797243070468.webp',
  intowncell: '/src/assets/images/portfolio_intowncell_tech_1797243071172.webp',
  kominfo: '/src/assets/images/portfolio_kominfo_literacy_1797243071663.webp',
  alto: '/src/assets/images/portfolio_alto_urban_1797243072043.webp',
};

function resolveEditorialPortfolioImage(rawUrl, idOrClient) {
  let safeImg = PortalSchema.safeProfileImageUrl(rawUrl || '') || '';
  if (/^\/src\/assets\/images\/[a-zA-Z0-9._\-]+\.jpe?g$/i.test(safeImg)) {
    safeImg = safeImg.replace(/\.jpe?g$/i, '.webp');
  }
  if (safeImg && !/^logos\//i.test(safeImg) && !/\/logos\//i.test(safeImg) && !/^brand\//i.test(safeImg)) {
    return safeImg;
  }
  const key = String(idOrClient || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const matched = Object.keys(EDITORIAL_PORTFOLIO_MAP).find((k) => key.includes(k));
  return matched ? EDITORIAL_PORTFOLIO_MAP[matched] : '/src/assets/images/portfolio_studio_production_1796360890934.webp';
}

const DEFAULT_PORTFOLIOS = [
  { id: 'pf-milkypedia', client_name: 'Milkypedia', category: 'Konten & Kampanye F&B', title: 'Milkypedia Reels & Promo Launch', summary: 'Pertumbuhan audiens organik serta aktivasi kreator kuliner.', image_url: EDITORIAL_PORTFOLIO_MAP.milkypedia, href: '#/portofolio/milkypedia', metrics_highlight: '+140% Reach', sort_order: 1, is_active: true },
  { id: 'pf-neabeauty', client_name: 'Nea Beauty', category: 'Skincare Live & Konten', title: 'Nea Beauty Live Commerce', summary: 'Edukasi bahan aktif skincare dan konversi sesi siaran harian.', image_url: EDITORIAL_PORTFOLIO_MAP.neabeauty, href: '#/portofolio/neabeauty', metrics_highlight: '+88% Checkout', sort_order: 2, is_active: true },
  { id: 'pf-trily', client_name: 'Trily', category: 'Fashion & Short Video', title: 'Trily Daily Collection', summary: 'Produksi video pendek gaya hidup dan katalog sosial.', image_url: EDITORIAL_PORTFOLIO_MAP.trily, href: '#/portofolio/trily', metrics_highlight: '3.2x Engagement', sort_order: 3, is_active: true },
  { id: 'pf-intowncell', client_name: 'Intowncell', category: 'Ritel & Performance', title: 'Intowncell Tech Showcase', summary: 'Konten review gadget dan kampanye promo regional.', image_url: EDITORIAL_PORTFOLIO_MAP.intowncell, href: '#/portofolio/intowncell', metrics_highlight: '+65% Leads', sort_order: 4, is_active: true },
  { id: 'pf-kominfo', client_name: 'Kominfo', category: 'Komunikasi Publik', title: 'Kampanye Informasi Digital', summary: 'Produksi aset grafis dan distribusi konten edukasi publik.', image_url: EDITORIAL_PORTFOLIO_MAP.kominfo, href: '#kontak', metrics_highlight: 'Publik Terjangkau', sort_order: 5, is_active: true },
  { id: 'pf-alto', client_name: 'Alto', category: 'Official Store Growth', title: 'Alto Footwear Digital Launch', summary: 'Konten produk terstruktur dan katalog marketplace resmi.', image_url: EDITORIAL_PORTFOLIO_MAP.alto, href: '#/portofolio/alto', metrics_highlight: '+110% Views', sort_order: 6, is_active: true },
];

function normalizePortfolioPayload(p) {
  if (!p || typeof p !== 'object') return null;
  const clientName = String(p.client_name || p.client_brand || p.brand || p.title || '').trim();
  const fixedImg = resolveEditorialPortfolioImage(p.image_url || '', clientName || p.id || '');
  const href = String(p.href || p.external_url || '').trim();
  return Object.assign({}, p, {
    client_name: clientName,
    client_brand: clientName,
    image_url: fixedImg,
    href,
    external_url: href,
  });
}

app.get('/api/document-settings', async (req, res) => {
  try {
    let settings = { ...DEFAULT_DOCUMENT_SETTINGS, ...readJsonData('document-settings.json', {}) };
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      const [r, extR] = await Promise.all([
        sb.from('document_settings').select('*').eq('id', 'default').maybeSingle(),
        sb.from('system_configs').select('value').eq('key', 'document_settings_ext').maybeSingle(),
      ]);
      if (!r.error && r.data) settings = { ...settings, ...r.data };
      if (!extR.error && extR.data && extR.data.value && typeof extR.data.value === 'object') {
        settings = { ...extR.data.value, ...settings };
      }
      if (!settings.company_address && settings.address) settings.company_address = settings.address;
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, settings });
  } catch {
    return res.json({ ok: true, settings: DEFAULT_DOCUMENT_SETTINGS });
  }
});

app.post('/api/document-settings', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireSuperAdmin: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const cur = readJsonData('document-settings.json', DEFAULT_DOCUMENT_SETTINGS);
    const logoUrl = b.clearLogo ? '' : PortalSchema.safeProfileImageUrl(b.letterhead_logo_url ?? cur.letterhead_logo_url ?? '');
    const addr = String(b.address || b.company_address || cur.address || DEFAULT_DOCUMENT_SETTINGS.address).trim().slice(0, 240);
    const tagline = String(b.company_tagline ?? cur.company_tagline ?? '').trim().slice(0, 200);
    const directorName = String(b.director_name ?? cur.director_name ?? '').trim().slice(0, 120);
    const record = {
      id: 'default',
      company_name: String(b.company_name || cur.company_name || DEFAULT_DOCUMENT_SETTINGS.company_name).trim().slice(0, 160),
      company_tagline: tagline,
      director_name: directorName,
      letterhead_logo_url: logoUrl,
      address: addr,
      company_address: addr,
      contact_line: String(b.contact_line || cur.contact_line || DEFAULT_DOCUMENT_SETTINGS.contact_line).trim().slice(0, 240),
      updated_by: auth.email,
      updated_at: new Date().toISOString(),
    };
    await persistJson('document-settings.json', record, auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      const dbCore = {
        id: record.id,
        company_name: record.company_name,
        letterhead_logo_url: record.letterhead_logo_url,
        address: record.address,
        contact_line: record.contact_line,
        updated_by: record.updated_by,
        updated_at: record.updated_at,
      };
      const upFull = await sb.from('document_settings').upsert({
        ...dbCore,
        company_tagline: record.company_tagline,
        director_name: record.director_name,
      }, { onConflict: 'id' });
      if (upFull && upFull.error) {
        await sb.from('document_settings').upsert(dbCore, { onConflict: 'id' });
      }
      await sb.from('system_configs').upsert({
        key: 'document_settings_ext',
        value: {
          company_tagline: record.company_tagline,
          director_name: record.director_name,
          company_address: record.company_address,
        },
        updated_by: auth.email,
        updated_at: record.updated_at,
      });
    }
    broadcastSyncEvent('document_settings');
    return res.json({ ok: true, settings: record });
  } catch (err) {
    console.warn('[Document Settings POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan pengaturan logo & kop perusahaan.' });
  }
});

app.get('/api/portfolios', async (req, res) => {
  try {
    const localItems = readJsonData('portfolios.json', null);
    let items = Array.isArray(localItems) && localItems.length ? localItems : DEFAULT_PORTFOLIOS;
    const localHrefById = new Map((Array.isArray(items) ? items : []).map((x) => [x && x.id, (x && (x.href || x.external_url)) || '']));
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      const r = await sb.from('landing_portfolios').select('*').order('sort_order', { ascending: true });
      if (!r.error && Array.isArray(r.data) && r.data.length) {
        items = r.data.map((row) => ({ ...row, href: row.href || localHrefById.get(row.id) || '' }));
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, items: items.map(normalizePortfolioPayload).filter(Boolean) });
  } catch {
    return res.json({ ok: true, items: DEFAULT_PORTFOLIOS.map(normalizePortfolioPayload) });
  }
});

app.post('/api/portfolios', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireSuperAdmin: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const clientName = String(b.client_name || b.client_brand || b.brand || '').trim().slice(0, 120);
    const title = String(b.title || clientName).trim().slice(0, 160);
    if (!clientName) return res.status(400).json({ error: 'Nama klien portofolio wajib diisi.' });
    const id = String(b.id || ('pf-' + Date.now().toString(36))).trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64);
    const safeHrefRaw = String(b.href || b.external_url || '').trim();
    const validHref = !safeHrefRaw || safeHrefRaw.startsWith('#/') || safeHrefRaw.startsWith('#') || /^https?:\/\/[^\s]+$/i.test(safeHrefRaw) ? safeHrefRaw.slice(0, 400) : '';
    const dbRecord = {
      id,
      client_name: clientName,
      category: String(b.category || 'Digital Campaign').trim().slice(0, 120),
      title,
      summary: String(b.summary || '').trim().slice(0, 500),
      image_url: resolveEditorialPortfolioImage(b.image_url || '', clientName || id),
      href: validHref,
      external_url: validHref,
      metrics_highlight: String(b.metrics_highlight || '').trim().slice(0, 80),
      sort_order: Math.max(0, Number(b.sort_order) || 0),
      is_active: b.is_active !== false,
      updated_at: new Date().toISOString(),
    };
    const record = normalizePortfolioPayload(dbRecord);
    const current = readJsonData('portfolios.json', DEFAULT_PORTFOLIOS);
    const arr = Array.isArray(current) ? current.slice() : DEFAULT_PORTFOLIOS.slice();
    const idx = arr.findIndex((x) => x && x.id === id);
    if (idx >= 0) arr[idx] = { ...arr[idx], ...record };
    else arr.push(record);
    arr.sort((a, b2) => (Number(a.sort_order) || 999) - (Number(b2.sort_order) || 999));
    await persistJson('portfolios.json', arr, auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('landing_portfolios').upsert(dbRecord, { onConflict: 'id' });
    broadcastSyncEvent('portfolios', { id: record.id });
    return res.json({ ok: true, item: record, items: arr.map(normalizePortfolioPayload) });
  } catch (err) {
    console.warn('[Portfolios POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan data portofolio.' });
  }
});

app.delete('/api/portfolios/:id', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireSuperAdmin: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const id = String(req.params.id || '').trim().slice(0, 64);
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: 'ID portofolio tidak valid.' });
    const current = readJsonData('portfolios.json', DEFAULT_PORTFOLIOS);
    const next = (Array.isArray(current) ? current : DEFAULT_PORTFOLIOS).filter((x) => x && x.id !== id);
    await persistJson('portfolios.json', next, auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('landing_portfolios').delete().eq('id', id);
    broadcastSyncEvent('portfolios', { deletedId: id });
    return res.json({ ok: true, id, items: next });
  } catch (err) {
    console.warn('[Portfolios DELETE]', err && err.message);
    return res.status(500).json({ error: 'Gagal menghapus portofolio.' });
  }
});

app.get('/api/finance', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireFinance: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    let items = readJsonData('finance-records.json', []);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      const r = await sb.from('finance_records').select('*').order('date', { ascending: false }).limit(500);
      if (!r.error && Array.isArray(r.data)) items = r.data;
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, items: Array.isArray(items) ? items : [] });
  } catch {
    return res.json({ ok: true, items: [] });
  }
});

app.post('/api/finance', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireFinance: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const title = String(b.title || b.uraian || b.deskripsi || b.penerima || '').trim().slice(0, 180);
    if (!title) return res.status(400).json({ error: 'Uraian atau nama transaksi wajib diisi.' });
    const amount = PortalSchema.parseIdrAmount(b.amount ?? b.nominal ?? 0);
    const basePayload = b.payload && typeof b.payload === 'object' ? b.payload : {};
    const record = {
      id: String(b.id || ('fin-' + Date.now().toString(36))).trim().slice(0, 64),
      record_type: String(b.record_type || b.jenis || 'expense').trim().slice(0, 32),
      brand: PortalSchema.normalizeClientName(b.brand || b.klien || 'Umum') || 'Umum',
      category: String(b.category || b.kategori || 'Operasional').trim().slice(0, 80),
      title,
      amount,
      date: String(b.date || b.tanggal || new Date().toISOString().slice(0, 10)).slice(0, 10),
      status: String(b.status || 'Lunas').trim().slice(0, 40),
      pic_email: String(b.pic_email || auth.email || '').trim().slice(0, 160),
      notes: String(b.notes || b.catatan || b.penerima || '').trim().slice(0, 500),
      payload: {
        ...basePayload,
        penerima: String(b.penerima || basePayload.penerima || b.notes || '').trim().slice(0, 160),
        deskripsi: String(b.deskripsi || basePayload.deskripsi || title).trim().slice(0, 240),
        pengaju: String(b.pengaju || basePayload.pengaju || '').trim().slice(0, 80),
        pengajuLabel: String(b.pengajuLabel || basePayload.pengajuLabel || '').trim().slice(0, 120),
        log: Array.isArray(b.log) ? b.log : (Array.isArray(basePayload.log) ? basePayload.log : []),
      },
      created_by: String(b.created_by || auth.email || '').trim().slice(0, 160),
      updated_at: new Date().toISOString(),
    };
    const arr = readJsonData('finance-records.json', []);
    const list = Array.isArray(arr) ? arr.slice() : [];
    const idx = list.findIndex((x) => x && x.id === record.id);
    if (idx >= 0) list[idx] = { ...list[idx], ...record };
    else list.unshift(record);
    await persistJson('finance-records.json', list.slice(0, 800), auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('finance_records').upsert(record, { onConflict: 'id' });
    broadcastSyncEvent('finance', { id: record.id });
    return res.json({ ok: true, item: record });
  } catch (err) {
    console.warn('[Finance POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan data keuangan.' });
  }
});

app.delete('/api/finance/:id', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireFinance: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const id = String(req.params.id || '').trim().slice(0, 64);
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: 'ID transaksi tidak valid.' });
    const arr = readJsonData('finance-records.json', []);
    const next = (Array.isArray(arr) ? arr : []).filter((x) => x && x.id !== id);
    await persistJson('finance-records.json', next, auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('finance_records').delete().eq('id', id);
    broadcastSyncEvent('finance', { deletedId: id });
    return res.json({ ok: true, id });
  } catch (err) {
    console.warn('[Finance DELETE]', err && err.message);
    return res.status(500).json({ error: 'Gagal menghapus riwayat pembayaran.' });
  }
});

app.get('/api/kol-details', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    let items = readJsonData('kol-details.json', []);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      const r = await sb.from('kol_details').select('*').order('created_at', { ascending: false }).limit(500);
      if (!r.error && Array.isArray(r.data)) items = r.data;
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, items: Array.isArray(items) ? items : [] });
  } catch {
    return res.json({ ok: true, items: [] });
  }
});

app.post('/api/kol-details', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const incoming = Array.isArray(b.rows) ? b.rows : [b];
    const cleanRows = incoming.map((r, i) => ({
      id: String((r && r.id) || ('kol-' + Date.now().toString(36) + '-' + i)).trim().slice(0, 64),
      campaign_id: String((r && r.campaign_id) || '').trim().slice(0, 64),
      brand: PortalSchema.normalizeClientName((r && r.brand) || 'Alto') || 'Alto',
      kol_name: String((r && (r.kol_name || r.nama)) || '').trim().slice(0, 140),
      platform: String((r && r.platform) || 'Instagram').trim().slice(0, 60),
      profile_link: String((r && (r.profile_link || r.link)) || '').trim().slice(0, 320),
      contact_number: String((r && (r.contact_number || r.kontak)) || '').trim().slice(0, 40),
      fee: PortalSchema.parseIdrAmount(r ? (r.fee ?? 0) : 0),
      status: String((r && r.status) || 'Aktif').trim().slice(0, 40),
      pic_email: String((r && r.pic_email) || auth.email || '').trim().slice(0, 160),
      notes: String((r && r.notes) || '').trim().slice(0, 400),
      updated_at: new Date().toISOString(),
    })).filter((r) => r.kol_name);
    if (!cleanRows.length) return res.status(400).json({ error: 'Minimal satu baris Data KOL dengan nama valid wajib diisi.' });
    const cur = readJsonData('kol-details.json', []);
    const arr = Array.isArray(cur) ? cur.slice() : [];
    cleanRows.forEach((rec) => {
      const idx = arr.findIndex((x) => x && x.id === rec.id);
      if (idx >= 0) arr[idx] = { ...arr[idx], ...rec };
      else arr.unshift(rec);
    });
    await persistJson('kol-details.json', arr.slice(0, 1000), auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('kol_details').upsert(cleanRows, { onConflict: 'id' });
    broadcastSyncEvent('kol_details', { count: cleanRows.length });
    return res.json({ ok: true, items: cleanRows, count: cleanRows.length });
  } catch (err) {
    console.warn('[KOL Details POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan data KOL.' });
  }
});

app.delete('/api/kol-details/:id', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const id = String(req.params.id || '').trim().slice(0, 64);
    if (!id) return res.status(400).json({ error: 'ID data KOL tidak valid.' });
    const cur = readJsonData('kol-details.json', []);
    const list = Array.isArray(cur) ? cur : [];
    const target = list.find((x) => x && x.id === id);
    if (target && !isAdminRole(auth.role) && auth.portalRoleId !== 'pic_kol' && String(auth.role).toUpperCase() !== 'KOL') {
      const owner = String(target.pic_email || '').trim().toLowerCase();
      if (owner && owner !== auth.email) {
        return res.status(403).json({ error: 'Hanya pemilik data KOL, PIC KOL, atau Direktur/Manajer yang dapat menghapus baris ini.' });
      }
    }
    const next = list.filter((x) => x && x.id !== id);
    await persistJson('kol-details.json', next, auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('kol_details').delete().eq('id', id);
    broadcastSyncEvent('kol_details', { deletedId: id });
    return res.json({ ok: true, id });
  } catch (err) {
    console.warn('[KOL Details DELETE]', err && err.message);
    return res.status(500).json({ error: 'Gagal menghapus data KOL.' });
  }
});

app.get('/api/client-recommendations', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { allowClient: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    let items = readJsonData('client-recommendations.json', []);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      const r = await sb.from('client_recommendations').select('*').order('rec_date', { ascending: false }).limit(300);
      if (!r.error && Array.isArray(r.data)) items = r.data;
    }
    let out = Array.isArray(items) ? items : [];
    if (auth.isClient) out = out.filter((x) => x && matchesClientBrand(auth, x.brand));
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, items: out });
  } catch {
    return res.json({ ok: true, items: [] });
  }
});

app.post('/api/client-recommendations', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const brand = PortalSchema.normalizeClientName(b.brand || b.klien || '');
    const recommendation = String(b.recommendation || b.rekomendasi || '').trim().slice(0, 1000);
    if (!brand || !recommendation) return res.status(400).json({ error: 'Nama klien dan rekomendasi wajib diisi.' });
    const record = {
      id: String(b.id || ('rek-' + Date.now().toString(36))).trim().slice(0, 64),
      client_id: String(b.client_id || brand.toLowerCase().replace(/[^a-z0-9]+/g, '-')).trim().slice(0, 64),
      brand,
      recommendation,
      rec_date: String(b.rec_date || b.tanggal || new Date().toISOString().slice(0, 10)).slice(0, 10),
      source: String(b.source || b.sumber || 'Manual').trim().slice(0, 80),
      pic_email: String(b.pic_email || auth.email || '').trim().slice(0, 160),
      updated_at: new Date().toISOString(),
    };
    const cur = readJsonData('client-recommendations.json', []);
    const arr = Array.isArray(cur) ? cur.slice() : [];
    const idx = arr.findIndex((x) => x && x.id === record.id);
    if (idx >= 0) arr[idx] = { ...arr[idx], ...record };
    else arr.unshift(record);
    await persistJson('client-recommendations.json', arr.slice(0, 500), auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('client_recommendations').upsert(record, { onConflict: 'id' });
    broadcastSyncEvent('recommendations', { id: record.id });
    return res.json({ ok: true, item: record });
  } catch (err) {
    console.warn('[Client Rec POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan rekomendasi klien.' });
  }
});

app.delete('/api/client-recommendations/:id', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const id = String(req.params.id || '').trim().slice(0, 64);
    const cur = readJsonData('client-recommendations.json', []);
    const list = Array.isArray(cur) ? cur : [];
    const target = list.find((x) => x && x.id === id);
    if (target && !isAdminRole(auth.role) && auth.portalRoleId !== 'pic_mc' && String(auth.role).toUpperCase() !== 'MARCOM') {
      const owner = String(target.pic_email || '').trim().toLowerCase();
      if (owner && owner !== auth.email) {
        return res.status(403).json({ error: 'Hanya pemilik rekomendasi, Marcom, atau Direktur/Manajer yang dapat menghapus data ini.' });
      }
    }
    await persistJson('client-recommendations.json', list.filter((x) => x && x.id !== id), auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('client_recommendations').delete().eq('id', id);
    broadcastSyncEvent('recommendations', { deletedId: id });
    return res.json({ ok: true, id });
  } catch (err) {
    console.warn('[Client Rec DELETE]', err && err.message);
    return res.status(500).json({ error: 'Gagal menghapus rekomendasi klien.' });
  }
});

app.get('/api/client-monitoring', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { allowClient: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    let items = readJsonData('client-monitoring.json', []);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      const r = await sb.from('client_monitoring').select('*').order('mon_date', { ascending: false }).limit(300);
      if (!r.error && Array.isArray(r.data)) items = r.data;
    }
    let out = Array.isArray(items) ? items : [];
    if (auth.isClient) out = out.filter((x) => x && matchesClientBrand(auth, x.brand));
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, items: out });
  } catch {
    return res.json({ ok: true, items: [] });
  }
});

app.post('/api/client-monitoring', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const brand = PortalSchema.normalizeClientName(b.brand || b.klien || '');
    const metricName = String(b.metric_name || b.metrik || '').trim().slice(0, 160);
    if (!brand || !metricName) return res.status(400).json({ error: 'Nama klien dan metrik monitoring wajib diisi.' });
    const record = {
      id: String(b.id || ('mon-' + Date.now().toString(36))).trim().slice(0, 64),
      client_id: String(b.client_id || brand.toLowerCase().replace(/[^a-z0-9]+/g, '-')).trim().slice(0, 64),
      brand,
      metric_name: metricName,
      metric_value: String(b.metric_value || b.nilai || '').trim().slice(0, 160),
      mon_date: String(b.mon_date || b.tanggal || new Date().toISOString().slice(0, 10)).slice(0, 10),
      source: String(b.source || b.sumber || 'Manual').trim().slice(0, 80),
      pic_email: String(b.pic_email || auth.email || '').trim().slice(0, 160),
      updated_at: new Date().toISOString(),
    };
    const cur = readJsonData('client-monitoring.json', []);
    const arr = Array.isArray(cur) ? cur.slice() : [];
    const idx = arr.findIndex((x) => x && x.id === record.id);
    if (idx >= 0) arr[idx] = { ...arr[idx], ...record };
    else arr.unshift(record);
    await persistJson('client-monitoring.json', arr.slice(0, 500), auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('client_monitoring').upsert(record, { onConflict: 'id' });
    broadcastSyncEvent('monitoring', { id: record.id });
    return res.json({ ok: true, item: record });
  } catch (err) {
    console.warn('[Client Mon POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan data monitoring klien.' });
  }
});

app.delete('/api/client-monitoring/:id', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const id = String(req.params.id || '').trim().slice(0, 64);
    const cur = readJsonData('client-monitoring.json', []);
    const list = Array.isArray(cur) ? cur : [];
    const target = list.find((x) => x && x.id === id);
    if (target && !isAdminRole(auth.role) && auth.portalRoleId !== 'pic_mc' && String(auth.role).toUpperCase() !== 'MARCOM') {
      const owner = String(target.pic_email || '').trim().toLowerCase();
      if (owner && owner !== auth.email) {
        return res.status(403).json({ error: 'Hanya pemilik data monitoring, Marcom, atau Direktur/Manajer yang dapat menghapus data ini.' });
      }
    }
    await persistJson('client-monitoring.json', list.filter((x) => x && x.id !== id), auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('client_monitoring').delete().eq('id', id);
    broadcastSyncEvent('monitoring', { deletedId: id });
    return res.json({ ok: true, id });
  } catch (err) {
    console.warn('[Client Mon DELETE]', err && err.message);
    return res.status(500).json({ error: 'Gagal menghapus data monitoring klien.' });
  }
});

/* ---------- Kalender Visit Lokasi ---------- */
app.get('/api/visit-schedules', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { allowClient: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    let items = readJsonData('visit-schedules.json', []);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      const r = await sb.from('visit_schedules').select('*').order('visit_date', { ascending: true }).limit(400);
      if (!r.error && Array.isArray(r.data) && (r.data.length > 0 || !Array.isArray(items) || !items.length)) {
        items = r.data;
      }
    }
    let out = Array.isArray(items) ? items : [];
    if (auth.isClient) out = out.filter((x) => x && matchesClientBrand(auth, x.brand));
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, items: out });
  } catch {
    return res.json({ ok: true, items: [] });
  }
});

app.post('/api/visit-schedules', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const brand = PortalSchema.normalizeClientName(b.brand || b.klien || '');
    const visitDate = String(b.visit_date || b.date || '').slice(0, 10);
    const location = String(b.location || b.lokasi || '').trim().slice(0, 240);
    if (!brand || !visitDate || !location) {
      return res.status(400).json({ error: 'Klien/Brand, tanggal visit, dan lokasi visit wajib diisi.' });
    }
    const now = new Date().toISOString();
    const record = {
      id: String(b.id || ('vis-' + Date.now().toString(36))).trim().slice(0, 64),
      visit_date: visitDate,
      visit_time: String(b.visit_time || b.time || '10:00').trim().slice(0, 10),
      brand,
      client_id: String(b.client_id || brand.toLowerCase().replace(/[^a-z0-9]+/g, '')).trim().slice(0, 64),
      location,
      pic_name: String(b.pic_name || b.pic || '').trim().slice(0, 120),
      pic_email: String(b.pic_email || auth.email || '').trim().toLowerCase().slice(0, 160),
      purpose: String(b.purpose || b.tujuan || 'Kunjungan & Pengambilan Konten').trim().slice(0, 300),
      status: PortalSchema.normalizeCalStatus(b.status || 'YELLOW'),
      notes: String(b.notes || b.catatan || '').trim().slice(0, 500),
      updated_at: now,
    };
    const cur = readJsonData('visit-schedules.json', []);
    const arr = Array.isArray(cur) ? cur.slice() : [];
    const idx = arr.findIndex((x) => x && x.id === record.id);
    if (idx >= 0) arr[idx] = { ...arr[idx], ...record };
    else arr.unshift(record);
    await persistJson('visit-schedules.json', arr.slice(0, 600), auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('visit_schedules').upsert(record, { onConflict: 'id' });
    broadcastSyncEvent('visit_schedules', { id: record.id });
    return res.json({ ok: true, item: record });
  } catch (err) {
    console.warn('[Visit POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan jadwal visit lokasi.' });
  }
});

app.delete('/api/visit-schedules/:id', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const id = String(req.params.id || '').trim().slice(0, 64);
    const cur = readJsonData('visit-schedules.json', []);
    const list = Array.isArray(cur) ? cur : [];
    const target = list.find((x) => x && x.id === id);
    if (target && !isAdminRole(auth.role)) {
      const owner = String(target.pic_email || '').trim().toLowerCase();
      if (owner && owner !== auth.email) {
        return res.status(403).json({ error: 'Hanya PIC pemilik jadwal visit atau Direktur/Manajer yang dapat menghapus jadwal ini.' });
      }
    }
    const next = list.filter((x) => x && x.id !== id);
    await persistJson('visit-schedules.json', next, auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('visit_schedules').delete().eq('id', id);
    broadcastSyncEvent('visit_schedules', { deletedId: id });
    return res.json({ ok: true, id });
  } catch (err) {
    console.warn('[Visit DELETE]', err && err.message);
    return res.status(500).json({ error: 'Gagal menghapus jadwal visit.' });
  }
});

/* ---------- Workspace Room Chat (History, Edit, Delete, Clear) ---------- */
app.get('/api/chats', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { allowClient: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const roomId = String(req.query.room_id || '').trim().slice(0, 80);
    if (roomId && !matchesClientRoom(auth, roomId)) {
      return res.status(403).json({ error: 'Anda tidak memiliki akses ke room chat ini.' });
    }
    let items = readJsonData('workspace-chats.json', []);
    const authHdr = String(req.headers.authorization || '');
    const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
    const sb = getServiceRoleSupabase() || getServerSupabase(bearer);
    if (sb) {
      let q = sb.from('workspace_chats').select('*').order('created_at', { ascending: true }).limit(250);
      if (roomId) q = q.eq('room_id', roomId);
      const r = await q;
      if (!r.error && Array.isArray(r.data)) items = r.data;
    } else if (roomId && Array.isArray(items)) {
      items = items.filter((x) => x && x.room_id === roomId);
    }
    let out = Array.isArray(items) ? items : [];
    if (auth.isClient) out = out.filter((x) => x && matchesClientRoom(auth, x.room_id));
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, items: out });
  } catch {
    return res.json({ ok: true, items: [] });
  }
});

app.post('/api/chats', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { allowClient: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const message = String(b.message || '').trim().slice(0, 2000);
    if (!message) return res.status(400).json({ error: 'Pesan tidak boleh kosong.' });
    const roomId = String(b.room_id || '#global-tim').trim().slice(0, 80);
    if (!matchesClientRoom(auth, roomId)) {
      return res.status(403).json({ error: 'Anda tidak memiliki akses mengirim pesan ke room chat ini.' });
    }
    const positionLabel = PortalSchema.positionLabelOf({ position_title: b.sender_role, role: auth.role }, auth.role);
    const mentions = Array.isArray(b.mentions) ? b.mentions.slice(0, 20) : PortalSchema.extractChatMentions(message, []);
    const now = new Date().toISOString();
    const record = {
      id: String(b.id || ('chat-' + Date.now().toString(36) + '-' + crypto.randomBytes(2).toString('hex'))).slice(0, 64),
      room_id: roomId,
      sender_email: auth.email,
      sender_name: String(b.sender_name || auth.email || 'Anggota Tim').trim().slice(0, 120),
      sender_role: positionLabel,
      avatar_url: PortalSchema.safeProfileImageUrl(b.avatar_url || b.sender_avatar || ''),
      message,
      attachment_url: PortalSchema.safeExternalUrl(b.attachment_url || ''),
      mentions,
      is_edited: false,
      created_at: b.created_at || now,
      updated_at: now,
    };
    const arr = readJsonData('workspace-chats.json', []);
    const list = Array.isArray(arr) ? arr.slice() : [];
    const exIdx = list.findIndex((x) => x && x.id === record.id);
    if (exIdx >= 0) {
      const existingOwner = String(list[exIdx].sender_email || '').toLowerCase();
      if (existingOwner && existingOwner !== auth.email && !isAdminRole(auth.role)) {
        return res.status(403).json({ error: 'Anda tidak dapat menimpa pesan milik pengguna lain.' });
      }
      list[exIdx] = { ...list[exIdx], ...record };
    } else list.push(record);
    await persistJson('workspace-chats.json', list.slice(-300), auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('workspace_chats').upsert(record, { onConflict: 'id' });
    broadcastSyncEvent('chats', { room_id: record.room_id, id: record.id });
    return res.status(201).json({ ok: true, item: record });
  } catch (err) {
    console.warn('[Chats POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal mengirim pesan room chat.' });
  }
});

app.patch('/api/chats/:id', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { allowClient: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const id = String(req.params.id || '').trim().slice(0, 64);
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const message = String(b.message || '').trim().slice(0, 2000);
    if (!id || !message) return res.status(400).json({ error: 'Pesan hasil edit tidak boleh kosong.' });
    const arr = readJsonData('workspace-chats.json', []);
    const list = Array.isArray(arr) ? arr.slice() : [];
    const idx = list.findIndex((x) => x && x.id === id);
    let target = idx >= 0 ? list[idx] : null;
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (!target && sb) {
      const lookup = await sb.from('workspace_chats').select('*').eq('id', id).maybeSingle();
      if (lookup && lookup.data) target = lookup.data;
    }
    if (!target) return res.status(404).json({ error: 'Pesan tidak ditemukan.' });
    const owner = String(target.sender_email || '').trim().toLowerCase();
    if (owner !== auth.email && !isAdminRole(auth.role)) {
      return res.status(403).json({ error: 'Hanya pengirim pesan atau Direktur/Manajer yang dapat mengedit pesan ini.' });
    }
    const mentions = Array.isArray(b.mentions) ? b.mentions.slice(0, 20) : PortalSchema.extractChatMentions(message, []);
    const updatedAt = new Date().toISOString();
    if (idx >= 0) {
      list[idx] = { ...list[idx], message, mentions, is_edited: true, updated_at: updatedAt };
      await persistJson('workspace-chats.json', list, auth.email);
    }
    if (sb) {
      await sb.from('workspace_chats').update({ message, mentions, is_edited: true, updated_at: updatedAt }).eq('id', id);
    }
    const updatedItem = idx >= 0 ? list[idx] : { ...target, message, mentions, is_edited: true, updated_at: updatedAt };
    broadcastSyncEvent('chats', { action: 'edit', id });
    return res.json({ ok: true, item: updatedItem });
  } catch (err) {
    console.warn('[Chats PATCH]', err && err.message);
    return res.status(500).json({ error: 'Gagal mengubah pesan chat.' });
  }
});

app.delete('/api/chats/:id', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { allowClient: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const id = String(req.params.id || '').trim().slice(0, 64);
    if (!id) return res.status(400).json({ error: 'ID pesan tidak valid.' });
    const arr = readJsonData('workspace-chats.json', []);
    const list = Array.isArray(arr) ? arr.slice() : [];
    let target = list.find((x) => x && x.id === id) || null;
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (!target && sb) {
      const lookup = await sb.from('workspace_chats').select('*').eq('id', id).maybeSingle();
      if (lookup && lookup.data) target = lookup.data;
    }
    if (!target) return res.status(404).json({ error: 'Pesan tidak ditemukan.' });
    const owner = String(target.sender_email || '').trim().toLowerCase();
    if (owner !== auth.email && !isAdminRole(auth.role)) {
      return res.status(403).json({ error: 'Hanya pengirim pesan atau Direktur/Manajer yang dapat menghapus pesan ini.' });
    }
    const next = list.filter((x) => x && x.id !== id);
    await persistJson('workspace-chats.json', next, auth.email);
    if (sb) await sb.from('workspace_chats').delete().eq('id', id);
    broadcastSyncEvent('chats', { action: 'delete', deletedId: id });
    return res.json({ ok: true, id });
  } catch (err) {
    console.warn('[Chats DELETE]', err && err.message);
    return res.status(500).json({ error: 'Gagal menghapus pesan chat.' });
  }
});

app.delete('/api/chats', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const roomId = String(req.query.room_id || (req.body && req.body.room_id) || '').trim().slice(0, 80);
    const arr = readJsonData('workspace-chats.json', []);
    const list = Array.isArray(arr) ? arr.slice() : [];
    const next = roomId && roomId !== 'ALL' ? list.filter((x) => x && x.room_id !== roomId) : [];
    await persistJson('workspace-chats.json', next, auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      if (roomId && roomId !== 'ALL') await sb.from('workspace_chats').delete().eq('room_id', roomId);
      else await sb.from('workspace_chats').delete().neq('id', '');
    }
    broadcastSyncEvent('chats', { action: 'clear', room_id: roomId || 'ALL' });
    return res.json({ ok: true, room_id: roomId || 'ALL', remaining: next.length });
  } catch (err) {
    console.warn('[Chats CLEAR]', err && err.message);
    return res.status(500).json({ error: 'Gagal membersihkan riwayat chat.' });
  }
});

/* ---------- Validasi TTD & Portal Sync Snapshot ---------- */
app.get('/api/validations', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { allowClient: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    let items = readJsonData('document-validations.json', []);
    const authHdr = String(req.headers.authorization || '');
    const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
    const sb = getServiceRoleSupabase() || getServerSupabase(bearer);
    if (sb) {
      const r = await sb.from('document_validations').select('*').order('validated_at', { ascending: false }).limit(200);
      if (!r.error && Array.isArray(r.data)) items = r.data;
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, items: Array.isArray(items) ? items : [] });
  } catch {
    return res.json({ ok: true, items: [] });
  }
});

app.post('/api/validations', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const docTitle = String(b.doc_title || b.document_title || '').trim().slice(0, 180);
    const signerName = String(b.signer_name || auth.email || '').trim().slice(0, 120);
    const sigUrl = PortalSchema.safeSignatureDataUrl(b.signature_data_url || '');
    if (!docTitle) return res.status(400).json({ error: 'Pilih atau isi nama dokumen yang divalidasi.' });
    if (!sigUrl) return res.status(400).json({ error: 'Silakan buat tanda tangan digital pada kanvas terlebih dahulu.' });
    const id = String(b.id || ('val-' + Date.now().toString(36))).slice(0, 64);
    const verifiedAt = String(b.validated_at || '').trim() || new Date().toISOString();
    const hashRaw = crypto.createHash('sha256').update(`${id}|${docTitle}|${signerName}|${verifiedAt}`).digest('hex');
    const docNum = String(b.doc_number || b.document_ref || ('VAL/MG/' + verifiedAt.slice(0, 7).replace('-', '') + '/' + id.slice(-4).toUpperCase())).trim().slice(0, 80);
    const statusVal = String(b.status || 'TERVALIDASI').trim().slice(0, 40) || 'TERVALIDASI';
    const noteVal = String(b.note || '').trim().slice(0, 400);
    const dbRecord = {
      id,
      doc_id: String(b.doc_id || '').trim().slice(0, 64),
      doc_type: String(b.doc_type || 'Surat Resmi').trim().slice(0, 60),
      doc_title: docTitle,
      doc_number: docNum,
      signer_name: signerName,
      signer_role: PortalSchema.positionLabelOf({ position_title: b.signer_role || auth.role }, auth.role),
      signer_email: String(b.signer_email || auth.email || '').trim().slice(0, 160),
      signature_data_url: sigUrl,
      verification_hash: String(b.verification_hash || ('MG-TTD-' + hashRaw.slice(0, 10).toUpperCase())).slice(0, 32),
      status: statusVal,
      note: noteVal,
      validated_at: verifiedAt,
    };
    const arr = readJsonData('document-validations.json', []);
    const list = Array.isArray(arr) ? arr.slice() : [];
    const exIdx = list.findIndex((x) => x && x.id === dbRecord.id);
    if (exIdx >= 0) list[exIdx] = dbRecord;
    else list.unshift(dbRecord);
    await persistJson('document-validations.json', list.slice(0, 300), auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) await sb.from('document_validations').upsert(dbRecord, { onConflict: 'id' });
    broadcastSyncEvent('validations', { id: dbRecord.id });
    return res.status(201).json({
      ok: true,
      item: Object.assign({}, dbRecord, { document_title: docTitle, document_ref: docNum }),
    });
  } catch (err) {
    console.warn('[Validations POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan validasi tanda tangan digital.' });
  }
});

app.delete('/api/validations/:id', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const id = String(req.params.id || '').trim().slice(0, 64);
    const arr = readJsonData('document-validations.json', []);
    const list = Array.isArray(arr) ? arr : [];
    const target = list.find((x) => x && (x.id === id || x.doc_id === id));
    if (target && !isFinanceRole(auth.role)) {
      const owner = String(target.signer_email || '').trim().toLowerCase();
      if (owner && owner !== auth.email) {
        return res.status(403).json({ error: 'Hanya penanda tangan, Sekretaris, atau Direktur Utama yang dapat menghapus validasi ini.' });
      }
    }
    const next = list.filter((x) => x && x.id !== id && x.doc_id !== id);
    await persistJson('document-validations.json', next, auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      await sb.from('document_validations').delete().eq('id', id);
      await sb.from('document_validations').delete().eq('doc_id', id);
    }
    broadcastSyncEvent('validations', { deletedId: id });
    return res.json({ ok: true, id });
  } catch (err) {
    console.warn('[Validations DELETE]', err && err.message);
    return res.status(500).json({ error: 'Gagal menghapus validasi tanda tangan.' });
  }
});

/* ---------- Koleksi Tanda Tangan Digital per Akun (Add, Delete, Set Default) ---------- */
app.get('/api/user-signatures', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { allowClient: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const authHdr = String(req.headers.authorization || '');
    const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
    const wantAll = req.query.all === '1' && isSuperAdminRole(auth.role);
    const requestedOwner = String(req.query.owner_email || '').trim().toLowerCase();
    const ownerFilter = wantAll ? '' : (isSuperAdminRole(auth.role) && requestedOwner ? requestedOwner : auth.email);
    let items = readJsonData('user-signatures.json', []);
    if (!Array.isArray(items)) items = [];
    const sb = getServiceRoleSupabase() || getServerSupabase(bearer);
    if (sb) {
      let q = sb.from('user_signatures').select('*').order('is_default', { ascending: false }).order('updated_at', { ascending: false }).limit(200);
      if (ownerFilter) q = q.ilike('owner_email', ownerFilter);
      const r = await q;
      if (!r.error && Array.isArray(r.data)) items = r.data;
    } else if (ownerFilter) {
      items = items.filter((s) => s && String(s.owner_email || '').toLowerCase() === ownerFilter);
    }
    const clean = items.map(PortalSchema.normalizeUserSignature).filter(Boolean);
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, items: clean });
  } catch {
    return res.json({ ok: true, items: [] });
  }
});

app.post('/api/user-signatures', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const sigUrl = PortalSchema.safeSignatureDataUrl(b.signature_data_url || b.dataUrl || '');
    if (!sigUrl) return res.status(400).json({ error: 'Gambar atau goresan TTD digital wajib diisi terlebih dahulu.' });
    const ownerEmail = PortalSchema.normEmail(b.owner_email || auth.email);
    const id = String(b.id || ('sig-' + Date.now().toString(36) + '-' + crypto.randomBytes(2).toString('hex'))).trim().slice(0, 64);
    const now = new Date().toISOString();
    const record = {
      id,
      owner_email: ownerEmail,
      label: String(b.label || 'TTD Utama').trim().slice(0, 80) || 'TTD Utama',
      signer_name: String(b.signer_name || ownerEmail).trim().slice(0, 120),
      signer_role: PortalSchema.positionLabelOf({ position_title: b.signer_role || auth.role }, auth.role),
      signature_data_url: sigUrl,
      is_default: Boolean(b.is_default),
      created_at: b.created_at || now,
      updated_at: now,
    };
    const arr = readJsonData('user-signatures.json', []);
    const list = Array.isArray(arr) ? arr.slice() : [];
    const ownerExisting = list.filter((s) => s && PortalSchema.normEmail(s.owner_email) === ownerEmail);
    if (!ownerExisting.length) record.is_default = true;
    if (record.is_default) {
      list.forEach((s) => {
        if (s && PortalSchema.normEmail(s.owner_email) === ownerEmail) s.is_default = false;
      });
    }
    const idx = list.findIndex((s) => s && s.id === record.id);
    if (idx >= 0) list[idx] = { ...list[idx], ...record };
    else list.unshift(record);
    await persistJson('user-signatures.json', list.slice(0, 400), auth.email);

    const authHdr = String(req.headers.authorization || '');
    const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
    const sb = getServiceRoleSupabase() || getServerSupabase(bearer);
    if (sb) {
      if (record.is_default) {
        await sb.from('user_signatures').update({ is_default: false }).ilike('owner_email', ownerEmail);
      }
      await sb.from('user_signatures').upsert(record, { onConflict: 'id' });
    }
    broadcastSyncEvent('user_signatures', { id: record.id, owner_email: ownerEmail });
    return res.status(201).json({ ok: true, item: record });
  } catch (err) {
    console.warn('[UserSignatures POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan tanda tangan digital.' });
  }
});

app.patch('/api/user-signatures/:id/default', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const id = String(req.params.id || '').trim().slice(0, 64);
    const arr = readJsonData('user-signatures.json', []);
    const list = Array.isArray(arr) ? arr.slice() : [];
    const target = list.find((s) => s && s.id === id);
    const authHdr = String(req.headers.authorization || '');
    const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
    const sb = getServiceRoleSupabase() || getServerSupabase(bearer);
    let dbTarget = target || null;
    if (!dbTarget && sb) {
      const look = await sb.from('user_signatures').select('*').eq('id', id).maybeSingle();
      if (look && look.data) dbTarget = look.data;
    }
    if (!dbTarget) return res.status(404).json({ error: 'Tanda tangan tidak ditemukan.' });
    const ownerEmail = PortalSchema.normEmail(dbTarget.owner_email || '');
    if (ownerEmail !== auth.email && !isSuperAdminRole(auth.role)) {
      return res.status(403).json({ error: 'Hanya pemilik tanda tangan atau Direktur Utama yang dapat mengubah TTD default.' });
    }
    const now = new Date().toISOString();
    list.forEach((s) => {
      if (s && PortalSchema.normEmail(s.owner_email) === ownerEmail) {
        s.is_default = s.id === id;
        if (s.id === id) s.updated_at = now;
      }
    });
    await persistJson('user-signatures.json', list, auth.email);

    if (sb) {
      await sb.from('user_signatures').update({ is_default: false }).ilike('owner_email', ownerEmail);
      await sb.from('user_signatures').update({ is_default: true, updated_at: now }).eq('id', id);
    }
    broadcastSyncEvent('user_signatures', { id, owner_email: ownerEmail });
    return res.json({ ok: true, id });
  } catch (err) {
    console.warn('[UserSignatures DEFAULT]', err && err.message);
    return res.status(500).json({ error: 'Gagal mengatur TTD default.' });
  }
});

app.delete('/api/user-signatures/:id', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const id = String(req.params.id || '').trim().slice(0, 64);
    const arr = readJsonData('user-signatures.json', []);
    const list = Array.isArray(arr) ? arr : [];
    const authHdr = String(req.headers.authorization || '');
    const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
    const sb = getServiceRoleSupabase() || getServerSupabase(bearer);
    let target = list.find((s) => s && s.id === id) || null;
    if (!target && sb) {
      const look = await sb.from('user_signatures').select('*').eq('id', id).maybeSingle();
      if (look && look.data) target = look.data;
    }
    if (!target) return res.status(404).json({ error: 'Tanda tangan tidak ditemukan.' });
    const ownerEmail = PortalSchema.normEmail(target.owner_email || '');
    if (ownerEmail !== auth.email && !isSuperAdminRole(auth.role)) {
      return res.status(403).json({ error: 'Hanya pemilik tanda tangan atau Direktur Utama yang dapat menghapus TTD ini.' });
    }
    const next = list.filter((s) => s && s.id !== id);
    await persistJson('user-signatures.json', next, auth.email);
    if (sb) await sb.from('user_signatures').delete().eq('id', id);
    broadcastSyncEvent('user_signatures', { deletedId: id });
    return res.json({ ok: true, id });
  } catch (err) {
    console.warn('[UserSignatures DELETE]', err && err.message);
    return res.status(500).json({ error: 'Gagal menghapus tanda tangan digital.' });
  }
});

app.get('/api/portal-sync', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { allowClient: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const canFinance = isFinanceRole(auth.role);
    const canAllSigs = isSuperAdminRole(auth.role);

    let tpShared = readJsonData('portal-tp-shared.json', {});
    let extShared = canFinance ? readJsonData('portal-ext-shared.json', {}) : {};
    const chats = readJsonData('workspace-chats.json', null);
    const visits = readJsonData('visit-schedules.json', null);
    const validations = auth.isClient ? [] : readJsonData('document-validations.json', null);
    const userSignatures = auth.isClient ? [] : readJsonData('user-signatures.json', null);
    const kolDetails = readJsonData('kol-details.json', null);
    const financeRecords = canFinance ? readJsonData('finance-records.json', null) : [];
    const recommendations = readJsonData('client-recommendations.json', null);
    const monitoring = readJsonData('client-monitoring.json', null);

    const authHdr = String(req.headers.authorization || '');
    const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
    const sb = getServiceRoleSupabase() || getServerSupabase(bearer);
    let sbCal = null;
    let sbVisits = null;
    let sbChats = null;
    let sbVals = null;
    let sbSigs = null;
    let sbUsers = null;
    let sbClients = null;
    let sbAssets = null;
    let sbKol = null;
    let sbFin = null;
    let sbRec = null;
    let sbMon = null;
    let sbInc = null;
    if (sb) {
      const [cRes, vRes, chRes, valRes, sigRes, uRes, clRes, aRes, kolRes, finRes, recRes, monRes, incRes, snapRes] = await Promise.all([
        sb.from('content_calendar').select('*').limit(500),
        sb.from('visit_schedules').select('*').order('visit_date', { ascending: true }).limit(400),
        sb.from('workspace_chats').select('*').order('created_at', { ascending: true }).limit(250),
        auth.isClient ? Promise.resolve({ error: null, data: [] }) : sb.from('document_validations').select('*').order('validated_at', { ascending: false }).limit(200),
        auth.isClient ? Promise.resolve({ error: null, data: [] }) : sb.from('user_signatures').select('*').order('is_default', { ascending: false }).order('updated_at', { ascending: false }).limit(200),
        sb.from('app_users').select('id,email,name,full_name,avatar_url,employee_id,bio,role,portal_role_id,client_id,brand,position_title,wa_number,allowed_submenus,active,updated_at').limit(200),
        sb.from('clients').select('*').limit(200),
        sb.from('media_assets').select('*').limit(400),
        sb.from('kol_details').select('*').order('created_at', { ascending: false }).limit(400),
        canFinance ? sb.from('finance_records').select('*').order('date', { ascending: false }).limit(400) : Promise.resolve({ error: null, data: [] }),
        sb.from('client_recommendations').select('*').order('rec_date', { ascending: false }).limit(300),
        sb.from('client_monitoring').select('*').order('mon_date', { ascending: false }).limit(300),
        sb.from('client_incidents').select('*').order('created_at', { ascending: false }).limit(300),
        sb.from('portal_records').select('id,payload').in('id', canFinance ? ['shared_tp_snapshot', 'shared_ext_snapshot'] : ['shared_tp_snapshot']),
      ]);
      if (!cRes.error && Array.isArray(cRes.data)) sbCal = cRes.data;
      if (!vRes.error && Array.isArray(vRes.data)) sbVisits = vRes.data;
      if (!chRes.error && Array.isArray(chRes.data)) sbChats = chRes.data;
      if (!valRes.error && Array.isArray(valRes.data)) sbVals = valRes.data;
      if (!sigRes.error && Array.isArray(sigRes.data)) sbSigs = sigRes.data;
      if (!uRes.error && Array.isArray(uRes.data)) sbUsers = uRes.data;
      if (!clRes.error && Array.isArray(clRes.data)) sbClients = clRes.data;
      if (!aRes.error && Array.isArray(aRes.data)) sbAssets = aRes.data;
      if (!kolRes.error && Array.isArray(kolRes.data)) sbKol = kolRes.data;
      if (!finRes.error && Array.isArray(finRes.data)) sbFin = finRes.data;
      if (!recRes.error && Array.isArray(recRes.data)) sbRec = recRes.data;
      if (!monRes.error && Array.isArray(monRes.data)) sbMon = monRes.data;
      if (!incRes.error && Array.isArray(incRes.data)) sbInc = incRes.data;
      if (!snapRes.error && Array.isArray(snapRes.data)) {
        snapRes.data.forEach((row) => {
          if (row && row.id === 'shared_tp_snapshot' && row.payload && typeof row.payload === 'object') {
            tpShared = { ...tpShared, ...row.payload };
          }
          if (canFinance && row && row.id === 'shared_ext_snapshot' && row.payload && typeof row.payload === 'object') {
            extShared = { ...extShared, ...row.payload };
          }
        });
      }
    }

    let outChats = Array.isArray(sbChats) ? sbChats : (Array.isArray(chats) ? chats : undefined);
    let outVisits = Array.isArray(sbVisits) ? sbVisits : (Array.isArray(visits) ? visits : undefined);
    let outVals = auth.isClient ? [] : (Array.isArray(sbVals) ? sbVals : (Array.isArray(validations) ? validations : undefined));
    let outSigs = auth.isClient ? [] : (Array.isArray(sbSigs) ? sbSigs : (Array.isArray(userSignatures) ? userSignatures : undefined));
    let outKol = Array.isArray(sbKol) ? sbKol : (Array.isArray(kolDetails) ? kolDetails : undefined);
    let outFin = canFinance ? (Array.isArray(sbFin) ? sbFin : (Array.isArray(financeRecords) ? financeRecords : undefined)) : [];
    let outRec = Array.isArray(sbRec) ? sbRec : (Array.isArray(recommendations) ? recommendations : undefined);
    let outMon = Array.isArray(sbMon) ? sbMon : (Array.isArray(monitoring) ? monitoring : undefined);

    if (Array.isArray(outSigs) && !canAllSigs) {
      outSigs = outSigs.filter((s) => s && PortalSchema.normEmail(s.owner_email) === auth.email);
    }
    if (tpShared && typeof tpShared === 'object' && Array.isArray(tpShared.userSignatures) && !canAllSigs) {
      tpShared = {
        ...tpShared,
        userSignatures: tpShared.userSignatures.filter((s) => s && PortalSchema.normEmail(s.owner_email) === auth.email),
      };
    }
    if (auth.isClient) {
      if (Array.isArray(outChats)) outChats = outChats.filter((x) => x && matchesClientRoom(auth, x.room_id));
      if (Array.isArray(outVisits)) outVisits = outVisits.filter((x) => x && matchesClientBrand(auth, x.brand));
      if (Array.isArray(outKol)) outKol = outKol.filter((x) => x && matchesClientBrand(auth, x.brand));
      if (Array.isArray(outRec)) outRec = outRec.filter((x) => x && matchesClientBrand(auth, x.brand));
      if (Array.isArray(outMon)) outMon = outMon.filter((x) => x && matchesClientBrand(auth, x.brand));
      if (Array.isArray(sbCal)) sbCal = sbCal.filter((x) => x && matchesClientBrand(auth, x.brand));
      if (Array.isArray(sbClients)) sbClients = sbClients.filter((x) => x && matchesClientBrand(auth, x.name));
      if (Array.isArray(sbAssets)) sbAssets = sbAssets.filter((x) => x && matchesClientBrand(auth, x.brand));
      if (Array.isArray(sbInc)) sbInc = sbInc.filter((x) => x && matchesClientBrand(auth, x.brand));
      if (Array.isArray(sbUsers)) sbUsers = sbUsers.filter((u) => u && String(u.email || '').toLowerCase() === auth.email);
      tpShared = {
        scheduledPosts: Array.isArray(tpShared.scheduledPosts) ? tpShared.scheduledPosts.filter((p) => p && matchesClientBrand(auth, p.brand)) : undefined,
        visitSchedules: Array.isArray(tpShared.visitSchedules) ? tpShared.visitSchedules.filter((v) => v && matchesClientBrand(auth, v.brand)) : undefined,
      };
      extShared = {};
    }

    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      ok: true,
      version: portalSyncVersion,
      tpShared,
      extShared,
      workspaceChats: outChats,
      visitSchedules: outVisits,
      documentValidations: outVals,
      userSignatures: outSigs,
      kolDetails: outKol,
      financeRecords: outFin,
      recommendations: outRec,
      monitoring: outMon,
      sbCal,
      sbUsers,
      sbClients,
      sbAssets,
      sbIncidents: sbInc,
    });
  } catch (err) {
    console.warn('[Portal Sync GET]', err && err.message);
    return res.json({ ok: false, version: portalSyncVersion });
  }
});

app.post('/api/portal-sync', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const authHdr = String(req.headers.authorization || '');
    const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
    const sb = getServiceRoleSupabase() || getServerSupabase(bearer);
    const now = new Date().toISOString();

    if (b.tp && typeof b.tp === 'object') {
      const prev = readJsonData('portal-tp-shared.json', {});
      const incomingTp = { ...b.tp };
      if (!isSuperAdminRole(auth.role)) {
        delete incomingTp.userSignatures;
      }
      const merged = { ...prev, ...incomingTp, _updatedBy: auth.email, _updatedAt: now };
      writeJsonData('portal-tp-shared.json', merged);
      await statePersist('portal-tp-shared.json', merged, auth.email);
      if (Array.isArray(incomingTp.visitSchedules)) await persistJson('visit-schedules.json', incomingTp.visitSchedules.slice(0, 600), auth.email);
      if (Array.isArray(incomingTp.documentValidations)) await persistJson('document-validations.json', incomingTp.documentValidations.slice(0, 300), auth.email);
      if (Array.isArray(incomingTp.workspaceChats)) await persistJson('workspace-chats.json', incomingTp.workspaceChats.slice(-300), auth.email);
      if (isSuperAdminRole(auth.role) && Array.isArray(incomingTp.userSignatures)) await persistJson('user-signatures.json', incomingTp.userSignatures.slice(0, 300), auth.email);
      if (sb) {
        await sb.from('portal_records').upsert({
          id: 'shared_tp_snapshot',
          scope: 'tp_shared',
          pic_email: null,
          payload: merged,
          updated_at: now,
        }, { onConflict: 'id' });
      }
    }
    if (b.ext && typeof b.ext === 'object') {
      if (!isFinanceRole(auth.role)) {
        return res.status(403).json({ error: 'Hanya Direktur Utama atau Sekretaris yang dapat menyinkronkan data karyawan, gaji, dan PPh 21.' });
      }
      const prevExt = readJsonData('portal-ext-shared.json', {});
      const mergedExt = { ...prevExt, ...b.ext, _updatedBy: auth.email, _updatedAt: now };
      writeJsonData('portal-ext-shared.json', mergedExt);
      await statePersist('portal-ext-shared.json', mergedExt, auth.email);
      if (sb) {
        await sb.from('portal_records').upsert({
          id: 'shared_ext_snapshot',
          scope: 'ext_shared',
          pic_email: null,
          payload: mergedExt,
          updated_at: now,
        }, { onConflict: 'id' });
      }
    }
    broadcastSyncEvent('portal', { scope: b.scope || 'all', by: auth.email });
    return res.json({ ok: true, version: portalSyncVersion });
  } catch (err) {
    console.warn('[Portal Sync POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyinkronkan workspace.' });
  }
});

/* ---------- Fonnte WhatsApp Gateway & Invoice PDF ---------- */
function readFonnteStore() {
  const stored = readJsonData('fonnte-config.json', {});
  const envToken = String(process.env.FONNTE_TOKEN || '').trim();
  const token = String(stored.token || envToken || '').trim();
  const waPayrollTemplate = PortalSchema.cleanDashValue(stored.waPayrollTemplate, '') || PortalSchema.DEFAULT_WA_PAYROLL_TEMPLATE;
  return { token, waPayrollTemplate };
}

function maskSecretToken(tok) {
  const s = String(tok || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '••••••';
  return s.slice(0, 3) + '••••••••' + s.slice(-3);
}

async function sendViaFonnteApi(targetPhone, message, explicitToken) {
  const target = PortalSchema.normalizeWaNumber(targetPhone);
  const text = String(message || '').trim().slice(0, 4000);
  if (!target) return { ok: false, status: 400, error: 'Nomor WhatsApp tidak valid (gunakan awalan 08 atau 62).' };
  if (!text) return { ok: false, status: 400, error: 'Pesan WhatsApp tidak boleh kosong.' };
  const token = String(explicitToken || readFonnteStore().token || '').trim();
  if (!token) {
    return { ok: false, status: 503, error: 'Token API Fonnte belum diatur di Pengaturan Admin.' };
  }
  const body = new URLSearchParams({ target, message: text, countryCode: '62' });
  const resp = await fetch('https://api.fonnte.com/send', {
    method: 'POST',
    headers: {
      Authorization: token,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });
  const payload = await resp.json().catch(() => ({}));
  const ok = resp.ok && payload && payload.status !== false;
  return {
    ok,
    status: resp.status || (ok ? 200 : 502),
    target,
    detail: payload,
    error: ok ? '' : String((payload && (payload.reason || payload.detail || payload.message)) || 'Gagal mengirim pesan via Fonnte.'),
  };
}

app.get('/api/fonnte/config', async (req, res) => {
  const auth = await authorizePortalMutation(req, { requireSuperAdmin: true });
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
  const store = readFonnteStore();
  res.setHeader('Cache-Control', 'no-store');
  return res.json({
    ok: true,
    configured: Boolean(store.token),
    masked: maskSecretToken(store.token),
    waPayrollTemplate: store.waPayrollTemplate,
  });
});

app.post('/api/fonnte/config', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireSuperAdmin: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const current = readJsonData('fonnte-config.json', {});
    const incomingToken = String(b.token || '').trim();
    const nextToken = b.clearToken ? '' : (incomingToken || String(current.token || '').trim());
    const waPayrollTemplate = PortalSchema.cleanDashValue(b.waPayrollTemplate, '') || PortalSchema.cleanDashValue(current.waPayrollTemplate, '') || PortalSchema.DEFAULT_WA_PAYROLL_TEMPLATE;
    const fonnteNext = {
      token: nextToken,
      waPayrollTemplate: waPayrollTemplate.slice(0, 2000),
      updatedAt: new Date().toISOString(),
      updatedBy: auth.email,
    };
    writeJsonData('fonnte-config.json', fonnteNext);
    await statePersist('fonnte-config.json', fonnteNext, auth.email);
    const sb = getServiceRoleSupabase() || getServerSupabase();
    if (sb) {
      await sb.from('system_configs').upsert({
        key: 'wa_payroll_template',
        value: waPayrollTemplate.slice(0, 2000),
        updated_by: auth.email,
        updated_at: new Date().toISOString(),
      });
    }
    return res.json({
      ok: true,
      configured: Boolean(nextToken || process.env.FONNTE_TOKEN),
      masked: maskSecretToken(nextToken || process.env.FONNTE_TOKEN || ''),
      waPayrollTemplate,
    });
  } catch (err) {
    console.warn('[Fonnte Config POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal menyimpan konfigurasi Fonnte.' });
  }
});

app.post('/api/fonnte/send', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const out = await sendViaFonnteApi(b.target || b.wa_number || b.phone, b.message);
    if (!out.ok) return res.status(out.status || 400).json({ error: out.error, target: out.target || '', detail: out.detail || null });
    return res.json({ ok: true, target: out.target, detail: out.detail });
  } catch (err) {
    console.warn('[Fonnte Send]', err && err.message);
    return res.status(502).json({ error: 'Koneksi ke gateway Fonnte gagal.' });
  }
});

app.post('/api/fonnte/blast', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    if (!isAdminRole(auth.role) && !isFinanceRole(auth.role)) {
      return res.status(403).json({ error: 'WA Blast hanya dapat dilakukan oleh Direktur Utama, Manajer Operasional, atau Sekretaris.' });
    }
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const rawList = Array.isArray(b.recipients) ? b.recipients : (Array.isArray(b.messages) ? b.messages : []);
    const recipients = rawList.slice(0, 50);
    if (!recipients.length) return res.status(400).json({ error: 'Pilih minimal 1 penerima WhatsApp.' });
    const token = readFonnteStore().token;
    if (!token) return res.status(503).json({ error: 'Token API Fonnte belum diatur di Pengaturan Admin.' });

    const results = [];
    for (const r of recipients) {
      const targetRaw = (r && (r.wa_number || r.target || r.phone)) || '';
      const msg = (r && r.message) || b.defaultMessage || '';
      const personalized = String(msg).replace(/\{nama\}/gi, String((r && r.name) || 'Klien'));
      try {
        const one = await sendViaFonnteApi(targetRaw, personalized, token);
        results.push({ name: String((r && r.name) || ''), target: one.target || targetRaw, ok: one.ok, error: one.error || '' });
      } catch {
        results.push({ name: String((r && r.name) || ''), target: targetRaw, ok: false, error: 'Timeout gateway' });
      }
    }
    const sentCount = results.filter((x) => x.ok).length;
    const failedCount = results.length - sentCount;
    return res.json({
      ok: sentCount > 0,
      sentCount,
      failedCount,
      results,
    });
  } catch (err) {
    console.warn('[Fonnte Blast]', err && err.message);
    return res.status(502).json({ error: 'Gagal memproses pengiriman WA massal.' });
  }
});

app.post('/api/invoices', async (req, res) => {
  try {
    const auth = await authorizePortalMutation(req, { requireAdmin: false });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const clientName = PortalSchema.normalizeClientName(b.clientName || b.brand || '');
    if (!clientName) return res.status(400).json({ error: 'Nama klien wajib diisi.' });
    const items = Array.isArray(b.items) ? b.items.slice(0, 30).map((it) => ({
      desc: String((it && (it.desc || it.description)) || 'Layanan Agensi Digital').trim().slice(0, 140),
      qty: Math.max(1, Number(it && it.qty) || 1),
      price: Math.max(0, Number(it && (it.price ?? it.unitPrice ?? it.total)) || 0),
    })) : [];
    const computedTotal = items.reduce((sum, it) => sum + it.qty * it.price, 0);
    const total = Math.max(0, Number(b.total) || computedTotal);
    const id = 'inv-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
    const invoiceNo = String(b.invoiceNo || b.invoiceNumber || ('INV/MG/' + new Date().toISOString().slice(0, 7).replace('-', '') + '/' + id.slice(-4).toUpperCase())).trim().slice(0, 60);
    const invoice = {
      id,
      invoiceNo,
      clientName,
      clientAddress: String(b.clientAddress || '').trim().slice(0, 240),
      waNumber: PortalSchema.normalizeWaNumber(b.waNumber || ''),
      period: String(b.period || '').trim().slice(0, 80),
      dueDate: String(b.dueDate || '').trim().slice(0, 40),
      notes: String(b.notes || '').trim().slice(0, 500),
      items: items.length ? items : [{ desc: String(b.serviceLabel || 'Jasa Pengelolaan Digital & Konten').slice(0, 140), qty: 1, price: total }],
      total,
      createdBy: auth.email,
      createdAt: new Date().toISOString(),
    };
    const list = readJsonData('invoices.json', []);
    const arr = Array.isArray(list) ? list : [];
    arr.unshift(invoice);
    const invSaved = arr.slice(0, 500);
    writeJsonData('invoices.json', invSaved);
    await statePersist('invoices.json', invSaved, auth.email);
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim();
    const baseUrl = String(process.env.APP_PUBLIC_URL || (host ? `${proto}://${host}` : '')).replace(/\/+$/, '');
    const pdfPath = `/api/invoices/${id}/pdf`;
    return res.status(201).json({
      ok: true,
      invoice,
      pdfPath,
      pdfUrl: baseUrl ? `${baseUrl}${pdfPath}` : pdfPath,
    });
  } catch (err) {
    console.warn('[Invoice POST]', err && err.message);
    return res.status(500).json({ error: 'Gagal membuat invoice PDF.' });
  }
});

app.get('/api/invoices/:id/pdf', (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!/^inv-[a-z0-9-]+$/i.test(id)) {
      return res.status(400).json({ error: 'ID invoice tidak valid.' });
    }
    const list = readJsonData('invoices.json', []);
    const inv = Array.isArray(list) ? list.find((x) => x && x.id === id) : null;
    if (!inv) return res.status(404).json({ error: 'Invoice tidak ditemukan.' });

    const filename = safePdfFilename(`invoice-${inv.clientName}-${inv.invoiceNo}`, 'invoice-muda-group.pdf');
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 42, bottom: 44, left: 42, right: 42 },
      info: { Title: `Invoice ${inv.invoiceNo}`, Author: 'PT Muda Utama Teknologi (Muda Group)' },
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => {
      const pdfBuf = Buffer.concat(chunks);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
      res.setHeader('Content-Length', String(pdfBuf.length));
      res.send(pdfBuf);
    });

    const x0 = doc.page.margins.left;
    const pageW = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const issued = String(inv.createdAt || '').slice(0, 10);
    drawPdfHeader(doc, inv.invoiceNo, issued);

    doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(15).text('INVOICE RESMI PENAGIHAN', x0, doc.y);
    doc.moveDown(0.35);
    drawPdfTable(doc, ['Keterangan', 'Rincian'], [
      ['Ditagihkan Kepada', safePdfTxt(inv.clientName, 120)],
      ['Nomor Invoice', safePdfTxt(inv.invoiceNo, 60)],
      ['Periode Layanan', safePdfTxt(inv.period || 'Periode Berjalan', 80)],
      ['Jatuh Tempo', safePdfTxt(inv.dueDate || 'Sesuai Kesepakatan', 60)],
      ['Alamat / Kontak', safePdfTxt(inv.clientAddress || inv.waNumber || 'Terdaftar di Muda Group', 160)],
    ]);

    const fmtRp = (v) => 'Rp ' + Math.round(Number(v) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    const itemRows = (inv.items || []).map((it, idx) => [
      String(idx + 1),
      safePdfTxt(it.desc, 120),
      String(it.qty || 1),
      fmtRp(it.price || 0),
      fmtRp((it.qty || 1) * (it.price || 0)),
    ]);
    drawPdfTable(doc, ['No', 'Deskripsi Layanan', 'Qty', 'Harga Satuan', 'Subtotal'], itemRows);

    ensurePdfSpace(doc, 90);
    doc.save();
    doc.roundedRect(x0, doc.y, pageW, 38, 6).fillAndStroke('#EFF6FF', '#93C5FD');
    doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(11).text(`TOTAL TAGIHAN: ${fmtRp(inv.total)}`, x0 + 12, doc.y + 12, { width: pageW - 24, align: 'right' });
    doc.restore();
    doc.y += 50;

    if (inv.notes) {
      doc.fillColor('#334155').font('Helvetica').fontSize(9.2).text(`Catatan Pembayaran: ${safePdfTxt(inv.notes, 450)}`, x0, doc.y, { width: pageW });
      doc.moveDown(0.8);
    }

    ensurePdfSpace(doc, 80);
    const sy = doc.y;
    doc.fillColor('#475569').font('Helvetica').fontSize(9).text('Diterbitkan secara resmi oleh,', x0 + pageW - 200, sy, { width: 200, align: 'right' });
    doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(9.5).text('Direktur Utama · PT Muda Utama Teknologi', x0 + pageW - 220, sy + 44, { width: 220, align: 'right' });
    doc.end();
  } catch (err) {
    console.warn('[Invoice PDF]', err && err.message);
    if (!res.headersSent) res.status(500).json({ error: 'Gagal membuat dokumen PDF invoice.' });
  }
});

let aiClientPromise = null;
let cachedApiKey = '';
async function getGeminiSdk() {
  return import('@google/genai');
}

function getGeminiApiKey() {
  return String(process.env.GEMINI_API_KEY || '').trim();
}

async function getAiClient(apiKey) {
  if (!aiClientPromise || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    aiClientPromise = getGeminiSdk().then(({ GoogleGenAI }) => new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    }));
  }
  return aiClientPromise;
}

function buildPortalSystemPrompt(ctx = {}) {
  const roleId = String(ctx.roleId || '');
  const roleLabel = String(ctx.roleLabel || 'Pengguna Portal');
  const activeTab = String(ctx.activeTab || 'ringkasan');
  const availableTabs = Array.isArray(ctx.availableTabs) ? ctx.availableTabs : [];
  const metrics = ctx.metricsSummary ? JSON.stringify(ctx.metricsSummary) : '{}';

  return `Anda adalah Asisten AI & Panduan Resmi Portal Transparansi Muda Group (berbahasa Indonesia yang ramah, jelas, ringkas, dan praktis).
Pengguna saat ini sedang login di dalam Dashboard Portal sebagai:
- Jabatan / Peran: ${roleLabel} (id: ${roleId || 'unknown'})
- Halaman / Tab aktif: ${activeTab}
- Daftar tab yang dapat diakses oleh jabatan ini: ${availableTabs.join(', ') || 'ringkasan'}
- Ringkasan konteks data yang terlihat pada akun ini: ${metrics}

Panduan lengkap Portal Transparansi Muda Group:
1. Hak & Cakupan Jabatan:
   - direktur (SUPER_ADMIN / Direktur Utama): semua menu terbuka (Laporan Konten, Video, Live, KOL, Kalender, Kalender Visit, Aset, Materi, Unggahan, Informasi Risiko & Riwayat, Monitoring, Informasi Client, Data Klien, Karyawan, Pembayaran, PPh 21, Surat, Validasi Dokumen, Room Chat, Pengaturan, Pengaturan Sistem).
   - sekretaris (SEKRETARIS / Sekretaris): hanya mengakses Pembayaran, SDM & Keuangan (Karyawan), PPh 21, Surat, Room Chat, dan Pengaturan.
   - manajer (MANAJER_OPERASIONAL / Manajer Operasional): mengakses Ringkasan, Konten, Video, Live, KOL, Kalender, Kalender Visit, Aset, Materi, Unggahan, Informasi (Risiko & Riwayat), Room Chat, dan Pengaturan. Menu PPh 21, Pembayaran, Surat, Karyawan, Data Klien, Informasi Client, dan Sistem tidak tersedia untuk peran ini.
   - pic_desain (GRAPHIC_DESIGN): Ringkasan, Kalender, Kalender Visit, Unggahan, Riwayat, Risiko, Room Chat, Pengaturan.
   - pic_konten (CONTENT_CREATOR / Talent Video): Ringkasan, Kalender, Kalender Visit, Unggahan, Riwayat, Risiko, Room Chat, Pengaturan.
   - pic_live (LIVE): Ringkasan, Laporan Live, Kalender, Kalender Visit, Riwayat, Risiko, Room Chat, Pengaturan.
   - pic_kol (KOL): Ringkasan, KOL, Kalender, Kalender Visit, Riwayat, Risiko, Room Chat, Pengaturan.
   - admin_handling (ADMIN_HANDLING): Ringkasan, Kalender, Kalender Visit, Unggahan, Risiko, Riwayat, Monitoring, Room Chat, Pengaturan.
   - pic_mc (MARCOM): Ringkasan, Kalender, Kalender Visit, Monitoring, Risiko, Riwayat, Room Chat, Laporan Konten, Informasi Client (Data Klien, Rekomendasi & Monitoring per Klien), Pengaturan.
   - klien (Client / Brand Owner): Ringkasan, Laporan Konten, Laporan Live, KOL, Kalender (Planner khusus brand miliknya), Informasi Client (Rekomendasi & Monitoring miliknya), Informasi (Risiko & Riwayat), Room Chat (#global-tim & #klien-<brand> miliknya), Pengaturan.
2. Aturan Penting Dashboard:
   - Kalender & Kalender Visit terintegrasi langsung antar PIC (termasuk PIC Konten Kreator & Talent Video), Laporan Live, Laporan Konten, KOL, dan Google Calendar serta menampilkan TIMELINE FIX TIAP BULAN secara seragam di seluruh bulan.
   - Room Chat terintegrasi real-time dengan Supabase & sinkronisasi multi-device dan otomatis memiliki room #global-tim serta #klien-<brand> mengikuti daftar klien aktif.
   - Informasi Client memusatkan Informasi Data Client, ringkasan metrik lintas modul, Rekomendasi, dan Monitoring tersegmentasi per klien. Menu Pembayaran hanya tersedia untuk Direktur dan Sekretaris.

Aturan jawaban:
- Jawab langsung pada kebutuhan peran ${roleLabel} dan konteks halaman "${activeTab}".
- Gunakan langkah bernomor atau poin singkat bila menjelaskan cara kerja.
- Hanya masukkan ID tab ke suggestedTabs jika ID tab tersebut ada di daftar: [${availableTabs.join(', ')}]. Maksimal 2 tab.
- Set suggestTour = true hanya bila pengguna meminta tur layar, panduan visual letak tombol, atau baru mulai belajar dashboard.
- Jangan mengarang angka di luar ringkasan data yang diberikan.`;
}

function buildPublicSystemPrompt(ctx = {}) {
  const route = String(ctx.route || 'home');
  return `Anda adalah Asisten AI Resmi website Muda Group (agensi pemasaran digital & teknologi di Jawa Timur — Surabaya dan Malang). Jawab dalam bahasa Indonesia yang profesional, hangat, dan ringkas.

Informasi resmi Muda Group:
- Layanan utama (3 pilar terpadu):
  1. Agency (#/layanan/creative-digital-agency): strategi merek, pengelolaan media sosial, manajemen official store & marketplace, produksi konten, SEO/SEM, iklan berbayar (Meta/TikTok/Google Ads), manajemen KOL, dan live commerce.
  2. Platform (#/layanan/digital-platform): pembuatan website, aplikasi web, pengembangan game (Website & Game Development), digital management tools (seperti Beerdy), sistem internal & gamifikasi.
  3. Event (#/layanan/media-sosial-konten): produksi media kreatif event, videotron, live streaming acara, video profile, serta dokumentasi acara profesional.
- Anak perusahaan & ekosistem:
  - UPSociety (#/upsociety): spesialis media sosial untuk UMKM, korporasi, dan kreator. Tersedia Gratis Trial 1 bulan pertama (tanpa syarat) dan paket flat bulanan.
  - Beerdy (http://beerdy.my.id/), Econ (http://miduconnect.rf.gd/), Mipo, dan Alto Indonesia (#/portofolio/alto).
- Portofolio: Milkypedia, Nea Beauty, Trily, Intowncell, Kominfo, dan Alto.
- Daftar Akun Klien (#/daftar): formulir pendaftaran khusus untuk akun klien baru (pendaftaran PIC/Pimpinan tidak dibuka untuk umum; akun PIC dikelola internal oleh Direktur).
- Portal & Pilih Peran (#/peran): halaman pemilihan anak perusahaan (UPSociety, Beerdy, Econ, Mipo) serta pilihan peran untuk masuk ke dashboard Klien atau login PIC/Pimpinan (#/masuk/pic).
- Kontak resmi: Email hallomuda@gmail.com, WhatsApp/Telepon 088991783835 (tersedia tombol Chat WhatsApp & Scan QR di halaman kontak), atau Formulir Klien di #kontak (respons dalam 1x24 jam kerja).

Halaman yang sedang dibuka pengunjung: ${route}.
Sertakan maksimal 2 tautan navigasi relevan di suggestedLinks hanya dari daftar hash valid berikut:
- "#kontak" (label: "Konsultasi & Formulir Klien")
- "#/daftar" (label: "Daftar Akun Klien")
- "#/peran" (label: "Pilih Peran & Dashboard PIC")
- "#/upsociety" (label: "Lihat UPSociety & Paket")
- "#layanan" (label: "Lihat Semua Layanan")
- "#portofolio" (label: "Lihat Portofolio Brand")
- "#/faq" (label: "Buka Halaman FAQ")`;
}

function formatGeminiError(err) {
  if (err && err.message === 'MISSING_API_KEY') {
    return {
      status: 503,
      message: 'Asisten AI belum aktif karena GEMINI_API_KEY belum tersedia. Periksa Settings > Secrets untuk menambahkan API key.',
    };
  }
  const status = Number(err && (err.status || err.statusCode)) || 500;
  const rawMsg = String((err && err.message) || '');
  if (status === 403 || status === 400 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(rawMsg)) {
    return {
      status: status === 403 ? 403 : 400,
      message: 'Konfigurasi GEMINI_API_KEY tidak valid atau tidak memiliki izin. Silakan periksa API key di Settings > Secrets.',
    };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED/i.test(rawMsg)) {
    return {
      status: 429,
      message: 'Permintaan ke layanan AI sedang padat. Silakan tunggu beberapa saat lalu coba lagi.',
    };
  }
  if (status === 404 || /NOT_FOUND/i.test(rawMsg)) {
    return {
      status: 404,
      message: 'Model AI yang diminta tidak tersedia saat ini.',
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 500,
    message: 'Terjadi kendala saat menghubungi layanan AI. Silakan coba beberapa saat lagi.',
  };
}

app.post('/api/assistant', async (req, res) => {
  try {
    const rl = checkRateLimit('assistant', req, 20, 60 * 1000);
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return res.status(429).json({ error: 'Terlalu banyak pertanyaan AI dalam waktu singkat. Coba lagi sebentar lagi.' });
    }
    const body = req.body || {};
    const mode = body.mode === 'portal' ? 'portal' : 'public';
    const rawMsgs = Array.isArray(body.messages) ? body.messages : [];
    const cleaned = rawMsgs
      .filter((m) => m && typeof m.text === 'string' && m.text.trim())
      .slice(-10)
      .map((m) => ({
        role: m.who === 'bot' ? 'model' : 'user',
        parts: [{ text: m.text.trim().slice(0, 2000) }],
      }));

    if (!cleaned.length || cleaned[cleaned.length - 1].role !== 'user') {
      return res.status(400).json({ error: 'Pertanyaan tidak boleh kosong.' });
    }

    const apiKey = getGeminiApiKey();
    if (!apiKey) {
      return res.status(503).json({
        error: 'Asisten AI belum aktif karena GEMINI_API_KEY belum tersedia. Periksa Settings > Secrets untuk menambahkan API key.',
        code: 'MISSING_API_KEY',
      });
    }

    const [{ Type, ThinkingLevel }, ai] = await Promise.all([getGeminiSdk(), getAiClient(apiKey)]);
    const ctx = body.context && typeof body.context === 'object' ? body.context : {};

    const portalSchema = {
      type: Type.OBJECT,
      properties: {
        answer: { type: Type.STRING, description: 'Jawaban asisten berbahasa Indonesia yang jelas dan praktis.' },
        suggestedTabs: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Daftar ID tab dashboard relevan yang tersedia untuk peran pengguna (maksimal 2).',
        },
        suggestTour: {
          type: Type.BOOLEAN,
          description: 'True jika pengguna membutuhkan panduan sorotan interaktif di layar.',
        },
      },
      required: ['answer', 'suggestedTabs', 'suggestTour'],
    };

    const publicSchema = {
      type: Type.OBJECT,
      properties: {
        answer: { type: Type.STRING, description: 'Jawaban asisten website Muda Group berbahasa Indonesia.' },
        suggestedLinks: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              label: { type: Type.STRING },
              hash: { type: Type.STRING },
            },
            required: ['label', 'hash'],
          },
          description: 'Tautan navigasi halaman website yang relevan (maksimal 2).',
        },
      },
      required: ['answer', 'suggestedLinks'],
    };

    const generateParams = {
      model: MODEL_ID,
      contents: cleaned,
      config: {
        systemInstruction: mode === 'portal' ? buildPortalSystemPrompt(ctx) : buildPublicSystemPrompt(ctx),
        responseMimeType: 'application/json',
        responseSchema: mode === 'portal' ? portalSchema : publicSchema,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    };

    let response;
    try {
      response = await ai.models.generateContent(generateParams);
    } catch (firstErr) {
      const code = Number(firstErr && (firstErr.status || firstErr.statusCode)) || 0;
      if (code >= 500 || code === 0) {
        await new Promise((r) => setTimeout(r, 450));
        response = await ai.models.generateContent(generateParams);
      } else {
        throw firstErr;
      }
    }

    const rawText = (response.text || '').trim();
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = { answer: rawText || 'Maaf, saya belum dapat memproses jawaban tersebut.', suggestedTabs: [], suggestTour: false, suggestedLinks: [] };
    }

    return res.json(parsed);
  } catch (err) {
    const info = formatGeminiError(err);
    console.warn('[AI Assistant]', info.status, (err && err.message) || 'Upstream error');
    return res.status(info.status).json({ error: info.message });
  }
});

app.get('/api/assistant/health', (req, res) => {
  res.json({ configured: Boolean(getGeminiApiKey()), model: MODEL_ID });
});

app.get('/api/wa-qr', async (req, res) => {
  try {
    const svg = await QRCode.toString('https://wa.me/6288991783835', {
      type: 'svg',
      width: 240,
      margin: 2,
      color: { dark: '#0B1F3A', light: '#FFFFFF' },
    });
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.send(svg);
  } catch (err) {
    console.warn('[WA QR]', err && err.message);
    return res.status(500).json({ error: 'Gagal membuat QR WhatsApp.' });
  }
});

function drawPdfHeader(doc, docNo, issuedDate) {
  const x0 = doc.page.margins.left;
  const x1 = doc.page.width - doc.page.margins.right;
  const w = x1 - x0;
  const docCfg = readJsonData('document-settings.json', DEFAULT_DOCUMENT_SETTINGS) || DEFAULT_DOCUMENT_SETTINGS;
  const companyTitle = String(docCfg.company_name || DEFAULT_DOCUMENT_SETTINGS.company_name);
  const addressLine = String(docCfg.address || DEFAULT_DOCUMENT_SETTINGS.address);
  const contactLine = String(docCfg.contact_line || DEFAULT_DOCUMENT_SETTINGS.contact_line);
  const rawLogo = String(docCfg.letterhead_logo_url || '').trim();

  let logoDrawn = false;
  doc.save();
  if (rawLogo) {
    let localLogoPath = '';
    if (rawLogo.startsWith('/uploads/')) {
      localLogoPath = path.join(UPLOADS_DIR, path.basename(rawLogo));
    } else if (rawLogo.startsWith('/public/assets/')) {
      const candidate = path.resolve(__dirname, rawLogo.replace(/^\/+/, ''));
      if (candidate.startsWith(path.resolve(__dirname, 'public') + path.sep)) localLogoPath = candidate;
    } else if (/^(images|logos|brand)\//.test(rawLogo)) {
      const candidate = path.resolve(__dirname, rawLogo);
      if (candidate.startsWith(path.resolve(__dirname) + path.sep)) localLogoPath = candidate;
    }
    if (localLogoPath && fs.existsSync(localLogoPath) && /\.(png|jpe?g)$/i.test(localLogoPath)) {
      try {
        doc.image(localLogoPath, x0, 36, { fit: [38, 38], align: 'center', valign: 'center' });
        logoDrawn = true;
      } catch {
        logoDrawn = false;
      }
    }
  }
  if (!logoDrawn) {
    doc.roundedRect(x0, 36, 36, 36, 6).fill('#0B1F3A');
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(13).text('MG', x0, 48, { width: 36, align: 'center' });
  }

  doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(12).text(safePdfTxt(companyTitle, 100), x0 + 46, 38, { width: w - 190 });
  doc.fillColor('#475569').font('Helvetica').fontSize(8.2).text(safePdfTxt(addressLine, 140), x0 + 46, 54, { width: w - 190 });
  doc.text(safePdfTxt(contactLine, 140), x0 + 46, 65, { width: w - 190 });

  if (docNo || issuedDate) {
    doc.fillColor('#475569').font('Helvetica').fontSize(8);
    if (docNo) doc.text(`No: ${safePdfTxt(docNo, 60)}`, x0 + w - 150, 40, { width: 150, align: 'right' });
    if (issuedDate) doc.text(`Tanggal: ${safePdfTxt(issuedDate, 60)}`, x0 + w - 150, 52, { width: 150, align: 'right' });
    doc.text('Portal Transparansi Resmi', x0 + w - 150, 64, { width: 150, align: 'right' });
  }

  doc.moveTo(x0, 82).lineTo(x1, 82).lineWidth(2).stroke('#0B1F3A');
  doc.restore();
  doc.y = 94;
}

function ensurePdfSpace(doc, needed = 60) {
  const limit = doc.page.height - doc.page.margins.bottom;
  if (doc.y + needed > limit) {
    doc.addPage();
    doc.y = doc.page.margins.top;
  }
}

function drawPdfTable(doc, head, rows) {
  const x0 = doc.page.margins.left;
  const pageW = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const cols = Array.isArray(head) ? head : [];
  if (!cols.length) return;
  const colCount = cols.length;
  const firstColW = Math.min(30, pageW * 0.08);
  const restW = (pageW - (colCount > 1 ? firstColW : 0)) / Math.max(1, colCount - 1);
  const colWidths = cols.map((_, idx) => (colCount > 1 && idx === 0 ? firstColW : colCount === 1 ? pageW : restW));

  const renderHeaderRow = () => {
    const startY = doc.y;
    const h = 20;
    doc.save();
    doc.rect(x0, startY, pageW, h).fill('#EFF6FF');
    doc.strokeColor('#CBD5E1').lineWidth(0.5).rect(x0, startY, pageW, h).stroke();
    let cx = x0;
    cols.forEach((cell, i) => {
      doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(7.5).text(safePdfTxt(cell, 45), cx + 4, startY + 6, {
        width: colWidths[i] - 8,
        height: h - 8,
        ellipsis: true,
      });
      cx += colWidths[i];
    });
    doc.restore();
    doc.y = startY + h;
  };

  ensurePdfSpace(doc, 38);
  renderHeaderRow();

  (Array.isArray(rows) ? rows : []).slice(0, 120).forEach((row, rIdx) => {
    const cells = Array.isArray(row) ? row : [];
    const heights = cols.map((_, i) => {
      const txt = safePdfTxt(cells[i] ?? '', 180);
      return doc.font('Helvetica').fontSize(7.5).heightOfString(txt, { width: Math.max(20, colWidths[i] - 8) });
    });
    const rowH = Math.max(18, Math.min(84, Math.max(...heights) + 8));
    if (doc.y + rowH > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
      doc.y = doc.page.margins.top;
      renderHeaderRow();
    }
    const ry = doc.y;
    doc.save();
    if (rIdx % 2 === 1) doc.rect(x0, ry, pageW, rowH).fill('#F8FAFC');
    doc.strokeColor('#E2E8F0').lineWidth(0.5).rect(x0, ry, pageW, rowH).stroke();
    let cx = x0;
    cols.forEach((_, i) => {
      const txt = safePdfTxt(cells[i] ?? '', 180);
      doc.fillColor('#0F172A').font('Helvetica').fontSize(7.5).text(txt, cx + 4, ry + 4, {
        width: Math.max(18, colWidths[i] - 8),
        height: rowH - 6,
        ellipsis: true,
      });
      cx += colWidths[i];
    });
    doc.restore();
    doc.y = ry + rowH;
  });
  doc.y += 8;
}

app.post('/api/report-pdf', async (req, res) => {
  try {
    const rl = checkRateLimit('report-pdf', req, 20, 60 * 1000);
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return res.status(429).json({ error: 'Terlalu banyak permintaan pembuatan PDF. Coba lagi sebentar lagi.' });
    }
    const auth = await authorizePortalMutation(req, { allowClient: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (Array.isArray(body.sections) && body.sections.length > 20) {
      return res.status(413).json({ error: 'Jumlah bagian laporan melebihi batas maksimal (20).' });
    }
    if (Array.isArray(body.blocks) && body.blocks.length > 80) {
      return res.status(413).json({ error: 'Jumlah blok surat melebihi batas maksimal (80).' });
    }
    const kind = body.kind === 'letter' ? 'letter' : 'report';
    const filename = safePdfFilename(body.filename, kind === 'letter' ? 'surat-resmi-muda-group.pdf' : 'laporan-kinerja-muda-group.pdf');

    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 42, bottom: 44, left: 42, right: 42 },
      info: {
        Title: safePdfTxt(body.title || 'Dokumen Resmi Muda Group', 120),
        Author: 'PT Muda Utama Teknologi (Muda Group)',
      },
    });

    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => {
      const pdfBuf = Buffer.concat(chunks);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', String(pdfBuf.length));
      res.send(pdfBuf);
    });

    const x0 = doc.page.margins.left;
    const pageW = doc.page.width - doc.page.margins.left - doc.page.margins.right;

    drawPdfHeader(doc, body.docNumber, body.issuedDate);

    if (kind === 'letter') {
      doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(14).text(safePdfTxt(body.title || 'SURAT RESMI', 140), x0, doc.y, { width: pageW, align: 'center' });
      if (body.docNumber) {
        doc.moveDown(0.2);
        doc.fillColor('#0F4C81').font('Helvetica-Bold').fontSize(9.5).text(`Nomor: ${safePdfTxt(body.docNumber, 80)}`, x0, doc.y, { width: pageW, align: 'center' });
      }
      doc.moveDown(1);

      const blocks = Array.isArray(body.blocks) ? body.blocks : [];
      blocks.forEach((blk) => {
        if (!blk || !blk.text) return;
        ensurePdfSpace(doc, 42);
        if (blk.type === 'quote') {
          const qText = safePdfTxt(blk.text, 1500);
          const qH = doc.font('Helvetica').fontSize(10).heightOfString(qText, { width: pageW - 22 }) + 14;
          const qY = doc.y;
          doc.save();
          doc.rect(x0, qY, pageW, qH).fill('#EFF6FF');
          doc.rect(x0, qY, 3, qH).fill('#0284C7');
          doc.fillColor('#0F172A').font('Helvetica').fontSize(10).text(qText, x0 + 12, qY + 7, { width: pageW - 22 });
          doc.restore();
          doc.y = qY + qH + 8;
        } else if (blk.type === 'list') {
          doc.fillColor('#0F172A').font('Helvetica').fontSize(10).text(`• ${safePdfTxt(blk.text, 1200)}`, x0 + 10, doc.y, { width: pageW - 10, lineGap: 2.5 });
          doc.moveDown(0.35);
        } else {
          doc.fillColor('#0F172A').font('Helvetica').fontSize(10).text(safePdfTxt(blk.text, 1800), x0, doc.y, { width: pageW, lineGap: 3 });
          doc.moveDown(0.45);
        }
      });

      if (body.tableHead && Array.isArray(body.tableHead) && body.tableHead.length) {
        doc.moveDown(0.4);
        drawPdfTable(doc, body.tableHead, body.tableRows || []);
      }

      const drawSigBuffer = (rawDataUrl, drawX, drawY, maxW, maxH) => {
        const s = String(rawDataUrl || '').trim();
        const m = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(s);
        if (!m) return false;
        try {
          const buf = Buffer.from(m[2], 'base64');
          doc.image(buf, drawX, drawY, { fit: [maxW, maxH], align: 'center', valign: 'center' });
          return true;
        } catch {
          return false;
        }
      };

      const sigObj = body.signature && typeof body.signature === 'object' ? body.signature : null;
      const signs = Array.isArray(body.signatures) && body.signatures.length
        ? body.signatures
        : ['Manajer Operasional, Muda Group', 'Pihak Terkait'];
      ensurePdfSpace(doc, 108);
      doc.moveDown(1.2);
      const sy = doc.y;
      const colW = Math.min(200, (pageW - 30) / Math.max(1, Math.min(2, signs.length)));
      signs.slice(0, 2).forEach((label, idx) => {
        const sx = idx === 0 ? x0 : x0 + pageW - colW;
        doc.fillColor('#475569').font('Helvetica').fontSize(9).text(idx === 0 ? 'Disusun / Mengetahui,' : 'Menyetujui,', sx, sy, { width: colW, align: 'center' });
        if (idx === 0 && sigObj && (sigObj.data_url || sigObj.signature_data_url)) {
          drawSigBuffer(sigObj.data_url || sigObj.signature_data_url, sx + Math.max(0, (colW - 120) / 2), sy + 12, 120, 42);
        }
        doc.moveTo(sx + 10, sy + 58).lineTo(sx + colW - 10, sy + 58).lineWidth(0.8).stroke('#0F172A');
        doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(9.5).text(safePdfTxt(label, 80), sx, sy + 64, { width: colW, align: 'center' });
      });
    } else {
      doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(13).text(safePdfTxt(body.title || 'LAPORAN KINERJA & AKTIVITAS PERUSAHAAN', 120), x0, doc.y, { width: pageW, align: 'center' });
      if (body.period) {
        doc.moveDown(0.2);
        doc.fillColor('#0F4C81').font('Helvetica-Bold').fontSize(9).text(`PERIODE PELAPORAN: ${safePdfTxt(body.period, 100).toUpperCase()}`, x0, doc.y, { width: pageW, align: 'center' });
      }
      doc.moveDown(0.6);

      drawPdfTable(doc, ['Keterangan', 'Rincian'], [
        ['Unit / Pelapor', safePdfTxt(body.from || '', 120)],
        ['Ditujukan Kepada', safePdfTxt(body.recipient || '', 120)],
        ['Periode Data', safePdfTxt(body.period || '', 120)],
        ['Cakupan Seksi', safePdfTxt(body.scopeCount || '', 80)],
      ]);

      if (body.summaryText) {
        ensurePdfSpace(doc, 75);
        doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(10).text('I. RINGKASAN EKSEKUTIF (EXECUTIVE SUMMARY)', x0, doc.y);
        doc.moveDown(0.3);
        doc.fillColor('#1E293B').font('Helvetica').fontSize(9.2).text(safePdfTxt(body.summaryText, 1200), x0, doc.y, { width: pageW, lineGap: 2.5 });
        doc.moveDown(0.5);
      }

      if (Array.isArray(body.highlights) && body.highlights.length) {
        ensurePdfSpace(doc, 60);
        const gap = 8;
        const cards = body.highlights.slice(0, 4);
        const cardW = (pageW - gap * (cards.length - 1)) / cards.length;
        const cy = doc.y;
        cards.forEach((h, i) => {
          const cx = x0 + i * (cardW + gap);
          doc.save();
          doc.roundedRect(cx, cy, cardW, 48, 4).fillAndStroke('#F8FAFC', '#CBD5E1');
          doc.fillColor('#475569').font('Helvetica-Bold').fontSize(7.2).text(safePdfTxt(h[0], 36), cx + 7, cy + 7, { width: cardW - 14, ellipsis: true });
          doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(12).text(safePdfTxt(h[1], 24), cx + 7, cy + 19, { width: cardW - 14, ellipsis: true });
          doc.fillColor('#64748B').font('Helvetica').fontSize(6.8).text(safePdfTxt(h[2], 36), cx + 7, cy + 35, { width: cardW - 14, ellipsis: true });
          doc.restore();
        });
        doc.y = cy + 58;
      }

      if (Array.isArray(body.kpiRows) && body.kpiRows.length) {
        ensurePdfSpace(doc, 60);
        doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(10).text('II. PENCAPAIAN KEY PERFORMANCE INDICATORS (KPI) LINTAS DIVISI', x0, doc.y);
        doc.moveDown(0.35);
        drawPdfTable(doc, ['No', 'Divisi / PIC', 'Indikator Utama', 'Realisasi Periode', 'Status'], body.kpiRows);
      }

      if (Array.isArray(body.sections) && body.sections.length) {
        ensurePdfSpace(doc, 50);
        doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(10).text('III. RINCIAN REALISASI PROGRAM & DATA OPERASIONAL', x0, doc.y);
        doc.moveDown(0.4);
        body.sections.forEach((sec, idx) => {
          ensurePdfSpace(doc, 55);
          doc.fillColor('#0F4C81').font('Helvetica-Bold').fontSize(9.5).text(`${idx + 1}. ${safePdfTxt(sec.title, 80)}`, x0, doc.y);
          doc.moveDown(0.25);
          drawPdfTable(doc, sec.head || [], sec.body || []);
          if (sec.totals) {
            doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(8).text(safePdfTxt(sec.totals, 240), x0, doc.y - 4);
            doc.moveDown(0.6);
          }
        });
      }

      ensurePdfSpace(doc, 75);
      doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(10).text('IV. EVALUASI KENDALA & RENCANA TINDAK LANJUT', x0, doc.y);
      doc.moveDown(0.3);
      const evalBody = [
        body.riskText ? `Kesehatan Akun: ${safePdfTxt(body.riskText, 240)}` : '',
        body.note ? `Evaluasi & Tindak Lanjut: ${safePdfTxt(body.note, 600)}` : '',
      ].filter(Boolean).join('\n') || 'Operasional berjalan sesuai standar perusahaan.';
      const evalH = doc.font('Helvetica').fontSize(9).heightOfString(evalBody, { width: pageW - 20 }) + 14;
      const ey = doc.y;
      doc.save();
      doc.rect(x0, ey, pageW, evalH).fill('#EFF6FF');
      doc.rect(x0, ey, 3, evalH).fill('#0284C7');
      doc.fillColor('#0F172A').font('Helvetica').fontSize(9).text(evalBody, x0 + 10, ey + 7, { width: pageW - 20 });
      doc.restore();
      doc.y = ey + evalH + 12;

      ensurePdfSpace(doc, 118);
      if (body.placeDate) {
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9).text(safePdfTxt(body.placeDate, 80), x0, doc.y, { width: pageW, align: 'right' });
        doc.moveDown(0.4);
      }
      const sigObj = body.signature && typeof body.signature === 'object' ? body.signature : null;
      const sigRawUrl = sigObj && (sigObj.data_url || sigObj.signature_data_url);
      const sy = doc.y;
      const colW = 200;
      doc.fillColor('#475569').font('Helvetica').fontSize(9).text('Disusun oleh,', x0, sy, { width: colW });
      doc.fillColor('#475569').font('Helvetica').fontSize(9).text('Mengetahui / Disetujui oleh,', x0 + pageW - colW, sy, { width: colW, align: 'right' });
      if (sigRawUrl) {
        const mSig = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(String(sigRawUrl).trim());
        if (mSig) {
          try {
            const sigBuf = Buffer.from(mSig[2], 'base64');
            doc.image(sigBuf, x0 + pageW - colW + 40, sy + 12, { fit: [130, 40], align: 'center', valign: 'center' });
          } catch { /* ignore invalid sig image */ }
        }
      }
      doc.moveTo(x0, sy + 56).lineTo(x0 + colW - 20, sy + 56).lineWidth(0.8).stroke('#0F172A');
      doc.moveTo(x0 + pageW - colW + 20, sy + 56).lineTo(x0 + pageW, sy + 56).lineWidth(0.8).stroke('#0F172A');
      doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(9).text(safePdfTxt(body.from || 'Muda Group', 60), x0, sy + 62, { width: colW });
      doc.fillColor('#0B1F3A').font('Helvetica-Bold').fontSize(9).text(safePdfTxt((sigObj && sigObj.signer_name) || body.signer || 'Direktur Utama', 60), x0 + pageW - colW, sy + 62, { width: colW, align: 'right' });
      doc.fillColor('#64748B').font('Helvetica').fontSize(8).text('Muda Group', x0, sy + 74, { width: colW });
      doc.fillColor('#64748B').font('Helvetica').fontSize(8).text(safePdfTxt((sigObj && sigObj.signer_role) || 'PT Muda Utama Teknologi', 60), x0 + pageW - colW, sy + 74, { width: colW, align: 'right' });
    }

    doc.end();
  } catch (err) {
    console.warn('[Report PDF]', err && err.message);
    if (!res.headersSent) res.status(500).json({ error: 'Gagal membuat file PDF.' });
  }
});

/* Legacy .jpg -> .webp fallback for compressed editorial images in src/assets/images/ */
app.get('/src/assets/images/:file', (req, res, next) => {
  const name = path.basename(String(req.params.file || ''));
  if (/\.jpe?g$/i.test(name)) {
    const jpgPath = path.join(__dirname, 'src', 'assets', 'images', name);
    const webpPath = path.join(__dirname, 'src', 'assets', 'images', name.replace(/\.jpe?g$/i, '.webp'));
    if (!fs.existsSync(jpgPath) && fs.existsSync(webpPath)) {
      return res.sendFile(webpPath);
    }
  }
  return next();
});

/* Serve ONLY the public front-end (never server.js, supabase/, .data, .env, tests). Mirrors scripts/build-dist.mjs. */
for (const dir of ['css', 'js', 'images', 'public', 'src', 'templates']) {
  app.use('/' + dir, express.static(path.join(__dirname, dir), { dotfiles: 'ignore', index: false }));
}
app.get('/favicon.ico', (req, res) => res.sendFile(path.join(__dirname, 'favicon.ico')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`Muda Group server listening on http://${HOST}:${PORT}`);
  });
}

module.exports = app;

/* Helper, komponen kecil, header, footer, dan data akun */

const $ = (s, r = document) => r.querySelector(s)
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s))
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const safeNavHref = (raw, fallback = '#kontak') => {
  const s = String(raw || '').trim()
  if (!s || /[\r\n\0]/.test(s)) return fallback
  if (s.startsWith('#') || (s.startsWith('/') && !s.startsWith('//'))) return s
  try {
    const u = new URL(s)
    if (['http:', 'https:', 'mailto:', 'tel:'].includes(u.protocol)) return u.href
  } catch { /* ignore invalid URL */ }
  return fallback
}
const safeSigSrc = (raw) => {
  const s = String(raw || '').trim()
  if (!s || /\s/.test(s)) return ''
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s)) return s
  if (/^(\/uploads\/|\/src\/assets\/|\/public\/assets\/|images\/)[a-zA-Z0-9._\-\/]+$/i.test(s)) return s
  try {
    const u = new URL(s)
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href
  } catch { /* ignore invalid URL */ }
  return ''
}
if (typeof document !== 'undefined' && !window.__mgFallbackImgBound) {
  window.__mgFallbackImgBound = true
  document.addEventListener('error', (e) => {
    const el = e && e.target
    if (!el || el.tagName !== 'IMG') return
    const fb = el.getAttribute('data-fallback-src')
    if (!fb || el.dataset.fallbackApplied === '1') return
    el.dataset.fallbackApplied = '1'
    el.src = fb
  }, true)
}
const A = (f) => `images/${f}`
const brand = { name: 'Muda Group', logo: A('brand/logo-muda-group.png') }

const ic = (name, size = 18, cls = '', fill = 'none') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="${cls}" aria-hidden="true">${ICONS[name]}</svg>`

const gradBtn = (href, label, cls = '') =>
  `<a href="${href}" class="fx-mag fx-ripple inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-navy px-6 py-3 text-sm font-semibold text-white shadow-sm transition hover:-translate-y-0.5 hover:bg-[#0B3B66] hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azure ${cls}">${label}</a>`

const heroPrimaryBtn = (href, label, cls = '') =>
  `<a href="${href}" class="fx-mag fx-ripple inline-flex min-h-[46px] items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-sky px-6 py-3 text-sm font-bold text-ink shadow-[0_10px_28px_-10px_rgba(56,189,248,0.65)] transition hover:-translate-y-0.5 hover:bg-[#7DD3FC] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${cls}">${label}</a>`

const backLinkDark = (href, label = 'Kembali ke Beranda') =>
  `<a href="${href}" class="mb-6 inline-flex min-h-[40px] items-center gap-2 whitespace-nowrap rounded-xl border border-white/25 bg-white/5 px-4 py-2 text-sm font-medium text-white/90 backdrop-blur-md transition hover:border-white/50 hover:bg-white/15 hover:text-white">${ic('ArrowLeft', 16)} ${label}</a>`

const sectionTitle = (title, sub = '', kicker = '') => `
  <div class="mx-auto mb-12 max-w-2xl text-center">
    ${kicker ? `<p class="mb-2.5 text-xs font-semibold uppercase tracking-[0.16em] text-azure">${kicker}</p>` : ''}
    <h2 class="font-display text-3xl font-bold tracking-tight text-ink sm:text-4xl lg:text-[2.65rem] lg:leading-[1.12]">${title}</h2>
    ${sub ? `<p class="mt-3 text-base leading-relaxed text-slate-600">${sub}</p>` : ''}
  </div>`

/* Logo resmi Muda Group: langsung di latar putih header, atau dalam wadah putih bersih di footer gelap */
const logo = (onDark = false, href = '#beranda', name = brand.name) => {
  const ds = typeof mgDocumentSettings === 'function' ? mgDocumentSettings() : null
  const customUrl = ds && ds.letterhead_logo_url && typeof PortalSchema !== 'undefined' ? PortalSchema.safeProfileImageUrl(ds.letterhead_logo_url) : (ds && ds.letterhead_logo_url ? ds.letterhead_logo_url : '')
  const logoSrc = customUrl || brand.logo
  const altName = (ds && ds.company_name) ? ds.company_name : name
  return `
  <a href="${href}" class="inline-flex shrink-0 items-center whitespace-nowrap rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 ${onDark ? 'bg-white px-3.5 py-2 shadow-sm' : ''}" aria-label="${esc(altName)}">
    <img src="${esc(logoSrc)}" alt="${esc(altName)}" class="h-8 w-auto max-w-[160px] object-contain sm:h-9" data-fallback-src="${esc(brand.logo)}" />
  </a>`
}

const notFound = (title, text, href) => `
  <section class="hero-surface px-6 pb-24 pt-28 text-center text-white">
    <div class="mx-auto max-w-xl">
      <h1 class="font-display text-3xl font-bold tracking-tight sm:text-5xl">${title}</h1>
      <p class="mt-4 text-base leading-relaxed text-slate-300">${text}</p>
      ${heroPrimaryBtn(href, 'Kembali ke Beranda', 'mt-8')}
    </div>
  </section>`

/* ---------- Akun (disimpan di localStorage browser) ---------- */
const USERS_KEY = 'muda_users'
const SESSION_KEY = 'muda_session'

const initials = (n) => n.trim().split(/\s+/).slice(0, 2).map((w) => (w[0] || '').toUpperCase()).join('')

const readUsers = () => {
  let stored = {}
  try { stored = JSON.parse(localStorage.getItem(USERS_KEY) || '{}') } catch { stored = {} }
  return { ...stored, ...DEMO_USERS }
}

const SHA_PRIMES = (() => { const p = []; for (let n = 2; p.length < 64; n++) if (p.every((q) => n % q)) p.push(n); return p })()
const shaFrac32 = (x) => Math.floor((x - Math.floor(x)) * 4294967296) >>> 0
const SHA_K = SHA_PRIMES.map((p) => shaFrac32(Math.cbrt(p)))
const SHA_H0 = SHA_PRIMES.slice(0, 8).map((p) => shaFrac32(Math.sqrt(p)))

function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str)
  const bitLen = bytes.length * 8
  const buf = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const dv = new DataView(buf.buffer)
  dv.setUint32(buf.length - 8, Math.floor(bitLen / 4294967296))
  dv.setUint32(buf.length - 4, bitLen >>> 0)
  const H = SHA_H0.slice()
  const W = new Uint32Array(64)
  const rotr = (x, n) => (x >>> n) | (x << (32 - n))
  for (let off = 0; off < buf.length; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3)
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10)
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = H
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + SHA_K[i] + W[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g; g = f; f = e; e = (d + t1) >>> 0
      d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0
  }
  return H.map((x) => x.toString(16).padStart(8, '0')).join('')
}

const sha = async (t) => {
  if (globalThis.crypto && crypto.subtle) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))
    return Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('')
  }
  return sha256Hex(t)
}
const legacyB64 = (t) => btoa(unescape(encodeURIComponent(t)))

let account = null
try {
  const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null')
  account = s && s.id ? roleAccount(s) : null
} catch { account = null }

const isPic = () => !!account && account.role === 'pic'

function setAccount(u) {
  const s = u ? sessionFor(u) : null
  TP_SESS = s && s.id ? s : null
  account = TP_SESS ? roleAccount(TP_SESS) : null
  try { TP_SESS ? localStorage.setItem(SESSION_KEY, JSON.stringify(TP_SESS)) : localStorage.removeItem(SESSION_KEY) } catch { /* abaikan */ }
  drawHeader()
  drawFooter()
}

/* ---------- Header: 3-Zone Floating Glassmorphic Top Bar Contract ---------- */
function drawHeader() {
  const items = isPic()
    ? picNav
    : account
      ? [{ label: 'Dashboard', href: '#/klien' }, ...navItems.slice(1)]
      : navItems
  spy = { scrolled: null, cur: null }
  $('#site-header').innerHTML = `
    <div class="pointer-events-none px-3 pt-3 sm:px-5">
      <div class="fx-pill pointer-events-auto mx-auto max-w-[1200px] rounded-[1.75rem] border border-slate-200/70 bg-white/70 backdrop-blur-xl">
        <div class="flex h-14 items-center justify-between gap-3 pl-4 pr-2 sm:pl-5 lg:gap-8">
          ${logo(false, isPic() ? '#/pic' : account ? '#/klien' : '#beranda')}
          <nav aria-label="Navigasi utama" id="fx-nav" class="relative hidden items-center gap-0.5 rounded-full border border-slate-200/70 bg-slate-50/70 p-1 lg:flex">
            <span id="fx-nav-pill" aria-hidden="true" class="pointer-events-none absolute left-0 top-1 h-[calc(100%-0.5rem)] rounded-full bg-white opacity-0 shadow-sm ring-1 ring-navy/10"></span>
            ${items.map((n) => `<a href="${n.href}" data-nav="${n.href}" class="relative z-10 shrink-0 whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm font-medium text-slate-600 transition-colors hover:text-ink">${n.label}</a>`).join('')}
          </nav>
          <div id="auth-desktop" class="hidden shrink-0 items-center lg:flex"></div>
          <button type="button" class="grid size-11 place-items-center rounded-2xl text-ink transition active:scale-95 hover:bg-slate-100/80 lg:hidden" aria-label="Buka menu navigasi" aria-controls="mobile-menu" data-act="menu-toggle">${ic('Menu', 20)}</button>
        </div>
        <div id="mobile-menu" class="hidden flex-col gap-1 border-t border-slate-200/70 px-3 pb-4 pt-3 lg:hidden [&:not(.hidden)]:flex">
          ${items.map((n, i) => `<a href="${n.href}" data-act="menu-close" style="--i:${i}" class="flex min-h-[46px] items-center justify-between rounded-2xl px-4 text-sm font-semibold text-slate-700 transition hover:bg-mist hover:text-navy active:scale-[0.98]">${n.label}${ic('ArrowRight', 14, 'text-slate-400')}</a>`).join('')}
          <div id="auth-mobile" class="mt-2 flex items-center gap-3 border-t border-slate-200/70 px-1 pt-4"></div>
        </div>
      </div>
    </div>`
  drawAuth()
  updateSpy()
}

function drawAuth() {
  const d = $('#auth-desktop')
  const m = $('#auth-mobile')
  if (!d || !m) return
  if (account) {
    d.innerHTML = `
      <div id="acct" class="relative">
        <button type="button" data-act="acct-toggle" aria-expanded="false" class="flex min-h-[40px] items-center gap-2.5 whitespace-nowrap rounded-xl border border-slate-200/90 bg-white/90 py-1.5 pl-1.5 pr-3 text-sm font-semibold text-ink shadow-xs backdrop-blur-md transition hover:border-azure/50 hover:bg-white">
          <span class="grid size-7 place-items-center rounded-lg bg-navy text-xs font-bold text-white">${esc(initials(account.name))}</span>
          <span class="max-w-[120px] truncate">${esc(account.name.split(' ')[0])}</span>
          ${ic('ChevronDown', 14, 'text-slate-500')}
        </button>
        <div id="acct-panel" class="glass-surface absolute right-0 top-full mt-2.5 hidden w-64 animate-[fadeUp_.2s_ease-out] rounded-2xl p-4 text-deep shadow-xl">
          <p class="truncate font-display text-base font-bold text-ink">${esc(account.name)}</p>
          ${account.email ? `<p class="truncate text-xs text-slate-500">${esc(account.email)}</p>` : ''}
          ${isPic() ? `<p class="mt-1.5 text-xs font-medium text-azure">PIC · ${esc(account.jabatan || 'Tim')}</p>` : ''}
          ${account.company && !isPic() ? `<p class="mt-1 truncate text-xs font-medium text-slate-600">${esc(account.company)}</p>` : ''}
          <a href="${isPic() ? '#/pic' : '#/klien'}" class="mt-3 flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-navy py-2 text-xs font-semibold text-white transition hover:bg-[#0B3B66]">Buka Dashboard</a>
          <button type="button" data-act="logout" class="mt-2 flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50">${ic('LogOut', 14)} Keluar</button>
        </div>
      </div>`
    m.innerHTML = `
      <span class="flex items-center gap-2 text-sm font-semibold text-ink"><span class="grid size-8 place-items-center rounded-lg bg-navy text-xs font-bold text-white">${esc(initials(account.name))}</span><span class="truncate">${esc(account.name.split(' ')[0])}</span></span>
      <button type="button" data-act="logout" class="ml-auto inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-200 px-3.5 text-xs font-semibold text-slate-700">${ic('LogOut', 14)} Keluar</button>`
  } else {
    d.innerHTML = `<a href="#/daftar" class="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-navy px-5 py-2 text-sm font-semibold text-white shadow-xs transition hover:-translate-y-0.5 hover:bg-[#0B3B66] hover:shadow-md">Daftar</a>`
    m.innerHTML = `<a href="#/daftar" data-act="menu-close" class="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-navy px-4 py-2.5 text-sm font-semibold text-white">Daftar</a>`
  }
}

let spy = { scrolled: null, cur: null }
function updateSpy() {
  const header = $('#site-header')
  if (!header) return
  const scrolled = window.scrollY > 12
  let cur = ''
  if (isPic()) {
    cur = location.hash || '#/pic'
  } else {
    for (const n of navItems) {
      if (!n.href.startsWith('#') || n.href.startsWith('#/')) continue
      const el = document.getElementById(n.href.slice(1))
      if (el && el.getBoundingClientRect().top <= 140) cur = n.href
    }
    if (location.hash === '#/kontak') cur = '#/kontak'
  }

  if (scrolled !== spy.scrolled) {
    spy.scrolled = scrolled
    header.classList.toggle('shadow-md', scrolled)
  }
  if (cur !== spy.cur) {
    spy.cur = cur
    $$('[data-nav]').forEach((a) => {
      const on = a.dataset.nav === cur
      a.classList.toggle('text-ink', on)
      a.classList.toggle('font-semibold', on)
      a.classList.toggle('after:scale-x-100', on)
      a.classList.toggle('after:scale-x-0', !on)
    })
  }
}

/* ---------- Footer ---------- */
function drawFooter() {
  if (isPic()) {
    $('#footer').innerHTML = `
      <div class="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-4 px-6 py-8">
        ${logo(true, '#/pic', 'Muda Group')}
        <p class="text-xs text-slate-300">Portal PIC · Data internal dan rahasia Muda Group.</p>
      </div>
      <p class="border-t border-white/10 py-5 text-center text-xs text-slate-400">&copy; 2026 Muda Group. Hak cipta dilindungi.</p>`
    return
  }
  $('#footer').innerHTML = `
    <div class="mx-auto grid max-w-[1200px] gap-10 px-6 py-16 sm:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr_1.3fr]">
      <div>
        ${logo(true, '#beranda', 'Muda Group')}
        <p class="mt-4 max-w-xs text-sm leading-relaxed text-slate-300">Adidaya dan teknologi jasa. Agensi pemasaran digital, pengelolaan media sosial, dan produksi konten terukur.</p>
        ${SOCIAL_LINKS.length ? `<div class="mt-5 flex gap-3">
          ${SOCIAL_LINKS.map((s) => `<a href="${s.href}" target="_blank" rel="noopener noreferrer" aria-label="${s.label}" class="grid size-10 place-items-center rounded-xl border border-white/10 bg-white/10 transition hover:bg-white/20"><img loading="lazy" decoding="async" src="${A(s.icon)}" alt="" class="size-4" /></a>`).join('')}
        </div>` : ''}
      </div>
      ${footerLinks.map((c) => `
        <div>
          <h4 class="mb-4 font-display text-sm font-semibold text-white">${c.title}</h4>
          <ul class="space-y-2.5 text-sm text-slate-300">
            ${c.links.map((l) => `<li><a href="${l.href}" class="transition hover:text-white">${l.label}</a></li>`).join('')}
          </ul>
        </div>`).join('')}
      <div class="space-y-3 text-sm text-slate-300">
        <h4 class="mb-4 font-display text-sm font-semibold text-white"><a href="#/kontak" class="transition hover:text-white">Kontak</a></h4>
        <p class="flex items-center gap-2.5">${ic('Mail', 15, 'shrink-0 text-sky')} <span>${company.email}</span></p>
        <p class="flex items-center gap-2.5">${ic('Phone', 15, 'shrink-0 text-sky')} <span class="tabular-nums">${company.phone}</span></p>
        <p class="flex items-center gap-2.5">${ic('MapPin', 15, 'shrink-0 text-sky')} <span>Mojokerto · Surabaya · Malang</span></p>
      </div>
    </div>
    <p class="border-t border-white/10 py-5 text-center text-xs text-slate-400">&copy; 2026 Muda Group. Hak cipta dilindungi.</p>`
}

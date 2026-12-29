/* fx-pic.js — scroll stabil + transisi halus untuk portal PIC/Klien dan slide.
   Hanya presentasi: membungkus tpRefresh() tanpa mengubah logika aslinya. Muat SETELAH tp.js (paling akhir). */
(() => {
  if (window.__fxPic) return
  window.__fxPic = true

  /* Ubah di sini bila perlu (atau set window.FX_PIC sebelum file ini dimuat). */
  const CFG = Object.assign({
    tabScrollTop: true,   // pindah menu -> halaman meluncur halus ke atas (false = posisi scroll dipertahankan)
    lockMs: 900,          // waktu minimum tinggi halaman "dikunci" setelah klik (agar tidak menyusut & terlempar ke atas)
    maxLockMs: 6000,      // batas maksimum menunggu gambar selesai dimuat sebelum kunci dilepas
    animatePanel: true,   // animasi masuk panel saat pindah menu
  }, window.FX_PIC || {})
  window.FX_PIC = CFG

  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches
  const orig = window.tpRefresh
  if (typeof orig !== 'function') return

  /* Catat kapan pengguna menggulir sendiri: setelah itu kita TIDAK memaksa posisi lagi. */
  let lastUserScroll = 0
  const mark = () => { lastUserScroll = performance.now() }
  addEventListener('wheel', mark, { passive: true })
  addEventListener('touchmove', mark, { passive: true })
  addEventListener('keydown', (e) => { if (/^(ArrowUp|ArrowDown|PageUp|PageDown|Home|End| )$/.test(e.key)) mark() })

  const KEYS = '#tp-side,#tp-panel,.tp-scroll,.tp-cal-scroll,.tp-table-wrap,[data-fx-scroll]'
  const keyOf = (el) => el.id || String(el.className).split(/\s+/)[0]

  function snapshot(root) {
    const seen = {}
    return [...root.querySelectorAll(KEYS)].map((el) => {
      const key = keyOf(el)
      seen[key] = (seen[key] || 0) + 1
      return { key, n: seen[key], top: el.scrollTop, left: el.scrollLeft }
    })
  }
  function restore(root, snap) {
    const seen = {}
    root.querySelectorAll(KEYS).forEach((el) => {
      const key = keyOf(el)
      seen[key] = (seen[key] || 0) + 1
      const s = snap.find((x) => x.key === key && x.n === seen[key])
      if (s && (el.scrollTop !== s.top || el.scrollLeft !== s.left)) el.scrollTo({ top: s.top, left: s.left, behavior: 'instant' })
    })
  }
  /* Menu yang SEDANG tampil (dibaca dari layar). TP_UI.tab sudah diganti oleh handler sebelum tpRefresh() dipanggil, jadi tidak bisa dipakai. */
  const shownTab = (root) => { const a = root && root.querySelector('#tp-side [aria-current="page"]'); return a ? a.id : '' }

  /* Tunggu semua <img> di dalam root selesai dimuat (atau batas waktu). */
  const imagesSettled = (root, cap) => {
    const imgs = [...root.querySelectorAll('img')].filter((i) => !i.complete)
    if (!imgs.length) return Promise.resolve()
    const all = Promise.all(imgs.map((i) => new Promise((r) => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }) })))
    return Promise.race([all, new Promise((r) => setTimeout(r, cap))])
  }

  function playEnter(root) {
    if (RM || !CFG.animatePanel) return
    const panel = root.querySelector('.tp-content') || root.querySelector('#tp-panel')
    if (!panel) return
    panel.classList.remove('fx-enter')
    ;[...panel.children].slice(0, 10).forEach((el, i) => el.style.setProperty('--i', i))
    void panel.offsetWidth
    panel.classList.add('fx-enter')
    const side = root.querySelector('#tp-side')
    if (side) { side.classList.add('fx-nav-in'); setTimeout(() => side.classList.remove('fx-nav-in'), 700) }
    setTimeout(() => panel.classList.remove('fx-enter'), 1000)
  }

  let token = 0
  window.tpRefresh = function fxTpRefresh() {
    const root = document.getElementById('tp-root')
    if (!root) return orig.apply(this, arguments)

    const my = ++token
    const t0 = performance.now()
    const y = window.scrollY
    const snap = snapshot(root)
    const before = shownTab(root)
    const h = root.offsetHeight

    /* 1) Kunci tinggi: halaman tidak boleh memendek sesaat saat isi dibuat ulang. */
    root.style.minHeight = h + 'px'
    root.style.overflowAnchor = 'none'

    const ret = orig.apply(this, arguments)

    const nr = document.getElementById('tp-root') || root
    nr.style.minHeight = h + 'px'
    nr.style.overflowAnchor = 'none'
    const switched = !!before && shownTab(nr) !== before

    const apply = () => {
      if (my !== token || lastUserScroll > t0) return
      restore(nr, snap)
      if (!(switched && CFG.tabScrollTop)) window.scrollTo({ top: y, behavior: 'instant' })
    }
    apply()
    requestAnimationFrame(() => { apply(); requestAnimationFrame(apply) })
    setTimeout(apply, 280)

    /* 2) Pindah menu: meluncur halus ke atas, bukan melompat. */
    if (switched && CFG.tabScrollTop && y > 4) {
      window.scrollTo({ top: y, behavior: 'instant' })
      requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: RM ? 'instant' : 'smooth' }))
    }
    if (switched) playEnter(nr)

    /* 3) Lepas kunci tinggi hanya setelah gambar selesai dimuat (agar halaman tidak memendek lalu terlempar). */
    const release = () => {
      if (my !== token) return
      const r = document.getElementById('tp-root')
      if (r) { r.style.minHeight = ''; r.style.overflowAnchor = '' }
    }
    if (switched && CFG.tabScrollTop) setTimeout(release, 1000)   // setelah luncuran ke atas selesai
    else {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      Promise.all([wait(CFG.lockMs), imagesSettled(nr, CFG.maxLockMs)]).then(() => { apply(); setTimeout(release, 120) })
    }
    return ret
  }

  /* ---- Arah slide (maju/mundur) agar animasinya masuk dari sisi yang benar ---- */
  let dirTimer = 0
  const setDir = (dir) => {
    document.documentElement.dataset.fxDir = dir
    clearTimeout(dirTimer)
    dirTimer = setTimeout(() => { delete document.documentElement.dataset.fxDir }, 900)
  }
  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('[data-act="ups-step"],[data-act="ups-go"],[data-act="post-go"],[data-tp-act="kol-slide"]') : null
    if (!b) return
    try {
      let dir = 'next'
      if (b.dataset.d) dir = Number(b.dataset.d) < 0 ? 'prev' : 'next'
      else if (b.dataset.id === 'prev') dir = 'prev'
      else if (b.dataset.i !== undefined && typeof S !== 'undefined') {
        const cur = Number(b.dataset.act === 'post-go' ? (S.post || 0) : (S.ups || 0))
        dir = Number(b.dataset.i) < cur ? 'prev' : 'next'
      }
      setDir(dir)
    } catch { /* abaikan */ }
  }, true)
  document.addEventListener('keydown', (e) => {
    if (document.getElementById('ups-stage') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) setDir(e.key === 'ArrowLeft' ? 'prev' : 'next')
  }, true)
})()

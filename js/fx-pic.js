/* fx-pic.js — scroll stabil + transisi GPU 60fps untuk portal PIC/Klien dan slide.
   Hanya presentasi: membungkus tpRefresh() tanpa mengubah logika aslinya. Muat SETELAH tp.js (paling akhir). */
(() => {
  if (window.__fxPic) return
  window.__fxPic = true

  const CFG = Object.assign({
    tabScrollTop: true,
    animatePanel: true,
  }, window.FX_PIC || {})
  window.FX_PIC = CFG

  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches
  const orig = window.tpRefresh
  if (typeof orig !== 'function') return

  const KEYS = '.tp-scroll,.tp-cal-scroll,.tp-table-wrap,.tp-chat-stream,[data-fx-scroll]'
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
    if (!snap.length) return
    const seen = {}
    root.querySelectorAll(KEYS).forEach((el) => {
      const key = keyOf(el)
      seen[key] = (seen[key] || 0) + 1
      const s = snap.find((x) => x.key === key && x.n === seen[key])
      if (s && (el.scrollTop !== s.top || el.scrollLeft !== s.left)) {
        el.scrollTop = s.top
        el.scrollLeft = s.left
      }
    })
  }

  const shownTab = (root) => {
    const a = root && root.querySelector('#tp-side [aria-current="page"]')
    return a ? (a.dataset.id || a.id) : ''
  }

  let enterTimer = 0
  let enterRaf = 0
  function playEnter(root) {
    if (RM || !CFG.animatePanel) return
    if (root && root.dataset && root.dataset.motion === 'kurang') return
    const panel = root.querySelector('#tp-panel') || root.querySelector('.tp-content')
    if (!panel) return
    cancelAnimationFrame(enterRaf)
    clearTimeout(enterTimer)
    panel.classList.remove('fx-enter')
    const kids = [...panel.children].slice(0, 6)
    kids.forEach((el, i) => el.style.setProperty('--i', i))
    enterRaf = requestAnimationFrame(() => {
      panel.classList.add('fx-enter')
      const cleanup = () => {
        panel.classList.remove('fx-enter')
        kids.forEach((el) => el.style.removeProperty('--i'))
      }
      enterTimer = setTimeout(cleanup, 460)
    })
  }

  window.tpRefresh = function fxTpRefresh() {
    const root = document.getElementById('tp-root')
    if (!root) return orig.apply(this, arguments)

    const y = window.scrollY
    const before = shownTab(root)
    const snap = snapshot(root)

    const ret = orig.apply(this, arguments)

    const nr = document.getElementById('tp-root') || root
    const after = shownTab(nr)
    const switched = !!before && !!after && after !== before

    if (!switched) {
      restore(nr, snap)
    } else {
      if (CFG.tabScrollTop && y > 4) {
        window.scrollTo({ top: 0, behavior: RM ? 'instant' : 'smooth' })
      }
      playEnter(nr)
    }
    return ret
  }

  /* ---- Arah slide (maju/mundur) agar animasinya masuk dari sisi yang benar ---- */
  let dirTimer = 0
  const setDir = (dir) => {
    document.documentElement.dataset.fxDir = dir
    clearTimeout(dirTimer)
    dirTimer = setTimeout(() => { delete document.documentElement.dataset.fxDir }, 600)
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

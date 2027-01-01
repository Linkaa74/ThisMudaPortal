/* Lapisan interaksi (presentasi saja): tidak menyentuh data, rute, atau logika bisnis. */
(() => {
  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches
  const FINE = matchMedia('(hover: hover) and (pointer: fine)').matches
  const root = document.documentElement
  const q = (s, r = document) => r.querySelector(s)

  /* progres scroll + status header (menyusut/sembunyi) + tombol kembali ke atas */
  const bar = q('#fx-progress')
  const top = document.createElement('button')
  top.id = 'fx-top'; top.type = 'button'; top.setAttribute('aria-label', 'Kembali ke atas')
  top.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>'
  top.addEventListener('click', () => scrollTo({ top: 0, behavior: RM ? 'auto' : 'smooth' }))
  document.body.appendChild(top)
  let lastY = scrollY, tick = false
  const onScroll = () => {
    tick = false
    if (document.body.classList.contains('tp-mode')) return
    const y = scrollY, max = Math.max(1, document.documentElement.scrollHeight - innerHeight)
    if (bar) bar.style.setProperty('--p', Math.min(1, y / max).toFixed(4))
    root.toggleAttribute('data-scrolled', y > 12)
    const menuOpen = q('#mobile-menu:not(.hidden)')
    root.toggleAttribute('data-hide-nav', y > 320 && y > lastY + 6 && !menuOpen)
    if (y < lastY - 4 || y < 320) root.removeAttribute('data-hide-nav')
    top.classList.toggle('on', y > 700)
    lastY = y
  }
  addEventListener('scroll', () => { if (!tick) { tick = true; requestAnimationFrame(onScroll) } }, { passive: true })
  onScroll()

  /* indikator nav bergeser (hover mengikuti kursor, kembali ke tautan aktif) */
  const activeLink = () => q('#fx-nav [data-nav].font-semibold')
  const movePill = (a) => {
    const p = q('#fx-nav-pill'); if (!p) return
    if (!a) { p.style.opacity = 0; return }
    p.style.opacity = 1; p.style.width = a.offsetWidth + 'px'; p.style.left = a.offsetLeft + 'px'
  }
  const bindNav = () => {
    const nav = q('#fx-nav'); if (!nav || nav.dataset.fx) return
    nav.dataset.fx = '1'
    nav.addEventListener('pointerover', (e) => { const a = e.target.closest('[data-nav]'); if (a) movePill(a) })
    nav.addEventListener('pointerleave', () => movePill(activeLink()))
    new MutationObserver(() => movePill(activeLink())).observe(nav, { attributes: true, subtree: true, attributeFilter: ['class'] })
    movePill(activeLink())
  }
  new MutationObserver(bindNav).observe(q('#site-header'), { childList: true })
  bindNav()
  addEventListener('resize', () => movePill(activeLink()), { passive: true })

  /* spotlight kartu, cahaya hero, tilt 3D, tombol magnetik (rAF-throttled agar bebas layout thrash) */
  if (FINE) {
    let pmRaf = 0
    let lastEv = null
    const flushPointer = () => {
      pmRaf = 0
      const e = lastEv
      if (!e || document.body.classList.contains('tp-mode')) return
      const t = e.target; if (!(t instanceof Element)) return
      const card = t.closest('.bento-card')
      const hero = t.closest('.hero-surface')
      const tl = !RM ? t.closest('[data-tilt]') : null
      const mg = !RM ? t.closest('.fx-mag') : null
      if (!card && !hero && !tl && !mg) return
      const rc = card ? card.getBoundingClientRect() : null
      const rh = hero ? hero.getBoundingClientRect() : null
      const rt = tl ? tl.getBoundingClientRect() : null
      const rm = mg ? mg.getBoundingClientRect() : null
      if (card && rc) { card.style.setProperty('--mx', e.clientX - rc.left + 'px'); card.style.setProperty('--my', e.clientY - rc.top + 'px') }
      if (hero && rh) { hero.style.setProperty('--gx', e.clientX - rh.left + 'px'); hero.style.setProperty('--gy', e.clientY - rh.top + 'px') }
      if (tl && rt) { const x = (e.clientX - rt.left) / rt.width - .5, y = (e.clientY - rt.top) / rt.height - .5; tl.style.setProperty('--ry', (x * 7).toFixed(2) + 'deg'); tl.style.setProperty('--rx', (-y * 7).toFixed(2) + 'deg') }
      if (mg && rm) { mg.style.setProperty('--tx', ((e.clientX - rm.left - rm.width / 2) * .18).toFixed(1) + 'px'); mg.style.setProperty('--ty', ((e.clientY - rm.top - rm.height / 2) * .25).toFixed(1) + 'px') }
    }
    addEventListener('pointermove', (e) => {
      if (document.body.classList.contains('tp-mode')) return
      lastEv = e
      if (!pmRaf) pmRaf = requestAnimationFrame(flushPointer)
    }, { passive: true })
    document.addEventListener('pointerout', (e) => {
      const el = e.target instanceof Element ? e.target.closest('[data-tilt],.fx-mag') : null
      if (el && !el.contains(e.relatedTarget)) ['--rx', '--ry', '--tx', '--ty'].forEach((v) => el.style.removeProperty(v))
    })
  }

  /* riak klik pada tombol */
  document.addEventListener('pointerdown', (e) => {
    const b = e.target instanceof Element ? e.target.closest('.fx-ripple') : null
    if (!b || RM) return
    const r = b.getBoundingClientRect(), s = document.createElement('span')
    s.className = 'fx-rip'; s.style.left = e.clientX - r.left + 'px'; s.style.top = e.clientY - r.top + 'px'
    b.appendChild(s); setTimeout(() => s.remove(), 650)
  })

  /* hitung naik (count-up) */
  const fmt = (n, d) => n.toFixed(d).replace('.', ',')
  const countUp = (el) => {
    const to = parseFloat(el.dataset.count), d = +el.dataset.dec || 0
    if (RM || isNaN(to)) return
    const t0 = performance.now(), dur = 1100
    const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = fmt(to * e, d); if (k < 1) requestAnimationFrame(step) }
    requestAnimationFrame(step)
  }

  /* reveal saat scroll (GPU fade-slide bertahap) + count-up; dipasang ulang tiap render */
  const io = new IntersectionObserver((ents) => {
    ents.forEach((en) => {
      if (!en.isIntersecting) return
      const el = en.target; io.unobserve(el)
      requestAnimationFrame(() => el.classList.add('fx-in'))
      if (el.matches('[data-count]')) countUp(el)
      setTimeout(() => el.classList.remove('fx-reveal', 'fx-in'), 580 + (parseInt(el.style.getPropertyValue('--d')) || 0))
    })
  }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' })
  const SEL = '#app section h2, #app section .bento-card, #app section article, #app section [data-reveal], #app section form'
  const scan = () => {
    const app = q('#app'); if (!app) return
    const first = app.firstElementChild
    document.body.dataset.top = first && first.classList.contains('hero-surface') ? 'dark' : 'light'
    if (app.querySelector('.tp-app, .tp-client-planner')) return
    document.querySelectorAll('#app [data-count]').forEach((el) => { if (!el.dataset.fx) { el.dataset.fx = '1'; io.observe(el) } })
    if (RM) return
    const seen = new Map()
    app.querySelectorAll(SEL).forEach((el) => {
      if (el.dataset.fx || el.classList.contains('reveal') || el.closest('.reveal,[data-fx]')) return
      if (el.getBoundingClientRect().top < innerHeight * 0.9 && scrollY < 40 && el.closest('.hero-surface')) return
      el.dataset.fx = '1'
      const p = el.parentElement, i = seen.get(p) || 0; seen.set(p, i + 1)
      el.style.setProperty('--d', Math.min(i, 5) * 70 + 'ms')
      el.classList.add('fx-reveal'); io.observe(el)
    })
  }
  let sched = 0
  new MutationObserver(() => { cancelAnimationFrame(sched); sched = requestAnimationFrame(scan) }).observe(q('#app'), { childList: true })
  scan()
})()

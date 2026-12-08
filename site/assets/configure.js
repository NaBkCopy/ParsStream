// Config builder: lists the sources a server offers, and builds the personal install link
// https://<server>/p1<base64url(JSON)>/manifest.json entirely in the browser.
(function () {
  const $ = (id) => document.getElementById(id)
  const state = {sources: [], server: '', fromServer: false}
  const saved = JSON.parse(localStorage.getItem('ps-config') || '{}')

  // Same encoding as src/core/config.js: "p1" + base64url(UTF-8 JSON), no padding.
  function encodeConfig(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj))
    let bin = ''
    for (const b of bytes) bin += String.fromCharCode(b)
    return 'p1' + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }

  const cleanServer = (v) => String(v || '').trim().replace(/\/(manifest\.json)?$/i, '').replace(/\/+$/, '')
  const t = (fa, en) => (window.psLang() === 'fa' ? fa : en)

  function badgeFor(s) {
    if (s.vip) return '<span class="badge vip">VIP</span>'
    if (s.serverOnly) return `<span class="badge self">${t('سرور شخصی', 'self-host')}</span>`
    return `<span class="badge free">${t('رایگان', 'free')}</span>`
  }

  function render() {
    const box = $('sources')
    box.textContent = ''
    for (const s of state.sources) {
      const card = document.createElement('label')
      card.className = 'card source'
      card.dataset.id = s.id
      const offered = s.offered !== false
      if (!offered) card.classList.add('unavailable')
      const chosen = saved.sources ? saved.sources.includes(s.id) : Boolean(s.serverDefault)
      const box1 = document.createElement('input')
      box1.type = 'checkbox'
      box1.checked = offered && chosen
      box1.disabled = !offered
      box1.value = s.id
      const body = document.createElement('div')
      const title = document.createElement('div')
      const name = document.createElement('b')
      name.textContent = t(s.nameFa || s.name, s.name)
      title.append(name, ' ')
      title.insertAdjacentHTML('beforeend', badgeFor(s) + (s.catalogs ? ` <span class="badge cat">${t('کاتالوگ', 'catalogs')}</span>` : ''))
      const about = document.createElement('div')
      about.className = 'status'
      about.textContent = (offered ? '' : t('این سرور این منبع را ندارد · ', 'not offered by this server · ')) + t(s.aboutFa || s.about || '', s.about || '')
      body.append(title, about)
      if (s.fields?.length) {
        const vip = document.createElement('div')
        vip.className = 'vipbox'
        for (const f of s.fields) {
          const input = document.createElement('input')
          input.type = f.secret ? 'password' : 'text'
          input.placeholder = t(f.labelFa || f.label, f.label)
          input.autocomplete = 'off'
          input.spellcheck = false
          input.dir = 'ltr'
          input.dataset.source = s.id
          input.dataset.field = f.name
          const label = document.createElement('small')
          label.textContent = t(f.labelFa || f.label, f.label)
          vip.append(label, input)
        }
        body.append(vip)
      }
      card.append(box1, body)
      card.classList.toggle('checked', box1.checked)
      box.append(card)
    }
    build()
  }

  function build() {
    const server = cleanServer($('server').value)
    const chosen = [...document.querySelectorAll('#sources input[type=checkbox]')].filter((c) => c.checked).map((c) => c.value)
    document.querySelectorAll('#sources .source').forEach((card) => card.classList.toggle('checked', card.querySelector('input[type=checkbox]').checked))
    const vip = {}
    document.querySelectorAll('#sources .vipbox input').forEach((input) => {
      const value = input.value.trim()
      if (!value || !chosen.includes(input.dataset.source)) return
      vip[input.dataset.source] = {...(vip[input.dataset.source] || {}), [input.dataset.field]: value}
    })
    const lang = document.querySelector('input[name=catlang]:checked').value
    const config = {s: chosen, l: lang}
    if (Object.keys(vip).length) config.v = vip
    localStorage.setItem('ps-config', JSON.stringify({server, sources: chosen, lang}))
    $('secret-warn').hidden = !Object.keys(vip).length
    const ok = /^https?:\/\/[^\s/]+/i.test(server)
    const url = ok ? `${server}/${encodeConfig(config)}/manifest.json` : ''
    $('link').value = url
    $('link-status').textContent = ok ? t(`${chosen.length} منبع انتخاب شده`, `${chosen.length} sources chosen`) : t('اول آدرس سرور را وارد کنید.', 'Enter the server address first.')
    for (const id of ['install', 'web', 'copy']) $(id).toggleAttribute('disabled', !ok)
    $('install').href = ok ? url.replace(/^https?:\/\//, 'stremio://') : '#'
    $('web').href = ok ? `https://web.stremio.com/#/addons?addon=${encodeURIComponent(url)}` : '#'
  }

  async function loadSources() {
    const server = cleanServer($('server').value)
    let list = null
    if (/^https?:\/\//i.test(server)) {
      $('server-status').textContent = t('در حال بررسی سرور…', 'Checking the server…')
      try {
        const res = await fetch(`${server}/sources.json`, {cache: 'no-store'})
        if (res.ok) list = (await res.json()).sources
        $('server-status').textContent = list ? t('سرور پیدا شد ✓', 'Server found ✓') : t('سرور پاسخ نداد؛ فهرست کامل منابع نشان داده شده.', 'No answer from the server; showing every source.')
      } catch {
        $('server-status').textContent = t('سرور پاسخ نداد؛ فهرست کامل منابع نشان داده شده.', 'No answer from the server; showing every source.')
      }
    }
    if (list) {
      const full = await fetch('sources.json').then((r) => r.json()).then((d) => d.sources).catch(() => [])
      const offered = new Set(list.map((s) => s.id))
      state.sources = [...list, ...full.filter((s) => !offered.has(s.id)).map((s) => ({...s, offered: false}))]
    } else {
      state.sources = await fetch('sources.json').then((r) => r.json()).then((d) => d.sources).catch(() => [])
    }
    render()
  }

  // Start: ?server=… (from an addon's /configure redirect) wins over the saved address.
  const fromQuery = new URLSearchParams(location.search).get('server')
  $('server').value = fromQuery || saved.server || ''
  if (saved.lang) document.querySelector(`input[name=catlang][value=${saved.lang === 'en' ? 'en' : 'fa'}]`).checked = true
  $('load').addEventListener('click', loadSources)
  $('server').addEventListener('change', loadSources)
  document.addEventListener('input', (e) => { if (e.target.closest('#sources') || e.target.name === 'catlang' || e.target.id === 'server') build() })
  document.addEventListener('change', (e) => { if (e.target.closest('#sources') || e.target.name === 'catlang') build() })
  document.addEventListener('ps-lang', render)
  $('copy').addEventListener('click', async () => {
    if (!$('link').value) return
    try { await navigator.clipboard.writeText($('link').value) } catch { $('link').select(); document.execCommand('copy') }
    $('link-status').textContent = t('کپی شد ✓', 'Copied ✓')
  })
  loadSources()
})()

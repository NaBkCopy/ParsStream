// Language (Persian by default) and light/dark theme switches shared by every page.
// Loaded in <head> so the saved theme and language apply before the page paints.
(function () {
  const html = document.documentElement
  const store = {
    get: (k) => { try { return localStorage.getItem(k) } catch { return null } },
    set: (k, v) => { try { localStorage.setItem(k, v) } catch {} },
  }

  const query = new URLSearchParams(location.search)
  const setLang = (lang) => {
    html.dataset.lang = lang
    html.lang = lang
    html.dir = lang === 'fa' ? 'rtl' : 'ltr'
    store.set('ps-lang', lang)
    document.dispatchEvent(new CustomEvent('ps-lang', {detail: lang}))
  }
  const ql = query.get('lang')
  setLang(ql === 'en' || ql === 'fa' ? ql : store.get('ps-lang') || 'fa')
  window.psLang = () => html.dataset.lang

  // Theme: the saved choice wins; otherwise follow the device.
  const dark = window.matchMedia('(prefers-color-scheme: dark)')
  const setTheme = (theme, save) => {
    html.dataset.theme = theme
    if (save) store.set('ps-theme', theme)
  }
  const qt = query.get('theme')
  const savedTheme = qt === 'light' || qt === 'dark' ? qt : store.get('ps-theme')
  setTheme(savedTheme || (dark.matches ? 'dark' : 'light'), false)
  dark.addEventListener?.('change', (e) => { if (!store.get('ps-theme')) setTheme(e.matches ? 'dark' : 'light', false) })

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-toggle-lang]')) setLang(html.dataset.lang === 'fa' ? 'en' : 'fa')
    if (e.target.closest('[data-toggle-theme]')) setTheme(html.dataset.theme === 'dark' ? 'light' : 'dark', true)
  })
})()

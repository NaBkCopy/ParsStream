// Language switch (Persian by default) shared by every page.
(function () {
  const html = document.documentElement
  const saved = localStorage.getItem('ps-lang')
  const query = new URLSearchParams(location.search).get('lang')
  const set = (lang) => {
    html.dataset.lang = lang
    html.lang = lang
    html.dir = lang === 'fa' ? 'rtl' : 'ltr'
    localStorage.setItem('ps-lang', lang)
    document.dispatchEvent(new CustomEvent('ps-lang', {detail: lang}))
  }
  set(query === 'en' || query === 'fa' ? query : saved || 'fa')
  window.psLang = () => html.dataset.lang
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-toggle-lang]')) set(html.dataset.lang === 'fa' ? 'en' : 'fa')
  })
})()

// Download sites that share the engine in lib/download-page.js. Each entry only says where the
// site is and what is special about it. A site is on when its ENABLE_ switch is set and it has
// an address (the defaults below can be overridden with the *_BASEURL setting).

import {downloadPageSource} from './lib/download-page.js'

const cookieField = (env, label, labelFa) => [{name: 'cookie', env, label, labelFa, secret: true}]

/** SerialBlog hands some networks a mirror that drops foreign players; the same path plays on another. */
export function serialblogMirror(url, env = {}) {
    const target = String(env.SERIALBLOG_DL_HOST ?? 'irankala-dlhost-th.top').trim()
    if (!target || target === 'off') return url
    try {
        const u = new URL(url)
        const m = u.hostname.match(/^(dls\d+)\.[a-z0-9-]+\.top$/i)
        if (!m || !/^\/DonyayeSerial\//i.test(u.pathname) || u.hostname.endsWith(target)) return url
        u.hostname = `${m[1]}.${target}`
        return u.toString()
    } catch {
        return url
    }
}

export const SITES = [
    downloadPageSource({
        id: 'f2media', name: 'F2Media', nameFa: 'فیلم۲مدیا',
        about: 'Movies and series, dubbed and subtitled', aboutFa: 'فیلم و سریال، دوبله و زیرنویس',
        switchKey: 'ENABLE_F2MEDIA', baseKey: 'F2MEDIA_BASEURL', defaultBase: 'https://www.film2med.top',
        search: 'wp', wpTypes: ['posts', 'series'],
        pagePath: /^\/(?:series\/[^/]+|\d+\/[^/]+)\/?$/,
    }),
    downloadPageSource({
        id: 'aslmoviez', name: 'AslMoviez', nameFa: 'اصل موویز',
        about: 'Movies and series with direct links', aboutFa: 'فیلم و سریال با لینک مستقیم',
        switchKey: 'ENABLE_ASLMOVIEZ', baseKey: 'ASLMOVIEZ_BASEURL', defaultBase: 'https://aslmoviez.com',
        search: 'html',
        fileReferer: true, // asldl.site answered 403 to a plain player request (Dec 2026)
    }),
    downloadPageSource({
        id: 'serialblog', name: 'SerialBlog', nameFa: 'سریال بلاگ',
        about: 'Series and movies (DonyayeSerial files)', aboutFa: 'سریال و فیلم (فایل‌های دنیای سریال)',
        switchKey: 'ENABLE_SERIALBLOG', baseKey: 'SERIALBLOG_BASEURL', defaultBase: 'https://serialblog2.top',
        search: 'html',
        rewriteLink: serialblogMirror,
    }),
    downloadPageSource({
        id: 'donyayeserial', name: 'DonyayeSerial', nameFa: 'دنیای سریال',
        about: 'Series and movies', aboutFa: 'سریال و فیلم',
        switchKey: 'ENABLE_DONYAYESERIAL', baseKey: 'DONYAYESERIAL_BASEURL',
        search: 'html',
    }),
    downloadPageSource({
        id: 'cinamatic', name: 'Cinamatic', nameFa: 'سینماتیک',
        about: 'Movies and series; some files need a signed-in account', aboutFa: 'فیلم و سریال؛ برخی فایل‌ها حساب کاربری می‌خواهند',
        switchKey: 'ENABLE_CINAMATIC', baseKey: 'CINAMATIC_BASEURL', defaultBase: 'https://cinamatic.top',
        search: 'html', cookieKey: 'CINAMATIC_COOKIE',
        fields: cookieField('CINAMATIC_COOKIE', 'Cinamatic cookie (optional)', 'کوکی سینماتیک (اختیاری)'),
        skipLink: (url) => /sign-?in|wp-login/i.test(url),
    }),
    downloadPageSource({
        id: 'digimovie', name: 'DigiMovie', nameFa: 'دیجی مووی', vip: true,
        about: 'VIP: high-quality movies and series', aboutFa: 'VIP: فیلم و سریال با کیفیت بالا',
        switchKey: 'ENABLE_DIGIMOVIE', baseKey: 'DIGIMOVIE_BASEURL', defaultBase: 'https://digimoviez.com',
        search: 'html', cookieKey: 'DIGIMOVIE_COOKIE',
        fields: cookieField('DIGIMOVIE_COOKIE', 'DigiMovie cookie (from a signed-in VIP browser)', 'کوکی دیجی مووی (از مرورگری که با حساب VIP وارد شده)'),
    }),
    downloadPageSource({
        id: 'avamovie', name: 'AvaMovie', nameFa: 'آوا مووی', vip: true,
        about: 'VIP: movies and series', aboutFa: 'VIP: فیلم و سریال',
        switchKey: 'ENABLE_AVAMOVIE', baseKey: 'AVAMOVIE_BASEURL', defaultBase: 'https://avamovie.shop',
        search: 'html', cookieKey: 'AVAMOVIE_COOKIE',
        fields: cookieField('AVAMOVIE_COOKIE', 'AvaMovie cookie (from a signed-in VIP browser)', 'کوکی آوا مووی (از مرورگری که با حساب VIP وارد شده)'),
        skipLink: (url) => /buy-subscription/i.test(url),
    }),
]

// Shared engine for Persian download sites (WordPress-style): search the site for a title, open
// the best few result pages, make sure the page is about the same IMDb title, then list the
// direct video files on it. File names on these sites carry season/episode, quality and
// Dubbed/SoftSub, so links are read from the file name rather than from each theme's markup.
//
// A site only describes itself:
//   id, name, nameFa, about, aboutFa, vip
//   baseKey        env setting with the site address (empty = source off), defaultBase optional
//   switchKey      env setting that turns the source on
//   search         'html' (/?s=) | 'wp' (WordPress REST) | function(base, query) -> [urls]
//   wpTypes        REST post types for 'wp' (default ['posts'])
//   cookieKey      env setting holding a signed-in Cookie header (VIP sites)
//   rewriteLink    (url, env) -> url  (mirror swaps)
//   skipLink       (url) -> boolean   (adverts, subscription pages)
//   pagePath       RegExp a result path must match (optional)

import {parseVideoFileName} from '../video-links.js'
import {createCache} from '../../core/cache.js'
import {formatBytes} from '../../core/format.js'
import {BROWSER_UA, cleanText, isOn, titleKey} from '../../core/util.js'

const pages = createCache({max: 400})
const PAGE_TTL = 30 * 60_000
const SEARCH_TTL = 20 * 60_000

const VIDEO_HREF = /\.(?:mkv|mp4|m4v|avi|webm)(?:[?#]|$)/i
const NOT_A_POST = /\/(?:tag|tags|category|categories|genre|genres|author|page|feed|wp-content|wp-admin|wp-json|wp-login\.php|cart|account|panel|sign-?in|login|register|contact|about|vip|buy-subscription)(?:\/|$)|[?&](?:s|replytocom|share)=|#/i

const decodeEntities = (s) => String(s || '')
    .replace(/&amp;/g, '&').replace(/&#0?38;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&#8217;/g, "'")
    .replace(/&#8211;/g, '-').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')

const stripTags = (s) => cleanText(decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')))

/** Words of a title that must all appear in a result (short words and years left out). */
export function titleWords(title) {
    return titleKey(title).split(' ').filter((w) => w.length > 1 && !/^(19|20)\d{2}$/.test(w))
}

/** Every link on a page: [{href, text}] with absolute, entity-decoded addresses. */
export function pageLinks(html, base) {
    const out = []
    const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
    let m
    while ((m = re.exec(String(html || '')))) {
        const attrs = m[1]
        const raw = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1]
        if (!raw) continue
        let href
        try { href = new URL(decodeEntities(raw), base).toString() } catch { continue }
        const title = attrs.match(/\b(?:title|aria-label)\s*=\s*["']([^"']*)["']/i)?.[1] || ''
        out.push({href, text: stripTags(`${m[2]} ${title}`)})
    }
    // Some themes put the post address on the card itself: <article data-link="..." data-title="...">
    for (const m of String(html || '').matchAll(/<[a-z]+\b[^>]*\bdata-(?:link|href|url)\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
        let href
        try { href = new URL(decodeEntities(m[1]), base).toString() } catch { continue }
        const title = m[0].match(/\bdata-title\s*=\s*["']([^"']*)["']/i)?.[1] || ''
        const year = m[0].match(/\bdata-year\s*=\s*["']([^"']*)["']/i)?.[1] || ''
        out.push({href, text: stripTags(`${title} ${year}`)})
    }
    return out
}

/**
 * Result pages for a title, best first. A result must be on the site's own host, look like a
 * post, and carry every word of the title in its text or address. IMDb id, year and the
 * film/series wording add to the score.
 */
export function rankResults(links, base, want, {pagePath} = {}) {
    const host = new URL(base).hostname.replace(/^www\./, '')
    const words = titleWords(want.title)
    if (!words.length) return []
    const scored = new Map()
    for (const {href, text} of links) {
        let u
        try { u = new URL(href) } catch { continue }
        if (u.hostname.replace(/^www\./, '') !== host || u.pathname === '/' || NOT_A_POST.test(u.pathname + u.search + u.hash)) continue
        if (pagePath && !pagePath.test(u.pathname)) continue
        const slug = decodeURIComponent(u.pathname).replace(/[-_/]+/g, ' ')
        const hay = ` ${titleKey(`${text} ${slug}`)} `
        if (!words.every((w) => hay.includes(` ${w} `))) continue
        let score = 0
        if (want.imdbId && (href.includes(want.imdbId) || text.includes(want.imdbId))) score += 20
        if (want.year && hay.includes(` ${want.year} `)) score += 4
        const seriesWords = /سریال|series|tv show|فصل|season/i.test(`${text} ${slug}`)
        if ((want.type === 'series') === seriesWords) score += 2
        // Fewer extra words = closer match ("Dune" should beat "Dune Prophecy").
        score -= Math.max(0, hay.trim().split(' ').length - words.length) * 0.05
        const key = u.origin + u.pathname
        if (!scored.has(key) || scored.get(key) < score) scored.set(key, score)
    }
    return [...scored].sort((a, b) => b[1] - a[1]).map(([url]) => url)
}

/** IMDb ids named on a page (most pages have exactly one: their own). */
export const imdbIdsOf = (html) => [...new Set([...String(html || '').matchAll(/imdb\.com\/title\/(tt\d{5,10})/gi)].map((m) => m[1]))]

/** Section headings that say which audio the files under them have: [{at, audio}]. */
function audioHeadings(html) {
    const out = []
    for (const m of String(html || '').matchAll(/<(h[1-6]|strong|b|p|div|span)\b[^>]*>([^<]{4,160})<\/\1>/gi)) {
        const text = m[2]
        if (!/لینک|دانلود|download|نسخه/i.test(text)) continue
        if (/دوبله|dubbed/i.test(text)) out.push({at: m.index, audio: 'dubbed'})
        else if (/زیرنویس|softsub|subtitle/i.test(text)) out.push({at: m.index, audio: 'subtitled'})
    }
    return out
}

/** Direct video addresses on a page: plain links plus script-held ones (download buttons). */
export function videoLinks(html, base) {
    const text = String(html || '')
    const headings = audioHeadings(text)
    const sectionAudio = (at) => {
        let audio = null
        for (const h of headings) { if (h.at < at) audio = h.audio; else break }
        return audio
    }
    const found = new Map()
    const add = (raw, at, label = '') => {
        let url
        try { url = new URL(decodeEntities(raw).trim(), base).toString() } catch { return }
        if (!/^https?:/i.test(url) || !VIDEO_HREF.test(url) || found.has(url)) return
        found.set(url, {url, label, sectionAudio: sectionAudio(at)})
    }
    for (const m of text.matchAll(/<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
        add(m[1], m.index, stripTags(m[2]))
        // Player buttons that carry the file base64-encoded: /player?pid=1&file=<base64 url>
        const packed = decodeEntities(m[1]).match(/[?&](?:file|src|url|link)=([A-Za-z0-9+/_-]{16,}={0,2})(?:&|$)/)?.[1]
        if (packed) {
            try {
                const b64 = packed.replace(/-/g, '+').replace(/_/g, '/')
                const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
                const url = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))
                if (/^https?:\/\//i.test(url)) add(url, m.index, stripTags(m[2]))
            } catch { /* not base64 */ }
        }
    }
    for (const m of text.matchAll(/["'](https?:\/\/[^"'\s<>]+?\.(?:mkv|mp4)(?:\?[^"'\s<>]*)?)["']/gi)) add(m[1], m.index)
    return [...found.values()]
}

/** Files of one movie or episode, read from the file names. */
export function pickFiles(links, {type, season, episode}) {
    return links
        .map((l) => {
            const info = parseVideoFileName(l.url)
            // "Farsi.Sub" / "PerSub" in a name means original audio with Persian subtitles.
            const subByName = /farsi[._ -]?sub|persian[._ -]?sub|persub|\.sub\./i.test(decodeURIComponent(l.url))
            return {...l, ...info, audioType: info.audioType || (subByName ? 'subtitled' : null) || l.sectionAudio || null}
        })
        .filter((f) => !/trailer|teaser|sample|[._-]t\.(?:mp4|mkv)$/i.test(f.url.split('?')[0]))
        .filter((f) => (type === 'series'
            ? f.season === Number(season) && f.episode === Number(episode)
            : f.episode == null))
}

const AUDIO = {dubbed: 'دوبله فارسی', subtitled: 'زیرنویس فارسی'}

export function fileStream(site, f, extraHints = {}) {
    const file = decodeURIComponent(new URL(f.url).pathname.split('/').pop())
    const facts = [f.quality, ...(f.extras || []), f.size ? formatBytes(f.size) || f.size : null].filter(Boolean).join(' · ')
    return {
        url: f.url,
        title: [[site.name, AUDIO[f.audioType] || ''].filter(Boolean).join(' · '), facts, file].filter(Boolean).join('\n'),
        ...(f.audioType ? {audioType: f.audioType} : {}),
        // The link's own text on the page (often "1080p x265 DDP5.1 - 1.6 GB"), read for the
        // audio format and fps by core/format.js; never sent to the app.
        ...(f.label ? {sourceText: f.label} : {}),
        // A plain direct file goes to the app's player as it is, so Nuvio lists the MKV's own
        // audio and subtitle tracks. notWebReady is set only when the host needs request headers
        // (proxyHeaders work only through the player's streaming server).
        behaviorHints: {...(extraHints.proxyHeaders ? {notWebReady: true} : {}), bingeGroup: `${site.id}-${f.quality || 'x'}-${f.audioType || 'x'}`, filename: file, ...extraHints},
    }
}

/** Build a provider (see providers/index.js) from a site description. */
export function downloadPageSource(site) {
    const baseOf = (env) => String(env[site.baseKey] || site.defaultBase || '').trim().replace(/\/+$/, '')
    const headersFor = (env, base) => {
        const h = {'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml,*/*', Referer: base + '/'}
        const cookie = site.cookieKey ? String(env[site.cookieKey] || '').trim() : ''
        if (cookie) h.Cookie = cookie
        return h
    }
    const fetchText = async (http, url, headers, ttl, cacheKey = url) => pages.remember(`${site.id}|${cacheKey}`, (v) => (v ? ttl : 60_000), async () => {
        const res = await http.get(url, {headers, timeout: 12_000})
        return typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '')
    })

    async function searchUrls(env, http, base, want) {
        const headers = headersFor(env, base)
        const out = []
        for (const query of [...new Set([want.title, want.originalTitle].filter(Boolean))]) {
            if (typeof site.search === 'function') {
                out.push(...await site.search({base, query, http, headers, want}))
            } else if (site.search === 'wp') {
                for (const type of site.wpTypes || ['posts']) {
                    const url = `${base}/wp-json/wp/v2/${type}?search=${encodeURIComponent(query)}&per_page=15&_fields=link,title`
                    const text = await fetchText(http, url, {...headers, Accept: 'application/json'}, SEARCH_TTL).catch(() => '[]')
                    let items = []
                    try { items = JSON.parse(text) } catch { items = [] }
                    const links = (Array.isArray(items) ? items : []).map((p) => ({href: p.link, text: stripTags(p.title?.rendered || '')}))
                    out.push(...rankResults(links, base, want, site))
                }
            } else {
                const html = await fetchText(http, `${base}/?s=${encodeURIComponent(query)}`, headers, SEARCH_TTL)
                out.push(...rankResults(pageLinks(html, base), base, want, site))
            }
            if (out.length) break
        }
        return [...new Set(out)]
    }

    async function streams(want, ctx) {
        const {env, http} = ctx
        const base = baseOf(env)
        if (!base || !want?.title) return []
        const headers = headersFor(env, base)
        const candidates = (await searchUrls(env, http, base, want)).slice(0, site.maxPages || 3)
        // Open the best pages at once (each can take seconds), then use them in rank order.
        const htmls = await Promise.all(candidates.map((pageUrl) => fetchText(http, pageUrl, headers, PAGE_TTL, site.cookieKey ? `${pageUrl}|${headers.Cookie ? 'vip' : 'free'}` : pageUrl).catch(() => '')))
        for (const [i, pageUrl] of candidates.entries()) {
            const html = htmls[i]
            if (!html) continue
            const ids = imdbIdsOf(html)
            // A page about another title (it names a different IMDb id, and not ours) is skipped.
            if (want.imdbId && ids.length && !ids.includes(want.imdbId)) continue
            if (want.imdbId && !ids.length && !(want.year && html.includes(String(want.year)))) continue
            let links = videoLinks(html, pageUrl)
            if (site.skipLink) links = links.filter((l) => !site.skipLink(l.url))
            if (site.rewriteLink) links = links.map((l) => ({...l, url: site.rewriteLink(l.url, env)}))
            const files = pickFiles(links, want)
            if (files.length) return files.slice(0, site.maxStreams || 12).map((f) => fileStream(site, f, {
                ...(site.hints || {}),
                // Hosts that refuse a player without the site's Referer (played through Stremio's local server).
                ...(site.fileReferer ? {proxyHeaders: {request: {Referer: `${base}/`, 'User-Agent': BROWSER_UA}}} : {}),
            }))
        }
        return []
    }

    return {
        id: site.id,
        name: site.name,
        nameFa: site.nameFa,
        about: site.about,
        aboutFa: site.aboutFa,
        vip: Boolean(site.vip),
        kinds: site.kinds || ['movie', 'series'],
        switchKey: site.switchKey,
        fields: site.fields || [],
        enabled: (env) => isOn(env[site.switchKey]) && Boolean(baseOf(env)) && (!site.vip || !site.cookieKey || Boolean(String(env[site.cookieKey] || '').trim())),
        streams,
        baseOf,
    }
}

export function clearPageCache() { pages.clear() }

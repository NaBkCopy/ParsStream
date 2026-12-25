/**
 * Glorytoon (glorytoon.com): the official site of the Glory dubbing studio (گلوری).
 * Free, no login: every title page prints direct MP4 links (480p / 720p / 1080p) on
 * dl.glorycartoon.com and an optional audio-only RAR («دانلود صوت دوبله فارسی»).
 *
 * - Each lookup searches the site (/?s=<title>), opens the top few result pages in parallel,
 *   keeps the first page whose IMDb link matches the requested id and reads the download
 *   buttons. Results (hit or miss) are cached in memory for a few minutes.
 * - Files are Glory's own dubs; nothing is proxied — the links go straight to Nuvio.
 *
 * Settings (server env, never in git):
 *   ENABLE_GLORYTOON=1        turn the source on
 *   GLORYTOON_BASEURL         site base, default https://glorytoon.com
 *   GLORYTOON_RESOLUTIONS=1080p,720p   preferred resolutions (comma list)
 */
export const DEFAULT_GLORYTOON_BASEURL = 'https://glorytoon.com'
export const GLORYTOON_NAME = 'Glory'

// Time budget: the addon skips a source after SOURCE_TIMEOUT_MS (9-15 s), so stay well under.
const SEARCH_TIMEOUT_MS = 6_000
const PAGE_TIMEOUT_MS = 6_000
const PARALLEL_BUDGET_MS = 7_000
const MAX_CANDIDATES = 4
const HIT_TTL_MS = 10 * 60_000
const MISS_TTL_MS = 2 * 60_000

const list = (v, fallback) => {
    const out = String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    return out.length ? out : fallback
}
const baseOf = (env = {}) => String(env.GLORYTOON_BASEURL || DEFAULT_GLORYTOON_BASEURL).trim().replace(/\/+$/, '')

export const isGlorytoonEnabled = (env = {}) => ['1', 'true', 'yes', 'on'].includes(String(env.ENABLE_GLORYTOON ?? '').trim().toLowerCase())

// Nav / utility slugs of the theme that are not titles.
const NON_TITLE = new Set(['movies', 'series', 'members', 'lists', 'actors', 'blog', 'app', 'notifications', 'pricing', 'dashboard', 'contact', 'dmca', 'terms', 'faq', 'category', 'actor', 'genre', 'country', 'year', 'search', 'tag', 'author', 'page', 'feed', 'comments', 'wp-json', 'wp-content', 'wp-admin', 'wp-includes', 'login', 'register', 'sign-in', 'lost-password', 'account', 'archive', 'boxoffice', 'imdb-top-250', 'imdb-series-top-250', 'donate-to-glory', 'notification', 'apps'])

function decodeEntities(text) {
    return String(text || '')
        .replace(/&#0?38;/g, '&').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}
const stripTags = (html) => decodeEntities(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()

/** Direct MP4 download rows of a title page. */
export function parseGlorytoonRows(html) {
    const rows = []
    const seen = new Set()
    for (const m of String(html || '').matchAll(/<a\b[^>]*href="(https:\/\/dl\.glorycartoon\.com\/[^"]+\.(?:mp4|mkv))"[^>]*>([\s\S]*?)<\/a>/gi)) {
        const url = decodeEntities(m[1])
        if (seen.has(url)) continue
        seen.add(url)
        const tag = m[0]
        const label = stripTags(m[2])
        const titleAttr = (tag.match(/title="([^"]*)"/i) || [])[1] || ''
        const size = (titleAttr.match(/حجم\s*([0-9.]+\s*[GMTK]B?)/i) || [])[1] || ''
        const quality = ((label.match(/(\d{3,4})p/i) || url.match(/[._-](\d{3,4})p[._-]/i) || [])[1] || '')
        rows.push({url, quality: quality ? `${quality}p` : '', size: size.trim(), label})
    }
    return rows
}

const heightOf = (row) => Number(String(row.quality).replace(/\D/g, '')) || 0

/** Preferred resolutions first, max 4; if none match, the best available ones. */
export function pickGlorytoonRows(rows, env = {}) {
    const wanted = list(env.GLORYTOON_RESOLUTIONS, ['1080p', '720p']).map((r) => r.toLowerCase())
    const kept = []
    for (const res of wanted) {
        const hits = rows.filter((r) => String(r.quality).toLowerCase() === res)
        if (hits.length) kept.push(...hits)
    }
    if (kept.length) return kept.slice(0, 4)
    return [...rows].sort((a, b) => heightOf(b) - heightOf(a)).slice(0, 2)
}

export function toGlorytoonStream(row) {
    let filename = ''
    try { filename = decodeURIComponent(new URL(row.url).pathname.split('/').pop() || '') } catch { filename = '' }
    const facts = [row.quality, row.size].filter(Boolean).join(' · ')
    return {
        name: `${GLORYTOON_NAME}\n${row.quality}`.trim(),
        title: `${GLORYTOON_NAME} · دوبله فارسی گلوری\n${facts}\n${filename}`,
        url: row.url,
        audioType: 'dubbed',
        behaviorHints: {
            bingeGroup: `glorytoon-dubbed-${row.quality || 'x'}`,
            filename,
        },
    }
}

export const isGlorytoonStream = (s) => /^glorytoon-/.test(String(s?.behaviorHints?.bingeGroup || ''))

function postLinks(html, base) {
    const out = []
    const seen = new Set()
    for (const m of String(html || '').matchAll(/href="(?:https?:\/\/[^"/]+)?\/([a-z0-9][a-z0-9-]{1,90})\/?"/gi)) {
        const slug = m[1].toLowerCase()
        if (seen.has(slug) || NON_TITLE.has(slug)) continue
        if (/^(category|genre|country|year|tag|author|page|actor|artist|blog|movies|series)(-|\/|$)/.test(slug)) continue
        seen.add(slug)
        out.push(`${base}/${slug}`)
    }
    return out
}

/** WordPress REST search: faster than the HTML search page; returns post URLs (may be empty). */
async function restSearch(http, base, q) {
    const url = `${base}/wp-json/wp/v2/search?search=${encodeURIComponent(q)}&per_page=10&_fields=url`
    const res = await http.get(url, {timeout: SEARCH_TIMEOUT_MS, responseType: 'text', headers: {accept: 'application/json'}})
    let list = Array.isArray(res.data) ? res.data : (Array.isArray(res.data?.data) ? res.data.data : null)
    if (!list) {
        const text = String(res.data || '')
        const start = text.indexOf('[')
        const end = text.lastIndexOf(']')
        if (start < 0 || end < start) return []
        try { list = JSON.parse(text.slice(start, end + 1)) } catch { return [] }
    }
    return (Array.isArray(list) ? list : [])
        .map((item) => String(item?.url || ''))
        .filter((u) => u.startsWith(base + '/') && !NON_TITLE.has(u.slice(base.length + 1).replace(/\/+$/, '').toLowerCase()))
}

const log = (level, message, extra = {}) => {
    try { console[level === 'error' ? 'error' : 'log'](JSON.stringify({level, source: 'glorytoon', message, ...extra})) } catch { /* ignore */ }
}

const CACHE = new Map()
/** Tests: forget cached lookups. */
export function clearGlorytoonCache() { CACHE.clear() }

function fetchPage(http, url, timeoutMs) {
    return http.get(url, {timeout: timeoutMs, responseType: 'text', headers: {accept: 'text/html,application/xhtml+xml'}})
        .then((res) => String(res.data || ''))
}

/** True when the page is the requested title (IMDb id equal, or title + episode for episode pages). */
function pageMatches(page, imdbId, title, ep) {
    if (!parseGlorytoonRows(page).length) return false
    const imdb = (page.match(/imdb\.com\/title\/(tt\d+)/i) || [])[1] || ''
    if (imdbId && imdb) return imdb === imdbId
    if (!imdbId) return true
    // Episode pages on Glorytoon carry no IMDb link: accept only when the page itself names the
    // requested title (and the episode, for a series).
    const latinTitle = /[a-z]{3}/i.test(String(title || '')) ? String(title).trim().toLowerCase() : ''
    if (!latinTitle || !page.toLowerCase().includes(latinTitle)) return false
    if (ep && !ep.test(page)) return false
    return true
}

/**
 * Open the candidate pages in parallel and settle on the first one that matches. The rest are
 * ignored (their requests end on their own short timeout).
 */
function firstMatchingPage(http, candidates, imdbId, title, ep, budgetMs = PARALLEL_BUDGET_MS) {
    return new Promise((resolve) => {
        let pending = candidates.length
        let done = false
        const finish = (value) => {
            if (done) return
            done = true
            clearTimeout(timer)
            resolve(value)
        }
        const timer = setTimeout(() => finish(''), budgetMs)
        for (const candidate of candidates) {
            fetchPage(http, candidate, PAGE_TIMEOUT_MS)
                .then((page) => { if (pageMatches(page, imdbId, title, ep)) finish(page) })
                .catch(() => {})
                .finally(() => { if (--pending === 0) finish('') })
        }
    })
}

/**
 * Streams for an IMDb/TMDB title: search, open the top results in parallel, keep the page with
 * the same IMDb id, read the direct MP4 buttons. Returns up to 4 streams (1080p, 720p, …);
 * never throws on a miss. Results are cached for a few minutes.
 */
export async function glorytoonStreamsForTitle({imdbId, title, type, season, episode}, env = {}, http) {
    if (!isGlorytoonEnabled(env) || !http) return []
    const base = baseOf(env)
    const cacheKey = imdbId ? `${type || ''}|${imdbId}|${season ?? ''}|${episode ?? ''}` : ''
    if (cacheKey) {
        const hit = CACHE.get(cacheKey)
        if (hit && hit.expires > Date.now()) return hit.streams
    }
    const ep = season != null && episode != null ? new RegExp(`(?:S0?${season}\\s*E0?${episode}|فصل\\s*\\d+\\s*قسمت\\s*\\d+)`, 'i') : null
    const queries = [...new Set([title, imdbId].filter(Boolean))].slice(0, 2)
    const tried = new Set()
    let page = ''
    for (const q of queries) {
        let candidates = []
        try {
            const urls = await restSearch(http, base, q)
            candidates = urls.map((u) => u.replace(/\/+$/, '')).filter((c) => !tried.has(c)).slice(0, MAX_CANDIDATES)
        } catch (e) { log('warn', 'rest search failed', {error: String(e?.message || e)}) }
        if (!candidates.length) {
            let html = ''
            try { html = await fetchPage(http, `${base}/?s=${encodeURIComponent(q)}`, SEARCH_TIMEOUT_MS) } catch (e) { log('error', 'search failed', {error: String(e?.message || e)}) }
            candidates = postLinks(html, base).filter((c) => !tried.has(c)).slice(0, MAX_CANDIDATES)
        }
        candidates.forEach((c) => tried.add(c))
        if (!candidates.length) continue
        page = await firstMatchingPage(http, candidates, imdbId, title, ep)
        if (page) break
    }
    const streams = page ? pickGlorytoonRows(parseGlorytoonRows(page), env).map(toGlorytoonStream) : []
    if (cacheKey) CACHE.set(cacheKey, {expires: Date.now() + (streams.length ? HIT_TTL_MS : MISS_TTL_MS), streams})
    return streams
}

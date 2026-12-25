/**
 * Glorytoon (glorytoon.com): the official site of the Glory dubbing studio (گلوری).
 * Free, no login: every title page prints direct MP4 links (480p / 720p / 1080p) on
 * dl.glorycartoon.com and an optional audio-only RAR («دانلود صوت دوبله فارسی»).
 *
 * - Each lookup searches the site (/?s=<title>), keeps the page whose IMDb link matches the
 *   requested id, reads the download buttons and returns the best MP4 rows (1080p first).
 * - Files are Glory's own dubs; nothing is proxied — the links go straight to Nuvio.
 *
 * Settings (server env, never in git):
 *   ENABLE_GLORYTOON=1        turn the source on
 *   GLORYTOON_BASEURL         site base, default https://glorytoon.com
 *   GLORYTOON_RESOLUTIONS=1080p,720p   preferred resolutions (comma list)
 */
export const DEFAULT_GLORYTOON_BASEURL = 'https://glorytoon.com'
export const GLORYTOON_NAME = 'Glory'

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

const log = (level, message, extra = {}) => {
    try { console[level === 'error' ? 'error' : 'log'](JSON.stringify({level, source: 'glorytoon', message, ...extra})) } catch { /* ignore */ }
}

async function getPage(http, url) {
    const res = await http.get(url, {timeout: 15_000, responseType: 'text', headers: {accept: 'text/html,application/xhtml+xml'}})
    return String(res.data || '')
}

/**
 * Streams for an IMDb/TMDB title: search, keep the page with the same IMDb id, read the direct
 * MP4 buttons. Returns up to 4 streams (1080p, 720p, …); never throws on a miss.
 */
export async function glorytoonStreamsForTitle({imdbId, title, type, season, episode}, env = {}, http) {
    if (!isGlorytoonEnabled(env) || !http) return []
    const base = baseOf(env)
    const queries = [...new Set([title, imdbId].filter(Boolean))]
    let pageHtml = ''
    const tried = new Set()
    for (const q of queries) {
        let html
        try { html = await getPage(http, `${base}/?s=${encodeURIComponent(q)}`) } catch (e) { log('error', 'search failed', {error: String(e?.message || e)}); continue }
        const candidates = postLinks(html, base).slice(0, 6)
        // For a series episode, pages that name the episode are worth opening first.
        const ep = season != null && episode != null ? new RegExp(`(?:S0?${season}\\s*E0?${episode}|فصل\\s*\\d+\\s*قسمت\\s*\\d+)`, 'i') : null
        for (const candidate of candidates) {
            if (tried.has(candidate)) continue
            tried.add(candidate)
            let page
            try { page = await getPage(http, candidate) } catch { continue }
            const imdb = (page.match(/imdb\.com\/title\/(tt\d+)/i) || [])[1] || ''
            if (imdbId && imdb && imdb !== imdbId) continue
            if (!parseGlorytoonRows(page).length) continue
            if (!imdb && imdbId) {
                // Episode pages on Glorytoon carry no IMDb link: accept only when the page
                // itself names the requested title (and the episode, for a series).
                const latinTitle = /[a-z]{3}/i.test(String(title || '')) ? String(title).trim().toLowerCase() : ''
                if (!latinTitle || !page.toLowerCase().includes(latinTitle)) continue
                if (ep && !ep.test(page)) continue
            }
            pageHtml = page
            break
        }
        if (pageHtml) break
    }
    if (!pageHtml) return []
    const rows = parseGlorytoonRows(pageHtml)
    if (!rows.length) return []
    return pickGlorytoonRows(rows, env).map(toGlorytoonStream)
}

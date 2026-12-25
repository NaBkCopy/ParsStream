/**
 * Bolboli (bolboli.cc): a free-account mirror of the MyMoviz library (movies, series, anime),
 * with Persian-dubbed and original-language files. Needs an account cookie (PSESSD=...); a free
 * account can download the files the page marks `data-tier="free"` (below 1080p and under 1 GB,
 * e.g. 480p/720p episodes) — those rows carry a direct link on beta.rapidstorecdn.com, while
 * premium rows only link to the subscription page.
 *
 * - Each lookup searches the site (/search?q=<title>), keeps the page whose IMDb link matches
 *   the requested id, and reads the `li.t-row` rows. A row belongs to the dubbed or the original
 *   block depending on the closest `t-g-dubbed` / `t-g-original` before it; for series, the row
 *   sits inside an episode block `id="ep<season>-<episode>"` which is loaded with ?s=<season>.
 * - Only rows with a direct link are returned (premium rows are skipped). Links are minted per
 *   page view, so the page is fetched fresh on every request.
 *
 * Settings (server env, never in git):
 *   ENABLE_BOLBOLI=1          turn the source on
 *   BOLBOLI_COOKIE=...        the account's cookie header (PSESSD=...)
 *   BOLBOLI_BASEURL           site base, default https://bolboli.cc
 *   BOLBOLI_RESOLUTIONS=720p,480p   preferred resolutions (comma list)
 */
export const DEFAULT_BOLBOLI_BASEURL = 'https://bolboli.cc'
export const BOLBOLI_NAME = 'Bolboli'

const list = (v, fallback) => {
    const out = String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    return out.length ? out : fallback
}
const baseOf = (env = {}) => String(env.BOLBOLI_BASEURL || DEFAULT_BOLBOLI_BASEURL).trim().replace(/\/+$/, '')
const cookieOf = (env = {}) => String(env.BOLBOLI_COOKIE ?? '').trim()

export const isBolboliEnabled = (env = {}) => ['1', 'true', 'yes', 'on'].includes(String(env.ENABLE_BOLBOLI ?? '').trim().toLowerCase()) && Boolean(cookieOf(env))

function decodeEntities(text) {
    return String(text || '')
        .replace(/&#0?38;/g, '&').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}
const stripTags = (html) => decodeEntities(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()

/**
 * All `li.t-row` rows that carry a direct file link, tagged dubbed/original and episode.
 * Works for movie pages and for series season pages (?s=N).
 */
export function parseBolboliRows(html) {
    const src = String(html || '')
    const rows = []
    const re = /<li class="t-row"[^>]*data-lid="(\d+)"[^>]*data-state="([^"]*)"[^>]*data-tier="([^"]*)"[^>]*>([\s\S]*?)<\/li>/g
    for (const m of src.matchAll(re)) {
        const before = src.slice(0, m.index)
        const kindAt = Math.max(before.lastIndexOf('t-g-dubbed'), before.lastIndexOf('t-g-original'))
        const dubbed = kindAt >= 0 && before.lastIndexOf('t-g-dubbed') > before.lastIndexOf('t-g-original')
        const epAt = before.lastIndexOf('id="ep')
        let season = null
        let episode = null
        if (epAt >= 0) {
            const ep = before.slice(epAt).match(/^id="ep(\d+)-(\d+)"/)
            if (ep) {
                season = Number(ep[1])
                episode = Number(ep[2])
            }
        }
        const body = m[4]
        const hrefs = [...body.matchAll(/href="([^"]+)"/g)].map((h) => decodeEntities(h[1]))
        const url = hrefs.find((h) => /^https?:\/\//i.test(h) && !/bolboli\.cc\/panel/i.test(h)) || ''
        if (!url) continue
        const quality = (body.match(/class="t-q"[^>]*>([^<]+)/) || [])[1] || ''
        const format = (body.match(/class="t-fm"[^>]*>([^<]+)/) || [])[1] || ''
        const size = (body.match(/class="t-sz"[^>]*>([^<]+)/) || [])[1] || ''
        rows.push({
            id: m[1], state: m[2], tier: m[3],
            url, dubbed,
            quality: quality.trim().toLowerCase(),
            format: format.trim(),
            size: stripTags(size),
            season, episode,
        })
    }
    return rows
}

const heightOf = (row) => Number(String(row.quality).replace(/\D/g, '')) || 0
const resOf = (row) => {
    const m = String(row.quality || '').match(/(2160|1080|720|480)p/)
    return m ? `${m[1]}p` : ''
}

/** Wanted episode (series), dubbed first, preferred resolutions first, max 4 streams. */
export function pickBolboliRows(rows, {season = null, episode = null, type} = {}, env = {}) {
    let chased = rows
    if (type === 'series' && season != null && episode != null) {
        chased = rows.filter((r) => r.season != null && Number(r.season) === Number(season) && Number(r.episode) === Number(episode))
    }
    const wanted = list(env.BOLBOLI_RESOLUTIONS, ['720p', '480p']).map((r) => r.toLowerCase())
    const order = []
    for (const res of wanted) order.push(...chased.filter((r) => resOf(r) === res))
    const rest = chased.filter((r) => !order.includes(r)).sort((a, b) => heightOf(b) - heightOf(a))
    order.push(...rest)
    const out = []
    const seenRes = new Set()
    for (const r of order) {
        const key = `${r.dubbed ? 'dub' : 'orig'}-${resOf(r)}`
        if (seenRes.has(key)) continue
        seenRes.add(key)
        out.push(r)
        if (out.length >= 4) break
    }
    return out
}

export function toBolboliStream(row) {
    let filename = ''
    try { filename = decodeURIComponent(new URL(row.url).pathname.split('/').pop() || '') } catch { filename = '' }
    const facts = [resOf(row), row.size].filter(Boolean).join(' · ')
    const kindFa = row.dubbed ? 'دوبله فارسی' : 'زبان اصلی'
    const stream = {
        name: `${BOLBOLI_NAME}\n${resOf(row)}`.trim(),
        title: `${BOLBOLI_NAME} · ${kindFa}\n${facts}\n${filename}`,
        url: row.url,
        behaviorHints: {
            bingeGroup: `bolboli-${row.dubbed ? 'dub' : 'orig'}-${resOf(row) || 'x'}`,
            filename,
        },
    }
    if (row.dubbed) stream.audioType = 'dubbed'
    return stream
}

export const isBolboliStream = (s) => /^bolboli-/.test(String(s?.behaviorHints?.bingeGroup || ''))

function titleLinks(html, base) {
    const out = []
    const seen = new Set()
    for (const m of String(html || '').matchAll(/href="(\/(?:movies|tvshows|anime|korean)\/\d+\/[a-z0-9-]+)"/gi)) {
        if (seen.has(m[1])) continue
        seen.add(m[1])
        out.push(`${base}${m[1]}`)
    }
    return out
}

const log = (level, message, extra = {}) => {
    try { console[level === 'error' ? 'error' : 'log'](JSON.stringify({level, source: 'bolboli', message, ...extra})) } catch { /* ignore */ }
}

async function getPage(http, url, env) {
    const res = await http.get(url, {timeout: 15_000, responseType: 'text', headers: {cookie: cookieOf(env), accept: 'text/html,application/xhtml+xml'}})
    return String(res.data || '')
}

/**
 * Streams for an IMDb/TMDB title: search, keep the page with the same IMDb id, read the free
 * rows (dubbed first). Returns up to 4 streams; never logs the cookie.
 */
export async function bolboliStreamsForTitle({imdbId, title, type, season, episode}, env = {}, http) {
    if (!isBolboliEnabled(env) || !http) return []
    const base = baseOf(env)
    let html
    try { html = await getPage(http, `${base}/search?q=${encodeURIComponent(title || imdbId || '')}`, env) } catch (e) { log('error', 'search failed', {error: String(e?.message || e)}); return [] }
    const candidates = titleLinks(html, base).slice(0, 6)
    let pageUrl = ''
    for (const candidate of candidates) {
        if (type === 'series' && !/\/tvshows\//.test(candidate)) continue
        if (type === 'movie' && /\/tvshows\//.test(candidate)) continue
        let page
        try { page = await getPage(http, candidate, env) } catch { continue }
        const imdb = (page.match(/imdb\.com\/title\/(tt\d+)/i) || [])[1] || ''
        if (imdbId && imdb && imdb !== imdbId) continue
        if (!imdb && imdbId) continue
        pageUrl = candidate
        break
    }
    if (!pageUrl) return []
    let pageHtml
    try { pageHtml = type === 'series' && season != null ? await getPage(http, `${pageUrl}?s=${Number(season)}`, env) : await getPage(http, pageUrl, env) } catch (e) { log('error', 'page failed', {error: String(e?.message || e)}); return [] }
    if (type === 'series' && season != null && episode != null && !new RegExp(`id="ep${Number(season)}-${Number(episode)}"`).test(pageHtml)) {
        // the season page may not have been the requested one — fall back to the base page
        try { pageHtml = await getPage(http, pageUrl, env) } catch { /* keep as is */ }
    }
    const rows = parseBolboliRows(pageHtml)
    if (!rows.length) { log('warn', 'no free rows (cookie expired?)', {page: pageUrl}); return [] }
    return pickBolboliRows(rows, {season, episode, type}, env).map(toBolboliStream)
}

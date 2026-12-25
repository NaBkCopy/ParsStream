/**
 * FilmKio (filmkio.run): Persian-dubbed and Persian-subtitled movies and series on a WordPress
 * site, played from FilmKio's own file hosts.
 *
 * - The site's title pages (https://filmkio.run/<slug>/) list every download row with its edition
 *   (dubbed, hardsub, softsub, ...), quality ("BluRay 1080p"), size, encoder and a signed direct
 *   link (s1.dlserfes.info / s2-dlserfes.filmcdn.site ...?md5=..&u=..&expires=..). The signature
 *   lasts ~12 hours and works without cookies, but the links themselves are only printed for a
 *   signed-in account, so this is a VIP source.
 * - Each lookup searches the site (/?s=<title>), keeps the page whose IMDb link matches the
 *   requested id, reads the download box and returns the best 1080p rows (dubbed first).
 *
 * Settings (server env, never in git):
 *   ENABLE_FILMKIO=1          turn the source on
 *   FILMKIO_COOKIE=...        the account's logged-in cookies (wordpress_logged_in_..., wordpress_sec_...)
 *   FILMKIO_RESOLUTIONS=1080p preferred resolutions (comma list); a title without any of them gets
 *                             its best resolution instead
 *   FILMKIO_EDITIONS=dubbed,hard,soft,exclusive  edition preference order
 *   FILMKIO_BASEURL           site base, default https://filmkio.run
 *   FILMKIO_TORBOX=1          TorBox speed-up (needs TORBOX_API_KEY): a file TorBox already holds
 *                             gets an extra, faster TorBox link on top; a missing one is queued
 *   FILMKIO_TORBOX_QUEUE=1    queue missing files (0 = only use what TorBox already has)
 */
import {fileNameOf, findWebDownload, hasTorboxKey, torboxDownloadLink, torboxQueue, torboxWebList} from './lib/torbox.js'

export const DEFAULT_FILMKIO_BASEURL = 'https://filmkio.run'
export const FILMKIO_NAME = 'FilmKio'

const list = (v, fallback) => {
    const out = String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    return out.length ? out : fallback
}
const baseOf = (env = {}) => String(env.FILMKIO_BASEURL || DEFAULT_FILMKIO_BASEURL).trim().replace(/\/+$/, '')
const cookieOf = (env = {}) => String(env.FILMKIO_COOKIE ?? '').trim()

export const isFilmkioEnabled = (env = {}) => ['1', 'true', 'yes', 'on'].includes(String(env.ENABLE_FILMKIO ?? '').trim().toLowerCase()) && Boolean(cookieOf(env))

// Nav / utility pages of the theme that are not titles.
const NON_TITLE = new Set(['movies', 'series', 'members', 'lists', 'artists', 'blog', 'app', 'notifications', 'pricing', 'dashboard', 'contact', 'dmca', 'terms', 'faq', 'category', 'actor', 'genre', 'country', 'year', 'search', 'tag', 'author', 'page', 'feed', 'comments', 'wp-json', 'wp-content', 'wp-admin', 'wp-includes', 'sign-in', 'lost-password', 'account', 'archive', 'boxoffice', 'top-imdb', 'collections', 'play', 'download'])

const EDITION_FA = {dubbed: 'دوبله فارسی', hard: 'هاردساب', soft: 'زیرنویس', exclusive: 'اختصاصی فیلم‌کیو', none: 'بدون زیرنویس'}

function decodeEntities(text) {
    return String(text || '')
        .replace(/&#0?38;/g, '&').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}

function fieldValue(chunk, field) {
    const m = chunk.match(new RegExp(`data-download-field="${field}"[^>]*>.*?class="value"[^>]*>([^<]*)<`))
    return m ? m[1].trim() : ''
}

/** The download rows of a title page's download box. */
export function parseDownloadBox(html) {
    const start = html.indexOf('id="download_box"')
    const box = start >= 0 ? html.slice(start) : ''
    const isSeries = /data-postType="series"/.test(html.slice(Math.max(0, start - 200), start + 200))
    const rows = []
    if (isSeries) {
        const parts = box.split(/<div class="row_quality\b/).slice(1)
        for (const chunk of parts) {
            const edition = (chunk.match(/data-edition="([^"]+)"/) || [])[1] || 'soft'
            const quality = fieldValue(chunk, 'quality')
            const size = fieldValue(chunk, 'size')
            const encoder = fieldValue(chunk, 'encoder')
            for (const m of chunk.matchAll(/<a[^>]+href="([^"]*?\.(?:mkv|mp4)\?[^"]+)"[^>]*>([^<]*)</g)) {
                const url = decodeEntities(m[1])
                const ep = url.match(/S(\d{1,2})[ .]?E(\d{1,3})/i)
                rows.push({
                    edition, quality, size, encoder, url,
                    season: ep ? Number(ep[1]) : null,
                    episode: ep ? Number(ep[2]) : null,
                    label: String(m[2] || '').trim(),
                })
            }
        }
        return rows
    }
    const parts = box.split(/<div class="download_row\b/).slice(1)
    for (const chunk of parts) {
        const edition = (chunk.match(/data-edition="([^"]+)"/) || [])[1] || 'soft'
        const href = chunk.match(/<a[^>]+href="([^"]*?\.(?:mkv|mp4)\?[^"]+)"[^>]*>/)
        if (!href) continue
        rows.push({
            edition,
            quality: fieldValue(chunk, 'quality'),
            size: fieldValue(chunk, 'size'),
            encoder: fieldValue(chunk, 'encoder'),
            url: decodeEntities(href[1]),
            season: null,
            episode: null,
            label: '',
        })
    }
    return rows
}

const resOf = (row) => {
    const m = `${row.quality} ${row.url}`.match(/\b(2160|1080|720|480)p\b/i)
    return m ? `${m[1]}p` : ''
}
const heightOf = (row) => Number(String(resOf(row)).replace(/\D/g, '')) || 0

/** Keep the wanted episodes and the preferred resolutions; dubbed rows first, then best. */
export function pickRows(rows, {season = null, episode = null} = {}, env = {}) {
    const resolutions = list(env.FILMKIO_RESOLUTIONS, ['1080p']).map((r) => r.toLowerCase())
    const editions = list(env.FILMKIO_EDITIONS, ['dubbed', 'hard', 'soft', 'exclusive', 'none'])
    const editionRank = (e) => { const i = editions.indexOf(String(e || '').toLowerCase()); return i >= 0 ? i : editions.length }
    let eps = rows
    if (season != null && episode != null) eps = rows.filter((r) => r.season == null || (Number(r.season) === Number(season) && Number(r.episode) === Number(episode)))
    const kept = []
    for (const wanted of resolutions) {
        const hits = eps.filter((r) => resOf(r).toLowerCase() === wanted)
        if (hits.length) kept.push(...hits)
    }
    if (!kept.length) {
        const best = Math.max(0, ...eps.map(heightOf))
        kept.push(...eps.filter((r) => heightOf(r) === best))
    }
    return kept
        .sort((a, b) => editionRank(a.edition) - editionRank(b.edition) || heightOf(b) - heightOf(a))
        .slice(0, 6)
}

// FilmKio's second file server (s2-dlserfes.filmcdn.site -> s2.dlserfes.info) is far too slow to
// play from most of the time (10-25 KB/s on 2026-12-25), unlike s1.
const isSlowHost = (url) => { try { return /^s2[.-]/i.test(new URL(url).hostname) } catch { return false } }

export function toStream(row) {
    const edition = String(row.edition || '').toLowerCase()
    const dubbed = edition === 'dubbed'
    let filename = ''
    try { filename = decodeURIComponent(new URL(row.url).pathname.split('/').pop()) } catch { filename = '' }
    const facts = [row.quality, row.encoder, row.size].filter(Boolean).join(' · ')
    const stream = {
        name: `${FILMKIO_NAME}\n${resOf(row) || ''}`.trim(),
        title: `${FILMKIO_NAME} · ${EDITION_FA[edition] || edition}\n${facts}\n${filename}`,
        url: row.url,
        behaviorHints: {
            bingeGroup: `filmkio-${edition}-${resOf(row) || 'x'}`,
            filename,
        },
    }
    if (dubbed) stream.audioType = 'dubbed'
    if (isSlowHost(row.url)) stream.slow = true
    return stream
}

const on = (v, fallback) => { const t = String(v ?? '').trim().toLowerCase(); return t ? ['1', 'true', 'yes', 'on'].includes(t) : fallback }
export const isFilmkioTorboxEnabled = (env = {}) => on(env.FILMKIO_TORBOX, false) && hasTorboxKey(env)

/** The same row played from TorBox's CDN. */
export function toTorboxStream(row, link) {
    const {slow, ...stream} = toStream(row)
    const edition = String(row.edition || '').toLowerCase()
    return {
        ...stream,
        name: `${FILMKIO_NAME} ⚡
${resOf(row) || ''}`.trim(),
        title: stream.title.replace(`${FILMKIO_NAME} · `, `${FILMKIO_NAME} · TorBox · `),
        url: link,
        behaviorHints: {...stream.behaviorHints, bingeGroup: `filmkio-torbox-${edition}-${resOf(row) || 'x'}`},
    }
}

/** The row of the next episode with the same edition and quality (series only). */
function nextEpisodeRow(rows, row) {
    if (row?.season == null) return null
    return rows.find((r) => r.edition === row.edition && r.quality === row.quality && Number(r.season) === Number(row.season) && Number(r.episode) === Number(row.episode) + 1) || null
}

/**
 * TorBox links for the picked rows TorBox already holds (put before the direct links), and queue
 * the first missing row plus the next episode so they are fast next time. Never throws.
 */
async function withTorbox(picked, rows, env, http) {
    let list
    try { list = await torboxWebList(env, http) } catch (e) { log('warn', 'torbox list failed', {error: String(e?.message || e)}); return picked.map(toStream) }
    const fast = []
    const missing = []
    for (const row of picked) {
        const hit = findWebDownload(list, fileNameOf(row.url))
        if (!hit) { missing.push(row); continue }
        if (!hit.ready) continue
        try {
            const link = await torboxDownloadLink(env, http, hit.item.id, hit.file?.id)
            if (link) fast.push(toTorboxStream(row, link))
        } catch (e) { log('warn', 'torbox link failed', {error: String(e?.message || e)}) }
    }
    if (on(env.FILMKIO_TORBOX_QUEUE, true)) {
        const queue = [missing[0], nextEpisodeRow(rows, picked[0])]
            .filter((r) => r && !findWebDownload(list, fileNameOf(r.url)))
        for (const row of [...new Set(queue)]) {
            const name = fileNameOf(row.url)
            torboxQueue(env, http, row.url, name)
                .then((id) => log('log', id ? 'torbox queued' : 'torbox refused', {file: name}))
                .catch((e) => log('warn', 'torbox queue failed', {file: name, error: String(e?.message || e)}))
        }
    }
    return [...fast, ...picked.map(toStream)]
}

export const isFilmkioStream = (s) => /^filmkio-/.test(String(s?.behaviorHints?.bingeGroup || ''))

function titleSlugs(html, base) {
    const out = []
    const seen = new Set()
    for (const m of html.matchAll(/href="(?:https?:\/\/[^"/]+)?\/(?:(movies|series)\/)?([a-z0-9][a-z0-9-]{1,80})\/"/gi)) {
        const kind = m[1] ? `${m[1].toLowerCase()}/` : ''
        const slug = m[2].toLowerCase()
        const key = `${kind}${slug}`
        if (seen.has(key) || NON_TITLE.has(slug) || /^(category|genre|country|year|tag|author|page|actor|artist|blog|movies|series)(-|\/|$)/.test(slug)) continue
        seen.add(key)
        out.push(`${base}/${kind}${slug}/`)
    }
    return out
}

const log = (level, message, extra = {}) => {
    try { console[level === 'error' ? 'error' : 'log'](JSON.stringify({level, source: 'filmkio', message, ...extra})) } catch { /* ignore */ }
}

async function getPage(http, url, env) {
    const res = await http.get(url, {timeout: 15_000, responseType: 'text', headers: {cookie: cookieOf(env), accept: 'text/html,application/xhtml+xml'}})
    return String(res.data || '')
}

/**
 * Streams for an IMDb/TMDB title: search the site, keep the page with the same IMDb id, read the
 * signed download links. Returns up to 4 streams; never logs the cookie.
 */
export async function filmkioStreamsForTitle({imdbId, title, type, season, episode}, env = {}, http) {
    if (!isFilmkioEnabled(env) || !http) return []
    const base = baseOf(env)
    const queries = [...new Set([title, imdbId].filter(Boolean))]
    let slugUrl = ''
    let pageHtml = ''
    for (const q of queries) {
        let html
        try { html = await getPage(http, `${base}/?s=${encodeURIComponent(q)}`, env) } catch (e) { log('error', 'search failed', {error: String(e?.message || e)}); continue }
        const slugs = titleSlugs(html, base).slice(0, 8)
        for (const candidate of slugs) {
            let page
            try { page = await getPage(http, candidate, env) } catch { continue }
            const imdb = (page.match(/imdb\.com\/title\/(tt\d+)/) || [])[1] || ''
            if (imdbId && imdb && imdb !== imdbId) continue
            if (!imdb && !html.includes(encodeURIComponent(q))) continue
            slugUrl = candidate
            pageHtml = page
            break
        }
        if (pageHtml) break
    }
    if (!pageHtml) return []
    if (type === 'series' && !/data-postType="series"/.test(pageHtml)) return []
    const rows = parseDownloadBox(pageHtml)
    if (!rows.length) { log('warn', 'no download rows (cookie expired or no subscription?)', {slug: slugUrl}); return [] }
    const picked = pickRows(rows, type === 'series' ? {season, episode} : {}, env)
    if (isFilmkioTorboxEnabled(env) && picked.length) return withTorbox(picked, rows, env, http)
    return picked.map(toStream)
}

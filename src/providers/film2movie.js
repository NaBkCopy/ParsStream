/**
 * Film2Movie (film2movie.asia): large Persian-dub library (movies and series), no login.
 * Lookup: WordPress REST search by English title, then the post page is checked for the same
 * IMDb id and its Farsi-dubbed download links are listed (cdn.ftk.pw / dlNN.ftk.pw).
 * The ftk.pw HTTPS certificate is expired, so media links are rewritten per FILM2MOVIE_MEDIA:
 *   'http'  -> plain http:// on the same host (default)
 *   'relay' -> the Vercel relay (/api/f2mstream), which skips TLS checks for ftk.pw only
 *   'direct'-> unchanged https://
 */
export const DEFAULT_FILM2MOVIE_BASEURL = 'https://www.film2movie.asia'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
// Iranian CDN that answers only inside Iran.
const SKIP_HOSTS = /(^|\.)upera\.tv$/i

const flagOn = (v) => ['1', 'true', 'yes', 'on'].includes(String(v ?? '').trim().toLowerCase())
export const isFilm2movieEnabled = (env = {}) => flagOn(env.ENABLE_FILM2MOVIE)
const baseOf = (env = {}) => String(env.FILM2MOVIE_BASEURL || DEFAULT_FILM2MOVIE_BASEURL).trim().replace(/\/+$/, '')

const norm = (s) => String(s || '').toLowerCase().replace(/&#8217;|'/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
const decode = (s) => String(s || '').replace(/&#8211;/g, '-').replace(/&#8217;/g, "'").replace(/&amp;/g, '&')

const cache = new Map()
async function cached(key, ttlMs, fn) {
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < ttlMs) return hit.data
    const data = await fn()
    cache.set(key, {at: Date.now(), data})
    if (cache.size > 300) cache.delete(cache.keys().next().value)
    return data
}

export const isFtkHost = (host) => /(^|\.)ftk\.pw$/i.test(String(host || ''))

export function film2movieMediaUrl(url, env = {}) {
    let u
    try { u = new URL(url) } catch { return url }
    if (!isFtkHost(u.hostname)) return url
    const mode = String(env.FILM2MOVIE_MEDIA || 'http').trim().toLowerCase()
    if (mode === 'direct') return url
    if (mode === 'relay') {
        const relay = String(env.FILM2MOVIE_RELAY_URL || '').trim()
        if (relay) return `${relay}${relay.includes('?') ? '&' : '?'}u=${encodeURIComponent(url)}`
    }
    u.protocol = 'http:'
    return u.toString()
}

/** All media links on a post page. */
export function extractMediaLinks(html) {
    return [...new Set([...String(html || '').matchAll(/https?:\/\/[^"'\s<>]+?\.(?:mp4|mkv)(?:\?[^"'\s<>]*)?(?=["'\s<>])/gi)].map((m) => m[0]))]
}

export const extractImdbId = (html) => (String(html || '').match(/imdb\.com\/title\/(tt\d+)/i) || [])[1] || null

export const isDubLink = (url) => /Farsi\.?Dub|\/Dub\/|\.Dubbed\./i.test(url) && !/trailer/i.test(url)

const qualityOf = (url) => (String(url).match(/(2160|1080|720|576|480|360|240)p/i) || [])[1]
const pad = (n) => String(n).padStart(2, '0')

/** Keep the dubbed links for one episode (or the movie), best quality first. */
export function pickDubLinks(links, season = null, episode = null) {
    let out = links.filter(isDubLink)
    try { out = out.filter((u) => !SKIP_HOSTS.test(new URL(u).hostname)) } catch { /* keep */ }
    if (season != null && episode != null) {
        const re = new RegExp(`S${pad(season)}[._ -]?E${pad(episode)}(?!\\d)`, 'i')
        out = out.filter((u) => re.test(decodeURIComponent(u)))
    }
    return out.sort((a, b) => (Number(qualityOf(b)) || 0) - (Number(qualityOf(a)) || 0))
}

async function searchPosts(title, env, httpClient) {
    const url = `${baseOf(env)}/wp-json/wp/v2/posts?search=${encodeURIComponent(title)}&per_page=10&_fields=id,link,title`
    return cached(`s:${url}`, 30 * 60_000, async () => {
        const res = await httpClient.get(url, {timeout: 10_000, headers: {'User-Agent': UA, Accept: 'application/json'}})
        let data = res?.data
        if (typeof data === 'string') { try { data = JSON.parse(data) } catch { data = [] } }
        return Array.isArray(data) ? data : []
    })
}

async function postPage(link, httpClient) {
    return cached(`p:${link}`, 3 * 3600_000, async () => {
        const res = await httpClient.get(link, {timeout: 12_000, headers: {'User-Agent': UA, Accept: 'text/html'}})
        return typeof res?.data === 'string' ? res.data : ''
    })
}

const cleanTitle = (title) => String(title || '').replace(/\s*\(\d{4}\)\s*$/, '').trim()

/** Candidate posts for a title: download posts of the right kind whose title contains the name. */
export function rankPosts(posts, title, type, year = null) {
    const want = norm(cleanTitle(title))
    const kind = type === 'movie' ? 'دانلود فیلم' : 'دانلود سریال'
    return posts
        .map((p) => ({link: p.link, title: decode(p.title?.rendered || '')}))
        .filter((p) => p.title.includes(kind) && norm(p.title).includes(want))
        .sort((a, b) => {
            const ya = year && a.title.includes(String(year)) ? 1 : 0
            const yb = year && b.title.includes(String(year)) ? 1 : 0
            return yb - ya || norm(a.title).length - norm(b.title).length
        })
}

export async function film2movieStreamsForTitle({imdbId, title, year, type, season, episode}, env, httpClient) {
    if (!isFilm2movieEnabled(env) || !title) return []
    const name = cleanTitle(title)
    const posts = rankPosts(await searchPosts(name, env, httpClient), name, type === 'movie' ? 'movie' : 'series', year).slice(0, 3)
    for (const post of posts) {
        const html = await postPage(post.link, httpClient).catch(() => '')
        const pageImdb = extractImdbId(html)
        if (imdbId && pageImdb && pageImdb !== imdbId) continue
        if (imdbId && !pageImdb) continue
        const links = pickDubLinks(extractMediaLinks(html), type === 'movie' ? null : season, type === 'movie' ? null : episode)
        if (!links.length) continue
        return links.slice(0, 6).map((url) => {
            const q = qualityOf(url)
            const hevc = /x265|HEVC/i.test(url)
            return {
                name: 'Film2Movie',
                title: `Film2Movie · دوبله فارسی\n${q ? `${q}p` : ''}${hevc ? ' HEVC' : ''} · ${decodeURIComponent(url.split('/').pop().split('?')[0])}`,
                url: film2movieMediaUrl(url, env),
                behaviorHints: {notWebReady: true, bingeGroup: `film2movie-${q || 'x'}`},
            }
        })
    }
    return []
}

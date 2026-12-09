/**
 * CartoonFlix (cartoonflix.ir): Persian-dubbed cartoons, animated films and anime.
 * Open WordPress REST API; recent posts use the IMDb id as slug (tt123, tt123-2 for another dub).
 * Download links are Gapfilm partner URLs that play outside Iran.
 */
import {load} from 'cheerio/slim'

export const CARTOONFLIX_PREFIX = 'cartoonflix:'
export const DEFAULT_CARTOONFLIX_BASEURL = 'https://cartoonflix.ir'
export const CARTOONFLIX_MOVIE_CATALOG_ID = 'cartoonflix_movies'
export const CARTOONFLIX_SERIES_CATALOG_ID = 'cartoonflix_series'
const TYPE_TERM = {movie: 995, series: 48}
const QUALITY = {5: '1080p', 4: '720p', 3: '480p', 2: '360p', 1: '240p'}
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const PAGE_SIZE = 40

const flagOn = (v) => ['1', 'true', 'yes', 'on'].includes(String(v ?? '').trim().toLowerCase())
export const isCartoonflixEnabled = (env = {}) => flagOn(env.ENABLE_CARTOONFLIX)
export const cartoonflixBase = (env = {}) => String(env.CARTOONFLIX_BASEURL || DEFAULT_CARTOONFLIX_BASEURL).trim().replace(/\/+$/, '')

const decode = (s) => load(`<p>${s ?? ''}</p>`)('p').text().trim()
export const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

const cache = new Map()
async function getJson(url, httpClient, ttlMs = 10 * 60_000) {
    const hit = cache.get(url)
    if (hit && Date.now() - hit.at < ttlMs) return hit.data
    const res = await httpClient.get(url, {timeout: 12_000, headers: {'User-Agent': UA, Accept: 'application/json'}})
    const data = typeof res?.data === 'string' ? JSON.parse(res.data) : res?.data
    cache.set(url, {at: Date.now(), data})
    if (cache.size > 200) cache.delete(cache.keys().next().value)
    return data
}
async function getHtml(url, httpClient) {
    const hit = cache.get(url)
    if (hit && Date.now() - hit.at < 10 * 60_000) return hit.data
    const res = await httpClient.get(url, {timeout: 15_000, headers: {'User-Agent': UA, Accept: 'text/html'}})
    const data = typeof res?.data === 'string' ? res.data : ''
    cache.set(url, {at: Date.now(), data})
    return data
}

const FIELDS = '_fields=id,slug,title,content,type_of_post,yoast_head_json.og_image'
const posterOf = (p) => p?.yoast_head_json?.og_image?.[0]?.url || undefined
const typeOf = (p) => (Array.isArray(p?.type_of_post) && p.type_of_post.includes(TYPE_TERM.series) ? 'series' : 'movie')
const nameOf = (p) => decode(p?.title?.rendered)

/** English name and year from text like "... (Bungo Stray Dogs 2016) ..." or "... Steps (2026) ...". */
export function englishNameOf(post) {
    const text = decode(post?.content?.rendered || '')
    const m = text.match(/\(([A-Za-z0-9][A-Za-z0-9 :'&!?.,-]{1,80}?)\s+((?:19|20)\d{2})\)/)
        || text.match(/([A-Za-z0-9][A-Za-z0-9 :'&!?.,-]{1,80}?)\s+\(((?:19|20)\d{2})\)/)
    return m ? {name: m[1].trim(), year: Number(m[2])} : null
}

export function cartoonflixManifestCatalogs(env = {}, lang = 'fa') {
    if (!isCartoonflixEnabled(env)) return []
    const en = String(lang || '').toLowerCase().startsWith('en')
    return [
        {id: CARTOONFLIX_MOVIE_CATALOG_ID, type: 'movie', name: en ? 'CartoonFlix Dubbed Animation' : 'کارتون فلیکس — انیمیشن دوبله', extra: [{name: 'skip'}, {name: 'search'}]},
        {id: CARTOONFLIX_SERIES_CATALOG_ID, type: 'series', name: en ? 'CartoonFlix Dubbed Cartoons & Anime' : 'کارتون فلیکس — کارتون و انیمه دوبله', extra: [{name: 'skip'}, {name: 'search'}]},
    ]
}

export async function cartoonflixListCatalog(catalogId, search, env, httpClient, skip = 0) {
    if (!isCartoonflixEnabled(env)) return {metas: []}
    const type = catalogId === CARTOONFLIX_SERIES_CATALOG_ID ? 'series' : 'movie'
    const page = Math.floor((Number(skip) || 0) / PAGE_SIZE) + 1
    const q = String(search || '').trim()
    const url = `${cartoonflixBase(env)}/wp-json/wp/v2/posts?type_of_post=${TYPE_TERM[type]}&per_page=${PAGE_SIZE}&page=${page}${q ? `&search=${encodeURIComponent(q)}` : ''}&${FIELDS}`
    let posts = []
    try { posts = await getJson(url, httpClient) } catch { posts = [] }
    return {
        metas: (Array.isArray(posts) ? posts : []).map((p) => ({
            id: `${CARTOONFLIX_PREFIX}${p.id}`,
            type,
            name: nameOf(p),
            poster: posterOf(p),
            posterShape: 'poster',
        })),
    }
}

function parseId(id) {
    const m = String(id || '').match(/^cartoonflix:(\d+)(?::(\d+):(\d+))?$/)
    return m ? {postId: m[1], season: m[2] ? Number(m[2]) : null, episode: m[3] ? Number(m[3]) : null} : null
}

/** Download links on a post page: [{season, episode, quality, url}] (season/episode null for films). */
export function parseDownloads(html) {
    const $ = load(html || '')
    const out = []
    const linkInfo = (a) => {
        const url = String($(a).attr('href') || '').replace(/&amp;/g, '&')
        if (!/gapfilm\.ir\/download\//i.test(url)) return null
        const q = url.match(/[?&]quality=(\d)/)?.[1]
        const label = $(a).text().match(/(\d{3,4}p)/i)?.[1]
        return {url, quality: label || QUALITY[q] || null}
    }
    const panes = $('.tab-pane[id^="s"]').filter((_, el) => /^s\d+$/.test($(el).attr('id') || ''))
    if (panes.length) {
        panes.each((_, pane) => {
            const season = Number($(pane).attr('id').slice(1))
            const items = $(pane).find('.download_item').toArray()
            const labels = items.map((item) => Number($(item).find('.download_info').text()
                .replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).match(/قسمت\s*(\d+)/)?.[1]) || 0)
            // Some shows number episodes across seasons (S5 = 50-61); Stremio wants 1..n per season.
            const useIndex = labels.some((n) => !n || n > items.length)
            items.forEach((item, i) => {
                const episode = useIndex ? i + 1 : labels[i]
                $(item).find('a[href]').each((__, a) => {
                    const info = linkInfo(a)
                    if (info) out.push({season, episode, ...info})
                })
            })
        })
        return out
    }
    $('a[href*="gapfilm.ir/download/"]').each((_, a) => {
        const info = linkInfo(a)
        if (info) out.push({season: null, episode: null, ...info})
    })
    return out
}

const dubOf = (post) => nameOf(post).match(/دوبله\s+[^–-]+$/)?.[0]?.trim() || null

async function getPost(postId, env, httpClient) {
    return getJson(`${cartoonflixBase(env)}/wp-json/wp/v2/posts/${postId}?${FIELDS}`, httpClient)
}

export async function cartoonflixGetMeta(id, env, httpClient) {
    const parsed = parseId(id)
    if (!parsed || !isCartoonflixEnabled(env)) return null
    const post = await getPost(parsed.postId, env, httpClient)
    if (!post?.id) return null
    const type = typeOf(post)
    const eng = englishNameOf(post)
    const meta = {
        id: `${CARTOONFLIX_PREFIX}${post.id}`,
        type,
        name: nameOf(post),
        poster: posterOf(post),
        background: posterOf(post),
        description: [eng ? `${eng.name} (${eng.year})` : null, 'دوبله فارسی · CartoonFlix'].filter(Boolean).join('\n'),
        releaseInfo: eng?.year ? String(eng.year) : undefined,
    }
    if (type === 'series') {
        const html = await getHtml(`${cartoonflixBase(env)}/?p=${post.id}`, httpClient)
        const eps = new Map()
        for (const l of parseDownloads(html)) {
            if (l.season == null) continue
            eps.set(`${l.season}:${l.episode}`, {season: l.season, episode: l.episode})
        }
        meta.videos = [...eps.values()].sort((a, b) => a.season - b.season || a.episode - b.episode).map((v) => ({
            id: `${meta.id}:${v.season}:${v.episode}`,
            title: `Episode ${v.episode}`,
            season: v.season,
            episode: v.episode,
        }))
    }
    return {meta}
}

// File hosts that only answer from Iranian networks: from abroad the TLS handshake stalls until
// the player gives up (salamcinama's CDN, seen on older posts such as Frozen 2013).
const IRAN_ONLY_HOSTS = ['salamcinama.ir']
export function isIranOnlyUrl(url) {
    let host = ''
    try { host = new URL(url).hostname.toLowerCase() } catch { return false }
    return IRAN_ONLY_HOSTS.some((d) => host === d || host.endsWith(`.${d}`))
}

/** Playable sources on a /playonline/ page: Gapfilm HLS for series, direct MP4s for films. */
export function parsePlayerSources(html) {
    const text = String(html || '').replace(/\\\//g, '/')
    const labels = new Map()
    const fb = text.match(/qualityFallbackLinks\s*=\s*JSON\.parse\('(.*?)'\)/)
    if (fb) {
        try {
            for (const item of JSON.parse(fb[1])) labels.set(String(item.url), String(item.html || ''))
        } catch { /* ignore */ }
    }
    const urls = [...new Set(text.match(/https?:\/\/[^"'\s<>\\]+\.(?:m3u8|mp4|mkv)(?:\?[^"'\s<>\\]*)?/gi) || [])]
    return urls
        .filter((u) => !/gapfilm\.ir\/download\//i.test(u) && !isIranOnlyUrl(u))
        .map((url) => ({
            url,
            hls: /\.m3u8/i.test(url),
            quality: labels.get(url) || url.match(/(\d{3,4}p)/i)?.[1] || null,
        }))
}

async function streamsForPost(post, season, episode, env, httpClient) {
    const base = cartoonflixBase(env)
    const page = season == null
        ? `${base}/playonline/?id=${post.id}&row=1`
        : `${base}/playonline/?id=${post.id}&season=${season}&ep=${episode}`
    const sources = parsePlayerSources(await getHtml(page, httpClient))
    const dub = dubOf(post)
    const rank = (x) => (x.hls ? 9999 : Number(String(x.quality || '').replace(/\D/g, '')) || 0)
    return sources.sort((a, b) => rank(b) - rank(a)).map((x) => ({
        name: `CartoonFlix\n${x.hls ? 'Auto' : x.quality || ''}`.trim(),
        // "1080p" first so the list ranks the adaptive stream with the best files, not as 240p.
        title: ['CartoonFlix', [x.hls ? '1080p · HLS (auto quality)' : x.quality, 'دوبله فارسی', dub].filter(Boolean).join(' · ')].join('\n'),
        url: x.url,
        audioType: 'dubbed',
        behaviorHints: {bingeGroup: 'cartoonflix'},
    }))
}

export async function cartoonflixGetStreams(id, env, httpClient) {
    const parsed = parseId(id)
    if (!parsed || !isCartoonflixEnabled(env)) return {streams: []}
    const post = await getPost(parsed.postId, env, httpClient)
    if (!post?.id) return {streams: []}
    const isSeries = typeOf(post) === 'series'
    return {streams: await streamsForPost(post, isSeries ? parsed.season : null, isSeries ? parsed.episode : null, env, httpClient)}
}

/** Streams for a normal IMDb title: posts whose slug is the IMDb id, else an exact English-name match. */
export async function cartoonflixStreamsForTitle({imdbId, title, year, type, season, episode}, env, httpClient) {
    if (!isCartoonflixEnabled(env)) return []
    const base = cartoonflixBase(env)
    const want = type === 'series' ? 'series' : 'movie'
    // Both lookups at once: each request to the site takes a second or two from the Worker.
    const asList = (x) => (Array.isArray(x) ? x : [])
    const [bySlug, bySearch] = await Promise.all([
        imdbId ? getJson(`${base}/wp-json/wp/v2/posts?slug=${[imdbId, `${imdbId}-2`, `${imdbId}-3`].join(',')}&${FIELDS}`, httpClient).catch(() => []) : [],
        title ? getJson(`${base}/wp-json/wp/v2/posts?search=${encodeURIComponent(title)}&per_page=10&${FIELDS}`, httpClient).catch(() => []) : [],
    ])
    // A title can have two posts: an old one under the IMDb slug and a newer one (Persian slug)
    // with another provider. Frozen (2013): the slug post's files are on an Iran-only CDN, the
    // newer post plays from Gapfilm. Take both; name matches first, they are the newer posts.
    const byName = asList(bySearch).filter((p) => {
        const eng = englishNameOf(p)
        return eng && norm(eng.name) === norm(title) && (!year || !eng.year || Math.abs(eng.year - year) <= 1)
    })
    const seen = new Set()
    const posts = [...byName, ...asList(bySlug)]
        .filter((p) => p?.id && !seen.has(p.id) && seen.add(p.id) && typeOf(p) === want)
        .slice(0, 4)
    const all = await Promise.all(posts.map((p) => streamsForPost(p, want === 'series' ? Number(season) : null, want === 'series' ? Number(episode) : null, env, httpClient).catch(() => [])))
    const urls = new Set()
    return all.flat().filter((s) => !urls.has(s.url) && urls.add(s.url))
}

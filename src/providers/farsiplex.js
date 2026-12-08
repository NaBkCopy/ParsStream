// FarsiPlex (farsiplex.com): Iranian films and series with its own catalogs. The site runs the
// DooPlay WordPress theme:
//   lists      /movie/page/N/  and  /tvshow/page/N/      search  /?s=<text>
//   episodes   a series page lists "<span class=numerando>S - E</span> ... /episode/<slug>/"
//   player     /wp-json/dooplayer/v2/<postId>/<movie|tv>/<n>  ->  {embed_url}
//              The embed page holds the real file ("file": "...mp4"); its ?source= is a fallback.
//
// Ids: farsiplex:m:<slug> (film), farsiplex:s:<slug> (series), farsiplex:s:<slug>:<season>:<episode>

import {createCache} from '../core/cache.js'
import {BROWSER_UA, cleanText, isOn} from '../core/util.js'
import {qualityOf} from '../core/format.js'

export const FARSIPLEX_PREFIX = 'farsiplex:'
const PAGE_SIZE = 30
const cache = createCache({max: 600})

export const isFarsiplexEnabled = (env = {}) => isOn(env.ENABLE_FARSIPLEX)
export const farsiplexBase = (env = {}) => (String(env.FARSIPLEX_BASEURL || '').trim() || 'https://farsiplex.com').replace(/\/+$/, '')

const decode = (s) => cleanText(String(s || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#8217;|&#039;/g, "'").replace(/&#8211;/g, '-').replace(/&quot;/g, '"'))
const titleCase = (slug) => slug.replace(/-\d{4}$/, '').split('-').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')

async function page(http, env, path, ttl = 15 * 60_000) {
    const base = farsiplexBase(env)
    return cache.remember(`p:${base}${path}`, (v) => (v ? ttl : 60_000), async () => {
        const res = await http.get(base + path, {timeout: 14_000, headers: {'User-Agent': BROWSER_UA, Referer: base + '/', Accept: 'text/html,*/*'}})
        return typeof res.data === 'string' ? res.data : ''
    })
}

/** Cards on a list or search page: [{kind: 'm'|'s', slug, name, poster}]. */
export function parseCards(html) {
    const text = String(html || '')
    const out = new Map()
    for (const m of text.matchAll(/href=["'](?:https?:\/\/[^"'/]+)?\/(movie|tvshow)\/([a-z0-9][a-z0-9-]*)\/?["']/gi)) {
        const kind = m[1].toLowerCase() === 'movie' ? 'm' : 's'
        const slug = m[2].toLowerCase()
        if (['page', 'feed'].includes(slug) || out.has(`${kind}:${slug}`)) continue
        const around = text.slice(Math.max(0, m.index - 600), m.index + 600)
        const img = around.match(/(?:data-src|src)=["']([^"']+\.(?:jpe?g|png|webp)[^"']*)["'][^>]*?(?:alt=["']([^"']*)["'])?/i)
        const poster = img?.[1] && !/logo|favicon|avatar|emoji/i.test(img[1]) ? img[1] : null
        const alt = decode(img?.[2] || '')
        out.set(`${kind}:${slug}`, {kind, slug, name: alt || titleCase(slug), poster})
    }
    return [...out.values()]
}

/** Episodes of a series page: [{season, episode, slug, name}]. */
export function parseEpisodes(html) {
    const out = []
    const seen = new Set()
    const re = /class=["']numerando["'][^>]*>\s*(\d+)\s*[-–]\s*(\d+)\s*<[\s\S]*?href=["'][^"']*\/episode\/([a-z0-9-]+)\/?["'][^>]*>([^<]*)</gi
    for (const m of String(html || '').matchAll(re)) {
        if (seen.has(m[3])) continue
        seen.add(m[3])
        out.push({season: Number(m[1]), episode: Number(m[2]), slug: m[3], name: decode(m[4])})
    }
    return out.sort((a, b) => a.season - b.season || a.episode - b.episode)
}

export const postIdOf = (html) => (String(html || '').match(/postid-(\d+)/i) || String(html || '').match(/data-post=["'](\d+)["']/i) || String(html || '').match(/data-id=["'](\d+)["']/i) || [])[1] || null

/** The video file of an embed page: "file": "..." (JW Player setup), else the ?source= parameter. */
export function fileOfEmbed(html, embedUrl) {
    const m = String(html || '').match(/"file2?"\s*:\s*"((?:[^"\\]|\\.)+)"/)
    if (m) {
        let v = m[1]
        try { v = JSON.parse(`"${v}"`) } catch { v = v.replace(/\\\//g, '/') }
        if (/^https?:\/\//i.test(v)) return v
    }
    try {
        const src = new URL(embedUrl).searchParams.get('source')
        if (src && /^https?:\/\//i.test(src)) return src
    } catch { /* none */ }
    return null
}

export function parseId(id) {
    const m = String(id || '').match(/^farsiplex:(m|s):([a-z0-9-]+)(?::(\d+):(\d+))?$/)
    return m ? {kind: m[1], slug: m[2], season: m[3] ? Number(m[3]) : null, episode: m[4] ? Number(m[4]) : null} : null
}

export function farsiplexCatalogs(env = {}, lang = 'fa') {
    const en = lang === 'en'
    return [
        {id: 'farsiplex_movies', type: 'movie', name: en ? 'Iranian Movies · FarsiPlex' : 'فیلم ایرانی · فارسی‌پلکس', extra: [{name: 'search'}, {name: 'skip'}]},
        {id: 'farsiplex_series', type: 'series', name: en ? 'Iranian Series · FarsiPlex' : 'سریال ایرانی · فارسی‌پلکس', extra: [{name: 'search'}, {name: 'skip'}]},
    ]
}

export async function farsiplexCatalog(type, catalogId, extra, ctx) {
    const kind = type === 'series' ? 's' : 'm'
    const skip = Number(extra?.skip) || 0
    let cards
    if (extra?.search) {
        cards = parseCards(await page(ctx.http, ctx.env, `/?s=${encodeURIComponent(extra.search)}`, 10 * 60_000))
    } else {
        // The site lists about 30 a page; fetch the page that holds `skip`.
        const n = Math.floor(skip / PAGE_SIZE) + 1
        cards = parseCards(await page(ctx.http, ctx.env, `/${kind === 'm' ? 'movie' : 'tvshow'}/${n > 1 ? `page/${n}/` : ''}`, 30 * 60_000))
    }
    return {
        metas: cards.filter((c) => c.kind === kind).map((c) => ({
            id: `${FARSIPLEX_PREFIX}${c.kind}:${c.slug}`, type, name: c.name, poster: c.poster, posterShape: 'poster',
        })),
    }
}

export async function farsiplexMeta(type, id, ctx) {
    const ref = parseId(id)
    if (!ref) return null
    const html = await page(ctx.http, ctx.env, `/${ref.kind === 'm' ? 'movie' : 'tvshow'}/${ref.slug}/`)
    if (!html) return null
    const og = (p) => decode(html.match(new RegExp(`property=["']og:${p}["']\\s+content=["']([^"']+)["']`, 'i'))?.[1] || '')
    const name = decode(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '') || og('title').replace(/\s*[-–|].*$/, '') || titleCase(ref.slug)
    const meta = {
        id: `${FARSIPLEX_PREFIX}${ref.kind}:${ref.slug}`,
        type: ref.kind === 'm' ? 'movie' : 'series',
        name,
        poster: og('image') || undefined,
        background: og('image') || undefined,
        description: og('description') || undefined,
    }
    if (ref.kind === 's') {
        meta.videos = parseEpisodes(html).map((e) => ({
            id: `${meta.id}:${e.season}:${e.episode}`, season: e.season, episode: e.episode, title: e.name || `E${e.episode}`,
        }))
    }
    return {meta}
}

async function playerStreams(postId, kind, ctx) {
    const base = farsiplexBase(ctx.env)
    const found = []
    for (let n = 1; n <= 4; n++) {
        const embed = await cache.remember(`e:${base}:${postId}:${kind}:${n}`, (v) => (v ? 3600_000 : 120_000), async () => {
            const res = await ctx.http.get(`${base}/wp-json/dooplayer/v2/${postId}/${kind}/${n}`, {timeout: 10_000, headers: {'User-Agent': BROWSER_UA, Referer: base + '/', Accept: 'application/json'}, responseType: 'json'}).catch(() => null)
            return res?.data?.embed_url || null
        })
        if (!embed) break
        const embedUrl = new URL(embed, base + '/').toString()
        const html = await page(ctx.http, ctx.env, new URL(embedUrl).pathname + new URL(embedUrl).search, 20 * 60_000).catch(() => '')
        const file = fileOfEmbed(html, embedUrl)
        if (file && !found.some((s) => s.url === file)) {
            const q = qualityOf(file)
            found.push({url: file, title: `FarsiPlex\n${q ? `${q} · ` : ''}MP4`, behaviorHints: {bingeGroup: `farsiplex-${q || 'x'}`}})
        }
    }
    return found
}

export async function farsiplexStreams(type, id, ctx) {
    const ref = parseId(id)
    if (!ref) return []
    if (ref.kind === 'm') {
        const postId = postIdOf(await page(ctx.http, ctx.env, `/movie/${ref.slug}/`))
        return postId ? playerStreams(postId, 'movie', ctx) : []
    }
    if (ref.season == null) return []
    const episodes = parseEpisodes(await page(ctx.http, ctx.env, `/tvshow/${ref.slug}/`))
    const ep = episodes.find((e) => e.season === ref.season && e.episode === ref.episode)
    if (!ep) return []
    const postId = postIdOf(await page(ctx.http, ctx.env, `/episode/${ep.slug}/`))
    return postId ? playerStreams(postId, 'tv', ctx) : []
}

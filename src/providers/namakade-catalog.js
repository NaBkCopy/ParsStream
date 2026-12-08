// Namakade catalogs: Iranian series, home-video shows, movies, Turkish series, foreign series
// and foreign movies (live TV is deliberately left out). Search uses the site's live search.
//
//   lists      /best-serial  /show  /best-movies  /series/category/TURKISH+SERIES  /series/category/FOREIGN
//   seasons    a series page has buttons  seasonno="N" seriesid="ID"; the episodes of season N
//              come from POST /views/season/N/series/ID
//   episodes   <a href="/series/<slug>/episodes/<ep>"><img src=".../<Name>_S01_E02_thumb.jpg">

import {createCache} from '../core/cache.js'
import {BROWSER_UA, cleanText} from '../core/util.js'
import {
    NAMAKADE_PREFIX, namakadeBase, encodeNamakadeId, decodeNamakadeId, namakadeListCatalog, namakadeGetStreams,
} from './namakade.js'
import {parseSeasonButtons} from './namakade-match.js'
import {routeNamakadeStreams} from '../relay/namakade-media.js'

const cache = createCache({max: 500})

const LISTS = {
    namakade_series: {type: 'series', path: '/best-serial', link: /\/series\/[^"'?#]+/, fa: 'نماکده · سریال ایرانی', en: 'Namakade · Iranian Series'},
    namakade_shows: {type: 'series', path: '/show', link: /\/shows?\/[^"'?#]+/, fa: 'نماکده · نمایش خانگی', en: 'Namakade · Shows'},
    namakade_movies: {type: 'movie', path: '/best-movies', link: /\/(?:iran|best)-1-movies\/[^"'?#]+/, fa: 'نماکده · فیلم', en: 'Namakade · Movies'},
    namakade_turkish: {type: 'series', path: '/series/category/TURKISH+SERIES', link: /\/series\/[^"'?#]+/, fa: 'نماکده · سریال ترکی', en: 'Namakade · Turkish Series'},
    namakade_foreign_series: {type: 'series', path: '/series/category/FOREIGN', link: /\/series\/[^"'?#]+/, fa: 'نماکده · سریال خارجی دوبله', en: 'Namakade · Foreign Series (dubbed)'},
    namakade_foreign_movies: {type: 'movie', path: '/best-movies', link: /\/(?:iran|best)-1-movies\/[^"'?#]*foreign[^"'?#]*/i, fa: 'نماکده · فیلم خارجی دوبله', en: 'Namakade · Foreign Movies (dubbed)'},
}

export function namakadeCatalogs(env = {}, lang = 'fa') {
    return Object.entries(LISTS).map(([id, l]) => ({id, type: l.type, name: lang === 'en' ? l.en : l.fa, extra: [{name: 'search'}]}))
}

async function get(http, env, path, {method = 'GET', ttl = 30 * 60_000} = {}) {
    const base = namakadeBase(env)
    return cache.remember(`${method}:${base}${path}`, (v) => (v ? ttl : 60_000), async () => {
        const config = {timeout: 12_000, headers: {'User-Agent': BROWSER_UA, Referer: base + '/', Accept: 'text/html,*/*'}}
        const res = method === 'POST' ? await http.post(base + path, '', config) : await http.get(base + path, config)
        return typeof res.data === 'string' ? res.data : ''
    })
}

const nameFromPath = (path) => decodeURIComponent(path.split('/').filter(Boolean).pop() || '').replace(/[-_+]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())

/** Cards of a list page: [{path, name, poster}] for links matching `link`. */
export function parseListCards(html, link, base) {
    const text = String(html || '')
    const out = new Map()
    const re = new RegExp(`href=["'](?:https?://[^"'/]+(?::\\d+)?)?(${link.source})["']`, 'gi')
    for (const m of text.matchAll(re)) {
        const path = m[1].replace(/\/+$/, '')
        if (out.has(path) || /\/episodes\//.test(path) || path.split('/').filter(Boolean).length < 2) continue
        const around = text.slice(m.index, m.index + 900)
        const img = around.match(/<img[^>]+src=["']([^"']+)["'][^>]*>/i)
        const alt = img?.[0].match(/alt=["']([^"']+)["']/i)?.[1]
        const label = around.match(/>([^<>]{2,80})<\/(?:div|span|h\d|p|a)>/)?.[1]
        let poster = img?.[1] || null
        if (poster && !/^https?:/i.test(poster)) poster = base + (poster.startsWith('/') ? '' : '/') + poster
        out.set(path, {path, name: cleanText(alt || label || '') || nameFromPath(path), poster})
    }
    return [...out.values()]
}

/** Episode links of a series/show page or season fragment, in page order. */
export function parseEpisodeLinks(html, season = 1) {
    const out = []
    const seen = new Set()
    for (const m of String(html || '').matchAll(/<a[^>]+href=["']((?:https?:\/\/[^"'/]+(?::\d+)?)?\/(?:series|shows?)\/[^"']+\/episodes\/[^"']+)["'][^>]*>([\s\S]{0,400}?)<\/a>/gi)) {
        const path = m[1].replace(/^https?:\/\/[^/]+/i, '')
        if (seen.has(path)) continue
        seen.add(path)
        const thumb = m[2].match(/src=["']([^"']+)["']/i)?.[1] || ''
        const se = decodeURIComponent(thumb.split('/').pop() || '').match(/S(\d{1,2})[_ .-]*E(\d{1,3})/i)
        out.push({path, season: se ? Number(se[1]) : season, episode: se ? Number(se[2]) : null, thumbnail: thumb || undefined})
    }
    // Number episodes without a number in their picture by their place in the list.
    let n = 0
    for (const e of out) e.episode = e.episode ?? ++n
    return out
}

export async function namakadeCatalog(type, catalogId, extra, ctx) {
    const list = LISTS[catalogId]
    if (!list) return {metas: []}
    if (extra?.search) {
        const kind = list.type === 'movie' ? 'namakade_movies' : 'namakade_series'
        const {metas} = await namakadeListCatalog(kind, extra.search, ctx.env, ctx.http)
        return {metas: metas.filter((m) => m.type === list.type)}
    }
    if (Number(extra?.skip) > 0) return {metas: []} // the site's list pages are one long page
    const base = namakadeBase(ctx.env)
    const cards = parseListCards(await get(ctx.http, ctx.env, list.path), list.link, base)
    return {
        metas: cards.slice(0, 200).map((c) => ({
            id: encodeNamakadeId(list.type, c.path), type: list.type, name: c.name, poster: c.poster || undefined, posterShape: 'poster',
        })),
    }
}

export async function namakadeMeta(type, id, ctx) {
    const ref = decodeNamakadeId(id)
    if (!ref || !['movie', 'series'].includes(ref.kind)) return null
    const html = await get(ctx.http, ctx.env, ref.path)
    if (!html) return null
    const og = (p) => cleanText(html.match(new RegExp(`property=["']og:${p}["']\\s+content=["']([^"']+)["']`, 'i'))?.[1] || '')
    const meta = {
        id,
        type: ref.kind,
        name: og('title').replace(/\s*[-|–]\s*namakade.*$/i, '') || nameFromPath(ref.path),
        poster: og('image') || undefined,
        background: og('image') || undefined,
        description: og('description') || undefined,
    }
    if (ref.kind === 'series') {
        const buttons = parseSeasonButtons(html)
        let episodes = parseEpisodeLinks(html, buttons[0]?.season || 1)
        if (buttons.length > 1) {
            const more = await Promise.all(buttons.slice(0, 15).map(async (b) => parseEpisodeLinks(
                await get(ctx.http, ctx.env, `/views/season/${b.season}/series/${b.seriesId}`, {method: 'POST'}).catch(() => ''), b.season)))
            episodes = more.flat().length ? more.flat() : episodes
        }
        const seen = new Set()
        meta.videos = episodes.filter((e) => !seen.has(`${e.season}:${e.episode}`) && seen.add(`${e.season}:${e.episode}`)).map((e) => ({
            id: encodeNamakadeId('episode', e.path), season: e.season, episode: e.episode, title: `S${e.season} E${e.episode}`, thumbnail: e.thumbnail,
        }))
    }
    return {meta}
}

export async function namakadeOwnStreams(type, id, ctx) {
    const ref = decodeNamakadeId(id)
    if (!ref || !['movie', 'episode'].includes(ref.kind)) return []
    const {streams = []} = await namakadeGetStreams(id, ctx.env, ctx.http)
    return routeNamakadeStreams(streams, ctx.origin)
}

export {NAMAKADE_PREFIX}

// Turkish series from F2Media, as a catalog. The list comes from F2Media's WordPress REST API
// (series in the "turkish-tv-series" category); episodes and files are read from each series
// page by the download-page engine (file names carry SxxEyy, quality and Dubbed/Farsi.Sub).
//
// Ids: f2turkish:<slug> (series), f2turkish:<slug>:<season>:<episode>

import {createCache} from '../core/cache.js'
import {BROWSER_UA, cleanText, isOn} from '../core/util.js'
import {videoLinks, pickFiles, fileStream} from './lib/download-page.js'
import {parseVideoFileName} from './video-links.js'

export const F2TURKISH_PREFIX = 'f2turkish:'
const cache = createCache({max: 300})
const PAGE = 50

const baseOf = (env) => String(env.F2MEDIA_BASEURL || 'https://www.film2med.top').trim().replace(/\/+$/, '')
export const isF2TurkishEnabled = (env = {}) => isOn(env.ENABLE_F2TURKISH)
const site = {id: 'f2turkish', name: 'F2Media'}
const clean = (s) => cleanText(String(s || '').replace(/<[^>]+>/g, ' ').replace(/&#8211;/g, '-').replace(/&#8217;/g, "'").replace(/&amp;/g, '&'))
    .replace(/^(دانلود\s+)?(سریال\s+)?/, '')

async function getJson(ctx, url) {
    return cache.remember(`j:${url}`, (v) => (v ? 20 * 60_000 : 60_000), async () => {
        const res = await ctx.http.get(url, {timeout: 14_000, responseType: 'json', headers: {'User-Agent': BROWSER_UA, Accept: 'application/json'}})
        return res.data
    })
}

async function categoryId(ctx) {
    const rows = await getJson(ctx, `${baseOf(ctx.env)}/wp-json/wp/v2/categories?slug=turkish-tv-series&_fields=id`).catch(() => null)
    return Array.isArray(rows) && rows[0]?.id ? rows[0].id : null
}

export function f2turkishCatalogs(env = {}, lang = 'fa') {
    return [{id: 'f2turkish_series', type: 'series', name: lang === 'en' ? 'Turkish Series · F2Media' : 'سریال ترکی · فیلم۲مدیا', extra: [{name: 'search'}, {name: 'skip'}]}]
}

const posterOf = (row) => row?._embedded?.['wp:featuredmedia']?.[0]?.source_url || row?.jetpack_featured_media_url || undefined

export async function f2turkishCatalog(type, id, extra, ctx) {
    const cat = await categoryId(ctx)
    if (!cat) return {metas: []}
    const page = Math.floor((Number(extra?.skip) || 0) / PAGE) + 1
    const search = extra?.search ? `&search=${encodeURIComponent(extra.search)}` : ''
    const rows = await getJson(ctx, `${baseOf(ctx.env)}/wp-json/wp/v2/series?categories=${cat}&per_page=${PAGE}&page=${page}${search}&_embed=wp:featuredmedia&_fields=slug,title,link,_links,_embedded`).catch(() => [])
    return {
        metas: (Array.isArray(rows) ? rows : []).filter((r) => r?.slug).map((r) => ({
            id: `${F2TURKISH_PREFIX}${r.slug}`, type: 'series', name: clean(r.title?.rendered) || r.slug.replace(/-/g, ' '), poster: posterOf(r), posterShape: 'poster',
        })),
    }
}

const parseId = (id) => {
    const m = String(id || '').match(/^f2turkish:([a-z0-9%-]+)(?::(\d+):(\d+))?$/i)
    return m ? {slug: m[1], season: m[2] ? Number(m[2]) : null, episode: m[3] ? Number(m[3]) : null} : null
}

async function seriesPage(ctx, slug) {
    const url = `${baseOf(ctx.env)}/series/${slug}/`
    const html = await cache.remember(`p:${url}`, (v) => (v ? 30 * 60_000 : 60_000), async () => {
        const res = await ctx.http.get(url, {timeout: 14_000, headers: {'User-Agent': BROWSER_UA, Accept: 'text/html'}})
        return typeof res.data === 'string' ? res.data : ''
    })
    return {url, html}
}

export async function f2turkishMeta(type, id, ctx) {
    const ref = parseId(id)
    if (!ref) return null
    const {url, html} = await seriesPage(ctx, ref.slug)
    if (!html) return null
    const og = (p) => clean(html.match(new RegExp(`property=["']og:${p}["']\\s+content=["']([^"']+)["']`, 'i'))?.[1] || '')
    const eps = new Map()
    for (const l of videoLinks(html, url)) {
        const f = parseVideoFileName(l.url)
        if (f.season != null && f.episode != null) eps.set(`${f.season}:${f.episode}`, f)
    }
    const videos = [...eps.values()].sort((a, b) => a.season - b.season || a.episode - b.episode).map((f) => ({
        id: `${F2TURKISH_PREFIX}${ref.slug}:${f.season}:${f.episode}`, season: f.season, episode: f.episode, title: `S${f.season} E${f.episode}`,
    }))
    return {meta: {id: `${F2TURKISH_PREFIX}${ref.slug}`, type: 'series', name: og('title').replace(/\s*[-|–].*$/, '') || ref.slug.replace(/-/g, ' '), poster: og('image') || undefined, background: og('image') || undefined, description: og('description') || undefined, videos}}
}

export async function f2turkishStreams(type, id, ctx) {
    const ref = parseId(id)
    if (!ref || ref.season == null) return []
    const {url, html} = await seriesPage(ctx, ref.slug)
    return pickFiles(videoLinks(html, url), {type: 'series', season: ref.season, episode: ref.episode}).slice(0, 12).map((f) => fileStream(site, f))
}

/**
 * PersianHive (persianhive.com): full Iranian series and films, no login, plays outside Iran.
 * The site sits behind bot protection that blocks the Worker, so catalog, meta and streams come
 * from a built-in index (sources/persianhive-index.js). persianhive.stream playlists need a
 * persianhive.com Referer, so they are served through the Worker's /hp/ph/ passthrough.
 */
import INDEX from './persianhive-index.js'
import {hlsPassthroughUrl, isPassthroughHost} from '../relay/hls-passthrough.js'

export const PERSIANHIVE_PREFIX = 'persianhive:'
export const PERSIANHIVE_MOVIE_CATALOG_ID = 'persianhive_movies'
export const PERSIANHIVE_SERIES_CATALOG_ID = 'persianhive_series'
const PAGE_SIZE = 50

const flagOn = (v) => ['1', 'true', 'yes', 'on'].includes(String(v ?? '').trim().toLowerCase())
export const isPersianhiveEnabled = (env = {}) => flagOn(env.ENABLE_PERSIANHIVE)

const https = (p) => (p ? (/^https?:\/\//i.test(p) ? p : `https://${p}`) : undefined)
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const compact = (s) => norm(s).replace(/ /g, '')

let index = INDEX
/** Tests can swap the index. */
export function setPersianhiveIndex(next) { index = next || INDEX }

export function persianhiveManifestCatalogs(env = {}, lang = 'fa') {
    if (!isPersianhiveEnabled(env)) return []
    const en = String(lang || '').toLowerCase().startsWith('en')
    return [
        {id: PERSIANHIVE_SERIES_CATALOG_ID, type: 'series', name: en ? 'PersianHive Iranian Series' : 'پرشین هایو — سریال ایرانی', extra: [{name: 'skip'}, {name: 'search'}]},
        {id: PERSIANHIVE_MOVIE_CATALOG_ID, type: 'movie', name: en ? 'PersianHive Iranian Movies' : 'پرشین هایو — فیلم ایرانی', extra: [{name: 'skip'}, {name: 'search'}]},
    ]
}

function matches(item, q) {
    const words = norm(q).split(' ').filter(Boolean)
    if (!words.length) return true
    const hay = `${norm(item.n)} ${norm(item.s)}`
    const hayC = compact(`${item.n} ${item.s}`)
    return words.every((w) => hay.includes(w)) || hayC.includes(compact(q))
}

export async function persianhiveListCatalog(catalogId, search, env, _httpClient, skip = 0) {
    if (!isPersianhiveEnabled(env)) return {metas: []}
    const start = Number(skip) || 0
    const isSeries = catalogId === PERSIANHIVE_SERIES_CATALOG_ID
    if (!isSeries && catalogId !== PERSIANHIVE_MOVIE_CATALOG_ID) return {metas: []}
    const items = (isSeries ? index.series : index.movies).filter((it) => matches(it, search))
    const type = isSeries ? 'series' : 'movie'
    return {
        metas: items.slice(start, start + PAGE_SIZE).map((it) => ({
            id: `${PERSIANHIVE_PREFIX}${type}:${it.s}`, type, name: it.n, poster: https(it.p), posterShape: 'poster',
        })),
    }
}

function parseId(id) {
    const m = String(id || '').match(/^persianhive:(series|movie):([a-z0-9-]+)(?::(\d+))?$/i)
    return m ? {kind: m[1].toLowerCase(), slug: m[2].toLowerCase(), episode: m[3] ? Number(m[3]) : null} : null
}

export async function persianhiveGetMeta(id, env) {
    const parsed = parseId(id)
    if (!parsed || !isPersianhiveEnabled(env)) return null
    if (parsed.kind === 'movie') {
        const m = index.movies.find((x) => x.s === parsed.slug)
        if (!m) return null
        return {meta: {id, type: 'movie', name: m.n, poster: https(m.p), background: https(m.p), description: 'PersianHive'}}
    }
    const s = index.series.find((x) => x.s === parsed.slug)
    if (!s) return null
    return {
        meta: {
            id: `${PERSIANHIVE_PREFIX}series:${s.s}`,
            type: 'series',
            name: s.n,
            poster: https(s.p),
            background: https(s.p),
            description: 'PersianHive',
            videos: s.e.map(([ep]) => ({id: `${PERSIANHIVE_PREFIX}series:${s.s}:${ep}`, title: `Episode ${ep}`, season: 1, episode: ep})),
        },
    }
}

/** Playable stream for one index URL; Referer-locked hosts go through the passthrough. */
export function persianhiveStream(rawUrl, origin, label = '') {
    const url = https(rawUrl)
    const hls = /\.m3u8(\?|$)/i.test(url)
    const proxied = origin && isPassthroughHost('ph', url)
    return {
        name: 'PersianHive',
        title: `PersianHive${label ? ` · ${label}` : ''}\n${hls ? 'HLS' : 'MP4'}`,
        url: proxied ? hlsPassthroughUrl(origin, 'ph', url) : url,
        behaviorHints: {bingeGroup: 'persianhive', notWebReady: !hls},
    }
}

export async function persianhiveGetStreams(id, env) {
    const parsed = parseId(id)
    if (!parsed || !isPersianhiveEnabled(env)) return {streams: []}
    const origin = env.__ORIGIN
    if (parsed.kind === 'movie') {
        const m = index.movies.find((x) => x.s === parsed.slug)
        return {streams: m?.u ? [persianhiveStream(m.u, origin)] : []}
    }
    const s = index.series.find((x) => x.s === parsed.slug)
    const ep = s?.e.find(([n]) => n === (parsed.episode ?? 1))
    return {streams: ep ? [persianhiveStream(ep[1], origin, `E${ep[0]}`)] : []}
}

// Title lookup: turns a Stremio id into the names sources search with.
//
//   tt0903747:1:2         IMDb id (+ season/episode)
//   tmdb:1396:1:2         TMDB id (+ season/episode)
//
// English name and year come from Cinemeta (no key needed). With TMDB_API_KEY set, TMDB adds
// the Persian name and original name, and resolves tmdb: ids. Results are cached for a day.

import {createCache} from './cache.js'

const DAY = 24 * 3600_000
const MISS = 10 * 60_000
const names = createCache({max: 5000})

export function parseVideoId(id) {
    const text = decodeURIComponent(String(id || ''))
    let m = text.match(/^(tt\d{5,10})(?::(\d{1,4}):(\d{1,5}))?$/)
    if (m) return {imdbId: m[1], tmdbId: null, season: m[2] ? Number(m[2]) : null, episode: m[3] ? Number(m[3]) : null}
    m = text.match(/^tmdb:(\d{1,10})(?::(\d{1,4}):(\d{1,5}))?$/)
    if (m) return {imdbId: null, tmdbId: m[1], season: m[2] ? Number(m[2]) : null, episode: m[3] ? Number(m[3]) : null}
    return null
}

const yearOf = (value) => Number(String(value || '').match(/\d{4}/)?.[0]) || null

async function json(fetcher, url) {
    const res = await fetcher(url, {headers: {accept: 'application/json'}, signal: AbortSignal.timeout(6000)})
    if (!res.ok) return null
    return res.json().catch(() => null)
}

async function fromCinemeta(type, imdbId, fetcher) {
    const data = await json(fetcher, `https://v3-cinemeta.strem.io/meta/${type}/${imdbId}.json`)
    const meta = data?.meta
    if (!meta?.name) return null
    return {title: meta.name, year: yearOf(meta.year || meta.releaseInfo), imdbId}
}

async function fromTmdb(type, ref, key, fetcher) {
    const kind = type === 'series' ? 'tv' : 'movie'
    const api = 'https://api.themoviedb.org/3'
    const q = `api_key=${encodeURIComponent(key)}`
    let tmdbId = ref.tmdbId
    if (!tmdbId && ref.imdbId) {
        const found = await json(fetcher, `${api}/find/${ref.imdbId}?external_source=imdb_id&${q}`)
        tmdbId = (found?.[`${kind}_results`] || [])[0]?.id
    }
    if (!tmdbId) return null
    const [en, fa] = await Promise.all([
        json(fetcher, `${api}/${kind}/${tmdbId}?append_to_response=external_ids&language=en-US&${q}`),
        json(fetcher, `${api}/${kind}/${tmdbId}?language=fa-IR&${q}`),
    ])
    if (!en) return null
    return {
        title: en.title || en.name || null,
        originalTitle: en.original_title || en.original_name || null,
        titleFa: fa?.title || fa?.name || null,
        year: yearOf(en.release_date || en.first_air_date),
        imdbId: en.imdb_id || en.external_ids?.imdb_id || ref.imdbId || null,
        tmdbId: String(tmdbId),
    }
}

/**
 * Everything sources need for one request, or null when the title is unknown:
 * {type, imdbId, tmdbId, title, titleFa, originalTitle, year, season, episode}
 */
export async function describeTitle(type, id, env = {}, fetcher = globalThis.fetch) {
    const ref = parseVideoId(id)
    if (!ref || !['movie', 'series'].includes(type)) return null
    const key = String(env.TMDB_API_KEY || '').trim()
    const cacheKey = `${type}:${ref.imdbId || 'tmdb' + ref.tmdbId}:${key ? 't' : 'c'}`
    const found = await names.remember(cacheKey, (v) => (v ? DAY : MISS), async () => {
        const [cine, tmdb] = await Promise.all([
            ref.imdbId ? fromCinemeta(type, ref.imdbId, fetcher).catch(() => null) : null,
            key ? fromTmdb(type, ref, key, fetcher).catch(() => null) : null,
        ])
        if (!cine && !tmdb) return null
        return {
            imdbId: cine?.imdbId || tmdb?.imdbId || null,
            tmdbId: tmdb?.tmdbId || ref.tmdbId || null,
            title: cine?.title || tmdb?.title || null,
            titleFa: tmdb?.titleFa && tmdb.titleFa !== tmdb.title ? tmdb.titleFa : null,
            originalTitle: tmdb?.originalTitle || null,
            year: cine?.year || tmdb?.year || null,
        }
    })
    if (!found?.title) return null
    return {type, ...found, season: ref.season, episode: ref.episode}
}

export function clearTitleCache() { names.clear() }

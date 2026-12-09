// Finds the IMDb/TMDB title for a source's own catalog item, from its name (Persian or latin),
// type and, when known, year. Used by the daily id-list build (scripts/build-id-map.js) and,
// for a handful of new items per catalog page, live on the server.
//
// The rule is strict on purpose: a wrong match puts streams on the wrong page, a missed one
// only leaves the item on its own page until someone pins it in id-map/overrides.json.
//
//   1. the name must equal the candidate's title, original title or Persian title
//      (after cleanup: no "دوبله فارسی", "سریال", years, punctuation or spaces)
//   2. when both years are known they must be within one year
//   3. several equal candidates: keep those that fit the hint (Iranian vs foreign), then the
//      ones whose year fits; still more than one means no match
//
// With TMDB_API_KEY: TMDB search (Persian and English titles), IMDb id from external_ids.
// Without it: Cinemeta search (IMDb titles, latin names only).

import {cleanText} from './util.js'

const TMDB = 'https://api.themoviedb.org/3'
const CINEMETA = 'https://v3-cinemeta.strem.io'

const NOISE = [
    /دوبله(?:\s+فارسی)?/g, /زیرنویس(?:\s+فارسی)?/g, /^\s*(?:دانلود\s+)?(?:سریال|فیلم|انیمیشن|انیمه|کارتون|برنامه)\s+/,
    /\b(?:persian|farsi)\s+(?:dubbed|dub)\b/gi, /\b(?:dubbed|dub)\b/gi, /\bseason\s*\d+\b/gi, /فصل\s*\d+/g,
]

export const hasPersian = (s) => /[؀-ۿ]/.test(String(s || ''))

/** Comparable form of a title: no noise words, years, marks, spaces or case. */
export function titleNorm(value) {
    let s = cleanText(value).toLowerCase()
    for (const re of NOISE) s = s.replace(re, ' ')
    return s
        .normalize('NFKD').replace(/[̀-ͯ]/g, '')
        .replace(/[ً-ٰٟ‌‍]/g, '') // Arabic marks, ZWNJ
        .replace(/[آأإ]/g, 'ا').replace(/ة/g, 'ه').replace(/ۀ/g, 'ه')
        .replace(/\(?\b(?:19|20)\d{2}\b\)?/g, ' ')
        .replace(/&/g, 'and')
        .replace(/[^\p{L}\p{N}]+/gu, '')
}

export const yearOf = (value) => Number(String(value ?? '').match(/(?:19|20)\d{2}/)?.[0]) || null

/**
 * Pick the one candidate that fits, or null.
 * item: {names: [..], year, hint: 'iranian'|'foreign'|undefined}
 * candidates: [{titles: [..], year, persian: bool, ...rest}]
 */
export function pickCandidate(item, candidates) {
    const wanted = new Set((item.names || []).map(titleNorm).filter((n) => n.length >= 2))
    if (!wanted.size) return null
    let hits = candidates.filter((c) => (c.titles || []).some((t) => wanted.has(titleNorm(t))))
    if (item.year) hits = hits.filter((c) => !c.year || Math.abs(c.year - item.year) <= 1)
    // An Iranian row only takes Persian-language titles, a dubbed row only foreign ones, so an
    // Iranian show is never sent to a foreign title with the same English name (or the reverse).
    // Candidates whose language is unknown (persian: undefined) are left to the caller.
    if (item.hint) hits = hits.filter((c) => c.persian === undefined || (item.hint === 'iranian') === c.persian)
    if (hits.length > 1 && item.year) {
        const exact = hits.filter((c) => c.year === item.year)
        if (exact.length) hits = exact
    }
    return hits.length === 1 ? hits[0] : null
}

async function getJson(fetcher, url) {
    const res = await fetcher(url, {headers: {accept: 'application/json'}, signal: AbortSignal.timeout(8000)})
    if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`)
    if (!res.ok) return null
    return res.json().catch(() => null)
}

async function viaTmdb(item, key, fetcher, searches) {
    const kind = item.type === 'series' ? 'tv' : 'movie'
    const q = `api_key=${encodeURIComponent(key)}`
    const byId = new Map()
    const tries = item.names.slice(0, 2).flatMap((name) => (hasPersian(name) ? ['fa-IR', 'en-US'] : ['en-US', 'fa-IR']).map((lang) => [name, lang]))
    for (const [name, lang] of tries.slice(0, searches)) {
        {
            const data = await getJson(fetcher, `${TMDB}/search/${kind}?query=${encodeURIComponent(cleanText(name))}&language=${lang}&include_adult=false&${q}`)
            for (const r of data?.results || []) {
                const c = byId.get(r.id) || {tmdbId: String(r.id), titles: [], year: yearOf(r.release_date || r.first_air_date), persian: r.original_language === 'fa', popularity: r.popularity || 0}
                c.titles.push(r.title || r.name, r.original_title || r.original_name)
                byId.set(r.id, c)
            }
            const found = pickCandidate(item, [...byId.values()])
            if (found) {
                const ext = await getJson(fetcher, `${TMDB}/${kind}/${found.tmdbId}/external_ids?${q}`)
                return {imdbId: /^tt\d+$/.test(ext?.imdb_id || '') ? ext.imdb_id : null, tmdbId: found.tmdbId, via: 'tmdb'}
            }
        }
    }
    return null
}

async function viaCinemeta(item, fetcher) {
    if (item.hint === 'iranian') return null // no language on Cinemeta: an English name could be anything
    const name = item.names.find((n) => !hasPersian(n))
    if (!name) return null
    const data = await getJson(fetcher, `${CINEMETA}/catalog/${item.type}/top/search=${encodeURIComponent(cleanText(name))}.json`)
    const candidates = (data?.metas || [])
        .filter((m) => /^tt\d+$/.test(m.imdb_id || m.id || ''))
        .map((m) => ({imdbId: m.imdb_id || m.id, titles: [m.name], year: yearOf(m.releaseInfo || m.year)}))
    const found = pickCandidate(item, candidates)
    return found ? {imdbId: found.imdbId, tmdbId: null, via: 'cinemeta'} : null
}

/**
 * {imdbId, tmdbId, via} for an item, or null when there is no sure match.
 * item: {type: 'movie'|'series', names: [..], year?, hint?}
 * searches: how many TMDB searches it may spend (the live path on the server uses 1).
 * strict: throw when a lookup failed (network, rate limit) instead of reporting "no match".
 */
export async function matchTitle(item, env = {}, fetcher = globalThis.fetch, {searches = 4, strict = false} = {}) {
    const names = [...new Set((item.names || []).map((n) => cleanText(n)).filter(Boolean))]
    if (!names.length || !['movie', 'series'].includes(item.type)) return null
    const clean = {...item, names}
    const key = String(env.TMDB_API_KEY || '').trim()
    const soft = (error) => { if (strict) throw error; return null }
    if (key) {
        const hit = await viaTmdb(clean, key, fetcher, searches).catch(soft)
        if (hit) return hit
    }
    return viaCinemeta(clean, fetcher).catch(soft)
}

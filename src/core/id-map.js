// The id list: which IMDb/TMDB title each catalog-source item belongs to.
//
// The daily build (scripts/build-id-map.js, run by .github/workflows/id-map.yml) matches every
// item once and publishes the result on the website as id-map.json. The server fetches
// that file (cached for hours) instead of matching thousands of items itself, so a lookup is
// free. Items the list does not know yet are matched live, a few per catalog page, and kept in
// memory until the next build has them.
//
//   file      {v: 2, built, items: {"<own id>": ["tt…" | null, "<tmdb id>" | null]}}
//   ID_MAP_URL   where to fetch it (default <SITE_URL>/id-map.json); "off" turns it off
//   ID_MAP_HOURS how long a fetched copy is kept (default 6)

import {siteUrl} from './manifest.js'
import {log, numberSetting} from './util.js'

let loaded = {at: 0, url: '', items: new Map(), byImdb: new Map(), byTmdb: new Map()}
let loading = null
const learned = {items: new Map(), byImdb: new Map(), byTmdb: new Map()}

function addTo(target, ownId, imdbId, tmdbId) {
    target.items.set(ownId, [imdbId || null, tmdbId || null])
    const push = (map, key) => {
        if (!key) return
        const list = map.get(key) || []
        if (!list.includes(ownId)) list.push(ownId)
        map.set(key, list)
    }
    push(target.byImdb, imdbId)
    push(target.byTmdb, tmdbId && String(tmdbId))
}

/** Build the lookup tables from the published file's content. */
// Lists older than this were built with looser rules and are ignored.
export const ID_MAP_VERSION = 2

export function indexIdMap(data) {
    const out = {items: new Map(), byImdb: new Map(), byTmdb: new Map()}
    if (!(Number(data?.v) >= ID_MAP_VERSION)) return out
    for (const [ownId, pair] of Object.entries(data?.items || {})) {
        if (!Array.isArray(pair)) continue
        const [imdbId, tmdbId] = pair
        if (imdbId || tmdbId) addTo(out, ownId, imdbId, tmdbId)
    }
    return out
}

export function idMapUrl(env = {}) {
    const set = String(env.ID_MAP_URL || '').trim()
    if (/^(off|0|false|no)$/i.test(set)) return ''
    return set || `${siteUrl(env)}/id-map.json`
}

/** Make sure the published list is in memory (fetched at most once per ID_MAP_HOURS). */
export async function ensureIdMap(env = {}, fetcher = globalThis.fetch) {
    const url = idMapUrl(env)
    if (!url) return
    const maxAge = numberSetting(env.ID_MAP_HOURS, 6) * 3600_000
    const fresh = loaded.url === url && Date.now() - loaded.at < maxAge
    if (fresh) return
    if (!loading) {
        loading = (async () => {
            try {
                const res = await fetcher(url, {headers: {accept: 'application/json'}, signal: AbortSignal.timeout(6000)})
                if (!res.ok) throw new Error(`HTTP ${res.status}`)
                loaded = {at: Date.now(), url, ...indexIdMap(await res.json())}
            } catch (error) {
                // Keep what we had; try again in ten minutes.
                loaded = {...loaded, url, at: Date.now() - maxAge + 10 * 60_000}
                log('warn', 'id list not loaded', {url, error: String(error?.message || error).slice(0, 120)})
            }
        })().finally(() => { loading = null })
    }
    // The first request of a fresh server waits for it; later refreshes do not hold anyone up.
    if (!loaded.items.size) await loading
}

/** [imdbId, tmdbId] for an own id, or undefined when unknown. */
export function realIdOf(ownId) {
    return learned.items.get(ownId) || loaded.items.get(ownId)
}

/** Own ids (of any source) that belong to an IMDb or TMDB title. */
export function ownIdsFor({imdbId, tmdbId} = {}) {
    const out = new Set()
    for (const table of [loaded, learned]) {
        for (const id of (imdbId && table.byImdb.get(imdbId)) || []) out.add(id)
        for (const id of (tmdbId && table.byTmdb.get(String(tmdbId))) || []) out.add(id)
    }
    return [...out]
}

/** Remember a live match until the next published list has it. */
export function learnId(ownId, imdbId, tmdbId) {
    if (!imdbId && !tmdbId) return
    if (learned.items.size > 20_000) { learned.items.clear(); learned.byImdb.clear(); learned.byTmdb.clear() }
    addTo(learned, ownId, imdbId, tmdbId)
}

/** The id Stremio should open for an item: tt…, else tmdb:…, else its own id. */
export function stremioIdOf(ownId) {
    const pair = realIdOf(ownId)
    if (pair?.[0]) return pair[0]
    if (pair?.[1]) return `tmdb:${pair[1]}`
    return ownId
}

/** Tests: load a list directly / forget everything. */
export function setIdMap(data) { loaded = {at: Date.now(), url: '__set__', ...indexIdMap(data)} }
export function resetIdMap() {
    loaded = {at: 0, url: '', items: new Map(), byImdb: new Map(), byTmdb: new Map()}
    learned.items.clear(); learned.byImdb.clear(); learned.byTmdb.clear()
}

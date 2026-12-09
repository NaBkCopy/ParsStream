// ParsStream's own catalogs: a few rows that gather the items of every catalog source, instead
// of one row per source and list. An item that matches an IMDb/TMDB title carries that id, so
// tapping it opens the normal title page (where every source adds its streams); the same title
// from several sources shows once. Items with no match keep their source's own page.
//
// SEPARATE_CATALOGS=1 brings back the per-source rows as well.

import {createCache} from './cache.js'
import {matchTitle} from './title-match.js'
import {ensureIdMap, learnId, realIdOf, stremioIdOf} from './id-map.js'
import {log, numberSetting, withDeadline} from './util.js'

export const MERGED = [
    {
        id: 'parsstream_iran_series', type: 'series', hint: 'iranian', fa: 'سریال ایرانی', en: 'Iranian Series',
        parts: [['namakade', 'namakade_series'], ['persianhive', 'persianhive_series'], ['farsiplex', 'farsiplex_series'], ['namakade', 'namakade_shows']],
    },
    {
        id: 'parsstream_iran_movies', type: 'movie', hint: 'iranian', fa: 'فیلم ایرانی', en: 'Iranian Movies',
        parts: [['namakade', 'namakade_movies'], ['farsiplex', 'farsiplex_movies'], ['persianhive', 'persianhive_movies']],
    },
    {
        id: 'parsstream_dubbed_series', type: 'series', hint: 'foreign', fa: 'سریال و کارتون دوبله', en: 'Dubbed Series & Cartoons',
        parts: [['namakade', 'namakade_foreign_series'], ['namakade', 'namakade_turkish'], ['f2turkish', 'f2turkish_series'], ['cartoonflix', 'cartoonflix_series']],
    },
    {
        id: 'parsstream_dubbed_movies', type: 'movie', hint: 'foreign', fa: 'فیلم و انیمیشن دوبله', en: 'Dubbed Movies & Animation',
        parts: [['namakade', 'namakade_foreign_movies'], ['cartoonflix', 'cartoonflix_movies']],
    },
]

const PAGE = 60
const MAX_ROUNDS = 4
const lists = createCache({max: 200})

const partsOn = (def, providers, env) => def.parts
    .map(([sourceId, catalogId]) => ({sourceId, catalogId, provider: providers.find((p) => p.id === sourceId)}))
    .filter((x) => x.provider?.catalog && x.provider.enabled(env) && (x.provider.catalogs?.(env, 'fa') || []).some((c) => c.id === x.catalogId))

/** Catalog entries for the manifest: one per merged row that has at least one source on. */
export function mergedCatalogs(env, providers, lang = 'fa') {
    return MERGED.filter((def) => partsOn(def, providers, env).length).map((def) => ({
        id: def.id, type: def.type, name: lang === 'en' ? def.en : def.fa, extra: [{name: 'search'}, {name: 'skip'}],
    }))
}

export const isMergedCatalog = (id) => MERGED.some((def) => def.id === id)

/** Live matching for items the published list does not know yet, a few per request. */
async function matchSome(def, metas, ctx) {
    const budget = numberSetting(ctx.env.LIVE_MATCH_PER_PAGE, 6)
    const todo = metas.filter((m) => realIdOf(m.id) === undefined && !lists.get(`miss:${m.id}`)).slice(0, budget)
    await Promise.all(todo.map(async (m) => {
        const hit = await withDeadline(matchTitle({type: def.type, names: [m.name], hint: def.hint}, ctx.env, ctx.fetcher, {searches: 1}), 5000, null)
        if (hit) learnId(m.id, hit.imdbId, hit.tmdbId)
        else lists.set(`miss:${m.id}`, true, 24 * 3600_000)
    }))
}

/** One item per title: the first source's poster and name win, ids become real ones. */
function addItems(state, metas, type) {
    for (const m of metas) {
        if (!m?.id || m.type && m.type !== type) continue
        const id = stremioIdOf(m.id)
        if (state.seen.has(id)) continue
        state.seen.add(id)
        state.items.push({...m, id, type})
    }
}

async function fetchRound(def, state, ctx, search) {
    const live = state.parts.filter((p) => !p.done)
    const pages = await Promise.all(live.map(async (p) => {
        const extra = search ? {search} : {skip: String(p.skip)}
        const data = await withDeadline(p.provider.catalog(def.type, p.catalogId, extra, ctx).catch((error) => {
            log('warn', 'catalog part failed', {catalog: p.catalogId, error: String(error?.message || error).slice(0, 160)})
            return null
        }), 12_000, null)
        return data?.metas || []
    }))
    const fresh = []
    live.forEach((p, i) => {
        const metas = pages[i]
        p.skip += metas.length
        if (!metas.length || search) p.done = true
        fresh.push(metas)
    })
    // Take turns between sources so no single site fills the first screen.
    const longest = Math.max(0, ...fresh.map((x) => x.length))
    const mixed = []
    for (let i = 0; i < longest; i++) for (const metas of fresh) if (metas[i]) mixed.push(metas[i])
    await matchSome(def, mixed, ctx)
    addItems(state, mixed, def.type)
}

/** {metas} for one page of a merged catalog. */
export async function mergedCatalog(catalogId, extra = {}, ctx) {
    const def = MERGED.find((d) => d.id === catalogId)
    if (!def) return {metas: []}
    await ensureIdMap(ctx.env, ctx.fetcher)
    const search = String(extra.search || '').trim()
    const skip = search ? 0 : Number(extra.skip) || 0
    const parts = partsOn(def, ctx.providers, ctx.env)
    const key = `${def.id}|${search}|${parts.map((p) => p.catalogId).join(',')}|${ctx.env.__LANG || ''}`
    let state = lists.get(key)
    if (!state) {
        state = {items: [], seen: new Set(), parts: parts.map((p) => ({...p, skip: 0, done: false}))}
        lists.set(key, state, search ? 10 * 60_000 : 30 * 60_000)
    }
    for (let round = 0; round < MAX_ROUNDS && state.items.length < skip + PAGE && state.parts.some((p) => !p.done); round++) {
        await fetchRound(def, state, ctx, search)
    }
    // Ids may have been learned since the list was built.
    return {metas: state.items.slice(skip, skip + PAGE).map((m) => (m.id.startsWith('tt') || m.id.startsWith('tmdb:') ? m : {...m, id: stremioIdOf(m.id)}))}
}

export function clearMergedCache() { lists.clear() }

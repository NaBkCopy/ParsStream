// Collects streams for one title from every source that is on, each within its own time
// limit, then cleans the list: one entry per link, Persian dub first, best quality first.

import {describeTitle} from './lookup.js'
import {ensureIdMap, ownIdsFor} from './id-map.js'
import {createCache} from './cache.js'
import {audioOf, qualityOf, qualityRank, tidyStream} from './format.js'
import {isOn, log, numberSetting, withDeadline} from './util.js'

const AUDIO_ORDER = {dubbed: 0, subtitled: 1}

export function sortStreams(streams) {
    return streams
        // `slow` (set by a source for a file server known to be slow) goes last in its audio group.
        .map(({slow, ...s}, i) => ({s, i, slow: slow ? 1 : 0, audio: AUDIO_ORDER[audioOf(s)] ?? 2, q: qualityRank(qualityOf(`${s.name} ${s.title} ${s.url}`)), size: Number(s.behaviorHints?.videoSize) || 0}))
        .sort((a, b) => a.audio - b.audio || a.slow - b.slow || b.q - a.q || b.size - a.size || a.i - b.i)
        .map((x) => x.s)
}

export function dedupeStreams(streams) {
    const seen = new Set()
    return streams.filter((s) => {
        const key = s?.url || s?.externalUrl || s?.infoHash
        if (!key || seen.has(key)) return false
        seen.add(key)
        return true
    })
}

/** Which provider owns an id such as "cartoonflix:movie:slug" (catalog items of a source). */
export const ownerOf = (id, providers) => providers.find((p) => (p.idPrefixes || []).some((prefix) => String(id).startsWith(prefix)))

const metas = createCache({max: 500})

/**
 * Streams that catalog sources hold for a normal IMDb/TMDB title, found through the id list:
 * the title's own id at each source, then (for an episode) that episode's id from the
 * source's own episode list. Returns {streams, sources} (the ids of sources that answered).
 */
export async function mappedStreams(title, ctx, waitMs) {
    await ensureIdMap(ctx.env, ctx.fetcher)
    const ownIds = ownIdsFor(title)
    const found = await Promise.all(ownIds.map(async (ownId) => {
        const owner = ownerOf(ownId, ctx.providers)
        if (!owner?.ownStreams || !owner.enabled(ctx.env)) return null
        let target = ownId
        if (title.type === 'series') {
            if (!owner.meta) return null
            const key = `${ctx.env.__LANG || ''}|${ownId}`
            const meta = await metas.remember(key, (v) => (v ? 30 * 60_000 : 60_000), async () =>
                (await withDeadline(owner.meta('series', ownId, ctx), waitMs, null))?.meta || null)
            const video = (meta?.videos || []).find((v) => Number(v.season) === Number(title.season) && Number(v.episode) === Number(title.episode))
            if (!video) return {owner, streams: []}
            target = video.id
        }
        const list = await withDeadline(owner.ownStreams(title.type, target, ctx).catch(() => []), waitMs, [])
        return {owner, streams: (list || []).filter((s) => s && (s.url || s.externalUrl)).map((s) => tidyStream(s, owner))}
    }))
    const hits = found.filter(Boolean)
    return {streams: hits.flatMap((h) => h.streams), sources: new Set(hits.map((h) => h.owner.id))}
}

/**
 * Streams for {type, id}. ctx = {env, providers, fetcher, http, origin}.
 * Returns {streams, title} (title is the lookup result, or null for source-owned ids).
 */
export async function collectStreams(type, id, ctx) {
    const {env, providers} = ctx
    const waitMs = numberSetting(env.SOURCE_TIMEOUT_MS, 9000)
    const owner = ownerOf(id, providers)
    if (owner) {
        if (!owner.enabled(env) || !owner.ownStreams) return {streams: [], title: null}
        const list = await withDeadline(owner.ownStreams(type, id, ctx), waitMs, [])
        return {streams: dedupeStreams((list || []).map((s) => tidyStream(s, owner))), title: null}
    }
    const title = await describeTitle(type, id, env, ctx.fetcher)
    if (!title) return {streams: [], title: null}
    if (type === 'series' && (title.season == null || title.episode == null)) return {streams: [], title}
    // Sources the id list points at answer from their own pages; the rest search by name.
    const mapped = await withDeadline(mappedStreams(title, ctx, waitMs), waitMs + 2000, {streams: [], sources: new Set()})
    const active = providers.filter((p) => p.streams && p.enabled(env) && (!p.kinds || p.kinds.includes(type)) && !mapped.sources.has(p.id))
    const results = await Promise.all(active.map(async (p) => {
        const started = Date.now()
        const list = await withDeadline(p.streams(title, ctx).catch((error) => {
            log('warn', 'source failed', {source: p.id, error: String(error?.message || error).slice(0, 200)})
            return []
        }), waitMs, null)
        if (list === null) log('info', 'source too slow', {source: p.id, ms: Date.now() - started})
        return (list || []).filter((s) => s && (s.url || s.externalUrl)).map((s) => tidyStream(s, p))
    }))
    let streams = dedupeStreams([...mapped.streams, ...results.flat()])
    if (isOn(env.DUB_ONLY)) streams = streams.filter((s) => audioOf(s) === 'dubbed')
    return {streams: sortStreams(streams), title}
}

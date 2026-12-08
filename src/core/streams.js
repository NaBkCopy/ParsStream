// Collects streams for one title from every source that is on, each within its own time
// limit, then cleans the list: one entry per link, Persian dub first, best quality first.

import {describeTitle} from './lookup.js'
import {audioOf, qualityOf, qualityRank, tidyStream} from './format.js'
import {isOn, log, numberSetting, withDeadline} from './util.js'

const AUDIO_ORDER = {dubbed: 0, subtitled: 1}

export function sortStreams(streams) {
    return streams
        .map((s, i) => ({s, i, audio: AUDIO_ORDER[audioOf(s)] ?? 2, q: qualityRank(qualityOf(`${s.name} ${s.title} ${s.url}`)), size: Number(s.behaviorHints?.videoSize) || 0}))
        .sort((a, b) => a.audio - b.audio || b.q - a.q || b.size - a.size || a.i - b.i)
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
    const active = providers.filter((p) => p.streams && p.enabled(env) && (!p.kinds || p.kinds.includes(type)))
    const results = await Promise.all(active.map(async (p) => {
        const started = Date.now()
        const list = await withDeadline(p.streams(title, ctx).catch((error) => {
            log('warn', 'source failed', {source: p.id, error: String(error?.message || error).slice(0, 200)})
            return []
        }), waitMs, null)
        if (list === null) log('info', 'source too slow', {source: p.id, ms: Date.now() - started})
        return (list || []).filter((s) => s && (s.url || s.externalUrl)).map((s) => tidyStream(s, p))
    }))
    let streams = dedupeStreams(results.flat())
    if (isOn(env.DUB_ONLY)) streams = streams.filter((s) => audioOf(s) === 'dubbed')
    return {streams: sortStreams(streams), title}
}

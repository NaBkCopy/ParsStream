// Telegram indexer: turns "Show S02E05" into Persian-dub streams found by chatting with
// source bots (see engine.js), with a cache, one conversation per bot, account-wide pacing,
// one retry, and a periodic health check.
//
// Streams point at this server's /tg/v/<id>/<file> relay, plus the bot's direct link while it is
// fresh. The relay asks the indexer for the current file or link (resolve), refreshing it from the cached hand-off code when it expired.
import {FlowError, runFlow} from './engine.js'
import {createKeyedQueue, createPacer} from './queue.js'
import {cacheKey} from './store.js'
import {formatStreamTitle} from '../core/format.js'
import {setMediaSeed} from '../node/media-probe.js'

export function humanSize(bytes) {
    const n = Number(bytes)
    if (!n) return null
    if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`
    return `${Math.round(n / 1024 ** 2)} MB`
}

function safeFileName(name, fallback) {
    const n = String(name || '').replace(/[^\p{L}\p{N}._ -]+/gu, '').trim().replace(/\s+/g, '.')
    return (n || fallback).slice(0, 120)
}

/** Make a direct link safe for players that choke on ( ) [ ] or spaces in urls. */
export function encodeDirectUrl(url) {
    return String(url).replace(/[()\[\] ]/g, (c) => encodeURIComponent(c).replace('(', '%28').replace(')', '%29'))
}

const RETRYABLE = new Set(['timeout', 'stuck'])

export function createTelegramIndexer({
    recipes,
    store,
    getTransport, // async () => transport (connects once)
    log = () => {},
    pacer = createPacer(),
    waitMs = 10_000,
    urlTtlMs = 3 * 3600_000,
    errorCooldownMs = 15 * 60_000,
    pollMs,
} = {}) {
    const queue = createKeyedQueue()
    const inflight = new Map()
    const cooldown = new Map() // key -> until (after errors, so a broken title is not retried every open)
    const health = {lastRun: null, account: null, bots: {}}

    const pace = () => pacer.pace()

    async function flowOnce(recipe, query, startFrom, botForQueue) {
        const transport = await getTransport()
        return queue.run(botForQueue, () => runFlow({
            transport,
            recipe,
            query,
            startFrom,
            pace,
            pollMs,
            log: (event, data) => log('debug', `telegram ${event}`, {recipe: recipe.name, ...data}),
        }))
    }

    /** Full search with one retry. Resolves to a flow outcome; never throws. */
    async function search(recipe, query) {
        let lastError = null
        for (let attempt = 1; attempt <= 2; attempt++) {
            try {
                const outcome = await flowOnce(recipe, query, null, recipe.bot)
                if (outcome.status === 'ok' || !RETRYABLE.has(outcome.status) || attempt === 2) return outcome
                log('info', 'telegram flow retry', {recipe: recipe.name, reason: outcome.reason})
            } catch (error) {
                lastError = error
                if (error?.code === 'flood' || attempt === 2) break
                log('info', 'telegram flow retry', {recipe: recipe.name, error: String(error?.message || error)})
            }
        }
        return {status: 'error', reason: String(lastError?.message || lastError || 'failed')}
    }

    function lookup(recipe, query) {
        const key = cacheKey(recipe.name, query)
        const cached = store.get(key)
        if (cached) return Promise.resolve({key, entry: cached})
        if ((cooldown.get(key) || 0) > Date.now()) return Promise.resolve({key, entry: null})
        if (pacer.pausedFor() > 60_000) return Promise.resolve({key, entry: null})
        if (!inflight.has(key)) {
            const job = search(recipe, query).then((outcome) => {
                log('info', 'telegram lookup', {recipe: recipe.name, title: query.title, season: query.season, episode: query.episode, status: outcome.status, reason: outcome.reason})
                if (outcome.status === 'ok') return store.put(key, {status: 'ok', recipe: recipe.name, query, result: outcome.result})
                if (outcome.status === 'nodub' || outcome.status === 'notfound') return store.put(key, {status: outcome.status, recipe: recipe.name, query, reason: outcome.reason})
                cooldown.set(key, Date.now() + errorCooldownMs)
                return null
            }).finally(() => inflight.delete(key))
            inflight.set(key, job)
        }
        return inflight.get(key).then((entry) => ({key, entry}))
    }

    function toStream(recipe, entry, baseUrl) {
        const r = entry.result || {}
        const quality = r.quality ? `${r.quality === 2160 ? '4K 2160' : r.quality}p` : ''
        const fileName = safeFileName(r.fileName, `${entry.id}.mp4`)
        const title = formatStreamTitle({
            providerKey: 'telegram',
            providerLabel: `Telegram · ${recipe.label}`,
            quality,
            size: humanSize(r.size),
            audioType: 'dubbed',
            extraText: `${recipe.label} ${r.fileName || ''} دوبله`,
            audioText: r.caption || '',
        })
        // The relay streams Telegram's own file through this server (fast seeking) and refreshes
        // an expired file or link first.
        const relay = {
            url: `${baseUrl}/tg/v/${entry.id}/${encodeURIComponent(fileName)}`,
            title,
            behaviorHints: {
                notWebReady: true,
                bingeGroup: `tg-${recipe.name}-${r.quality || 'x'}`,
                ...(r.fileName ? {filename: r.fileName} : {}),
                ...(r.size ? {videoSize: Number(r.size)} : {}),
            },
        }
        // A fresh direct link is offered as well: no server traffic, and usable as the audio
        // source in Nuvio (which wants a plain url without hints).
        const directFresh = r.kind === 'url' && r.url && Date.now() - (entry.refreshedAt || entry.at) < urlTtlMs
        // What the index already knows about the file, for the stream's info line. The header
        // read goes to the direct link when there is one (no Telegram traffic at all), else once
        // through the relay, which then never refreshes an old link just for that read.
        const seed = {
            fileName: fileName, // the relay's name, also when Telegram gave none: one match code for both links
            size: Number(r.size) || 0,
            durationSec: Number(r.duration) || 0,
            mimeType: r.mimeType || '',
            probeUrl: directFresh ? encodeDirectUrl(r.url) : relay.url,
            // The direct link's host may answer this server too slowly: then read through the relay.
            fallbackUrl: directFresh ? relay.url : '',
        }
        setMediaSeed(relay, seed)
        if (!directFresh) return [relay]
        const direct = {url: encodeDirectUrl(r.url), title: `${title}\n🎧 Direct link (use as audio source)`}
        setMediaSeed(direct, {...seed, plain: true}) // Nuvio wants this one without behaviorHints
        return r.msgId ? [relay, direct] : [direct]
    }

    return {
        recipes,
        health,
        /**
         * Streams for a title from every enabled bot. Waits at most `wait` ms; a lookup that takes
         * longer keeps running and is cached, so the next open of the same episode shows it.
         */
        async findStreams(query, {baseUrl, wait = waitMs} = {}) {
            const wanted = recipes.filter((r) => r.types.includes(query.type === 'series' ? 'series' : 'movie'))
            if (!query.title || !wanted.length) return []
            const started = Date.now()
            const self = this
            // A cached direct link older than urlTtlMs is not shown (it may have expired), so get a
            // fresh one from the bot's hand-off code first. If it isn't back in time the relay alone
            // is shown, and the refresh finishes in the background so the next open has both again.
            async function withFreshLink(key, entry) {
                const r = entry.result || {}
                const stale = r.kind === 'url' && r.url && Date.now() - (entry.refreshedAt || entry.at) >= urlTtlMs
                if (!stale) return entry
                const left = wait - (Date.now() - started) - 300
                if (left <= 0) { self.refresh(key).catch(() => null); return entry }
                const refreshed = await Promise.race([self.refresh(key).catch(() => null), new Promise((res) => { const t = setTimeout(() => res(null), left); t.unref?.() })])
                return refreshed ? store.get(key) || entry : entry
            }
            const jobs = wanted.map((recipe) => lookup(recipe, query).then(async ({key, entry}) => (entry?.status === 'ok' ? toStream(recipe, await withFreshLink(key, entry), baseUrl) : null)).catch(() => null))
            const timer = new Promise((resolve) => { const t = setTimeout(() => resolve('timeout'), wait); t.unref?.() })
            const settled = await Promise.all(jobs.map((j) => Promise.race([j, timer.then(() => null)])))
            return settled.filter(Boolean).flat()
        },

        /**
         * Current playable target for a relay id: {kind: 'url', url} or {kind: 'file', raw, size, fileName, mimeType}.
         * Refreshes from the hand-off code (or a new search) when the old file/link is gone.
         */
        async resolve(id, {refresh = true} = {}) {
            const entry = store.getById(id)
            if (!entry || entry.status !== 'ok') return null
            const recipe = recipes.find((r) => r.name === entry.recipe)
            if (!recipe) return null
            const transport = await getTransport()
            const r = entry.result
            // Telegram's own file first (the relay seeks fast through it), then a fresh direct link.
            if (r.msgId) {
                const live = await transport.getMessage(r.bot, r.msgId).catch(() => null)
                if (live?.snapshot?.media) return {kind: 'file', raw: live.raw, size: live.snapshot.media.size, fileName: live.snapshot.media.fileName, mimeType: live.snapshot.media.mimeType}
            }
            if (r.kind === 'url' && r.url && Date.now() - (entry.refreshedAt || entry.at) < urlTtlMs) return {kind: 'url', url: r.url}
            if (!refresh) return null // e.g. a file-info read: not worth asking the bot again
            const refreshed = await this.refresh(entry.key)
            if (!refreshed) return null
            if (!refreshed.msgId && refreshed.kind === 'url') return {kind: 'url', url: refreshed.url}
            const live = await transport.getMessage(refreshed.bot, refreshed.msgId).catch(() => null)
            if (live?.snapshot?.media) return {kind: 'file', raw: live.raw, size: live.snapshot.media.size, fileName: live.snapshot.media.fileName, mimeType: live.snapshot.media.mimeType}
            return refreshed.kind === 'url' && refreshed.url ? {kind: 'url', url: refreshed.url} : null
        },

        /** Get a fresh file/link for a cached entry: hand-off code first, full search second. */
        refresh(key) {
            const rkey = `refresh:${key}`
            if (inflight.has(rkey)) return inflight.get(rkey)
            const job = (async () => {
                const entry = store.get(key)
                if (!entry) return null
                const recipe = recipes.find((r) => r.name === entry.recipe)
                const handoff = entry.result?.handoff
                let outcome = null
                if (handoff?.code) {
                    try { outcome = await flowOnce(recipe, entry.query, handoff, handoff.bot) } catch (error) { outcome = {status: 'error', reason: String(error?.message || error)} }
                }
                if (outcome?.status !== 'ok') outcome = await search(recipe, entry.query)
                log('info', 'telegram refresh', {recipe: recipe.name, title: entry.query.title, status: outcome.status, reason: outcome.reason})
                if (outcome.status !== 'ok') return null
                const result = {...outcome.result, handoff: outcome.result.handoff || handoff || null}
                store.refresh(key, result)
                return result
            })().finally(() => inflight.delete(rkey))
            inflight.set(rkey, job)
            return job
        },

        /** Is the account connected and does every bot still answer? */
        async healthCheck({replyTimeoutMs = 20_000} = {}) {
            health.lastRun = new Date().toISOString()
            let transport
            try {
                transport = await getTransport()
                await transport.ping()
                health.account = {ok: true}
            } catch (error) {
                health.account = {ok: false, error: String(error?.message || error)}
                for (const r of recipes) health.bots[r.name] = {ok: false, error: 'account offline', at: health.lastRun}
                return health
            }
            for (const recipe of recipes) {
                const started = Date.now()
                try {
                    await queue.run(recipe.bot, async () => {
                        const before = await transport.recent(recipe.bot, 3)
                        await pace()
                        await transport.send(recipe.bot, recipe.health.command || '/start')
                        const end = Date.now() + replyTimeoutMs
                        while (Date.now() < end) {
                            await transport.waitForUpdate(recipe.bot, Math.min(1500, end - Date.now()))
                            const now = await transport.recent(recipe.bot, 3)
                            if (now.some((m) => !m.out && !before.some((b) => b.id === m.id))) return
                        }
                        throw new FlowError('timeout', `no reply in ${Math.round(replyTimeoutMs / 1000)}s`)
                    })
                    health.bots[recipe.name] = {ok: true, ms: Date.now() - started, at: new Date().toISOString()}
                } catch (error) {
                    health.bots[recipe.name] = {ok: false, error: String(error?.message || error), at: new Date().toISOString()}
                    log('warn', 'telegram bot health check failed', {recipe: recipe.name, error: String(error?.message || error)})
                }
            }
            return health
        },

        status() {
            return {
                recipes: recipes.map((r) => ({name: r.name, bot: `@${r.bot}`, types: r.types})),
                cache: store.stats(),
                floodPauseMs: pacer.pausedFor(),
                lookupsRunning: [...inflight.keys()].length,
                health,
            }
        },
    }
}

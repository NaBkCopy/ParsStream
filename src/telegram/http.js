// HTTP side of the Telegram indexer, used by server.js (the single-server/VPS runtime):
//   /tg/v/<id>/<file>   video relay: streams the Telegram file with Range support, or
//                       redirects to the bot's direct link (refreshed when it expired)
//   /tg/health          account + per-bot health (details only with ?key=TG_ADMIN_KEY)
// plus addTelegramStreams(), which adds the indexer's streams to a /stream/ response.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

import {createTelegramIndexer} from './indexer.js'
import {loadRecipes} from './recipe.js'
import {createPacer} from './queue.js'
import {createStore} from './store.js'

const jlog = (level, message, meta = {}) => {
    if (level === 'debug' && !/^(1|true|debug)$/i.test(String(process.env.TG_DEBUG || ''))) return
    const line = JSON.stringify({level, message, ...meta})
    if (level === 'error' || level === 'warn') console.error(line)
    else console.log(line)
}

/** Build the indexer from env, or null when Telegram is not configured. */
export function createTelegramFromEnv(env = process.env, {log = jlog, transportFactory} = {}) {
    if (/^(0|false|off)$/i.test(String(env.TG_ENABLED || ''))) return null
    if (!env.TG_API_ID || !env.TG_API_HASH || !env.TG_SESSION) return null
    const recipes = loadRecipes({
        env,
        log,
        readFile: (file) => {
            const p = path.isAbsolute(file) ? file : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', file)
            return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''
        },
    })
    if (!recipes.length) {
        log('warn', 'telegram is configured but no bot recipes were found (TG_RECIPES_FILE / TG_RECIPES)')
        return null
    }
    const pacer = createPacer({gapMs: Number(env.TG_ACTION_GAP_MS) || 1500})
    const store = createStore({file: env.TG_DB_PATH || path.join(process.cwd(), 'data', 'telegram-index.json'), secret: env.TG_LINK_SECRET || ''})
    let transportPromise = null
    let failedAt = 0
    const getTransport = () => {
        if (!transportPromise) {
            if (Date.now() - failedAt < 60_000) return Promise.reject(new Error('telegram login failed recently'))
            const factory = transportFactory || (async () => (await import('./transport.js')).createTelegramTransport({
                apiId: env.TG_API_ID,
                apiHash: env.TG_API_HASH,
                session: env.TG_SESSION,
                log,
                onFloodWait: (s) => { pacer.floodWait(s); log('warn', 'telegram flood wait', {seconds: s}) },
            }))
            transportPromise = factory().catch((error) => {
                transportPromise = null
                failedAt = Date.now()
                log('error', 'telegram connect failed', {error: String(error?.message || error)})
                throw error
            })
        }
        return transportPromise
    }
    const indexer = createTelegramIndexer({
        recipes,
        store,
        getTransport,
        log,
        pacer,
        waitMs: Number(env.TG_STREAM_WAIT_MS) || 14_000,
        urlTtlMs: (Number(env.TG_URL_TTL_MIN) || 180) * 60_000,
    })
    indexer.adminKey = String(env.TG_ADMIN_KEY || env.ADMIN_PASSWORD || '')
    indexer.connect = getTransport
    indexer.startHealthTimer = () => {
        const minutes = env.TG_HEALTH_INTERVAL_MIN === undefined ? 60 : Number(env.TG_HEALTH_INTERVAL_MIN)
        if (!(minutes > 0)) return null
        const run = () => indexer.healthCheck().catch(() => {})
        const first = setTimeout(run, 60_000)
        const every = setInterval(run, minutes * 60_000)
        first.unref?.(); every.unref?.()
        return () => { clearTimeout(first); clearInterval(every) }
    }
    return indexer
}

/** /stream/<type>/<id>.json (optionally under /c/<config>/) -> {type, id} or null. */
export function parseStreamPath(pathname) {
    const m = String(pathname || '').match(/^(?:\/p1[A-Za-z0-9_-]+)?\/stream\/(movie|series)\/([^/]+)\.json$/)
    if (!m) return null
    return {type: m[1], id: decodeURIComponent(m[2])}
}

/** tt123:2:5 / tmdb:99:2:5 -> {imdbId|tmdbId, season, episode}. */
export function parseVideoId(id) {
    let m = String(id).match(/^(tt\d+)(?::(\d+):(\d+))?$/)
    if (m) return {imdbId: m[1], season: m[2] ? Number(m[2]) : null, episode: m[3] ? Number(m[3]) : null}
    m = String(id).match(/^tmdb:(\d+)(?::(\d+):(\d+))?$/)
    if (m) return {tmdbId: m[1], season: m[2] ? Number(m[2]) : null, episode: m[3] ? Number(m[3]) : null}
    return null
}

const titleCache = new Map()
/** English title + year from Cinemeta (IMDb ids) or TMDB (tmdb: ids). */
export async function lookupTitle(type, ref, env = {}, fetcher = fetch) {
    const k = `${type}:${ref.imdbId || ref.tmdbId}`
    if (titleCache.has(k)) return titleCache.get(k)
    let out = null
    try {
        if (ref.imdbId) {
            const res = await fetcher(`https://v3-cinemeta.strem.io/meta/${type}/${ref.imdbId}.json`, {signal: AbortSignal.timeout(6000)})
            const meta = res.ok ? (await res.json())?.meta : null
            if (meta?.name) out = {title: meta.name, year: Number(String(meta.year || meta.releaseInfo || '').slice(0, 4)) || null, imdbId: ref.imdbId}
        } else if (ref.tmdbId && env.TMDB_API_KEY) {
            const kind = type === 'series' ? 'tv' : 'movie'
            const res = await fetcher(`https://api.themoviedb.org/3/${kind}/${ref.tmdbId}?append_to_response=external_ids&api_key=${encodeURIComponent(env.TMDB_API_KEY)}`, {signal: AbortSignal.timeout(6000)})
            const d = res.ok ? await res.json() : null
            const name = d?.title || d?.name
            if (name) out = {title: name, year: Number(String(d.release_date || d.first_air_date || '').slice(0, 4)) || null, imdbId: d.imdb_id || d.external_ids?.imdb_id || null}
        }
    } catch { /* no title */ }
    if (out) {
        titleCache.set(k, out)
        if (titleCache.size > 5000) titleCache.delete(titleCache.keys().next().value)
    }
    return out
}

/** Streams from the indexer for one stream request (empty on any problem). */
export async function telegramStreamsFor(indexer, pathname, baseUrl, env = {}, fetcher = fetch) {
    const route = parseStreamPath(pathname)
    const ref = route && parseVideoId(route.id)
    if (!ref) return []
    if (route.type === 'series' && (ref.season == null || ref.episode == null)) return []
    const t = await lookupTitle(route.type, ref, env, fetcher)
    if (!t) return []
    return indexer.findStreams({type: route.type, title: t.title, year: t.year, imdbId: t.imdbId || null, season: ref.season, episode: ref.episode}, {baseUrl})
}

function parseRange(header, size) {
    const m = String(header || '').match(/^bytes=(\d*)-(\d*)$/)
    if (!m || !size) return null
    let start = m[1] === '' ? null : Number(m[1])
    let end = m[2] === '' ? null : Number(m[2])
    if (start == null) { start = Math.max(0, size - end); end = size - 1 } else if (end == null || end >= size) end = size - 1
    if (start > end || start >= size) return {invalid: true}
    return {start, end}
}

/** Handles /tg/... requests. Returns false when the path is not ours. */
export async function handleTelegramRequest(indexer, req, res) {
    const url = new URL(req.url, 'http://local')
    if (url.pathname === '/tg/health') {
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        if (!indexer) { res.end(JSON.stringify({enabled: false})); return true }
        const authorized = indexer.adminKey && url.searchParams.get('key') === indexer.adminKey
        if (authorized && url.searchParams.get('run') === '1') await indexer.healthCheck()
        const status = indexer.status()
        const ok = status.health.account?.ok !== false && Object.values(status.health.bots).every((b) => b.ok)
        res.end(JSON.stringify(authorized ? {enabled: true, ok, ...status} : {enabled: true, ok}))
        return true
    }
    const m = url.pathname.match(/^\/tg\/v\/([A-Za-z0-9_-]{16,40})(?:\/[^/]*)?$/)
    if (!m) return false
    if (!indexer) { res.statusCode = 404; res.end('not found'); return true }
    if (!['GET', 'HEAD'].includes(req.method)) { res.statusCode = 405; res.end(); return true }
    let target
    try {
        // The addon's own file-info read (lib/media-probe.js) never makes the bot refresh a link.
        target = await indexer.resolve(m[1], {refresh: !req.headers['x-parsstream-probe']})
    } catch (error) {
        jlog('warn', 'telegram relay resolve failed', {error: String(error?.message || error)})
    }
    if (!target) { res.statusCode = 404; res.end('stream not available'); return true }
    if (target.kind === 'url') {
        res.statusCode = 302
        res.setHeader('location', target.url)
        res.setHeader('cache-control', 'no-store')
        res.end()
        return true
    }
    const size = Number(target.size) || 0
    const range = parseRange(req.headers.range, size)
    res.setHeader('accept-ranges', 'bytes')
    res.setHeader('content-type', target.mimeType || 'video/mp4')
    res.setHeader('access-control-allow-origin', '*')
    res.setHeader('cache-control', 'no-store')
    if (range?.invalid) {
        res.statusCode = 416
        res.setHeader('content-range', `bytes */${size}`)
        res.end()
        return true
    }
    const start = range ? range.start : 0
    const end = range ? range.end : size - 1
    if (range) {
        res.statusCode = 206
        res.setHeader('content-range', `bytes ${start}-${end}/${size}`)
    } else res.statusCode = 200
    if (size) res.setHeader('content-length', String(end - start + 1))
    if (req.method === 'HEAD') { res.end(); return true }

    const controller = new AbortController()
    res.on('close', () => controller.abort())
    let remaining = size ? end - start + 1 : Infinity
    try {
        const transport = await indexer.connect()
        for await (const chunk of transport.download(target.raw, {offset: start, limit: size ? remaining : undefined, signal: controller.signal})) {
            const piece = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
            remaining -= piece.length
            if (!res.write(piece)) await new Promise((r) => { res.once('drain', r); res.once('close', r) })
            if (remaining <= 0 || res.destroyed) break
        }
        res.end()
    } catch (error) {
        if (!controller.signal.aborted) jlog('warn', 'telegram relay stream failed', {error: String(error?.message || error)})
        res.destroy()
    }
    return true
}

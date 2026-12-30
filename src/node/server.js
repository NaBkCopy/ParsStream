// Single-server runtime (VPS, Oracle free tier, Docker): the same addon handler as on
// Cloudflare/Vercel, plus the parts that need a long-running Node process:
//   - the Telegram indexer and its /tg/ video relay
//   - the dead-link filter and the file-info probe (audio/subtitle tracks, dub-matched subtitles)
//   - the F2Media page relay (/api/f2relay), the Film2Movie video relay (/api/f2mstream) and
//     the ranged-read relay (/api/headread)
//
// Settings come from the process environment (`node --env-file=.env src/node/server.js`).
// Put it behind Caddy or nginx for HTTPS; the public address is PUBLIC_BASE_URL, else
// Host + X-Forwarded-Proto.
import nodePath from 'node:path'
import http from 'node:http'
import {Readable} from 'node:stream'
import {pathToFileURL} from 'node:url'

import {createAddon} from '../core/addon.js'
import {decodeConfig} from '../core/config.js'
import {withDescription} from '../core/format.js'
import {isOff} from '../core/util.js'
import f2relay from './f2relay.js'
import f2mstream from './f2mstream.js'
import headread from './headread.js'
import {createTelegramFromEnv, handleTelegramRequest, parseStreamPath, telegramStreamsFor} from '../telegram/http.js'
import {createLinkChecker} from './link-check.js'
import {createMediaProbe} from './media-probe.js'
import {isMobomoviesStream} from '../providers/mobomovies.js'
import {startMobomoviesSession} from './mobomovies-session.js'
import {addTorboxStreams, handleTorboxRequest, initTorbox, torboxEnabled} from './torbox.js'
import {startLookapoSession} from './lookapo-session.js'

export function loadServerEnv(processEnv = process.env) {
    return Object.fromEntries(Object.entries(processEnv).filter(([, v]) => typeof v === 'string'))
}

/**
 * Finish a /stream/ JSON response: drop links that don't answer (when a checker is given), then
 * put the Telegram streams first (dubbed, so they lead). The Telegram lookup has its own time
 * limit (TG_STREAM_WAIT_MS); when it runs out the other streams are shown without it.
 */
export async function mergeTelegramStreams(response, tgStreamsPromise, {checker = null, localize, probe = null, titleId = '', probeWaitMs = 1500, moboReplacesTelegram = true, moboProbeWaitMs = 5000} = {}) {
    if (response.status !== 200) return response
    let data
    try { data = JSON.parse(await response.clone().text()) } catch { return response }
    let rest = Array.isArray(data?.streams) ? data.streams : []
    // Start the header reads early (Telegram's as soon as they arrive, a site link as soon as the
    // link check says it answers, so hidden dead links are never read); the wait for them below
    // counts from here, so it overlaps the link check instead of adding to it.
    const probeStart = Date.now()
    const warm = (list) => probe && list?.length && probe.enrich(list, {localize, budgetMs: 0}).catch(() => {})
    if (probe) {
        Promise.resolve(tgStreamsPromise).then(warm).catch(() => {})
        if (!checker) warm(rest)
    }
    const dropped = []
    const onDrop = (st, why) => { let host = ''; try { host = new URL(st.url).host } catch { /* */ } dropped.push(`${host}: ${why}`) }
    const onVerdict = (st, ok) => { if (ok) warm([st]) }
    const checking = checker ? checker.filter(rest, {skip: (s) => /\/tg\/v\//.test(s.url), localize, onDrop, onVerdict}).catch(() => rest) : Promise.resolve(rest)
    const checked = await checking
    // MoboMovies links (direct, checked above) take Telegram's place: when one plays, the Telegram
    // lookup is not waited for at all. Telegram only fills in when MoboMovies has nothing.
    const mobo = checked.filter(isMobomoviesStream)
    const extra = moboReplacesTelegram && mobo.length ? [] : await Promise.resolve(tgStreamsPromise).catch(() => [])
    // MoboMovies files answer fast; give their header reads (audio/subtitle tracks) a longer wait
    // than the general one so even a title's first list shows them.
    if (probe && mobo.length && moboProbeWaitMs > 0) {
        try { await probe.enrich(mobo, {localize, budgetMs: Math.max(0, moboProbeWaitMs - (Date.now() - probeStart))}) } catch { /* keep going */ }
    }
    if (dropped.length) console.log(JSON.stringify({level: 'info', message: 'dead links hidden', total: rest.length, hidden: dropped.length, why: dropped.slice(0, 20)}))
    if (!extra?.length && checked.length === rest.length && !probe) return response
    rest = checked
    let streams = [...(extra || []), ...rest]
    const report = {complete: true}
    if (probe) {
        try { streams = await probe.enrich(streams, {titleId, localize, budgetMs: Math.max(0, probeWaitMs - (Date.now() - probeStart)), report}) } catch { /* keep the plain list */ }
    }
    const headers = new Headers(response.headers)
    headers.delete('content-length')
    // Keep the list's own caching unless it holds per-request parts (Telegram, hidden dead
    // links) or file info that is still being read.
    if (extra?.length || dropped.length || !report.complete) headers.set('cache-control', 'no-store')
    return new Response(JSON.stringify({...data, streams: withDescription(streams)}), {status: 200, headers})
}

/** /subtitles/movie/tt1.json or /subtitles/series/tt1:1:2/filename=a.mkv&videoSize=9.json -> {type, id, extra}. */
export function parseSubtitlePath(pathname) {
    const m = String(pathname || '').match(/^(?:\/p1[A-Za-z0-9_-]+)?\/subtitles\/(movie|series)\/([^/]+?)(?:\/([^/]*))?\.json$/)
    if (!m) return null
    let extra = {}
    // Parse the raw (still encoded) text: decoding first would split "Tom %26 Jerry" at the "&".
    // A literal "+" is part of the name (apps encode spaces as %20), so keep it.
    try { extra = Object.fromEntries(new URLSearchParams(String(m[3] || '').replace(/\+/g, '%2B'))) } catch { /* none */ }
    return {type: m[1], id: decodeURIComponent(m[2]), extra: {filename: extra.filename || '', videoSize: Number(extra.videoSize) || 0}}
}

/** Put the dub-matched subtitles first in a /subtitles/ response. */
export async function addDubSubtitles(response, own) {
    if (!own?.length || response.status !== 200) return response
    let data
    try { data = JSON.parse(await response.clone().text()) } catch { data = {} }
    const list = Array.isArray(data?.subtitles) ? data.subtitles : []
    const headers = new Headers(response.headers)
    headers.delete('content-length')
    headers.set('content-type', 'application/json; charset=utf-8')
    headers.set('cache-control', 'no-store')
    return new Response(JSON.stringify({...data, subtitles: [...own, ...list]}), {status: 200, headers})
}

/**
 * Range relay for file-info reads from hosts that answer this server too slowly: MEDIA_PROBE_RELAY_URL,
 * else api/headread next to the F2Media relay on Vercel. MEDIA_PROBE_RELAY_URL=0 turns it off.
 */
export function mediaProbeRelay(env = {}) {
    const set = String(env.MEDIA_PROBE_RELAY_URL || '').trim()
    if (/^(0|false|off)$/i.test(set)) return {}
    const f2 = String(env.F2MEDIA_RELAY_URL || '').trim()
    const relayUrl = set || (/\/api\/f2relay\/?$/.test(f2) ? f2.replace(/\/api\/f2relay\/?$/, '/api/headread') : '')
    return relayUrl ? {relayUrl, relayKey: String(env.F2MEDIA_RELAY_KEY || '').trim()} : {}
}

function publicBase(req, env) {
    const fixed = String(env.PUBLIC_BASE_URL || '').replace(/\/+$/, '')
    if (fixed) return fixed
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim()
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim()
    return `${proto === 'https' ? 'https' : 'http'}://${host}`
}

/** Telegram streams are on unless a personal config leaves "telegram" out of its sources. */
export function wantsTelegram(pathname) {
    const seg = String(pathname || '').match(/^\/(p1[A-Za-z0-9_-]+)\//)?.[1]
    if (!seg) return true
    const config = decodeConfig(seg)
    return !config?.sources || config.sources.includes('telegram')
}

export function createServer(env = loadServerEnv(), options = {}) {
    const {telegram = createTelegramFromEnv(env), fetcher = fetch} = options
    const checker = isOff(env.LINK_CHECK) ? null : createLinkChecker({
        fetcher,
        timeoutMs: Number(env.LINK_CHECK_TIMEOUT_MS) || 3000,
    })
    const probe = options.probe !== undefined ? options.probe : (isOff(env.MEDIA_PROBE) ? null : createMediaProbe({
        fetcher,
        dir: env.MEDIA_PROBE_DIR || nodePath.join(process.cwd(), 'data', 'media'),
        ...mediaProbeRelay(env),
    }))
    const probeWaitMs = Number(env.MEDIA_PROBE_WAIT_MS) >= 0 && env.MEDIA_PROBE_WAIT_MS !== undefined ? Number(env.MEDIA_PROBE_WAIT_MS) : 1500
    const localPort = Number(env.PORT) > 0 ? Number(env.PORT) : 7000
    const addon = createAddon({env, fetcher})
    const serverFlags = {__TELEGRAM: telegram ? '1' : '', __SUBTITLES: probe ? '1' : ''}

    return http.createServer(async (req, res) => {
        try {
            const base = publicBase(req, env)
            const path = req.url || '/'
            const reqEnv = {...serverFlags}
            // The Film2Movie video relay always points at this server.
            if (!env.FILM2MOVIE_RELAY_URL) reqEnv.FILM2MOVIE_RELAY_URL = `${base}/api/f2mstream`
            if (/^\/api\/f2relay(?:\?|$)/.test(path)) return await f2relay(req, res)
            if (/^\/api\/f2mstream(?:\?|$)/.test(path)) return await f2mstream(req, res)
            if (/^\/api\/headread(?:\?|$)/.test(path)) return await headread(req, res)
            if (path.startsWith('/tb/') && torboxEnabled(env)) return await handleTorboxRequest(req, res, env)
            if (path.startsWith('/tg/') && await handleTelegramRequest(telegram, req, res)) return
            // Subtitles taken from a SoftSub copy and matched to one dubbed file.
            const dubsub = path.match(/^\/dubsub\/(CS-[0-9a-z]{6})\.srt(?:\?|$)/)
            if (dubsub) {
                const body = probe?.readSubtitle(dubsub[1])
                res.statusCode = body ? 200 : 404
                res.setHeader('content-type', body ? 'application/x-subrip; charset=utf-8' : 'text/plain')
                res.setHeader('access-control-allow-origin', '*')
                if (body) res.setHeader('cache-control', 'public, max-age=86400')
                return res.end(body || 'not found')
            }
            const plainPath = path.split('?')[0]
            const streamPath = req.method === 'GET' ? parseStreamPath(plainPath) : null
            const tgStreams = streamPath && telegram && wantsTelegram(plainPath) ? telegramStreamsFor(telegram, plainPath, base, env, fetcher).catch(() => []) : null

            const headers = new Headers()
            for (const [k, v] of Object.entries(req.headers)) {
                if (v === undefined || k.startsWith(':')) continue
                headers.set(k, Array.isArray(v) ? v.join(', ') : String(v))
            }
            if (!headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim())
            const controller = new AbortController()
            res.on('close', () => { if (!res.writableFinished) controller.abort() })
            const request = new Request(`${base}${path}`, {method: req.method, headers, signal: controller.signal})
            let response = await addon.handle(request, reqEnv)
            if (streamPath && (tgStreams || checker || probe)) {
                // Links that point back at this server (/nk/, /hp/, relays) are checked over loopback.
                const localize = (u) => (u.startsWith(base) ? `http://127.0.0.1:${localPort}${u.slice(base.length)}` : u)
                response = await mergeTelegramStreams(response, tgStreams || [], {
                    checker, localize, probe, titleId: streamPath.id, probeWaitMs,
                    moboReplacesTelegram: !isOff(env.MOBOMOVIES_REPLACES_TELEGRAM),
                    moboProbeWaitMs: env.MOBOMOVIES_PROBE_WAIT_MS !== undefined && Number(env.MOBOMOVIES_PROBE_WAIT_MS) >= 0 ? Number(env.MOBOMOVIES_PROBE_WAIT_MS) : 5000,
                })
            }
            if (streamPath) {
                response = await addTorboxStreams(response, {titleId: streamPath.id, base, env})
            }
            const subPath = probe && req.method === 'GET' ? parseSubtitlePath(plainPath) : null
            if (subPath) response = await addDubSubtitles(response, probe.subtitlesFor(subPath.id, subPath.extra, base))

            res.statusCode = response.status
            response.headers.forEach((v, k) => {
                if (['content-encoding', 'transfer-encoding', 'connection'].includes(k)) return
                res.setHeader(k, v)
            })
            if (!response.body || req.method === 'HEAD') { res.end(); return }
            // Stream bodies (video passthrough) instead of buffering them.
            const body = Readable.fromWeb(response.body)
            body.on('error', () => res.destroy())
            body.pipe(res)
        } catch (error) {
            if (!res.headersSent) { res.statusCode = 500; res.setHeader('content-type', 'text/plain') }
            res.end('internal error')
            console.error(JSON.stringify({level: 'error', message: 'request failed', error: String(error?.message || error)}))
        }
    })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const env = loadServerEnv()
    const port = Number(env.PORT) > 0 ? Number(env.PORT) : 7000
    const host = env.HOST || '127.0.0.1'
    const telegram = createTelegramFromEnv(env)
    // MoboMovies e-mail sign-in (MOBOMOVIES_EMAIL/PASSWORD): saved session + VIP check every 12 h.
    startMobomoviesSession(env)
    startLookapoSession(env)
    initTorbox(env)
    const server = createServer(env, {telegram})
    server.listen(port, host, () => console.log(`ParsStream on http://${host}:${port}/manifest.json`))
    if (telegram) {
        // Log in at start so the first stream request doesn't wait for it; check bots periodically.
        telegram.connect().catch(() => {})
        telegram.startHealthTimer()
        console.log(`Telegram indexer on: ${telegram.recipes.map((r) => '@' + r.bot).join(', ')}`)
    }
    const stop = () => server.close(() => process.exit(0))
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
}

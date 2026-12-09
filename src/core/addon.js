// The addon itself: one fetch-style handler (Request -> Response) that runs unchanged on
// Cloudflare Workers, Vercel and Node.
//
//   /manifest.json                       server defaults
//   /<config>/manifest.json              personal config link (see config.js)
//   [/<config>]/stream/<type>/<id>.json
//   [/<config>]/catalog/<type>/<id>[/<extra>].json
//   [/<config>]/meta/<type>/<id>.json
//   /sources.json                        what this server offers (used by the website)
//   /health                              liveness
//   /configure, /                        to the website's config builder
//   /nk/..., /hp/...                     video passthroughs for Referer-locked hosts

import {buildManifest, siteUrl, VERSION} from './manifest.js'
import {decodeConfig, settingsFor} from './config.js'
import {collectStreams, ownerOf} from './streams.js'
import {isMergedCatalog, mergedCatalog} from './merged.js'
import {withDescription} from './format.js'
import {createCache} from './cache.js'
import {createHttp} from './http.js'
import {createRateLimiter, clientAddress} from './rate-limit.js'
import {log, numberSetting, withDeadline} from './util.js'
import {PROVIDERS, describeSources} from '../providers/index.js'
import {createF2RelayClient, createSiteRelayClient} from '../relay/f2-relay.js'
import {handleNamakadeMedia} from '../relay/namakade-media.js'
import {handleHlsPassthrough} from '../relay/hls-passthrough.js'

const CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET, HEAD, OPTIONS',
}

export function json(data, {status = 200, maxAge = 0, headers = {}} = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            ...CORS,
            'content-type': 'application/json; charset=utf-8',
            'cache-control': maxAge > 0 ? `public, max-age=${maxAge}` : 'no-store',
            ...headers,
        },
    })
}

const ROUTE = /^(?:\/(p1[A-Za-z0-9_-]{2,}))?\/(manifest\.json|stream|catalog|meta|subtitles)(?:\/(movie|series|[a-z]+)\/([^/]+?)(?:\/([^/]+?))?)?(?:\.json)?$/

/** {config, resource, type, id, extra} for an addon path, or null. */
export function parseAddonPath(pathname) {
    const m = String(pathname || '').match(ROUTE)
    if (!m) return null
    const [, config, resource, type, rawId, rawExtra] = m
    if (resource === 'manifest.json') return type ? null : {config: config || null, resource: 'manifest'}
    if (!type || !rawId) return null
    let id
    try { id = decodeURIComponent(rawId) } catch { return null }
    const extra = {}
    if (rawExtra) {
        // Keep a literal "+" (apps encode spaces as %20).
        for (const [k, v] of new URLSearchParams(rawExtra.replace(/\+/g, '%2B'))) extra[k] = v
    }
    return {config: config || null, resource, type, id, extra}
}

/**
 * createAddon({env, providers, fetcher}) -> {handle(request, extraEnv?), providers}
 * extraEnv is merged over env per request (the Node server uses it for its own relay URLs).
 */
export function createAddon({env: baseEnv = {}, providers = PROVIDERS, fetcher = globalThis.fetch} = {}) {
    const streamCache = createCache({max: 3000})
    const limiter = createRateLimiter({perMinute: numberSetting(baseEnv.RATE_LIMIT_PER_MIN, 90)})
    const http = createSiteRelayClient(createF2RelayClient(createHttp(fetcher), baseEnv), baseEnv)

    async function handle(request, extraEnv = {}) {
        const url = new URL(request.url)
        const origin = String(baseEnv.PUBLIC_BASE_URL || url.origin).replace(/\/+$/, '')
        const path = url.pathname.replace(/\/{2,}/g, '/')
        if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers: CORS})
        if (!['GET', 'HEAD'].includes(request.method)) return json({error: 'method not allowed'}, {status: 405})

        if (path.startsWith('/nk/')) return handleNamakadeMedia(request, path, fetcher)
        if (path.startsWith('/hp/')) return handleHlsPassthrough(request, path, origin, fetcher)
        if (path === '/health') return json({ok: true, name: 'ParsStream', version: VERSION})
        if (path === '/sources.json') {
            const env = {...baseEnv, ...extraEnv}
            const offered = providers.filter((p) => p.available(env))
            return json({version: VERSION, sources: describeSources(offered).map((s) => ({...s, serverDefault: offered.find((p) => p.id === s.id).enabled(env)}))}, {maxAge: 300})
        }
        const route = parseAddonPath(path)
        if (!route) {
            const m = path.match(/^(?:\/(p1[A-Za-z0-9_-]+))?\/(configure)?\/?$/)
            if (m) {
                const target = new URL(siteUrl(baseEnv) + '/configure.html')
                target.searchParams.set('server', origin)
                return Response.redirect(target.toString(), 302)
            }
            return json({error: 'not found'}, {status: 404})
        }

        const config = route.config ? decodeConfig(route.config) : null
        if (route.config && !config) return json({error: 'bad config link'}, {status: 400})
        const env = settingsFor({...baseEnv, ...extraEnv}, providers, config)
        const active = providers.filter((p) => p.available(env))

        if (route.resource === 'manifest') return json(buildManifest(env, active), {maxAge: 3600})

        if (limiter.enabled) {
            const verdict = limiter.hit(clientAddress(request))
            if (!verdict.ok) return json({error: 'too many requests'}, {status: 429, headers: {'retry-after': String(verdict.retryAfter)}})
        }
        const ctx = {env, providers: active, fetcher, http, origin}

        if (route.resource === 'stream') {
            const key = `${route.config || '-'}|${route.type}|${route.id}`
            const ttl = numberSetting(env.STREAM_CACHE_SEC, 120) * 1000
            const streams = await streamCache.remember(key, (list) => (list.length ? ttl : Math.min(ttl, 30_000)), async () => {
                const started = Date.now()
                const {streams: list} = await collectStreams(route.type, route.id, ctx)
                log('info', 'streams', {type: route.type, id: route.id, count: list.length, ms: Date.now() - started})
                return list
            }).catch((error) => {
                log('error', 'stream lookup failed', {id: route.id, error: String(error?.message || error)})
                return []
            })
            return json({streams: withDescription(streams)}, {maxAge: streams.length ? 60 : 10})
        }

        if (route.resource === 'catalog') {
            if (isMergedCatalog(route.id)) {
                const data = await withDeadline(mergedCatalog(route.id, route.extra, ctx), 20_000, {metas: []})
                return json({metas: data?.metas || []}, {maxAge: 600})
            }
            const owner = active.find((p) => p.enabled(env) && p.catalogs && p.catalogs(env, env.__LANG || 'fa').some((c) => c.id === route.id && c.type === route.type))
            if (!owner?.catalog) return json({metas: []}, {maxAge: 60})
            const data = await withDeadline(owner.catalog(route.type, route.id, route.extra, ctx), 15_000, {metas: []})
            return json({metas: data?.metas || []}, {maxAge: 600})
        }

        // Subtitles are added by the Node server's file probe (dub-matched Persian subtitles).
        if (route.resource === 'subtitles') return json({subtitles: []}, {maxAge: 60})

        if (route.resource === 'meta') {
            const owner = ownerOf(route.id, active)
            if (!owner?.meta || !owner.enabled(env)) return json({meta: null}, {status: 404})
            const data = await withDeadline(owner.meta(route.type, route.id, ctx), 15_000, null)
            return data?.meta ? json({meta: data.meta}, {maxAge: 1800}) : json({meta: null}, {status: 404})
        }
        return json({error: 'not found'}, {status: 404})
    }

    return {handle, providers}
}

import {isF2MediaHost} from '../core/hosts.js'

function withParams(url, params) {
    const u = new URL(String(url))
    for (const [k, v] of Object.entries(params || {})) {
        if (v === undefined || v === null) continue
        u.searchParams.set(k, String(v))
    }
    return u.toString()
}

/**
 * F2Media blocks Cloudflare Workers (400 on every page). When F2MEDIA_RELAY_URL is set
 * (the /api/f2relay function of this repo deployed on Vercel), F2Media page requests go
 * through it; everything else uses the normal client.
 */
export function createF2RelayClient(httpClient, env = {}) {
    const relay = String(env.F2MEDIA_RELAY_URL || '').trim()
    if (!relay || !httpClient) return httpClient
    const key = String(env.F2MEDIA_RELAY_KEY || '').trim()
    const route = (url, config = {}) => {
        let target
        try { target = new URL(withParams(url, config.params)) } catch { return [url, config] }
        if (!isF2MediaHost(target.hostname)) return [url, config]
        const params = {url: target.toString()}
        if (key) params.key = key
        const {params: _ignored, ...rest} = config
        const headers = {...(rest.headers || {})}
        delete headers.Cookie
        delete headers.cookie
        return [relay, {...rest, headers, params, timeout: Math.max(Number(rest.timeout) || 0, 25_000)}]
    }
    return {
        ...httpClient,
        get: (url, config) => httpClient.get(...route(url, config)),
        post: (url, body, config) => httpClient.post(url, body, config),
    }
}

/** Extra sites that may block Workers: allowed by api/f2relay.js too. */
export const RELAY_SITE_HOSTS = ['cartoonflix.ir', 'persianhive.com']

/**
 * Same relay for other sites, only for hosts listed in SITE_RELAY_HOSTS (comma list),
 * so a site that answers Workers directly is never slowed down.
 */
export function createSiteRelayClient(httpClient, env = {}) {
    const relay = String(env.F2MEDIA_RELAY_URL || '').trim()
    const hosts = String(env.SITE_RELAY_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)
    if (!relay || !hosts.length || !httpClient) return httpClient
    const key = String(env.F2MEDIA_RELAY_KEY || '').trim()
    const matches = (host) => hosts.some((h) => host === h || host.endsWith(`.${h}`))
    return {
        ...httpClient,
        get: (url, config = {}) => {
            let target
            try { target = new URL(withParams(url, config.params)) } catch { return httpClient.get(url, config) }
            if (!matches(target.hostname.toLowerCase())) return httpClient.get(url, config)
            const {params: _p, ...rest} = config
            return httpClient.get(relay, {...rest, params: {url: target.toString(), ...(key ? {key} : {})}, timeout: Math.max(Number(rest.timeout) || 0, 25_000)})
        },
    }
}

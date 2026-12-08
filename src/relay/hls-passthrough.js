// HLS passthrough for CDNs that only answer with a Referer (players like Nuvio can't send one).
// /hp/<site>/<base64url absolute URL>/<file>: playlists are rewritten so every variant,
// init map and segment also comes through here.

const SITES = {
    ph: {hosts: ['persianhive.stream', 'persianhive.link', 'persianhive.top'], referer: 'https://persianhive.com/'},
}
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const PASS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']

const b64url = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64url = (s) => {
    const b = String(s).replace(/-/g, '+').replace(/_/g, '/')
    return decodeURIComponent(escape(atob(b + '='.repeat((4 - (b.length % 4)) % 4))))
}

const allowed = (site, url) => {
    try {
        const h = new URL(url).hostname.toLowerCase()
        return SITES[site]?.hosts.some((x) => h === x || h.endsWith(`.${x}`))
    } catch { return false }
}

export const isPassthroughHost = (site, url) => Boolean(allowed(site, url))

export function hlsPassthroughUrl(origin, site, url) {
    const file = (() => { try { return new URL(url).pathname.split('/').pop() || 'x' } catch { return 'x' } })()
    return `${origin}/hp/${site}/${b64url(url)}/${file}`
}

export function rewritePlaylist(text, upstreamUrl, origin, site) {
    const wrap = (ref) => {
        let abs
        try { abs = new URL(ref, upstreamUrl).toString() } catch { return ref }
        return allowed(site, abs) ? hlsPassthroughUrl(origin, site, abs) : abs
    }
    return String(text).split('\n').map((line) => {
        const t = line.trim()
        if (!t) return line
        if (t.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_, u) => `URI="${wrap(u)}"`)
        return wrap(t)
    }).join('\n')
}

export async function handleHlsPassthrough(request, pathname, origin, fetcher = fetch) {
    const m = pathname.match(/^\/hp\/([a-z]+)\/([A-Za-z0-9_-]+)(?:\/[^/]*)?$/)
    if (!m || !SITES[m[1]]) return new Response('Not Found', {status: 404})
    const site = m[1]
    let url
    try { url = unb64url(m[2]) } catch { return new Response('Bad Request', {status: 400}) }
    if (!allowed(site, url)) return new Response('Forbidden', {status: 403})
    const headers = {Referer: SITES[site].referer, 'User-Agent': UA, Accept: '*/*'}
    const range = request.headers.get('range')
    if (range) headers.Range = range
    const upstream = await fetcher(url, {method: request.method === 'HEAD' ? 'HEAD' : 'GET', headers, redirect: 'follow', cache: 'no-store'})
    const out = new Headers({'access-control-allow-origin': '*', 'cache-control': 'no-store'})
    const ct = upstream.headers.get('content-type') || ''
    const isPlaylist = /mpegurl/i.test(ct) || /\.m3u8(\?|$)/i.test(new URL(upstream.url || url).pathname)
    if (isPlaylist && request.method !== 'HEAD' && upstream.ok) {
        const body = rewritePlaylist(await upstream.text(), upstream.url || url, origin, site)
        out.set('content-type', 'application/vnd.apple.mpegurl')
        return new Response(body, {status: 200, headers: out})
    }
    for (const h of PASS) {
        const v = upstream.headers.get(h)
        if (v) out.set(h, v)
    }
    return new Response(request.method === 'HEAD' ? null : upstream.body, {status: upstream.status, headers: out})
}

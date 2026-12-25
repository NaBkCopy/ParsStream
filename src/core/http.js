// The HTTP client handed to sources: fetch underneath, with a small axios-like surface
// (get/post returning {status, data, headers, url}) so source modules stay short.
//
//   config.params        extra query parameters
//   config.timeout       milliseconds (default 12 s)
//   config.headers       request headers
//   config.responseType  'text' | 'json' | 'arraybuffer' (default: by content type)
//   config.redirect      'follow' (default) | 'manual'
//   config.okStatus      (status) => boolean, default status < 400
//
// A failed request throws an Error with .status (and .response for callers that look there).

import {BROWSER_UA} from './util.js'

export function addParams(url, params) {
    if (!params || typeof params !== 'object') return String(url)
    const u = new URL(String(url))
    for (const [k, v] of Object.entries(params)) {
        if (v === undefined || v === null) continue
        u.searchParams.delete(k)
        for (const item of Array.isArray(v) ? v : [v]) u.searchParams.append(k, String(item))
    }
    return u.toString()
}

function bodyAndType(body) {
    if (body == null) return [undefined, null]
    if (typeof body === 'string') return [body, 'application/x-www-form-urlencoded']
    if (body instanceof URLSearchParams) return [body, 'application/x-www-form-urlencoded']
    // fetch writes the multipart boundary itself
    if (typeof FormData !== 'undefined' && body instanceof FormData) return [body, null]
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return [body, 'application/octet-stream']
    return [JSON.stringify(body), 'application/json']
}

export function createHttp(fetcher = globalThis.fetch) {
    async function send(method, url, body, config = {}) {
        const target = addParams(url, config.params)
        const headers = new Headers(config.headers || {})
        if (!headers.has('user-agent')) headers.set('user-agent', BROWSER_UA)
        const [payload, type] = method === 'GET' || method === 'HEAD' ? [undefined, null] : bodyAndType(body)
        if (type && !headers.has('content-type')) headers.set('content-type', type)
        const signal = AbortSignal.timeout(Number(config.timeout) || 12_000)
        const res = await fetcher(target, {
            method,
            headers,
            body: payload,
            signal,
            redirect: config.redirect || (config.maxRedirects === 0 ? 'manual' : 'follow'),
        })
        const contentType = res.headers.get('content-type') || ''
        let data
        if (method === 'HEAD') data = null
        else if (config.responseType === 'arraybuffer') data = await res.arrayBuffer()
        else {
            const text = await res.text()
            data = text
            if (config.responseType === 'json' || /json/i.test(contentType)) {
                try { data = JSON.parse(text) } catch { /* keep text */ }
            }
        }
        const outHeaders = {}
        res.headers.forEach((v, k) => { outHeaders[k.toLowerCase()] = v })
        const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
        if (cookies.length) outHeaders['set-cookie'] = cookies
        const result = {status: res.status, data, headers: outHeaders, url: res.url || target}
        const ok = config.okStatus || config.validateStatus || ((s) => s < 400)
        if (!ok(res.status)) {
            const error = new Error(`HTTP ${res.status} for ${new URL(target).host}`)
            error.status = res.status
            error.response = result
            throw error
        }
        return result
    }
    return {
        get: (url, config) => send('GET', url, null, config),
        head: (url, config) => send('HEAD', url, null, config),
        post: (url, body, config) => send('POST', url, body, config),
    }
}

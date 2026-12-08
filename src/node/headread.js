// Small Range relay for file-info reads (lib/media-probe.js on the Oracle server).
//
// Iranian download hosts answer the Oracle server at a few KB/s, so reading the first 1 MB of a
// file there times out. Vercel reaches them at full speed. The server asks here for one byte range
// of a video or audio file: GET /api/headread?url=<https file>, with a Range header.
//
// Limits, so this is not a general proxy: https links to video/audio files only (by file
// extension), no addresses inside private networks (redirects are checked too), a Range header is
// required and may ask for at most 17 MB (the largest read the server makes), the answer must not
// be a web page or text, and the server's cookies or other headers are never sent.
// Optional RELAY_KEY env: then callers must send ?key=.

const MAX_SPAN = 17 << 20
const PASS = ['content-type', 'content-range', 'last-modified', 'etag', 'content-disposition']
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const MEDIA_PATH = /\.(mkv|mp4|m4v|mov|avi|webm|ts|mka|m4a|mp3|aac|ac3|eac3|flac|opus|dts)$/i
const MAX_REDIRECTS = 4
const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:|\[?fe80:)/i

export function parseRange(value) {
    const m = String(value || '').match(/^bytes=(\d+)-(\d+)$/)
    if (!m) return null
    const start = Number(m[1]), end = Number(m[2])
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start || end - start + 1 > MAX_SPAN) return null
    return {start, end}
}

export function allowedTarget(raw) {
    let target
    try { target = new URL(raw) } catch { return null }
    if (target.protocol !== 'https:' || target.username || target.password) return null
    if (PRIVATE_HOST.test(target.hostname)) return null
    if (!MEDIA_PATH.test(target.pathname)) return null
    return target
}

// Follow redirects by hand so each hop is checked like the first (a redirect target needs no
// media extension: download hosts often redirect to a signed or extension-less address).
async function fetchChecked(target, range) {
    let url = target
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const res = await fetch(url, {
            headers: {'User-Agent': UA, Accept: '*/*', Range: `bytes=${range.start}-${range.end}`},
            redirect: 'manual',
            signal: AbortSignal.timeout(8_000),
        })
        const loc = res.headers.get('location')
        if (![301, 302, 303, 307, 308].includes(res.status) || !loc) return res
        res.body?.cancel().catch(() => {})
        let next
        try { next = new URL(loc, url) } catch { throw new Error('bad redirect') }
        if (next.protocol !== 'https:' || next.username || next.password || PRIVATE_HOST.test(next.hostname)) throw new Error('redirect not allowed')
        url = next
    }
    throw new Error('too many redirects')
}

export default async function handler(req, res) {
    const query = new URL(req.url, 'http://relay.local').searchParams
    const key = String(process.env.RELAY_KEY || '')
    if (key && query.get('key') !== key) {
        res.statusCode = 403
        return res.end('forbidden')
    }
    if (req.method !== 'GET') {
        res.statusCode = 405
        return res.end('method not allowed')
    }
    const target = allowedTarget(query.get('url') || '')
    if (!target) {
        res.statusCode = 400
        return res.end('bad url')
    }
    const range = parseRange(req.headers.range)
    if (!range) {
        res.statusCode = 416
        return res.end('a Range of at most 17 MB is required')
    }
    let upstream
    try {
        upstream = await fetchChecked(target, range)
    } catch (error) {
        res.statusCode = 502
        return res.end(`relay failed: ${error?.message || error}`)
    }
    const type = String(upstream.headers.get('content-type') || '').toLowerCase()
    if (upstream.status >= 400 || /^text\/|json|xml|javascript/.test(type)) {
        upstream.body?.cancel().catch(() => {})
        res.statusCode = upstream.status >= 400 ? upstream.status : 415
        return res.end(upstream.status >= 400 ? `upstream ${upstream.status}` : 'not a media file')
    }
    // A host that ignores Range answers 200 with the whole file: only the start is ever wanted then.
    if (upstream.status !== 206 && range.start > 0) {
        upstream.body?.cancel().catch(() => {})
        res.statusCode = 416
        return res.end('range not supported')
    }
    res.statusCode = upstream.status
    for (const h of PASS) {
        const v = upstream.headers.get(h)
        if (v) res.setHeader(h, v)
    }
    res.setHeader('cache-control', 'no-store')
    const want = range.end - range.start + 1
    let sent = 0
    const reader = upstream.body.getReader()
    try {
        while (sent < want) {
            const {done, value} = await reader.read()
            if (done) break
            const chunk = value.length > want - sent ? value.subarray(0, want - sent) : value
            res.write(Buffer.from(chunk))
            sent += chunk.length
        }
    } catch { /* upstream broke off: send what we have */ } finally {
        reader.cancel().catch(() => {})
    }
    res.end()
}

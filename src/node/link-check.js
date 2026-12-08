// Cheap dead-link filter for stream lists (server.js only).
//
// Each link gets one tiny request: GET with "Range: bytes=0-0" (one byte), redirects followed,
// a few seconds at most. A link is hidden only on a clear "no":
//  - 404/410 or another 4xx/5xx; 401/403/429/503 only when they come with an HTML error page
//    (a bare one may be "busy" or "not from this server's network"),
//  - a web page or an error message (HTML/JSON/XML) instead of video, or a "video" under 512 KB
//    (placeholder files that some sites serve for removed titles),
//  - a host name that doesn't exist, a refused connection or a broken certificate,
//  - an HLS playlist (.m3u8) that isn't one, or whose first variant/segment is gone (the playlist
//    is read whole, it is a few KB, plus one-byte looks at one variant and one segment).
// A timeout or a reset connection says more about the route from this server than about the
// viewer's, so those links stay. Results are remembered (good: hours, dead: minutes),
// and a site whose links keep failing is skipped for a while without new requests.
// Streams without an http url (torrents) and Telegram relay links are never checked.

const DEFAULTS = {minBytes: 512 * 1024, timeoutMs: 3000, okTtlMs: 3 * 3600_000, deadTtlMs: 30 * 60_000, hostDownAfter: 3, hostDownMs: 10 * 60_000, concurrency: 16, perHost: 2, budgetMs: 4500}

export function createLinkChecker(options = {}) {
    const o = {...DEFAULTS, ...options}
    const fetcher = o.fetcher || fetch
    const results = new Map() // url -> {ok, until, why}
    const hosts = new Map() // host -> {fails, downUntil}
    const active = new Map() // key -> requests in flight
    const waiting = new Map() // key -> [resolve]
    const GLOBAL = ' all' // a space can't be in a host name

    // Slots: at most o.perHost requests at once to one host and o.concurrency in all, across
    // every filter() call. The host slot is taken first, so a busy host never holds global slots.
    async function acquire(key, limit) {
        if ((active.get(key) || 0) >= limit) await new Promise((r) => { const q = waiting.get(key) || []; q.push(r); waiting.set(key, q) })
        else active.set(key, (active.get(key) || 0) + 1)
    }
    function release(key) {
        const q = waiting.get(key)
        if (q?.length) { q.shift()(); if (!q.length) waiting.delete(key); return } // hand the slot over
        const n = (active.get(key) || 1) - 1
        if (n > 0) active.set(key, n); else active.delete(key)
    }

    function remember(url, ok, why, {soft = false} = {}) {
        // soft = no clear answer (timeout, network error): keep the link, remember briefly, and
        // don't count it against the site.
        results.set(url, {ok, why, until: Date.now() + (ok ? (soft ? 10 * 60_000 : o.okTtlMs) : o.deadTtlMs)})
        if (results.size > 20_000) results.delete(results.keys().next().value)
        let host = ''
        try { host = new URL(url).host } catch { /* ignore */ }
        const h = hosts.get(host) || {fails: 0, downUntil: 0}
        if (soft) { /* no verdict on the site */ } else if (ok) h.fails = 0
        else if (++h.fails >= o.hostDownAfter) h.downUntil = Date.now() + o.hostDownMs
        hosts.set(host, h)
        return ok
    }

    const lastWhy = (url) => results.get(url)?.why || ''

    // A connection error that can't be about the route: the name doesn't exist, nothing listens,
    // or the certificate is broken (players refuse those too). Everything else stays "unknown".
    const HARD_NET = /^(ENOTFOUND|EAI_NONAME|ECONNREFUSED|CERT_HAS_EXPIRED|ERR_TLS_CERT_ALTNAME_INVALID|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|ERR_INVALID_URL)$/
    const errCode = (e) => String(e?.cause?.code || e?.code || '')
    const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
    const isPlaylistUrl = (u) => /\.m3u8?(?:[?#]|$)/i.test(String(u))

    // Read at most `max` bytes of a body (playlists only), then let the rest go.
    async function readSome(res, max = 64 * 1024) {
        if (!res.body) return ''
        const reader = res.body.getReader()
        const chunks = []
        let n = 0
        try {
            while (n < max) {
                const {done, value} = await reader.read()
                if (done) break
                chunks.push(value)
                n += value.byteLength
            }
        } finally { reader.cancel().catch(() => {}) }
        return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8').slice(0, max)
    }

    // Total size from "Content-Range: bytes 0-0/123" or, for a plain 200, Content-Length.
    function totalSize(res) {
        const cr = res.headers.get('content-range') || ''
        const m = cr.match(/\/(\d+)\s*$/)
        if (m) return Number(m[1])
        if (res.status === 200) {
            const len = Number(res.headers.get('content-length'))
            if (Number.isFinite(len) && len >= 0 && res.headers.has('content-length')) return len
        }
        return NaN
    }

    /**
     * One look at a link. Returns {ok, why, soft}. depth > 0 means a playlist entry being followed
     * (one variant playlist, then one segment), so a playlist whose media is gone counts as dead.
     */
    async function probe(targetUrl, headers, localize, depth = 0) {
        const playlist = isPlaylistUrl(targetUrl)
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), o.timeoutMs)
        try {
            const send = {'User-Agent': UA, ...headers}
            if (!playlist) send.Range = 'bytes=0-0'
            let res = await fetcher(localize(targetUrl), {method: 'GET', redirect: 'follow', signal: controller.signal, headers: send})
            if ([401, 403, 429, 503].includes(res.status)) {
                res.body?.cancel?.().catch(() => {})
                // An HTML error page is what a player gets too (SerialBlog's "Iranian IPs only" 503,
                // F2Media's nginx 503, AslMoviez's nginx 403): dead. Only a bare answer stays unknown.
                const t = String(res.headers.get('content-type') || '').toLowerCase()
                if (t.includes('text/html') && !playlist) return {ok: false, why: `http ${res.status} error page`}
                return {ok: true, soft: true, why: `http ${res.status} (kept)`}
            }
            if (res.status >= 400) { res.body?.cancel?.().catch(() => {}); return {ok: false, why: `http ${res.status}`} }
            const type = String(res.headers.get('content-type') || '').toLowerCase()
            const finalUrl = res.url || targetUrl
            if (playlist || /mpegurl/.test(type) || isPlaylistUrl(finalUrl)) {
                if (!playlist) { // detected by type after asking for one byte: fetch the playlist itself
                    res.body?.cancel?.().catch(() => {})
                    res = await fetcher(localize(targetUrl), {method: 'GET', redirect: 'follow', signal: controller.signal, headers: {'User-Agent': UA, ...headers}})
                    if (res.status >= 400) { res.body?.cancel?.().catch(() => {}); return {ok: false, why: `playlist http ${res.status}`} }
                }
                const text = (await readSome(res)).replace(/^﻿/, '').trimStart()
                if (!text.startsWith('#EXTM3U')) return {ok: false, why: 'playlist is not a playlist'}
                if (depth >= 2) return {ok: true, why: 'ok'}
                // First media entry: a variant playlist (master) or a segment (media playlist).
                const lines = text.split(/\r?\n/).map((l) => l.trim())
                const map = text.match(/#EXT-X-MAP:[^\n]*URI="([^"]+)"/)
                const first = lines.find((l) => l && !l.startsWith('#')) || map?.[1]
                if (!first) return {ok: true, soft: true, why: 'empty playlist (kept)'}
                let next
                try { next = new URL(first, res.url || targetUrl).toString() } catch { return {ok: false, why: 'bad playlist entry'} }
                clearTimeout(timer)
                const inner = await probe(next, headers, localize, depth + 1)
                return inner.ok ? {ok: true, soft: inner.soft, why: inner.soft ? inner.why : 'ok'} : {ok: false, why: `playlist media: ${inner.why}`}
            }
            res.body?.cancel?.().catch(() => {})
            if (depth > 0) return {ok: true, why: 'ok'} // a segment: answering is enough
            if (/text\/html|application\/(json|xml)|text\/xml/.test(type)) return {ok: false, why: `${type.split(';')[0]}, not video`}
            const size = totalSize(res)
            if (Number.isFinite(size) && size < o.minBytes) return {ok: false, why: `only ${size} bytes, not a video`}
            return {ok: true, why: 'ok'}
        } catch (error) {
            const code = errCode(error)
            if (!controller.signal.aborted && HARD_NET.test(code)) return {ok: false, why: `network: ${code}`}
            return {ok: true, soft: true, why: controller.signal.aborted ? 'timeout (kept)' : `network: ${code || error?.message || error} (kept)`}
        } finally {
            clearTimeout(timer)
        }
    }

    /** true = playable (or unknown), false = dead. Never throws. */
    async function check(url, headers = {}, localize = (u) => u) {
        const cached = results.get(url)
        if (cached && cached.until > Date.now()) return cached.ok
        let host = ''
        try { host = new URL(url).host } catch { return remember(url, false, 'bad url') }
        if ((hosts.get(host)?.downUntil || 0) > Date.now()) return false
        let fetchHost = host
        try { fetchHost = new URL(localize(url)).host } catch { /* ignore */ }
        await acquire(fetchHost, o.perHost)
        const again = results.get(url) // answered while we waited for a slot
        if (again && again.until > Date.now()) { release(fetchHost); return again.ok }
        if ((hosts.get(host)?.downUntil || 0) > Date.now()) { release(fetchHost); return false }
        await acquire(GLOBAL, o.concurrency)
        try {
            const r = await probe(url, headers, localize)
            return remember(url, r.ok, r.why, {soft: r.soft})
        } catch (error) {
            return remember(url, true, `check failed: ${error?.message || error} (kept)`, {soft: true})
        } finally {
            release(GLOBAL)
            release(fetchHost)
        }
    }

    /**
     * Keep the streams that answer. `localize(url)` may map links that point at this server to a
     * loopback address. Links still unchecked when the time budget runs out are kept.
     * onVerdict(stream, ok) is called as each link's answer comes in.
     */
    async function filter(streams, {skip = () => false, localize = (u) => u, onDrop = () => {}, onVerdict = () => {}} = {}) {
        if (!Array.isArray(streams) || !streams.length) return streams
        const verdict = new Array(streams.length).fill(true)
        const jobs = []
        streams.forEach((s, i) => {
            if (!s?.url || !/^https?:\/\//i.test(s.url) || skip(s)) return
            // check() itself queues for its host and global slots
            jobs.push(check(s.url, s.behaviorHints?.proxyHeaders?.request || {}, localize).then((ok) => {
                verdict[i] = ok
                try { onVerdict(s, ok) } catch { /* a caller's hook must not break the filter */ }
            }))
        })
        const all = Promise.all(jobs)
        await Promise.race([all, new Promise((r) => { const t = setTimeout(r, o.budgetMs); t.unref?.() })])
        streams.forEach((s, i) => { if (!verdict[i]) onDrop(s, lastWhy(s.url) || 'site down') })
        return streams.filter((_, i) => verdict[i])
    }

    return {check, filter, stats: () => ({urls: results.size, hostsDown: [...hosts.values()].filter((h) => h.downUntil > Date.now()).length})}
}

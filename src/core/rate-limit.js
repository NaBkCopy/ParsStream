// Per-client request limit: a fixed one-minute window per address, kept in memory.
// RATE_LIMIT_PER_MIN=0 turns it off.

export function createRateLimiter({perMinute = 90, maxClients = 20_000, now = () => Date.now()} = {}) {
    const windows = new Map()
    return {
        enabled: perMinute > 0,
        /** {ok, retryAfter} for one request from client. */
        hit(client) {
            if (!(perMinute > 0)) return {ok: true, retryAfter: 0}
            const t = now()
            let w = windows.get(client)
            if (!w || t - w.start >= 60_000) {
                w = {start: t, count: 0}
                windows.delete(client)
                windows.set(client, w)
                while (windows.size > maxClients) windows.delete(windows.keys().next().value)
            }
            w.count++
            if (w.count <= perMinute) return {ok: true, retryAfter: 0}
            return {ok: false, retryAfter: Math.max(1, Math.ceil((w.start + 60_000 - t) / 1000))}
        },
    }
}

/** The client address as the platform reports it. */
export function clientAddress(request) {
    const h = request.headers
    return h.get('cf-connecting-ip')
        || String(h.get('x-forwarded-for') || '').split(',')[0].trim()
        || h.get('x-real-ip')
        || 'local'
}

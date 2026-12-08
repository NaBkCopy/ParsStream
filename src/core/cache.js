// In-memory cache with a time limit per entry and a size cap (oldest out first).
// remember() also merges callers that ask for the same key while it is being fetched.

export function createCache({max = 1000, now = () => Date.now()} = {}) {
    const entries = new Map()
    const pending = new Map()

    function get(key) {
        const hit = entries.get(key)
        if (!hit) return undefined
        if (hit.expires <= now()) { entries.delete(key); return undefined }
        return hit.value
    }

    function set(key, value, ttlMs) {
        if (!(ttlMs > 0)) return value
        entries.delete(key)
        entries.set(key, {value, expires: now() + ttlMs})
        while (entries.size > max) entries.delete(entries.keys().next().value)
        return value
    }

    /** Cached value for key, else run load(). ttl may be a number or (value) => number. */
    async function remember(key, ttl, load) {
        const hit = get(key)
        if (hit !== undefined) return hit
        if (pending.has(key)) return pending.get(key)
        const job = (async () => {
            const value = await load()
            set(key, value, typeof ttl === 'function' ? ttl(value) : ttl)
            return value
        })().finally(() => pending.delete(key))
        pending.set(key, job)
        return job
    }

    return {get, set, remember, delete: (key) => entries.delete(key), clear: () => entries.clear(), get size() { return entries.size }}
}

// Small JSON-file database for the Telegram indexer.
//
// It keeps what lets us get a stream again without redoing the whole chat: the bot + hand-off
// start code, the message id of the file, or the last direct link. Final links and Telegram file
// references expire, the start code usually does not, so a stale entry is refreshed from the
// start code (one or two messages) instead of a full search.
//
// Entries: key -> {id, status: 'ok'|'nodub'|'notfound', recipe, query, result, at, refreshedAt}
// Writes are debounced and atomic (write to .tmp, then rename). No native modules.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const OK_TTL_MS = 30 * 24 * 3600_000
const NEGATIVE_TTL_MS = 12 * 3600_000

export function cacheKey(recipeName, query) {
    const title = String(query.title || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    return [recipeName, query.type || '', title, query.year || '', query.season ?? '', query.episode ?? ''].join('|')
}

export function createStore({file = null, secret = '', now = () => Date.now(), okTtlMs = OK_TTL_MS, negativeTtlMs = NEGATIVE_TTL_MS} = {}) {
    let data = {version: 1, secret: '', entries: {}}
    if (file) {
        try { data = {...data, ...JSON.parse(fs.readFileSync(file, 'utf8'))} } catch { /* new file */ }
    }
    if (!data.secret) data.secret = crypto.randomBytes(24).toString('base64url')
    const linkSecret = secret || data.secret
    const byId = new Map(Object.entries(data.entries).map(([k, v]) => [v.id, k]))
    let timer = null

    function flush() {
        timer = null
        if (!file) return
        try {
            fs.mkdirSync(path.dirname(file), {recursive: true})
            const tmp = `${file}.tmp`
            fs.writeFileSync(tmp, JSON.stringify(data))
            fs.renameSync(tmp, file)
        } catch (error) {
            console.error(JSON.stringify({level: 'error', message: 'telegram store write failed', error: String(error?.message || error)}))
        }
    }
    const scheduleFlush = () => { if (!timer) { timer = setTimeout(flush, 500); timer.unref?.() } }

    const idFor = (key) => crypto.createHmac('sha256', linkSecret).update(key).digest('base64url').slice(0, 24)

    function fresh(entry) {
        if (!entry) return null
        const ttl = entry.status === 'ok' ? okTtlMs : negativeTtlMs
        return now() - entry.at < ttl ? entry : null
    }

    function prune() {
        for (const [k, v] of Object.entries(data.entries)) {
            if (!fresh(v)) { delete data.entries[k]; byId.delete(v.id) }
        }
    }

    return {
        idFor,
        get(key) { return fresh(data.entries[key]) },
        getById(id) {
            const key = byId.get(String(id || ''))
            const entry = key ? fresh(data.entries[key]) : null
            return entry ? {key, ...entry} : null
        },
        put(key, value) {
            const id = idFor(key)
            const prev = data.entries[key]
            data.entries[key] = {...value, id, at: value.at ?? prev?.at ?? now(), refreshedAt: now()}
            byId.set(id, key)
            if (Object.keys(data.entries).length > 20_000) prune()
            scheduleFlush()
            return data.entries[key]
        },
        /** Update the result of an ok entry after a refresh (new message id or link). */
        refresh(key, result) {
            const entry = data.entries[key]
            if (!entry) return null
            entry.result = {...entry.result, ...result}
            entry.refreshedAt = now()
            scheduleFlush()
            return entry
        },
        delete(key) {
            const entry = data.entries[key]
            if (entry) { delete data.entries[key]; byId.delete(entry.id); scheduleFlush() }
        },
        stats() {
            const all = Object.values(data.entries)
            return {entries: all.length, ok: all.filter((e) => e.status === 'ok').length}
        },
        flush,
        prune,
    }
}

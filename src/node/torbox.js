// TorBox twins (server-only): adds a "🧲 To TorBox · <source> <quality>" entry under the top
// dubbed streams. Tapping it starts a job that hashes the source file (read once, nothing kept),
// wraps it in a torrent whose web seed is the source link, hands that torrent to TorBox (which
// downloads the file itself), and plays a small HLS status video until TorBox has it. After it
// is done the stream list shows "✅ TorBox · <source> <quality>" which redirects to TorBox's CDN.
//
// Settings (server env, never in git):
//   ENABLE_TORBOX=1              turn the twins on
//   TORBOX_API_KEY=...           TorBox API key (Bearer)
//   TORBOX_STATE_FILE            default <MEDIA_PROBE_DIR>/../torbox-state.json, else ./data/torbox-state.json
//   TORBOX_WORK_DIR              default next to the state file, ./torbox
//   TORBOX_FFMPEG                ffmpeg binary, default ffmpeg
//   TORBOX_MAX_TWINS             how many twins to show per title, default 3

import crypto from 'node:crypto'
import fs from 'node:fs'
import nodePath from 'node:path'
import {spawn} from 'node:child_process'
import {isOn} from '../core/util.js'

const API = 'https://api.torbox.app/v1/api'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
const PIECE = 1 << 20
const TRACKERS = [
    'udp://tracker.opentrackr.org:1337/announce',
    'udp://open.stealth.si:80/announce',
    'udp://tracker.torrent.eu.org:451/announce',
]
const FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'

export const torboxEnabled = (env = {}) => isOn(env.ENABLE_TORBOX) && Boolean(String(env.TORBOX_API_KEY || '').trim())
const apiKey = (env = {}) => String(env.TORBOX_API_KEY || '').trim()
const stateFile = (env = {}) => env.TORBOX_STATE_FILE || nodePath.join(process.cwd(), 'data', 'torbox-state.json')
const workDir = (env = {}) => env.TORBOX_WORK_DIR || nodePath.join(nodePath.dirname(stateFile(env)), 'torbox')
const maxTwins = (env = {}) => Math.max(0, Number(env.TORBOX_MAX_TWINS ?? 3) || 0)
// Slow source hosts (Iranian CDNs) are unreadable from the Oracle VM (10-16 KB/s) but fine from
// the Vercel relay (TORBOX_RELAY_URL, e.g. https://parsstream-relay.vercel.app/api/relay). When
// the relay is set, files on those hosts are hashed through it with parallel ranged reads and the
// torrent's web seed is the relay URL too (TorBox then downloads through it as well).
const relayHosts = (env = {}) => String(env.TORBOX_RELAY_HOSTS ?? 'soledana.com,dlserfes.info,filmcdn.site').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
export function relayUrlFor(url, env = {}) {
    const base = String(env.TORBOX_RELAY_URL || '').trim()
    if (!base) return ''
    try {
        const u = new URL(url)
        if (!relayHosts(env).some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) return ''
    } catch { return '' }
    const sep = base.includes('?') ? '&' : '?'
    return `${base}${sep}key=${encodeURIComponent(String(env.TORBOX_RELAY_KEY || ''))}&u=${encodeURIComponent(url)}`
}

async function relayTotal(relay) {
    const r = await fetch(relay, {headers: {'User-Agent': UA, Range: 'bytes=0-0'}, signal: AbortSignal.timeout(30_000)})
    const m = (r.headers.get('content-range') || '').match(/\/(\d+)\s*$/)
    if (m) return Number(m[1])
    return Number(r.headers.get('content-length')) || 0
}

async function fetchChunk(relay, start, end, attempts = 3) {
    for (let a = 1; a <= attempts; a++) {
        try {
            const r = await fetch(relay, {headers: {'User-Agent': UA, Range: `bytes=${start}-${end}`}, signal: AbortSignal.timeout(120_000)})
            if (r.status !== 206 && r.status !== 200) throw new Error(`relay HTTP ${r.status}`)
            const buf = Buffer.from(await r.arrayBuffer())
            if (buf.length !== end - start + 1) throw new Error(`short chunk ${buf.length}/${end - start + 1}`)
            return buf
        } catch (e) {
            if (a === attempts) throw e
            await new Promise((r) => setTimeout(r, 1500 * a))
        }
    }
}

/** SHA-1 pieces of a file read through the relay in parallel ranged chunks (chunk = whole pieces). */
export async function hashViaRelay(relay, env, onProgress) {
    const total = await relayTotal(relay)
    if (!total) throw new Error('relay: no size')
    const chunkBytes = Math.max(1, Number(env.TORBOX_RELAY_CHUNK_MB) || 8) * PIECE
    const concurrency = Math.max(1, Math.min(12, Number(env.TORBOX_RELAY_CONCURRENCY) || 4))
    const chunks = []
    for (let start = 0; start < total; start += chunkBytes) chunks.push({start, end: Math.min(total - 1, start + chunkBytes - 1)})
    const pieces = new Array(Math.ceil(total / PIECE))
    let next = 0
    let done = 0
    let lastReport = 0
    const worker = async () => {
        for (;;) {
            const i = next++
            if (i >= chunks.length) return
            const c = chunks[i]
            const buf = await fetchChunk(relay, c.start, c.end)
            const base = Math.floor(c.start / PIECE)
            for (let off = 0, p = 0; off < buf.length; off += PIECE, p++) {
                pieces[base + p] = crypto.createHash('sha1').update(buf.subarray(off, Math.min(buf.length, off + PIECE))).digest()
            }
            done += buf.length
            if (onProgress && Date.now() - lastReport > 1500) { lastReport = Date.now(); onProgress(done, total) }
        }
    }
    await Promise.all(Array.from({length: Math.min(concurrency, chunks.length)}, () => worker()))
    return {pieces: Buffer.concat(pieces), size: total}
}

const log = (level, message, extra = {}) => {
    try { console[level === 'error' ? 'error' : 'log'](JSON.stringify({level, source: 'torbox', message, ...extra})) } catch { /* ignore */ }
}

// ---------------------------------------------------------------- bencode / torrent

export function bencode(value) {
    if (typeof value === 'number') return Buffer.from(`i${Math.trunc(value)}e`)
    if (typeof value === 'string') return bencode(Buffer.from(value))
    if (Buffer.isBuffer(value)) return Buffer.concat([Buffer.from(`${value.length}:`), value])
    if (Array.isArray(value)) return Buffer.concat([Buffer.from('l'), ...value.map(bencode), Buffer.from('e')])
    if (value && typeof value === 'object') {
        const parts = [Buffer.from('d')]
        for (const k of Object.keys(value).sort()) parts.push(bencode(k), bencode(value[k]))
        parts.push(Buffer.from('e'))
        return Buffer.concat(parts)
    }
    throw new TypeError(`bencode: ${typeof value}`)
}

/** Torrent for a single file, with `url` as the web seed (BEP 19). */
export function buildWebSeedTorrent({name, length, pieces, url, creationDate = Math.floor(Date.now() / 1000)}) {
    const info = {length, name, 'piece length': PIECE, pieces}
    const torrent = {
        announce: TRACKERS[0],
        'announce-list': TRACKERS.map((t) => [t]),
        comment: 'ParsStream web-seed source',
        'created by': 'ParsStream',
        'creation date': creationDate,
        'info': info,
        'url-list': [url],
    }
    return {torrent: bencode(torrent), infoHash: crypto.createHash('sha1').update(bencode(info)).digest('hex')}
}

/** SHA-1 pieces of a web ReadableStream (bytes are not kept). */
export async function hashStream(body, total, onProgress, pieceSize = PIECE) {
    const hashes = []
    let buf = Buffer.alloc(0)
    let done = 0
    for await (const chunk of body) {
        buf = buf.length ? Buffer.concat([buf, Buffer.from(chunk)]) : Buffer.from(chunk)
        done += chunk.length
        while (buf.length >= pieceSize) {
            hashes.push(crypto.createHash('sha1').update(buf.subarray(0, pieceSize)).digest())
            buf = buf.subarray(pieceSize)
        }
        if (onProgress) onProgress(done, total)
    }
    if (buf.length) hashes.push(crypto.createHash('sha1').update(buf).digest())
    return {pieces: Buffer.concat(hashes), size: done}
}

// ---------------------------------------------------------------- state

const STATE = {file: '', data: {entries: {}}}
function loadState(env) {
    const file = stateFile(env)
    if (STATE.file === file) return STATE.data
    try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
        STATE.data = raw && raw.entries ? raw : {entries: {}}
    } catch { STATE.data = {entries: {}} }
    STATE.file = file
    return STATE.data
}
function saveState(env) {
    try {
        const file = stateFile(env)
        fs.mkdirSync(nodePath.dirname(file), {recursive: true})
        const tmp = `${file}.${process.pid}.tmp`
        fs.writeFileSync(tmp, JSON.stringify(STATE.data))
        fs.renameSync(tmp, file)
    } catch (e) { log('warn', 'state save failed', {error: String(e?.message || e)}) }
}

export function torboxEntryId({titleId, source, quality, filename}) {
    return crypto.createHash('sha1').update(`${titleId}|${source}|${quality}|${filename}`.toLowerCase()).digest('hex').slice(0, 16)
}

/** Facts read from a finished stream entry (title lines written by tidyStream). */
export function streamMeta(stream) {
    const lines = String(stream?.title || '').split('\n')
    const gear = lines.find((l) => l.startsWith('🎧')) || ''
    const audio = (gear.match(/🎧\s*(.*)$/) || [])[1] || ''
    const parts = audio.split('·').map((s) => s.trim()).filter(Boolean)
    const isDub = stream?.audioType === 'dubbed' || /persian dub/i.test(audio) || /dubbed/i.test(stream?.audioType || '')
    const q = (String(stream?.title || '').match(/\b(2160|1080|720|480|360)p\b/) || [])[1]
    const sizeLine = lines.find((l) => l.startsWith('💾')) || ''
    const size = (sizeLine.match(/💾\s*(.*)$/) || [])[1] || ''
    let filename = stream?.behaviorHints?.filename || ''
    if (!filename) { try { filename = decodeURIComponent(new URL(stream.url).pathname.split('/').pop() || '') } catch { /* */ } }
    return {source: parts[0] || 's', audio, dubbed: isDub, quality: q ? `${q}p` : '', size, filename, url: String(stream?.url || '')}
}

/**
 * Add TorBox rows: under the top dubbed streams, a "🧲 To TorBox · …" row (or "✅ TorBox · …"
 * when that file is already stored in TorBox).
 */
export function augmentWithTorbox(streams, {titleId, base, env = {}, state = STATE.data} = {}) {
    if (!torboxEnabled(env)) return streams
    const limit = maxTwins(env)
    const out = []
    const seen = new Set()
    let added = 0
    for (const s of streams) {
        out.push(s)
        if (added >= limit) continue
        if (!s || !/^https?:\/\//i.test(String(s.url || ''))) continue
        if (/\/tb\/(send|play)\//.test(s.url)) continue
        const meta = streamMeta(s)
        if (!meta.dubbed || !meta.quality) continue
        if (/\.m3u8(?:\?|$)/i.test(meta.url)) continue // HLS playlist, not a file
        const id = torboxEntryId({titleId, source: meta.source, quality: meta.quality, filename: meta.filename})
        if (seen.has(id)) continue
        seen.add(id)
        const entry = state?.entries?.[id]
        added++
        if (entry?.status === 'done') {
            const title = `✅ TorBox · ${meta.source} ${meta.quality}\nIn TorBox — plays from TorBox's fast CDN\n${meta.filename}`
            out.push({
                name: `✅ TorBox\n${meta.quality}`,
                title,
                description: title,
                url: `${base}/tb/play/${id}`,
                audioType: 'dubbed',
                behaviorHints: {bingeGroup: `torbox-${id}`, filename: meta.filename},
            })
        } else {
            const busy = entry && !['done', 'error', 'new'].includes(entry.status)
            const title = `${busy ? '⏳' : '🧲'} To TorBox · ${meta.source} ${meta.quality}\n${busy ? 'TorBox is getting this file — tap to see progress' : 'Tap to send this file to TorBox (then go back and refresh)'}\n${meta.filename}`
            out.push({
                name: `🧲 TorBox\n${meta.quality}`,
                title,
                description: title,
                url: `${base}/tb/send/${id}`,
                behaviorHints: {bingeGroup: `torbox-send-${id}`, filename: meta.filename},
                _torboxMeta: {id, ...meta},
            })
        }
    }
    // finished TorBox files for this title keep showing even if the source row is missing right now
    for (const entry of Object.values(state?.entries || {})) {
        if (!entry || entry.status !== 'done' || entry.titleId !== titleId || seen.has(entry.id)) continue
        const title = `✅ TorBox · ${entry.source || 'TorBox'} ${entry.quality || ''}\nIn TorBox — plays from TorBox's fast CDN\n${entry.filename || ''}`.trimEnd()
        out.push({
            name: `✅ TorBox\n${entry.quality || ''}`.trimEnd(),
            title,
            description: title,
            url: `${base}/tb/play/${entry.id}`,
            audioType: 'dubbed',
            behaviorHints: {bingeGroup: `torbox-${entry.id}`, filename: entry.filename || ''},
        })
    }
    return out
}

/** /stream/ JSON response -> same response with the TorBox rows added. */
export async function addTorboxStreams(response, {titleId, base, env}) {
    if (response.status !== 200 || !torboxEnabled(env)) return response
    let data
    try { data = JSON.parse(await response.clone().text()) } catch { return response }
    if (!Array.isArray(data?.streams) || !data.streams.length) return response
    const state = loadState(env)
    const streams = augmentWithTorbox(data.streams, {titleId, base, env, state})
    // remember the file behind every new twin so /tb/send/<id> can find it
    let changed = false
    for (const s of streams) {
        const meta = s._torboxMeta
        if (meta && !state.entries[meta.id]) {
            state.entries[meta.id] = {
                id: meta.id, url: meta.url, source: meta.source, quality: meta.quality,
                filename: meta.filename, size: meta.size, titleId, status: 'new',
                createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
            }
            changed = true
        }
    }
    if (changed) saveState(env)
    // keep private helper fields out of the JSON
    for (const s of streams) delete s._torboxMeta
    const headers = new Headers(response.headers)
    headers.delete('content-length')
    headers.set('cache-control', 'no-store')
    return new Response(JSON.stringify({...data, streams}), {status: 200, headers})
}

// ---------------------------------------------------------------- jobs (hash → torrent → TorBox)

const JOBS = new Map()

function entryText(entry) {
    const pct = Math.round((entry.progress || 0) * 100)
    switch (entry.status) {
        case 'hashing': return `TorBox\nChecking file… ${pct}%`
        case 'uploading': return 'TorBox\nSending to TorBox…'
        case 'torrent': return entry.stateText || `TorBox downloading… ${pct}%`
        case 'done': return 'TorBox\n✅ Done — go back and refresh'
        case 'error': return `TorBox\n⚠ Error\n${String(entry.message || '').slice(0, 60)}`
        default: return 'TorBox\nStarting…'
    }
}

function renderSegment(job, text, index) {
    return new Promise((resolve) => {
        const txt = nodePath.join(job.dir, 'status.txt')
        fs.writeFileSync(txt, text)
        const out = nodePath.join(job.dir, `${String(index).padStart(5, '0')}.ts`)
        const args = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x101018:s=640x360:r=15:d=2',
            '-vf', `drawtext=fontfile=${FONT}:textfile=${txt}:expansion=none:fontcolor=white:fontsize=26:line_spacing=12:x=(w-text_w)/2:y=(h-text_h)/2`,
            '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-f', 'mpegts', out]
        const child = spawn(job.ffmpeg, args)
        child.on('error', () => resolve(false))
        child.on('close', (code) => resolve(code === 0))
    })
}

async function torboxFetch(path, {method = 'GET', body = null, env, headers = {}} = {}) {
    const res = await fetch(`${API}${path}`, {method, body, headers: {Authorization: `Bearer ${apiKey(env)}`, 'User-Agent': UA, Accept: 'application/json', ...headers}})
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* */ }
    return {status: res.status, json, text}
}

async function torrentStatus(env, torrentId) {
    const r = await torboxFetch(`/torrents/mylist?id=${torrentId}&bypass_cache=true`, {env})
    const d = Array.isArray(r.json?.data) ? r.json.data[0] : r.json?.data
    return d || null
}

async function pollTorrent(entry, env, set) {
    const torrentId = entry.torrentId
    let missing = 0
    for (;;) {
        await new Promise((r) => setTimeout(r, 6000))
        const d = await torrentStatus(env, torrentId)
        if (!d) { if (++missing > 20) throw new Error('TorBox torrent not found'); continue }
        missing = 0
        const p = Number(d.progress) || 0
        const st = String(d.download_state || '')
        const files = d.files || []
        if ((st === 'completed' || (d.download_finished && files.length)) && files.length) {
            set({status: 'done', progress: 1, fileId: files[0].id, size: files[0].size || 0, stateText: ''})
            return
        }
        if (d.download_finished && !files.length) set({status: 'torrent', progress: 1, stateText: 'TorBox processing…'})
        else if (/download/i.test(st)) set({status: 'torrent', progress: p, stateText: `TorBox downloading ${Math.round(p * 100)}%`})
        else set({status: 'torrent', progress: p, stateText: `TorBox: ${st.slice(0, 24)}`})
    }
}

function startJob(entry, env) {
    const id = entry.id
    const dir = nodePath.join(workDir(env), id)
    const job = {id, dir, segments: [], done: false, ffmpeg: env.TORBOX_FFMPEG || 'ffmpeg', env}
    JOBS.set(id, job)
    fs.rmSync(dir, {recursive: true, force: true})
    fs.mkdirSync(dir, {recursive: true})

    const state = loadState(env)
    const save = () => saveState(env)
    const set = (patch) => { Object.assign(entry, patch, {updatedAt: new Date().toISOString()}); state.entries[id] = entry; save() }

    // Segment loop: one 2 s status frame at a time until the job is finished.
    ;(async () => {
        let n = 0
        while (!job.done) {
            const started = Date.now()
            const ok = await renderSegment(job, entryText(entry), n)
            if (ok) { job.segments.push(`${String(n).padStart(5, '0')}.ts`); n++ }
            const wait = 2000 - (Date.now() - started)
            if (wait > 0) await new Promise((r) => setTimeout(r, wait))
        }
    })().catch(() => {})

    ;(async () => {
        try {
            if (entry.torrentId && !entry.fileId) {
                // a torrent was already sent to TorBox (e.g. before a restart): keep waiting for it
                set({status: 'torrent', message: '', stateText: entry.stateText || 'TorBox downloading…'})
                await pollTorrent(entry, env, set)
                return
            }
            set({status: 'hashing', progress: 0, message: ''})
            const relay = relayUrlFor(entry.url, env)
            let pieces, size, total = 0
            let lastProgress = 0
            const report = (done, tot) => { if (Date.now() - lastProgress > 2000) { lastProgress = Date.now(); set({progress: tot ? done / tot : 0}) } }
            if (relay) {
                const hashed = await hashViaRelay(relay, env, report)
                pieces = hashed.pieces; size = hashed.size; total = hashed.size
            } else {
                const ctrl = new AbortController()
                let lastByteAt = Date.now()
                const watchdog = setInterval(() => { if (Date.now() - lastByteAt > 30000) ctrl.abort() }, 5000)
                try {
                    const res = await fetch(entry.url, {headers: {'User-Agent': UA}, signal: ctrl.signal})
                    if (!res.ok) throw new Error(`source HTTP ${res.status}`)
                    total = Number(res.headers.get('content-length')) || 0
                    if (!total) throw new Error('no content-length')
                    const hashed = await hashStream(res.body, total, (done, tot) => { lastByteAt = Date.now(); report(done, tot) }).finally(() => clearInterval(watchdog))
                    pieces = hashed.pieces; size = hashed.size
                } catch (e) {
                    clearInterval(watchdog)
                    if (ctrl.signal.aborted) throw new Error('source too slow from server — try another row')
                    throw e
                }
            }
            if (size !== total) throw new Error(`short read ${size}/${total}`)
            const webSeed = relay || entry.url
            const {torrent, infoHash} = buildWebSeedTorrent({name: entry.filename || 'file', length: total, pieces, url: webSeed})
            set({status: 'uploading', progress: 0, infoHash})

            const fd = new FormData()
            fd.append('file', new Blob([torrent], {type: 'application/x-bittorrent'}), `${(entry.filename || 'file').replace(/[^\w.-]+/g, '_')}.torrent`)
            fd.append('seed', '3')
            fd.append('allow_zip', 'false')
            fd.append('as_queued', 'false')
            const up = await torboxFetch('/torrents/createtorrent', {method: 'POST', body: fd, env})
            if (!up.json?.success) throw new Error(`TorBox add failed: ${up.json?.error || up.status} ${up.json?.detail || ''}`.slice(0, 120))
            const torrentId = up.json?.data?.torrent_id
            set({status: 'torrent', torrentId, progress: 0, stateText: 'TorBox downloading…'})
            await pollTorrent(entry, env, set)
        } catch (e) {
            log('error', 'job failed', {id: entry.id, error: String(e?.message || e).slice(0, 200)})
            set({status: 'error', message: String(e?.message || e).slice(0, 120)})
        } finally {
            await new Promise((r) => setTimeout(r, 2200)) // let the last status frame go out
            job.done = true
            JOBS.delete(id)
        }
    })().catch(() => { job.done = true; JOBS.delete(id) })
    return job
}

function ensureJob(entry, env) {
    let job = JOBS.get(entry.id)
    if (!job) job = startJob(entry, env)
    return job
}

function playlistOf(job, id) {
    const head = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n'
    const body = job.segments.map((s) => `#EXTINF:2.0,\n/tb/seg/${id}/${s}\n`).join('')
    return head + body + (job.done ? '#EXT-X-ENDLIST\n' : '')
}

// ---------------------------------------------------------------- HTTP routes

async function sendJson(res, status, obj) {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(obj))
}

export async function handleTorboxRequest(req, res, env) {
    const url = new URL(req.url || '/', 'http://x')
    const path = url.pathname
    if (!torboxEnabled(env)) { res.statusCode = 404; return res.end('torbox off') }
    const state = loadState(env)

    let m = path.match(/^\/tb\/send\/([0-9a-f]{16})$/)
    if (m) {
        const id = m[1]
        const entry = state.entries?.[id]
        if (!entry) { res.statusCode = 404; return res.end('unknown') }
        if (entry.status === 'done') { res.statusCode = 302; res.setHeader('location', `/tb/play/${id}`); return res.end() }
        if (!entry.url) { res.statusCode = 404; return res.end('unknown') }
        const job = ensureJob(entry, env)
        // wait until the first status frame exists (up to 6 s)
        for (let i = 0; i < 30 && !job.segments.length && !job.done; i++) await new Promise((r) => setTimeout(r, 200))
        res.statusCode = 200
        res.setHeader('content-type', 'application/vnd.apple.mpegurl')
        res.setHeader('cache-control', 'no-store')
        return res.end(playlistOf(job, id))
    }

    m = path.match(/^\/tb\/play\/([0-9a-f]{16})$/)
    if (m) {
        const entry = state.entries?.[m[1]]
        if (!entry) { res.statusCode = 404; return res.end('unknown') }
        if (entry.status !== 'done') { res.statusCode = 302; res.setHeader('location', `/tb/send/${m[1]}`); return res.end() }
        try {
            const r = await torboxFetch(`/torrents/requestdl?token=${encodeURIComponent(apiKey(env))}&torrent_id=${entry.torrentId}&file_id=${entry.fileId ?? 0}`, {env})
            const link = r.json?.data
            if (!r.json?.success || typeof link !== 'string') throw new Error(r.json?.error || `HTTP ${r.status}`)
            res.statusCode = 302
            res.setHeader('location', link)
            res.setHeader('cache-control', 'no-store')
            return res.end()
        } catch (e) {
            log('error', 'play link failed', {id: m[1], error: String(e?.message || e)})
            res.statusCode = 502
            return res.end('torbox link failed')
        }
    }

    m = path.match(/^\/tb\/seg\/([0-9a-f]{16})\/(\d{5}\.ts)$/)
    if (m) {
        const file = nodePath.join(workDir(env), m[1], m[2])
        if (!fs.existsSync(file)) { res.statusCode = 404; return res.end('') }
        res.statusCode = 200
        res.setHeader('content-type', 'video/mp2t')
        res.setHeader('cache-control', 'no-store')
        return fs.createReadStream(file).pipe(res)
    }

    res.statusCode = 404
    res.end('not found')
}

/** Called once at startup: refresh in-progress entries left from a previous run. */
export function initTorbox(env) {
    if (!torboxEnabled(env)) return
    const state = loadState(env)
    for (const e of Object.values(state.entries || {})) {
        if (e && ['hashing', 'uploading', 'torrent'].includes(e.status)) {
            e.status = 'new'
            e.message = ''
        }
    }
    saveState(env)
    log('info', 'torbox twins on', {entries: Object.keys(state.entries || {}).length})
}

export const __test = {loadState, saveState, stateFile, workDir}

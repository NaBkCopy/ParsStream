/**
 * Lookapo (lookapo.com): Persian-dubbed movies and series with direct file links.
 *
 * - The site is a Vue app over /api/app/... JSON. Sign-in is POST /api/app/account/signin
 *   {username: mobile, password} -> {token, user_id}; every later call sends
 *   `Token: <token>` and `Authorization: <user_id>`.
 * - The account allows only ONE active session: a new sign-in kills the previous token (401).
 *   So on every add-on request we check the login (GET /api/app/account/profile): 200 = still
 *   logged in, 401 = sign in again and continue. Simultaneous requests share one sign-in.
 * - GET /api/app/explore/search?q=<title> finds titles (no IMDb id there); GET /api/app/titles/<id>
 *   returns the details (incl. `imdb`) and `links[]` (quality, is_dubbed, season/episode numbers,
 *   size in bytes, download_link). Links are direct mkv/mp4 files that play without any login.
 *
 * Settings (server env, never in git):
 *   ENABLE_LOOKAPO=1          turn the source on
 *   LOOKAPO_USER=09xxxxxxxxx  account mobile number
 *   LOOKAPO_PASSWORD=...      account password
 *   LOOKAPO_BASEURL           site base, default https://www.lookapo.com
 *   LOOKAPO_RESOLUTIONS=1080p,720p  preferred resolutions (comma list)
 */

export const DEFAULT_LOOKAPO_BASEURL = 'https://www.lookapo.com'
export const LOOKAPO_NAME = 'Lookapo'

const flagOn = (v) => ['1', 'true', 'yes', 'on'].includes(String(v ?? '').trim().toLowerCase())
const baseOf = (env = {}) => String(env.LOOKAPO_BASEURL || DEFAULT_LOOKAPO_BASEURL).trim().replace(/\/+$/, '')
const loginOf = (env = {}) => ({user: String(env.LOOKAPO_USER ?? '').trim(), password: String(env.LOOKAPO_PASSWORD ?? '')})
const resList = (env) => {
    const out = String(env.LOOKAPO_RESOLUTIONS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    return out.length ? out : ['1080p', '720p']
}

const log = (level, message, extra = {}) => {
    try { console[level === 'error' ? 'error' : 'log'](JSON.stringify({level, source: 'lookapo', message, ...extra})) } catch { /* ignore */ }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export const isLookapoEnabled = (env = {}) => {
    const l = loginOf(env)
    return flagOn(env.ENABLE_LOOKAPO) && Boolean(l.user && l.password)
}

// ---------------------------------------------------------------- session (token + user id)

const session = {token: '', userId: '', at: 0}
let sessionStore = null
let inflightSignIn = null

/** Node server only: {load() => object|null, save(object)} keeps the token across restarts. */
export function setLookapoSessionStore(store) {
    sessionStore = store || null
    session.token = ''
    session.userId = ''
    session.at = 0
    const saved = sessionStore?.load?.()
    if (saved?.token && saved?.userId) {
        session.token = String(saved.token)
        session.userId = String(saved.userId)
        session.at = Number(saved.at) || 0
    }
}

function saveSession() {
    if (!sessionStore?.save) return
    try { sessionStore.save({token: session.token, userId: session.userId, at: session.at}) } catch { /* keep memory copy */ }
}

/** Test helper: forget the saved session and caches. */
export function resetLookapoState() {
    session.token = ''
    session.userId = ''
    session.at = 0
    inflightSignIn = null
    sessionStore = null
    caches.search.clear()
    caches.title.clear()
    caches.streams.clear()
}

const apiHeaders = (env, auth = true) => {
    const h = {accept: 'application/json', origin: baseOf(env), referer: `${baseOf(env)}/`}
    if (auth && session.token) { h.token = session.token; h.authorization = String(session.userId) }
    return h
}

// The site's API answers slowly from the Oracle VM (the CDN stalls after ~150 KB); the Vercel
// relay (LOOKAPO_RELAY_URL) is fast, so API calls go through it when it is configured.
function relayTarget(url, env) {
    const base = String(env.LOOKAPO_RELAY_URL || '').trim()
    if (!base) return url
    const sep = base.includes('?') ? '&' : '?'
    return `${base}${sep}key=${encodeURIComponent(String(env.LOOKAPO_RELAY_KEY || ''))}&u=${encodeURIComponent(url)}`
}

async function apiCall(http, env, method, path, {body, auth = true, timeout = 25_000, tries = 2} = {}) {
    const url = relayTarget(`${baseOf(env)}${path}`, env)
    const config = {timeout, responseType: 'json', headers: apiHeaders(env, auth), okStatus: () => true}
    for (let attempt = 1; ; attempt++) {
        try {
            const res = method === 'POST' ? await http.post(url, body ?? {}, config) : await http.get(url, config)
            return {status: res.status, data: res.data}
        } catch (e) {
            // the site's CDN sometimes stalls a connection: start a fresh one and try again
            const isTimeout = e?.name === 'TimeoutError' || e?.name === 'AbortError' || /aborted|timeout/i.test(String(e?.message || e))
            if (!isTimeout || attempt >= tries) throw e
            await sleep(1500)
        }
    }
}

/** Sign in with the account from the settings and keep the new token. Never logs the password. */
export async function lookapoSignIn(env = {}, http) {
    const {user, password} = loginOf(env)
    if (!user || !password) return {ok: false, status: 0, message: 'LOOKAPO_USER / LOOKAPO_PASSWORD not set'}
    let answer
    try {
        answer = await apiCall(http, env, 'POST', '/api/app/account/signin', {body: {username: user, password}, auth: false})
    } catch (e) {
        log('error', 'sign-in failed', {error: String(e?.message || e).slice(0, 120)})
        return {ok: false, status: 0, message: String(e?.message || e)}
    }
    const d = answer.data?.data
    if (answer.status === 200 && d?.token && d?.user_id) {
        session.token = String(d.token)
        session.userId = String(d.user_id)
        session.at = Date.now()
        saveSession()
        log('info', 'signed in')
        return {ok: true, status: 200, message: 'signed in'}
    }
    const reason = String(answer.data?.result?.description || answer.data?.message || `HTTP ${answer.status}`).slice(0, 120)
    log('error', 'sign-in refused', {status: answer.status, reason})
    return {ok: false, status: answer.status, message: reason}
}

function signInOnce(env, http) {
    if (!inflightSignIn) inflightSignIn = lookapoSignIn(env, http).finally(() => { inflightSignIn = null })
    return inflightSignIn
}

/**
 * The per-request login check: asks /api/app/account/profile with the saved token.
 * 200 -> logged in. 401 -> sign in again (and report it). 429 -> wait a moment, try once more.
 */
export async function ensureLookapoSession(env = {}, http) {
    if (!session.token) {
        const r = await signInOnce(env, http)
        return {ok: r.ok, relogged: r.ok, status: r.status}
    }
    let answer
    try {
        answer = await apiCall(http, env, 'GET', '/api/app/account/profile', {timeout: 15_000})
    } catch (e) {
        log('error', 'login check failed', {error: String(e?.message || e).slice(0, 120)})
        return {ok: false, status: 0}
    }
    if (answer.status === 429) {
        await sleep(4000)
        try { answer = await apiCall(http, env, 'GET', '/api/app/account/profile') } catch { return {ok: false, status: 0} }
    }
    if (answer.status === 200 && answer.data?.data) {
        const days = Number(answer.data.data.subscription_remaining_days)
        return {ok: true, relogged: false, status: 200, subscriptionDays: Number.isFinite(days) ? days : null}
    }
    if (answer.status === 401) {
        log('info', 'logged out on the site — signing in again')
        const r = await signInOnce(env, http)
        return {ok: r.ok, relogged: r.ok, status: r.status}
    }
    log('warn', 'login check unexpected answer', {status: answer.status})
    return {ok: false, status: answer.status}
}

// ---------------------------------------------------------------- title lookup

const caches = {search: new Map(), title: new Map(), streams: new Map()}
const TTL = 10 * 60_000
function cached(map, key, fn) {
    const hit = map.get(key)
    if (hit && Date.now() - hit.at < hit.ttl) return hit.value
    return fn().then((value) => {
        if (value !== undefined && value !== null) {
            const empty = Array.isArray(value) && value.length === 0
            map.set(key, {value, at: Date.now(), ttl: empty ? 2 * 60_000 : TTL})
        }
        return value
    })
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const isTrue = (v) => v === true || String(v).toLowerCase() === 'true' || String(v) === '1'
const bytesLabel = (n) => {
    const b = Number(n) || 0
    if (b >= 1e9) return `${(b / 1e9).toFixed(2)} GB`
    if (b >= 1e6) return `${Math.round(b / 1e6)} MB`
    return b ? `${Math.round(b / 1e3)} KB` : ''
}
export const lookapoQuality = (row) => {
    const m = String(row?.quality || '').match(/\b(2160|1080|720|480|360)p\b/i)
    return m ? `${m[1]}p` : ''
}
const heightOf = (row) => Number(lookapoQuality(row).replace(/\D/g, '')) || 0

async function getTitle(http, env, id) {
    return cached(caches.title, String(id), async () => {
        let answer
        try { answer = await apiCall(http, env, 'GET', `/api/app/titles/${encodeURIComponent(id)}`, {timeout: 30_000}) } catch (e) { log('warn', 'title failed', {id, error: String(e?.message || e).slice(0, 100)}); return null }
        if (answer.status === 401) {
            const r = await signInOnce(env, http)
            if (!r.ok) return null
            try { answer = await apiCall(http, env, 'GET', `/api/app/titles/${encodeURIComponent(id)}`, {timeout: 30_000}) } catch { return null }
        }
        if (answer.status === 429) { await sleep(4000); try { answer = await apiCall(http, env, 'GET', `/api/app/titles/${encodeURIComponent(id)}`, {timeout: 30_000}) } catch { return null } }
        if (answer.status !== 200 || !answer.data?.data) return null
        return {data: answer.data.data, links: Array.isArray(answer.data.links) ? answer.data.links : []}
    })
}

async function searchTitles(http, env, q) {
    return cached(caches.search, norm(q), async () => {
        let answer
        try { answer = await apiCall(http, env, 'GET', `/api/app/explore/search?search=${encodeURIComponent(q)}&page=1`, {timeout: 25_000}) } catch (e) { log('warn', 'search failed', {error: String(e?.message || e).slice(0, 100)}); return [] }
        if (answer.status === 429) { await sleep(4000); try { answer = await apiCall(http, env, 'GET', `/api/app/explore/search?search=${encodeURIComponent(q)}&page=1`, {timeout: 25_000}) } catch { return [] } }
        if (answer.status !== 200 || !Array.isArray(answer.data?.data)) return []
        return answer.data.data
    })
}

/** Rows to keep: the wanted episode, dubbed only, preferred resolutions first; up to 6. */
export function pickRows(rows, {season = null, episode = null} = {}, env = {}) {
    let eps = rows.filter((r) => isTrue(r?.is_dubbed))
    if (season != null && episode != null) {
        eps = eps.filter((r) => Number(r.season_number) === Number(season) && Number(r.episode_number) === Number(episode))
    }
    const wanted = resList(env)
    const kept = []
    const seen = new Set()
    for (const want of wanted) {
        for (const r of eps) {
            if (lookapoQuality(r).toLowerCase() !== want) continue
            const key = `${lookapoQuality(r)}|${r.encode || ''}|${r.encoder || ''}|${r.size || ''}|${r.season_number ?? ''}|${r.episode_number ?? ''}`
            if (seen.has(key)) continue
            seen.add(key)
            kept.push(r)
        }
    }
    if (!kept.length) {
        const best = Math.max(0, ...eps.map(heightOf))
        for (const r of eps) if (heightOf(r) === best && !seen.has(String(r.id))) { seen.add(String(r.id)); kept.push(r) }
    }
    return kept.slice(0, 6)
}

export function toStream(row) {
    let filename = ''
    try { filename = decodeURIComponent(new URL(row.download_link).pathname.split('/').pop() || '') } catch { filename = '' }
    const res = lookapoQuality(row)
    const facts = [row.quality, row.encode, row.sound ? row.sound : '', bytesLabel(row.size)].filter(Boolean).join(' · ')
    return {
        name: `${LOOKAPO_NAME}\n${res}`.trim(),
        title: `${LOOKAPO_NAME} · Persian Dub\n${facts}\n${filename}`,
        url: row.download_link,
        audioType: 'dubbed',
        behaviorHints: {bingeGroup: `lookapo-dubbed-${res || 'x'}`, filename},
    }
}

export const isLookapoStream = (s) => /^lookapo-/.test(String(s?.behaviorHints?.bingeGroup || ''))

/**
 * Streams for an IMDb/TMDB title: check the login (auto re-login when logged out), search the
 * site, keep the title whose IMDb id matches, return its dubbed files for the wanted episode.
 * Never throws.
 */
export async function lookapoStreamsForTitle({imdbId, tmdbId, title, originalTitle, titleFa, type, season, episode}, env = {}, http) {
    if (!isLookapoEnabled(env) || !http) return []
    const key = `${type}:${imdbId || `tmdb${tmdbId}`}:${season ?? ''}:${episode ?? ''}`
    return cached(caches.streams, key, async () => {
        const login = await ensureLookapoSession(env, http)
        if (!login.ok) { log('warn', 'not logged in, skipping', {status: login.status}); return [] }
        if (login.subscriptionDays !== null && login.subscriptionDays !== undefined && login.subscriptionDays < 0) log('warn', 'subscription looks over', {days: login.subscriptionDays})

        const wantType = type === 'series' ? 2 : 1
        const names = [...new Set([title, originalTitle, titleFa].filter(Boolean))]
        const candidates = []
        for (const q of names) {
            const items = await searchTitles(http, env, q)
            for (const it of items) {
                if (Number(it.title_type_id) !== wantType) continue
                if (!isTrue(it.has_dubbed)) continue
                if (candidates.some((c) => String(c.id) === String(it.id))) continue
                candidates.push(it)
            }
            if (candidates.length) break
        }
        if (!candidates.length) return []
        const wanted = norm(title || originalTitle)
        candidates.sort((a, b) => {
            const ax = norm(a.title_english) === wanted || norm(a.title_farsi) === norm(titleFa) ? 0 : 1
            const bx = norm(b.title_english) === wanted || norm(b.title_farsi) === norm(titleFa) ? 0 : 1
            return ax - bx
        })
        for (const cand of candidates.slice(0, 3)) {
            const detail = await getTitle(http, env, cand.id)
            if (!detail) continue
            const imdb = String(detail.data.imdb || '')
            if (imdbId && imdb && imdb !== imdbId) continue
            if (!imdb && norm(detail.data.title_english) !== wanted && norm(detail.data.title_farsi) !== norm(titleFa)) continue
            const picked = pickRows(detail.links, type === 'series' ? {season, episode} : {}, env)
            if (!picked.length) { log('info', 'title has no dubbed links for this episode', {id: cand.id, title: detail.data.title_english}); continue }
            return picked.map(toStream)
        }
        return []
    })
}

/**
 * MoboMovies (api.mm-app-use.ir): Persian-dub movies and series through the MoboMovies app API.
 *
 * - Search is public: GET /posts?q=<title>. Each post carries its IMDb id, so matches are exact.
 * - File lists need a signed-in VIP account: GET /user/posts/<id>/files with "Authorization: Bearer".
 * - The file_url values are plain direct links (no signature, not tied to an IP), so Nuvio/Stremio
 *   plays them straight from MoboMovies' download host. Nothing passes through this server.
 *
 * Settings (server env, never in git):
 *   ENABLE_MOBOMOVIES=1            turn the source on
 *   MOBOMOVIES_TOKEN=...           the app's sign-in token. Several accounts: separate with commas;
 *                                  when one is refused (expired VIP, signed out) the next is used.
 *   MOBOMOVIES_DEVICE_ID=...       optional device id(s), same order as the tokens
 *   MOBOMOVIES_RESOLUTIONS=1080p   preferred resolutions (comma list); a title without any of
 *                                  them gets its best resolution instead
 *   MOBOMOVIES_FILE_TYPES=Dubbed   which file types to keep: Dubbed (Persian audio + Persian subs in
 *                                  the MKV), SoftSub (original audio + Persian subs)
 *   MOBOMOVIES_EMAIL / MOBOMOVIES_PASSWORD
 *                                  optional: the account's e-mail sign-in. The server then signs in
 *                                  by itself (POST /user/auth/login, the call the Windows app makes)
 *                                  and signs in again whenever the token is refused, so nobody has
 *                                  to copy the token out of the app. Tokens in MOBOMOVIES_TOKEN stay
 *                                  as backups after it.
 *   MOBOMOVIES_BASEURL             API base, default https://api.mm-app-use.ir/api
 */
export const DEFAULT_MOBOMOVIES_BASEURL = 'https://api.mm-app-use.ir/api'
export const MOBOMOVIES_NAME = 'MoboMovies'

const flagOn = (v) => ['1', 'true', 'yes', 'on'].includes(String(v ?? '').trim().toLowerCase())
const list = (v, fallback) => {
    const out = String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    return out.length ? out : fallback
}

export function mobomoviesAccounts(env = {}) {
    const tokens = list(env.MOBOMOVIES_TOKEN, [])
    const devices = list(env.MOBOMOVIES_DEVICE_ID, [])
    return tokens.map((token, i) => ({token, deviceId: devices[i] || devices[0] || ''}))
}

/** The e-mail sign-in from the settings, or null. */
export function mobomoviesLogin(env = {}) {
    const email = String(env.MOBOMOVIES_EMAIL ?? '').trim()
    const password = String(env.MOBOMOVIES_PASSWORD ?? '')
    return email && password ? {email, password} : null
}

export const isMobomoviesEnabled = (env = {}) => flagOn(env.ENABLE_MOBOMOVIES) && (mobomoviesAccounts(env).length > 0 || !!mobomoviesLogin(env))
const baseOf = (env = {}) => String(env.MOBOMOVIES_BASEURL || DEFAULT_MOBOMOVIES_BASEURL).trim().replace(/\/+$/, '')

const SEARCH_TTL = 24 * 3600_000
const FILES_TTL = 3 * 3600_000
const MISS_TTL = 30 * 60_000
const cache = new Map()
async function cached(key, ttlMs, fn) {
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < hit.ttl) return hit.data
    const data = await fn()
    // Empty answers are kept for a shorter time so new uploads show up soon.
    const empty = data == null || (Array.isArray(data) && !data.length)
    cache.set(key, {at: Date.now(), ttl: empty ? Math.min(ttlMs, MISS_TTL) : ttlMs, data})
    if (cache.size > 500) cache.delete(cache.keys().next().value)
    return data
}
export function clearMobomoviesCache() { cache.clear() }

// Accounts the API refused recently are skipped for a while.
const refusedUntil = new Map()

function headersFor(account) {
    const h = {Accept: 'application/json', 'X-Client-Platform': 'windows'}
    if (account?.token) h.Authorization = `Bearer ${account.token}`
    if (account?.deviceId) h['X-Device-Id'] = account.deviceId
    return h
}

async function getJson(fetcher, url, headers, timeoutMs = 10_000) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
        const res = await fetcher(url, {headers, signal: ctrl.signal})
        let data = null
        try { data = await res.json() } catch { data = null }
        return {status: res.status, data}
    } finally {
        clearTimeout(timer)
    }
}

const cleanTitle = (title) => String(title || '').replace(/\s*\(\d{4}\)\s*$/, '').trim()

/** Find the post for an IMDb id: search by title, then by the IMDb id itself. */
export async function findPost({imdbId, title, type}, env, fetcher) {
    if (!imdbId) return null
    const want = type === 'movie' ? 'movie' : 'tv_show'
    return cached(`post:${imdbId}`, SEARCH_TTL, async () => {
        const queries = [...new Set([cleanTitle(title), imdbId].filter(Boolean))]
        for (const q of queries) {
            const {status, data} = await getJson(fetcher, `${baseOf(env)}/posts?q=${encodeURIComponent(q)}`, headersFor(null))
            if (status !== 200) continue
            const posts = Array.isArray(data?.data) ? data.data : []
            const hit = posts.find((p) => p?.imdb_id === imdbId && (!p.post_type || p.post_type === want))
                || posts.find((p) => p?.imdb_id === imdbId)
            if (hit) return {id: hit.id, slug: hit.slug, type: hit.post_type, dubbed: !!hit.flags?.is_dubbed}
        }
        return null
    })
}

// ---------------------------------------------------------------------------------------------
// Automatic sign-in (what the Windows app does when you log in with e-mail and password).
// ---------------------------------------------------------------------------------------------

// Signed-in sessions by e-mail: {token, deviceId, at}. A store (set by the Node server) keeps them
// across restarts, so the server does not sign in again on every start.
const sessions = new Map()
const lastLoginTry = new Map()
const LOGIN_RETRY_MS = 10 * 60_000
let sessionStore = null

/** Node server only: {load() => object|null, save(object)} to keep the signed-in token on disk. */
export function setMobomoviesSessionStore(store) {
    sessionStore = store || null
    sessions.clear()
    const saved = sessionStore?.load?.()
    for (const [email, s] of Object.entries(saved?.sessions || {})) {
        if (s?.token) sessions.set(email, {token: String(s.token), deviceId: String(s.deviceId || ''), at: Number(s.at) || 0})
    }
}

function saveSessions() {
    if (!sessionStore?.save) return
    try { sessionStore.save({sessions: Object.fromEntries(sessions)}) } catch { /* disk full etc.: keep it in memory */ }
}

const TOKEN_KEYS = ['token', 'access_token', 'accessToken', 'plainTextToken', 'remember_token', 'api_token', 'bearer_token']
/** The token in a sign-in answer, wherever the API puts it (top level, data, data.user, ...). */
export function tokenFromLoginAnswer(data, depth = 0) {
    if (!data || typeof data !== 'object' || depth > 3) return ''
    for (const k of TOKEN_KEYS) {
        const v = data[k]
        if (typeof v === 'string' && v.trim().length >= 8) return v.trim()
        if (v && typeof v === 'object') {
            const inner = tokenFromLoginAnswer(v, depth + 1)
            if (inner) return inner
        }
    }
    for (const v of Object.values(data)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
            const inner = tokenFromLoginAnswer(v, depth + 1)
            if (inner) return inner
        }
    }
    return ''
}

function newDeviceId() {
    const c = globalThis.crypto
    if (c?.randomUUID) return c.randomUUID()
    return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`
}

async function postJson(fetcher, url, headers, body, timeoutMs = 15_000) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
        const res = await fetcher(url, {method: 'POST', headers: {...headers, 'Content-Type': 'application/json'}, body: JSON.stringify(body), signal: ctrl.signal})
        let data = null
        try { data = await res.json() } catch { data = null }
        return {status: res.status, data}
    } finally {
        clearTimeout(timer)
    }
}

const log = (level, message, extra = {}) => {
    try { console[level === 'error' ? 'error' : 'log'](JSON.stringify({level, source: 'mobomovies', message, ...extra})) } catch { /* ignore */ }
}

/**
 * Sign in with the e-mail and password from the settings and keep the token.
 * Returns {ok, token?, status, message}. Never logs the password or the token.
 */
export async function signInMobomovies(env = {}, fetcher = globalThis.fetch, {force = false} = {}) {
    const login = mobomoviesLogin(env)
    if (!login) return {ok: false, status: 0, message: 'MOBOMOVIES_EMAIL / MOBOMOVIES_PASSWORD not set'}
    const known = sessions.get(login.email)
    if (known?.token && !force) return {ok: true, token: known.token, status: 200, message: 'saved session'}
    const last = lastLoginTry.get(login.email) || 0
    if (!force && Date.now() - last < LOGIN_RETRY_MS) return {ok: false, status: 0, message: 'waiting before the next sign-in try'}
    lastLoginTry.set(login.email, Date.now())
    const deviceId = known?.deviceId || list(env.MOBOMOVIES_DEVICE_ID, [])[0] || newDeviceId()
    let answer
    try {
        answer = await postJson(fetcher, `${baseOf(env)}/user/auth/login`, headersFor({deviceId}),
            {email: login.email, password: login.password, remember: true})
    } catch (error) {
        log('error', 'sign-in failed', {error: String(error?.message || error)})
        return {ok: false, status: 0, message: String(error?.message || error)}
    }
    const token = answer.status >= 200 && answer.status < 300 ? tokenFromLoginAnswer(answer.data) : ''
    if (!token) {
        const message = String(answer.data?.message || `HTTP ${answer.status}`).slice(0, 200)
        log('error', 'sign-in refused', {status: answer.status, reason: message})
        return {ok: false, status: answer.status, message}
    }
    sessions.set(login.email, {token, deviceId, at: Date.now()})
    saveSessions()
    log('info', 'signed in', {email: login.email.replace(/^(.).*(@.*)$/, '$1***$2')})
    return {ok: true, token, status: answer.status, message: 'signed in'}
}

/**
 * Make a new MoboMovies account (the app's sign-up form: POST /user/auth/signup). One account, run
 * by hand from scripts/mobo-signup.js. Returns {ok, status, message}; never logs the password.
 */
export async function signUpMobomovies({email, password, name}, env = {}, fetcher = globalThis.fetch) {
    const deviceId = list(env.MOBOMOVIES_DEVICE_ID, [])[0] || newDeviceId()
    let answer
    try {
        answer = await postJson(fetcher, `${baseOf(env)}/user/auth/signup`, headersFor({deviceId}),
            {name, email, password, password_confirmation: password})
    } catch (error) {
        return {ok: false, status: 0, message: String(error?.message || error)}
    }
    const ok = answer.status >= 200 && answer.status < 300
    const errors = answer.data?.errors && typeof answer.data.errors === 'object' ? Object.values(answer.data.errors).flat().join(' ') : ''
    const message = String(answer.data?.message || '') + (errors && !String(answer.data?.message || '').includes(errors) ? ` ${errors}` : '')
    return {ok, status: answer.status, message: (message.trim() || `HTTP ${answer.status}`).slice(0, 300)}
}

/** Tests: forget sign-ins, sign-in waits and refused accounts. */
export function resetMobomoviesSessions() { sessions.clear(); lastLoginTry.clear(); refusedUntil.clear(); sessionStore = null }

/** Forget the signed-in token (it was refused), so the next request signs in again. */
function dropSession(email) {
    if (!sessions.delete(email)) return
    saveSessions()
}

/** VIP state of an account: {ok, status, vip, expiresAt}. Fields are read wherever /user/me has them. */
export async function mobomoviesAccountStatus(account, env = {}, fetcher = globalThis.fetch) {
    const {status, data} = await getJson(fetcher, `${baseOf(env)}/user/me`, headersFor(account))
    if (status !== 200) return {ok: false, status, vip: false, expiresAt: ''}
    const find = (obj, keys, depth = 0) => {
        if (!obj || typeof obj !== 'object' || depth > 3) return undefined
        for (const k of keys) if (obj[k] !== undefined && obj[k] !== null && typeof obj[k] !== 'object') return obj[k]
        for (const v of Object.values(obj)) {
            const hit = find(v, keys, depth + 1)
            if (hit !== undefined) return hit
        }
        return undefined
    }
    const vip = find(data, ['has_active_vip', 'is_vip', 'vip'])
    const expiresAt = find(data, ['subscription_expire_at', 'expires_at', 'ends_at'])
    return {ok: true, status, vip: vip === true || vip === 1 || vip === '1', expiresAt: expiresAt ? String(expiresAt) : ''}
}

/** Every account to try, in order: the signed-in one (signing in when needed), then the saved tokens. */
async function accountsToTry(env, fetcher) {
    const out = []
    const login = mobomoviesLogin(env)
    if (login) {
        const r = await signInMobomovies(env, fetcher)
        if (r.ok) out.push({token: r.token, deviceId: sessions.get(login.email)?.deviceId || '', email: login.email})
    }
    for (const a of mobomoviesAccounts(env)) if (!out.some((o) => o.token === a.token)) out.push(a)
    return out
}

/** File list for a post, trying each account until one is accepted. */
export async function fetchFiles(postId, env, fetcher) {
    return cached(`files:${postId}`, FILES_TTL, async () => {
        for (const account of await accountsToTry(env, fetcher)) {
            if ((refusedUntil.get(account.token) || 0) > Date.now()) continue
            let {status, data} = await getJson(fetcher, `${baseOf(env)}/user/posts/${postId}/files`, headersFor(account))
            // The signed-in token was refused (signed out elsewhere, expired): sign in again once.
            if (account.email && status === 401) {
                dropSession(account.email)
                const again = await signInMobomovies(env, fetcher, {force: true})
                if (again.ok && again.token !== account.token) {
                    account.token = again.token
                    ;({status, data} = await getJson(fetcher, `${baseOf(env)}/user/posts/${postId}/files`, headersFor(account)))
                }
            }
            if (status === 200) return data?.data ?? null
            if ([401, 402, 403].includes(status)) refusedUntil.set(account.token, Date.now() + 15 * 60_000)
        }
        return null
    })
}

/**
 * Flatten both answer shapes into one list:
 *  - movie: [{id, season, episode, file_type, resolution, codec, ..., file_url}]
 *  - series: {"<season>": {"<group>": {info: {...}, urls: [{id, episode, size, size_in_bytes, file_url}]}}}
 */
export function flattenFiles(data) {
    if (Array.isArray(data)) return data.filter((f) => f?.file_url)
    if (!data || typeof data !== 'object') return []
    const out = []
    for (const [season, groups] of Object.entries(data)) {
        for (const group of Object.values(groups || {})) {
            const info = group?.info || {}
            for (const u of group?.urls || []) {
                if (!u?.file_url) continue
                out.push({...info, ...u, season: Number(season), episode: Number(u.episode)})
            }
        }
    }
    return out
}

/**
 * Keep the wanted files for one movie or episode, best first. MOBOMOVIES_RESOLUTIONS is the
 * preferred list: when a file type has none of those (Frozen 2013 is dubbed in 720p and 480p
 * only), its highest resolution is kept instead, so the title still gets a link.
 */
export function pickFiles(files, {season = null, episode = null} = {}, env = {}) {
    const resolutions = list(env.MOBOMOVIES_RESOLUTIONS, ['1080p']).map((r) => r.toLowerCase())
    const types = list(env.MOBOMOVIES_FILE_TYPES, ['Dubbed']).map((t) => t.toLowerCase())
    const typeRank = (f) => types.indexOf(String(f.file_type || '').toLowerCase())
    const resOf = (f) => String(f.resolution || '').toLowerCase()
    const height = (f) => Number(resOf(f).replace(/\D/g, '')) || 0
    const candidates = files
        .filter((f) => typeRank(f) >= 0)
        .filter((f) => /\.mkv$/i.test(new URL(f.file_url, 'https://x').pathname))
        .filter((f) => season == null || episode == null || (Number(f.season) === Number(season) && Number(f.episode) === Number(episode)))
    const kept = types.flatMap((_, rank) => {
        const ofType = candidates.filter((f) => typeRank(f) === rank)
        const wanted = ofType.filter((f) => resolutions.includes(resOf(f)))
        if (wanted.length) return wanted
        const best = Math.max(0, ...ofType.map(height))
        return ofType.filter((f) => height(f) === best)
    })
    return kept.sort((a, b) => typeRank(a) - typeRank(b)
        || (/x265|hevc/i.test(a.codec) ? 1 : 0) - (/x265|hevc/i.test(b.codec) ? 1 : 0)
        || (Number(b.size_in_bytes) || 0) - (Number(a.size_in_bytes) || 0))
}

const formatSize = (f) => f.size || (f.size_in_bytes ? `${(f.size_in_bytes / 1024 ** 3).toFixed(2)} GB` : '')

export function toStream(f) {
    const dubbed = /dub/i.test(f.file_type)
    const filename = decodeURIComponent(new URL(f.file_url).pathname.split('/').pop())
    const facts = [f.resolution, f.quality, f.codec, f.encode, formatSize(f)].filter(Boolean).join(' · ')
    const stream = {
        name: `${MOBOMOVIES_NAME}\n${f.resolution || ''}`.trim(),
        title: `${MOBOMOVIES_NAME} · ${dubbed ? 'دوبله فارسی + زیرنویس فارسی' : 'زیرنویس فارسی'}\n${facts}\n${filename}`,
        // The API gives some file names with raw spaces, which players refuse: encode them.
        url: new URL(f.file_url).href,
        // No notWebReady: the plain link goes straight to Nuvio's player, which then lists the
        // MKV's own audio and subtitle tracks.
        behaviorHints: {
            bingeGroup: `mobomovies-${String(f.file_type || '').toLowerCase()}-${f.resolution || 'x'}-${String(f.codec || '').toLowerCase()}`,
            filename,
        },
    }
    if (Number(f.size_in_bytes) > 0) stream.behaviorHints.videoSize = Number(f.size_in_bytes)
    if (dubbed) stream.audioType = 'dubbed'
    return stream
}

export const isMobomoviesStream = (s) => /^mobomovies-/.test(String(s?.behaviorHints?.bingeGroup || ''))

export async function mobomoviesStreamsForTitle({imdbId, title, type, season, episode}, env = {}, fetcher = globalThis.fetch) {
    if (!isMobomoviesEnabled(env) || !imdbId) return []
    const post = await findPost({imdbId, title, type}, env, fetcher)
    if (!post) return []
    const files = flattenFiles(await fetchFiles(post.id, env, fetcher))
    const isMovie = type === 'movie'
    return pickFiles(files, isMovie ? {} : {season, episode}, env).slice(0, 4).map(toStream)
}

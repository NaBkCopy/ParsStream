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

export const isMobomoviesEnabled = (env = {}) => flagOn(env.ENABLE_MOBOMOVIES) && mobomoviesAccounts(env).length > 0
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

/** File list for a post, trying each account until one is accepted. */
export async function fetchFiles(postId, env, fetcher) {
    return cached(`files:${postId}`, FILES_TTL, async () => {
        for (const account of mobomoviesAccounts(env)) {
            if ((refusedUntil.get(account.token) || 0) > Date.now()) continue
            const {status, data} = await getJson(fetcher, `${baseOf(env)}/user/posts/${postId}/files`, headersFor(account))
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
        url: f.file_url,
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

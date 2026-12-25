/**
 * TorBox web downloads (api.torbox.app) as a speed-up for direct-link sources.
 *
 * TorBox fetches a direct file link onto its own fast CDN. Signed source links change on every
 * page load, so a file is matched by its file name, not by its link:
 *   - mylist          the account's web downloads (one call per stream request)
 *   - requestdl       a fresh CDN link for a finished file (minted per request, not stored)
 *   - createwebdownload  queue a file so it is ready the next time it is asked for
 *
 * Settings (server env, never in git):
 *   TORBOX_API_KEY=...   the TorBox account's API key (never logged, never put in a stream URL)
 *   TORBOX_BASEURL       default https://api.torbox.app/v1/api
 */
export const DEFAULT_TORBOX_BASEURL = 'https://api.torbox.app/v1/api'

const keyOf = (env = {}) => String(env.TORBOX_API_KEY ?? '').trim()
const baseOf = (env = {}) => String(env.TORBOX_BASEURL || DEFAULT_TORBOX_BASEURL).trim().replace(/\/+$/, '')
const auth = (env) => ({authorization: `Bearer ${keyOf(env)}`, accept: 'application/json'})

export const hasTorboxKey = (env = {}) => Boolean(keyOf(env))

/** Last path segment of a link, decoded ("Movie.2014.1080p.mkv"). */
export function fileNameOf(url) {
    try { return decodeURIComponent(new URL(url).pathname.split('/').pop() || '') } catch { return '' }
}

const sameName = (a, b) => Boolean(a) && Boolean(b) && String(a).toLowerCase() === String(b).toLowerCase()

/** The account's web downloads ([] on any error). */
export async function torboxWebList(env, http) {
    const res = await http.get(`${baseOf(env)}/webdl/mylist`, {params: {bypass_cache: 'true'}, timeout: 8_000, responseType: 'json', headers: auth(env)})
    const data = res.data?.data
    return Array.isArray(data) ? data : []
}

/**
 * The web download holding a file of this name: {item, file, ready} or null.
 * ready means TorBox has finished fetching it and can serve it now.
 */
export function findWebDownload(list, name) {
    for (const item of list || []) {
        const files = Array.isArray(item?.files) ? item.files : []
        const file = files.find((f) => sameName(f?.short_name, name) || sameName(fileNameOf(`https://x/${f?.name || ''}`), name))
        if (file || sameName(item?.name, name)) {
            const ready = Boolean(item.download_finished) && Boolean(item.download_present ?? true) && Boolean(file || files[0])
            return {item, file: file || files[0] || null, ready}
        }
    }
    return null
}

/** A fresh CDN link for a finished web download ('' when TorBox gives none). */
export async function torboxDownloadLink(env, http, webId, fileId) {
    const res = await http.get(`${baseOf(env)}/webdl/requestdl`, {
        params: {token: keyOf(env), web_id: webId, file_id: fileId ?? 0},
        timeout: 8_000,
        responseType: 'json',
        headers: auth(env),
    })
    const link = res.data?.data
    return typeof link === 'string' && /^https?:\/\//.test(link) ? link : ''
}

/** Ask TorBox to fetch a direct link; resolves to the new web download id ('' if refused). */
export async function torboxQueue(env, http, url, name = '') {
    const form = new FormData()
    form.append('link', url)
    if (name) form.append('name', name)
    const res = await http.post(`${baseOf(env)}/webdl/createwebdownload`, form, {timeout: 10_000, responseType: 'json', headers: auth(env)})
    return res.data?.success ? String(res.data?.data?.webdownload_id ?? '') : ''
}

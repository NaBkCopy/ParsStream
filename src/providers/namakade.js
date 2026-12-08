// Namakade (namakade.com): Iranian and Persian-dubbed films and series, free, no login.
// This module only knows how to search the site and read video links from a page; the
// title matching lives in namakade-match.js.
//
//   ENABLE_NAMAKADE=1          turn the source on
//   NAMAKADE_BASEURL           site address (default https://namakade.com)

import {isOn, toBase64Url, fromBase64Url, cleanText, BROWSER_UA} from '../core/util.js'

export const NAMAKADE_PREFIX = 'namakade:'
export const isNamakadeEnabled = (env = {}) => isOn(env.ENABLE_NAMAKADE)
export const namakadeBase = (env = {}) => (String(env.NAMAKADE_BASEURL || '').trim() || 'https://namakade.com').replace(/\/+$/, '')

/** "namakade:<kind>:<base64url path>" */
export const encodeNamakadeId = (kind, path) => `${NAMAKADE_PREFIX}${kind}:${toBase64Url(path)}`

export function decodeNamakadeId(id) {
    const m = String(id || '').match(/^namakade:([a-z]+):([A-Za-z0-9_-]+)$/)
    if (!m) return null
    try { return {kind: m[1], path: fromBase64Url(m[2])} } catch { return null }
}

const pathOf = (href) => {
    try { return new URL(href, 'https://namakade.com').pathname } catch { return '' }
}
const kindOf = (path) => (/^\/(series|shows?)\//i.test(path) ? 'series' : 'movie')

/**
 * Results of the site's live search box: [{path, name, type}]. Each result is a
 * "searchResultHold" block with a link (around the picture or the text) and a "searchTxtHold"
 * name; blocks are read one by one so the markup order inside them doesn't matter.
 */
export function parseSearchResults(html) {
    const out = []
    const seen = new Set()
    const blocks = String(html || '').split(/class=["'][^"']*searchResultHold[^"']*["']/i).slice(1)
    for (const block of blocks) {
        const href = block.match(/<a\s[^>]*href=["']([^"']+)["']/i)?.[1]
        const name = block.match(/class=["']searchTxtHold["'][^>]*>([\s\S]*?)<\/div>/i)?.[1]
        const path = href ? pathOf(href) : ''
        if (!path || path === '/' || seen.has(path)) continue
        seen.add(path)
        out.push({path, name: cleanText(String(name || '').replace(/<[^>]+>/g, ' ')), type: kindOf(path)})
    }
    return out
}

/** Search as a catalog: {metas: [{id, type, name}]}. catalogId: namakade_movies | namakade_series. */
export async function namakadeListCatalog(catalogId, query, env, http) {
    if (!isNamakadeEnabled(env) || !String(query || '').trim()) return {metas: []}
    const base = namakadeBase(env)
    const want = /series/.test(catalogId) ? 'series' : 'movie'
    const res = await http.get(`${base}/search?page=livesearch&searchField=${encodeURIComponent(String(query).trim())}`, {
        timeout: 10_000,
        headers: {'User-Agent': BROWSER_UA, Referer: base + '/', Accept: 'text/html,*/*'},
    })
    const metas = parseSearchResults(typeof res?.data === 'string' ? res.data : '')
        .filter((r) => r.type === want)
        .map((r) => ({id: encodeNamakadeId(r.type, r.path), type: r.type, name: r.name}))
    return {metas}
}

/** Every .mp4/.m3u8 address on a page. */
export function extractMediaUrls(html) {
    const found = new Set()
    for (const m of String(html || '').matchAll(/https?:\/\/[^\s"'<>]+?\.(?:mp4|m3u8)(?:\?[^\s"'<>]*)?(?=["'\s<>])/gi)) found.add(m[0])
    return [...found]
}

/** Streams of one film or episode page. */
export async function namakadeGetStreams(id, env, http) {
    const ref = decodeNamakadeId(id)
    if (!ref || !isNamakadeEnabled(env)) return {streams: []}
    const base = namakadeBase(env)
    const res = await http.get(base + ref.path, {timeout: 10_000, headers: {'User-Agent': BROWSER_UA, Referer: base + '/', Accept: 'text/html,*/*'}})
    const streams = extractMediaUrls(typeof res?.data === 'string' ? res.data : '').map((url) => {
        const file = decodeURIComponent(url.split('/').pop().split('?')[0])
        const hls = /\.m3u8/i.test(url)
        return {
            url,
            title: `Namakade\n${hls ? 'HLS' : 'MP4'} · ${file}`,
            behaviorHints: {bingeGroup: 'namakade', notWebReady: !hls},
        }
    })
    return {streams}
}

import {
    isNamakadeEnabled,
    namakadeBase,
    namakadeListCatalog,
    namakadeGetStreams,
    encodeNamakadeId,
    decodeNamakadeId,
} from './namakade.js'

// Namakade names foreign titles in Finglish ("Paadeshahe Tulsa" = Tulsa King), but its episode
// thumbnails and MP4 files keep the English name ("Tulsa_King_S4_E01_thumb.jpg", "Dear_You.mp4").
// So: search Namakade by the title's words, then confirm a candidate by those English file names.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const STOP = new Set(['the', 'and', 'of', 'a', 'an', 'in', 'on', 'to', 'for', 'with', 'from', 'part', 'season'])

export const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function searchQueries(title) {
    const words = norm(title).split(' ').filter((w) => w.length >= 4 && !STOP.has(w))
    return [...new Set([title, ...words.sort((a, b) => b.length - a.length)])].slice(0, 4)
}

/** Episode cards from a series page or a /views/season/... fragment. */
export function parseEpisodeItems(html) {
    const items = []
    const seen = new Set()
    const re = /<a href="(\/series\/[^"]+\/episodes\/[^"]*)"[^>]*>\s*<img src="([^"]+)"/gi
    let m
    while ((m = re.exec(String(html || '')))) {
        const [, href, thumb] = m
        const file = decodeURIComponent(thumb.split('/').pop() || '')
        const se = file.match(/^(.*?)[_ .-]+S(\d{1,2})[_ .-]*E(\d{1,3})/i)
        if (!se || seen.has(href + se[2] + se[3])) continue
        seen.add(href + se[2] + se[3])
        items.push({href, englishName: se[1].replace(/[_.]+/g, ' ').trim(), season: Number(se[2]), episode: Number(se[3])})
    }
    return items
}

export function parseSeasonButtons(html) {
    const out = []
    const re = /seasonno="(\d+)"\s+seriesid="([^"]+)"/gi
    let m
    while ((m = re.exec(String(html || '')))) out.push({season: Number(m[1]), seriesId: m[2]})
    return out
}

async function getText(httpClient, method, url, base) {
    const config = {timeout: 10_000, headers: {'User-Agent': UA, Referer: base + '/', Accept: 'text/html,*/*'}}
    const res = method === 'POST' ? await httpClient.post(url, '', config) : await httpClient.get(url, config)
    return typeof res?.data === 'string' ? res.data : ''
}

async function candidates(title, catalogId, type, env, httpClient) {
    const seen = new Set()
    const out = []
    for (const q of searchQueries(title)) {
        let metas = []
        try { metas = (await namakadeListCatalog(catalogId, q, env, httpClient))?.metas || [] } catch { metas = [] }
        for (const meta of metas) {
            if (meta?.type !== type || seen.has(meta.id)) continue
            seen.add(meta.id)
            out.push(meta)
        }
        if (out.length >= 5) break
    }
    return out.slice(0, 5)
}

function pathOf(id) {
    return decodeNamakadeId(id)?.path || ''
}

export async function namakadeStreamsForTitle(title, type, season, episode, env, httpClient) {
    if (!isNamakadeEnabled(env) || !title) return []
    const want = norm(title)
    if (!want) return []
    const base = namakadeBase(env)

    if (type !== 'series') {
        for (const meta of await candidates(title, 'namakade_movies', 'movie', env, httpClient)) {
            const sameName = norm(meta.name) === want
            const {streams = []} = await namakadeGetStreams(meta.id, env, httpClient) || {}
            const fileMatch = streams.filter((s) => norm(decodeURIComponent(String(s.url).split('/').pop()).replace(/\.(mp4|m3u8).*$/i, '')) === want)
            if (fileMatch.length) return fileMatch
            if (sameName && streams.length) return streams
        }
        return []
    }

    const s = Number(season) || 1
    const e = Number(episode)
    if (!e) return []
    for (const meta of await candidates(title, 'namakade_series', 'series', env, httpClient)) {
        const path = '/' + pathOf(meta.id).replace(/^\/+/, '')
        const html = await getText(httpClient, 'GET', base + path, base).catch(() => '')
        let items = parseEpisodeItems(html)
        if (!items.length || norm(items[0].englishName) !== want) continue
        let hit = items.find((it) => it.season === s && it.episode === e)
        if (!hit) {
            const button = parseSeasonButtons(html).find((b) => b.season === s)
            if (!button) return []
            const frag = await getText(httpClient, 'POST', `${base}/views/season/${s}/series/${button.seriesId}`, base).catch(() => '')
            items = parseEpisodeItems(frag)
            hit = items.find((it) => it.season === s && it.episode === e)
        }
        if (!hit) return []
        const {streams = []} = await namakadeGetStreams(encodeNamakadeId('episode', hit.href), env, httpClient) || {}
        return streams
    }
    return []
}

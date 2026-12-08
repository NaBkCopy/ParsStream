// PeepBoxTV: movies and series through the PeepBoxTV Android app's API. Needs the app's API
// address and key plus an account (user id + device id), so it is a VIP source.
//
//   search   GET <base>/rest-api/v130/search?q=<title>&type=all ...      -> {movie: [], tvseries: []}
//   details  GET <base>/rest-api/v130/single_details?type=movie|tvseries&id=<videos_id>&user_id&android_id
//            movie: {videos: [{label, file_url}]}
//            series: {season: [{seasons_name: "فصل 1 - 1080p", episodes: [{episodes_name, file_url}]}]}
//   header   api-key: <PEEPBOXTV_API_KEY>, User-Agent okhttp

import {createCache} from '../core/cache.js'
import {cleanText, isOn, titleKey} from '../core/util.js'
import {qualityOf} from '../core/format.js'

const cache = createCache({max: 300})
const UA = 'okhttp/4.12.0'

const settings = (env) => ({
    base: String(env.PEEPBOXTV_BASEURL || '').trim().replace(/\/+$/, ''),
    apiKey: String(env.PEEPBOXTV_API_KEY || '').trim(),
    userId: String(env.PEEPBOXTV_USER_ID || '').trim(),
    androidId: String(env.PEEPBOXTV_ANDROID_ID || '').trim(),
})

export const isPeepboxEnabled = (env = {}) => {
    const s = settings(env)
    return isOn(env.ENABLE_PEEPBOXTV) && Boolean(s.base && s.apiKey && s.userId)
}

const numberIn = (text, fallback = null) => Number(cleanText(text).match(/\d+/)?.[0] ?? fallback)

async function api(env, http, path, params) {
    const s = settings(env)
    const url = `${s.base}/rest-api/v130/${path}?${new URLSearchParams(params)}`
    return cache.remember(`${s.userId}|${url}`, (v) => (v ? 3600_000 : 120_000), async () => {
        const res = await http.get(url, {timeout: 10_000, responseType: 'json', headers: {'api-key': s.apiKey, 'User-Agent': UA}})
        return res.data
    })
}

/** Search hits whose title is the same title (English names on the app). */
export function matchItems(data, want) {
    const items = [...(Array.isArray(data?.movie) ? data.movie : []), ...(Array.isArray(data?.tvseries) ? data.tvseries : [])]
    const key = titleKey(want.title)
    return items.filter((it) => {
        const isSeries = String(it.is_tvseries) === '1'
        if (isSeries !== (want.type === 'series')) return false
        const name = titleKey(String(it.title || '').replace(/\b(19|20)\d{2}\b/g, ''))
        return name === key || name.startsWith(`${key} `) && name.split(' ').length - key.split(' ').length <= 1
    })
}

export function filesFor(details, want) {
    if (want.type === 'movie') {
        return (Array.isArray(details?.videos) ? details.videos : []).filter((v) => v?.file_url).map((v) => ({url: v.file_url, label: v.label || ''}))
    }
    const out = []
    for (const s of Array.isArray(details?.season) ? details.season : []) {
        if (numberIn(s?.seasons_name) !== Number(want.season)) continue
        const edition = String(s.seasons_name || '').split(' - ')[1] || ''
        const eps = Array.isArray(s.episodes) ? s.episodes : []
        const ep = eps.find((e, i) => numberIn(e?.episodes_name, i + 1) === Number(want.episode))
        if (ep?.file_url) out.push({url: ep.file_url, label: edition})
    }
    return out
}

export async function peepboxStreams(want, ctx) {
    const s = settings(ctx.env)
    const found = matchItems(await api(ctx.env, ctx.http, 'search', {q: want.title, page: 1, type: 'all', range_to: 2040, range_from: 1300, tv_category_id: 0, genre_id: 0, country_id: 0, imdb_to: 10, imdb_from: 1}), want).slice(0, 2)
    const lists = await Promise.all(found.map(async (it) => {
        const details = await api(ctx.env, ctx.http, 'single_details', {type: want.type === 'movie' ? 'movie' : 'tvseries', id: it.videos_id, user_id: s.userId, android_id: s.androidId}).catch(() => null)
        // A different release year means a different title with the same name.
        const year = Number(String(details?.release || '').slice(0, 4))
        if (want.year && year && Math.abs(year - want.year) > 1) return []
        return filesFor(details, want)
    }))
    return lists.flat().map((f) => {
        const q = qualityOf(`${f.label} ${f.url}`)
        const dubbed = /دوبله|dub/i.test(`${f.label} ${f.url}`)
        return {
            url: f.url,
            title: `PeepBoxTV${dubbed ? ' · دوبله فارسی' : ''}\n${[q, f.label].filter(Boolean).join(' · ')}`,
            ...(dubbed ? {audioType: 'dubbed'} : {}),
            behaviorHints: {notWebReady: true, bingeGroup: `peepboxtv-${q || 'x'}`},
        }
    })
}

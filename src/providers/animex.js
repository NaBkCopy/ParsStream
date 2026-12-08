// Animex (animex.my): Persian-dubbed and subtitled anime. Download buttons are links of the form
// /?animex_go=<base64url JSON>.<signature>, whose JSON holds {target, action}. A target is
// either a video file or a folder listing (…?dir=…) with one file per episode, named in the
// anime way ("Title - 01 [1080p].mkv").
//
//   ENABLE_ANIMEX=1, ANIMEX_BASEURL (default https://animex.my)

import {createCache} from '../core/cache.js'
import {BROWSER_UA, cleanText, fromBase64Url, isOn} from '../core/util.js'
import {pageLinks, rankResults, imdbIdsOf, videoLinks} from './lib/download-page.js'
import {qualityOf} from '../core/format.js'

const cache = createCache({max: 400})
const baseOf = (env) => (String(env.ANIMEX_BASEURL || '').trim() || 'https://animex.my').replace(/\/+$/, '')
export const isAnimexEnabled = (env = {}) => isOn(env.ENABLE_ANIMEX)

const SEASON_WORDS = {اول: 1, دوم: 2, سوم: 3, چهارم: 4, پنجم: 5, ششم: 6, هفتم: 7, هشتم: 8, نهم: 9, دهم: 10}

export function seasonIn(text) {
    const t = cleanText(text)
    const n = t.match(/(?:season|فصل)\s*(\d{1,2})\b/i) || t.match(/\bS(\d{1,2})(?:E\d|\b)/i)
    if (n) return Number(n[1])
    const w = t.match(/فصل\s*(اول|دوم|سوم|چهارم|پنجم|ششم|هفتم|هشتم|نهم|دهم)/)
    return w ? SEASON_WORDS[w[1]] : null
}

/** Episode number of an anime file name: "Title - 01 [1080p].mkv", "S01E03", "E12", "Ep 7". */
export function episodeIn(name) {
    const t = cleanText(decodeURIComponent(String(name || '').split('/').pop()))
    const m = t.match(/S\d{1,2}[ ._-]*E(\d{1,4})/i)
        || t.match(/\s[-–]\s*0*(\d{1,4})(?:v\d)?\s*[.[(\s_]/)
        || t.match(/\b(?:E|EP|Episode)[ ._-]*0*(\d{1,4})\b/i)
        || t.match(/(?:قسمت)\s*0*(\d{1,4})/)
        || t.match(/[._ -]0*(\d{1,4})\.(?:mkv|mp4)$/i)
    return m ? Number(m[1]) : null
}

/** Targets of the animex_go buttons on a page: [{target, label}]. */
export function goTargets(html) {
    const out = new Map()
    for (const m of String(html || '').matchAll(/href=["']([^"']*animex_go=([A-Za-z0-9_-]+)(?:\.[A-Za-z0-9_-]+)?[^"']*)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
        try {
            const data = JSON.parse(fromBase64Url(m[2]))
            const action = String(data?.action || '').toLowerCase()
            if (!data?.target || (action && !['download', 'stream'].includes(action))) continue
            const before = String(html).slice(Math.max(0, m.index - 600), m.index)
            if (!out.has(data.target)) out.set(data.target, {target: String(data.target), label: cleanText(`${before.replace(/<[^>]+>/g, ' ').slice(-160)} ${m[3].replace(/<[^>]+>/g, ' ')}`)})
        } catch { /* not a token */ }
    }
    return [...out.values()]
}

async function text(ctx, url, ttl = 30 * 60_000) {
    return cache.remember(url, (v) => (v ? ttl : 60_000), async () => {
        const res = await ctx.http.get(url, {timeout: 15_000, headers: {'User-Agent': BROWSER_UA, Referer: baseOf(ctx.env) + '/', Accept: 'text/html,application/json,*/*'}})
        return typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '')
    })
}

const isVideo = (u) => /\.(mkv|mp4|m4v|avi)(?:[?#]|$)/i.test(u)

async function filesOfTarget(ctx, {target, label}) {
    if (isVideo(target)) return [{url: target, label}]
    // A folder listing: every video link on it (file names relative to the folder are resolved).
    const html = await text(ctx, target, 60 * 60_000).catch(() => '')
    return videoLinks(html, target).map((l) => ({url: l.url, label}))
}

export async function animexStreams(want, ctx) {
    const base = baseOf(ctx.env)
    const queries = [...new Set([want.title, want.originalTitle].filter(Boolean))]
    let pages = []
    for (const q of queries) {
        const html = await text(ctx, `${base}/?s=${encodeURIComponent(q)}`, 20 * 60_000).catch(() => '')
        pages = rankResults(pageLinks(html, base), base, want, {pagePath: /^\/(?:anime|serial|movie|korean)\/[^/]+\/?$/})
        if (pages.length) break
    }
    for (const pageUrl of pages.slice(0, 2)) {
        const html = await text(ctx, pageUrl).catch(() => '')
        const ids = imdbIdsOf(html)
        if (want.imdbId && ids.length && !ids.includes(want.imdbId)) continue
        const targets = goTargets(html)
        const groups = want.type === 'series'
            ? targets.filter((t) => (seasonIn(t.label) ?? 1) === Number(want.season) || isVideo(t.target))
            : targets
        const files = (await Promise.all(groups.slice(0, 8).map((t) => filesOfTarget(ctx, t)))).flat()
        const picked = files.filter((f) => {
            if (want.type !== 'series') return true
            const season = seasonIn(f.url) ?? seasonIn(f.label) ?? 1
            return season === Number(want.season) && episodeIn(f.url) === Number(want.episode)
        })
        if (!picked.length) continue
        return picked.slice(0, 10).map((f) => {
            const q = qualityOf(`${f.url} ${f.label}`)
            const dubbed = /دوبله|dub/i.test(`${f.label} ${f.url}`)
            const file = decodeURIComponent(new URL(f.url).pathname.split('/').pop())
            return {
                url: f.url,
                title: `Animex · ${dubbed ? 'دوبله فارسی' : 'زیرنویس فارسی'}\n${q || ''}\n${file}`.replace(/\n\n/, '\n'),
                audioType: dubbed ? 'dubbed' : 'subtitled',
                behaviorHints: {notWebReady: true, bingeGroup: `animex-${q || 'x'}-${dubbed ? 'dub' : 'sub'}`, filename: file},
            }
        })
    }
    return []
}

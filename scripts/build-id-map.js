// Builds the id list (site/id-map.json) and its report (id-map/report.md):
// walks every list behind ParsStream's merged catalogs, matches each item to its IMDb/TMDB
// title (src/core/title-match.js) and applies the hand-made fixes in id-map/overrides.json.
//
//   node scripts/build-id-map.js            needs network; TMDB_API_KEY makes it much better
//   ID_MAP_MAX_PER_LIST=300                 cap per source list (default 3000)
//   ID_MAP_RETRY=1                          also retry items that failed to match before
//
// Items matched in an earlier run keep their match (the list only grows); an override always
// wins. Run daily by .github/workflows/id-map.yml.

import fs from 'node:fs'
import {MERGED} from '../src/core/merged.js'
import {matchTitle, yearOf} from '../src/core/title-match.js'
import {createHttp} from '../src/core/http.js'
import {PROVIDERS} from '../src/providers/index.js'
import {ID_MAP_VERSION} from '../src/core/id-map.js'

const root = new URL('../', import.meta.url)
const MAP_FILE = new URL('site/id-map.json', root)
const OVERRIDES_FILE = new URL('id-map/overrides.json', root)
const REPORT_FILE = new URL('id-map/report.md', root)

// Sources whose list shows only a Persian name; their item page adds the English name and year.
const NAMES_FROM_META = new Set(['cartoonflix'])

const readJson = (url, fallback) => {
    try { return JSON.parse(fs.readFileSync(url, 'utf8')) } catch { return fallback }
}

/** "tt123", "tmdb:45", "tt123|45" or null -> [imdbId, tmdbId] */
export function parseOverride(value) {
    if (value === null) return [null, null]
    const text = String(value || '')
    const imdb = text.match(/tt\d{5,10}/)?.[0] || null
    const tmdb = text.match(/tmdb:(\d+)/)?.[1] || text.match(/\|(\d+)$/)?.[1] || null
    return [imdb, tmdb]
}

async function pool(items, size, work) {
    let next = 0
    await Promise.all(Array.from({length: size}, async () => {
        while (next < items.length) {
            const i = next++
            await work(items[i], i)
        }
    }))
}

async function collectItems(env, ctx, maxPerList) {
    const found = new Map()
    for (const def of MERGED) {
        for (const [sourceId, catalogId] of def.parts) {
            const p = PROVIDERS.find((x) => x.id === sourceId)
            if (!p?.catalog) continue
            let skip = 0
            let count = 0
            while (count < maxPerList) {
                const data = await p.catalog(def.type, catalogId, {skip: String(skip)}, ctx).catch((error) => {
                    console.warn(`  ${catalogId} at ${skip}: ${error?.message || error}`)
                    return null
                })
                const metas = data?.metas || []
                if (!metas.length) break
                for (const m of metas) {
                    if (!found.has(m.id)) found.set(m.id, {id: m.id, type: def.type, name: m.name, hint: def.hint, source: sourceId, list: catalogId})
                }
                count += metas.length
                skip += metas.length
            }
            console.log(`${catalogId}: ${count} items`)
        }
    }
    return [...found.values()]
}

async function moreNames(item, ctx) {
    const p = PROVIDERS.find((x) => x.id === item.source)
    if (!NAMES_FROM_META.has(item.source) || !p?.meta) return {names: [item.name], year: null}
    const meta = (await p.meta(item.type, item.id, ctx).catch(() => null))?.meta
    const english = String(meta?.description || '').split('\n')[0].match(/^(.+?)\s*\((\d{4})\)$/)
    return {names: [english?.[1], item.name].filter(Boolean), year: yearOf(meta?.releaseInfo) || Number(english?.[2]) || null}
}

/** The published file and the report from the items, earlier results and overrides. */
export function assemble(items, results, overrides, built) {
    const out = {}
    for (const [id, pair] of Object.entries(results)) if (pair?.[0] || pair?.[1]) out[id] = pair
    for (const [id, value] of Object.entries(overrides)) {
        if (id.startsWith('_')) continue
        const pair = parseOverride(value)
        if (pair[0] || pair[1]) out[id] = pair
        else delete out[id]
    }
    const sorted = Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k]]))
    const lines = [`# Id list report`, '', `Built ${built}. ${Object.keys(sorted).length} of ${items.length} catalog items have an IMDb/TMDB id.`, '',
        'Items below have no id yet and keep their own page in the catalogs. To fix one, add a line to',
        '`id-map/overrides.json`: `"<own id>": "tt1234567"` (or `"tmdb:12345"`; `null` stops a wrong match).', '']
    for (const def of MERGED) {
        const missing = items.filter((it) => it.list && def.parts.some(([, c]) => c === it.list) && !sorted[it.id])
        const total = items.filter((it) => def.parts.some(([, c]) => c === it.list)).length
        lines.push(`## ${def.en} (${def.fa})`, '', `${total - missing.length} of ${total} matched.`, '')
        if (missing.length) {
            lines.push('| Source | Name | Own id |', '|---|---|---|')
            for (const it of missing) lines.push(`| ${it.source} | ${String(it.name).replace(/\|/g, '/')} | \`${it.id}\` |`)
            lines.push('')
        }
    }
    return {map: {v: ID_MAP_VERSION, built, items: sorted}, report: lines.join('\n') + '\n'}
}

async function main() {
    const env = {...process.env}
    for (const p of PROVIDERS) if (p.switchKey && p.catalogs) env[p.switchKey] = '1'
    const ctx = {env, http: createHttp(fetch), fetcher: fetch, providers: PROVIDERS, origin: ''}
    const maxPerList = Number(env.ID_MAP_MAX_PER_LIST) || 3000
    if (!env.TMDB_API_KEY) console.warn('No TMDB_API_KEY: matching through Cinemeta only (latin names, no Persian titles).')

    // A list from older, looser rules is rebuilt from scratch.
    const stored = readJson(MAP_FILE, {items: {}})
    const fresh = !(Number(stored.v) >= ID_MAP_VERSION)
    const previous = fresh ? {items: {}} : stored
    const tried = fresh ? {} : readJson(new URL('id-map/tried.json', root), {})
    const overrides = readJson(OVERRIDES_FILE, {})
    const items = await collectItems(env, ctx, maxPerList)
    const results = {...previous.items}
    const todo = items.filter((it) => !results[it.id] && !(it.id in overrides) && (env.ID_MAP_RETRY === '1' || !tried[it.id] || Date.now() - tried[it.id] > 7 * 86400_000))
    console.log(`${items.length} items, ${todo.length} to match`)
    let matched = 0
    let failed = 0
    await pool(todo, 4, async (item, i) => {
        const {names, year} = await moreNames(item, ctx)
        try {
            const hit = await matchTitle({type: item.type, names, year, hint: item.hint}, env, fetch, {strict: true})
            if (hit) { results[item.id] = [hit.imdbId, hit.tmdbId]; matched++ }
            else tried[item.id] = Date.now() // a real "no match": wait a week before asking again
        } catch {
            failed++ // lookup failed: try again next run
        }
        if ((i + 1) % 100 === 0) console.log(`  ${i + 1}/${todo.length}, ${matched} matched`)
    })
    const {map, report} = assemble(items, results, overrides, new Date().toISOString().slice(0, 10))
    fs.writeFileSync(MAP_FILE, JSON.stringify(map) + '\n')
    fs.writeFileSync(REPORT_FILE, report)
    fs.writeFileSync(new URL('id-map/tried.json', root), JSON.stringify(tried) + '\n')
    console.log(`done: ${matched} new matches, ${failed} lookups failed, ${Object.keys(map.items).length} items in the list`)
}

if (import.meta.url === `file://${process.argv[1]}`) await main()

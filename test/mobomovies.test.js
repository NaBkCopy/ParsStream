import test from 'node:test'
import assert from 'node:assert/strict'
import {
    clearMobomoviesCache, flattenFiles, isMobomoviesEnabled, isMobomoviesStream, mobomoviesAccounts,
    mobomoviesStreamsForTitle, pickFiles, toStream,
} from '../src/providers/mobomovies.js'
import {mergeTelegramStreams} from '../src/node/server.js'

const HOST = 'https://dl1.mobo.example'
const movieFiles = [
    {id: 1, season: null, episode: null, file_type: 'Dubbed', resolution: '1080p', codec: 'x264', encode: '8 Bit', quality: 'Web-Dl', size: '2.2 GB', size_in_bytes: 2_200_000_000, file_url: `${HOST}/v3/movies/2014/tt0816692/dubbed/Interstellar.2014.1080p.Dubbed(MoboMovies).mkv`},
    {id: 2, season: null, episode: null, file_type: 'Dubbed', resolution: '1080p', codec: 'x265', encode: '10 Bit', size: '1.5 GB', size_in_bytes: 1_500_000_000, file_url: `${HOST}/v3/movies/2014/tt0816692/dubbed/Interstellar.2014.1080p.x265.Dubbed(MoboMovies).mkv`},
    {id: 3, file_type: 'Dubbed', resolution: '720p', codec: 'x264', file_url: `${HOST}/a.720p.Dubbed.mkv`},
    {id: 4, file_type: 'SoftSub', resolution: '1080p', codec: 'x264', file_url: `${HOST}/a.1080p.SoftSub.mkv`},
    {id: 5, file_type: 'Dubbed', resolution: '1080p', codec: 'x264', file_url: `${HOST}/a.1080p.Dubbed.mp4`},
]
const seriesFiles = {
    1: {
        g1: {info: {file_type: 'Dubbed', resolution: '1080p', codec: 'x264', encode: '8 Bit', quality: 'Web-Dl'}, urls: [
            {id: 11, episode: 1, size: '1.1 GB', size_in_bytes: 1_184_186_568, file_url: `${HOST}/v3/tv-show/2022/tt16358384/Season-01/dubbed/Tulsa.King.S01E01.1080p.Dubbed(MoboMovies).mkv`},
            {id: 12, episode: 2, size: '1.0 GB', size_in_bytes: 1_000_000_000, file_url: `${HOST}/v3/tv-show/2022/tt16358384/Season-01/dubbed/Tulsa.King.S01E02.1080p.Dubbed(MoboMovies).mkv`},
        ]},
        g2: {info: {file_type: 'SoftSub', resolution: '1080p', codec: 'x264'}, urls: [
            {id: 13, episode: 1, file_url: `${HOST}/v2/series/2022/tt16358384/Season-01/softsub/Tulsa.King.S01.E01.1080p.mkv`},
        ]},
    },
    2: {g3: {info: {file_type: 'Dubbed', resolution: '1080p'}, urls: [{id: 21, episode: 1, file_url: `${HOST}/s02e01.Dubbed.mkv`}]}},
}

function fakeApi({filesStatus = {}} = {}) {
    const calls = []
    const fetcher = async (url, {headers}) => {
        calls.push({url, auth: headers.Authorization || null})
        const u = new URL(url)
        const body = (status, data) => ({status, json: async () => data})
        if (u.pathname.endsWith('/posts')) {
            const q = u.searchParams.get('q')
            if (/interstellar/i.test(q)) return body(200, {data: [{id: 900, imdb_id: 'tt0816692', post_type: 'movie', slug: 'interstellar'}, {id: 901, imdb_id: 'tt9999999', post_type: 'movie'}]})
            if (/tulsa/i.test(q)) return body(200, {data: [{id: 6359, imdb_id: 'tt16358384', post_type: 'tv_show', slug: 'tulsa-king'}]})
            return body(200, {data: []})
        }
        const m = u.pathname.match(/\/user\/posts\/(\d+)\/files$/)
        if (m) {
            const token = String(headers.Authorization || '').replace('Bearer ', '')
            const st = filesStatus[token] ?? 200
            if (st !== 200) return body(st, {message: 'no'})
            return body(200, {data: m[1] === '900' ? movieFiles : seriesFiles})
        }
        return body(404, null)
    }
    return {fetcher, calls}
}

test('MoboMovies needs the switch and at least one token; several accounts are allowed', () => {
    assert.equal(isMobomoviesEnabled({ENABLE_MOBOMOVIES: '1'}), false)
    assert.equal(isMobomoviesEnabled({MOBOMOVIES_TOKEN: 'a'}), false)
    assert.equal(isMobomoviesEnabled({ENABLE_MOBOMOVIES: '1', MOBOMOVIES_TOKEN: 'a'}), true)
    assert.deepEqual(mobomoviesAccounts({MOBOMOVIES_TOKEN: 'a, b', MOBOMOVIES_DEVICE_ID: 'd1'}), [{token: 'a', deviceId: 'd1'}, {token: 'b', deviceId: 'd1'}])
})

test('MoboMovies keeps only 1080p MKV dubbed files by default', () => {
    const picked = pickFiles(movieFiles)
    assert.deepEqual(picked.map((f) => f.id), [1, 2])
    assert.deepEqual(pickFiles(movieFiles, {}, {MOBOMOVIES_FILE_TYPES: 'Dubbed,SoftSub'}).map((f) => f.id), [1, 2, 4])
})

test('MoboMovies falls back to the best resolution when a type has no 1080p (Frozen 2013)', () => {
    const f = (id, type, res) => ({id, file_type: type, resolution: res, codec: 'x264', file_url: `${HOST}/f${id}.mkv`})
    const frozen = [f(1, 'SoftSub', '1080p'), f(2, 'SoftSub', '720p'), f(3, 'Dubbed', '720p'), f(4, 'Dubbed', '480p')]
    assert.deepEqual(pickFiles(frozen).map((x) => x.id), [3])
    assert.deepEqual(pickFiles(frozen, {}, {MOBOMOVIES_FILE_TYPES: 'Dubbed,SoftSub'}).map((x) => x.id), [3, 1])
    assert.deepEqual(pickFiles([f(1, 'SoftSub', '1080p')]), [])
})

test('MoboMovies flattens series groups into episodes', () => {
    const flat = flattenFiles(seriesFiles)
    assert.equal(flat.length, 4)
    assert.deepEqual(pickFiles(flat, {season: 1, episode: 1}).map((f) => f.id), [11])
    assert.deepEqual(pickFiles(flat, {season: 2, episode: 1}).map((f) => f.id), [21])
})

test('MoboMovies matches by IMDb id and returns direct links', async () => {
    clearMobomoviesCache()
    const {fetcher, calls} = fakeApi()
    const env = {ENABLE_MOBOMOVIES: '1', MOBOMOVIES_TOKEN: 'tok'}
    const streams = await mobomoviesStreamsForTitle({imdbId: 'tt0816692', title: 'Interstellar', type: 'movie'}, env, fetcher)
    assert.equal(streams.length, 2)
    assert.equal(streams[0].url, movieFiles[0].file_url)
    assert.match(streams[0].title, /دوبله فارسی/)
    assert.equal(streams[0].behaviorHints.videoSize, 2_200_000_000)
    assert.ok(streams.every(isMobomoviesStream))
    // Not flagged notWebReady: Nuvio's player then lists the MKV's own audio/subtitle tracks.
    assert.ok(streams.every((s) => !('notWebReady' in s.behaviorHints)))
    // Search goes without the token; only the file list uses it.
    assert.equal(calls.find((c) => c.url.includes('/posts?')).auth, null)
    assert.equal(calls.find((c) => c.url.includes('/files')).auth, 'Bearer tok')
    // Cached: a second call makes no new requests.
    const n = calls.length
    await mobomoviesStreamsForTitle({imdbId: 'tt0816692', title: 'Interstellar', type: 'movie'}, env, fetcher)
    assert.equal(calls.length, n)
    // Another IMDb id with the same name is not matched.
    assert.deepEqual(await mobomoviesStreamsForTitle({imdbId: 'tt0000001', title: 'Interstellar', type: 'movie'}, env, fetcher), [])
})

test('MoboMovies series episode and account fallback', async () => {
    clearMobomoviesCache()
    const {fetcher, calls} = fakeApi({filesStatus: {old: 401}})
    const env = {ENABLE_MOBOMOVIES: '1', MOBOMOVIES_TOKEN: 'old,new'}
    const streams = await mobomoviesStreamsForTitle({imdbId: 'tt16358384', title: 'Tulsa King', type: 'series', season: 1, episode: 2}, env, fetcher)
    assert.equal(streams.length, 1)
    assert.match(streams[0].url, /S01E02/)
    assert.deepEqual(calls.filter((c) => c.url.includes('/files')).map((c) => c.auth), ['Bearer old', 'Bearer new'])
})

test('Telegram streams are left out when MoboMovies has a working link', async () => {
    const mobo = {name: 'MoboMovies', url: `${HOST}/x.mkv`, behaviorHints: {bingeGroup: 'mobomovies-dubbed-1080p-x264'}}
    const other = {name: 'Other', url: 'https://other.example/a.mkv'}
    const tg = [{name: 'TG', url: 'https://me.example/tg/v/1'}]
    const resp = () => new Response(JSON.stringify({streams: [mobo, other]}), {status: 200, headers: {'content-type': 'application/json'}})
    const withMobo = await (await mergeTelegramStreams(resp(), Promise.resolve(tg))).json()
    assert.deepEqual(withMobo.streams.map((s) => s.name), ['MoboMovies', 'Other'])
    const off = await (await mergeTelegramStreams(resp(), Promise.resolve(tg), {moboReplacesTelegram: false})).json()
    assert.deepEqual(off.streams.map((s) => s.name), ['TG', 'MoboMovies', 'Other'])
    const noMobo = new Response(JSON.stringify({streams: [other]}), {status: 200})
    const fallback = await (await mergeTelegramStreams(noMobo, Promise.resolve(tg))).json()
    assert.deepEqual(fallback.streams.map((s) => s.name), ['TG', 'Other'])
})

test('A working MoboMovies link means the Telegram lookup is not waited for', async () => {
    const mobo = {name: 'MoboMovies', url: `${HOST}/x.mkv`, behaviorHints: {bingeGroup: 'mobomovies-dubbed-1080p-x264'}}
    const resp = new Response(JSON.stringify({streams: [mobo]}), {status: 200})
    const never = new Promise(() => {})
    const started = Date.now()
    const out = await (await mergeTelegramStreams(resp, never)).json()
    assert.ok(Date.now() - started < 1000)
    assert.deepEqual(out.streams.map((s) => s.name), ['MoboMovies'])
})

test('MoboMovies header reads get their own longer wait', async () => {
    const mobo = {name: 'MoboMovies', url: `${HOST}/x.mkv`, behaviorHints: {bingeGroup: 'mobomovies-dubbed-1080p-x264'}}
    const other = {name: 'Other', url: 'https://other.example/a.mkv'}
    const budgets = []
    const probe = {enrich: async (list, {budgetMs}) => { budgets.push([list.map((s) => s.name).join(','), budgetMs]); return list }}
    const resp = new Response(JSON.stringify({streams: [mobo, other]}), {status: 200})
    await mergeTelegramStreams(resp, Promise.resolve([]), {probe, probeWaitMs: 1500, moboProbeWaitMs: 5000})
    const moboOnly = budgets.find(([names, ms]) => names === 'MoboMovies' && ms > 4000)
    assert.ok(moboOnly, JSON.stringify(budgets))
})

test('MoboMovies encodes spaces in file names, and leaves encoded links alone', () => {
    const f = (name) => toStream({file_type: 'Dubbed', resolution: '1080p', codec: 'x264', file_url: `${HOST}/dubbed/${name}`})
    const s = f('We.Die.Young.1080p.DUBLE (1)(MoboMovies).mkv')
    assert.equal(s.url, `${HOST}/dubbed/We.Die.Young.1080p.DUBLE%20(1)(MoboMovies).mkv`)
    assert.equal(s.behaviorHints.filename, 'We.Die.Young.1080p.DUBLE (1)(MoboMovies).mkv')
    assert.equal(f('A%20B.mkv').url, `${HOST}/dubbed/A%20B.mkv`)
})

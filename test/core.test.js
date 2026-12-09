import assert from 'node:assert/strict'
import test from 'node:test'

import {createAddon, parseAddonPath} from '../src/core/addon.js'
import {decodeConfig, encodeConfig, settingsFor} from '../src/core/config.js'
import {describeTitle, clearTitleCache, parseVideoId} from '../src/core/lookup.js'
import {sortStreams, dedupeStreams} from '../src/core/streams.js'
import {buildStreamTitle, qualityOf, tidyStream} from '../src/core/format.js'
import {createCache} from '../src/core/cache.js'
import {createRateLimiter} from '../src/core/rate-limit.js'
import {PROVIDERS, describeSources} from '../src/providers/index.js'
import {fromBase64Url, toBase64Url} from '../src/core/util.js'

const fakeProvider = (id, streams, extra = {}) => ({
    id, name: id, kinds: ['movie', 'series'], fields: [], switchKey: `ENABLE_${id.toUpperCase()}`,
    available: () => true,
    enabled: (env) => env[`ENABLE_${id.toUpperCase()}`] === '1',
    streams: async () => streams,
    ...extra,
})

const cinemeta = (calls = []) => async (url) => {
    calls.push(String(url))
    if (String(url).includes('cinemeta')) return Response.json({meta: {name: 'Breaking Bad', year: '2008–2013'}})
    return new Response('no', {status: 404})
}

test('base64url round-trips Persian text', () => {
    const text = 'دوبله فارسی ✦ ParsStream'
    assert.equal(fromBase64Url(toBase64Url(text)), text)
})

test('config links: encode, decode, reject junk', () => {
    const link = encodeConfig({s: ['mobomovies'], l: 'en', v: {mobomovies: {token: 'abc'}}})
    assert.match(link, /^p1[A-Za-z0-9_-]+$/)
    assert.deepEqual(decodeConfig(link), {sources: ['mobomovies'], lang: 'en', vip: {mobomovies: {token: 'abc'}}})
    assert.equal(decodeConfig('p1!!!'), null)
    assert.equal(decodeConfig('manifest.json'), null)
    assert.equal(decodeConfig('p1' + toBase64Url('[1,2]')), null)
})

test('a config narrows the sources and brings its own VIP login', () => {
    const env = {ENABLE_MOBOMOVIES: '1', MOBOMOVIES_TOKEN: 'server', ENABLE_FILM2MOVIE: '1'}
    const mine = settingsFor(env, PROVIDERS, decodeConfig(encodeConfig({s: ['mobomovies'], v: {mobomovies: {token: 'mine'}}})))
    assert.equal(mine.MOBOMOVIES_TOKEN, 'mine')
    assert.equal(mine.ENABLE_FILM2MOVIE, '0')
    // No own token: the server's is not shared unless its owner allows it.
    const none = settingsFor(env, PROVIDERS, decodeConfig(encodeConfig({s: ['mobomovies']})))
    assert.equal(none.MOBOMOVIES_TOKEN, undefined)
    const shared = settingsFor({...env, SHARE_SERVER_LOGINS: '1'}, PROVIDERS, decodeConfig(encodeConfig({s: ['mobomovies']})))
    assert.equal(shared.MOBOMOVIES_TOKEN, 'server')
    // SOURCES on the server wins over the config.
    const limited = settingsFor({...env, SOURCES: 'film2movie'}, PROVIDERS, decodeConfig(encodeConfig({s: ['mobomovies', 'film2movie']})))
    assert.equal(limited.ENABLE_MOBOMOVIES, '0')
    assert.equal(limited.ENABLE_FILM2MOVIE, '1')
    // No config: server settings untouched.
    assert.deepEqual(settingsFor(env, PROVIDERS, null), env)
})

test('addon paths', () => {
    assert.deepEqual(parseAddonPath('/manifest.json'), {config: null, resource: 'manifest'})
    assert.deepEqual(parseAddonPath('/p1abc/stream/series/tt0903747%3A1%3A2.json'), {config: 'p1abc', resource: 'stream', type: 'series', id: 'tt0903747:1:2', extra: {}})
    assert.deepEqual(parseAddonPath('/catalog/movie/x/search=tom%20%26%20jerry&skip=50.json').extra, {search: 'tom & jerry', skip: '50'})
    assert.equal(parseAddonPath('/evil/stream/movie/tt1.json'), null)
    assert.deepEqual(parseVideoId('tmdb:1396:2:3'), {imdbId: null, tmdbId: '1396', season: 2, episode: 3})
    assert.equal(parseVideoId('kitsu:1'), null)
})

test('title lookup: Cinemeta without a key, TMDB adds the Persian name', async () => {
    clearTitleCache()
    const plain = await describeTitle('series', 'tt0903747:1:2', {}, cinemeta())
    assert.deepEqual(plain, {type: 'series', imdbId: 'tt0903747', tmdbId: null, title: 'Breaking Bad', titleFa: null, originalTitle: null, year: 2008, season: 1, episode: 2})
    const withKey = await describeTitle('series', 'tt0903747:1:2', {TMDB_API_KEY: 'k'}, async (url) => {
        const u = String(url)
        if (u.includes('cinemeta')) return Response.json({meta: {name: 'Breaking Bad', year: '2008'}})
        if (u.includes('/find/')) return Response.json({tv_results: [{id: 1396}]})
        if (u.includes('language=fa-IR')) return Response.json({name: 'برکینگ بد'})
        return Response.json({name: 'Breaking Bad', original_name: 'Breaking Bad', first_air_date: '2008-01-20', external_ids: {imdb_id: 'tt0903747'}})
    })
    assert.equal(withKey.titleFa, 'برکینگ بد')
    assert.equal(withKey.tmdbId, '1396')
})

test('streams: dub first, then quality, duplicates dropped', () => {
    const list = sortStreams(dedupeStreams([
        {url: 'a', title: 'SoftSub 1080p'},
        {url: 'b', title: 'دوبله فارسی 720p'},
        {url: 'c', title: 'Dubbed 2160p'},
        {url: 'c', title: 'again'},
        {url: 'd', title: 'unknown 1080p'},
    ]))
    assert.deepEqual(list.map((s) => s.url), ['c', 'b', 'a', 'd'])
})

test('formatting', () => {
    assert.equal(qualityOf('Movie.2020.4K.mkv'), '2160p')
    assert.equal(tidyStream({url: 'x/a.1080p.mkv', title: 'line'}, {name: 'Film2Movie'}).name, 'ParsStream\nFull HD')
    const t = buildStreamTitle({source: 'Telegram · Mobo', quality: '1080p', size: '2 GB', audioType: 'dubbed', texts: ['Mobo a.mkv دوبله']})
    assert.equal(t, '🎞️ 1080p Full HD\n💾 2 GB\n🎧 Telegram · Mobo · Persian Dub')
})

test('cache merges parallel loads and honours ttl', async () => {
    let now = 0
    const cache = createCache({now: () => now})
    let loads = 0
    const load = async () => { loads++; return 'v' }
    await Promise.all([cache.remember('k', 1000, load), cache.remember('k', 1000, load)])
    assert.equal(loads, 1)
    now = 2000
    await cache.remember('k', 1000, load)
    assert.equal(loads, 2)
})

test('rate limiter', () => {
    let now = 0
    const rl = createRateLimiter({perMinute: 2, now: () => now})
    assert.equal(rl.hit('a').ok, true)
    assert.equal(rl.hit('a').ok, true)
    assert.equal(rl.hit('a').ok, false)
    assert.equal(rl.hit('b').ok, true)
    now = 60_000
    assert.equal(rl.hit('a').ok, true)
})

test('addon: manifest, streams from sources, personal config, errors', async () => {
    clearTitleCache()
    const providers = [
        fakeProvider('alpha', [{url: 'https://cdn/a.720p.mkv', title: 'Alpha · دوبله فارسی'}]),
        fakeProvider('beta', [{url: 'https://cdn/b.1080p.mkv', title: 'Beta · زیرنویس'}]),
        fakeProvider('slow', [{url: 'https://cdn/slow.mkv'}], {streams: () => new Promise(() => {})}),
    ]
    const addon = createAddon({env: {ENABLE_ALPHA: '1', ENABLE_BETA: '1', ENABLE_SLOW: '1', SOURCE_TIMEOUT_MS: '200', RATE_LIMIT_PER_MIN: '0'}, providers, fetcher: cinemeta()})
    const get = async (path) => addon.handle(new Request(`https://ps.test${path}`))

    const manifest = await (await get('/manifest.json')).json()
    assert.equal(manifest.id, 'community.parsstream')
    assert.deepEqual(manifest.resources[0].idPrefixes, ['tt', 'tmdb:'])

    const res = await get('/stream/series/tt0903747:1:2.json')
    assert.equal(res.headers.get('access-control-allow-origin'), '*')
    const {streams} = await res.json()
    assert.deepEqual(streams.map((s) => s.url), ['https://cdn/a.720p.mkv', 'https://cdn/b.1080p.mkv'])
    assert.equal(streams[0].name, 'ParsStream\nHD')
    assert.equal(streams[0].description, streams[0].title)

    const cfg = encodeConfig({s: ['beta']})
    const mine = await (await get(`/${cfg}/stream/series/tt0903747:1:2.json`)).json()
    assert.deepEqual(mine.streams.map((s) => s.url), ['https://cdn/b.1080p.mkv'])
    assert.match((await (await get(`/${cfg}/manifest.json`)).json()).name, /ParsStream/)

    assert.equal((await get('/p1@@/manifest.json')).status, 404)
    assert.equal((await get('/p1aaaa/manifest.json')).status, 400)
    assert.deepEqual(await (await get('/stream/series/tt0903747.json')).json(), {streams: []})
    const sources = await (await get('/sources.json')).json()
    assert.deepEqual(sources.sources.map((s) => s.id), ['alpha', 'beta', 'slow'])
})

test('addon: rate limit answers 429', async () => {
    const addon = createAddon({env: {RATE_LIMIT_PER_MIN: '1'}, providers: [], fetcher: cinemeta()})
    const get = () => addon.handle(new Request('https://ps.test/stream/movie/tt1.json', {headers: {'cf-connecting-ip': '1.2.3.4'}}))
    assert.equal((await get()).status, 200)
    const second = await get()
    assert.equal(second.status, 429)
    assert.ok(Number(second.headers.get('retry-after')) > 0)
})

test('addon: catalogs and meta of sources with their own ids', async () => {
    const own = fakeProvider('own', [], {
        idPrefixes: ['own:'],
        catalogs: () => [{id: 'own_movies', type: 'movie', name: 'Own'}],
        catalog: async (type, id, extra) => ({metas: [{id: 'own:1', type, name: extra.search || 'all'}]}),
        meta: async (type, id) => ({meta: {id, type, name: 'One'}}),
        ownStreams: async () => [{url: 'https://cdn/own.mp4', title: 'Own'}],
    })
    const addon = createAddon({env: {ENABLE_OWN: '1', RATE_LIMIT_PER_MIN: '0', SEPARATE_CATALOGS: '1', ID_MAP_URL: 'off'}, providers: [own], fetcher: cinemeta()})
    const get = async (path) => (await addon.handle(new Request(`https://ps.test${path}`))).json()
    const manifest = await get('/manifest.json')
    assert.deepEqual(manifest.catalogs.map((c) => c.id), ['own_movies'])
    assert.deepEqual((await get('/catalog/movie/own_movies/search=abc.json')).metas[0].name, 'abc')
    assert.equal((await get('/meta/movie/own:1.json')).meta.name, 'One')
    assert.equal((await get('/stream/movie/own:1.json')).streams[0].url, 'https://cdn/own.mp4')
})

test('every source is described for the website, with no secrets', () => {
    const list = describeSources()
    assert.ok(list.find((s) => s.id === 'mobomovies').vip)
    assert.equal(list.find((s) => s.id === 'mobomovies').fields[0].secret, true)
    assert.ok(!JSON.stringify(list).includes('MOBOMOVIES_TOKEN'))
})

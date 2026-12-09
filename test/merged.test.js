import assert from 'node:assert/strict'
import test from 'node:test'

import {createAddon} from '../src/core/addon.js'
import {titleNorm, pickCandidate, matchTitle} from '../src/core/title-match.js'
import {setIdMap, resetIdMap, ownIdsFor, stremioIdOf, indexIdMap} from '../src/core/id-map.js'
import {clearMergedCache} from '../src/core/merged.js'
import {clearTitleCache} from '../src/core/lookup.js'

test('title cleanup ignores dub words, years, marks and spacing', () => {
    assert.equal(titleNorm('سریال شهرزاد دوبله فارسی'), titleNorm('شهرزاد'))
    assert.equal(titleNorm('Aftab-Parast (2022)'), titleNorm('aftab parast'))
    assert.equal(titleNorm('علي و كتاب'), titleNorm('علی و کتاب'))
    assert.equal(titleNorm('Frozen II - Persian Dubbed'), titleNorm('Frozen II'))
})

test('a match must be the only candidate with the same name (and a fitting year)', () => {
    const a = {id: 'a', titles: ['Shahrzad', 'شهرزاد'], year: 2015, persian: true}
    const b = {id: 'b', titles: ['Shahrzad'], year: 1990, persian: false}
    const c = {id: 'c', titles: ['Shahrzad Returns'], year: 2015, persian: true}
    // two with the same name, the hint decides
    assert.equal(pickCandidate({names: ['Shahrzad'], hint: 'iranian'}, [a, b, c]).id, 'a')
    // an Iranian row never takes a foreign title, a dubbed row never a Persian one
    assert.equal(pickCandidate({names: ['Shahrzad'], year: 1990, hint: 'iranian'}, [a, b]), null)
    assert.equal(pickCandidate({names: ['Shahrzad'], hint: 'foreign'}, [a, b]).id, 'b')
    // two with the same name, no hint and no year: no match rather than a guess
    assert.equal(pickCandidate({names: ['Shahrzad']}, [a, b]), null)
    // the year decides
    assert.equal(pickCandidate({names: ['Shahrzad'], year: 1991}, [a, b]).id, 'b')
    // a year that fits nobody
    assert.equal(pickCandidate({names: ['Shahrzad'], year: 2005}, [a, b]), null)
    // Persian name against the Persian title
    assert.equal(pickCandidate({names: ['سریال شهرزاد']}, [a, c]).id, 'a')
    // partial names never match
    assert.equal(pickCandidate({names: ['Shahr']}, [a, b, c]), null)
})

const tmdbFake = (calls) => async (url) => {
    const u = String(url)
    calls.push(u)
    if (u.includes('/search/tv')) {
        return Response.json({results: [
            {id: 65942, name: u.includes('fa-IR') ? 'شهرزاد' : 'Shahrzad', original_name: 'شهرزاد', first_air_date: '2015-10-10', original_language: 'fa'},
            {id: 1, name: 'Shahrzad Stories', original_name: 'Shahrzad Stories', first_air_date: '2001-01-01', original_language: 'en'},
        ]})
    }
    if (u.includes('/tv/65942/external_ids')) return Response.json({imdb_id: 'tt5191018'})
    return new Response('no', {status: 404})
}

test('matchTitle: TMDB by Persian name, then the IMDb id', async () => {
    const calls = []
    const hit = await matchTitle({type: 'series', names: ['سریال شهرزاد'], hint: 'iranian'}, {TMDB_API_KEY: 'k'}, tmdbFake(calls))
    assert.deepEqual(hit, {imdbId: 'tt5191018', tmdbId: '65942', via: 'tmdb'})
    assert.match(calls[0], /language=fa-IR/)
})

test('matchTitle: an Iranian row never takes a foreign show with the same English name', async () => {
    const fetcher = async (url) => {
        const u = String(url)
        if (u.includes('/search/tv')) return Response.json({results: [{id: 7, name: 'Black Rabbit', original_name: 'Black Rabbit', first_air_date: '2025-09-18', original_language: 'en'}]})
        if (u.includes('cinemeta')) return Response.json({metas: [{imdb_id: 'tt23055142', name: 'Black Rabbit', releaseInfo: '2025'}]})
        return new Response('no', {status: 404})
    }
    assert.equal(await matchTitle({type: 'series', names: ['Black Rabbit'], hint: 'iranian'}, {TMDB_API_KEY: 'k'}, fetcher), null)
    assert.equal(await matchTitle({type: 'series', names: ['Black Rabbit'], hint: 'iranian'}, {}, fetcher), null)
    assert.equal((await matchTitle({type: 'series', names: ['Black Rabbit'], hint: 'foreign'}, {}, fetcher)).imdbId, 'tt23055142')
})

test('matchTitle: Cinemeta when there is no TMDB key, latin names only', async () => {
    const fetcher = async (url) => String(url).includes('cinemeta')
        ? Response.json({metas: [{imdb_id: 'tt0111161', name: 'The Shawshank Redemption', releaseInfo: '1994'}]})
        : new Response('no', {status: 404})
    assert.equal((await matchTitle({type: 'movie', names: ['The Shawshank Redemption']}, {}, fetcher)).imdbId, 'tt0111161')
    assert.equal(await matchTitle({type: 'movie', names: ['رستگاری در شاوشنک']}, {}, fetcher), null)
})

test('id list: own ids to real ids and back', () => {
    setIdMap({v: 2, items: {'a:1': ['tt1', '10'], 'b:x': [null, '10'], 'c:z': [null, null]}})
    assert.equal(stremioIdOf('a:1'), 'tt1')
    assert.equal(stremioIdOf('b:x'), 'tmdb:10')
    assert.equal(stremioIdOf('c:z'), 'c:z')
    assert.deepEqual(ownIdsFor({imdbId: 'tt1', tmdbId: '10'}).sort(), ['a:1', 'b:x'])
    assert.equal(indexIdMap({v: 2, items: {'c:z': [null, null]}}).items.size, 0)
    // lists from the first, looser rules are ignored
    assert.equal(indexIdMap({v: 1, items: {'a:1': ['tt1', null]}}).items.size, 0)
    resetIdMap()
})

const cinemeta = async (url) => {
    const u = String(url)
    if (u.includes('v3-cinemeta.strem.io/meta/series/tt5191018')) return Response.json({meta: {name: 'Shahrzad', year: '2015'}})
    if (u.includes('v3-cinemeta.strem.io/catalog')) return Response.json({metas: []})
    return new Response('no', {status: 404})
}

function catalogSource(id, items, {episodes = {}, streams = {}} = {}) {
    return {
        id, name: id, kinds: ['movie', 'series'], fields: [], idPrefixes: [`${id}:`],
        available: () => true,
        enabled: () => true,
        catalogs: () => items.map((x) => ({id: x.catalog, type: x.type, name: x.catalog})),
        catalog: async (type, catalogId, extra) => ({metas: Number(extra.skip) > 0 ? [] : items.filter((x) => x.catalog === catalogId).map(({catalog, ...m}) => m)}),
        meta: async (type, ownId) => ({meta: {id: ownId, type, name: ownId, videos: episodes[ownId] || []}}),
        ownStreams: async (type, ownId) => (streams[ownId] || []).map((url) => ({url, title: id})),
    }
}

test('merged catalogs: one row per kind, real ids, one entry per title', async () => {
    resetIdMap(); clearMergedCache(); clearTitleCache()
    setIdMap({v: 2, items: {'namakade:s1': ['tt5191018', '65942'], 'persianhive:series:shahrzad': ['tt5191018', '65942']}})
    const namakade = catalogSource('namakade', [
        {catalog: 'namakade_series', type: 'series', id: 'namakade:s1', name: 'Shahrzad', poster: 'https://nk/p.jpg'},
        {catalog: 'namakade_series', type: 'series', id: 'namakade:s2', name: 'Unknown Show'},
    ], {
        episodes: {'namakade:s1': [{id: 'namakade:e1', season: 1, episode: 2}]},
        streams: {'namakade:e1': ['https://nk/s01e02.mp4']},
    })
    const persianhive = catalogSource('persianhive', [
        {catalog: 'persianhive_series', type: 'series', id: 'persianhive:series:shahrzad', name: 'Shahrzad'},
    ], {
        episodes: {'persianhive:series:shahrzad': [{id: 'persianhive:series:shahrzad:2', season: 1, episode: 2}]},
        streams: {'persianhive:series:shahrzad:2': ['https://ph/e2.m3u8']},
    })
    const addon = createAddon({env: {RATE_LIMIT_PER_MIN: '0', ID_MAP_URL: 'off'}, providers: [namakade, persianhive], fetcher: cinemeta})
    const get = async (path) => (await addon.handle(new Request(`https://ps.test${path}`))).json()

    const manifest = await get('/manifest.json')
    assert.deepEqual(manifest.catalogs.map((c) => c.id), ['parsstream_iran_series'])

    const {metas} = await get('/catalog/series/parsstream_iran_series.json')
    assert.deepEqual(metas.map((m) => m.id), ['tt5191018', 'namakade:s2'])
    assert.equal(metas[0].poster, 'https://nk/p.jpg')

    // The normal IMDb episode page gets both sources' files.
    const {streams} = await get('/stream/series/tt5191018:1:2.json')
    assert.deepEqual(streams.map((s) => s.url).sort(), ['https://nk/s01e02.mp4', 'https://ph/e2.m3u8'])
    // An episode a source does not have adds nothing.
    assert.deepEqual((await get('/stream/series/tt5191018:1:9.json')).streams, [])
    resetIdMap()
})

test('merged catalogs: new items are matched live, a few per page', async () => {
    resetIdMap(); clearMergedCache(); clearTitleCache()
    const calls = []
    const src = catalogSource('farsiplex', [
        {catalog: 'farsiplex_series', type: 'series', id: 'farsiplex:s:shahrzad', name: 'شهرزاد'},
    ])
    const addon = createAddon({env: {RATE_LIMIT_PER_MIN: '0', ID_MAP_URL: 'off', TMDB_API_KEY: 'k'}, providers: [src], fetcher: tmdbFake(calls)})
    const res = await (await addon.handle(new Request('https://ps.test/catalog/series/parsstream_iran_series.json'))).json()
    assert.equal(res.metas[0].id, 'tt5191018')
    assert.equal(calls.filter((u) => u.includes('/search/')).length, 1)
    resetIdMap()
})

test('id list build: overrides win, null removes, report lists the rest', async () => {
    const {assemble, parseOverride} = await import('../scripts/build-id-map.js')
    assert.deepEqual(parseOverride('tt123456'), ['tt123456', null])
    assert.deepEqual(parseOverride('tmdb:42'), [null, '42'])
    assert.deepEqual(parseOverride(null), [null, null])
    const items = [
        {id: 'namakade:a', name: 'A', source: 'namakade', list: 'namakade_series'},
        {id: 'namakade:b', name: 'B', source: 'namakade', list: 'namakade_series'},
        {id: 'farsiplex:s:c', name: 'C', source: 'farsiplex', list: 'farsiplex_series'},
    ]
    const {map, report} = assemble(items, {'namakade:a': ['tt1', '1'], 'namakade:b': ['tt2', null]}, {'_help': 'x', 'namakade:b': null, 'farsiplex:s:c': 'tmdb:9'}, '2026-12-09')
    assert.deepEqual(map.items, {'farsiplex:s:c': [null, '9'], 'namakade:a': ['tt1', '1']})
    assert.match(report, /2 of 3 matched/)
    assert.match(report, /`namakade:b`/)
})

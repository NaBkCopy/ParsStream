import test from 'node:test'
import assert from 'node:assert/strict'
import {namakadeStreamsForTitle, parseEpisodeItems} from '../src/providers/namakade-match.js'

const res = (body) => ({data: body, status: 200, headers: {}})
const ep = (href, thumb) => `<li><div class="divBorder4"><a href="${href}" target="_parent"><img src="https://media.negahestan.com/ipnx/media/series/episodes/thumbs/${thumb}" alt=""></a></div></li>`

test('parseEpisodeItems reads English name, season and episode from thumbnails', () => {
    const items = parseEpisodeItems(ep('/series/paadeshahe-tulsa/episodes/paadeshahe-tulsa26', 'Tulsa_King_S4_E01_thumb.jpg') + ep('/series/paadeshahe-tulsa/episodes/x', 'Tulsa_King_S01_e02_thumb.jpg'))
    assert.deepEqual(items.map((i) => [i.englishName, i.season, i.episode]), [['Tulsa King', 4, 1], ['Tulsa King', 1, 2]])
})

test('Tulsa King S01E02 found on Namakade "Paadeshahe Tulsa" via the season request', async () => {
    const calls = []
    const http = {
        get: async (url) => {
            calls.push(['GET', url])
            if (url.includes('livesearch')) {
                return res(url.includes('searchField=tulsa') && !url.includes('king')
                    ? '<div class="SearchTitr">TV SERIES</div><div class="searchResultHold"><a href="https://namakade.com:443/series/paadeshahe-tulsa"><div class="searchTxtHold">Paadeshahe Tulsa</div></a></div>'
                    : '')
            }
            if (url.endsWith('/series/paadeshahe-tulsa')) {
                return res('<a href="javascript:void(0)" pagename="series" seasonno="1" seriesid="abc" class="displayseason">1</a>' + ep('/series/paadeshahe-tulsa/episodes/paadeshahe-tulsa26', 'Tulsa_King_S4_E01_thumb.jpg'))
            }
            if (url.includes('/episodes/paadeshahe-tulsa-2')) return res('<source src="https://media.negahestan.com/ipnx/media/series/episodes/Tulsa_King_S01_E02.mp4" type="video/mp4">')
            return res('')
        },
        post: async (url) => {
            calls.push(['POST', url])
            return res(ep('/series/paadeshahe-tulsa/episodes/paadeshahe-tulsa-2', 'Tulsa_King_S01_e02_thumb.jpg'))
        },
    }
    const streams = await namakadeStreamsForTitle('Tulsa King', 'series', 1, 2, {ENABLE_NAMAKADE: '1'}, http)
    assert.equal(streams.length, 1)
    assert.match(streams[0].url, /Tulsa_King_S01_E02\.mp4$/)
    assert.ok(calls.some(([m, u]) => m === 'POST' && u.endsWith('/views/season/1/series/abc')))
})

test('Namakade movie confirmed by its MP4 file name, not fuzzy names', async () => {
    const http = {get: async (url) => {
        if (url.includes('livesearch')) return res('<div class="searchResultHold"><a href="https://namakade.com:443/best-1-movies/drama/dear-you"><div class="searchTxtHold">Azizam</div></a></div>')
        return res('<source src="https://media.negahestan.com/ipnx/media/movies/Dear_You.mp4" type="video/mp4">')
    }}
    const streams = await namakadeStreamsForTitle('Dear You', 'movie', null, null, {ENABLE_NAMAKADE: '1'}, http)
    assert.equal(streams.length, 1)
    assert.deepEqual(await namakadeStreamsForTitle('Dear Them', 'movie', null, null, {ENABLE_NAMAKADE: '1'}, http), [])
    assert.deepEqual(await namakadeStreamsForTitle('Dear You', 'movie', null, null, {}, http), [])
})

test('Namakade search results with the picture link first (2026 markup)', async () => {
    const {parseSearchResults} = await import('../src/providers/namakade.js')
    const html = '<div class="SearchTitr">TV SERIES</div><div class="searchResultHold"><div class="searchPicHold"><a href="https://namakade.com:443/series/breaking-bad"><img src="x.jpg"></a></div> <div class="searchTxtHold">Breaking Bad</div></div>'
        + '<div class="searchResultHold"><a href="/best-1-movies/drama/dear-you"><div class="searchTxtHold">Azizam</div></a></div>'
    assert.deepEqual(parseSearchResults(html), [
        {path: '/series/breaking-bad', name: 'Breaking Bad', type: 'series'},
        {path: '/best-1-movies/drama/dear-you', name: 'Azizam', type: 'movie'},
    ])
})

test('Namakade catalogs: list cards, season episodes, own streams through the passthrough', async () => {
    const {parseListCards, parseEpisodeLinks, namakadeCatalog, namakadeMeta, namakadeOwnStreams} = await import('../src/providers/namakade-catalog.js')
    const list = '<a href="https://namakade.com:443/series/shahrzad"><img src="/img/shahrzad.jpg" alt="Shahrzad"></a><a href="/series/shahrzad/episodes/x">ep</a><a href="/series/gando"><div>Gando</div></a>'
    assert.deepEqual(parseListCards(list, /\/series\/[^"'?#]+/, 'https://namakade.com').map((c) => [c.path, c.name, c.poster]), [
        ['/series/shahrzad', 'Shahrzad', 'https://namakade.com/img/shahrzad.jpg'], ['/series/gando', 'Gando', null]])
    const eps = parseEpisodeLinks('<a href="/series/s/episodes/a"><img src="https://m/S_S02_E05_thumb.jpg"></a><a href="/series/s/episodes/b"><img src="https://m/x.jpg"></a>', 3)
    assert.deepEqual(eps.map((e) => [e.season, e.episode]), [[2, 5], [3, 1]])

    const http = {
        get: async (url) => ({data: url.endsWith('/best-serial') ? list
            : url.endsWith('/series/shahrzad') ? '<meta property="og:title" content="Shahrzad - Namakade"><a seasonno="1" seriesid="A">1</a><a seasonno="2" seriesid="A">2</a>'
            : url.includes('/episodes/') ? '<source src="https://media.negahestan.com/ipnx/media/series/episodes/Shahrzad_S02_E01.mp4">' : ''}),
        post: async (url) => ({data: url.includes('/season/2/') ? '<a href="/series/shahrzad/episodes/s2e1"><img src="https://m/Shahrzad_S02_E01_thumb.jpg"></a>' : '<a href="/series/shahrzad/episodes/s1e1"><img src="https://m/Shahrzad_S01_E01_thumb.jpg"></a>'}),
    }
    const ctx = {env: {ENABLE_NAMAKADE: '1'}, http, origin: 'https://ps.test'}
    const {metas} = await namakadeCatalog('series', 'namakade_series', {}, ctx)
    assert.equal(metas.length, 2)
    const {meta} = await namakadeMeta('series', metas[0].id, ctx)
    assert.equal(meta.name, 'Shahrzad')
    assert.deepEqual(meta.videos.map((v) => `${v.season}x${v.episode}`), ['1x1', '2x1'])
    const streams = await namakadeOwnStreams('series', meta.videos[1].id, ctx)
    assert.match(streams[0].url, /^https:\/\/ps\.test\/nk\//)
})

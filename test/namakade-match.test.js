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

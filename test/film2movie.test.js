import test from 'node:test'
import assert from 'node:assert/strict'
import {pickDubLinks, extractMediaLinks, film2movieMediaUrl, rankPosts, film2movieStreamsForTitle} from '../src/providers/film2movie.js'

const page = `<a href="https://www.imdb.com/title/tt0816692">IMDb</a>
<a href="https://cdn.ftk.pw/dl13/user/shahab/film/Interstellar.2014.720p.BluRay.Farsi.Dubbed.Film2Movie_WS.mkv">a</a>
<a href="https://cdn.ftk.pw/dl13/user/shahab/film/Interstellar.2014.1080p.BluRay.Farsi.Dubbed.Film2Movie_WS.mkv">b</a>
<a href="https://film2movie.upera.tv/2767491-11-1080.mp4?ref=lKB6">c</a>
<a href="https://dl.ftk.pw/film/Interstellar.2014.1080p.BluRay.Film2Movie_ORG.mkv">d</a>`

test('Film2Movie link helpers', () => {
    const links = extractMediaLinks(page)
    assert.equal(links.length, 4)
    assert.deepEqual(pickDubLinks(links).map((u) => u.split('/').pop()), ['Interstellar.2014.1080p.BluRay.Farsi.Dubbed.Film2Movie_WS.mkv', 'Interstellar.2014.720p.BluRay.Farsi.Dubbed.Film2Movie_WS.mkv'])
    const eps = ['https://cdn.ftk.pw/dl18/user/sd/Serial/Dub/A/S01/A.S01.E01.1080p.Farsi.Dubbed.Film2Movie.mp4?type=dl', 'https://cdn.ftk.pw/dl18/user/sd/Serial/Dub/A/S01/A.S01.E10.1080p.Farsi.Dubbed.Film2Movie.mp4?type=dl']
    assert.deepEqual(pickDubLinks(eps, 1, 1), [eps[0]])
    assert.equal(film2movieMediaUrl(eps[0], {}), eps[0].replace('https://', 'http://'))
    assert.equal(film2movieMediaUrl(eps[0], {FILM2MOVIE_MEDIA: 'relay', FILM2MOVIE_RELAY_URL: 'https://r.example/api/f2mstream'}), `https://r.example/api/f2mstream?u=${encodeURIComponent(eps[0])}`)
    assert.equal(film2movieMediaUrl('https://other.example/a.mp4', {}), 'https://other.example/a.mp4')
    const ranked = rankPosts([{link: 'n', title: {rendered: 'نولان می‌گوید Interstellar'}}, {link: 's', title: {rendered: 'دانلود سریال Interstellar Ella'}}, {link: 'm', title: {rendered: 'دانلود فیلم Interstellar 2014'}}], 'Interstellar', 'movie', 2014)
    assert.deepEqual(ranked.map((p) => p.link), ['m'])
})

test('Film2Movie checks the IMDb id before listing dubs', async () => {
    const http = {get: async (url) => {
        if (url.includes('/wp-json/')) return {data: [{link: 'https://www.film2movie.asia/76608/x/', title: {rendered: 'دانلود فیلم Interstellar 2014'}}]}
        return {data: page}
    }}
    const env = {ENABLE_FILM2MOVIE: '1'}
    const ok = await film2movieStreamsForTitle({imdbId: 'tt0816692', title: 'Interstellar', year: 2014, type: 'movie'}, env, http)
    assert.equal(ok.length, 2)
    assert.match(ok[0].url, /^http:\/\/cdn\.ftk\.pw\/.*1080p/)
    const wrong = await film2movieStreamsForTitle({imdbId: 'tt9999999', title: 'Interstellar', type: 'movie'}, env, http)
    assert.equal(wrong.length, 0)
})

test('Film2Movie stream relay only accepts ftk.pw download hosts', async () => {
    const {isFtkStreamHost} = await import('../src/node/f2mstream.js')
    assert.equal(isFtkStreamHost('cdn.ftk.pw'), true)
    assert.equal(isFtkStreamHost('dl13.ftk.pw'), true)
    assert.equal(isFtkStreamHost('evil.example'), false)
    assert.equal(isFtkStreamHost('cdn.ftk.pw.evil.example'), false)
})

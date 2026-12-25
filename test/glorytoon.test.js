import test from 'node:test'
import assert from 'node:assert/strict'
import {glorytoonStreamsForTitle, isGlorytoonEnabled, parseGlorytoonRows, pickGlorytoonRows, clearGlorytoonCache} from '../src/providers/glorytoon.js'

const moviePage = `<!DOCTYPE html><html><body>
<a href="https://www.imdb.com/title/tt2953050/">IMDB</a>
<h1>دانلود دوبله فارسی گلوری انیمیشن نجات جادو</h1>
<a download title="دانلود با حجم 3.4GB" href="https://dl.glorycartoon.com/dl/glory/Encanto/Encanto.2021.GLORY.1080p_Sub_www.Glorytoon.com_.mp4" class="button button-green"> دانلود 1080p </a>
<a download title="دانلود با حجم 1.6GB" href="https://dl.glorycartoon.com/dl/glory/Encanto/Encanto.2021.GLORY.720p_Sub_www.Glorytoon.com_.mp4" class="button button-green"> دانلود 720p </a>
<a download title="دانلود با حجم 964MB" href="https://dl.glorycartoon.com/dl/glory/Encanto/Encanto.2021.GLORY.480p_Sub_www.Glorytoon.com_.mp4" class="button button-green"> دانلود 480p </a>
<a href="https://dl.glorycartoon.com/dl/glory/Encanto/Encanto.2021.DD5.1.GLORY_PersianSound_www.Glorytoon.com_.rar" class="button button-orange">دانلود صوت دوبله فارسی</a>
</body></html>`

const searchPage = `<html><body>
<a href="https://glorytoon.com/encanto-2021-glory">Encanto</a>
<a href="https://glorytoon.com/luca-2021-glory">Luca</a>
<a href="https://glorytoon.com/category/film">فیلم</a>
</body></html>`

function fakeHttp() {
    const calls = []
    const get = async (url) => {
        calls.push(url)
        if (url.includes('/?s=')) return {status: 200, data: searchPage}
        if (url.includes('encanto-2021-glory')) return {status: 200, data: moviePage}
        if (url.includes('luca-2021-glory')) return {status: 200, data: '<html><body>no imdb<a href="https://dl.glorycartoon.com/dl/glory/Luca/Luca.2021.GLORY.720p_Sub_x.mp4">x</a></body></html>'}
        return {status: 404, data: ''}
    }
    return {get, calls}
}

const env = {ENABLE_GLORYTOON: '1'}

test('Glorytoon needs only the switch', () => {
    assert.equal(isGlorytoonEnabled({}), false)
    assert.equal(isGlorytoonEnabled(env), true)
})

test('Glorytoon parses MP4 rows and skips the RAR audio', () => {
    const rows = parseGlorytoonRows(moviePage)
    assert.equal(rows.length, 3)
    assert.deepEqual(rows.map((r) => r.quality), ['1080p', '720p', '480p'])
    assert.equal(rows[0].size, '3.4GB')
    assert.equal(rows[0].url.includes('&amp;'), false)
})

test('Glorytoon picks 1080p then 720p, dubbed audio hint set', async () => {
    const http = fakeHttp()
    const streams = await glorytoonStreamsForTitle({imdbId: 'tt2953050', title: 'Encanto', type: 'movie'}, env, http)
    assert.equal(streams.length, 2)
    assert.match(streams[0].url, /Encanto\.2021\.GLORY\.1080p_Sub/)
    assert.equal(streams[0].audioType, 'dubbed')
    assert.equal(streams[0].behaviorHints.bingeGroup, 'glorytoon-dubbed-1080p')
    assert.equal(streams[0].name, 'Glory\n1080p')
})

test('Glorytoon ignores a page with another IMDb id', async () => {
    const http = fakeHttp()
    const none = await glorytoonStreamsForTitle({imdbId: 'tt9999999', title: 'Encanto', type: 'movie'}, env, http)
    assert.equal(none.length, 0)
})

test('Glorytoon pick keeps preferred resolutions first', () => {
    const rows = parseGlorytoonRows(moviePage)
    const picked = pickGlorytoonRows(rows, {GLORYTOON_RESOLUTIONS: '720p'})
    assert.equal(picked.length, 1)
    assert.equal(picked[0].quality, '720p')
})

test('Glorytoon opens candidate pages in parallel, takes the right match and caches it', async () => {
    clearGlorytoonCache()
    let calls = 0
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const luca = '<html><body>no imdb<a href="https://dl.glorycartoon.com/dl/glory/Luca/Luca.2021.GLORY.720p_Sub_x.mp4">x</a></body></html>'
    const http = {get: async (url) => {
        calls++
        if (url.includes('/?s=')) return {status: 200, data: searchPage}
        if (url.includes('encanto')) { await sleep(150); return {status: 200, data: moviePage} }
        if (url.includes('luca')) { await sleep(150); return {status: 200, data: luca} }
        return {status: 404, data: ''}
    }}
    const t0 = Date.now()
    const streams = await glorytoonStreamsForTitle({imdbId: 'tt2953050', title: 'Encanto', type: 'movie'}, env, http)
    const ms = Date.now() - t0
    assert.equal(streams.length, 2)
    assert.match(streams[0].url, /Encanto\.2021\.GLORY\.1080p/)
    assert.ok(ms < 280, `expected the two pages in parallel, took ${ms}ms`)
    const callsAfterFirst = calls
    const again = await glorytoonStreamsForTitle({imdbId: 'tt2953050', title: 'Encanto', type: 'movie'}, env, http)
    assert.equal(again.length, 2)
    assert.equal(calls, callsAfterFirst, 'second lookup should come from the cache')
})

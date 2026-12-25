import test from 'node:test'
import assert from 'node:assert/strict'
import {bolboliStreamsForTitle, isBolboliEnabled, parseBolboliRows, pickBolboliRows} from '../src/providers/bolboli.js'

const row = (lid, state, tier, quality, size, href) => `<li class="t-row" data-lid="${lid}" data-state="${state}" data-tier="${tier}"><span class="t-rf"><span class="t-q">${quality}</span><span class="t-fm">MP4</span><bdi class="t-sz" dir="ltr">${size}</bdi></span><span class="t-acts">${href ? `<a class="t-b t-b-dl" target="_blank" href="${href}">دانلود</a>` : '<a class="t-b t-b-vip" href="/panel/charge">دانلود ویژه</a>'}</span></li>`

const moviePage = `<html><body><a href="https://www.imdb.com/title/tt2262150/">IMDB</a>
<div class="t-g t-g-dubbed"><h3 class="t-gt">نسخهٔ دوبله فارسی</h3><ul class="t-rows">
${row(1, 'ready', 'free', 'WEB-DL 720p', '723 MB', 'https://beta.rapidstorecdn.com/dub/720.mkv')}
${row(2, 'premium', 'premium', 'WEB-DL 1080p', '1.8 GB', '')}
</ul></div>
<div class="t-g t-g-original"><h3 class="t-gt">نسخهٔ زبان اصلی</h3><ul class="t-rows">
${row(3, 'ready', 'free', 'WEB-DL 720p', '724 MB', 'https://beta.rapidstorecdn.com/orig/720.mkv')}
</ul></div></body></html>`

const seriesPage = `<html><body><a href="https://www.imdb.com/title/tt2560140/">IMDB</a>
<div class="t-epb" id="ep3-15" hidden><div class="t-g t-g-dubbed"><h3 class="t-gt">نسخهٔ دوبله فارسی</h3><ul class="t-rows">
${row(10, 'ready', 'free', 'BluRay 720p', '280 MB', 'https://beta.rapidstorecdn.com/a/s03e15.mp4')}
</ul></div></div>
<div class="t-epb" id="ep3-16" hidden><div class="t-g t-g-dubbed"><h3 class="t-gt">نسخهٔ دوبله فارسی</h3><ul class="t-rows">
${row(11, 'ready', 'free', 'BluRay 720p', '288 MB', 'https://beta.rapidstorecdn.com/a/s03e16.mp4')}
${row(12, 'premium', 'premium', 'BluRay 1080p', '547 MB', '')}
</ul></div><div class="t-g t-g-original"><h3 class="t-gt">نسخهٔ زبان اصلی</h3><ul class="t-rows">
${row(13, 'ready', 'free', 'BluRay 720p', '289 MB', 'https://beta.rapidstorecdn.com/a/s03e16orig.mp4')}
</ul></div></div></body></html>`

const searchPage = `<html><body>
<a href="/movies/226215/dune-part-three-2026">Dune</a>
<a href="/tvshows/12280/attack-on-titan-2013">Attack on Titan</a>
</body></html>`

function fakeHttp() {
    const calls = []
    const get = async (url, config = {}) => {
        calls.push({url, cookie: config.headers?.cookie || ''})
        if (url.includes('/search?q=')) return {status: 200, data: searchPage}
        if (url.includes('/movies/226215/')) return {status: 200, data: moviePage}
        if (url.includes('/tvshows/12280/')) return {status: 200, data: seriesPage}
        return {status: 404, data: ''}
    }
    return {get, calls}
}

const env = {ENABLE_BOLBOLI: '1', BOLBOLI_COOKIE: 'PSESSD=abc'}

test('Bolboli needs the switch and the login cookie', () => {
    assert.equal(isBolboliEnabled({ENABLE_BOLBOLI: '1'}), false)
    assert.equal(isBolboliEnabled({BOLBOLI_COOKIE: 'c'}), false)
    assert.equal(isBolboliEnabled(env), true)
})

test('Bolboli parses free rows and tags dubbed/original', () => {
    const rows = parseBolboliRows(moviePage)
    assert.equal(rows.length, 2)
    assert.equal(rows[0].dubbed, true)
    assert.equal(rows[0].url, 'https://beta.rapidstorecdn.com/dub/720.mkv')
    assert.equal(rows[1].dubbed, false)
})

test('Bolboli movie: dubbed free 720p first, premium skipped', async () => {
    const http = fakeHttp()
    const streams = await bolboliStreamsForTitle({imdbId: 'tt2262150', title: 'Dune Part Three', type: 'movie'}, env, http)
    assert.equal(streams.length, 2)
    assert.equal(streams[0].url, 'https://beta.rapidstorecdn.com/dub/720.mkv')
    assert.equal(streams[0].audioType, 'dubbed')
    assert.equal(streams[0].behaviorHints.bingeGroup, 'bolboli-dub-720p')
    assert.ok(http.calls.every((c) => c.cookie === env.BOLBOLI_COOKIE))
})

test('Bolboli series: season page matched to one episode, dubbed first', async () => {
    const http = fakeHttp()
    const streams = await bolboliStreamsForTitle({imdbId: 'tt2560140', title: 'Attack on Titan', type: 'series', season: 3, episode: 16}, env, http)
    assert.equal(streams.length, 2)
    assert.equal(streams[0].url, 'https://beta.rapidstorecdn.com/a/s03e16.mp4')
    assert.equal(streams[0].audioType, 'dubbed')
    assert.ok(http.calls.some((c) => c.url.endsWith('?s=3')))
    const miss = await bolboliStreamsForTitle({imdbId: 'tt2560140', title: 'Attack on Titan', type: 'series', season: 3, episode: 99}, env, http)
    assert.equal(miss.length, 0)
})

test('Bolboli ignores a page with another IMDb id', async () => {
    const http = fakeHttp()
    const none = await bolboliStreamsForTitle({imdbId: 'tt9999999', title: 'Dune Part Three', type: 'movie'}, env, http)
    assert.equal(none.length, 0)
})

test('Bolboli pick keeps one per kind/resolution', () => {
    const picked = pickBolboliRows(parseBolboliRows(moviePage), {type: 'movie'}, env)
    assert.deepEqual(picked.map((r) => `${r.dubbed ? 'dub' : 'orig'}-${r.quality}`), ['dub-web-dl 720p', 'orig-web-dl 720p'])
})

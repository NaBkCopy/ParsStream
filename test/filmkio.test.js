import test from 'node:test'
import assert from 'node:assert/strict'
import {filmkioStreamsForTitle, isFilmkioEnabled, parseDownloadBox, pickRows, toStream, toTorboxStream} from '../src/providers/filmkio.js'
import {sortStreams} from '../src/core/streams.js'
import {tidyStream} from '../src/core/format.js'

const moviePage = `<!DOCTYPE html><html><head><link rel="canonical" href="https://filmkio.run/interstellar-2014/"></head><body>
<a href="https://www.imdb.com/title/tt0816692/">IMDB</a>
<div id="download_box" data-postType="post">
<div class="download_row dubbed" data-edition="dubbed"><div class="item_dl_right" data-download-field="quality"><span class="value">BluRay 1080p</span></div><div class="item_dl_right" data-download-field="size"><span class="value">2.48 GB</span></div><div class="item_dl_right" data-download-field="encoder"><span class="value">FilmKio</span></div><a class="btnlinkrow" href="https://s1.dlserfes.info/dl8/2014/Interstellar.2014/Interstellar.2014.1080p.BluRay.Dubbed.FilmKio.mkv?md5=abc&amp;u=1963306&amp;expires=1797930063" download>x</a></div>
<div class="download_row hard" data-edition="hard"><div class="item_dl_right" data-download-field="quality"><span class="value">BluRay 720p</span></div><a class="btnlinkrow" href="https://s1.dlserfes.info/dl7/2014/Interstellar.2014/Interstellar.2014.720p.BluRay.FilmKio.mkv?md5=def&amp;u=1963306&amp;expires=1797930063" download>x</a></div>
<div class="download_row soft" data-edition="soft"><div class="item_dl_right" data-download-field="quality"><span class="value">BluRay 1080p</span></div><a class="btnlinkrow" href="https://s1.dlserfes.info/dl2/2014/Interstellar.2014/Interstellar.2014.1080p.BluRay.x264.FilmKio.mkv?md5=ghi&amp;u=1963306&amp;expires=1797930063" download>x</a></div>
</div></body></html>`

const seriesPage = `<html><body><a href="https://www.imdb.com/title/tt10946316/">IMDB</a>
<div id="download_box" data-postType="series">
<div class="row_quality dubbed" data-edition="dubbed"><div class="item_q_fe" data-download-field="quality"><span class="value">WEB-DL 1080p</span></div><div class="parts_links">
<div class="item_part"><a class="linkst" href="https://s1.dlserfes.info/dl19/series/2025/The.Institute/S01/1080.Dubbed/The.Institute.S01E01.1080p.Dubbed.FilmKio.mkv?md5=aaa&amp;u=1963306&amp;expires=1797930064" download>1</a></div>
<div class="item_part"><a class="linkst" href="https://s1.dlserfes.info/dl19/series/2025/The.Institute/S01/1080.Dubbed/The.Institute.S01E02.1080p.Dubbed.FilmKio.mkv?md5=bbb&amp;u=1963306&amp;expires=1797930064" download>2</a></div>
</div></div></div></body></html>`

const searchPage = `<html><body><a class="fk-d-card-link" href="https://filmkio.run/interstellar-2014/">Interstellar</a><a href="https://filmkio.run/series/the-institute/">The Institute</a></body></html>`

function fakeHttp() {
    const calls = []
    const get = async (url, config = {}) => {
        calls.push({url, cookie: config.headers?.cookie || ''})
        if (url.includes('/?s=')) return {status: 200, data: searchPage}
        if (url.includes('interstellar-2014')) return {status: 200, data: moviePage}
        if (url.includes('the-institute')) return {status: 200, data: seriesPage}
        return {status: 404, data: ''}
    }
    return {get, calls}
}

const env = {ENABLE_FILMKIO: '1', FILMKIO_COOKIE: 'wordpress_logged_in_x=abc'}

test('FilmKio needs the switch and the login cookie', () => {
    assert.equal(isFilmkioEnabled({ENABLE_FILMKIO: '1'}), false)
    assert.equal(isFilmkioEnabled({FILMKIO_COOKIE: 'c'}), false)
    assert.equal(isFilmkioEnabled(env), true)
})

test('FilmKio reads the download box and picks 1080p dubbed first', async () => {
    const http = fakeHttp()
    const streams = await filmkioStreamsForTitle({imdbId: 'tt0816692', title: 'Interstellar', type: 'movie'}, env, http)
    assert.equal(streams.length, 2)
    assert.match(streams[0].url, /1080p\.BluRay\.Dubbed\.FilmKio\.mkv\?md5=abc&u=1963306/)
    assert.equal(streams[0].audioType, 'dubbed')
    assert.equal(streams[0].behaviorHints.bingeGroup, 'filmkio-dubbed-1080p')
    assert.ok(http.calls.every((c) => c.cookie === env.FILMKIO_COOKIE))
})

test('FilmKio series rows are matched by season and episode', async () => {
    const http = fakeHttp()
    const s2 = await filmkioStreamsForTitle({imdbId: 'tt10946316', title: 'The Institute', type: 'series', season: 1, episode: 2}, env, http)
    assert.equal(s2.length, 1)
    assert.match(s2[0].url, /S01E02/)
    const miss = await filmkioStreamsForTitle({imdbId: 'tt10946316', title: 'The Institute', type: 'series', season: 3, episode: 1}, env, http)
    assert.equal(miss.length, 0)
})

test('FilmKio ignores a page with another IMDb id', async () => {
    const http = fakeHttp()
    const none = await filmkioStreamsForTitle({imdbId: 'tt9999999', title: 'Interstellar', type: 'movie'}, env, http)
    assert.equal(none.length, 0)
})

test('FilmKio parse/pick keeps entities decoded and 1080p before 720p', () => {
    const rows = parseDownloadBox(moviePage)
    assert.equal(rows.length, 3)
    assert.equal(rows[0].url.includes('&amp;'), false)
    const picked = pickRows(rows, {}, env)
    assert.deepEqual(picked.map((r) => r.edition), ['dubbed', 'soft'])
})

// TorBox speed-up: a fake TorBox account next to the fake FilmKio site.
function torboxHttp(list) {
    const site = fakeHttp()
    const posts = []
    const get = async (url, config = {}) => {
        if (url.includes('/webdl/mylist')) return {status: 200, data: {success: true, data: list}}
        if (url.includes('/webdl/requestdl')) return {status: 200, data: {success: true, data: `https://cdn.torbox.test/${config.params.web_id}/${config.params.file_id}`}}
        return site.get(url, config)
    }
    const post = async (url, body, config = {}) => {
        posts.push({url, link: body.get('link'), name: body.get('name'), auth: config.headers?.authorization})
        return {status: 200, data: {success: true, data: {webdownload_id: 99}}}
    }
    return {get, post, posts}
}
const tbEnv = {...env, FILMKIO_TORBOX: '1', TORBOX_API_KEY: 'tb-key'}
const flush = () => new Promise((r) => setTimeout(r, 0))

test('FilmKio TorBox needs the switch and the API key', async () => {
    const {isFilmkioTorboxEnabled} = await import('../src/providers/filmkio.js')
    assert.equal(isFilmkioTorboxEnabled({FILMKIO_TORBOX: '1'}), false)
    assert.equal(isFilmkioTorboxEnabled({TORBOX_API_KEY: 'k'}), false)
    assert.equal(isFilmkioTorboxEnabled(tbEnv), true)
})

test('FilmKio puts a TorBox link first when TorBox has the file ready', async () => {
    const http = torboxHttp([
        {id: 7, name: 'Interstellar.2014.1080p.BluRay.Dubbed.FilmKio.mkv', download_finished: true, download_present: true,
            files: [{id: 0, short_name: 'Interstellar.2014.1080p.BluRay.Dubbed.FilmKio.mkv'}]},
        {id: 8, name: 'Interstellar.2014.1080p.BluRay.x264.FilmKio.mkv', download_finished: false, files: []},
    ])
    const streams = await filmkioStreamsForTitle({imdbId: 'tt0816692', title: 'Interstellar', type: 'movie'}, tbEnv, http)
    await flush()
    assert.equal(streams.length, 3)
    assert.equal(streams[0].url, 'https://cdn.torbox.test/7/0')
    assert.equal(streams[0].behaviorHints.bingeGroup, 'filmkio-torbox-dubbed-1080p')
    assert.match(streams[0].title, /TorBox/)
    assert.match(streams[1].url, /dlserfes/)
    // softsub row is still being fetched by TorBox, dubbed is ready: nothing new to queue
    assert.equal(http.posts.length, 0)
    assert.ok(streams.every((s) => !s.url.includes('tb-key')))
})

test('FilmKio queues a missing file and the next episode on TorBox', async () => {
    const http = torboxHttp([])
    const streams = await filmkioStreamsForTitle({imdbId: 'tt10946316', title: 'The Institute', type: 'series', season: 1, episode: 1}, tbEnv, http)
    await flush()
    assert.equal(streams.length, 1)
    assert.match(streams[0].url, /S01E01.*md5=aaa/)
    assert.deepEqual(http.posts.map((p) => p.name), ['The.Institute.S01E01.1080p.Dubbed.FilmKio.mkv', 'The.Institute.S01E02.1080p.Dubbed.FilmKio.mkv'])
    assert.equal(http.posts[0].auth, 'Bearer tb-key')
    assert.match(http.posts[1].link, /S01E02.*md5=bbb/)
})

test('FilmKio still gives direct links when TorBox is down, and FILMKIO_TORBOX_QUEUE=0 queues nothing', async () => {
    const http = torboxHttp([])
    const broken = {...http, get: async (url, config) => { if (url.includes('torbox')) throw new Error('HTTP 503 for api.torbox.app'); return http.get(url, config) }}
    const streams = await filmkioStreamsForTitle({imdbId: 'tt0816692', title: 'Interstellar', type: 'movie'}, tbEnv, broken)
    assert.equal(streams.length, 2)
    const quiet = await filmkioStreamsForTitle({imdbId: 'tt0816692', title: 'Interstellar', type: 'movie'}, {...tbEnv, FILMKIO_TORBOX_QUEUE: '0'}, http)
    await flush()
    assert.equal(quiet.length, 2)
    assert.equal(http.posts.length, 0)
})

test('FilmKio links on the slow s2 server go below faster ones of the same audio and are marked', () => {
    const row = (host, edition) => toStream({edition, quality: 'WEB-DL 1080p', url: `https://${host}/a/Movie.1080p.FilmKio.mkv?md5=a&expires=1`})
    const slow = row('s2-dlserfes.filmcdn.site', 'dubbed')
    const other = {name: 'x', title: 'Movie 480p dubbed', url: 'https://other.example/m.480p.mp4', audioType: 'dubbed'}
    const list = sortStreams([slow, row('s1.dlserfes.info', 'hard'), other].map((s) => tidyStream(s, {name: 'FilmKio'})))
    assert.deepEqual(list.map((s) => new URL(s.url).hostname), ['other.example', 's2-dlserfes.filmcdn.site', 's1.dlserfes.info'])
    assert.match(list[1].title, /Slow server/)
    assert.doesNotMatch(list[0].title + list[2].title, /Slow server/)
    assert.ok(list.every((s) => !('slow' in s)))
    // The TorBox copy of the same file does not come from the slow server.
    assert.ok(!('slow' in toTorboxStream({edition: 'dubbed', quality: '1080p', url: slow.url}, 'https://torbox.example/f')))
})

import assert from 'node:assert/strict'
import test from 'node:test'

import {rankResults, pageLinks, videoLinks, pickFiles, imdbIdsOf, clearPageCache} from '../src/providers/lib/download-page.js'
import {SITES, serialblogMirror} from '../src/providers/sites.js'

const site = (id) => SITES.find((s) => s.id === id)
const fakeHttp = (pages) => ({
    calls: [],
    async get(url) {
        this.calls.push(url)
        const u = new URL(url)
        const body = pages[u.pathname + u.search] ?? pages[u.pathname]
        if (body == null) throw Object.assign(new Error('404'), {status: 404})
        return {status: 200, data: body, headers: {}}
    },
})

const SB_SEARCH = `<main>
<article class="postItems"><h2><a href="https://serialblog2.top/avatar-2009/" title="فیلم Avatar آواتار 2009">فیلم Avatar آواتار 2009</a></h2>
<img src="https://serialblog2.top/wp-content/uploads/tt0499549-210x315.webp"></article>
<article class="postItems"><h2><a href="https://serialblog2.top/avatar-the-way-of-water-2022/">فیلم Avatar The Way of Water 2022</a></h2></article>
<article class="postItems"><h2><a href="https://serialblog2.top/series/breaking-bad/">سریال Breaking Bad بریکینگ بد</a></h2></article>
<a href="https://serialblog2.top/category/avatar/">Avatar</a><a href="https://other.site/avatar/">Avatar</a>
</main>`

const SB_MOVIE = `<h1>فیلم Avatar آواتار 2009</h1><a href="https://www.imdb.com/title/tt0499549">imdb</a>
<h3>لینک های دانلود دوبله فارسی</h3>
<a class="dl" href="https://dls4.varzeshha3-uploader.top/DonyayeSerial/movies/2009/tt0499549/Avatar.2009.1080p.BluRay.YIFY.mkv">دانلود</a>
<h3>لینک های دانلود زیرنویس چسبیده</h3>
<a href="https://dls7.irankala-dlhost-th.top/DonyayeSerial/movies/2009/tt0499549/SoftSub/Avatar.2009.720p.BluRay.SoftSub.mkv">دانلود</a>
<a href="https://dls7.irankala-dlhost-th.top/DonyayeSerial/movies/2009/tt0499549/Avatar.Trailer.mp4">تریلر</a>`

const SB_SERIES = `<h1>سریال Breaking Bad</h1><a href="https://imdb.com/title/tt0903747/">imdb</a>
<a href="https://dls7.irankala-dlhost-th.top/DonyayeSerial/series2/tt0903747/Dubbed/S01/Breaking.Bad.S01E01.1080p.BluRay.Dubbed.mkv">1</a>
<a href="https://dls7.irankala-dlhost-th.top/DonyayeSerial/series2/tt0903747/Dubbed/S01/Breaking.Bad.S01E02.1080p.BluRay.Dubbed.mkv">2</a>
<script>handleDownloadClick('https://dls7.irankala-dlhost-th.top/DonyayeSerial/series2/tt0903747/Dubbed/S01/Breaking.Bad.S01E02.720p.BluRay.Dubbed.mkv')</script>`

test('result ranking keeps posts on the site with every title word, IMDb/year first', () => {
    const want = {type: 'movie', title: 'Avatar', year: 2009, imdbId: 'tt0499549'}
    const ranked = rankResults(pageLinks(SB_SEARCH, 'https://serialblog2.top'), 'https://serialblog2.top', want)
    assert.equal(ranked[0], 'https://serialblog2.top/avatar-2009/')
    assert.ok(!ranked.some((u) => /category|other\.site/.test(u)))
    const series = rankResults(pageLinks(SB_SEARCH, 'https://serialblog2.top'), 'https://serialblog2.top', {type: 'series', title: 'Breaking Bad'})
    assert.deepEqual(series, ['https://serialblog2.top/series/breaking-bad/'])
})

test('video links get their audio from the section heading when the file name has none', () => {
    const links = videoLinks(SB_MOVIE, 'https://serialblog2.top/avatar-2009/')
    const files = pickFiles(links, {type: 'movie'})
    assert.deepEqual(files.map((f) => [f.quality, f.audioType]), [['1080p', 'dubbed'], ['720p', 'subtitled']])
    assert.deepEqual(imdbIdsOf(SB_MOVIE), ['tt0499549'])
})

test('series files are picked by SxxEyy, script-held links included', () => {
    const files = pickFiles(videoLinks(SB_SERIES, 'https://x/'), {type: 'series', season: 1, episode: 2})
    assert.deepEqual(files.map((f) => f.quality).sort(), ['1080p', '720p'])
})

test('SerialBlog end to end: search, IMDb check, mirror swap, dub first', async () => {
    clearPageCache()
    const http = fakeHttp({'/?s=Avatar': SB_SEARCH, '/avatar-2009/': SB_MOVIE, '/series/breaking-bad/': SB_SERIES, '/?s=Breaking%20Bad': SB_SEARCH})
    const env = {ENABLE_SERIALBLOG: '1'}
    const sb = site('serialblog')
    assert.equal(sb.enabled(env), true)
    const movie = await sb.streams({type: 'movie', title: 'Avatar', year: 2009, imdbId: 'tt0499549'}, {env, http})
    assert.equal(movie.length, 2)
    assert.match(movie[0].url, /^https:\/\/dls4\.irankala-dlhost-th\.top\//)
    assert.match(movie[0].title, /^SerialBlog · دوبله فارسی\n1080p/)
    const wrong = await sb.streams({type: 'movie', title: 'Avatar', year: 2009, imdbId: 'tt9999999'}, {env, http})
    assert.deepEqual(wrong, [])
    const ep = await sb.streams({type: 'series', title: 'Breaking Bad', imdbId: 'tt0903747', season: 1, episode: 1}, {env, http})
    assert.equal(ep.length, 1)
    assert.equal(ep[0].behaviorHints.filename, 'Breaking.Bad.S01E01.1080p.BluRay.Dubbed.mkv')
})

test('F2Media searches through WordPress REST for posts and series', async () => {
    clearPageCache()
    const http = fakeHttp({
        '/wp-json/wp/v2/posts': '[]',
        '/wp-json/wp/v2/series': JSON.stringify([{link: 'https://www.film2med.top/series/tulsa-king/', title: {rendered: 'دانلود سریال Tulsa King'}}]),
        '/series/tulsa-king/': '<a href="https://www.imdb.com/title/tt16358384/">i</a><a href="https://dl.f2m.top/Tulsa.King.S01E02.1080p.WEB-DL.Farsi.Dubbed.mkv">2</a>',
    })
    const env = {ENABLE_F2MEDIA: '1'}
    const streams = await site('f2media').streams({type: 'series', title: 'Tulsa King', imdbId: 'tt16358384', season: 1, episode: 2}, {env, http})
    assert.equal(streams.length, 1)
    assert.equal(streams[0].audioType, 'dubbed')
})

test('VIP sites stay off without a cookie, and send it when given', async () => {
    clearPageCache()
    const digi = site('digimovie')
    assert.equal(digi.enabled({ENABLE_DIGIMOVIE: '1'}), false)
    const env = {ENABLE_DIGIMOVIE: '1', DIGIMOVIE_COOKIE: 'wordpress_logged_in=abc'}
    assert.equal(digi.enabled(env), true)
    const seen = []
    const http = {async get(url, cfg) { seen.push(cfg.headers.Cookie); return {data: url.includes('?s=') ? '<a href="https://digimoviez.com/dune-2021/">Dune 2021</a>' : '<a href="https://imdb.com/title/tt1160419">x</a><a href="https://cdn.digi/Dune.2021.2160p.mkv">dl</a>'} }}
    const streams = await digi.streams({type: 'movie', title: 'Dune', year: 2021, imdbId: 'tt1160419'}, {env, http})
    assert.equal(streams.length, 1)
    assert.ok(seen.every((c) => c === 'wordpress_logged_in=abc'))
})

test('SerialBlog mirror swap can be turned off', () => {
    const u = 'https://dls4.varzeshha3-uploader.top/DonyayeSerial/x.mkv'
    assert.equal(serialblogMirror(u, {SERIALBLOG_DL_HOST: 'off'}), u)
    assert.equal(serialblogMirror('https://other.top/x.mkv'), 'https://other.top/x.mkv')
})

test('cards with data-link, Farsi.Sub files and short trailers', () => {
    const html = '<article class="film_cat" data-link="https://aslmoviez.com/tt16358384-tulsa-king/" data-title="Tulsa King" data-year="2022"><a aria-label="سریال Tulsa King" href="#">x</a></article>'
    assert.deepEqual(rankResults(pageLinks(html, 'https://aslmoviez.com'), 'https://aslmoviez.com', {type: 'series', title: 'Tulsa King', imdbId: 'tt16358384'}), ['https://aslmoviez.com/tt16358384-tulsa-king/'])
    const files = pickFiles([{url: 'https://d/Tulsa.King.S01E02.1080p.Farsi.Sub.mkv'}, {url: 'https://d/Avatar.2009.t.mp4'}], {type: 'series', season: 1, episode: 2})
    assert.deepEqual(files.map((f) => f.audioType), ['subtitled'])
    assert.deepEqual(pickFiles([{url: 'https://d/Avatar.2009.t.mp4'}], {type: 'movie'}), [])
})

test('player buttons with a base64 file are read as direct files (Cinamatic)', () => {
    const file = 'https://dl21.cinamadownload.top/movies/Inception.2010.1080p.Dubbed.ZarFilm.mp4?md5=x&expires=9'
    const html = `<div class="boxHead">دوبله فارسی</div><a class="play" href="/player?pid=19062&amp;file=${btoa(file)}">پخش آنلاین</a><a class="download" href="/panel/sign-in/">دانلود</a>`
    const files = pickFiles(videoLinks(html, 'https://cinamatic.top/2025/10/29/inception-2010/'), {type: 'movie'})
    assert.deepEqual(files.map((f) => [f.url, f.quality, f.audioType]), [[file, '1080p', 'dubbed']])
})

test('search cards from the live sites (Dec 2026 markup) rank the right post first', () => {
    const want = {type: 'movie', title: 'Inception', year: 2010, imdbId: 'tt1375666'}
    const ava = '<div class="item-movie "><a href="https://avamovie.shop/inception-2010/" title="دانلود فیلم Inception 2010"><div class="bottom"><div class="year"> (2010) </div><div class="title_en">Inception</div></div></a></div>'
    assert.equal(rankResults(pageLinks(ava, 'https://avamovie.shop/'), 'https://avamovie.shop/', want)[0], 'https://avamovie.shop/inception-2010/')
    const digi = '<div class="item_def_loop"><a title="دانلود فیلم Oppenheimer 2023" href="https://digimoviez.com/oppenheimer-2023/">x</a></div><div class="item_def_loop"><a title="دانلود فیلم Inception 2010" href="https://digimoviez.com/inception-2010/">x</a><a href="https://www.imdb.com/title/tt1375666">i</a></div>'
    assert.deepEqual(rankResults(pageLinks(digi, 'https://digimoviez.com/'), 'https://digimoviez.com/', want), ['https://digimoviez.com/inception-2010/'])
    const asl = '<article class="film_cat acard" data-link="https://aslmoviez.com/tt16358384-tulsa-king" data-title="Tulsa King" data-year="2022"><a class="tk" href="https://aslmoviez.com/tt16358384-tulsa-king" aria-label="دانلود سریال Tulsa King">x</a></article>'
    assert.equal(rankResults(pageLinks(asl, 'https://aslmoviez.com/'), 'https://aslmoviez.com/', {type: 'series', title: 'Tulsa King', year: 2022, imdbId: 'tt16358384'})[0], 'https://aslmoviez.com/tt16358384-tulsa-king')
})

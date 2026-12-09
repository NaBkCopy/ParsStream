import test from 'node:test'
import assert from 'node:assert/strict'
import {parseDownloads, englishNameOf, cartoonflixStreamsForTitle, cartoonflixGetMeta} from '../src/providers/cartoonflix.js'
import {setPersianhiveIndex, persianhiveListCatalog, persianhiveGetMeta, persianhiveGetStreams} from '../src/providers/persianhive.js'
import {hlsPassthroughUrl, handleHlsPassthrough} from '../src/relay/hls-passthrough.js'

const dl = (id, s, e, q, label) => `<a target="_blank" href="https://z2fwzmlsbwrvd25sb2fkcw.gapfilm.ir/download/CARTOONFLIX/${id}?season=${s}&amp;episode=${e}&amp;src=GF_AG_CARTOONFLIX_40503&amp;quality=${q}" class="button">دانلود ${label}</a>`
const seriesPage = `<div class="tab-pane fade" id="s1"><div class="download_item"><div class="download_info">قسمت 1 - x</div><div>${dl(21338, 1, 1, 5, '1080p')}${dl(21338, 1, 1, 4, '720p')}</div></div><div class="download_item"><div class="download_info">قسمت 2 - y</div><div>${dl(21338, 1, 2, 5, '1080p')}</div></div></div>
<div class="tab-pane fade" id="s5"><div class="download_item"><div class="download_info">قسمت 50</div><div>${dl(21338, 5, 50, 5, '1080p')}</div></div><div class="download_item"><div class="download_info">قسمت 51</div><div>${dl(21338, 5, 51, 5, '1080p')}</div></div></div>`
const moviePage = `<a href="https://z2fwzmlsbwrvd25sb2fkcw.gapfilm.ir/download/CARTOONFLIX/32314?format=mp4&amp;quality=3&amp;src=GF">دانلود 480p</a><a href="https://z2fwzmlsbwrvd25sb2fkcw.gapfilm.ir/download/CARTOONFLIX/32314?format=mp4&amp;quality=5&amp;src=GF">دانلود 1080p</a>`

test('CartoonFlix download parsing: per-season numbering and films', () => {
    const s = parseDownloads(seriesPage)
    assert.deepEqual(s.map((l) => [l.season, l.episode, l.quality]), [[1, 1, '1080p'], [1, 1, '720p'], [1, 2, '1080p'], [5, 1, '1080p'], [5, 2, '1080p']])
    const m = parseDownloads(moviePage)
    assert.deepEqual(m.map((l) => [l.season, l.quality]), [[null, '480p'], [null, '1080p']])
    assert.ok(!m[0].url.includes('&amp;'))
})

test('CartoonFlix English name from content', () => {
    assert.deepEqual(englishNameOf({content: {rendered: '<p>انیمه سگ‌های ولگرد بانگو (Bungo Stray Dogs 2016) دوبله فارسی</p>'}}), {name: 'Bungo Stray Dogs', year: 2016})
    assert.deepEqual(englishNameOf({content: {rendered: '<p>ناخواهری ها Steps (2026) با دوبله</p>'}}), {name: 'Steps', year: 2026})
})

test('CartoonFlix streams for an IMDb id via slug: player page HLS first, then MP4s, no Gapfilm download pages', async () => {
    const http = {get: async (url) => {
        if (url.includes('slug=tt29355505')) return {data: [{id: 31071, slug: 'tt29355505', title: {rendered: 'داستان اسباب بازی 5 &#8211; دوبله آلفامدیا'}, type_of_post: [995], content: {rendered: ''}}]}
        if (url.endsWith('/playonline/?id=31071&row=1')) return {data: String.raw`const qualityFallbackLinks = JSON.parse('[{"url":"https:\/\/s21.uupload.ir\/files\/x\/Toy.Story.5.2026.1080p.WEBRip.mp4","html":"1080p"},{"url":"https:\/\/z2f.gapfilm.ir\/download\/CARTOONFLIX\/1?quality=4","html":"720p"}]'); hls("https:\/\/core.gapfilm.ir\/api\/Play\/Cartoonflix\/32314\/chunk.m3u8?SourceChannel=GF")`}
        return {data: []}
    }}
    const streams = await cartoonflixStreamsForTitle({imdbId: 'tt29355505', title: 'Toy Story 5', type: 'movie'}, {ENABLE_CARTOONFLIX: '1'}, http)
    assert.equal(streams.length, 2)
    assert.match(streams[0].url, /chunk\.m3u8/)
    assert.match(streams[1].title, /1080p · دوبله فارسی · دوبله آلفامدیا/)
    assert.equal(streams[0].audioType, 'dubbed')
})

test('CartoonFlix takes the slug post and a newer name-matched post, drops Iran-only CDN files', async () => {
    const post = (id, slug, title, content) => ({id, slug, title: {rendered: title}, type_of_post: [995], content: {rendered: content}})
    const http = {get: async (url) => {
        if (url.includes('slug=tt2294629')) return {data: [post(5770, 'tt2294629', 'فروزن ۱', '')]}
        if (url.includes('search=Frozen')) return {data: [post(28938, 'frozen-1', 'فروزن 1', '<p>انیمیشن فروزن (Frozen 2013) دوبله فارسی</p>'), post(28942, 'frozen-2', 'فروزن 2', '<p>(Frozen II 2019)</p>'), post(5770, 'tt2294629', 'فروزن ۱', '')]}
        if (url.endsWith('/playonline/?id=5770&row=1')) return {data: String.raw`const qualityFallbackLinks = JSON.parse('[{"url":"https:\/\/fcdn17.salamcinama.ir\/video\/a\/Frozen1-1080-0c5934.mp4?mediaId=1","html":"1080p"}]')`}
        if (url.endsWith('/playonline/?id=28938&row=1')) return {data: String.raw`hls("https:\/\/core.gapfilm.ir\/api\/Play\/Cartoonflix\/16710\/1\/1\/chunk.m3u8?SourceChannel=GF")`}
        return {data: []}
    }}
    const streams = await cartoonflixStreamsForTitle({imdbId: 'tt2294629', title: 'Frozen', year: 2013, type: 'movie'}, {ENABLE_CARTOONFLIX: '1'}, http)
    assert.deepEqual(streams.map((s) => s.url), ['https://core.gapfilm.ir/api/Play/Cartoonflix/16710/1/1/chunk.m3u8?SourceChannel=GF'])
    assert.match(streams[0].title, /^CartoonFlix\n1080p · HLS/)
})

test('CartoonFlix series meta lists episodes per season', async () => {
    const http = {get: async (url) => url.includes('/wp-json/wp/v2/posts/30887')
        ? {data: {id: 30887, title: {rendered: 'سگ های ولگرد بانگو'}, type_of_post: [48], content: {rendered: '(Bungo Stray Dogs 2016)'}}}
        : {data: seriesPage}}
    const {meta} = await cartoonflixGetMeta('cartoonflix:30887', {ENABLE_CARTOONFLIX: '1'}, http)
    assert.equal(meta.type, 'series')
    assert.deepEqual(meta.videos.map((v) => v.id), ['cartoonflix:30887:1:1', 'cartoonflix:30887:1:2', 'cartoonflix:30887:5:1', 'cartoonflix:30887:5:2'])
})

test('PersianHive serves catalog, meta and proxied streams from the index', async () => {
    setPersianhiveIndex({series: [{s: 'cankel', n: 'Cankel', p: 'persianhive.com/p.jpg', e: [[1, 'persianhive.stream/de3/series/Cankel/1.mp4/playlist_fmp4.m3u8'], [2, 'archive.org/x/2.mp4']]}], movies: [{s: 'sar-riz', n: 'Sar Riz', p: 'persianhive.com/s.jpg', u: 'videos.files.wordpress.com/a/sar.mp4'}]})
    const env = {ENABLE_PERSIANHIVE: '1', __ORIGIN: 'https://w.example'}
    const cat = await persianhiveListCatalog('persianhive_series', 'cank', env)
    assert.deepEqual(cat.metas.map((m) => [m.id, m.poster]), [['persianhive:series:cankel', 'https://persianhive.com/p.jpg']])
    const {meta} = await persianhiveGetMeta('persianhive:series:cankel', env)
    assert.deepEqual(meta.videos.map((v) => v.id), ['persianhive:series:cankel:1', 'persianhive:series:cankel:2'])
    const s1 = (await persianhiveGetStreams('persianhive:series:cankel:1', env)).streams[0]
    assert.match(s1.url, /^https:\/\/w\.example\/hp\/ph\/[A-Za-z0-9_-]+\/playlist_fmp4\.m3u8$/)
    const s2 = (await persianhiveGetStreams('persianhive:series:cankel:2', env)).streams[0]
    assert.equal(s2.url, 'https://archive.org/x/2.mp4')
    const mv = (await persianhiveGetStreams('persianhive:movie:sar-riz', env)).streams[0]
    assert.equal(mv.url, 'https://videos.files.wordpress.com/a/sar.mp4')
    setPersianhiveIndex(null)
})

test('HLS passthrough rewrites playlists and sends the Referer', async () => {
    const up = 'https://persianhive.stream/de3/series/Cankel/1.mp4/playlist_fmp4.m3u8'
    const seen = []
    const fetcher = async (url, init) => {
        seen.push([url, init.headers.Referer])
        return new Response('#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\nchunk_1.m4s\nhttps://other.example/x.ts\n', {headers: {'content-type': 'application/vnd.apple.mpegurl'}})
    }
    const path = new URL(hlsPassthroughUrl('https://w.example', 'ph', up)).pathname
    const res = await handleHlsPassthrough(new Request('https://w.example' + path), path, 'https://w.example', fetcher)
    const body = await res.text()
    assert.equal(seen[0][0], up)
    assert.equal(seen[0][1], 'https://persianhive.com/')
    assert.match(body, /URI="https:\/\/w\.example\/hp\/ph\/[^"]+\/init\.mp4"/)
    assert.match(body, /\nhttps:\/\/w\.example\/hp\/ph\/[^\n]+\/chunk_1\.m4s\n/)
    assert.match(body, /\nhttps:\/\/other\.example\/x\.ts\n/)
    const bad = '/hp/ph/' + Buffer.from('https://evil.example/a').toString('base64url') + '/a'
    assert.equal((await handleHlsPassthrough(new Request('https://w.example' + bad), bad, 'https://w.example', fetcher)).status, 403)
})

test('the built-in PersianHive index loads', async () => {
    const {metas} = await persianhiveListCatalog('persianhive_series', '', {ENABLE_PERSIANHIVE: '1'})
    assert.equal(metas.length, 50)
})

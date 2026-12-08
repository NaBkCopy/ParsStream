import assert from 'node:assert/strict'
import test from 'node:test'

import {parseCards, parseEpisodes, fileOfEmbed, postIdOf, farsiplexStreams, farsiplexMeta, farsiplexCatalog} from '../src/providers/farsiplex.js'

const LIST = `<article class="item movies"><div class="poster"><img src="https://farsiplex.com/wp-content/uploads/2026/01/abc-185x278.jpg" alt="Shahrzad Movie"><a href="https://farsiplex.com/movie/shahrzad-movie-2020/"></a></div></article>
<article class="item tvshows"><img data-src="/wp-content/uploads/p.jpg" alt="Shahrzad"><a href="/tvshow/shahrzad/">x</a></article>
<a href="/movie/page/2/">2</a>`

const SERIES = `<body class="tvshows-template postid-77"><h1>Shahrzad</h1>
<ul class="episodios"><li><div class="numerando">1 - 1</div><div class="episodiotitle"><a href="https://farsiplex.com/episode/shahrzad-ep01/">Episode 1</a></div></li>
<li><div class="numerando">1 - 2</div><div class="episodiotitle"><a href="https://farsiplex.com/episode/shahrzad-ep02/">Episode 2</a></div></li></ul>
<meta property="og:image" content="https://farsiplex.com/p.jpg">`

test('FarsiPlex list cards, episodes and player files', () => {
    assert.deepEqual(parseCards(LIST).map((c) => [c.kind, c.slug, c.name]), [['m', 'shahrzad-movie-2020', 'Shahrzad Movie'], ['s', 'shahrzad', 'Shahrzad']])
    assert.deepEqual(parseEpisodes(SERIES).map((e) => [e.season, e.episode, e.slug]), [[1, 1, 'shahrzad-ep01'], [1, 2, 'shahrzad-ep02']])
    assert.equal(postIdOf(SERIES), '77')
    assert.equal(fileOfEmbed('var jw = {"file":"https:\\/\\/pl.farsiplex.buzz\\/a\\/720.mp4?t=1"}', 'https://farsiplex.com/jwplayer/?source=https%3A%2F%2Fcdn2.farsiland.com%2Fa.mp4'), 'https://pl.farsiplex.buzz/a/720.mp4?t=1')
    assert.equal(fileOfEmbed('', 'https://farsiplex.com/jwplayer/?source=https%3A%2F%2Fcdn2.farsiland.com%2Fa.mp4'), 'https://cdn2.farsiland.com/a.mp4')
})

test('FarsiPlex end to end: catalog, meta with episodes, episode stream', async () => {
    const pages = {
        '/tvshow/': LIST,
        '/tvshow/shahrzad/': SERIES,
        '/episode/shahrzad-ep02/': '<body class="postid-902">',
        '/wp-json/dooplayer/v2/902/tv/1': {embed_url: 'https://farsiplex.com/jwplayer/?source=x'},
        '/jwplayer/?source=x': '{"file":"https://pl.farsiplex.buzz/s/e2.1080p.mp4"}',
    }
    const http = {async get(url) {
        const u = new URL(url)
        const body = pages[u.pathname + u.search] ?? pages[u.pathname]
        if (body == null) throw Object.assign(new Error('404'), {status: 404})
        return {status: 200, data: body}
    }}
    const ctx = {env: {ENABLE_FARSIPLEX: '1'}, http}
    const cat = await farsiplexCatalog('series', 'farsiplex_series', {}, ctx)
    assert.deepEqual(cat.metas.map((m) => m.id), ['farsiplex:s:shahrzad'])
    const {meta} = await farsiplexMeta('series', 'farsiplex:s:shahrzad', ctx)
    assert.deepEqual(meta.videos.map((v) => v.id), ['farsiplex:s:shahrzad:1:1', 'farsiplex:s:shahrzad:1:2'])
    const streams = await farsiplexStreams('series', 'farsiplex:s:shahrzad:1:2', ctx)
    assert.deepEqual(streams.map((s) => s.url), ['https://pl.farsiplex.buzz/s/e2.1080p.mp4'])
})

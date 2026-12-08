import assert from 'node:assert/strict'
import test from 'node:test'
import {f2turkishCatalog, f2turkishMeta, f2turkishStreams} from '../src/providers/f2turkish.js'

test('F2Media Turkish: catalog from REST, episodes and files from the series page', async () => {
    const http = {async get(url) {
        const u = new URL(url)
        if (u.pathname.endsWith('/categories')) return {data: [{id: 7}]}
        if (u.pathname.endsWith('/wp/v2/series')) return {data: [{slug: 'kurulus-osman', title: {rendered: 'دانلود سریال Kurulus Osman'}}]}
        if (u.pathname === '/series/kurulus-osman/') return {data: '<meta property="og:title" content="Kurulus Osman - F2M"><a href="https://dl.x/Kurulus.Osman.S01E01.1080p.Farsi.Dubbed.mkv">1</a><a href="https://dl.x/Kurulus.Osman.S01E02.720p.Farsi.Dubbed.mkv">2</a>'}
        throw new Error('404')
    }}
    const ctx = {env: {ENABLE_F2TURKISH: '1'}, http}
    const {metas} = await f2turkishCatalog('series', 'f2turkish_series', {}, ctx)
    assert.deepEqual(metas.map((m) => [m.id, m.name]), [['f2turkish:kurulus-osman', 'Kurulus Osman']])
    const {meta} = await f2turkishMeta('series', 'f2turkish:kurulus-osman', ctx)
    assert.deepEqual(meta.videos.map((v) => v.id), ['f2turkish:kurulus-osman:1:1', 'f2turkish:kurulus-osman:1:2'])
    const streams = await f2turkishStreams('series', 'f2turkish:kurulus-osman:1:2', ctx)
    assert.equal(streams.length, 1)
    assert.equal(streams[0].audioType, 'dubbed')
})

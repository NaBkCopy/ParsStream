import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'

import {createLinkChecker} from '../src/node/link-check.js'
import {mergeTelegramStreams} from '../src/node/server.js'

async function withServer(fn) {
    const hits = []
    const server = http.createServer((req, res) => {
        hits.push(`${req.url} ${req.headers.range || ''}`)
        if (req.url.startsWith('/ok')) { res.writeHead(206, {'content-type': 'video/x-matroska', 'content-range': 'bytes 0-0/734003200'}); return res.end('x') }
        if (req.url.startsWith('/redirect')) { res.writeHead(302, {location: '/ok-after-redirect.mkv'}); return res.end() }
        if (req.url.startsWith('/html')) { res.writeHead(200, {'content-type': 'text/html'}); return res.end('<html>login</html>') }
        if (req.url.startsWith('/playlist.m3u8')) { res.writeHead(200, {'content-type': 'text/html'}); return res.end('#EXTM3U') }
        if (req.url.startsWith('/slow')) return setTimeout(() => { res.writeHead(200); res.end('x') }, 1500)
        if (req.url.startsWith('/referer') && req.headers.referer !== 'https://site/') { res.writeHead(404); return res.end() }
        if (req.url.startsWith('/geo')) { res.writeHead(403); return res.end() }
        if (req.url.startsWith('/referer')) { res.writeHead(206, {'content-type': 'video/mp4', 'content-range': 'bytes 0-0/734003200'}); return res.end('x') }
        res.writeHead(404); res.end()
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    try { return await fn(`http://127.0.0.1:${server.address().port}`, hits) } finally { server.close() }
}

test('keeps links that answer with video or don\'t answer in time, hides 404 and web pages', () => withServer(async (base, hits) => {
    const checker = createLinkChecker({timeoutMs: 300})
    const streams = [
        {title: 'good', url: `${base}/ok.mkv`},
        {title: 'redirect', url: `${base}/redirect.mkv`},
        {title: 'missing', url: `${base}/missing.mkv`},
        {title: 'login page', url: `${base}/html.mkv`},
        {title: 'hls', url: `${base}/playlist.m3u8`},
        {title: 'slow', url: `${base}/slow.mkv`},
        {title: 'needs referer', url: `${base}/referer.mp4`, behaviorHints: {proxyHeaders: {request: {Referer: 'https://site/'}}}},
        {title: 'torrent', infoHash: 'abc'},
        {title: 'telegram', url: `${base}/tg/v/abc/x.mkv`},
    ]
    const kept = await checker.filter(streams, {skip: (s) => /\/tg\/v\//.test(s.url)})
    assert.deepEqual(kept.map((s) => s.title), ['good', 'redirect', 'hls', 'slow', 'needs referer', 'torrent', 'telegram'])
    assert.ok(hits.filter((h) => !h.includes('.m3u8')).every((h) => h.endsWith('bytes=0-0')), 'only one byte is asked for (playlists are read whole, they are small)')
    assert.ok(!hits.some((h) => h.startsWith('/tg/')), 'Telegram links are not checked')
}))

test('results are remembered, so the second open costs no requests', () => withServer(async (base, hits) => {
    const checker = createLinkChecker({timeoutMs: 300})
    const streams = [{url: `${base}/ok.mkv`}, {url: `${base}/missing.mkv`}]
    await checker.filter(streams)
    const n = hits.length
    assert.equal((await checker.filter(streams)).length, 1)
    assert.equal(hits.length, n)
}))

test('a site that keeps failing is skipped for a while', () => withServer(async (base, hits) => {
    const checker = createLinkChecker({timeoutMs: 300, hostDownAfter: 3})
    await checker.filter([{url: `${base}/a.mkv`}, {url: `${base}/b.mkv`}, {url: `${base}/c.mkv`}])
    const n = hits.length
    assert.equal((await checker.filter([{url: `${base}/ok-new.mkv`}])).length, 0)
    assert.equal(hits.length, n, 'no request to a site that is down')
}))

test('links not checked within the time budget are kept', () => withServer(async (base) => {
    const checker = createLinkChecker({timeoutMs: 2000, budgetMs: 100})
    assert.equal((await checker.filter([{url: `${base}/slow.mkv`}])).length, 1)
}))

test('stream response: Telegram first, dead links gone, the rest shown when Telegram has nothing', () => withServer(async (base) => {
    const checker = createLinkChecker({timeoutMs: 300})
    const body = {streams: [{title: 'ok', url: `${base}/ok.mkv`}, {title: 'dead', url: `${base}/missing.mkv`}]}
    const make = () => new Response(JSON.stringify(body), {headers: {'content-type': 'application/json'}})
    const withTg = await (await mergeTelegramStreams(make(), Promise.resolve([{title: 'tg', url: 'https://me/tg/v/abc/x.mkv'}]), {checker})).json()
    assert.deepEqual(withTg.streams.map((s) => s.title), ['tg', 'ok'])
    const noTg = await (await mergeTelegramStreams(make(), Promise.resolve([]), {checker})).json()
    assert.deepEqual(noTg.streams.map((s) => s.title), ['ok'])
    const failedTg = await (await mergeTelegramStreams(make(), Promise.reject(new Error('x')), {checker})).json()
    assert.deepEqual(failedTg.streams.map((s) => s.title), ['ok'])
}))

test('403 (often a region block) and timeouts keep the link and do not mark the site down', () => withServer(async (base) => {
    const checker = createLinkChecker({timeoutMs: 200, hostDownAfter: 2})
    const dropped = []
    const kept = await checker.filter([{url: `${base}/geo1.mkv`}, {url: `${base}/geo2.mkv`}, {url: `${base}/slow.mkv`}, {url: `${base}/ok.mkv`}], {onDrop: (s, why) => dropped.push(why)})
    assert.equal(kept.length, 4)
    assert.deepEqual(dropped, [])
    const gone = []
    await checker.filter([{url: `${base}/missing.mkv`}], {onDrop: (s, why) => gone.push(why)})
    assert.deepEqual(gone, ['http 404'])
}))

test('503 (busy server) keeps the link and does not mark the site down', async () => {
    const fetcher = async () => new Response('busy', {status: 503})
    const checker = createLinkChecker({fetcher, hostDownAfter: 1})
    const dropped = []
    const kept = await checker.filter([{url: 'https://busy.example/a.mkv'}, {url: 'https://busy.example/b.mkv'}], {onDrop: (s, why) => dropped.push(why)})
    assert.equal(kept.length, 2)
    assert.deepEqual(dropped, [])
    assert.equal(checker.stats().hostsDown, 0)
})

test('never more than 2 checks at once against one host', async () => {
    let now = 0
    let peak = 0
    const fetcher = async () => {
        peak = Math.max(peak, ++now)
        await new Promise((r) => setTimeout(r, 30))
        now--
        return new Response('x', {status: 206, headers: {'content-type': 'video/mp4'}})
    }
    const checker = createLinkChecker({fetcher})
    const streams = Array.from({length: 6}, (_, i) => ({url: `https://one.example/${i}.mkv`}))
    assert.equal((await checker.filter(streams)).length, 6)
    assert.equal(peak, 2)
})

// A fake fetcher answering by URL; each answer is [status, headers, body] or a function.
function fakeFetcher(routes) {
    return async (url) => {
        const r = routes[url]
        if (!r) return new Response('', {status: 404})
        if (typeof r === 'function') return r()
        const [status, headers = {}, body = 'x'] = r
        const res = new Response(body, {status, headers})
        Object.defineProperty(res, 'url', {value: url})
        return res
    }
}

async function verdicts(routes, urls) {
    const checker = createLinkChecker({fetcher: fakeFetcher(routes), hostDownAfter: 100})
    const why = {}
    const kept = await checker.filter(urls.map((url) => ({url})), {onDrop: (st, w) => { why[st.url] = w }})
    return {kept: kept.map((st) => st.url), why}
}

test('tiny files, error messages and broken playlists are hidden; real video and working playlists stay', async () => {
    const B = 'https://cdn.example'
    const routes = {
        [`${B}/big.mkv`]: [206, {'content-type': 'video/x-matroska', 'content-range': 'bytes 0-0/734003200'}],
        [`${B}/tiny.mp4`]: [206, {'content-type': 'video/mp4', 'content-range': 'bytes 0-0/1520'}],
        [`${B}/json.mkv`]: [200, {'content-type': 'application/json'}, '{"error":"not found"}'],
        [`${B}/nosize.mkv`]: [206, {'content-type': 'application/octet-stream'}],
        [`${B}/fake.m3u8`]: [200, {'content-type': 'text/html'}, '<html>gone</html>'],
        [`${B}/master.m3u8`]: [200, {'content-type': 'application/vnd.apple.mpegurl'}, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv/index.m3u8\n'],
        [`${B}/v/index.m3u8`]: [200, {'content-type': 'application/vnd.apple.mpegurl'}, '#EXTM3U\n#EXTINF:6,\nseg0.ts\n'],
        [`${B}/v/seg0.ts`]: [206, {'content-type': 'video/mp2t', 'content-range': 'bytes 0-0/1000'}],
        [`${B}/broken.m3u8`]: [200, {'content-type': 'application/vnd.apple.mpegurl'}, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmissing/index.m3u8\n'],
    }
    const urls = Object.keys(routes).filter((u) => !u.includes('/v/'))
    const {kept, why} = await verdicts(routes, urls)
    assert.deepEqual(kept, [`${B}/big.mkv`, `${B}/nosize.mkv`, `${B}/master.m3u8`])
    assert.equal(why[`${B}/tiny.mp4`], 'only 1520 bytes, not a video')
    assert.equal(why[`${B}/json.mkv`], 'application/json, not video')
    assert.equal(why[`${B}/fake.m3u8`], 'playlist is not a playlist')
    assert.equal(why[`${B}/broken.m3u8`], 'playlist media: http 404')
})

test('a missing host or refused connection is hidden, a reset connection is kept', async () => {
    const fail = (code) => () => { throw new TypeError('fetch failed', {cause: Object.assign(new Error(code), {code})}) }
    const routes = {
        'https://gone.example/a.mkv': fail('ENOTFOUND'),
        'https://refused.example/a.mkv': fail('ECONNREFUSED'),
        'https://reset.example/a.mkv': fail('ECONNRESET'),
    }
    const {kept, why} = await verdicts(routes, Object.keys(routes))
    assert.deepEqual(kept, ['https://reset.example/a.mkv'])
    assert.equal(why['https://gone.example/a.mkv'], 'network: ENOTFOUND')
    assert.equal(why['https://refused.example/a.mkv'], 'network: ECONNREFUSED')
})

test('403/503 with an HTML error page are hidden, a bare 403 is kept', async () => {
    const routes = {
        'https://geo.example/a.mkv': [503, {'content-type': 'text/html'}, '<html>Service Unavailable</html>'],
        'https://nginx.example/a.mkv': [403, {'content-type': 'text/html'}, '<html>403 Forbidden</html>'],
        'https://bare.example/a.mkv': () => new Response(null, {status: 403}),
    }
    const {kept, why} = await verdicts(routes, Object.keys(routes))
    assert.deepEqual(kept, ['https://bare.example/a.mkv'])
    assert.equal(why['https://geo.example/a.mkv'], 'http 503 error page')
    assert.equal(why['https://nginx.example/a.mkv'], 'http 403 error page')
})

test('onVerdict reports each link as its answer comes in', async () => {
    const fetcher = async (u) => (String(u).includes('dead')
        ? new Response('no', {status: 404})
        : new Response(new Uint8Array(1), {status: 206, headers: {'content-type': 'video/mp4', 'content-range': 'bytes 0-0/9999999'}}))
    const seen = []
    const kept = await createLinkChecker({fetcher}).filter([{url: 'https://a.example/ok.mp4'}, {url: 'https://b.example/dead.mp4'}], {onVerdict: (s, ok) => seen.push([s.url, ok])})
    assert.deepEqual(kept.map((s) => s.url), ['https://a.example/ok.mp4'])
    assert.deepEqual(seen.sort(), [['https://a.example/ok.mp4', true], ['https://b.example/dead.mp4', false]])
})

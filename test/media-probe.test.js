import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import {spawnSync} from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'

import {createMediaProbe, matchCode, parseMatroska, roundFps} from '../src/node/media-probe.js'
import {addDubSubtitles, mergeTelegramStreams, parseSubtitlePath} from '../src/node/server.js'
import {createLinkChecker} from '../src/node/link-check.js'

// ---- a tiny Matroska writer ----
function vintSize(n) {
    for (let len = 1; len <= 8; len++) {
        if (n < 2 ** (7 * len) - 1) {
            const b = Buffer.alloc(len)
            let v = n
            for (let i = len - 1; i >= 0; i--) { b[i] = v & 0xff; v = Math.floor(v / 256) }
            b[0] |= 0x80 >> (len - 1)
            return b
        }
    }
    throw new Error('too big')
}
function idBuf(id) { const hex = id.toString(16); return Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex') }
const el = (id, ...parts) => { const data = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p)))); return Buffer.concat([idBuf(id), vintSize(data.length), data]) }
const uint = (id, v, len = 4) => { const b = Buffer.alloc(len); b.writeUIntBE(v, 0, len); return el(id, b) }
const str = (id, s) => el(id, Buffer.from(s))
const flt = (id, v) => { const b = Buffer.alloc(8); b.writeDoubleBE(v); return el(id, b) }

function buildMkv({subs = null, durationMs = 5_400_000, audioCodec = 'A_EAC3', channels = 6, fpsDur = 41708333, height = 1080} = {}) {
    const tracks = [
        el(0xAE, uint(0xD7, 1, 1), uint(0x83, 1, 1), str(0x86, 'V_MPEGH/ISO/HEVC'), uint(0x23E383, fpsDur), el(0xE0, uint(0xB0, 1920, 2), uint(0xBA, height, 2))),
        el(0xAE, uint(0xD7, 2, 1), uint(0x83, 2, 1), str(0x86, audioCodec), str(0x22B59C, 'per'), el(0xE1, uint(0x9F, channels, 1))),
    ]
    if (subs) tracks.push(el(0xAE, uint(0xD7, 3, 1), uint(0x83, 17, 1), str(0x86, 'S_TEXT/UTF8'), str(0x22B59C, 'per')))
    const info = el(0x1549A966, uint(0x2AD7B1, 1_000_000), flt(0x4489, durationMs))
    const tracksEl = el(0x1654AE6B, ...tracks)
    // clusters: one per subtitle line, with filler "video" so lines sit far apart
    const clusters = []
    const cuePoints = []
    let offset = 0
    const seekHeadSize = 40
    const headerLen = () => seekHeadSize + info.length + tracksEl.length
    for (const [i, line] of (subs || []).entries()) {
        // video block; the first one plays at 0 (relative time -line.at in a cluster starting at line.at)
        const rel = Buffer.alloc(2); rel.writeInt16BE(i === 0 ? -line.at : 0)
        const filler = el(0xA3, Buffer.concat([Buffer.from([0x81]), rel, Buffer.from([0x80]), Buffer.alloc(20_000, i)]))
        const block = el(0xA0, el(0xA1, Buffer.concat([Buffer.from([0x83, 0, 0, 0]), Buffer.from(line.text)])), uint(0x9B, line.dur, 2))
        const ts = uint(0xE7, line.at)
        const clusterData = Buffer.concat([ts, filler, block])
        const cluster = Buffer.concat([idBuf(0x1F43B675), vintSize(clusterData.length), clusterData])
        const clusterHeaderLen = cluster.length - clusterData.length
        // CueRelativePosition counts from the start of the cluster's data (after its ID and size)
        void clusterHeaderLen
        cuePoints.push(el(0xBB, uint(0xB3, line.at), el(0xB7, uint(0xF7, 3, 1), uint(0xF1, 0), uint(0xF0, ts.length + filler.length))))
        clusters.push({cluster, at: offset})
        offset += cluster.length
    }
    if (!subs) clusters.push({cluster: el(0x1F43B675, uint(0xE7, 0), el(0xA3, Buffer.alloc(5000))), at: 0})
    const clusterBytes = Buffer.concat(clusters.map((c) => c.cluster))
    const cuesPos = headerLen() + clusterBytes.length
    // fix cluster positions now that the header length is known
    const fixedCues = (subs || []).map((line, i) => el(0xBB, uint(0xB3, line.at), el(0xB7, uint(0xF7, 3, 1), uint(0xF1, headerLen() + clusters[i].at), uint(0xF0, readRel(cuePoints[i])))))
    const cues = el(0x1C53BB6B, ...fixedCues)
    let seekHead = el(0x114D9B74, el(0x4DBB, el(0x53AB, idBuf(0x1C53BB6B)), uint(0x53AC, cuesPos)))
    seekHead = Buffer.concat([seekHead, el(0xEC, Buffer.alloc(seekHeadSize - seekHead.length - 2))]) // Void pad
    assert.equal(seekHead.length, seekHeadSize)
    const segData = Buffer.concat([seekHead, info, tracksEl, clusterBytes, subs ? cues : Buffer.alloc(0)])
    const ebml = el(0x1A45DFA3, str(0x4282, 'matroska'))
    return Buffer.concat([ebml, idBuf(0x18538067), vintSize(segData.length), segData])
}
function readRel(cuePoint) { return cuePoint.readUInt32BE(cuePoint.length - 4) }

async function withFiles(files, fn) {
    const hits = []
    const server = http.createServer((req, res) => {
        const body = files[req.url.split('?')[0]]
        if (!body) { res.writeHead(404); return res.end() }
        const m = String(req.headers.range || '').match(/bytes=(\d+)-(\d+)/)
        hits.push(req.url)
        if (!m) { res.writeHead(200, {'content-type': 'video/x-matroska', 'content-length': body.length}); return res.end(body) }
        const start = Number(m[1]), end = Math.min(Number(m[2]), body.length - 1)
        res.writeHead(206, {'content-type': 'video/x-matroska', 'content-range': `bytes ${start}-${end}/${body.length}`})
        res.end(body.subarray(start, end + 1))
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'))
    try { return await fn(`http://127.0.0.1:${server.address().port}`, dir, hits) } finally { server.close(); fs.rmSync(dir, {recursive: true, force: true}) }
}

const LINES = [
    {at: 1000, dur: 1500, text: 'سلام'},
    {at: 4000, dur: 1200, text: 'خوبی؟'},
    {at: 9000, dur: 2000, text: 'بریم'},
    {at: 15000, dur: 1000, text: 'باشه'},
    {at: 20000, dur: 1800, text: 'تمام'},
    {at: 26000, dur: 1800, text: 'پایان'},
]

test('helpers: fps rounding and stable match codes', () => {
    assert.equal(roundFps(1e9 / 41708333), 23.976)
    assert.equal(roundFps(25.0001), 25)
    assert.match(matchCode('a.mkv', 100), /^CS-[0-9a-z]{6}$/)
    assert.equal(matchCode('A.mkv', 100), matchCode('a.mkv', 100))
    assert.notEqual(matchCode('a.mkv', 100), matchCode('a.mkv', 101))
})

test('reads tracks, length and frame rate from a Matroska header', () => {
    const m = parseMatroska(buildMkv({subs: LINES}))
    assert.equal(m.tracks.length, 3)
    assert.equal(Math.round(m.durationSec), 5400)
    assert.equal(m.tracks[2].type, 17)
})

test('labels streams, adds hints, and builds a dub-matched subtitle from the SoftSub copy', () => withFiles({
    '/Movie.2020.1080p.Dubbed.mkv': buildMkv({durationMs: 30_000}),
    '/Movie.2020.1080p.SoftSub.mkv': buildMkv({subs: LINES, durationMs: 30_000}),
}, async (base, dir, hits) => {
    const probe = createMediaProbe({dir, headerBytes: 4096})
    const streams = [
        {title: 'دوبله فارسی 1080p', url: `${base}/Movie.2020.1080p.Dubbed.mkv`},
        {title: 'زیرنویس فارسی 1080p', url: `${base}/Movie.2020.1080p.SoftSub.mkv`},
        {title: 'torrent', infoHash: 'abc'},
    ]
    const out = await probe.enrich(streams, {titleId: 'tt1', budgetMs: 3000})
    const dub = out[0]
    assert.match(dub.title, /🎬 Video \+ audio · 1080p/)
    assert.match(dub.title, /1080p HEVC · DD\+ 5\.1 · 23\.976fps · 1m · Audio: fa/)
    assert.match(dub.title, /🔗CS-[0-9a-z]{6}/)
    assert.equal(dub.behaviorHints.filename, 'Movie.2020.1080p.Dubbed.mkv')
    assert.equal(dub.behaviorHints.parsstream.audio[0].codec, 'DD+')
    assert.match(out[1].title, /Subs: inside \(fa\)/)
    assert.match(dub.title, /Subs: none/)
    assert.equal(out[2], streams[2])

    await probe.idle()
    const code = dub.behaviorHints.parsstream.code
    const srt = String(probe.readSubtitle(code))
    assert.match(srt, /^1\n00:00:01,000 --> 00:00:02,500\nسلام/)
    assert.equal((srt.match(/-->/g) || []).length, 6)
    // never downloaded the SoftSub file whole: every read was a small range
    assert.ok(hits.length < 30)

    const size = dub.behaviorHints.videoSize
    const forFile = probe.subtitlesFor('tt1', {filename: 'Movie.2020.1080p.Dubbed.mkv', videoSize: size}, 'https://x')
    assert.equal(forFile.length, 1)
    assert.equal(forFile[0].url, `https://x/dubsub/${code}.srt`)
    assert.match(forFile[0].lang, new RegExp(`^Persian · Dub · 🔗${code}$`))
    assert.equal(probe.subtitlesFor('tt1', {filename: 'Other.mkv', videoSize: 5}).length, 0)
    assert.equal(probe.subtitlesFor('tt1').length, 1)

    // second listing: the label says a matched subtitle exists, nothing is read again
    const before = hits.length
    const again = await probe.enrich(streams, {titleId: 'tt1', budgetMs: 100})
    assert.match(again[0].title, /Subs: external \(fa\) · 🔗CS-/)
    assert.deepEqual(again[0].behaviorHints.parsstream.subs, {inside: [], external: [{lang: 'fa', id: `parsstream:${code}`}]})
    assert.equal(hits.length, before)
}))

test('skips extraction when the dubbed file already has subtitles', () => withFiles({
    '/Show.Dubbed.mkv': buildMkv({subs: LINES, durationMs: 30_000}),
    '/Show.SoftSub.mkv': buildMkv({subs: LINES, durationMs: 30_000}),
}, async (base, dir) => {
    const probe = createMediaProbe({dir, headerBytes: 4096})
    const out = await probe.enrich([
        {title: 'Dubbed', url: `${base}/Show.Dubbed.mkv`},
        {title: 'SoftSub', url: `${base}/Show.SoftSub.mkv`},
    ], {titleId: 'tt2', budgetMs: 3000})
    await probe.idle()
    assert.equal(probe.subtitlesFor('tt2').length, 0)
    assert.match(out[0].title, /Subs: inside \(fa\)/)
}))

test('audio-only dub gets sourceFps from its length', async () => {
    // Build a video-less file by hand: header with only an audio track.
    const audioOnly = (() => {
        const info = el(0x1549A966, uint(0x2AD7B1, 1_000_000), flt(0x4489, 6_000_000 * 23.976 / 25))
        const tracks = el(0x1654AE6B, el(0xAE, uint(0xD7, 1, 1), uint(0x83, 2, 1), str(0x86, 'A_AAC'), str(0x22B59C, 'per'), el(0xE1, uint(0x9F, 2, 1))))
        const seg = Buffer.concat([info, tracks, el(0x1F43B675, uint(0xE7, 0))])
        return Buffer.concat([el(0x1A45DFA3, str(0x4282, 'matroska')), idBuf(0x18538067), vintSize(seg.length), seg])
    })()
    await withFiles({'/Movie.1080p.mkv': buildMkv({durationMs: 6_000_000}), '/Movie.Dub.mka': audioOnly}, async (base, dir) => {
        const probe = createMediaProbe({dir, headerBytes: 4096})
        const out = await probe.enrich([
            {title: 'video', url: `${base}/Movie.1080p.mkv`},
            {title: 'فایل صوتی دوبله', url: `${base}/Movie.Dub.mka`},
        ], {titleId: 'tt3', budgetMs: 3000})
        const a = out[1]
        assert.match(a.title, /🎧 Audio only · AAC 2\.0 · 25fps · 1h36m · Audio: fa/)
        assert.equal(a.behaviorHints.parsstream.audioOnly, true)
        assert.equal(a.behaviorHints.parsstream.sourceFps, 25)
        assert.equal(a.behaviorHints.parsstream.fpsSource, 'length')
    })
})

test('server helpers: subtitle path parsing, merging, and enrichment in the stream merge', async () => {
    assert.deepEqual(parseSubtitlePath('/subtitles/series/tt1%3A1%3A2/filename=a.mkv&videoSize=99.json'), {type: 'series', id: 'tt1:1:2', extra: {filename: 'a.mkv', videoSize: 99}})
    assert.deepEqual(parseSubtitlePath('/p1abc/subtitles/movie/tt1.json'), {type: 'movie', id: 'tt1', extra: {filename: '', videoSize: 0}})
    const merged = await addDubSubtitles(new Response(JSON.stringify({subtitles: [{id: 'os'}]}), {status: 200}), [{id: 'parsstream:CS-aaaaaa'}])
    assert.deepEqual((await merged.json()).subtitles.map((s) => s.id), ['parsstream:CS-aaaaaa', 'os'])

    const fakeProbe = {enrich: async (streams) => streams.map((s) => ({...s, title: `${s.title}\nfacts`}))}
    const res = await mergeTelegramStreams(new Response(JSON.stringify({streams: [{title: 'a', url: 'http://h/a.mkv'}]}), {status: 200}), [], {probe: fakeProbe})
    assert.equal((await res.json()).streams[0].title, 'a\nfacts')
})

// ---- real files made with ffmpeg (test/fixtures/media), checked against ffprobe ----
const FIX = new URL('./fixtures/media/', import.meta.url)
const fixture = (name) => fs.readFileSync(new URL(name, FIX))
async function withFixtures(fn, {ignoreRange = false, delayMs = 0, delayFrom = 0} = {}) {
    const files = {}
    for (const f of ['dub.mkv', 'softsub.mkv', 'softsub-ass.mkv', 'end.mp4']) files[`/${f}`] = fixture(f)
    const sent = {bytes: 0}
    let n = 0
    const server = http.createServer(async (req, res) => {
        if (delayMs && ++n > delayFrom) await new Promise((r) => setTimeout(r, delayMs))
        const body = files[req.url.split('?')[0]]
        if (!body) { res.writeHead(404); return res.end() }
        const m = String(req.headers.range || '').match(/bytes=(\d+)-(\d+)/)
        if (!m || ignoreRange) { sent.bytes += body.length; res.writeHead(200, {'content-type': 'video/x-matroska', 'content-length': body.length}); return res.end(body) }
        const start = Number(m[1]), end = Math.min(Number(m[2]), body.length - 1)
        sent.bytes += end - start + 1
        res.writeHead(206, {'content-type': 'video/x-matroska', 'content-range': `bytes ${start}-${end}/${body.length}`})
        res.end(body.subarray(start, end + 1))
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'))
    try { return await fn(`http://127.0.0.1:${server.address().port}`, dir, sent) } finally { server.close(); fs.rmSync(dir, {recursive: true, force: true}) }
}

test('header facts of ffmpeg-made files match ffprobe', () => withFixtures(async (base, dir) => {
    const probe = createMediaProbe({dir})
    const dub = (await probe.probe(`${base}/dub.mkv`)).info
    assert.deepEqual([dub.container, dub.video.codec, dub.video.width, dub.video.height, dub.video.fps], ['mkv', 'H.264', 64, 48, 23.976])
    assert.deepEqual(dub.audio.map((a) => [a.codec, a.channels]), [['DD+', 6]])
    assert.equal(Math.round(dub.durationSec), 10)
    const soft = (await probe.probe(`${base}/softsub.mkv`)).info
    assert.deepEqual(soft.subs.map((s) => [s.format, s.lang]), [['srt', 'fa']])
    const ass = (await probe.probe(`${base}/softsub-ass.mkv`)).info
    assert.deepEqual(ass.subs.map((s) => [s.format, s.lang]), [['ass', 'fa']])
    const mp4 = (await probe.probe(`${base}/end.mp4`)).info // index (moov) after the media
    assert.deepEqual([mp4.container, mp4.video.fps, mp4.audio[0].codec, mp4.audio[0].channels, Math.round(mp4.durationSec)], ['mp4', 25, 'DD+', 6, 10])
}))

test('broken or hostile headers never freeze the server (fuzz, in a child process with a time limit)', () => {
    // One corrupted size field used to make a number read loop ~2^56 times on the main thread.
    const script = `
        import fs from 'node:fs'
        import {parseMatroska, parseCues, parseBlockAt} from ${JSON.stringify(new URL('../src/node/media-probe.js', import.meta.url).href)}
        const head = fs.readFileSync(${JSON.stringify(fileURLToPath(new URL('softsub.mkv', FIX)))})
        let seed = 7
        const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31
        // A TimestampScale that claims to be 2^56 bytes long.
        const i = head.indexOf(Buffer.from([0x2A, 0xD7, 0xB1]))
        const huge = Buffer.concat([head.subarray(0, i + 3), Buffer.from([0x01, 0, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]), head.subarray(i + 4)])
        try { parseMatroska(huge) } catch {}
        for (let n = 0; n < head.length; n += 3) { try { parseMatroska(head.subarray(0, n)) } catch {} }
        for (let i = 0; i < 3000; i++) {
            const b = Buffer.from(head)
            for (let k = 0; k < 1 + (i % 40); k++) b[Math.floor(rnd() * b.length)] = Math.floor(rnd() * 256)
            try { parseMatroska(b) } catch {}
            try { parseCues(b.subarray(6285), 3) } catch {}
            try { parseBlockAt(b.subarray(Math.floor(rnd() * b.length))) } catch {}
        }
        console.log('done')`
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {timeout: 20_000, encoding: 'utf8'})
    assert.equal(r.signal, null, 'parser hung')
    assert.match(r.stdout, /done/)
})

test('extracts the Persian track from ffmpeg-made SoftSub files (SRT and ASS), reading only small pieces', async () => {
    for (const soft of ['softsub.mkv', 'softsub-ass.mkv']) {
        await withFixtures(async (base, dir, sent) => {
            const probe = createMediaProbe({dir})
            const out = await probe.enrich([
                {title: 'دوبله فارسی', url: `${base}/dub.mkv`},
                {title: 'زیرنویس فارسی', url: `${base}/${soft}`},
            ], {titleId: 'tt7', budgetMs: 3000})
            await probe.idle()
            const code = out[0].behaviorHints.parsstream.code
            const srt = String(probe.readSubtitle(code) || '')
            assert.equal((srt.match(/-->/g) || []).length, 6, `${soft}: ${srt}`)
            // The source .srt's times, measured from the first video frame. softsub-ass.mkv is a
            // remux whose video starts at 128 ms (ffprobe), so its raw times are 128 ms later.
            assert.match(srt, /^1\n00:00:00,500 --> 00:00:01,500\nسلام دنیا\n/)
            assert.match(srt, /00:00:02,000 --> 00:00:03,200\nخط دوم\nبا دو سطر\n/)
            assert.match(srt, /00:00:08,500 --> 00:00:09,500\nپایان/)
            const extraction = sent.bytes - fixture('dub.mkv').length - fixture(soft).length // after the two header reads
            assert.ok(extraction < 6 * 4096 + 1024, `extraction read ${extraction} bytes`) // ~4 KB per line
        })
    }
})

test('a server that ignores Range is never downloaded in full', () => withFixtures(async (base, dir, sent) => {
    // end.mp4 keeps its index after the media, so reading it needs reads past byte 0.
    const probe = createMediaProbe({dir, headerBytes: 4096})
    const r = await probe.probe(`${base}/end.mp4`)
    const size = fixture('end.mp4').length
    assert.equal(r.info, null)
    assert.match(r.why, /range not supported/)
    assert.ok(sent.bytes <= 2 * size, `sent ${sent.bytes}`)
    // ...and the first read already stops after headerBytes (the socket may hold a little more)
}, {ignoreRange: true}))

test('Telegram streams: index info shows at once, the header read uses the direct link, the audio-source link stays plain', async () => {
    const {setMediaSeed} = await import('../src/node/media-probe.js')
    await withFixtures(async (base, dir) => {
        const hits = []
        const fetcher = (u, init) => { hits.push({url: String(u), probe: init.headers['x-parsstream-probe']}); return fetch(u, init) }
        const probe = createMediaProbe({dir, fetcher})
        const seed = {fileName: 'Inception.2010.Dubbed.mkv', size: 46_000, durationSec: 8888, mimeType: 'video/x-matroska', probeUrl: `${base}/dub.mkv`}
        const relay = setMediaSeed({title: 'Telegram دوبله', url: 'http://127.0.0.1:1/tg/v/AAAAAAAAAAAAAAAAAAAAAAAA/x.mkv', behaviorHints: {filename: 'Inception.2010.Dubbed.mkv', videoSize: 46_000}}, seed)
        const direct = setMediaSeed({title: 'Telegram دوبله\n🎧 Direct link (use as audio source)', url: `${base}/dub.mkv`}, {...seed, plain: true})
        // nothing read yet: label from the index only, no "Subs: none" guess
        const quick = await probe.enrich([relay, direct], {titleId: 'tt8', budgetMs: 0})
        assert.match(quick[0].title, /\n🎬 Video \+ audio · 2h28m · 🔗CS-[0-9a-z]{6}$/)
        assert.equal(quick[0].behaviorHints.parsstream.partial, true)
        await probe.probe(seed.probeUrl) // joins the read the first call started
        const out = await probe.enrich([relay, direct], {titleId: 'tt8', budgetMs: 0})
        assert.match(out[0].title, /DD\+ 5\.1 · 23\.976fps/)
        assert.equal(out[0].behaviorHints.parsstream.code, out[1].title.match(/🔗(CS-\w+)/)[1], 'relay and direct link share one code')
        assert.equal(out[1].behaviorHints, undefined, 'the audio-source link gets no behaviorHints')
        assert.ok(hits.every((h) => !h.url.includes('/tg/v/')), 'Telegram relay not used when a direct link exists')
    })
})

test('Telegram relay reads: one at a time, marked so the relay never refreshes a link for them', async () => {
    let active = 0, peak = 0
    const seen = []
    const fetcher = async (u, init) => {
        seen.push(init.headers['x-parsstream-probe'])
        active++; peak = Math.max(peak, active)
        await new Promise((r) => setTimeout(r, 30))
        active--
        return new Response('nope', {status: 404})
    }
    const probe = createMediaProbe({fetcher})
    await probe.enrich(['a', 'b', 'c', 'd'].map((x) => ({title: 'tg', url: `http://127.0.0.1:7000/tg/v/${x.repeat(24)}/f.mkv`})), {budgetMs: 1000})
    assert.equal(peak, 1)
    assert.deepEqual(seen, ['1', '1', '1', '1'])
})

test('audio-only Telegram dub gets its frame rate from the index length, before any header read', async () => {
    const {setMediaSeed} = await import('../src/node/media-probe.js')
    await withFiles({'/Movie.1080p.mkv': buildMkv({durationMs: 6_000_000})}, async (base, dir) => {
        const probe = createMediaProbe({dir, headerBytes: 4096})
        // a 23.976 fps video of 100 min; Telegram says the dub audio lasts 5754 s (whole seconds): made for 25 fps
        const relay = 'http://127.0.0.1:1/tg/v/BBBBBBBBBBBBBBBBBBBBBBBB/a.mka'
        const audio = setMediaSeed({title: 'فایل صوتی دوبله', url: relay}, {fileName: 'a.mka', size: 5000, durationSec: Math.round(6000 * 23.976 / 25), mimeType: 'audio/x-matroska', probeUrl: relay})
        const out = await probe.enrich([{title: 'video', url: `${base}/Movie.1080p.mkv`}, audio], {budgetMs: 1500})
        assert.equal(out[1].behaviorHints.parsstream.audioOnly, true)
        assert.equal(out[1].behaviorHints.parsstream.sourceFps, 25)
        assert.equal(out[1].behaviorHints.parsstream.fpsSource, 'length')
        assert.match(out[1].title, /🎧 Audio only · 25fps · 1h36m · 🔗CS-/)
    })
})

test('an interrupted or failed subtitle job is tried again later, not forever skipped', () => withFixtures(async (base, dir) => {
    const code = matchCode('dub.mkv', fixture('dub.mkv').length)
    const hour = 3600_000
    const run = async (state) => {
        fs.writeFileSync(path.join(dir, 'media-probe.json'), JSON.stringify({results: [], subs: [[code, state]], titles: []}))
        fs.rmSync(path.join(dir, 'dubsubs'), {recursive: true, force: true})
        const probe = createMediaProbe({dir})
        await probe.enrich([{title: 'دوبله', url: `${base}/dub.mkv`}, {title: 'زیرنویس', url: `${base}/softsub.mkv`}], {budgetMs: 3000})
        await probe.idle()
        return Boolean(probe.readSubtitle(code))
    }
    assert.equal(await run({status: 'pending', at: Date.now() - 2 * hour}), true, 'left pending by a restart')
    assert.equal(await run({status: 'failed', at: Date.now() - 25 * hour}), true, 'failed a day ago')
    assert.equal(await run({status: 'failed', at: Date.now() - 60_000}), false, 'failed a minute ago: wait')
    assert.equal(await run({status: 'none', at: Date.now() - 8 * 24 * hour}), true, 'no index a week ago')
}))

test('request headers (cookies, referer) are never written to disk', () => withFixtures(async (base, dir) => {
    const probe = createMediaProbe({dir, saveDelayMs: 10})
    await probe.enrich([{title: 'x', url: `${base}/dub.mkv`, behaviorHints: {proxyHeaders: {request: {Cookie: 'session=SECRET123', Referer: 'https://site/'}}}}], {titleId: 'tt1', budgetMs: 3000})
    await new Promise((r) => setTimeout(r, 100))
    const disk = fs.readFileSync(path.join(dir, 'media-probe.json'), 'utf8')
    assert.ok(disk.includes('dub.mkv'), 'index was saved')
    assert.ok(!disk.includes('SECRET123') && !disk.includes('https://site/'))
}))

test('file names with & or + still find their subtitle', () => {
    assert.equal(parseSubtitlePath('/subtitles/movie/tt1/filename=Tom%20%26%20Jerry.mkv&videoSize=99.json').extra.filename, 'Tom & Jerry.mkv')
    assert.equal(parseSubtitlePath('/subtitles/movie/tt1/filename=Movie+Dub.mkv&videoSize=99.json').extra.filename, 'Movie+Dub.mkv')
    assert.equal(parseSubtitlePath('/subtitles/movie/tt1/videoHash=ab&videoSize=5&filename=%D9%81%DB%8C%D9%84%D9%85.mkv.json').extra.filename, 'فیلم.mkv')
})

test('English labels: the SoftSub copy is recognised from "Subtitles: Persian"', () => withFiles({
    '/m1.mkv': fixture('dub.mkv'),
    '/m2.mkv': fixture('softsub.mkv'),
}, async (base, dir) => {
    const probe = createMediaProbe({dir})
    const out = await probe.enrich([
        {title: '🗣️ Audio: Persian dub', url: `${base}/m1.mkv`},
        {title: '💬 Subtitles: Persian', url: `${base}/m2.mkv`},
    ], {titleId: 'tt5', budgetMs: 3000})
    await probe.idle()
    assert.ok(probe.readSubtitle(out[0].behaviorHints.parsstream.code))
}))

test('a compressed subtitle line cannot blow up memory', async () => {
    const {decompress} = await import('../src/node/media-probe.js')
    const zlib = await import('node:zlib')
    assert.equal(String(decompress(zlib.deflateSync(Buffer.from('سلام')), {algo: 0})), 'سلام')
    const bomb = zlib.deflateSync(Buffer.alloc(64 << 20)) // ~64 KB that inflates to 64 MB
    assert.throws(() => decompress(bomb, {algo: 0}))
})

test('a slow site cannot hold the one-at-a-time subtitle queue for long', () => withFixtures(async (base, dir) => {
    const probe = createMediaProbe({dir, extractTimeoutMs: 300})
    const out = await probe.enrich([{title: 'دوبله', url: `${base}/dub.mkv`}, {title: 'زیرنویس', url: `${base}/softsub.mkv`}], {budgetMs: 3000})
    const t0 = Date.now()
    await probe.idle()
    assert.ok(Date.now() - t0 < 1500, `queue held ${Date.now() - t0} ms`)
    assert.equal(probe.readSubtitle(out[0].behaviorHints.parsstream.code), null)
}, {delayMs: 250, delayFrom: 2})) // the two header reads are fast, every later read takes 250 ms

test('stream lists: the file-info wait runs next to the link check, and caching is kept when nothing is pending', () => withFixtures(async (base, dir) => {
    // This link answers at once (header read starts), but the whole check takes 1 s.
    const slowChecker = {filter: async (streams, {onVerdict} = {}) => { streams.forEach((s) => onVerdict?.(s, true)); await new Promise((r) => setTimeout(r, 1000)); return streams }}
    const body = JSON.stringify({streams: [{title: 'a', url: `${base}/dub.mkv`}]})
    const resp = () => new Response(body, {status: 200, headers: {'cache-control': 'public, max-age=90, s-maxage=90'}})
    const probe = createMediaProbe({dir})
    const t0 = Date.now()
    const first = await mergeTelegramStreams(resp(), [], {probe, checker: slowChecker, probeWaitMs: 1500})
    assert.ok(Date.now() - t0 < 1900, `took ${Date.now() - t0} ms (link check 1000 + wait 1500 would be 2500)`)
    void first
    const again = await mergeTelegramStreams(resp(), [], {probe, probeWaitMs: 1500})
    assert.equal(again.headers.get('cache-control'), 'public, max-age=90, s-maxage=90')
    assert.match((await again.json()).streams[0].title, /🔗CS-/)
}, {delayMs: 2500})) // header reads take 2.5 s

test('stored subtitles and lookup tables are capped', () => withFiles({
    '/a.dub.mkv': fixture('dub.mkv'),
    '/b.dub.mkv': fixture('dub.mkv'),
    '/softsub.mkv': fixture('softsub.mkv'),
}, async (base, dir) => {
    const probe = createMediaProbe({dir, maxSubFiles: 1, maxEntries: 3})
    const out = await probe.enrich([
        {title: 'دوبله', url: `${base}/a.dub.mkv`},
        {title: 'دوبله', url: `${base}/b.dub.mkv`},
        {title: 'زیرنویس', url: `${base}/softsub.mkv`},
    ], {titleId: 'tt6', budgetMs: 3000})
    await probe.idle()
    const [a, b] = out.map((s) => s.behaviorHints.parsstream.code)
    assert.equal(probe.readSubtitle(a), null, 'oldest .srt removed')
    assert.ok(probe.readSubtitle(b))
    assert.equal(fs.readdirSync(path.join(dir, 'dubsubs')).length, 1)
    assert.deepEqual(probe.subtitlesFor('tt6').map((s) => s.id), [`parsstream:${b}`])
    assert.ok(probe.stats().codes <= 3)
}))

test('a Telegram file is read once, even after its direct link expires', async () => {
    const {setMediaSeed} = await import('../src/node/media-probe.js')
    const urls = []
    const probe = createMediaProbe({fetcher: async (u) => { urls.push(String(u)); return new Response(fixture('dub.mkv'), {status: 206, headers: {'content-range': `bytes 0-${fixture('dub.mkv').length - 1}/${fixture('dub.mkv').length}`}}) }})
    const seed = {fileName: 'Inception.Dub.mkv', size: fixture('dub.mkv').length, durationSec: 10, mimeType: 'video/x-matroska'}
    const relay = 'http://127.0.0.1:7000/tg/v/AAAAAAAAAAAAAAAAAAAAAAAA/Inception.Dub.mkv'
    await probe.enrich([setMediaSeed({title: 'tg', url: relay}, {...seed, probeUrl: 'https://bot.example/dl/abc?token=1'})], {budgetMs: 1000})
    // hours later the direct link is stale, so the seed points at the relay
    const out = await probe.enrich([setMediaSeed({title: 'tg', url: relay}, {...seed, probeUrl: relay})], {budgetMs: 1000})
    assert.deepEqual(urls, ['https://bot.example/dl/abc?token=1'])
    assert.match(out[0].title, /DD\+ 5\.1/)
})

test('the codec read from the header replaces the file-name guess, so audio format shows once', () => withFixtures(async (base, dir) => {
    const probe = createMediaProbe({dir})
    const out = await probe.enrich([
        {title: '🎬 Source: X\n🔊 Audio format: AAC 2.0\n💾 Size: 1 GB', url: `${base}/dub.mkv`},
        {title: 'no header\n🔊 Audio format: DD+ 5.1', url: `${base}/missing.mkv`},
    ], {budgetMs: 3000})
    assert.doesNotMatch(out[0].title, /Audio format/)
    assert.match(out[0].title, /DD\+ 5\.1/)
    assert.match(out[0].title, /💾 Size: 1 GB/)
    assert.match(out[1].title, /🔊 Audio format: DD\+ 5\.1/) // nothing read: the guess stays
}))

test('a link the dead-link check hides is never read for file info', () => withFixtures(async (base, dir) => {
    const probeCalls = []
    const probe = createMediaProbe({dir, fetcher: (u, init) => { probeCalls.push(String(u)); return fetch(u, init) }})
    const checker = createLinkChecker({timeoutMs: 2000, minBytes: 1})
    const body = JSON.stringify({streams: [{title: 'dub', url: `${base}/dub.mkv`}, {title: 'gone', url: `${base}/gone.mkv`}]})
    const out = await mergeTelegramStreams(new Response(body, {status: 200}), [], {probe, checker, probeWaitMs: 2000})
    const streams = (await out.json()).streams
    assert.deepEqual(streams.map((s) => s.title.split('\n')[0]), ['dub'])
    assert.match(streams[0].title, /🔗CS-/)
    assert.ok(probeCalls.some((u) => u.endsWith('/dub.mkv')))
    assert.ok(!probeCalls.some((u) => u.endsWith('/gone.mkv')), probeCalls.join(' '))
}))

test('a Telegram file whose direct link fails is read through the relay instead', () => withFixtures(async (base, dir) => {
    const {setMediaSeed} = await import('../src/node/media-probe.js')
    const hits = []
    const probe = createMediaProbe({dir, fetcher: (u, init) => { hits.push(String(u)); return fetch(u, init) }})
    const seed = {fileName: 'Film.Dubbed.mkv', size: 46_836, probeUrl: `${base}/direct-gone.mkv`, fallbackUrl: `${base}/dub.mkv`}
    const out = await probe.enrich([setMediaSeed({title: 'tg', url: `${base}/dub.mkv`}, seed)], {budgetMs: 3000})
    assert.match(out[0].title, /1080p|DD\+ 5\.1/)
    assert.deepEqual([...new Set(hits.map((u) => u.replace(base, '')))], ['/direct-gone.mkv', '/dub.mkv'])
}))

test('a site file that answers too slowly is read through the Range relay, and that host goes relay-first', () => withFixtures(async (base, dir) => {
    const relayUrl = 'https://relay.test/api/headread'
    const hits = []
    const fetcher = async (u, init) => {
        const url = String(u)
        hits.push(url.startsWith(relayUrl) ? `relay:${new URL(url).searchParams.get('url')}` : url)
        if (url.startsWith(relayUrl)) return fetch(`${base}/dub.mkv`, init)
        if (url.startsWith('https://slow.example/')) throw Object.assign(new Error('aborted'), {name: 'AbortError'})
        return fetch(u, init)
    }
    const probe = createMediaProbe({dir, fetcher, relayUrl})
    const a = await probe.enrich([{title: 'a', url: 'https://slow.example/a.mkv'}], {budgetMs: 3000})
    assert.match(a[0].title, /DD\+ 5\.1/)
    assert.deepEqual(hits, ['https://slow.example/a.mkv', 'relay:https://slow.example/a.mkv'])
    hits.length = 0
    await probe.enrich([{title: 'b', url: 'https://slow.example/b.mkv'}], {budgetMs: 3000})
    assert.equal(hits[0], 'relay:https://slow.example/b.mkv', 'relay first for a host already known to be slow')
    hits.length = 0
    // A link that needs cookies is never sent through the relay.
    await probe.enrich([{title: 'c', url: 'https://slow.example/c.mkv', behaviorHints: {proxyHeaders: {request: {Cookie: 'x=1'}}}}], {budgetMs: 3000})
    assert.ok(hits.every((h) => !h.startsWith('relay:')), hits.join(' '))
}))

test('Range relay function: only small ranges of media files on public https hosts', async () => {
    const {default: handler, parseRange, allowedTarget} = await import('../src/node/headread.js')
    assert.deepEqual(parseRange('bytes=0-1048575'), {start: 0, end: 1048575})
    for (const bad of ['', 'bytes=0-', 'bytes=8-0', `bytes=0-${18 << 20}`, 'bytes=-5']) assert.equal(parseRange(bad), null, bad)
    for (const bad of ['http://a.example/x.mkv', 'https://127.0.0.1/x', 'https://192.168.1.2/x', 'https://localhost/x', 'https://u:p@a.example/x']) assert.equal(allowedTarget(bad), null, bad)
    assert.ok(allowedTarget('https://dl5.asldl.site/movies/a.mkv'))
    const run = async (url, range, upstream) => {
        const real = globalThis.fetch
        globalThis.fetch = async () => upstream
        const res = {statusCode: 0, headers: {}, chunks: [], setHeader(k, v) { this.headers[k.toLowerCase()] = v }, write(c) { this.chunks.push(c) }, end(c) { if (c) this.chunks.push(Buffer.from(c)); this.done = true }}
        try { await handler({method: 'GET', url: `/api/headread?url=${encodeURIComponent(url)}`, headers: range ? {range} : {}}, res) } finally { globalThis.fetch = real }
        return {status: res.statusCode, body: Buffer.concat(res.chunks), headers: res.headers}
    }
    const file = () => new Response(new Uint8Array(4096).fill(7), {status: 206, headers: {'content-type': 'video/x-matroska', 'content-range': 'bytes 0-99/5000000'}})
    const ok = await run('https://a.example/x.mkv', 'bytes=0-99', file())
    assert.equal(ok.status, 206)
    assert.equal(ok.body.length, 100, 'never more than the range asked for')
    assert.equal(ok.headers['content-range'], 'bytes 0-99/5000000')
    assert.equal((await run('https://a.example/x.mkv', '', file())).status, 416)
    assert.equal((await run('https://a.example/page.mkv', 'bytes=0-99', new Response('<html>', {status: 200, headers: {'content-type': 'text/html'}}))).status, 415)
    assert.equal((await run('https://10.0.0.1/x.mkv', 'bytes=0-99', file())).status, 400)
    assert.equal((await run('https://a.example/page.html', 'bytes=0-99', file())).status, 400, 'media files only')
    const redirect = (to) => new Response(null, {status: 302, headers: {location: to}})
    const hops = []
    const real = globalThis.fetch
    globalThis.fetch = async (u) => { hops.push(String(u)); return hops.length === 1 ? redirect('https://169.254.169.254/latest') : file() }
    const res = {statusCode: 0, setHeader() {}, write() {}, end() {}}
    try { await handler({method: 'GET', url: `/api/headread?url=${encodeURIComponent('https://a.example/x.mkv')}`, headers: {range: 'bytes=0-9'}}, res) } finally { globalThis.fetch = real }
    assert.equal(res.statusCode, 502, 'a redirect into a private network is refused')
    assert.equal(hops.length, 1)
})

test('relayed reads queue per file host, not all behind the relay host', async () => {
    const relayUrl = 'https://relay.test/api/headread'
    let active = 0, peak = 0
    const fetcher = async (u) => {
        if (!String(u).startsWith(relayUrl)) throw Object.assign(new Error('x'), {name: 'AbortError'})
        active++; peak = Math.max(peak, active)
        await new Promise((r) => setTimeout(r, 200))
        active--
        return new Response('nope', {status: 404})
    }
    const probe = createMediaProbe({fetcher, relayUrl})
    await probe.enrich(['a', 'b', 'c', 'd'].map((h) => ({title: h, url: `https://${h}.example/f.mkv`})), {budgetMs: 3000})
    assert.ok(peak >= 3, `peak ${peak}`)
    // Only media files go to the relay.
    const hits = []
    const p2 = createMediaProbe({relayUrl, fetcher: async (u) => { hits.push(String(u)); throw new Error('down') }})
    await p2.enrich([{title: 'x', url: 'https://a.example/watch?id=1'}], {budgetMs: 1000})
    assert.ok(hits.every((h) => !h.startsWith(relayUrl)), hits.join(' '))
})

test('the relay address is taken from MEDIA_PROBE_RELAY_URL or next to the F2Media relay', async () => {
    const {mediaProbeRelay} = await import('../src/node/server.js')
    assert.deepEqual(mediaProbeRelay({F2MEDIA_RELAY_URL: 'https://x.vercel.app/api/f2relay', F2MEDIA_RELAY_KEY: 'k'}), {relayUrl: 'https://x.vercel.app/api/headread', relayKey: 'k'})
    assert.deepEqual(mediaProbeRelay({MEDIA_PROBE_RELAY_URL: 'https://r.example/h', F2MEDIA_RELAY_URL: 'https://x.vercel.app/api/f2relay'}), {relayUrl: 'https://r.example/h', relayKey: ''})
    assert.deepEqual(mediaProbeRelay({MEDIA_PROBE_RELAY_URL: '0', F2MEDIA_RELAY_URL: 'https://x.vercel.app/api/f2relay'}), {})
    assert.deepEqual(mediaProbeRelay({}), {})
})

test('header facts replace the 🔊 and 🎚️ lines guessed from the name; the other lines stay', () => withFixtures(async (base, dir) => {
    const probe = createMediaProbe({dir})
    const title = '🎞️ 1080p Full HD · WEB-DL\n🔊 AAC 2.0\n🎚️ 25 fps\n💾 1 GB\n🎧 Site · Persian Dub'
    const out = await probe.enrich([
        {title, url: `${base}/dub.mkv`},
        {title, url: `${base}/missing.mkv`},
    ], {budgetMs: 3000})
    assert.doesNotMatch(out[0].title, /🔊 AAC 2\.0|🎚️ 25 fps/)
    assert.match(out[0].title, /^🎞️ 1080p Full HD · WEB-DL\n💾 1 GB\n🎧 Site · Persian Dub\n.*DD\+ 5\.1 · 23\.976fps/)
    assert.ok(out[1].title.startsWith(title), 'nothing read: the guesses stay')
}))

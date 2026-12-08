import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, {describe} from 'node:test'

import {
    isDubLabel, isNextLabel, isPrevLabel, isSubLabel, normalizeDigits, parseBareNumber, parseChannelLink, parseEpisodeLabel,
    parseQuality, parseRange, parseSeasonLabel, parseStartLink, parseSxE, titleScore,
} from '../src/telegram/text.js'
import {decide, FlowError, runFlow} from '../src/telegram/engine.js'
import {fillTemplate, loadRecipes, normalizeRecipe} from '../src/telegram/recipe.js'
import {createStore, cacheKey} from '../src/telegram/store.js'
import {createKeyedQueue, createPacer} from '../src/telegram/queue.js'
import {createTelegramIndexer, encodeDirectUrl} from '../src/telegram/indexer.js'
import {createTelegramFromEnv, handleTelegramRequest, parseStreamPath, parseVideoId} from '../src/telegram/http.js'
import {snapshotFromMessage} from '../src/telegram/transport.js'
import {createMockTelegram} from '../test-support/mock-telegram.js'

const samples = JSON.parse(fs.readFileSync(new URL('./fixtures/telegram/samples.json', import.meta.url), 'utf8'))
const recipe = (extra = {}) => normalizeRecipe({name: 'mock', bot: '@MockSearchBot', settleMs: 15, timeouts: {stepMs: 400, flowMs: 6000}, ...extra})
const ctxFor = (query, flags = {}) => ({
    recipe: recipe(), query, bot: 'MockSearchBot', titleChosen: true, seasonChosen: query.season == null, episodeChosen: query.episode == null,
    qualityChosen: false, dubChosen: false, dubSeen: false, joins: 0, pages: 0, rangesPressed: new Set(), lastAction: 'press', ...flags,
})
const fastPacer = () => createPacer({gapMs: 1, jitterMs: 1})

describe('telegram text helpers', () => {
    test('Persian and Arabic digits', () => {
        assert.equal(normalizeDigits('قسمت ۱۲ / ٣٤'), 'قسمت 12 / 34')
    })
    test('season labels incl. Persian ordinals', () => {
        assert.equal(parseSeasonLabel('فصل دوم'), 2)
        assert.equal(parseSeasonLabel('فصل ۴'), 4)
        assert.equal(parseSeasonLabel('Season 3'), 3)
        assert.equal(parseSeasonLabel('سیزن 1'), 1)
        assert.equal(parseSeasonLabel('S05'), 5)
        assert.equal(parseSeasonLabel('اول فصل'), 1)
        assert.equal(parseSeasonLabel('1080p'), null)
    })
    test('episode labels, SxE, bare numbers and ranges', () => {
        assert.equal(parseEpisodeLabel('قسمت ۱۲'), 12)
        assert.equal(parseEpisodeLabel('Episode 7'), 7)
        assert.equal(parseEpisodeLabel('قسمت ۱۳ (پایانی)'), 13)
        assert.deepEqual(parseSxE('Breaking.Bad.S02E05.1080p'), {season: 2, episode: 5})
        assert.deepEqual(parseSxE('2x05'), {season: 2, episode: 5})
        assert.equal(parseBareNumber('۰۵'), 5)
        assert.equal(parseBareNumber('[12]'), 12)
        assert.equal(parseBareNumber('1080p'), null)
        assert.deepEqual(parseRange('قسمت ۲۱ تا ۴۰'), {from: 21, to: 40})
    })
    test('quality', () => {
        assert.equal(parseQuality('1080p WEB-DL'), 1080)
        assert.equal(parseQuality('4K HDR'), 2160)
        assert.equal(parseQuality('کیفیت ۷۲۰'), 720)
        assert.equal(parseQuality('دوبله فارسی'), null)
    })
    test('dub vs sub: subtitles are never a dub', () => {
        assert.ok(isDubLabel('🎙 دوبله فارسی'))
        assert.ok(isDubLabel('Dubbed'))
        assert.ok(isDubLabel('صدای فارسی'))
        assert.ok(!isDubLabel('زیرنویس فارسی'))
        assert.ok(!isDubLabel('دوبله + زیرنویس'))
        assert.ok(isSubLabel('📝 زیرنویس چسبیده'))
        assert.ok(isSubLabel('SoftSub'))
        assert.ok(isSubLabel('Subbed'))
    })
    test('next/prev with RTL arrows', () => {
        assert.ok(isNextLabel('بعدی ⬅️'))
        assert.ok(isNextLabel('صفحه بعد ⬅️'))
        assert.ok(!isNextLabel('➡️ قبلی'))
        assert.ok(isPrevLabel('🔙 بازگشت'))
    })
    test('hand-off and channel links', () => {
        assert.deepEqual(parseStartLink('https://t.me/UploaderFileBot?start=BQADBAAD_xyz-123'), {bot: 'UploaderFileBot', code: 'BQADBAAD_xyz-123'})
        assert.deepEqual(parseStartLink('t.me/FileBot?start=abc'), {bot: 'FileBot', code: 'abc'})
        assert.deepEqual(parseStartLink('tg://resolve?domain=FileBot&start=abc'), {bot: 'FileBot', code: 'abc'})
        assert.equal(parseStartLink('https://t.me/SomeChannel'), null)
        assert.deepEqual(parseChannelLink('https://t.me/SomeMovieChannel'), {username: 'SomeMovieChannel'})
        assert.deepEqual(parseChannelLink('https://t.me/+AbCdEfGhIjKl'), {inviteHash: 'AbCdEfGhIjKl'})
        assert.equal(parseChannelLink('https://t.me/FileBot?start=x'), null)
    })
    test('title score uses the year', () => {
        assert.ok(titleScore('🎬 Dune (۲۰۲۱)', 'Dune', 2021) > titleScore('🎬 Dune (۱۹۸۴)', 'Dune', 2021))
        assert.ok(titleScore('Breaking Bad', 'Breaking Bad', null) >= 0.9)
        assert.equal(titleScore('Shrek 2', 'Dune', null), 0)
    })
    test('search template', () => {
        assert.equal(fillTemplate('{title} {sxe}', {title: 'Show', season: 2, episode: 5}), 'Show S02E05')
        assert.equal(fillTemplate('/search {title}', {title: 'Dune'}), '/search Dune')
    })
})

describe('decide() on saved bot replies', () => {
    test('picks the right title + year, prefers the dub version, never the sub one', () => {
        const ctx = ctxFor({type: 'movie', title: 'Dune', year: 2021}, {titleChosen: false, lastAction: 'search'})
        const d = decide([samples.searchResults], ctx)
        assert.equal(d.type, 'press')
        assert.equal(d.button.text, '🎬 Dune (۲۰۲۱) دوبله فارسی')
        assert.equal(d.sets.dubChosen, true)
    })
    test('turns the page when the title is not listed, notfound when there are no more pages', () => {
        const ctx = ctxFor({type: 'movie', title: 'Dune', year: 2021}, {titleChosen: false, lastAction: 'search'})
        const d = decide([samples.searchResultsPage1NoMatch], ctx)
        assert.equal(d.type, 'press')
        assert.equal(d.button.text, 'صفحه بعد ⬅️')
        const noNext = {...samples.searchResultsPage1NoMatch, buttons: samples.searchResultsPage1NoMatch.buttons.slice(0, 2)}
        assert.equal(decide([noNext], ctx).status, 'notfound')
        assert.equal(decide([samples.notFound], ctx).status, 'notfound')
    })
    test('season by Persian ordinal', () => {
        const d = decide([samples.seasons], ctxFor({type: 'series', title: 'x', season: 2, episode: 5}))
        assert.equal(d.button.text, 'فصل دوم')
        assert.equal(decide([samples.seasons], ctxFor({type: 'series', title: 'x', season: 4, episode: 1})).button.text, 'فصل ۴')
    })
    test('episode from bare Persian numbers, paging when it is further on', () => {
        assert.equal(decide([samples.episodesBareNumbers], ctxFor({type: 'series', title: 'x', season: 2, episode: 5}, {seasonChosen: true})).button.text, '۵')
        assert.equal(decide([samples.episodesBareNumbers], ctxFor({type: 'series', title: 'x', season: 2, episode: 9}, {seasonChosen: true})).button.text, 'صفحه بعد ⬅️')
        assert.equal(decide([samples.episodesLabelled], ctxFor({type: 'series', title: 'x', season: 2, episode: 13}, {seasonChosen: true})).button.text, 'قسمت ۱۳ (پایانی)')
        assert.equal(decide([samples.episodeRanges], ctxFor({type: 'series', title: 'x', season: 1, episode: 25}, {seasonChosen: true})).button.text, 'قسمت ۲۱ تا ۴۰')
    })
    test('quality follows the preference order', () => {
        assert.equal(decide([samples.quality], ctxFor({type: 'movie', title: 'x'})).button.text, '1080p WEB-DL - 1.6GB')
        const ctx = ctxFor({type: 'movie', title: 'x'})
        ctx.recipe = recipe({qualityOrder: [720, 1080]})
        assert.equal(decide([samples.quality], ctx).button.text, '720p x265 - 600MB')
    })
    test('always Dub, never Sub; no dub -> nodub', () => {
        const q = {type: 'movie', title: 'x'}
        assert.equal(decide([samples.dubOrSub], ctxFor(q)).button.text, '🎙 دوبله فارسی')
        assert.equal(decide([samples.dubOrSubEnglish], ctxFor(q)).button.text, 'Dubbed')
        assert.equal(decide([samples.dubPerQuality], ctxFor(q)).button.text, '1080p دوبله')
        const none = decide([samples.subOnly], ctxFor(q))
        assert.equal(none.type, 'fail')
        assert.equal(none.status, 'nodub')
    })
    test('hand-off from a URL button or a link in the text', () => {
        const d = decide([samples.handoffUrlButton], ctxFor({type: 'movie', title: 'x'}, {qualityChosen: true, dubChosen: true}))
        assert.equal(d.type, 'link')
        assert.deepEqual(parseStartLink(d.url), {bot: 'UploaderFileBot', code: 'BQADBAAD_xyz-123'})
        const t = decide([samples.handoffInText], ctxFor({type: 'movie', title: 'x'}, {qualityChosen: true, dubChosen: true}))
        assert.equal(t.type, 'link')
    })
    test('join gate: joins the channels, then presses "joined"', () => {
        const d = decide([samples.joinGate], ctxFor({type: 'movie', title: 'x'}, {qualityChosen: true, dubChosen: true}))
        assert.equal(d.type, 'join')
        assert.deepEqual(d.targets, [{username: 'SomeMovieChannel'}, {inviteHash: 'AbCdEfGhIjKl'}])
        assert.equal(d.button.text, '✅ عضو شدم')
    })
    test('final file: right episode only, dub confirmed', () => {
        const ok = decide([samples.finalFile], ctxFor({type: 'series', title: 'x', season: 2, episode: 5}, {dubChosen: true}))
        assert.equal(ok.type, 'done')
        assert.equal(ok.result.kind, 'file')
        assert.equal(ok.result.quality, 1080)
        assert.equal(ok.result.msgId, 516)
        assert.equal(decide([samples.finalFileWrongEpisode], ctxFor({type: 'series', title: 'x', season: 2, episode: 5}, {dubChosen: true})).status, 'notfound')
        // Not confirmed as dub anywhere -> refused.
        const plain = {...samples.finalFile, text: 'Breaking.Bad.S02E05', media: {...samples.finalFile.media, fileName: 'Breaking.Bad.S02E05.mkv'}}
        assert.equal(decide([plain], ctxFor({type: 'series', title: 'x', season: 2, episode: 5})).status, 'nodub')
    })
    test('final direct links: best quality', () => {
        const d = decide([samples.finalLinks], ctxFor({type: 'movie', title: 'Dune'}, {dubChosen: true}))
        assert.equal(d.type, 'done')
        assert.equal(d.result.url, 'https://dl.example.ir/Dune.2021.1080p.Dubbed.mkv?token=abc')
    })
    test('"please wait" means wait', () => {
        assert.equal(decide([samples.pleaseWait], ctxFor({type: 'movie', title: 'x'})).type, 'wait')
    })
})

describe('full flows against the mock bots', () => {
    const run = (mock, query, extra = {}) => runFlow({transport: mock, recipe: recipe(extra.recipe), query, pollMs: 20, pace: fastPacer().pace, ...extra.opts})

    test('series: search -> title -> season -> episode page 2 -> quality -> dub -> hand-off -> file', async () => {
        const mock = createMockTelegram()
        const out = await run(mock, {type: 'series', title: 'Breaking Bad', year: 2008, season: 2, episode: 12})
        assert.equal(out.status, 'ok', out.reason)
        assert.equal(out.result.kind, 'file')
        assert.equal(out.result.bot, 'MockFileBot')
        assert.match(out.result.fileName, /S02E12\.1080p\.Farsi\.Dubbed/)
        assert.ok(out.result.handoff.code)
        const pressed = mock.actions.filter((a) => a.type === 'press').map((a) => a.text)
        assert.deepEqual(pressed, ['🎬 Breaking Bad (۲۰۰۸)', 'فصل ۲', 'صفحه بعد ⬅️', '۱۲', '1080p (1.4GB)'])
        assert.ok(!pressed.some((t) => /زیرنویس/.test(t)), 'never presses Sub')
        assert.equal(mock.actions.at(-1).text, `/start ${out.result.handoff.code}`)
    })
    test('movie with dub as a callback and a "get file" step', async () => {
        const mock = createMockTelegram({dubAsCallback: true, extraGetStep: true})
        const out = await run(mock, {type: 'movie', title: 'Inception', year: 2010})
        assert.equal(out.status, 'ok', out.reason)
        assert.match(out.result.fileName, /Inception\.1080p/)
    })
    test('no dub -> nodub, and the Sub button is never pressed', async () => {
        const mock = createMockTelegram()
        const out = await run(mock, {type: 'series', title: 'Subtitled Only Show', season: 1, episode: 2})
        assert.equal(out.status, 'nodub')
        assert.ok(!mock.actions.some((a) => /زیرنویس/.test(a.text || '')))
    })
    test('required channel: joins it, presses "joined", gets the file', async () => {
        const mock = createMockTelegram({requireJoin: true})
        const out = await run(mock, {type: 'movie', title: 'Inception', year: 2010})
        assert.equal(out.status, 'ok', out.reason)
        assert.ok(mock.joined.has('MockChannel'))
    })
    test('direct link instead of a file', async () => {
        const mock = createMockTelegram({fileAsLink: true})
        const out = await run(mock, {type: 'movie', title: 'Inception', year: 2010})
        assert.equal(out.result.kind, 'url')
        assert.match(out.result.url, /^https:\/\/dl\.example\.com\/files\/Inception/)
    })
    test('not found', async () => {
        const out = await run(createMockTelegram(), {type: 'movie', title: 'Nonexistent Film'})
        assert.equal(out.status, 'notfound')
    })
    test('a silent bot times out instead of hanging', async () => {
        const started = Date.now()
        await assert.rejects(run(createMockTelegram({neverAnswer: true}), {type: 'movie', title: 'Inception'}), (e) => e instanceof FlowError && e.code === 'timeout')
        assert.ok(Date.now() - started < 2000)
    })
    test('resume from a cached hand-off code', async () => {
        const mock = createMockTelegram()
        const first = await run(mock, {type: 'movie', title: 'Inception', year: 2010})
        const before = mock.actions.length
        const again = await run(mock, {type: 'movie', title: 'Inception'}, {opts: {startFrom: first.result.handoff}})
        assert.equal(again.status, 'ok')
        assert.deepEqual(mock.actions.slice(before).map((a) => a.text), [`/start ${first.result.handoff.code}`])
    })
})

describe('indexer: cache, retry, relay', () => {
    const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tgidx-')), 'db.json')
    const makeIndexer = (mock, extra = {}) => createTelegramIndexer({
        recipes: [recipe()],
        store: createStore({file: extra.file || null}),
        getTransport: async () => mock,
        pacer: fastPacer(),
        waitMs: 4000,
        pollMs: 20,
        ...extra,
    })

    test('finds a stream, then serves it from the cache without talking to the bot', async () => {
        const mock = createMockTelegram()
        const idx = makeIndexer(mock)
        const q = {type: 'series', title: 'Breaking Bad', year: 2008, season: 1, episode: 3}
        const [stream] = await idx.findStreams(q, {baseUrl: 'https://x.example'})
        assert.match(stream.url, /^https:\/\/x\.example\/tg\/v\/[A-Za-z0-9_-]{24}\/Breaking\.Bad\.S01E03/)
        assert.match(stream.title, /Telegram/)
        assert.equal(stream.behaviorHints.notWebReady, true)
        const n = mock.actions.length
        const again = await idx.findStreams(q, {baseUrl: 'https://x.example'})
        assert.equal(again.length, 1)
        assert.equal(mock.actions.length, n)
    })
    test('retries once when the bot did not answer the first time', async () => {
        const mock = createMockTelegram({silentSearches: 1})
        const idx = makeIndexer(mock)
        const streams = await idx.findStreams({type: 'movie', title: 'Inception', year: 2010}, {baseUrl: 'https://x'})
        assert.equal(streams.length, 1)
        assert.equal(mock.actions.filter((a) => a.text === 'Inception').length, 2)
    })
    test('gives up (empty) after the retry, and does not hammer the bot again right away', async () => {
        const mock = createMockTelegram({neverAnswer: true})
        const idx = makeIndexer(mock)
        assert.deepEqual(await idx.findStreams({type: 'movie', title: 'Inception'}, {baseUrl: 'https://x'}), [])
        const n = mock.actions.length
        assert.deepEqual(await idx.findStreams({type: 'movie', title: 'Inception'}, {baseUrl: 'https://x'}), [])
        assert.equal(mock.actions.length, n)
    })
    test('a slow lookup returns empty now and the stream next time', async () => {
        const mock = createMockTelegram({replyDelayMs: 30})
        const idx = makeIndexer(mock)
        const q = {type: 'movie', title: 'Inception', year: 2010}
        assert.deepEqual(await idx.findStreams(q, {baseUrl: 'https://x', wait: 10}), [])
        await new Promise((r) => setTimeout(r, 1500))
        assert.equal((await idx.findStreams(q, {baseUrl: 'https://x', wait: 10})).length, 1)
    })
    test('the cache survives a restart (file on disk)', async () => {
        const file = tmp()
        const mock = createMockTelegram()
        const q = {type: 'movie', title: 'Inception', year: 2010}
        const first = makeIndexer(mock, {file})
        const [a] = await first.findStreams(q, {baseUrl: 'https://x'})
        await new Promise((r) => setTimeout(r, 700)) // debounced write
        const n = mock.actions.length
        const [b] = await makeIndexer(mock, {store: createStore({file})}).findStreams(q, {baseUrl: 'https://x'})
        assert.equal(b.url, a.url)
        assert.equal(mock.actions.length, n)
    })
    test('nodub is cached as a negative result', async () => {
        const mock = createMockTelegram()
        const idx = makeIndexer(mock)
        const q = {type: 'series', title: 'Subtitled Only Show', season: 1, episode: 1}
        assert.deepEqual(await idx.findStreams(q, {baseUrl: 'https://x'}), [])
        const n = mock.actions.length
        assert.deepEqual(await idx.findStreams(q, {baseUrl: 'https://x'}), [])
        assert.equal(mock.actions.length, n)
    })
    test('relay: file deleted by the bot -> refreshed from the start code', async () => {
        const mock = createMockTelegram()
        const file = tmp()
        const idx = makeIndexer(mock, {file})
        const [stream] = await idx.findStreams({type: 'movie', title: 'Inception', year: 2010}, {baseUrl: 'https://x'})
        const id = stream.url.split('/')[5]
        assert.equal((await idx.resolve(id)).kind, 'file')
        // The bot deletes the file ("removed after 10 minutes").
        mock.deleteMessage('MockFileBot', mock.chats.get('MockFileBot').at(-1).id)
        const before = mock.actions.length
        const target = await idx.resolve(id)
        assert.equal(target.kind, 'file')
        assert.deepEqual(mock.actions.slice(before).map((a) => a.type), ['send'])
        assert.match(mock.actions.at(-1).text, /^\/start /)
    })
    test('file-info reads never make the bot refresh a link; viewers still get the refresh', async () => {
        const mock = createMockTelegram()
        const idx = makeIndexer(mock, {file: tmp()})
        const [stream] = await idx.findStreams({type: 'movie', title: 'Inception', year: 2010}, {baseUrl: 'https://x'})
        const id = stream.url.split('/')[5]
        mock.deleteMessage('MockFileBot', mock.chats.get('MockFileBot').at(-1).id)
        const before = mock.actions.length
        assert.equal(await idx.resolve(id, {refresh: false}), null)
        assert.equal(mock.actions.length, before, 'no message to the bot')
        assert.equal((await idx.resolve(id)).kind, 'file')
    })
    test('streams carry what the index knows about the file, hidden from apps', async () => {
        const idx = makeIndexer(createMockTelegram())
        const [stream] = await idx.findStreams({type: 'movie', title: 'Inception', year: 2010}, {baseUrl: 'https://x'})
        const seed = stream[Symbol.for('parsstream.mediaSeed')]
        assert.equal(seed.probeUrl, stream.url)
        assert.ok(seed.size > 0)
        assert.ok(!JSON.stringify(stream).includes('probeUrl'))
        assert.ok(!Object.keys(stream).some((k) => k.includes('seed')))
    })
    test('a Telegram file without a name: relay and direct link share the relay\'s file name (one match code)', async () => {
        const idx = makeIndexer(createMockTelegram({unnamedFiles: true, fileWithLink: true}))
        const streams = await idx.findStreams({type: 'movie', title: 'Inception', year: 2010}, {baseUrl: 'https://x'})
        const seeds = streams.map((s) => s[Symbol.for('parsstream.mediaSeed')])
        const relayName = decodeURIComponent(streams[0].url.split('/').pop())
        assert.ok(seeds.length >= 1)
        for (const seed of seeds) assert.equal(seed.fileName, relayName)
    })
    test('a Telegram direct link is read for file info first, with the relay as the fallback', async () => {
        const idx = makeIndexer(createMockTelegram({fileWithLink: true}))
        const streams = await idx.findStreams({type: 'movie', title: 'Inception', year: 2010}, {baseUrl: 'https://x'})
        const relay = streams.find((s) => s.url.includes('/tg/v/'))
        const seed = relay[Symbol.for('parsstream.mediaSeed')]
        assert.ok(streams.length > 1, 'a fresh direct link is offered')
        assert.ok(!seed.probeUrl.includes('/tg/v/'), 'direct link first')
        assert.equal(seed.fallbackUrl, relay.url)
    })
    test('relay HTTP: byte ranges are served from the Telegram file', async () => {
        const mock = createMockTelegram()
        const idx = makeIndexer(mock)
        idx.connect = async () => mock
        const [stream] = await idx.findStreams({type: 'movie', title: 'Inception', year: 2010}, {baseUrl: 'http://local'})
        const http = await import('node:http')
        const server = http.createServer((req, res) => handleTelegramRequest(idx, req, res))
        await new Promise((r) => server.listen(0, '127.0.0.1', r))
        const {port} = server.address()
        try {
            const u = new URL(stream.url)
            const full = await fetch(`http://127.0.0.1:${port}${u.pathname}`)
            assert.equal(full.status, 200)
            assert.equal((await full.arrayBuffer()).byteLength, 3600)
            const part = await fetch(`http://127.0.0.1:${port}${u.pathname}`, {headers: {range: 'bytes=10-19'}})
            assert.equal(part.status, 206)
            assert.equal(part.headers.get('content-range'), 'bytes 10-19/3600')
            assert.equal(await part.text(), 'abcdefghij')
            const tail = await fetch(`http://127.0.0.1:${port}${u.pathname}`, {headers: {range: 'bytes=3590-'}})
            assert.equal((await tail.arrayBuffer()).byteLength, 10)
            assert.equal((await fetch(`http://127.0.0.1:${port}/tg/v/AAAAAAAAAAAAAAAAAAAAAAAA/x.mkv`)).status, 404)
            const health = await (await fetch(`http://127.0.0.1:${port}/tg/health`)).json()
            assert.equal(health.enabled, true)
            assert.equal(health.recipes, undefined, 'details only with the admin key')
        } finally {
            server.close()
        }
    })
    test('health check: account and each bot', async () => {
        const idx = makeIndexer(createMockTelegram())
        const h = await idx.healthCheck({replyTimeoutMs: 500})
        assert.equal(h.account.ok, true)
        assert.equal(h.bots.mock.ok, true)
        const dead = makeIndexer(createMockTelegram({neverAnswer: true}))
        // /start still answers in the mock even when searches don't; use a bot that never replies at all
        dead.recipes[0].health.command = 'ping'
        const h2 = await dead.healthCheck({replyTimeoutMs: 200})
        assert.equal(h2.bots.mock.ok, false)
    })
})

describe('plumbing', () => {
    test('queue runs one job per key at a time', async () => {
        const q = createKeyedQueue()
        const order = []
        const job = (n, ms) => () => new Promise((r) => setTimeout(() => { order.push(n); r(n) }, ms))
        await Promise.all([q.run('a', job(1, 30)), q.run('a', job(2, 1)), q.run('b', job(3, 5))])
        assert.deepEqual(order, [3, 1, 2])
    })
    test('pacer spaces actions and honours FLOOD_WAIT', async () => {
        const p = createPacer({gapMs: 40, jitterMs: 1})
        const t0 = Date.now()
        await p.pace(); await p.pace(); await p.pace()
        assert.ok(Date.now() - t0 >= 75)
        p.floodWait(1)
        assert.ok(p.pausedFor() > 900)
    })
    test('store: ids are stable, entries persist, negative results expire sooner', () => {
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tgstore-')), 'db.json')
        let now = 1_000_000
        const s = createStore({file, now: () => now})
        const key = cacheKey('bot', {type: 'movie', title: 'Dune!', year: 2021})
        assert.equal(key, 'bot|movie|dune|2021||')
        const e = s.put(key, {status: 'ok', result: {kind: 'url', url: 'https://x/y.mkv'}})
        s.put('neg', {status: 'nodub'})
        s.flush()
        const s2 = createStore({file, now: () => now})
        assert.equal(s2.getById(e.id).result.url, 'https://x/y.mkv')
        now += 13 * 3600_000
        assert.equal(s2.get('neg'), null)
        assert.ok(s2.get(key))
    })
    test('recipes: validation and loading', () => {
        assert.throws(() => normalizeRecipe({name: 'x y', bot: '@Bot'}))
        assert.throws(() => normalizeRecipe({name: 'ok', bot: ''}))
        const r = normalizeRecipe({name: 'a', bot: 'https://t.me/SomeBot', patterns: {get: 'بفرست'}})
        assert.equal(r.bot, 'SomeBot')
        assert.ok(r.patterns.get.test('بفرست'))
        assert.ok(r.patterns.get.test('دریافت'))
        const list = loadRecipes({env: {TG_RECIPES: JSON.stringify([{name: 'a', bot: '@ABot'}, {name: 'bad'}, {name: 'off', bot: '@OffBot', enabled: false}])}})
        assert.deepEqual(list.map((x) => x.name), ['a'])
        const example = JSON.parse(fs.readFileSync(new URL('../telegram/recipes.example.json', import.meta.url), 'utf8'))
        assert.equal(normalizeRecipe(example[0]).bot, 'ExampleSearchBot')
    })
    test('stream paths and ids', () => {
        assert.deepEqual(parseStreamPath('/p1abc/stream/series/tt0903747%3A2%3A5.json'), {type: 'series', id: 'tt0903747:2:5'})
        assert.equal(parseStreamPath('/meta/series/tt1.json'), null)
        assert.deepEqual(parseVideoId('tt0903747:2:5'), {imdbId: 'tt0903747', season: 2, episode: 5})
        assert.deepEqual(parseVideoId('tmdb:1396'), {tmdbId: '1396', season: null, episode: null})
    })
    test('indexer is off without credentials or recipes', () => {
        assert.equal(createTelegramFromEnv({}), null)
        assert.equal(createTelegramFromEnv({TG_API_ID: '1', TG_API_HASH: 'h', TG_SESSION: 's', TG_RECIPES: '[]'}, {log: () => {}}), null)
        assert.ok(createTelegramFromEnv({TG_API_ID: '1', TG_API_HASH: 'h', TG_SESSION: 's', TG_RECIPES: '[{"name":"a","bot":"@ABot"}]', TG_HEALTH_INTERVAL_MIN: '0'}, {log: () => {}}))
    })
    test('real Telegram messages become snapshots (inline buttons, file, links)', async () => {
        const {Api} = await import('teleproto')
        const msg = new Api.Message({
            id: 7,
            peerId: new Api.PeerUser({userId: 1}),
            date: 1,
            message: 'فایل آماده است https://t.me/FileBot?start=abc',
            replyMarkup: new Api.ReplyInlineMarkup({rows: [new Api.KeyboardInlineButtonRow({buttons: [
                new Api.KeyboardInlineButton({text: '🎙 دوبله', type: new Api.InlineButtonTypeCallback({data: Buffer.from('dub')})}),
                new Api.KeyboardInlineButton({text: 'کانال', type: new Api.InlineButtonTypeUrl({url: 'https://t.me/Chan'})}),
            ]})]}),
            media: new Api.MessageMediaDocument({document: new Api.Document({
                id: 1n, accessHash: 2n, fileReference: Buffer.alloc(0), date: 1, mimeType: 'video/mp4', size: 123456789n, dcId: 4,
                attributes: [new Api.DocumentAttributeFilename({fileName: 'Show.S01E02.mkv'}), new Api.DocumentAttributeVideo({duration: 60, w: 1920, h: 1080})],
            })}),
        })
        const s = snapshotFromMessage(msg)
        assert.deepEqual(s.buttons[0][0], {text: '🎙 دوبله', kind: 'callback', data: Buffer.from('dub').toString('base64')})
        assert.deepEqual(s.buttons[0][1], {text: 'کانال', kind: 'url', url: 'https://t.me/Chan'})
        assert.equal(s.media.fileName, 'Show.S01E02.mkv')
        assert.equal(s.media.size, 123456789)
        assert.equal(s.media.video, true)
        assert.ok(s.links.includes('https://t.me/FileBot?start=abc'))
    })
})

describe('server wiring', () => {
    test('Telegram streams are put first in the /stream/ response', async () => {
        const {mergeTelegramStreams} = await import('../src/node/server.js')
        const base = new Response(JSON.stringify({streams: [{url: 'https://a/1.mkv', title: 'other'}]}), {headers: {'content-type': 'application/json', 'content-length': '50'}})
        const merged = await mergeTelegramStreams(base, Promise.resolve([{url: 'https://me/tg/v/x/y.mkv', title: 'tg'}]))
        const body = await merged.json()
        assert.deepEqual(body.streams.map((s) => s.title), ['tg', 'other'])
        assert.equal(merged.headers.get('content-length'), null)
        const untouched = new Response('{"streams":[]}')
        assert.equal(await mergeTelegramStreams(untouched, Promise.resolve([])), untouched)
    })
    test('the debug CLI and login script parse', async () => {
        const {execFileSync} = await import('node:child_process')
        for (const f of ['scripts/tg-test-bot.js', 'scripts/tg-login.js']) execFileSync(process.execPath, ['--check', f])
        const out = (() => { try { return execFileSync(process.execPath, ['scripts/tg-test-bot.js'], {encoding: 'utf8'}) } catch (e) { return e.stdout } })()
        assert.match(out, /usage: npm run tg:test-bot/)
    })
})

describe('@mobomoviesbot style (real replies + mock)', () => {
    const real = JSON.parse(fs.readFileSync(new URL('./fixtures/telegram/mobo-real.json', import.meta.url), 'utf8'))
    const mobo = (extra = {}) => recipe({imdbStart: '/start {imdb}', ...extra})
    const run = (mock, query, r = mobo()) => runFlow({transport: mock, recipe: r, query, pollMs: 20, pace: fastPacer().pace})

    test('real replies: search -> inline, info card -> Download, dub/sub -> Dub, quality -> hand-off', () => {
        assert.equal(decide([real.searchReply], ctxFor({type: 'movie', title: 'Inception'}, {titleChosen: false, lastAction: 'search'})).type, 'inline')
        const card = decide([real.infoCard], ctxFor({type: 'movie', title: 'Taxi 5'}))
        assert.equal(card.button.text, '🔗 دانلود')
        const audio = decide([real.dubOrSub], ctxFor({type: 'movie', title: 'Taxi 5'}))
        assert.equal(audio.button.text, '🗣 نسخه دوبله فارسی')
        const q = decide([real.qualityHandoff], ctxFor({type: 'movie', title: 'Taxi 5'}, {dubChosen: true}))
        assert.equal(q.type, 'press')
        assert.deepEqual(parseStartLink(q.button.url), {bot: 'Dl1mobobot', code: 'fileid_26827'})
    })
    test('a like counter ("2 🤍") is never taken for a season button', () => {
        const d = decide([real.infoCard], ctxFor({type: 'series', title: 'Taxi 5', season: 2, episode: 1}))
        assert.equal(d.button.text, '🔗 دانلود')
    })
    test('movie by IMDb id: /start tt..., Download, Dub, best quality, file bot', async () => {
        const mock = createMockTelegram({mobo: true})
        const out = await run(mock, {type: 'movie', title: 'Inception', year: 2010, imdbId: 'tt1375666'})
        assert.equal(out.status, 'ok', out.reason)
        assert.match(out.result.fileName, /Inception\.720p\.Farsi\.Dubbed/)
        assert.equal(mock.actions[0].text, '/start tt1375666')
        assert.deepEqual(mock.actions.filter((a) => a.type === 'press').map((a) => a.text), ['🔗 دانلود', '🗣 نسخه دوبله فارسی'])
    })
    test('series by IMDb id: season, episode, Dub', async () => {
        const mock = createMockTelegram({mobo: true})
        const out = await run(mock, {type: 'series', title: 'Breaking Bad', year: 2008, imdbId: 'tt0903747', season: 2, episode: 3})
        assert.equal(out.status, 'ok', out.reason)
        assert.match(out.result.fileName, /S02E03/)
    })
    test('without an IMDb id it uses the inline search', async () => {
        const mock = createMockTelegram({mobo: true})
        const out = await run(mock, {type: 'movie', title: 'Inception', year: 2010})
        assert.equal(out.status, 'ok', out.reason)
        // The 🔍 button already carries the typed text: it is used once, not doubled.
        assert.deepEqual(mock.actions.slice(0, 3).map((a) => `${a.type}:${a.text}`), ['send:Inception', 'inline:Inception', 'send:/start tt1375666'])
    })
    test('a slow reply is never confused with the previous search\'s reply', async () => {
        const mock = createMockTelegram({mobo: true, replyDelayMs: 150})
        const r = mobo({imdbStart: null})
        await run(mock, {type: 'movie', title: 'Inception', year: 2010}, r)
        const out = await run(mock, {type: 'series', title: 'Breaking Bad', year: 2008, season: 1, episode: 1}, r)
        assert.equal(out.status, 'ok', out.reason)
        assert.match(out.result.fileName, /Breaking\.Bad\.S01E01/)
        assert.ok(mock.actions.some((a) => a.type === 'inline' && a.text === 'Breaking Bad'))
    })
})

describe('direct link next to the file (for Nuvio audio mixing)', () => {
    test('the direct link is returned to the player; the file is kept as fallback', async () => {
        const mock = createMockTelegram({mobo: true, fileWithLink: true})
        const out = await runFlow({transport: mock, recipe: recipe({imdbStart: '/start {imdb}'}), query: {type: 'movie', title: 'Inception', year: 2010, imdbId: 'tt1375666'}, pollMs: 20, pace: fastPacer().pace})
        assert.equal(out.result.kind, 'url')
        assert.equal(out.result.url, 'https://dl.example.com/v2/Inception.720p.Farsi.Dubbed(Mock).mkv')
        assert.ok(out.result.msgId, 'file message kept')
        assert.ok(out.result.size)
        const plain = await runFlow({transport: createMockTelegram({mobo: true, fileWithLink: true}), recipe: recipe({imdbStart: '/start {imdb}', preferLink: false}), query: {type: 'movie', title: 'Inception', imdbId: 'tt1375666'}, pollMs: 20, pace: fastPacer().pace})
        assert.equal(plain.result.kind, 'file')
    })
    test('relay first for watching, plus the direct link for audio; an old link is refreshed first', async () => {
        const mock = createMockTelegram({mobo: true, fileWithLink: true})
        const idx = createTelegramIndexer({recipes: [recipe({imdbStart: '/start {imdb}'})], store: createStore(), getTransport: async () => mock, pacer: fastPacer(), waitMs: 4000, pollMs: 20, urlTtlMs: 200})
        const q = {type: 'movie', title: 'Inception', year: 2010, imdbId: 'tt1375666'}
        const fresh = await idx.findStreams(q, {baseUrl: 'https://me'})
        assert.equal(fresh.length, 2)
        assert.match(fresh[0].url, /^https:\/\/me\/tg\/v\//)
        assert.ok(fresh[0].behaviorHints.videoSize)
        assert.equal(fresh[1].url, 'https://dl.example.com/v2/Inception.720p.Farsi.Dubbed%28Mock%29.mkv')
        assert.equal(fresh[1].behaviorHints, undefined)
        assert.match(fresh[1].title, /audio/)
        const target = await idx.resolve(fresh[0].url.split('/')[5])
        assert.equal(target.kind, 'file', 'the relay streams the Telegram file')
        await new Promise((r) => setTimeout(r, 250))
        const before = mock.actions.length
        const renewed = await idx.findStreams(q, {baseUrl: 'https://me'})
        assert.equal(renewed.length, 2, 'the old direct link is refreshed inside the wait window')
        assert.ok(mock.actions.slice(before).some((a) => /^\/start fileid_/.test(a.text || '')), 'refreshed from the hand-off code')
        await new Promise((r) => setTimeout(r, 250))
        const late = await idx.findStreams(q, {baseUrl: 'https://me', wait: 200})
        assert.equal(late.length, 1, 'no time to refresh: relay only')
        assert.match(late[0].url, /^https:\/\/me\/tg\/v\//)
    })
    test('encodeDirectUrl escapes brackets and spaces only', () => {
        assert.equal(encodeDirectUrl('https://x/a (1) [b].mkv?q=1'), 'https://x/a%20%281%29%20%5Bb%5D.mkv?q=1')
    })
})

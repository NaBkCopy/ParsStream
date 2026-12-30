import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {bencode, buildWebSeedTorrent, hashStream, torboxEntryId, streamMeta, augmentWithTorbox, relayUrlFor} from '../src/node/torbox.js'

test('bencode: ints, strings, lists, sorted dict keys', () => {
    assert.equal(bencode(42).toString(), 'i42e')
    assert.equal(bencode('hi').toString(), '2:hi')
    assert.equal(bencode(['x', 1]).toString(), 'l1:xi1ee')
    assert.equal(bencode({b: 1, a: 'x'}).toString(), 'd1:a1:x1:bi1ee')
})

test('buildWebSeedTorrent makes a torrent with the URL as web seed', () => {
    const pieces = crypto.createHash('sha1').update('hello').digest()
    const {torrent, infoHash} = buildWebSeedTorrent({name: 'x.mp4', length: 5, pieces, url: 'https://example.com/x.mp4', creationDate: 1})
    assert.match(infoHash, /^[0-9a-f]{40}$/)
    const text = torrent.toString('latin1')
    assert.ok(text.includes('8:url-list') && text.includes('https://example.com/x.mp4'))
    assert.ok(text.includes('12:piece lengthi1048576e'))
})

test('hashStream hashes one piece per MiB without keeping the data', async () => {
    const data = crypto.randomBytes(2 * 1024 * 1024 + 100)
    const body = new Response(data).body
    let seen = 0
    const {pieces, size} = await hashStream(body, data.length, (d) => { seen = d })
    assert.equal(size, data.length)
    assert.equal(pieces.length, 60)
    const p0 = pieces.subarray(0, 20)
    assert.deepEqual(p0, crypto.createHash('sha1').update(data.subarray(0, 1 << 20)).digest())
    assert.equal(seen, data.length)
})

test('streamMeta reads the source, quality and dub flag from a tidied stream', () => {
    const stream = {
        title: '🎞️ 1080p Full HD · BluRay\n💾 2.01 GB\n🎧 FilmKio · Persian Dub\n🎬 Video + audio',
        audioType: 'dubbed', url: 'https://s1.example/x/FilmKio.Encanto.1080p.mkv', behaviorHints: {filename: 'Encanto.1080p.mkv'},
    }
    const m = streamMeta(stream)
    assert.equal(m.source, 'FilmKio')
    assert.equal(m.quality, '1080p')
    assert.equal(m.size, '2.01 GB')
    assert.equal(m.dubbed, true)
    assert.equal(m.filename, 'Encanto.1080p.mkv')
})

const ENV = {ENABLE_TORBOX: '1', TORBOX_API_KEY: 'k', TORBOX_MAX_TWINS: '3'}
const dubbed = (source, q, url) => ({title: `🎞️ ${q} Full HD\n💾 1 GB\n🎧 ${source} · Persian Dub`, audioType: 'dubbed', url, behaviorHints: {filename: `${source}-${q}.mkv`}})

test('augmentWithTorbox adds one twin under each top dubbed stream, and the ✅ row once done', () => {
    const streams = [dubbed('Glory', '1080p', 'https://g/1080.mkv'), dubbed('FilmKio', '1080p', 'https://f/1080.mkv'), dubbed('Bolboli', '720p', 'https://b/720.mkv'), dubbed('CartoonFlix', '1080p', 'https://c/1080.mkv')]
    const out = augmentWithTorbox(streams, {titleId: 'tt1', base: 'https://addon', env: ENV, state: {entries: {}}})
    const twins = out.filter((s) => s.url.startsWith('https://addon/tb/send/'))
    assert.equal(twins.length, 3)
    assert.match(twins[0].title, /To TorBox · Glory 1080p/)
    assert.equal(out[1].url, twins[0].url, 'twin sits right under its source row')
    const id = twins[0].url.split('/').pop()
    assert.equal(id, torboxEntryId({titleId: 'tt1', source: 'Glory', quality: '1080p', filename: 'Glory-1080p.mkv'}))

    const out2 = augmentWithTorbox(streams, {titleId: 'tt1', base: 'https://addon', env: ENV, state: {entries: {[id]: {status: 'done', torrentId: 5, fileId: 0}}}})
    const done = out2.filter((s) => s.url.startsWith('https://addon/tb/play/'))
    assert.equal(done.length, 1)
    assert.match(done[0].title, /✅ TorBox · Glory 1080p/)
    assert.equal(done[0].url, `https://addon/tb/play/${id}`)
})

test('augmentWithTorbox is a no-op when disabled and skips subtitled rows', () => {
    const streams = [dubbed('Glory', '1080p', 'https://g/1080.mkv')]
    assert.equal(augmentWithTorbox(streams, {titleId: 'tt1', base: 'x', env: {ENABLE_TORBOX: '0'}, state: {entries: {}}}).length, 1)
    const sub = {title: '🎞️ 1080p\n🎧 FilmKio · Persian Subtitles', audioType: 'subtitled', url: 'https://f/s.mkv', behaviorHints: {filename: 's.mkv'}}
    assert.equal(augmentWithTorbox([sub], {titleId: 'tt1', base: 'x', env: ENV, state: {entries: {}}}).length, 1)
})

test('relayUrlFor only wraps the slow source hosts and only when the relay is set', () => {
    const env = {TORBOX_RELAY_URL: 'https://parsstream-relay.vercel.app/api/relay', TORBOX_RELAY_KEY: 'k1'}
    const u = 'https://s4.soledana.com/serve/x/a.mkv?q=1'
    assert.equal(relayUrlFor(u, env), 'https://parsstream-relay.vercel.app/api/relay?key=k1&u=' + encodeURIComponent(u))
    assert.equal(relayUrlFor('https://s1.dlserfes.info/dl1/a.mkv', env), 'https://parsstream-relay.vercel.app/api/relay?key=k1&u=' + encodeURIComponent('https://s1.dlserfes.info/dl1/a.mkv'))
    assert.equal(relayUrlFor('https://dl.glorycartoon.com/a.mp4', env), '')
    assert.equal(relayUrlFor(u, {}), '')
    assert.equal(relayUrlFor(u, {...env, TORBOX_RELAY_HOSTS: 'other.com'}), '')
})

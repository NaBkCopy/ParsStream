import assert from 'node:assert/strict'
import test from 'node:test'

import {createServer, loadServerEnv, wantsTelegram} from '../src/node/server.js'
import {encodeConfig} from '../src/core/config.js'

const listen = async (server) => {
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    return `http://127.0.0.1:${server.address().port}`
}

test('server env keeps only text values', () => {
    const env = loadServerEnv({TMDB_API_KEY: 'k', X: undefined})
    assert.deepEqual(env, {TMDB_API_KEY: 'k'})
})

test('server answers /health and the manifest, and / goes to the website builder', async () => {
    const server = createServer({LINK_CHECK: '0', MEDIA_PROBE: '0'}, {telegram: null})
    const base = await listen(server)
    try {
        assert.equal((await (await fetch(`${base}/health`)).json()).ok, true)
        const manifest = await (await fetch(`${base}/manifest.json`)).json()
        assert.equal(manifest.name, 'ParsStream')
        const res = await fetch(`${base}/`, {redirect: 'manual', headers: {'x-forwarded-proto': 'https', 'x-forwarded-host': 'example.duckdns.org'}})
        assert.equal(res.status, 302)
        assert.match(res.headers.get('location'), /configure\.html\?server=https%3A%2F%2Fexample\.duckdns\.org/)
    } finally {
        server.close()
    }
})

test('ADDON_NAME renames the addon; the file probe adds the subtitles resource', async () => {
    const server = createServer({ADDON_NAME: 'CopyStream', LINK_CHECK: '0'}, {telegram: null, probe: {subtitlesFor: () => [], enrich: async (s) => s}})
    const base = await listen(server)
    try {
        const manifest = await (await fetch(`${base}/manifest.json`)).json()
        assert.equal(manifest.name, 'CopyStream')
        assert.ok(manifest.resources.some((r) => r.name === 'subtitles'))
    } finally {
        server.close()
    }
})

test('a personal config can leave Telegram out', () => {
    assert.equal(wantsTelegram('/stream/movie/tt1.json'), true)
    assert.equal(wantsTelegram(`/${encodeConfig({s: ['film2movie']})}/stream/movie/tt1.json`), false)
    assert.equal(wantsTelegram(`/${encodeConfig({s: ['telegram']})}/stream/movie/tt1.json`), true)
})

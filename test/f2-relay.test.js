import test from 'node:test'
import assert from 'node:assert/strict'
import {createF2RelayClient} from '../src/relay/f2-relay.js'

test('F2Media requests go through the relay, others do not', async () => {
    const calls = []
    const base = {get: async (url, config) => { calls.push({url, config}); return {data: 'ok'} }, post: async () => ({})}
    const client = createF2RelayClient(base, {F2MEDIA_RELAY_URL: 'https://r.vercel.app/api/f2relay', F2MEDIA_RELAY_KEY: 'k'})
    await client.get('https://www.film2med.top/wp-json/wp/v2/posts', {params: {search: 'tulsa king'}, headers: {Cookie: 'x'}})
    await client.get('https://api.themoviedb.org/3/x', {params: {a: 1}})
    assert.equal(calls[0].url, 'https://r.vercel.app/api/f2relay')
    assert.equal(calls[0].config.params.url, 'https://www.film2med.top/wp-json/wp/v2/posts?search=tulsa+king')
    assert.equal(calls[0].config.params.key, 'k')
    assert.equal(calls[0].config.headers.Cookie, undefined)
    assert.equal(calls[1].url, 'https://api.themoviedb.org/3/x')
})

test('no relay configured returns the same client', () => {
    const base = {get() {}}
    assert.equal(createF2RelayClient(base, {}), base)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import {matchItems, filesFor, peepboxStreams, isPeepboxEnabled} from '../src/providers/peepboxtv.js'

test('PeepBoxTV matching, files per episode, and the needed settings', async () => {
    const data = {movie: [{videos_id: 1, title: 'Inception', is_tvseries: '0'}, {videos_id: 2, title: 'Inception Making Of Extra', is_tvseries: '0'}], tvseries: [{videos_id: 3, title: 'Inception', is_tvseries: '1'}]}
    assert.deepEqual(matchItems(data, {type: 'movie', title: 'Inception'}).map((i) => i.videos_id), [1])
    const series = {season: [{seasons_name: 'فصل ۱ - 1080p دوبله', episodes: [{episodes_name: 'قسمت 1', file_url: 'https://x/e1.mkv'}, {episodes_name: 'قسمت 2', file_url: 'https://x/e2.mkv'}]}]}
    assert.deepEqual(filesFor(series, {type: 'series', season: 1, episode: 2}), [{url: 'https://x/e2.mkv', label: '1080p دوبله'}])
    const env = {ENABLE_PEEPBOXTV: '1', PEEPBOXTV_BASEURL: 'https://api.pb', PEEPBOXTV_API_KEY: 'k', PEEPBOXTV_USER_ID: 'u'}
    assert.equal(isPeepboxEnabled(env), true)
    assert.equal(isPeepboxEnabled({...env, PEEPBOXTV_USER_ID: ''}), false)
    const http = {async get(url, cfg) {
        assert.equal(cfg.headers['api-key'], 'k')
        return {data: url.includes('/search') ? data : {release: '2010-07-16', videos: [{label: '1080p دوبله', file_url: 'https://x/inception.1080p.mkv'}]}}
    }}
    const streams = await peepboxStreams({type: 'movie', title: 'Inception', year: 2010}, {env, http})
    assert.deepEqual(streams.map((s) => [s.url, s.audioType]), [['https://x/inception.1080p.mkv', 'dubbed']])
})

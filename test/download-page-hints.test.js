import test from 'node:test'
import assert from 'node:assert/strict'
import {fileStream} from '../src/providers/lib/download-page.js'

const site = {id: 'demo', name: 'Demo'}
const file = {url: 'https://dl.example/Movie.2020.1080p.Dubbed.mkv', quality: '1080p', audioType: 'dubbed'}

test('A plain direct file is not flagged notWebReady, so the player lists its own tracks', () => {
    const s = fileStream(site, file)
    assert.equal('notWebReady' in s.behaviorHints, false)
    assert.equal(s.behaviorHints.filename, 'Movie.2020.1080p.Dubbed.mkv')
})

test('A file that needs a Referer keeps notWebReady (proxyHeaders need the streaming server)', () => {
    const s = fileStream(site, file, {proxyHeaders: {request: {Referer: 'https://site.example/'}}})
    assert.equal(s.behaviorHints.notWebReady, true)
    assert.equal(s.behaviorHints.proxyHeaders.request.Referer, 'https://site.example/')
})

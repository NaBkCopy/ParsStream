import assert from 'node:assert/strict'
import test from 'node:test'
import {episodeIn, seasonIn, goTargets, animexStreams} from '../src/providers/animex.js'
import {toBase64Url} from '../src/core/util.js'

const go = (target, label) => `<a href="https://animex.my/?animex_go=${toBase64Url(JSON.stringify({target, action: 'download'}))}.sig">${label}</a>`

test('Animex helpers', () => {
    assert.equal(episodeIn('Toukutsu Ou - 01.[SS][1080p][x265].mkv'), 1)
    assert.equal(episodeIn('One.Piece.S01E07.1080p.mkv'), 7)
    assert.equal(episodeIn('Frieren Ep 12 1080p.mkv'), 12)
    assert.equal(seasonIn('دانلود فصل سوم'), 3)
    assert.equal(seasonIn('Season 2 1080p'), 2)
    assert.deepEqual(goTargets(go('https://dl.x/a.mkv', 'دانلود')).map((t) => t.target), ['https://dl.x/a.mkv'])
})

test('Animex end to end: search, page, folder listing, episode pick', async () => {
    const pages = {
        '/': '<a href="https://animex.my/anime/attack-on-titan/">Attack on Titan</a>',
        '/anime/attack-on-titan/': `<a href="https://imdb.com/title/tt2560140">i</a><h4>فصل اول دوبله فارسی 1080p</h4>${go('https://files.x/?dir=aot/s1', 'دانلود')}`,
    }
    const http = {async get(url) {
        const u = new URL(url)
        if (u.host === 'files.x') return {data: '<a href="Attack on Titan - 01 [1080p].mkv">1</a><a href="Attack on Titan - 02 [1080p].mkv">2</a>'}
        return {data: pages[u.pathname] ?? ''}
    }}
    const streams = await animexStreams({type: 'series', title: 'Attack on Titan', imdbId: 'tt2560140', season: 1, episode: 2}, {env: {ENABLE_ANIMEX: '1'}, http})
    assert.equal(streams.length, 1)
    assert.match(streams[0].url, /Attack%20on%20Titan%20-%2002/)
    assert.equal(streams[0].audioType, 'dubbed')
})

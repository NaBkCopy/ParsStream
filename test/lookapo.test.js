import test from 'node:test'
import assert from 'node:assert/strict'
import {
    isLookapoEnabled, lookapoSignIn, ensureLookapoSession, pickRows, toStream, lookapoQuality,
    lookapoStreamsForTitle, resetLookapoState, setLookapoSessionStore,
} from '../src/providers/lookapo.js'

const ENV = {ENABLE_LOOKAPO: '1', LOOKAPO_USER: '09120000000', LOOKAPO_PASSWORD: 'pw'}
const ok = (data) => ({status: 200, data})
const row = (id, quality, extra = {}) => ({id, quality, encode: 'x264', encoder: null, sound: null, size: 1234567890, extension: 'mkv', is_dubbed: true, season_number: null, episode_number: null, download_link: `https://s4.soledana.com/serve/x/${id}/Movie.${quality}.mkv`, ...extra})

test('enabled only with the switch and the account', () => {
    assert.equal(isLookapoEnabled(ENV), true)
    assert.equal(isLookapoEnabled({...ENV, ENABLE_LOOKAPO: '0'}), false)
    assert.equal(isLookapoEnabled({ENABLE_LOOKAPO: '1', LOOKAPO_USER: '', LOOKAPO_PASSWORD: ''}), false)
})

test('pickRows keeps dubbed rows only, the wanted episode, preferred resolutions first', () => {
    const rows = [
        row(1, 'BluRay 1080p', {is_dubbed: false}),
        row(2, 'WEB-DL 720p'),
        row(3, 'BluRay 1080p'),
        row(4, 'BluRay 1080p', {season_number: 1, episode_number: 2}),
        row(5, 'BluRay 1080p', {season_number: 1, episode_number: 1}),
        row(6, 'BluRay 480p', {season_number: 1, episode_number: 1}),
    ]
    const picked = pickRows(rows, {season: 1, episode: 1}, ENV)
    // only the dubbed 1080p file of S1E1 (5) is kept for that episode
    assert.deepEqual(picked.map((r) => r.id), [5])
    const movie = pickRows(rows, {}, ENV)
    assert.deepEqual(movie.map((r) => r.id), [3, 4, 5, 2])
})

test('toStream makes a dubbed row with the direct link', () => {
    const s = toStream(row(3, 'BluRay 1080p'))
    assert.equal(s.audioType, 'dubbed')
    assert.match(s.title, /^Lookapo · Persian Dub\n/)
    assert.match(s.title, /BluRay 1080p · x264 · 1\.23 GB/)
    assert.match(s.name, /^Lookapo\n1080p$/)
    assert.equal(s.url, 'https://s4.soledana.com/serve/x/3/Movie.BluRay 1080p.mkv')
    assert.equal(s.behaviorHints.bingeGroup, 'lookapo-dubbed-1080p')
    assert.equal(lookapoQuality({quality: 'WEB-DL 720p'}), '720p')
})

test('login check runs on each call and signs in again after a 401', async () => {
    resetLookapoState()
    const calls = []
    let profileStatus = 401
    const http = {
        async get(url, cfg) {
            calls.push(['GET', url, cfg.headers?.token || ''])
            if (url.endsWith('/api/app/account/profile')) return {status: profileStatus, data: profileStatus === 200 ? {data: {subscription_remaining_days: 180}} : {result: {code: 401}}}
            return {status: 404, data: {}}
        },
        async post(url, body, cfg) {
            calls.push(['POST', url, body?.username])
            assert.equal(body.username, '09120000000')
            return ok({data: {auth: true, token: 'tok-new', user_id: 'uid-1'}})
        },
    }
    setLookapoSessionStore({load: () => ({token: 'tok-old', userId: 'uid-0', at: 1}), save: () => {}})
    const first = await ensureLookapoSession(ENV, http)
    assert.equal(first.ok, true)
    assert.equal(first.relogged, true)
    assert.deepEqual(calls.map((c) => c[0] + ' ' + (c[1].split('/').pop() || '')), ['GET profile', 'POST signin'])
    profileStatus = 200
    calls.length = 0
    const second = await ensureLookapoSession(ENV, http)
    assert.equal(second.ok, true)
    assert.equal(second.relogged, false)
    assert.equal(second.subscriptionDays, 180)
    assert.deepEqual(calls.length, 1)
    assert.equal(calls[0][2], 'tok-new', 'the new token is used for the next check')
})

test('lookapoStreamsForTitle matches the IMDb id and returns dubbed rows', async () => {
    resetLookapoState()
    const http = {
        async get(url, cfg) {
            assert.match(cfg.headers?.token || '', /./)
            if (url.endsWith('/api/app/account/profile')) return ok({data: {subscription_remaining_days: 100}})
            if (url.includes('/api/app/explore/search')) {
                assert.match(url, /[?&]search=Oppenheimer/)
                assert.ok(!/[?&]q=/.test(url), 'the site reads the query from the \'search\' parameter')
                return ok({data: [
                {id: 54848, title_type_id: 1, title_english: 'Oppenheimer', year: '2023', has_dubbed: true},
                ]})
            }
            if (url.endsWith('/api/app/titles/54848')) return ok({links: [
                row(317733, 'BluRay 1080p'),
                row(317730, 'BluRay 1080p', {is_dubbed: false}),
                row(317734, 'BluRay 720p'),
                row(317735, 'BluRay 1080p', {sound: 'DTS', encoder: 'REM'}),
            ], data: {imdb: 'tt15398776', title_english: 'Oppenheimer'}})
            return {status: 404, data: {}}
        },
        async post() { return ok({data: {token: 'tok', user_id: 'uid'}}) },
    }
    setLookapoSessionStore({load: () => ({token: 'tok', userId: 'uid', at: 1}), save: () => {}})
    const streams = await lookapoStreamsForTitle({imdbId: 'tt15398776', title: 'Oppenheimer', type: 'movie'}, ENV, http)
    assert.equal(streams.length, 3)
    assert.ok(streams.every((s) => s.audioType === 'dubbed'))
    assert.equal(streams[0].behaviorHints.bingeGroup, 'lookapo-dubbed-1080p')
    assert.ok(streams.some((s) => s.behaviorHints.bingeGroup === 'lookapo-dubbed-720p'))
})

import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import {
    clearMobomoviesCache, isMobomoviesEnabled, mobomoviesStreamsForTitle, resetMobomoviesSessions,
    setMobomoviesSessionStore, signInMobomovies, tokenFromLoginAnswer,
} from '../src/providers/mobomovies.js'
import {checkMobomoviesAccount, fileSessionStore} from '../src/node/mobomovies-session.js'
import {settingsFor, decodeConfig, encodeConfig} from '../src/core/config.js'
import {PROVIDERS} from '../src/providers/index.js'

const FILE = {file_type: 'Dubbed', resolution: '1080p', codec: 'x264', file_url: 'https://dl.example/Interstellar.1080p.Dubbed.mkv'}

// A fake MoboMovies API: /user/auth/login hands out tokens t1, t2, ...; tokens in `revoked` are refused.
function fakeApi({password = 'secret', vip = true, revoked = new Set(), loginShape = (t) => ({token: t})} = {}) {
    const calls = []
    let n = 0
    const body = (status, data) => ({status, json: async () => data})
    const fetcher = async (url, {method = 'GET', headers = {}, body: sent} = {}) => {
        const u = new URL(url)
        calls.push({method, path: u.pathname, auth: headers.Authorization || null, device: headers['X-Device-Id'] || null, sent: sent ? JSON.parse(sent) : null})
        if (u.pathname.endsWith('/user/auth/login')) {
            const b = JSON.parse(sent)
            if (b.password !== password) return body(422, {message: 'These credentials do not match our records.'})
            return body(200, loginShape(`t${++n}`))
        }
        const token = String(headers.Authorization || '').replace('Bearer ', '')
        if (u.pathname.endsWith('/posts')) return body(200, {data: [{id: 900, imdb_id: 'tt0816692', post_type: 'movie'}]})
        if (!token || revoked.has(token)) return body(401, {message: 'Unauthenticated.'})
        if (u.pathname.endsWith('/user/me')) return body(200, {data: {email: 'a@b.c', has_active_vip: vip, subscription_expire_at: '2099-01-01T00:00:00Z'}})
        if (/\/user\/posts\/900\/files$/.test(u.pathname)) return vip ? body(200, {data: [FILE]}) : body(403, {message: 'VIP needed'})
        return body(404, null)
    }
    return {fetcher, calls}
}

const ENV = {ENABLE_MOBOMOVIES: '1', MOBOMOVIES_EMAIL: 'me@example.com', MOBOMOVIES_PASSWORD: 'secret'}
const TITLE = {imdbId: 'tt0816692', title: 'Interstellar', type: 'movie'}
const reset = () => { resetMobomoviesSessions(); clearMobomoviesCache() }

test('MoboMovies is on with an e-mail sign-in alone', () => {
    assert.equal(isMobomoviesEnabled(ENV), true)
    assert.equal(isMobomoviesEnabled({...ENV, MOBOMOVIES_PASSWORD: ''}), false)
})

test('The sign-in token is found in the usual answer shapes', () => {
    assert.equal(tokenFromLoginAnswer({token: '12|abcdefgh'}), '12|abcdefgh')
    assert.equal(tokenFromLoginAnswer({data: {user: {id: 1}, access_token: 'abcdefghij'}}), 'abcdefghij')
    assert.equal(tokenFromLoginAnswer({data: {token: {plainTextToken: '5|zzzzzzzzzz'}}}), '5|zzzzzzzzzz')
    assert.equal(tokenFromLoginAnswer({message: 'ok'}), '')
})

test('The server signs in by itself and uses the token for files', async () => {
    reset()
    const api = fakeApi({loginShape: (t) => ({data: {user: {id: 7}, token: `${t}-long-token`}})})
    const streams = await mobomoviesStreamsForTitle(TITLE, ENV, api.fetcher)
    assert.equal(streams.length, 1)
    const login = api.calls.find((c) => c.path.endsWith('/user/auth/login'))
    assert.deepEqual(login.sent, {email: 'me@example.com', password: 'secret', remember: true})
    assert.ok(login.device, 'sends a device id')
    assert.equal(api.calls.find((c) => c.path.endsWith('/files')).auth, 'Bearer t1-long-token')
})

test('A refused token makes the server sign in again', async () => {
    reset()
    const revoked = new Set()
    const api = fakeApi({revoked, loginShape: (t) => ({token: `${t}-long-token`})})
    await signInMobomovies(ENV, api.fetcher)
    revoked.add('t1-long-token')
    const streams = await mobomoviesStreamsForTitle(TITLE, ENV, api.fetcher)
    assert.equal(streams.length, 1)
    assert.equal(api.calls.filter((c) => c.path.endsWith('/user/auth/login')).length, 2)
    assert.equal(api.calls.filter((c) => c.path.endsWith('/files')).at(-1).auth, 'Bearer t2-long-token')
})

test('A wrong password falls back to the saved tokens and is not retried on every request', async () => {
    reset()
    const api = fakeApi({password: 'other', loginShape: (t) => ({token: `${t}-long-token`})})
    const env = {...ENV, MOBOMOVIES_TOKEN: 'backup-token-1'}
    const streams = await mobomoviesStreamsForTitle(TITLE, env, api.fetcher)
    assert.equal(streams.length, 1)
    assert.equal(api.calls.find((c) => c.path.endsWith('/files')).auth, 'Bearer backup-token-1')
    clearMobomoviesCache()
    await mobomoviesStreamsForTitle(TITLE, env, api.fetcher)
    assert.equal(api.calls.filter((c) => c.path.endsWith('/user/auth/login')).length, 1)
})

test('The session is saved to disk and reused after a restart', async () => {
    reset()
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mobo-')), 'session.json')
    const api = fakeApi({loginShape: (t) => ({token: `${t}-long-token`})})
    setMobomoviesSessionStore(fileSessionStore(file))
    const first = await checkMobomoviesAccount(ENV, api.fetcher)
    assert.equal(first.signedIn, true)
    assert.equal(first.vip, true)
    assert.ok(first.daysLeft > 1000)
    assert.equal((fs.statSync(file).mode & 0o777).toString(8), '600')
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /secret/, 'the password is never written')
    // "Restart": a fresh memory loads the file and does not sign in again.
    resetMobomoviesSessions()
    setMobomoviesSessionStore(fileSessionStore(file))
    await checkMobomoviesAccount(ENV, api.fetcher)
    assert.equal(api.calls.filter((c) => c.path.endsWith('/user/auth/login')).length, 1)
    reset()
})

test('Personal links never get the server e-mail sign-in unless shared', () => {
    const env = {...ENV, MOBOMOVIES_TOKEN: 'server'}
    const none = settingsFor(env, PROVIDERS, decodeConfig(encodeConfig({s: ['mobomovies']})))
    assert.equal(none.MOBOMOVIES_EMAIL, undefined)
    assert.equal(none.MOBOMOVIES_PASSWORD, undefined)
    const own = settingsFor({...env, SHARE_SERVER_LOGINS: '1'}, PROVIDERS, decodeConfig(encodeConfig({s: ['mobomovies'], v: {mobomovies: {token: 'mine'}}})))
    assert.equal(own.MOBOMOVIES_EMAIL, undefined)
    assert.equal(own.MOBOMOVIES_TOKEN, 'mine')
    const shared = settingsFor({...env, SHARE_SERVER_LOGINS: '1'}, PROVIDERS, decodeConfig(encodeConfig({s: ['mobomovies']})))
    assert.equal(shared.MOBOMOVIES_EMAIL, 'me@example.com')
})

test('The status check tells logged-in tokens from refused ones and never signs in', async () => {
    reset()
    const {mobomoviesLoginStatus} = await import('../src/node/mobomovies-session.js')
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mobo-')), 'session.json')
    fs.writeFileSync(file, JSON.stringify({sessions: {'me@example.com': {token: 'good-token-1', deviceId: 'd'}}}))
    const api = fakeApi({revoked: new Set(['old-token-1'])})
    const r = await mobomoviesLoginStatus({...ENV, MOBOMOVIES_TOKEN: 'old-token-1, good-token-1'}, api.fetcher, {sessionFile: file})
    assert.deepEqual(r.map((x) => [x.source, x.loggedIn, x.vip]), [
        ['saved session (m***@example.com)', true, true],
        ['MOBOMOVIES_TOKEN #1', false, false],
    ])
    assert.equal(r[1].status, 401)
    assert.equal(api.calls.filter((c) => c.path.endsWith('/user/auth/login')).length, 0)
    const none = await mobomoviesLoginStatus({}, api.fetcher, {sessionFile: file + '.missing'})
    assert.deepEqual(none, [])
    const down = await mobomoviesLoginStatus({MOBOMOVIES_TOKEN: 'x-token-1'}, async () => { throw new Error('offline') }, {sessionFile: file + '.missing'})
    assert.equal(down[0].status, 0)
})

test('Sign-up script: random password goes only into the settings file, never to the screen', async () => {
    const http = await import('node:http')
    const {execFile} = await import('node:child_process')
    const got = []
    let refuse = false
    const server = http.createServer((req, res) => {
        let b = ''
        req.on('data', (c) => { b += c })
        req.on('end', () => {
            if (req.url.endsWith('/user/me')) got.me = req.headers.authorization
            else got.push({path: req.url, body: JSON.parse(b || '{}')})
            if (refuse) { res.writeHead(422, {'content-type': 'application/json'}); return res.end(JSON.stringify({message: 'The email has already been taken.'})) }
            if (req.url.endsWith('/user/me')) { res.writeHead(200, {'content-type': 'application/json'}); return res.end(JSON.stringify({data: {has_active_vip: true, subscription_expire_at: '2099-01-01'}})) }
            if (req.url.endsWith('/login')) { res.writeHead(200, {'content-type': 'application/json'}); return res.end(JSON.stringify({token: 'new-token-123'})) }
            res.writeHead(201, {'content-type': 'application/json'})
            res.end(JSON.stringify({message: 'Please verify your e-mail.'}))
        })
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobo-'))
    const envFile = path.join(dir, 'parsstream.env')
    const sessionFile = path.join(dir, 'mobo-session.json')
    fs.writeFileSync(envFile, `TMDB_API_KEY=k\nENABLE_MOBOMOVIES=0\nMOBOMOVIES_SESSION_FILE=${sessionFile}\n`, {mode: 0o640})
    const run = (...extra) => new Promise((resolve) => execFile(process.execPath, ['scripts/mobo-signup.js', 'server@example.com', '--env-file', envFile, '--no-restart', ...extra],
        {env: {...process.env, MOBOMOVIES_BASEURL: `http://127.0.0.1:${server.address().port}/api`}}, (error, stdout, stderr) => resolve({code: error?.code || 0, out: stdout + stderr})))
    try {
        const first = await run()
        assert.equal(first.code, 0, first.out)
        assert.equal(got[0].path, '/api/user/auth/signup')
        assert.match(first.out, /SIGN-UP SUCCESSFUL/)
        assert.match(first.out, /LOGIN CHECK OK/)
        assert.match(first.out, /VIP ACTIVE until 2099-01-01/)
        assert.ok(!first.out.includes('new-token-123'), 'token is not printed')
        assert.equal(JSON.parse(fs.readFileSync(sessionFile, 'utf8')).sessions['server@example.com'].token, 'new-token-123')
        assert.equal(got.me, 'Bearer new-token-123')
        assert.equal(got[1].path, '/api/user/auth/login')
        assert.equal(got[1].body.password, got[0].body.password)
        const pw = got[0].body.password
        assert.ok(pw.length >= 24)
        assert.equal(got[0].body.password_confirmation, pw)
        assert.equal(got[0].body.email, 'server@example.com')
        assert.ok(!first.out.includes(pw), 'password is not printed')
        const saved = fs.readFileSync(envFile, 'utf8')
        assert.match(saved, /^TMDB_API_KEY=k$/m)
        assert.match(saved, /^ENABLE_MOBOMOVIES=1$/m)
        assert.doesNotMatch(saved, /ENABLE_MOBOMOVIES=0/)
        assert.ok(saved.includes(`MOBOMOVIES_PASSWORD=${pw}\n`))
        assert.equal((fs.statSync(envFile).mode & 0o777).toString(8), '640')
        // A second run does not overwrite the account without --replace.
        const second = await run()
        assert.equal(second.code, 2)
        assert.equal(got.length, 2)
        // A refused sign-up says so and writes nothing.
        refuse = true
        const before = fs.readFileSync(envFile, 'utf8')
        const third = await run('--replace')
        assert.equal(third.code, 1)
        assert.match(third.out, /SIGN-UP FAILED \(HTTP 422\): The email has already been taken\./)
        assert.equal(fs.readFileSync(envFile, 'utf8'), before)
    } finally {
        server.close()
    }
})

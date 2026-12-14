import test from 'node:test'
import assert from 'node:assert/strict'
import {resetMobomoviesSessions} from '../src/providers/mobomovies.js'
import {sendAlert, watchMobomovies} from '../src/node/mobomovies-watch.js'

const DAY = 24 * 3600_000
const ENV = {ENABLE_MOBOMOVIES: '1', MOBOMOVIES_EMAIL: 'me@example.com', MOBOMOVIES_PASSWORD: 'secret'}

// A fake MoboMovies API: login gives token-1-abcdef, token-2-abcdef, ...; tokens in `revoked` get 401; /user/me reports VIP.
function fakeApi({vip = true, expiresAt = new Date(Date.now() + 30 * DAY).toISOString(), revoked = new Set(), down = false} = {}) {
    const calls = []
    let n = 0
    const body = (status, data) => ({status, json: async () => data})
    const fetcher = async (url, {headers = {}, body: sent} = {}) => {
        if (down) throw new Error('connect ETIMEDOUT')
        const u = new URL(url)
        calls.push(u.pathname)
        if (u.pathname.endsWith('/user/auth/login')) {
            if (JSON.parse(sent).password !== 'secret') return body(422, {message: 'These credentials do not match our records.'})
            return body(200, {token: `token-${++n}-abcdef`})
        }
        const token = String(headers.Authorization || '').replace('Bearer ', '')
        if (!token || revoked.has(token)) return body(401, {message: 'Unauthenticated.'})
        if (u.pathname.endsWith('/user/me')) return body(200, {data: {has_active_vip: vip, subscription_expire_at: expiresAt}})
        return body(404, null)
    }
    return {fetcher, calls}
}

test.beforeEach(() => resetMobomoviesSessions())

test('ok when signed in with plenty of VIP days', async () => {
    const r = await watchMobomovies(ENV, {fetcher: fakeApi().fetcher})
    assert.equal(r.level, 'ok')
    assert.match(r.message, /VIP active/)
    assert.ok(r.daysLeft >= 29)
})

test('warns when VIP ends within the warning window', async () => {
    const api = fakeApi({expiresAt: new Date(Date.now() + 2.5 * DAY).toISOString()})
    const r = await watchMobomovies(ENV, {fetcher: api.fetcher, warnDays: 3})
    assert.equal(r.level, 'warn')
    assert.match(r.message, /ends soon.*2 days left/)
})

test('warns when VIP has ended', async () => {
    const r = await watchMobomovies(ENV, {fetcher: fakeApi({vip: false}).fetcher})
    assert.equal(r.level, 'warn')
    assert.match(r.message, /VIP has ended/)
})

test('signs in again when the saved token was signed out', async () => {
    const api = fakeApi({revoked: new Set(['token-1-abcdef'])})
    const r = await watchMobomovies(ENV, {fetcher: api.fetcher})
    assert.equal(r.level, 'ok')
    assert.equal(api.calls.filter((p) => p.endsWith('/user/auth/login')).length, 2)
})

test('warns, without retrying forever, when the password is refused', async () => {
    const r = await watchMobomovies({...ENV, MOBOMOVIES_PASSWORD: 'wrong'}, {fetcher: fakeApi().fetcher})
    assert.equal(r.level, 'warn')
    assert.match(r.message, /sign-in failed \(HTTP 422\)/)
})

test('error when MoboMovies cannot be reached', async () => {
    const r = await watchMobomovies(ENV, {fetcher: fakeApi({down: true}).fetcher})
    assert.equal(r.level, 'error')
})

test('Telegram alert is skipped when not configured and sent when it is', async () => {
    assert.deepEqual(await sendAlert({}, 'x'), {sent: false, reason: 'not configured'})
    const seen = []
    const fetcher = async (url, {body}) => { seen.push({url, body: JSON.parse(body)}); return {status: 200} }
    const r = await sendAlert({MOBOMOVIES_ALERT_BOT_TOKEN: '123:abc', MOBOMOVIES_ALERT_CHAT_ID: '42'}, 'VIP ends soon', fetcher)
    assert.equal(r.sent, true)
    assert.match(seen[0].url, /api\.telegram\.org\/bot123:abc\/sendMessage$/)
    assert.deepEqual(seen[0].body, {chat_id: '42', text: 'ParsStream: VIP ends soon'})
})

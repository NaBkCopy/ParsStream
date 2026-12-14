// MoboMovies automatic sign-in on the Node server:
//   - keeps the signed-in token in a small file (default next to the Telegram index, mode 600), so a
//     restart does not sign in again;
//   - signs in at start and checks the account's VIP every 12 hours, logging how many days are left
//     (journalctl -u parsstream | grep mobomovies).
import fs from 'node:fs'
import nodePath from 'node:path'

import {
    isMobomoviesEnabled, mobomoviesAccountStatus, mobomoviesLogin, setMobomoviesSessionStore, signInMobomovies,
} from '../providers/mobomovies.js'

export function mobomoviesSessionFile(env = {}) {
    if (env.MOBOMOVIES_SESSION_FILE) return env.MOBOMOVIES_SESSION_FILE
    const dir = env.TG_DB_PATH ? nodePath.dirname(env.TG_DB_PATH) : nodePath.join(process.cwd(), 'data')
    return nodePath.join(dir, 'mobomovies-session.json')
}

export function fileSessionStore(file) {
    return {
        load() {
            try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
        },
        save(data) {
            fs.mkdirSync(nodePath.dirname(file), {recursive: true})
            fs.writeFileSync(file + '.tmp', JSON.stringify(data), {mode: 0o600})
            fs.renameSync(file + '.tmp', file)
        },
    }
}

const DAY = 24 * 3600_000

/** Sign in (or reuse the saved session) and report the VIP state. Returns a plain summary. */
export async function checkMobomoviesAccount(env, fetcher = fetch) {
    const signIn = await signInMobomovies(env, fetcher)
    if (!signIn.ok) return {signedIn: false, reason: signIn.message, status: signIn.status}
    let me = await mobomoviesAccountStatus({token: signIn.token}, env, fetcher)
    if (!me.ok && me.status === 401) {
        // The saved token was signed out: sign in again.
        const again = await signInMobomovies(env, fetcher, {force: true})
        if (!again.ok) return {signedIn: false, reason: again.message, status: again.status}
        me = await mobomoviesAccountStatus({token: again.token}, env, fetcher)
    }
    const daysLeft = me.expiresAt && !Number.isNaN(Date.parse(me.expiresAt)) ? Math.floor((Date.parse(me.expiresAt) - Date.now()) / DAY) : null
    return {signedIn: true, vip: me.vip, expiresAt: me.expiresAt, daysLeft, status: me.status}
}

/** Called once when the server starts. */
export function startMobomoviesSession(env, {fetcher = fetch, everyMs = 12 * 3600_000} = {}) {
    if (!mobomoviesLogin(env)) return null
    setMobomoviesSessionStore(fileSessionStore(mobomoviesSessionFile(env)))
    if (!isMobomoviesEnabled(env)) return null
    const run = async () => {
        try {
            const r = await checkMobomoviesAccount(env, fetcher)
            const level = !r.signedIn || !r.vip || (r.daysLeft !== null && r.daysLeft < 3) ? 'warn' : 'info'
            console.log(JSON.stringify({level, source: 'mobomovies', message: 'account check', ...r}))
        } catch (error) {
            console.error(JSON.stringify({level: 'error', source: 'mobomovies', message: 'account check failed', error: String(error?.message || error)}))
        }
    }
    run()
    const timer = setInterval(run, everyMs)
    timer.unref?.()
    return {stop: () => clearInterval(timer), run}
}

/**
 * Is the server logged in to MoboMovies? Only looks, never signs in: asks /user/me with the saved
 * session token and with each MOBOMOVIES_TOKEN. One entry per token: {source, loggedIn, vip,
 * expiresAt, daysLeft, status}. status 0 means MoboMovies could not be reached.
 */
export async function mobomoviesLoginStatus(env = {}, fetcher = fetch, {sessionFile = mobomoviesSessionFile(env)} = {}) {
    const tokens = []
    const saved = fileSessionStore(sessionFile).load()
    for (const [email, s] of Object.entries(saved?.sessions || {})) {
        if (s?.token) tokens.push({source: `saved session (${email.replace(/^(.).*(@.*)$/, '$1***$2')})`, token: String(s.token), deviceId: String(s.deviceId || '')})
    }
    const devices = String(env.MOBOMOVIES_DEVICE_ID || '').split(',').map((s) => s.trim()).filter(Boolean)
    String(env.MOBOMOVIES_TOKEN || '').split(',').map((s) => s.trim()).filter(Boolean).forEach((token, i) => {
        if (!tokens.some((t) => t.token === token)) tokens.push({source: `MOBOMOVIES_TOKEN #${i + 1}`, token, deviceId: devices[i] || devices[0] || ''})
    })
    const out = []
    for (const t of tokens) {
        let me
        try { me = await mobomoviesAccountStatus(t, env, fetcher) } catch { me = {ok: false, status: 0, vip: false, expiresAt: ''} }
        const daysLeft = me.expiresAt && !Number.isNaN(Date.parse(me.expiresAt)) ? Math.floor((Date.parse(me.expiresAt) - Date.now()) / DAY) : null
        out.push({source: t.source, loggedIn: me.ok, vip: me.ok && me.vip, expiresAt: me.expiresAt, daysLeft, status: me.status})
    }
    return out
}

/** Set KEY=value lines in an env file (replacing old ones), keeping its other lines and its mode. */
export function setEnvFileValues(file, values) {
    const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    const keys = Object.keys(values)
    const kept = old.split('\n').filter((line) => !keys.some((k) => line.startsWith(`${k}=`)))
    while (kept.length && kept.at(-1) === '') kept.pop()
    const lines = [...kept, ...keys.map((k) => `${k}=${values[k]}`)]
    const mode = fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600
    fs.writeFileSync(file + '.tmp', lines.join('\n') + '\n', {mode})
    fs.chmodSync(file + '.tmp', mode)
    fs.renameSync(file + '.tmp', file)
}

#!/usr/bin/env node
// Make ONE MoboMovies account for the server, with a random password that only the server knows.
//
//   cd /opt/parsstream && sudo node scripts/mobo-signup.js you@example.com
//
// - The password is made here (24 random characters) and written only into /etc/parsstream.env
//   as MOBOMOVIES_PASSWORD. It is never printed.
// - The e-mail is written there as MOBOMOVIES_EMAIL. Open the confirmation mail MoboMovies sends.
// - It stops if the settings file already has a MoboMovies e-mail (add --replace to swap it).
// - When the login works and VIP is active, the API token is saved where the server reads it and
//   the service is restarted, so MoboMovies shows up in Nuvio (--no-restart to skip the restart).
//
// The account still needs VIP before the server can list MoboMovies files.
import crypto from 'node:crypto'
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import nodePath from 'node:path'
import {mobomoviesAccountStatus, setMobomoviesSessionStore, signInMobomovies, signUpMobomovies} from '../src/providers/mobomovies.js'
import {fileSessionStore, mobomoviesSessionFile, setEnvFileValues} from '../src/node/mobomovies-session.js'

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback }
const email = args.find((a) => !a.startsWith('--') && /@/.test(a))
const envFile = opt('--env-file', '/etc/parsstream.env')

if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    console.error('Usage: sudo node scripts/mobo-signup.js you@example.com [--name Name] [--env-file /etc/parsstream.env] [--replace]')
    process.exit(2)
}
const current = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : ''
if (/^MOBOMOVIES_EMAIL=\S/m.test(current) && !flag('--replace')) {
    console.error(`${envFile} already has MOBOMOVIES_EMAIL. Add --replace to make a new account instead.`)
    process.exit(2)
}
try { fs.accessSync(fs.existsSync(envFile) ? envFile : '/etc', fs.constants.W_OK) } catch {
    console.error(`Cannot write ${envFile}: run with sudo.`)
    process.exit(2)
}

// Letters and digits plus a symbol and a digit, so password rules (if any) are met.
const password = crypto.randomBytes(18).toString('base64url').replace(/[-_]/g, 'x') + 'A9!'
const name = opt('--name', email.split('@')[0].replace(/[^a-zA-Z0-9]+/g, ' ').trim() || 'ParsStream')
// The server's own settings (TG_DB_PATH, MOBOMOVIES_SESSION_FILE, ...) from the env file.
const fileEnv = Object.fromEntries(current.split('\n').map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]))
const env = {...fileEnv, ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === 'string'))}

const r = await signUpMobomovies({email, password, name}, env)
if (!r.ok) {
    console.error(`SIGN-UP FAILED (HTTP ${r.status || 'no answer'}): ${r.message}`)
    console.error('Nothing was written. No account was made.')
    process.exit(1)
}
setEnvFileValues(envFile, {ENABLE_MOBOMOVIES: '1', MOBOMOVIES_EMAIL: email, MOBOMOVIES_PASSWORD: password})
console.log(`SIGN-UP SUCCESSFUL: MoboMovies made the account for ${email}.`)
if (r.message && !/^HTTP/.test(r.message)) console.log(`MoboMovies says: ${r.message}`)
console.log(`E-mail and the random password are saved in ${envFile} (password not shown).`)

// Sign in once with the new account. The API token it gets is saved where the server reads it.
const sessionFile = mobomoviesSessionFile(env)
setMobomoviesSessionStore(fileSessionStore(sessionFile))
const login = await signInMobomovies({...env, MOBOMOVIES_EMAIL: email, MOBOMOVIES_PASSWORD: password}, undefined, {force: true})
if (!login.ok) {
    console.log(`LOGIN CHECK NOT YET: ${login.message} (HTTP ${login.status || 'no answer'}).`)
    console.log('Usually this means the confirmation mail has not been clicked yet.')
    console.log('Next: click the confirmation mail, then run: sudo systemctl restart parsstream')
    console.log('(the server then signs in and saves the token by itself; check with scripts/mobo-status.js)')
    process.exit(0)
}
// The server runs as its own user: give it the token file.
try {
    const dir = fs.statSync(nodePath.dirname(sessionFile))
    fs.chownSync(sessionFile, dir.uid, dir.gid)
} catch { /* not root: the file already belongs to whoever runs this */ }
console.log(`LOGIN CHECK OK: API token saved for the server in ${sessionFile} (token not shown).`)

const me = await mobomoviesAccountStatus({token: login.token}, env)
if (!me.ok) {
    console.log(`VIP CHECK FAILED: MoboMovies did not answer /user/me (HTTP ${me.status || 'no answer'}).`)
} else if (!me.vip) {
    console.log('NO VIP: the account works but has no active VIP, so MoboMovies will not show in Nuvio yet.')
    console.log('After VIP is added, run: sudo systemctl restart parsstream')
    process.exit(0)
} else {
    console.log(`VIP ACTIVE${me.expiresAt ? ` until ${me.expiresAt}` : ''}.`)
}
if (args.includes('--no-restart')) {
    console.log('Next: sudo systemctl restart parsstream   (then MoboMovies shows up in Nuvio)')
} else {
    try {
        execFileSync('systemctl', ['restart', 'parsstream'], {stdio: 'ignore'})
        console.log('READY: parsstream restarted with the new account. MoboMovies links now show up in Nuvio.')
    } catch {
        console.log('Could not restart parsstream. Run: sudo systemctl restart parsstream')
    }
}

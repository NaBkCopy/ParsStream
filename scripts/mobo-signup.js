#!/usr/bin/env node
// Make ONE MoboMovies account for the server, with a random password that only the server knows.
//
//   cd /opt/parsstream && sudo node scripts/mobo-signup.js you@example.com
//
// - The password is made here (24 random characters) and written only into /etc/parsstream.env
//   as MOBOMOVIES_PASSWORD. It is never printed.
// - The e-mail is written there as MOBOMOVIES_EMAIL. Open the confirmation mail MoboMovies sends.
// - It stops if the settings file already has a MoboMovies e-mail (add --replace to swap it).
// - Then: sudo systemctl restart parsstream   (the server signs in by itself; see scripts/mobo-status.js)
//
// The account still needs VIP before the server can list MoboMovies files.
import crypto from 'node:crypto'
import fs from 'node:fs'
import {signInMobomovies, signUpMobomovies} from '../src/providers/mobomovies.js'
import {setEnvFileValues} from '../src/node/mobomovies-session.js'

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
const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === 'string'))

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

// Prove the new account works by signing in with it once.
const login = await signInMobomovies({...env, MOBOMOVIES_EMAIL: email, MOBOMOVIES_PASSWORD: password}, undefined, {force: true})
if (login.ok) {
    console.log('LOGIN CHECK OK: the server can sign in with the new account.')
} else {
    console.log(`LOGIN CHECK NOT YET: ${login.message} (HTTP ${login.status || 'no answer'}).`)
    console.log('Usually this means the confirmation mail has not been clicked yet.')
}
console.log('Next: open the confirmation mail from MoboMovies, then run: sudo systemctl restart parsstream')
console.log('Check any time with: sudo -u parsstream node --env-file=/etc/parsstream.env scripts/mobo-status.js')

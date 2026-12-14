#!/usr/bin/env node
// Check the MoboMovies e-mail sign-in from the server's settings:
//
//   sudo -u parsstream node --env-file=/etc/parsstream.env scripts/mobo-check.js
//   (or on a PC: npm run mobo:check, with MOBOMOVIES_EMAIL / MOBOMOVIES_PASSWORD in .env)
//
// It signs in the way the MoboMovies app does, saves the session next to the server's other data,
// and prints whether the account has VIP and until when. The token itself is not printed.
import {checkMobomoviesAccount, fileSessionStore, mobomoviesSessionFile} from '../src/node/mobomovies-session.js'
import {mobomoviesLogin, setMobomoviesSessionStore} from '../src/providers/mobomovies.js'

const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === 'string'))
if (!mobomoviesLogin(env)) {
    console.error('Set MOBOMOVIES_EMAIL and MOBOMOVIES_PASSWORD first (in /etc/parsstream.env on the server).')
    process.exit(2)
}
const file = mobomoviesSessionFile(env)
setMobomoviesSessionStore(fileSessionStore(file))
const r = await checkMobomoviesAccount(env)
if (!r.signedIn) {
    console.error(`Sign-in failed (HTTP ${r.status}): ${r.reason}`)
    process.exit(1)
}
console.log(`Signed in. Session saved in ${file}`)
console.log(r.vip ? `VIP active${r.expiresAt ? ` until ${r.expiresAt}${r.daysLeft !== null ? ` (${r.daysLeft} days left)` : ''}` : ''}` : 'No active VIP on this account: MoboMovies files will be refused until it is renewed.')

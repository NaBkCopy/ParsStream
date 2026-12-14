#!/usr/bin/env node
// Is the server logged in to MoboMovies? Only looks; it never signs in or changes anything.
//
//   cd /opt/parsstream && sudo -u parsstream node --env-file=/etc/parsstream.env scripts/mobo-status.js
//
// Checks the saved session (MOBOMOVIES_SESSION_FILE) and every MOBOMOVIES_TOKEN against MoboMovies
// and prints one line each. Tokens are never printed.
// Exit code: 0 = at least one is logged in, 1 = none is logged in, 2 = MoboMovies could not be reached.
import {mobomoviesLoginStatus, mobomoviesSessionFile} from '../src/node/mobomovies-session.js'

const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === 'string'))
const results = await mobomoviesLoginStatus(env)
if (!results.length) {
    console.log(`NOT LOGGED IN: no saved session (${mobomoviesSessionFile(env)}) and no MOBOMOVIES_TOKEN.`)
    process.exit(1)
}
for (const r of results) {
    if (r.loggedIn) {
        const vip = r.vip ? `VIP active${r.expiresAt ? ` until ${r.expiresAt}` : ''}${r.daysLeft !== null ? ` (${r.daysLeft} days left)` : ''}` : 'no active VIP'
        console.log(`LOGGED IN      ${r.source}: ${vip}`)
    } else if (r.status === 0) {
        console.log(`UNKNOWN        ${r.source}: MoboMovies could not be reached`)
    } else {
        console.log(`NOT LOGGED IN  ${r.source}: refused (HTTP ${r.status})`)
    }
}
if (results.some((r) => r.loggedIn)) process.exit(0)
process.exit(results.every((r) => r.status === 0) ? 2 : 1)

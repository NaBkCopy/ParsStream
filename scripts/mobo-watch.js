#!/usr/bin/env node
// Daily check of the server's MoboMovies account. Run by parsstream-mobo-watch.timer, or by hand:
//
//   cd /opt/parsstream && sudo -u parsstream node --env-file=/etc/parsstream.env scripts/mobo-watch.js
//
// - Signs in again with MOBOMOVIES_EMAIL / MOBOMOVIES_PASSWORD only if MoboMovies signed the saved
//   token out, and saves the new token where the server reads it. Never makes a new account.
// - Warns when the VIP has ended or ends within MOBOMOVIES_WARN_DAYS days (default 3).
// - With MOBOMOVIES_ALERT_BOT_TOKEN and MOBOMOVIES_ALERT_CHAT_ID set, it also sends the warning as a
//   Telegram message. Tokens and passwords are never printed.
// Exit code: 0 = fine, 1 = needs you (sign-in failed, VIP ended or ending), 2 = MoboMovies unreachable.
import {fileSessionStore, mobomoviesSessionFile} from '../src/node/mobomovies-session.js'
import {DEFAULT_WARN_DAYS, sendAlert, watchMobomovies} from '../src/node/mobomovies-watch.js'
import {mobomoviesLogin, setMobomoviesSessionStore} from '../src/providers/mobomovies.js'

const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === 'string'))
if (!mobomoviesLogin(env)) {
    console.error('Set MOBOMOVIES_EMAIL and MOBOMOVIES_PASSWORD first (in /etc/parsstream.env on the server).')
    process.exit(1)
}
const warnDays = Number.parseInt(env.MOBOMOVIES_WARN_DAYS, 10)
setMobomoviesSessionStore(fileSessionStore(mobomoviesSessionFile(env)))

const r = await watchMobomovies(env, {warnDays: Number.isFinite(warnDays) && warnDays >= 0 ? warnDays : DEFAULT_WARN_DAYS})
console.log(`${r.level.toUpperCase()}: ${r.message}`)
if (r.level !== 'ok') {
    const alert = await sendAlert(env, r.message)
    if (alert.sent) console.log('Telegram alert sent.')
    else if (alert.reason !== 'not configured') console.log(`Telegram alert not sent: ${alert.reason}`)
}
process.exit(r.level === 'ok' ? 0 : r.level === 'error' ? 2 : 1)

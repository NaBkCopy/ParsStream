// Daily MoboMovies check for the server's own (paid) account: is it still signed in, and how many
// VIP days are left? Used by scripts/mobo-watch.js and deploy/oracle/parsstream-mobo-watch.timer.
//
// It never makes accounts and never changes the e-mail or password: it only signs in again with the
// saved login when MoboMovies has signed the old token out, and warns (log + optional Telegram
// message) when the VIP is about to end or has ended, so it can be renewed in time.
import {checkMobomoviesAccount} from './mobomovies-session.js'

export const DEFAULT_WARN_DAYS = 3

/** One check. Returns {level: 'ok' | 'warn' | 'error', message, ...summary}. */
export async function watchMobomovies(env = {}, {fetcher = fetch, warnDays = DEFAULT_WARN_DAYS} = {}) {
    let r
    try {
        r = await checkMobomoviesAccount(env, fetcher)
    } catch (error) {
        return {level: 'error', message: `MoboMovies could not be reached: ${error?.message || error}`, signedIn: false}
    }
    if (!r.signedIn) {
        const why = r.status ? `HTTP ${r.status}` : 'no answer'
        return {level: r.status ? 'warn' : 'error', message: `MoboMovies sign-in failed (${why}): ${r.reason}`, ...r}
    }
    if (!r.vip) return {level: 'warn', message: 'MoboMovies VIP has ended: renew it, or MoboMovies links stay hidden in Nuvio.', ...r}
    const until = r.expiresAt ? ` until ${r.expiresAt}` : ''
    if (r.daysLeft !== null && r.daysLeft <= warnDays) {
        return {level: 'warn', message: `MoboMovies VIP ends soon${until} (${r.daysLeft} days left): renew it in time.`, ...r}
    }
    const left = r.daysLeft !== null ? ` (${r.daysLeft} days left)` : ''
    return {level: 'ok', message: `MoboMovies signed in, VIP active${until}${left}.`, ...r}
}

/** Send a message with a Telegram bot, if MOBOMOVIES_ALERT_BOT_TOKEN and MOBOMOVIES_ALERT_CHAT_ID are set. */
export async function sendAlert(env, text, fetcher = fetch) {
    const token = String(env.MOBOMOVIES_ALERT_BOT_TOKEN || '').trim()
    const chat = String(env.MOBOMOVIES_ALERT_CHAT_ID || '').trim()
    if (!token || !chat) return {sent: false, reason: 'not configured'}
    try {
        const res = await fetcher(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({chat_id: chat, text: `ParsStream: ${text}`}),
        })
        return {sent: res.status === 200, reason: res.status === 200 ? '' : `HTTP ${res.status}`}
    } catch (error) {
        return {sent: false, reason: String(error?.message || error)}
    }
}

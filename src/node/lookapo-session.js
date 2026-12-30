// Lookapo automatic sign-in on the Node server:
//   - keeps the signed-in token (Token + Authorization user id) in a small file next to the
//     MoboMovies session, mode 600, so a restart does not sign in again;
//   - every add-on request already checks the login (see lookapo.js ensureLookapoSession); this
//     module only loads the saved token at start and logs the account state once.
import fs from 'node:fs'
import nodePath from 'node:path'

import {createHttp} from '../core/http.js'
import {ensureLookapoSession, isLookapoEnabled, setLookapoSessionStore} from '../providers/lookapo.js'
import {fileSessionStore} from './mobomovies-session.js'

export function lookapoSessionFile(env = {}) {
    if (env.LOOKAPO_SESSION_FILE) return env.LOOKAPO_SESSION_FILE
    const dir = env.TG_DB_PATH ? nodePath.dirname(env.TG_DB_PATH) : nodePath.join(process.cwd(), 'data')
    return nodePath.join(dir, 'lookapo-session.json')
}

/** Called once when the server starts. Returns {run} or null when the source is off. */
export function startLookapoSession(env, {http = createHttp()} = {}) {
    if (!isLookapoEnabled(env)) return null
    const file = lookapoSessionFile(env)
    try { fs.mkdirSync(nodePath.dirname(file), {recursive: true}) } catch { /* ignore */ }
    setLookapoSessionStore(fileSessionStore(file))
    const run = async () => {
        try {
            const r = await ensureLookapoSession(env, http)
            console.log(JSON.stringify({level: r.ok ? 'info' : 'warn', source: 'lookapo', message: 'login check', ...r}))
        } catch (error) {
            console.error(JSON.stringify({level: 'error', source: 'lookapo', message: 'login check failed', error: String(error?.message || error)}))
        }
    }
    run()
    return {run}
}

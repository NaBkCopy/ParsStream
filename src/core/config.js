// The personal config link.
//
// The website builds a small JSON object in the browser and puts it in the addon address:
//   https://<server>/<config>/manifest.json
// where <config> is "p1" + base64url(JSON). Nothing is stored on the server.
//
//   {
//     "s": ["mobomovies", "film2movie"],          // sources to use (missing = server default)
//     "l": "fa",                                  // catalog language: fa | en
//     "v": {"mobomovies": {"token": "..."}}        // VIP logins, per source
//   }
//
// VIP values given here are used for that person only. Without them a VIP source uses the
// server's own login only when SHARE_SERVER_LOGINS=1.
//
// A config only narrows what the server already allows (SOURCES) and supplies a person's own
// logins. Server-wide settings come from the environment.

import {fromBase64Url, isOn, toBase64Url} from './util.js'

const PREFIX = 'p1'
const MAX_LENGTH = 6000

export function encodeConfig(config) {
    return PREFIX + toBase64Url(JSON.stringify(config || {}))
}

/** Config object from the path segment, or null when it isn't one. */
export function decodeConfig(segment) {
    const raw = String(segment || '')
    if (!raw.startsWith(PREFIX) || raw.length > MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(raw)) return null
    try {
        const data = JSON.parse(fromBase64Url(raw.slice(PREFIX.length)))
        if (!data || typeof data !== 'object' || Array.isArray(data)) return null
        return {
            sources: Array.isArray(data.s) ? data.s.map(String).slice(0, 50) : null,
            lang: data.l === 'en' ? 'en' : 'fa',
            vip: data.v && typeof data.v === 'object' ? data.v : {},
        }
    } catch {
        return null
    }
}

/**
 * The settings one request runs with: server env, narrowed to the person's sources, plus the
 * VIP values the person gave for fields a source allows. Sources not chosen are switched off.
 */
export function settingsFor(env, providers, config) {
    const out = {...env}
    const allowed = new Set(providers.filter((p) => p.available(env)).map((p) => p.id))
    if (!config) return out
    const chosen = config.sources ? new Set(config.sources.filter((id) => allowed.has(id))) : allowed
    for (const p of providers) {
        const on = chosen.has(p.id)
        if (p.switchKey) out[p.switchKey] = on ? '1' : '0'
        if (!on) continue
        const given = config.vip?.[p.id] || {}
        const gaveOwn = (p.fields || []).some((f) => typeof given[f.name] === 'string' && given[f.name].trim())
        if (gaveOwn || !isOn(env.SHARE_SERVER_LOGINS)) for (const key of p.serverLoginEnv || []) delete out[key]
        for (const field of p.fields || []) {
            const value = given[field.name]
            if (typeof value === 'string' && value.trim() && value.length <= 4000) out[field.env] = value.trim()
            // Without the person's own login, the server's is used only when its owner allows it.
            else if (!isOn(env.SHARE_SERVER_LOGINS)) delete out[field.env]
        }
    }
    out.__LANG = config.lang
    out.__PERSONAL = '1'
    return out
}

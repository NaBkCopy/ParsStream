// The addon manifest. One builder for every runtime; the sources that are on decide which
// catalogs and id prefixes appear.

import {BRAND} from './format.js'
import {mergedCatalogs} from './merged.js'
import {isOn} from './util.js'

export const VERSION = '0.1.0'
export const DEFAULT_SITE_URL = 'https://nabkcopy.github.io/ParsStream'

export function siteUrl(env = {}) {
    return String(env.SITE_URL || DEFAULT_SITE_URL).replace(/\/+$/, '')
}

export function buildManifest(env, providers) {
    const lang = env.__LANG === 'en' || env.ADDON_LANG === 'en' ? 'en' : 'fa'
    const on = providers.filter((p) => p.available(env) && p.enabled(env))
    // ParsStream's merged rows; the per-source rows only when SEPARATE_CATALOGS is on.
    const catalogs = [
        ...mergedCatalogs(env, on, lang),
        ...(isOn(env.SEPARATE_CATALOGS) ? on.flatMap((p) => (p.catalogs ? p.catalogs(env, lang) : [])) : []),
    ]
    const ownPrefixes = on.flatMap((p) => p.idPrefixes || [])
    const resources = [{name: 'stream', types: ['movie', 'series'], idPrefixes: ['tt', 'tmdb:', ...ownPrefixes]}]
    if (env.__SUBTITLES === '1') resources.push({name: 'subtitles', types: ['movie', 'series'], idPrefixes: ['tt', 'tmdb:']})
    if (catalogs.length) {
        resources.push('catalog')
        resources.push({name: 'meta', types: ['movie', 'series'], idPrefixes: ownPrefixes})
    }
    const site = siteUrl(env)
    const name = String(env.ADDON_NAME || BRAND).slice(0, 40)
    return {
        id: String(env.ADDON_ID || 'community.parsstream'),
        version: VERSION,
        name: env.__PERSONAL ? `${name} ✦` : name,
        description: lang === 'en'
            ? 'Persian-dubbed movies, series and anime from Iranian sources.'
            : 'فیلم، سریال و انیمه با دوبله فارسی از منابع ایرانی.',
        logo: `${site}/brand/icon-256.png`,
        background: `${site}/brand/logo-with-name.png`,
        types: ['movie', 'series'],
        catalogs,
        resources,
        idPrefixes: ['tt', 'tmdb:', ...ownPrefixes],
        behaviorHints: {configurable: true, configurationRequired: false},
        stremioAddonsConfig: env.STREMIO_ADDONS_ISSUER ? {issuer: env.STREMIO_ADDONS_ISSUER, signature: env.STREMIO_ADDONS_SIGNATURE || ''} : undefined,
    }
}

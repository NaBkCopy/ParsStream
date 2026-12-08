// Every source ParsStream knows, described the same way so the addon core, the config link
// and the website can treat them alike.
//
//   id          short name used in config links and SOURCES
//   name/nameFa display names
//   vip         true when the source needs the viewer's own paid login
//   kinds       which Stremio types it answers
//   switchKey   env setting that turns it on (the config link flips it per request)
//   fields      VIP login fields: {name, env, label, labelFa, secret}
//   enabled(env)            on for this request?
//   streams(title, ctx)     streams for an IMDb/TMDB title (see core/lookup.js for `title`)
//   idPrefixes / catalogs / catalog / meta / ownStreams   for sources with their own catalogs
//
// SOURCES=a,b,c in the server env limits which sources a server offers at all.

import {splitList, isOn} from '../core/util.js'
import {mobomoviesStreamsForTitle, isMobomoviesEnabled} from './mobomovies.js'
import {film2movieStreamsForTitle, isFilm2movieEnabled} from './film2movie.js'
import {
    CARTOONFLIX_PREFIX, isCartoonflixEnabled, cartoonflixManifestCatalogs, cartoonflixListCatalog,
    cartoonflixGetMeta, cartoonflixGetStreams, cartoonflixStreamsForTitle,
} from './cartoonflix.js'
import {
    PERSIANHIVE_PREFIX, isPersianhiveEnabled, persianhiveManifestCatalogs, persianhiveListCatalog,
    persianhiveGetMeta, persianhiveGetStreams,
} from './persianhive.js'
import {isNamakadeEnabled} from './namakade.js'
import {NAMAKADE_PREFIX, namakadeCatalogs, namakadeCatalog, namakadeMeta, namakadeOwnStreams} from './namakade-catalog.js'
import {namakadeStreamsForTitle} from './namakade-match.js'
import {routeNamakadeStreams} from '../relay/namakade-media.js'
import {SITES} from './sites.js'
import {FARSIPLEX_PREFIX, isFarsiplexEnabled, farsiplexCatalogs, farsiplexCatalog, farsiplexMeta, farsiplexStreams} from './farsiplex.js'

const both = ['movie', 'series']

function source(spec) {
    return {
        vip: false,
        kinds: both,
        fields: [],
        ...spec,
        available(env = {}) {
            const only = splitList(env.SOURCES)
            return !only.length || only.includes(spec.id)
        },
    }
}

export const PROVIDERS = [
    source({
        id: 'mobomovies',
        name: 'MoboMovies',
        nameFa: 'موبو مووی',
        vip: true,
        about: '1080p MKV, Persian dub + Persian subtitles, direct links',
        aboutFa: 'فایل MKV با کیفیت 1080p، دوبله و زیرنویس فارسی، لینک مستقیم',
        switchKey: 'ENABLE_MOBOMOVIES',
        fields: [{name: 'token', env: 'MOBOMOVIES_TOKEN', label: 'MoboMovies sign-in token', labelFa: 'توکن ورود موبو مووی', secret: true}],
        enabled: (env) => isMobomoviesEnabled(env),
        streams: (t, ctx) => mobomoviesStreamsForTitle(t, ctx.env, ctx.fetcher),
    }),
    source({
        id: 'film2movie',
        name: 'Film2Movie',
        nameFa: 'فیلم۲مووی',
        about: 'Large Persian-dub library, no login',
        aboutFa: 'آرشیو بزرگ دوبله فارسی، بدون ورود',
        switchKey: 'ENABLE_FILM2MOVIE',
        enabled: (env) => isFilm2movieEnabled(env),
        streams: (t, ctx) => film2movieStreamsForTitle(t, ctx.env, ctx.http),
    }),
    source({
        id: 'cartoonflix',
        name: 'CartoonFlix',
        nameFa: 'کارتون فلیکس',
        about: 'Dubbed cartoons, animation and anime, with its own catalogs',
        aboutFa: 'کارتون، انیمیشن و انیمه دوبله، با کاتالوگ',
        switchKey: 'ENABLE_CARTOONFLIX',
        idPrefixes: [CARTOONFLIX_PREFIX],
        enabled: (env) => isCartoonflixEnabled(env),
        streams: (t, ctx) => cartoonflixStreamsForTitle(t, ctx.env, ctx.http),
        catalogs: (env, lang) => cartoonflixManifestCatalogs(env, lang),
        catalog: (type, id, extra, ctx) => cartoonflixListCatalog(id, extra.search, ctx.env, ctx.http, extra.skip),
        meta: (type, id, ctx) => cartoonflixGetMeta(id, ctx.env, ctx.http),
        ownStreams: async (type, id, ctx) => (await cartoonflixGetStreams(id, ctx.env, ctx.http))?.streams || [],
    }),
    source({
        id: 'persianhive',
        name: 'PersianHive',
        nameFa: 'پرشین هایو',
        about: 'Iranian series and films, built-in index',
        aboutFa: 'سریال و فیلم ایرانی، فهرست داخلی',
        switchKey: 'ENABLE_PERSIANHIVE',
        idPrefixes: [PERSIANHIVE_PREFIX],
        enabled: (env) => isPersianhiveEnabled(env),
        catalogs: (env, lang) => persianhiveManifestCatalogs(env, lang),
        catalog: (type, id, extra, ctx) => persianhiveListCatalog(id, extra.search, ctx.env, ctx.http, extra.skip),
        meta: (type, id, ctx) => persianhiveGetMeta(id, ctx.env),
        ownStreams: async (type, id, ctx) => (await persianhiveGetStreams(id, {...ctx.env, __ORIGIN: ctx.origin}))?.streams || [],
    }),
    source({
        // Streams come from the Node server's Telegram indexer (src/telegram); listed here so the
        // config link can turn them off and the website can show whether a server has them.
        id: 'telegram',
        name: 'Telegram',
        nameFa: 'ربات‌های تلگرام',
        about: 'Persian-dub files found through Telegram bots (self-hosted servers only)',
        aboutFa: 'فایل‌های دوبله از ربات‌های تلگرام (فقط سرور شخصی)',
        serverOnly: true,
        enabled: (env) => env.__TELEGRAM === '1',
    }),
    source({
        id: 'namakade',
        name: 'Namakade',
        nameFa: 'نماکده',
        about: 'Iranian, Turkish and dubbed films and series, with catalogs',
        aboutFa: 'فیلم و سریال ایرانی، ترکی و دوبله، با کاتالوگ',
        switchKey: 'ENABLE_NAMAKADE',
        idPrefixes: [NAMAKADE_PREFIX],
        enabled: (env) => isNamakadeEnabled(env),
        catalogs: (env, lang) => namakadeCatalogs(env, lang),
        catalog: (type, id, extra, ctx) => namakadeCatalog(type, id, extra, ctx),
        meta: (type, id, ctx) => namakadeMeta(type, id, ctx),
        ownStreams: (type, id, ctx) => namakadeOwnStreams(type, id, ctx),
        streams: async (t, ctx) => routeNamakadeStreams(await namakadeStreamsForTitle(t.title, t.type, t.season, t.episode, ctx.env, ctx.http), ctx.origin),
    }),
    source({
        id: 'farsiplex',
        name: 'FarsiPlex',
        nameFa: 'فارسی‌پلکس',
        about: 'Iranian films and series, with catalogs',
        aboutFa: 'فیلم و سریال ایرانی، با کاتالوگ',
        switchKey: 'ENABLE_FARSIPLEX',
        idPrefixes: [FARSIPLEX_PREFIX],
        enabled: (env) => isFarsiplexEnabled(env),
        catalogs: (env, lang) => farsiplexCatalogs(env, lang),
        catalog: (type, id, extra, ctx) => farsiplexCatalog(type, id, extra, ctx),
        meta: (type, id, ctx) => farsiplexMeta(type, id, ctx),
        ownStreams: (type, id, ctx) => farsiplexStreams(type, id, ctx),
    }),
    ...SITES.map(source),
]

/** Public description of the sources, for the website's config builder (no functions). */
export function describeSources(providers = PROVIDERS) {
    return providers.map((p) => ({
        id: p.id, name: p.name, nameFa: p.nameFa, vip: p.vip, serverOnly: Boolean(p.serverOnly), kinds: p.kinds, about: p.about, aboutFa: p.aboutFa,
        catalogs: Boolean(p.catalogs),
        fields: p.fields.map(({name, label, labelFa, secret}) => ({name, label, labelFa, secret: Boolean(secret)})),
    }))
}

export const sharesServerLogins = (env = {}) => isOn(env.SHARE_SERVER_LOGINS)

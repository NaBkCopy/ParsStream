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
import {filmkioStreamsForTitle, isFilmkioEnabled} from './filmkio.js'
import {glorytoonStreamsForTitle, isGlorytoonEnabled} from './glorytoon.js'
import {bolboliStreamsForTitle, isBolboliEnabled} from './bolboli.js'
import {lookapoStreamsForTitle, isLookapoEnabled} from './lookapo.js'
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
import {isAnimexEnabled, animexStreams} from './animex.js'
import {isPeepboxEnabled, peepboxStreams} from './peepboxtv.js'
import {F2TURKISH_PREFIX, isF2TurkishEnabled, f2turkishCatalogs, f2turkishCatalog, f2turkishMeta, f2turkishStreams} from './f2turkish.js'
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
        // The server's own e-mail sign-in: never asked of viewers, and treated like the token above
        // for personal links (used only with SHARE_SERVER_LOGINS=1 and when the viewer gave none).
        serverLoginEnv: ['MOBOMOVIES_EMAIL', 'MOBOMOVIES_PASSWORD'],
        enabled: (env) => isMobomoviesEnabled(env),
        streams: (t, ctx) => mobomoviesStreamsForTitle(t, ctx.env, ctx.fetcher),
    }),
    source({
        id: 'filmkio',
        name: 'FilmKio',
        nameFa: 'فیلم‌کیو',
        vip: true,
        about: '1080p Persian dub / hardsub / softsub, direct links (needs a FilmKio account)',
        aboutFa: 'کیفیت 1080p دوبله / هاردساب / زیرنویس، لینک مستقیم (نیاز به حساب فیلم‌کیو)',
        switchKey: 'ENABLE_FILMKIO',
        fields: [{name: 'cookie', env: 'FILMKIO_COOKIE', label: 'FilmKio login cookie', labelFa: 'کوکی ورود فیلم‌کیو', secret: true}],
        enabled: (env) => isFilmkioEnabled(env),
        streams: (t, ctx) => filmkioStreamsForTitle(t, ctx.env, ctx.http),
    }),
    source({
        id: 'glorytoon',
        name: 'Glory',
        nameFa: 'گلوری',
        about: 'Official Glory dubs (glorytoon.com), 480p–1080p MP4, free, no login',
        aboutFa: 'دوبلهٔ گلوری از سایت رسمی گلوری‌تون، ۴۸۰p تا ۱۰۸۰p، رایگان و بدون ورود',
        switchKey: 'ENABLE_GLORYTOON',
        enabled: (env) => isGlorytoonEnabled(env),
        streams: (t, ctx) => glorytoonStreamsForTitle(t, ctx.env, ctx.http),
    }),
    source({
        id: 'bolboli',
        name: 'Bolboli',
        nameFa: 'بلبلی',
        vip: true,
        about: 'Dubbed and original files from bolboli.cc (MyMoviz library); free-account files under 1 GB (480p/720p)',
        aboutFa: 'فایل‌های دوبله و زبان اصلی بلبلی (کتابخانهٔ مای‌موویز)؛ فایل‌های رایگان حساب معمولی زیر ۱ گیگ (۴۸۰p/۷۲۰p)',
        switchKey: 'ENABLE_BOLBOLI',
        fields: [{name: 'cookie', env: 'BOLBOLI_COOKIE', label: 'Bolboli login cookie', labelFa: 'کوکی ورود بلبلی', secret: true}],
        enabled: (env) => isBolboliEnabled(env),
        streams: (t, ctx) => bolboliStreamsForTitle(t, ctx.env, ctx.http),
    }),
    source({
        id: 'lookapo',
        name: 'Lookapo',
        nameFa: 'لوکاپو',
        vip: true,
        about: 'Persian-dubbed movies and series (lookapo.com), direct MKV links; needs a Lookapo account',
        aboutFa: 'فیلم و سریال دوبله فارسی لوکاپو، لینک مستقیم MKV؛ نیاز به حساب لوکاپو',
        switchKey: 'ENABLE_LOOKAPO',
        fields: [
            {name: 'user', env: 'LOOKAPO_USER', label: 'Lookapo mobile number', labelFa: 'شماره موبایل لوکاپو'},
            {name: 'password', env: 'LOOKAPO_PASSWORD', label: 'Lookapo password', labelFa: 'رمز لوکاپو', secret: true},
        ],
        serverLoginEnv: ['LOOKAPO_USER', 'LOOKAPO_PASSWORD'],
        enabled: (env) => isLookapoEnabled(env),
        streams: (t, ctx) => lookapoStreamsForTitle(t, ctx.env, ctx.http),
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
    source({
        id: 'animex',
        name: 'Animex',
        nameFa: 'انیمکس',
        about: 'Anime, dubbed and subtitled',
        aboutFa: 'انیمه، دوبله و زیرنویس',
        switchKey: 'ENABLE_ANIMEX',
        enabled: (env) => isAnimexEnabled(env),
        streams: (t, ctx) => animexStreams(t, ctx),
    }),
    source({
        id: 'peepboxtv',
        name: 'PeepBoxTV',
        nameFa: 'پیپ باکس',
        vip: true,
        about: 'VIP: movies and series from the PeepBoxTV app (your account ids)',
        aboutFa: 'VIP: فیلم و سریال از اپ پیپ باکس (شناسه‌های حساب شما)',
        switchKey: 'ENABLE_PEEPBOXTV',
        fields: [
            {name: 'userId', env: 'PEEPBOXTV_USER_ID', label: 'PeepBoxTV user id', labelFa: 'شناسهٔ کاربری پیپ باکس', secret: true},
            {name: 'androidId', env: 'PEEPBOXTV_ANDROID_ID', label: 'PeepBoxTV device id', labelFa: 'شناسهٔ دستگاه پیپ باکس', secret: true},
        ],
        enabled: (env) => isPeepboxEnabled(env),
        streams: (t, ctx) => peepboxStreams(t, ctx),
    }),
    source({
        id: 'f2turkish',
        name: 'F2Media Turkish',
        nameFa: 'سریال ترکی فیلم۲مدیا',
        about: 'Turkish series from F2Media, as a catalog',
        aboutFa: 'سریال‌های ترکی فیلم۲مدیا، با کاتالوگ',
        kinds: ['series'],
        switchKey: 'ENABLE_F2TURKISH', // gitleaks:allow (a setting name, not a secret)
        idPrefixes: [F2TURKISH_PREFIX],
        enabled: (env) => isF2TurkishEnabled(env),
        catalogs: (env, lang) => f2turkishCatalogs(env, lang),
        catalog: (type, id, extra, ctx) => f2turkishCatalog(type, id, extra, ctx),
        meta: (type, id, ctx) => f2turkishMeta(type, id, ctx),
        ownStreams: (type, id, ctx) => f2turkishStreams(type, id, ctx),
    }),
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

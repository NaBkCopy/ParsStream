// Per-bot "recipes": everything that differs between source bots lives in config, not code.
//
// A recipe is a JSON object. Only `name` and `bot` are required; every other field has a default
// that fits the common Persian download bots (search -> title -> season -> episode -> quality ->
// dub/sub -> hand-off to a file bot -> file). Patterns are regex strings (case-insensitive).
//
// {
//   "name": "mybot",                 // short id, used in cache keys and stream labels
//   "label": "My Bot",               // shown in the stream title (default: name)
//   "bot": "@MySearchBot",           // the bot the account talks to first
//   "enabled": true,
//   "types": ["movie", "series"],    // what to ask this bot for
//   "search": "{title}",             // first message; {title} {year} {season} {episode} {s} {e} {sxe}
//   "searchSeries": null,            // optional different template for series
//   "imdbStart": null,               // e.g. "/start {imdb}" for bots keyed by IMDb id (skips the search)
//   "inline": false,                 // search with Telegram inline mode (@bot query) instead of a message
//   "inlineQuery": "{title}",        // inline query template
//   "startFirst": false,             // send /start before the search (some bots need it once)
//   "numberButtons": "auto",         // bare-number keyboards: "auto" | "season" | "episode"
//   "qualityOrder": [1080, 720, 2160, 480, 360],
//   "linkPattern": "\\.(mkv|mp4)(\\?|$)",  // which http links count as the final video link
//   "requireDub": true,              // never return anything not confirmed as Persian dub
//   "preferLink": true,              // when a file comes with a direct link, give players the link
//   "pressLoneButton": true,         // press a single unknown button (e.g. "Get file")
//   "patterns": {                    // extra label patterns, added to the built-in ones
//     "dub": "...", "sub": "...", "next": "...", "get": "...", "joined": "...",
//     "notFound": "...", "wait": "...", "join": "..."
//   },
//   "timeouts": {"stepMs": 20000, "flowMs": 90000},
//   "health": {"command": "/start"}
// }
import {toRegExp} from './text.js'

export const DEFAULT_PATTERNS = {
    get: 'دریافت|دانلود|download|get\\s*file|ارسال\\s*فایل|لینک\\s*مستقیم|direct\\s*link|📥|⬇',
    joined: 'عضو\\s*شدم|عضو\\s*شده\\s*ام|joined|i\\s*joined|check|بررسی|تایید|تأیید|✅',
    join: 'عضو|عضویت|join|subscribe|کانال|channel',
    notFound: 'یافت\\s*نشد|پیدا\\s*نشد|نتیجه\\s*ای\\s*(?:یافت|پیدا)|موجود\\s*نیست|not\\s*found|no\\s*results?|nothing\\s*found',
    wait: 'لطفا\\s*صبر|لطفاً\\s*صبر|صبر\\s*کنید|در\\s*حال|please\\s*wait|searching|loading|processing|⏳|⌛',
}

const DEFAULTS = {
    enabled: true,
    types: ['movie', 'series'],
    search: '{title}',
    searchSeries: null,
    imdbStart: null,
    inline: false,
    inlineQuery: '{title}',
    startFirst: false,
    numberButtons: 'auto',
    qualityOrder: [1080, 720, 2160, 1440, 576, 480, 360],
    linkPattern: null,
    requireDub: true,
    preferLink: true,
    pressLoneButton: true,
    maxSteps: 30,
    maxPages: 15,
    titleMinScore: 0.6,
    settleMs: 700,
    timeouts: {stepMs: 20_000, flowMs: 90_000},
    health: {command: '/start'},
}

const stripAt = (v) => String(v || '').trim().replace(/^@/, '').replace(/^https?:\/\/t\.me\//i, '')

/** Validate and fill in a recipe. Throws on a recipe that can't work. */
export function normalizeRecipe(raw, globals = {}) {
    if (!raw || typeof raw !== 'object') throw new Error('recipe must be an object')
    const name = String(raw.name || '').trim()
    if (!/^[a-z0-9_-]{1,32}$/i.test(name)) throw new Error(`recipe name "${name}" must be 1-32 letters, digits, _ or -`)
    const bot = stripAt(raw.bot)
    if (!/^[A-Za-z0-9_]{4,}$/.test(bot)) throw new Error(`recipe ${name}: "bot" must be a bot username`)
    const qualityOrder = (raw.qualityOrder || globals.qualityOrder || DEFAULTS.qualityOrder).map(Number).filter(Boolean)
    const patterns = {}
    for (const [k, base] of Object.entries(DEFAULT_PATTERNS)) {
        const extra = raw.patterns?.[k]
        patterns[k] = toRegExp(extra ? `${extra}|${base}` : base)
    }
    for (const k of ['dub', 'sub', 'next', 'title']) {
        if (raw.patterns?.[k]) patterns[k] = toRegExp(raw.patterns[k])
    }
    return {
        ...DEFAULTS,
        ...raw,
        name,
        label: String(raw.label || name),
        bot,
        types: Array.isArray(raw.types) && raw.types.length ? raw.types : DEFAULTS.types,
        qualityOrder,
        linkPattern: raw.linkPattern ? toRegExp(raw.linkPattern) : null,
        patterns,
        timeouts: {...DEFAULTS.timeouts, ...(globals.timeouts || {}), ...(raw.timeouts || {})},
        health: {...DEFAULTS.health, ...(raw.health || {})},
    }
}

/** Fill a search template: {title} {year} {imdb} {season} {episode} {s} {e} {sxe}. */
export function fillTemplate(template, query) {
    const pad = (n) => String(n ?? '').padStart(2, '0')
    const values = {
        title: query.title || '',
        imdb: query.imdbId || '',
        year: query.year || '',
        season: query.season ?? '',
        episode: query.episode ?? '',
        s: query.season != null ? pad(query.season) : '',
        e: query.episode != null ? pad(query.episode) : '',
        sxe: query.season != null && query.episode != null ? `S${pad(query.season)}E${pad(query.episode)}` : '',
    }
    return String(template || '{title}').replace(/\{(\w+)\}/g, (_, k) => String(values[k] ?? '')).replace(/\s+/g, ' ').trim()
}

/** Recipes from TG_RECIPES (inline JSON) or the JSON file at TG_RECIPES_FILE. Bad entries are skipped and reported. */
export function loadRecipes({env = {}, readFile, log = () => {}} = {}) {
    let list = []
    try {
        if (env.TG_RECIPES) list = JSON.parse(env.TG_RECIPES)
        else if (readFile) {
            const text = readFile(env.TG_RECIPES_FILE || 'telegram/recipes.json')
            if (text) list = JSON.parse(text)
        }
    } catch (error) {
        log('warn', 'telegram recipes could not be read', {error: String(error?.message || error)})
        return []
    }
    if (!Array.isArray(list)) list = list?.recipes || []
    const globals = {
        qualityOrder: env.TG_QUALITY_ORDER ? String(env.TG_QUALITY_ORDER).split(',').map(Number).filter(Boolean) : undefined,
        timeouts: {
            ...(Number(env.TG_STEP_TIMEOUT_MS) ? {stepMs: Number(env.TG_STEP_TIMEOUT_MS)} : {}),
            ...(Number(env.TG_FLOW_TIMEOUT_MS) ? {flowMs: Number(env.TG_FLOW_TIMEOUT_MS)} : {}),
        },
    }
    const out = []
    for (const raw of list) {
        try {
            const recipe = normalizeRecipe(raw, globals)
            if (recipe.enabled !== false) out.push(recipe)
        } catch (error) {
            log('warn', 'telegram recipe skipped', {error: String(error?.message || error)})
        }
    }
    return out
}

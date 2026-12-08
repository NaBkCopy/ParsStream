// Text helpers for reading Telegram bot replies: Persian/Arabic digits, season/episode/quality
// labels, dub vs sub buttons, start links (t.me/Bot?start=CODE) and direct video links.
// Everything here is pure so it can be tested on saved bot replies.

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹'
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩'

/** ۱۲ / ١٢ -> 12, Arabic yeh/kaf -> Persian, zero-width joiners -> space. */
export function normalizeDigits(value) {
    return String(value ?? '')
        .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)))
        .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
}

export function normalizeText(value) {
    return normalizeDigits(value)
        .replace(/ي/g, 'ی')
        .replace(/ك/g, 'ک')
        .replace(/[‌‍‎‏⁦-⁩]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
}

// Persian ordinal words used for seasons ("فصل دوم") and sometimes episodes ("قسمت سوم").
const ORDINALS = [
    ['بیستم', 20], ['نوزدهم', 19], ['هجدهم', 18], ['هیجدهم', 18], ['هفدهم', 17], ['شانزدهم', 16], ['پانزدهم', 15], ['پونزدهم', 15],
    ['چهاردهم', 14], ['سیزدهم', 13], ['دوازدهم', 12], ['یازدهم', 11], ['دهم', 10], ['نهم', 9], ['هشتم', 8], ['هفتم', 7],
    ['ششم', 6], ['پنجم', 5], ['چهارم', 4], ['سوم', 3], ['دوم', 2], ['اول', 1], ['یکم', 1],
]
const ENGLISH_ORDINALS = {first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10}

export function ordinalToNumber(word) {
    const w = normalizeText(word).toLowerCase()
    for (const [fa, n] of ORDINALS) if (w === fa) return n
    return ENGLISH_ORDINALS[w] ?? null
}

const SEASON_WORD = '(?:season|فصل|سیزن|سری)'
const EPISODE_WORD = '(?:episode|ep|قسمت|اپیزود|قسمت\\s*شماره)'
const ORDINAL_ALT = [...ORDINALS.map(([w]) => w), ...Object.keys(ENGLISH_ORDINALS)].join('|')

function numberAfter(word, text) {
    const t = normalizeText(text)
    const digit = t.match(new RegExp(`${word}\\s*[:#.\\-]?\\s*(\\d{1,4})`, 'i'))
    if (digit) return Number(digit[1])
    const ord = t.match(new RegExp(`${word}\\s*(${ORDINAL_ALT})(?![\\p{L}])`, 'iu'))
    if (ord) return ordinalToNumber(ord[1])
    const before = t.match(new RegExp(`(${ORDINAL_ALT})\\s*${word}`, 'iu'))
    if (before) return ordinalToNumber(before[1])
    return null
}

/** "S02E05" / "s2 e5" / "2x05" -> {season, episode}. */
export function parseSxE(text) {
    const t = normalizeText(text)
    let m = t.match(/\bS(\d{1,2})\s*[.\-_ ]?\s*E(\d{1,4})\b/i)
    if (m) return {season: Number(m[1]), episode: Number(m[2])}
    m = t.match(/\b(\d{1,2})x(\d{1,3})\b/i)
    if (m) return {season: Number(m[1]), episode: Number(m[2])}
    return null
}

/** Season number written on a button/label, or null. */
export function parseSeasonLabel(text) {
    const sxe = parseSxE(text)
    if (sxe) return sxe.season
    const n = numberAfter(SEASON_WORD, text)
    if (n != null) return n
    const m = normalizeText(text).match(/^\W*S(\d{1,2})\W*$/i)
    return m ? Number(m[1]) : null
}

/** Episode number written on a button/label, or null. */
export function parseEpisodeLabel(text) {
    const sxe = parseSxE(text)
    if (sxe) return sxe.episode
    const n = numberAfter(EPISODE_WORD, text)
    if (n != null) return n
    const m = normalizeText(text).match(/^\W*E(\d{1,4})\W*$/i)
    return m ? Number(m[1]) : null
}

/** A button that is only a number (emoji/brackets allowed): "5", "۰۵", "[12]", "🎬 7". */
export function parseBareNumber(text) {
    const t = normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    return /^\d{1,4}$/.test(t) ? Number(t) : null
}

/** Episode ranges used by big series: "1-20", "قسمت ۲۱ تا ۴۰". */
export function parseRange(text) {
    const t = normalizeText(text)
    const m = t.match(/(\d{1,4})\s*(?:-|–|—|تا|to|~)\s*(\d{1,4})/i)
    if (!m) return null
    const from = Number(m[1])
    const to = Number(m[2])
    return to > from ? {from, to} : null
}

/** Resolution in a label: 1080 / 720p / 4K / FullHD -> number (2160 for 4K). */
export function parseQuality(text) {
    const t = normalizeText(text)
    if (/\b(?:4k|uhd|2160p?)\b/i.test(t)) return 2160
    const m = t.match(/\b(1440|1080|720|576|540|480|360|240)\s*p?\b/i)
    if (m) return Number(m[1])
    if (/full\s*hd|fhd/i.test(t)) return 1080
    if (/\bhd\b/i.test(t)) return 720
    return null
}

const SUB_RE = /زیرنویس|زير\s*نويس|sub(?:title)?s?\b|softsub|hardsub|\bsubbed\b|\bsub\b|\bsrt\b/i
const DUB_RE = /دوبله|دوبل|dub(?:bed)?\b|\bdub\b|صدای\s*فارسی|فارسی\s*صوتی|persian\s*audio|farsi\s*audio/i

/** A subtitle choice. Never pressed. */
export function isSubLabel(text) {
    return SUB_RE.test(normalizeText(text))
}

/** A Persian dub choice: says dub and does not also say subtitle. */
export function isDubLabel(text) {
    const t = normalizeText(text)
    return DUB_RE.test(t) && !SUB_RE.test(t)
}

const PREV_WORD = /قبلی|صفحه\s*قبل|prev|back|بازگشت|برگشت|منوی\s*اصلی|menu/i
const NEXT_WORD = /بعدی|صفحه\s*بعد|ادامه\s*لیست|بیشتر|next|more/i
const NEXT_ARROW = /➡|▶|»|›|⏩|>>/
const PREV_ARROW = /⬅|◀|«|‹|⏪|<<|🔙/

/** "Next page" button. Words win over arrows, because RTL bots often write "بعدی ⬅️". */
export function isNextLabel(text) {
    const t = normalizeText(text)
    if (PREV_WORD.test(t)) return false
    if (NEXT_WORD.test(t)) return true
    return NEXT_ARROW.test(t) && !PREV_ARROW.test(t) && !/\p{N}/u.test(t)
}

export function isPrevLabel(text) {
    const t = normalizeText(text)
    if (PREV_WORD.test(t)) return true
    if (NEXT_WORD.test(t)) return false
    return PREV_ARROW.test(t) && !/\p{N}/u.test(t)
}

/** Turn a recipe pattern (string or RegExp) into a RegExp, null when empty. */
export function toRegExp(pattern, flags = 'i') {
    if (!pattern) return null
    if (pattern instanceof RegExp) return pattern
    return new RegExp(String(pattern), flags)
}

/**
 * Telegram deep links: t.me/Bot?start=CODE, telegram.me/..., tg://resolve?domain=Bot&start=CODE.
 * Returns {bot, code} or null.
 */
export function parseStartLink(url) {
    const s = String(url || '').trim()
    let m = s.match(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/([A-Za-z0-9_]{4,})\/?\?(?:.*&)?start=([^&#\s]+)/i)
    if (m) return {bot: m[1], code: decodeURIComponent(m[2])}
    m = s.match(/^tg:\/\/resolve\?(.+)$/i)
    if (m) {
        const q = new URLSearchParams(m[1])
        if (q.get('domain') && q.get('start')) return {bot: q.get('domain'), code: q.get('start')}
    }
    return null
}

/**
 * Channel or group links (join targets): t.me/name, t.me/+HASH, t.me/joinchat/HASH.
 * Returns {username} or {inviteHash}, null for start links and anything else.
 */
export function parseChannelLink(url) {
    const s = String(url || '').trim()
    if (parseStartLink(s)) return null
    let m = s.match(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/(?:\+|joinchat\/)([A-Za-z0-9_-]{8,})\/?$/i)
    if (m) return {inviteHash: m[1]}
    m = s.match(/^tg:\/\/join\?invite=([A-Za-z0-9_-]+)/i)
    if (m) return {inviteHash: m[1]}
    m = s.match(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/([A-Za-z][A-Za-z0-9_]{3,})\/?$/i)
    if (m) return {username: m[1]}
    m = s.match(/^tg:\/\/resolve\?domain=([A-Za-z0-9_]+)$/i)
    if (m) return {username: m[1]}
    return null
}

/** All http(s) URLs in a text. */
export function extractUrls(text) {
    return [...String(text || '').matchAll(/https?:\/\/[^\s<>"'\])]+/gi)].map((m) => m[0].replace(/[.,;:!?)]+$/, ''))
}

export const DEFAULT_LINK_RE = /\.(?:mkv|mp4|avi|m4v|mov|webm|ts|m3u8)(?:[?#]|$)/i

/** Is this a direct (playable) video link according to the recipe pattern? */
export function isDirectVideoLink(url, linkPattern = DEFAULT_LINK_RE) {
    const s = String(url || '')
    if (!/^https?:\/\//i.test(s)) return false
    if (/^https?:\/\/(?:www\.)?(?:t|telegram)\.me\//i.test(s)) return false
    return toRegExp(linkPattern).test(s)
}

/** Lowercase tokens for fuzzy title matching (digits normalized, punctuation dropped). */
export function titleTokens(value) {
    return normalizeText(value)
        .toLowerCase()
        .replace(/[’'`]/g, '')
        .replace(/&/g, ' and ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .split(' ')
        .filter((t) => t && !['the', 'a', 'an', 'of'].includes(t))
}

/** 0..1 similarity between a wanted title (+year) and a button label. */
export function titleScore(label, title, year) {
    const want = titleTokens(title).filter((t) => !/^(19|20)\d{2}$/.test(t))
    const got = titleTokens(label)
    if (!want.length || !got.length) return 0
    const gotSet = new Set(got)
    const hits = want.filter((t) => gotSet.has(t)).length
    if (!hits) return 0
    const extra = got.filter((t) => !want.includes(t) && !/^(19|20)\d{2}$/.test(t) && !/^\d{3,4}p$/.test(t)).length
    let score = hits / want.length - Math.min(0.3, extra * 0.05)
    const labelYear = (normalizeText(label).match(/\b(19\d{2}|20\d{2})\b/) || [])[1]
    if (year && labelYear) score += Number(labelYear) === Number(year) ? 0.2 : -0.35
    return Math.max(0, Math.min(1, score))
}

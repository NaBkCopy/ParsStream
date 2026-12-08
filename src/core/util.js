// Small helpers shared by every part of ParsStream.

const TRUE_WORDS = new Set(['1', 'true', 'yes', 'on'])
const FALSE_WORDS = new Set(['0', 'false', 'no', 'off'])

/** "1" / "true" / "yes" / "on" -> true. */
export const isOn = (value) => TRUE_WORDS.has(String(value ?? '').trim().toLowerCase())

/** "0" / "false" / "no" / "off" -> true (an empty value is neither on nor off). */
export const isOff = (value) => FALSE_WORDS.has(String(value ?? '').trim().toLowerCase())

/** "a, b,,c" -> ['a', 'b', 'c']. */
export const splitList = (value) => String(value ?? '').split(',').map((s) => s.trim()).filter(Boolean)

/** A positive number from a setting, or the fallback. */
export function numberSetting(value, fallback) {
    if (value === undefined || value === null || String(value).trim() === '') return fallback
    const n = Number(value)
    return Number.isFinite(n) && n >= 0 ? n : fallback
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** UTF-8 text -> base64url (no padding). Works in Node, Workers and browsers. */
export function toBase64Url(text) {
    let bin = ''
    for (const byte of encoder.encode(String(text))) bin += String.fromCharCode(byte)
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** base64url -> UTF-8 text. Throws on bad input. */
export function fromBase64Url(value) {
    const b64 = String(value).replace(/-/g, '+').replace(/_/g, '/')
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
    return decoder.decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))
}

/** Persian/Arabic digits -> ASCII digits, Arabic letters -> Persian ones, spaces squeezed. */
export function cleanText(value) {
    return String(value ?? '')
        .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
        .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
        .replace(/ي/g, 'ی').replace(/ك/g, 'ک')
        .replace(/\s+/g, ' ')
        .trim()
}

/** Lower-case latin words only, for comparing titles across sites. */
export const titleKey = (value) => String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** Resolve after ms, or with the fallback when the promise is slower. Never rejects. */
export function withDeadline(promise, ms, fallback) {
    let timer
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms) })
    return Promise.race([Promise.resolve(promise).catch(() => fallback), late]).finally(() => clearTimeout(timer))
}

export const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'

/** One JSON log line. Values whose key looks secret are never written. */
export function log(level, message, meta = {}) {
    const safe = {}
    for (const [k, v] of Object.entries(meta || {})) safe[k] = /token|cookie|session|secret|key|password|hash/i.test(k) ? '[hidden]' : v
    const line = JSON.stringify({level, message, ...safe})
    if (level === 'error' || level === 'warn') console.error(line)
    else console.log(line)
}

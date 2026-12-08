// How a stream looks in Stremio/Nuvio.
//
//   name   "ParsStream" + quality on the second line (the left column in most apps)
//   title  line 1: source · audio (دوبله فارسی / زیرنویس فارسی)
//          line 2: quality · codec · size
//          line 3: file name or label
//
// Sources may set their own title; tidyStream() only fills what is missing and sets the name.

export const BRAND = 'ParsStream'

const QUALITY_RE = /\b(2160|1440|1080|720|576|480|360|240)p\b|\b(4k|uhd)\b/i

/** '1080p' / '2160p' / null from any text. */
export function qualityOf(text) {
    const m = String(text || '').match(QUALITY_RE)
    if (!m) return null
    return m[1] ? `${m[1]}p` : '2160p'
}

export const qualityRank = (q) => Number(String(q || '').replace(/\D/g, '')) || 0

/** bytes -> "1.42 GB" / "700 MB". */
export function formatBytes(bytes) {
    const n = Number(bytes)
    if (!(n > 0)) return null
    return n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`
}

const DUB_RE = /دوبله|dubbed|\bdub\b|farsi[ ._-]?dub|duble/i
const SUB_RE = /زیرنویس|softsub|hardsub|subbed/i

/** 'dubbed' | 'subtitled' | null, from the stream's own fields and text. */
export function audioOf(stream) {
    if (stream?.audioType) return stream.audioType
    const text = `${stream?.title || ''} ${stream?.description || ''} ${stream?.url || ''}`
    if (DUB_RE.test(text)) return 'dubbed'
    if (SUB_RE.test(text)) return 'subtitled'
    return null
}

const AUDIO_LABEL = {dubbed: 'دوبله فارسی', subtitled: 'زیرنویس فارسی'}

/**
 * A title for streams built from parts (Telegram and other indexers):
 * {providerKey, providerLabel, quality, size, audioType, extraText, audioText}
 */
export function formatStreamTitle({providerKey = '', providerLabel = '', quality = '', size = '', audioType = null, extraText = '', audioText = ''} = {}) {
    const source = providerLabel || String(extraText || '').trim().split(/\s+/)[0] || providerKey
    const head = [source, AUDIO_LABEL[audioType] || ''].filter(Boolean).join(' · ')
    const facts = [quality, size].filter(Boolean).join(' · ')
    const rest = String(extraText || '').replace(source, '').replace(/\s+/g, ' ').trim()
    const note = String(audioText || '').split('\n')[0].trim().slice(0, 80)
    return [head, facts, rest, note].filter(Boolean).join('\n')
}

/** Final touches before a stream leaves the addon. */
export function tidyStream(stream, provider) {
    const out = {...stream}
    const label = provider?.name || ''
    const quality = qualityOf(`${out.title || ''} ${out.name || ''} ${out.url || ''}`)
    out.name = quality ? `${BRAND}\n${quality === '2160p' ? '4K' : quality}` : BRAND
    if (!out.title) out.title = [label, AUDIO_LABEL[audioOf(out)] || ''].filter(Boolean).join(' · ')
    else if (label && !out.title.includes(label)) out.title = `${label} · ${out.title}`
    return out
}

/** Newer Stremio and Nuvio read "description", older apps "title": send both, same text. */
export const withDescription = (streams) => streams.map((s) => (s?.title ? {...s, description: s.title} : s))

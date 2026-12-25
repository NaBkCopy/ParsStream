// How a stream looks in Stremio/Nuvio.
//
//   name   "ParsStream" + a quality badge on the second line (the left column in most apps)
//   title  one fact per line, each behind one emoji; a line whose value is unknown is left out:
//            🎞️ 1080p Full HD · WEB-DL · HEVC 10-bit
//            🔊 DD+ 5.1 · Dolby Atmos
//            🎚️ 23.976 fps
//            💾 2.41 GB
//            🎧 DigiMoviez · Persian Dub
//
// Sources keep writing whatever title they like (label, file name, caption...); tidyStream() reads
// every fact from that text, the URL's file name and stream.sourceText, then writes the title above.

import {mediaFactsFromText, normalizeMediaText} from './media-text.js'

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

const AUDIO_LABEL = {dubbed: 'Persian Dub', subtitled: 'Persian Subtitles'}
const BADGE = {2160: '4K UHD', 1440: 'QHD', 1080: 'Full HD', 720: 'HD'}

/** '1080p' -> 'Full HD', '2160p' -> '4K UHD', below 720p -> 'SD'. */
export function qualityBadge(quality) {
    const n = qualityRank(quality)
    return n ? BADGE[n] || (n < 720 ? 'SD' : `${n}p`) : null
}

const SIZE_RE = /(?<![\d.])(\d+(?:[.,]\d+)?)\s*(GB|MB|GiB|MiB|گیگ|مگ)/i

/** "1.6 GB" from text such as "1080p - 1.6GB" or "حجم ۱.۶ گیگ". */
export function sizeFromText(text) {
    const m = normalizeMediaText(text).match(SIZE_RE)
    if (!m) return null
    const n = Number(m[1].replace(',', '.'))
    if (!(n > 0)) return null
    return `${String(n)} ${/^(gb|gib|گیگ)$/i.test(m[2]) ? 'GB' : 'MB'}`
}

const RELEASES = [
    ['REMUX', /(?<![a-z])remux(?![a-z])/i],
    ['WEB-DL', /(?<![a-z])web[\s._-]?dl(?![a-z])/i],
    ['WEBRip', /(?<![a-z])web[\s._-]?rip(?![a-z])/i],
    ['BluRay', /(?<![a-z])(?:blu[\s._-]?ray|bd[\s._-]?rip|br[\s._-]?rip)(?![a-z])/i],
    ['HDTV', /(?<![a-z])hdtv(?![a-z])/i],
    ['DVDRip', /(?<![a-z])dvd[\s._-]?rip(?![a-z])/i],
    ['HDRip', /(?<![a-z])hd[\s._-]?rip(?![a-z])/i],
    ['HDCAM', /(?<![a-z])hd[\s._-]?cam(?![a-z])/i],
]

/** The 🎞️ line's parts after the resolution: release, video codec, HDR. */
function videoParts(text, ownLabel) {
    const parts = []
    const release = RELEASES.find(([, re]) => re.test(text))
    if (release) parts.push(release[0] === 'REMUX' ? 'BluRay REMUX' : release[0])
    const codec = /(?<![a-z])(?:x265|h[\s.]?265|hevc)(?![a-z])/i.test(text) ? 'HEVC' : /(?<![a-z])av1(?![a-z])/i.test(text) ? 'AV1' : null
    const bits = /(?<![\d])10[\s._-]?bit/i.test(text) ? '10-bit' : null
    if (codec || bits) parts.push([codec, bits].filter(Boolean).join(' '))
    const hdr = /(?<![a-z])hdr10(?:\+|plus)/i.test(text) ? 'HDR10+' : /(?<![a-z])hdr10(?![a-z\d])/i.test(text) ? 'HDR10' : /(?<![a-z])hdr(?![a-z\d])/i.test(text) ? 'HDR' : null
    if (hdr) parts.push(hdr)
    if (/(?<![a-zA-Z])DV(?![a-zA-Z])/.test(text) || /dovi|dolby[\s._-]?vision/i.test(text)) parts.push('Dolby Vision')
    // How the source delivers it, when its own label says so ("HLS", "MP4"); not from file names.
    if (!release) {
        const kind = String(ownLabel || '').match(/(?<![\w.])(HLS|MP4|MKV)(?![\w])/i)
        if (kind) parts.push(kind[1].toUpperCase())
    }
    return parts
}

function fileNameOf(url) {
    try { return decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '') } catch { return String(url || '').split(/[?#]/)[0].split('/').pop() }
}

/** One clean line: single spaces, no doubled or dangling separators, no trailing dots. */
function cleanLine(line) {
    return String(line || '')
        .replace(/\s+/g, ' ')
        .replace(/(?:\s*·\s*)+/g, ' · ')
        .replace(/^(?:\s|·|-|\.)+|(?:\s|·|-|\.)+$/g, '')
}

const fmtFps = (fps) => (fps ? `${fps} fps` : null)

/**
 * The title for a stream, from its parts. Every value may be missing; its line is then left out.
 *   {source, audioType, quality, size, texts: [...label, file name, caption], label, note}
 *   quality  '1080p' (else read from the texts)    size  '1.42 GB' or bytes (else read from the texts)
 *   label    the source's own wording (for "HLS"/"MP4")   note  an extra last line, e.g. direct link
 */
export function buildStreamTitle({source = '', audioType = null, quality = '', size = '', texts = [], label = '', note = '', slow = false} = {}) {
    const all = texts.flat().filter(Boolean).map(String)
    const joined = normalizeMediaText(all.join(' \n '))
    const q = qualityOf(quality) || qualityOf(joined)
    const facts = mediaFactsFromText(all)
    const sizeText = typeof size === 'number' ? formatBytes(size) : size ? sizeFromText(size) || String(size) : sizeFromText(all.filter((t) => !/^https?:/i.test(t)).join(' \n '))
    const audio = facts.codec || facts.channels ? [[facts.codec, facts.channels].filter(Boolean).join(' '), facts.atmos ? 'Dolby Atmos' : ''] : [facts.atmos ? 'Dolby Atmos' : '']
    const subsToo = audioType === 'dubbed' && /زیرنویس|subtitle|softsub/i.test(joined)
    const audioName = AUDIO_LABEL[audioType] ? `${AUDIO_LABEL[audioType]}${subsToo ? ' + Subtitles' : ''}` : ''
    const lines = [
        ['🎞️', [q ? `${q} ${qualityBadge(q)}` : '', ...videoParts(joined, label)]],
        ['🔊', audio],
        ['🎚️', [fmtFps(facts.fps)]],
        ['💾', [sizeText]],
        ['🎧', [...String(source || '').split('·'), audioName]],
        ['⚡', [note]],
        ['🐢', [slow ? 'Slow server' : '']],
    ]
    return lines
        .map(([icon, parts]) => [icon, cleanLine(parts.filter(Boolean).join(' · '))])
        .filter(([, value]) => value && !/^(?:null|undefined)$/i.test(value))
        .map(([icon, value]) => `${icon} ${value}`)
        .join('\n')
}

/** Final touches before a stream leaves the addon: the name column and the fact lines. */
export function tidyStream(stream, provider) {
    const {sourceText, note, ...out} = {...stream}
    const ownText = [out.title, out.description].filter(Boolean).join('\n')
    const fileName = out.behaviorHints?.filename || fileNameOf(out.url)
    const texts = [ownText, fileName, ...[].concat(sourceText || [])]
    const quality = qualityOf(normalizeMediaText(`${ownText} ${out.name || ''} ${fileName}`))
    const audioType = audioOf({...out, title: `${ownText} ${[].concat(sourceText || []).join(' ')}`})
    out.name = quality ? `${BRAND}\n${qualityBadge(quality)}` : BRAND
    out.title = buildStreamTitle({
        source: provider?.name || '',
        audioType,
        quality,
        size: Number(out.behaviorHints?.videoSize) || '',
        texts,
        label: ownText,
        note,
        slow: out.slow,
    })
    if (out.description) delete out.description
    if (audioType && !out.audioType) out.audioType = audioType
    return out
}

/** Newer Stremio and Nuvio read "description", older apps "title": send both, same text. */
export const withDescription = (streams) => streams.map((s) => (s?.title ? {...s, description: s.title} : s))

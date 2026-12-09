// Audio format and frame rate read from text a source already has: the on-page label, the file
// name in the download URL, a Telegram caption. Text only: the media file is never touched, so it
// costs nothing per request. (The Node server's header read, media-probe.js, may later replace
// these guesses with what the file itself says.)
//
//   mediaFactsFromText('Dune.2024.1080p.WEB-DL.DDP5.1.Atmos.mkv')
//     -> {codec: 'DD+', channels: '5.1', atmos: true, fps: null, audio: 'DD+ 5.1 Atmos'}

const PERSIAN_DIGITS = /[۰-۹٠-٩]/g
const digitOf = (c) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c) >= 0 ? '۰۱۲۳۴۵۶۷۸۹'.indexOf(c) : '٠١٢٣٤٥٦٧٨٩'.indexOf(c))

/** Persian digits to Latin, URL escapes undone, "_" (from file names) to a space. */
export function normalizeMediaText(text) {
    let s = String(text ?? '')
    try { s = decodeURIComponent(s) } catch { /* keep as is */ }
    return s.replace(PERSIAN_DIGITS, digitOf).replace(/٫/g, '.').replace(/_/g, ' ')
}

// No letter right before or after: "DD5.1" and "AAC2.0" match, "Odd" and "Shaacx" don't.
const A = '(?<![a-z])'
const Z = '(?![a-z])'
const SEP = '[\\s._:-]?'

// Highest priority first: a name holding both "TrueHD" and "AC3" is TrueHD.
const CODECS = [
    ['TrueHD', new RegExp(`${A}true${SEP}hd${Z}|تروو?\\s*اچ\\s*دی`, 'i')],
    ['DTS:X', new RegExp(`${A}dts${SEP}x${Z}`, 'i')],
    ['DTS-HD MA', new RegExp(`${A}dts${SEP}hd${SEP}(?:ma|master${SEP}audio)${Z}`, 'i')],
    ['DTS-HD', new RegExp(`${A}dts${SEP}hd${Z}`, 'i')],
    ['DTS', new RegExp(`${A}dts${Z}|دی\\s*تی\\s*اس`, 'i')],
    ['DD+', new RegExp(`${A}dd\\+|${A}(?:ddp|e${SEP}ac${SEP}3|dolby${SEP}digital${SEP}plus)${Z}|دالبی\\s*دیجیتال\\s*پلاس`, 'i')],
    ['DD', new RegExp(`${A}(?:dd|ac${SEP}3|dolby${SEP}digital)${Z}|دالبی\\s*دیجیتال`, 'i')],
    ['AAC', new RegExp(`${A}(?:he${SEP})?aac${Z}`, 'i')],
    ['FLAC', new RegExp(`${A}flac${Z}`, 'i')],
    ['Opus', new RegExp(`${A}opus${Z}`, 'i')],
    ['MP3', new RegExp(`${A}mp3${Z}`, 'i')],
]

const SIZE_AFTER = /^\s*(?:gb|mb|gib|mib|tb|گیگ|مگ)/i
const CH_COUNT = {1: '1.0', 2: '2.0', 3: '2.1', 6: '5.1', 7: '6.1', 8: '7.1'}

/** "5.1" from "5.1" / "5 1" / "5-1" right after a codec; never from a size such as "2.0 GB". */
function channelsAfter(text) {
    const m = text.match(/^[\s._:-]*(?:atmos[\s._-]*)?([1-7])[\s.-]([01])(?!\d)/i)
    if (m && !SIZE_AFTER.test(text.slice(m[0].length))) return `${m[1]}.${m[2]}`
    const ch = text.match(/^[\s._:-]*(?:atmos[\s._-]*)?(\d)\s*ch(?:annels?)?(?![a-z])/i)
    if (ch && CH_COUNT[ch[1]]) return CH_COUNT[ch[1]]
    return null
}

function channelsAnywhere(text) {
    const ch = text.match(/(?<!\d)(?<!\d\.)(\d)\s*ch(?:annels?)?(?![a-z])/i)
    if (ch && CH_COUNT[ch[1]]) return CH_COUNT[ch[1]]
    const named = text.match(/(?<!\d)(?<!\d\.)([1-7])[\s.]([01])\s*(?:ch(?:annels?)?(?![a-z])|کانال)/i)
    return named ? `${named[1]}.${named[2]}` : null
}

const FPS_KNOWN = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60]
const fpsValue = (raw) => {
    const n = Number(String(raw).replace(/\s+/, '.'))
    if (Math.abs(n - 23.98) < 0.01) return 23.976
    return FPS_KNOWN.find((f) => Math.abs(f - n) < 0.005) ?? null
}

/** Frame rate: "25fps", "fps 25", "۲۵ فریم", or one of the unmistakable NTSC rates on its own. */
export function fpsFromText(text) {
    const s = normalizeMediaText(text)
    // "23.976" or "23 976" (file-name dots turned to spaces), never two separate numbers.
    const NUM = '(\\d{2}(?:\\.\\d{1,3}|\\s(?:976|98|97|94))?)'
    for (const re of [
        new RegExp(`(?<!\\d)(?<!\\d\\.)${NUM}\\s*-?\\s*(?:fps|frames?(?:\\s*per\\s*second)?|فریم)(?![a-z])`, 'gi'),
        new RegExp(`${A}fps\\s*[:=]?\\s*${NUM}(?![\\d])`, 'gi'),
        /(?<!\d)(?<!\d\.)(23[.\s]976|23[.\s]98|29[.\s]97|59[.\s]94)(?![\d])/g,
    ]) {
        for (const m of s.matchAll(re)) {
            const v = fpsValue(m[1])
            if (v) return v
        }
    }
    return null
}

/** Codec, channels and Atmos from any text; parts that are not there are null/false. */
export function audioFromText(text) {
    const s = normalizeMediaText(text)
    for (const [codec, re] of CODECS) {
        const m = s.match(re)
        if (!m) continue
        const channels = channelsAfter(s.slice(m.index + m[0].length)) || channelsAnywhere(s)
        const atmos = codec !== 'DTS:X' && /(?<![a-z])atmos(?![a-z])|اتموس/i.test(s)
        return {codec, channels, atmos}
    }
    const atmos = /(?<![a-z])atmos(?![a-z])|اتموس/i.test(s)
    return {codec: null, channels: atmos ? null : channelsAnywhere(s), atmos}
}

/** "DD+ 5.1 Atmos" style label, or null when nothing is known. */
export function audioLabel({codec, channels, atmos} = {}) {
    const out = [codec, channels, atmos ? 'Atmos' : null].filter(Boolean).join(' ')
    return out || null
}

/**
 * Everything at once, from several pieces of text (label, file name, caption...). Each piece is
 * read on its own first, in the order given, so a later piece only fills what an earlier one lacked.
 */
export function mediaFactsFromText(...texts) {
    const pieces = texts.flat().map((t) => String(t ?? '')).filter((t) => t.trim())
    let audio = {codec: null, channels: null, atmos: false}
    let fps = null
    for (const t of pieces) {
        const a = audioFromText(t)
        if (!audio.codec && a.codec) audio = {codec: a.codec, channels: a.channels || audio.channels, atmos: a.atmos || audio.atmos}
        else {
            if (!audio.channels && a.channels && (!a.codec || a.codec === audio.codec)) audio.channels = a.channels
            if (a.atmos && (!a.codec || a.codec === audio.codec)) audio.atmos = true
        }
        fps ??= fpsFromText(t)
    }
    if (audio.codec === 'DTS:X') audio.atmos = false
    return {...audio, fps, audio: audioLabel(audio)}
}

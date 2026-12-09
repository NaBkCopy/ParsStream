// Cheap media facts for stream lists (server.js only), and Persian subtitles matched to dubbed files.
//
// Header read: one Range request for the first ~1 MB of a file (plus, for an MP4 whose index sits at
// the end, a few small reads to find it). From that we learn the container, real resolution, video
// codec, HDR, frame rate, length, every audio track (codec, channels, language, default) and every
// subtitle track. Done once per file and remembered on disk, so later viewers cost nothing.
//
// Matched subtitles: when a dubbed video file has no subtitle track, and the same list holds the
// site's SoftSub copy of the same video (same resolution, same length to the second), the Persian
// subtitle track is taken out of that MKV using its index (Cues): only the small pieces holding
// subtitle lines are fetched, never the whole video. One extraction at a time; a file without a
// usable index is skipped. The result is an .srt served from /dubsub/<code>.srt.
//
// Every probed file gets a match code (CS-xxxxxx) made from its file name and size. The same code is
// shown on the stream and on its matched subtitle, so an app can pair them with a string compare.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const DEFAULTS = {
    headerBytes: 1 << 20,
    timeoutMs: 6000,
    concurrency: 6,
    perHost: 2,
    maxPerRequest: 40,
    okTtlMs: 30 * 24 * 3600_000,
    failTtlMs: 30 * 60_000,
    maxEntries: 20_000,
    maxCuesBytes: 16 << 20,
    maxSubEvents: 4000,
    subConcurrency: 4,
    saveDelayMs: 5000,
    extractTimeoutMs: 5 * 60_000, // one subtitle job, all reads together
    maxFailedReads: 50,
    maxSubFiles: 5000, // ~50-100 KB each: at most ~500 MB of .srt files
    // Range relay for hosts that answer this server too slowly (Iranian hosts slow Oracle down):
    // relayUrl?url=<file> (api/headread.js on Vercel). Tried after the direct read fails.
    relayUrl: '',
    relayKey: '',
    preferRelayMs: 6 * 3600_000, // after a direct read failed and the relay worked: relay first
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const STANDARD_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60]
export function roundFps(fps) {
    if (!(fps > 0)) return null
    const near = STANDARD_FPS.find((f) => Math.abs(f - fps) < 0.02)
    return near ?? Math.round(fps * 1000) / 1000
}

export function matchCode(fileName, size) {
    const h = crypto.createHash('sha1').update(`${String(fileName || '').toLowerCase()}|${Number(size) || 0}`).digest()
    return 'CS-' + h.readUIntBE(0, 5).toString(36).padStart(8, '0').slice(-6)
}

function fileNameFromUrl(url) {
    try { return decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '') } catch { return '' }
}

const LANG_SHORT = {per: 'fa', fas: 'fa', fa: 'fa', eng: 'en', en: 'en', ara: 'ar', tur: 'tr', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', spa: 'es', ita: 'it', jpn: 'ja', kor: 'ko', chi: 'zh', zho: 'zh', rus: 'ru', hin: 'hi', und: ''}
function shortLang(l) {
    const v = String(l || '').toLowerCase().split('-')[0]
    return v in LANG_SHORT ? LANG_SHORT[v] : v
}

function channelsLabel(n) {
    if (!n) return ''
    if (n === 1) return '1.0'
    if (n === 2) return '2.0'
    if (n === 6) return '5.1'
    if (n === 8) return '7.1'
    return `${n}ch`
}

export function formatDuration(sec) {
    if (!(sec > 0)) return ''
    const m = Math.round(sec / 60)
    return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m` : `${m}m`
}

// ---------------------------------------------------------------------------
// EBML / Matroska
// ---------------------------------------------------------------------------

const ID = {
    EBML: 0x1A45DFA3, Segment: 0x18538067, SeekHead: 0x114D9B74, Seek: 0x4DBB, SeekID: 0x53AB, SeekPosition: 0x53AC,
    Info: 0x1549A966, TimestampScale: 0x2AD7B1, Duration: 0x4489, Tracks: 0x1654AE6B, TrackEntry: 0xAE,
    TrackNumber: 0xD7, TrackType: 0x83, CodecID: 0x86, Language: 0x22B59C, LanguageBCP47: 0x22B59D, Name: 0x536E,
    FlagDefault: 0x88, DefaultDuration: 0x23E383, Video: 0xE0, PixelWidth: 0xB0, PixelHeight: 0xBA, Colour: 0x55B0,
    TransferCharacteristics: 0x55BA, Audio: 0xE1, Channels: 0x9F, Cluster: 0x1F43B675, Cues: 0x1C53BB6B,
    CuePoint: 0xBB, CueTime: 0xB3, CueTrackPositions: 0xB7, CueTrack: 0xF7, CueClusterPosition: 0xF1,
    CueRelativePosition: 0xF0, CueDuration: 0xB2, BlockGroup: 0xA0, Block: 0xA1, BlockDuration: 0x9B, SimpleBlock: 0xA3,
    ContentEncodings: 0x6D80, ContentEncoding: 0x6240, ContentEncodingType: 0x4733, ContentCompression: 0x5034,
    ContentCompAlgo: 0x4254, ContentCompSettings: 0x4255, CodecPrivate: 0x63A2,
}
const MASTER = new Set([ID.Segment, ID.SeekHead, ID.Seek, ID.Info, ID.Tracks, ID.TrackEntry, ID.Video, ID.Colour, ID.Audio,
    ID.Cues, ID.CuePoint, ID.CueTrackPositions, ID.BlockGroup, ID.ContentEncodings, ID.ContentEncoding, ID.ContentCompression])

function readVint(buf, pos, keepMarker) {
    if (pos >= buf.length) return null
    const first = buf[pos]
    let len = 1
    while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++
    if (len > 8 || pos + len > buf.length) return null
    let value = keepMarker ? first : first & (0xFF >> len)
    let allOnes = value === (0xFF >> len)
    for (let i = 1; i < len; i++) {
        value = value * 256 + buf[pos + i]
        if (buf[pos + i] !== 0xFF) allOnes = false
    }
    return {value, len, unknown: !keepMarker && allOnes}
}

/** Element header at pos: {id, size (null = unknown), dataStart, end}. */
function readElement(buf, pos) {
    const id = readVint(buf, pos, true)
    if (!id) return null
    const size = readVint(buf, pos + id.len, false)
    if (!size) return null
    const dataStart = pos + id.len + size.len
    return {id: id.value, start: pos, size: size.unknown ? null : size.value, dataStart, end: size.unknown ? Infinity : dataStart + size.value}
}

// Integers are at most 8 bytes. A broken or hostile file can claim any size (up to 2^56), so never
// loop past 8 bytes or the end of the buffer: that would freeze the whole server.
function readUint(buf, start, end) {
    let v = 0
    const stop = Math.min(end, start + 8, buf.length)
    for (let i = start; i < stop; i++) v = v * 256 + buf[i]
    return v
}
function readFloat(buf, start, end) {
    if (end > buf.length) return 0
    if (end - start === 4) return buf.readFloatBE(start)
    if (end - start === 8) return buf.readDoubleBE(start)
    return 0
}
function readString(buf, start, end) {
    return buf.toString('utf8', start, Math.min(end, buf.length)).replace(/\0+$/, '')
}

/** Children of a master element, as an array of headers (stops at the buffer end). */
function children(buf, start, end) {
    const out = []
    let pos = start
    const stop = Math.min(end, buf.length)
    while (pos < stop) {
        const el = readElement(buf, pos)
        if (!el) break
        out.push(el)
        if (el.size === null) break
        pos = el.end
    }
    return out
}

const MKV_VIDEO = {'V_MPEG4/ISO/AVC': 'H.264', 'V_MPEGH/ISO/HEVC': 'HEVC', V_AV1: 'AV1', V_VP9: 'VP9', V_VP8: 'VP8', 'V_MPEG4/ISO/ASP': 'MPEG-4', V_MPEG2: 'MPEG-2'}
function mkvAudioCodec(id) {
    if (/^A_AAC/.test(id)) return 'AAC'
    if (id === 'A_EAC3') return 'DD+'
    if (id === 'A_AC3' || id === 'A_AC3/BSID9' || id === 'A_AC3/BSID10') return 'DD'
    if (/^A_DTS/.test(id)) return 'DTS'
    if (id === 'A_TRUEHD') return 'TrueHD'
    if (id === 'A_OPUS') return 'Opus'
    if (id === 'A_FLAC') return 'FLAC'
    if (id === 'A_VORBIS') return 'Vorbis'
    if (/^A_MPEG\/L3/.test(id)) return 'MP3'
    if (/^A_PCM/.test(id)) return 'PCM'
    return id.replace(/^A_/, '')
}
const MKV_SUBS = {'S_TEXT/UTF8': 'srt', 'S_TEXT/ASS': 'ass', 'S_TEXT/SSA': 'ass', 'S_ASS': 'ass', 'S_SSA': 'ass', 'S_TEXT/WEBVTT': 'vtt', 'S_HDMV/PGS': 'pgs', S_VOBSUB: 'vobsub'}

function parseTrackEntry(buf, el) {
    const t = {number: 0, type: 0, codecId: '', lang: 'eng', name: '', isDefault: true, defaultDuration: 0, compression: null}
    for (const c of children(buf, el.dataStart, el.end)) {
        switch (c.id) {
        case ID.TrackNumber: t.number = readUint(buf, c.dataStart, c.end); break
        case ID.TrackType: t.type = readUint(buf, c.dataStart, c.end); break
        case ID.CodecID: t.codecId = readString(buf, c.dataStart, c.end); break
        case ID.Language: t.lang = readString(buf, c.dataStart, c.end); break
        case ID.LanguageBCP47: t.langBcp = readString(buf, c.dataStart, c.end); break
        case ID.Name: t.name = readString(buf, c.dataStart, c.end); break
        case ID.FlagDefault: t.isDefault = readUint(buf, c.dataStart, c.end) === 1; break
        case ID.DefaultDuration: t.defaultDuration = readUint(buf, c.dataStart, c.end); break
        case ID.Video:
            for (const v of children(buf, c.dataStart, c.end)) {
                if (v.id === ID.PixelWidth) t.width = readUint(buf, v.dataStart, v.end)
                if (v.id === ID.PixelHeight) t.height = readUint(buf, v.dataStart, v.end)
                if (v.id === ID.Colour) {
                    for (const cc of children(buf, v.dataStart, v.end)) {
                        if (cc.id === ID.TransferCharacteristics) t.transfer = readUint(buf, cc.dataStart, cc.end)
                    }
                }
            }
            break
        case ID.Audio:
            for (const a of children(buf, c.dataStart, c.end)) {
                if (a.id === ID.Channels) t.channels = readUint(buf, a.dataStart, a.end)
            }
            break
        case ID.ContentEncodings:
            for (const enc of children(buf, c.dataStart, c.end)) {
                if (enc.id !== ID.ContentEncoding) continue
                for (const e of children(buf, enc.dataStart, enc.end)) {
                    if (e.id === ID.ContentEncodingType && readUint(buf, e.dataStart, e.end) === 1) t.encrypted = true
                    if (e.id === ID.ContentCompression) {
                        const comp = {algo: 0, settings: null}
                        for (const x of children(buf, e.dataStart, e.end)) {
                            if (x.id === ID.ContentCompAlgo) comp.algo = readUint(buf, x.dataStart, x.end)
                            if (x.id === ID.ContentCompSettings) comp.settings = Buffer.from(buf.subarray(x.dataStart, x.end))
                        }
                        t.compression = comp
                    }
                }
            }
            break
        default: break
        }
    }
    return t
}

/** Track number and relative time of a SimpleBlock/BlockGroup element, from its first bytes only. */
function blockHead(buf, el) {
    let blk = el
    if (el.id === ID.BlockGroup) {
        blk = readElement(buf, el.dataStart)
        if (!blk || blk.id !== ID.Block) return null
    }
    const tn = readVint(buf, blk.dataStart, false)
    if (!tn || blk.dataStart + tn.len + 2 > buf.length) return null
    return {track: tn.value, rel: buf.readInt16BE(blk.dataStart + tn.len)}
}

/**
 * Parse a Matroska header buffer (the start of the file). Returns null when it isn't Matroska.
 * `extra` holds buffers that each start at an element fetched separately (Tracks, Info).
 */
export function parseMatroska(buf, {extra = []} = {}) {
    const ebml = readElement(buf, 0)
    if (!ebml || ebml.id !== ID.EBML) return null
    const seg = readElement(buf, ebml.end)
    if (!seg || seg.id !== ID.Segment) return null
    const segStart = seg.dataStart
    const out = {container: 'mkv', segStart, timestampScale: 1_000_000, durationSec: 0, tracks: [], seek: {}}
    const take = (b, base) => {
        let pos = base === 0 ? segStart : 0
        while (pos < b.length) {
            const el = readElement(b, pos)
            if (!el) break
            if (el.id === ID.Cluster) {
                // Media starts. Note when the first video frame plays: files are often muxed so the
                // video starts a little after 0 (audio encoder delay), and subtitles must keep the
                // same distance to the picture when moved to another file.
                const vt = out.tracks.find((t) => t.type === 1)
                if (vt) {
                    let ts = null
                    for (const c of children(b, el.dataStart, el.end).slice(0, 64)) {
                        if (c.id === 0xE7) ts = readUint(b, c.dataStart, c.end)
                        else if (ts != null && (c.id === ID.SimpleBlock || c.id === ID.BlockGroup)) {
                            const h = blockHead(b, c)
                            if (h?.track === vt.number) { out.videoStartTicks = ts + h.rel; break }
                        }
                    }
                }
                break
            }
            if (el.id === ID.SeekHead) {
                for (const s of children(b, el.dataStart, el.end)) {
                    if (s.id !== ID.Seek) continue
                    let sid = 0, spos = -1
                    for (const x of children(b, s.dataStart, s.end)) {
                        if (x.id === ID.SeekID) sid = readUint(b, x.dataStart, x.end)
                        if (x.id === ID.SeekPosition) spos = readUint(b, x.dataStart, x.end)
                    }
                    if (sid && spos >= 0 && !(sid in out.seek)) out.seek[sid] = spos
                }
            } else if (el.id === ID.Info) {
                let dur = 0
                for (const c of children(b, el.dataStart, el.end)) {
                    if (c.id === ID.TimestampScale) out.timestampScale = readUint(b, c.dataStart, c.end) || 1_000_000
                    if (c.id === ID.Duration) dur = readFloat(b, c.dataStart, c.end)
                }
                if (dur) out.durationSec = dur * out.timestampScale / 1e9
                out.hasInfo = true
            } else if (el.id === ID.Tracks && el.end <= b.length) {
                out.tracks = children(b, el.dataStart, el.end).filter((c) => c.id === ID.TrackEntry).map((c) => parseTrackEntry(b, c))
                out.hasTracks = true
            }
            if (el.size === null || el.end > b.length) break
            pos = el.end
        }
    }
    take(buf, 0)
    for (const b of extra) take(b, 1)
    return out
}

function summarizeMatroska(m) {
    const video = m.tracks.find((t) => t.type === 1)
    const info = {
        container: 'mkv',
        durationSec: Math.round(m.durationSec * 100) / 100 || 0,
        video: video ? {
            codec: MKV_VIDEO[video.codecId] || video.codecId.replace(/^V_/, ''),
            width: video.width || 0,
            height: video.height || 0,
            fps: video.defaultDuration ? roundFps(1e9 / video.defaultDuration) : null,
            hdr: video.transfer === 16 ? 'HDR10' : video.transfer === 18 ? 'HLG' : null,
        } : null,
        audio: m.tracks.filter((t) => t.type === 2).map((t) => ({codec: mkvAudioCodec(t.codecId), channels: t.channels || 0, lang: shortLang(t.langBcp || t.lang), isDefault: t.isDefault, name: t.name || ''})),
        subs: m.tracks.filter((t) => t.type === 17).map((t) => ({number: t.number, format: MKV_SUBS[t.codecId] || t.codecId, lang: shortLang(t.langBcp || t.lang), name: t.name || '', compression: t.compression, encrypted: Boolean(t.encrypted)})),
        mkv: {segStart: m.segStart, timestampScale: m.timestampScale, cuesPos: m.seek[ID.Cues] ?? null, videoStartMs: m.videoStartTicks != null ? m.videoStartTicks * m.timestampScale / 1e6 : null},
    }
    return info
}

// ---------------------------------------------------------------------------
// MP4
// ---------------------------------------------------------------------------

function boxes(buf, start, end) {
    const out = []
    let pos = start
    while (pos + 8 <= Math.min(end, buf.length)) {
        let size = buf.readUInt32BE(pos)
        const type = buf.toString('latin1', pos + 4, pos + 8)
        let header = 8
        if (size === 1) {
            if (pos + 16 > buf.length) break
            size = Number(buf.readBigUInt64BE(pos + 8))
            header = 16
        } else if (size === 0) size = end - pos
        if (size < header) break
        out.push({type, start: pos, dataStart: pos + header, end: pos + size})
        pos += size
    }
    return out
}
const child = (buf, box, type) => boxes(buf, box.dataStart, box.end).find((b) => b.type === type)
function path4(buf, box, ...types) {
    let cur = box
    for (const t of types) { cur = cur && child(buf, cur, t); if (!cur) return null }
    return cur
}

const MP4_VIDEO = {avc1: 'H.264', avc3: 'H.264', hvc1: 'HEVC', hev1: 'HEVC', dvh1: 'HEVC', dvhe: 'HEVC', av01: 'AV1', vp09: 'VP9', mp4v: 'MPEG-4'}
const MP4_AUDIO = {mp4a: 'AAC', 'ac-3': 'DD', 'ec-3': 'DD+', dtsc: 'DTS', dtsh: 'DTS', dtsl: 'DTS', dtse: 'DTS', Opus: 'Opus', fLaC: 'FLAC', '.mp3': 'MP3', alac: 'ALAC'}
const ACMOD_CH = [2, 1, 2, 3, 3, 4, 4, 5]

function mp4Lang(code) {
    if (!code) return ''
    const s = String.fromCharCode(((code >> 10) & 31) + 0x60, ((code >> 5) & 31) + 0x60, (code & 31) + 0x60)
    return shortLang(s)
}

/** Parse a complete moov box. */
export function parseMoov(buf, moov) {
    const info = {container: 'mp4', durationSec: 0, video: null, audio: [], subs: []}
    const mvhd = child(buf, moov, 'mvhd')
    if (mvhd) {
        const v = buf[mvhd.dataStart]
        const ts = v === 1 ? buf.readUInt32BE(mvhd.dataStart + 20) : buf.readUInt32BE(mvhd.dataStart + 12)
        const du = v === 1 ? Number(buf.readBigUInt64BE(mvhd.dataStart + 24)) : buf.readUInt32BE(mvhd.dataStart + 16)
        if (ts) info.durationSec = Math.round(du / ts * 100) / 100
    }
    for (const trak of boxes(buf, moov.dataStart, moov.end).filter((b) => b.type === 'trak')) {
        const mdia = child(buf, trak, 'mdia')
        if (!mdia) continue
        const hdlr = child(buf, mdia, 'hdlr')
        const handler = hdlr ? buf.toString('latin1', hdlr.dataStart + 8, hdlr.dataStart + 12) : ''
        const mdhd = child(buf, mdia, 'mdhd')
        let timescale = 0, lang = ''
        if (mdhd) {
            const v = buf[mdhd.dataStart]
            timescale = v === 1 ? buf.readUInt32BE(mdhd.dataStart + 20) : buf.readUInt32BE(mdhd.dataStart + 12)
            lang = mp4Lang(buf.readUInt16BE(mdhd.dataStart + (v === 1 ? 32 : 20)))
        }
        const tkhd = child(buf, trak, 'tkhd')
        const isDefault = tkhd ? (buf.readUInt32BE(tkhd.dataStart) & 1) === 1 : true
        const stbl = path4(buf, mdia, 'minf', 'stbl')
        const stsd = stbl && child(buf, stbl, 'stsd')
        const entry = stsd ? boxes(buf, stsd.dataStart + 8, stsd.end)[0] : null
        const fmt = entry?.type || ''
        if (handler === 'vide' && !info.video) {
            let width = 0, height = 0
            if (entry) { width = buf.readUInt16BE(entry.dataStart + 24); height = buf.readUInt16BE(entry.dataStart + 26) }
            let fps = null
            const stts = stbl && child(buf, stbl, 'stts')
            if (stts && timescale && buf.readUInt32BE(stts.dataStart + 4) > 0) {
                const delta = buf.readUInt32BE(stts.dataStart + 12)
                if (delta) fps = roundFps(timescale / delta)
            }
            let hdr = null
            if (/^dv/.test(fmt)) hdr = 'DV'
            info.video = {codec: MP4_VIDEO[fmt] || fmt, width, height, fps, hdr}
        } else if (handler === 'soun') {
            let channels = entry ? buf.readUInt16BE(entry.dataStart + 16) : 0
            if (entry && (fmt === 'ac-3' || fmt === 'ec-3')) {
                const inner = boxes(buf, entry.dataStart + 28, entry.end).find((b) => b.type === 'dac3' || b.type === 'dec3')
                if (inner) {
                    const d = buf.subarray(inner.dataStart, inner.end)
                    // dac3: fscod2 bsid5 bsmod3 acmod3 lfeon1 ; dec3: data_rate13 num_ind_sub3, then fscod2 bsid5 res1 asvc1 bsmod3 acmod3 lfeon1
                    let acmod, lfe
                    if (inner.type === 'dac3') { acmod = (d[1] >> 3) & 7; lfe = (d[1] >> 2) & 1 } else { acmod = (d[3] >> 1) & 7; lfe = d[3] & 1 }
                    channels = ACMOD_CH[acmod] + lfe
                }
            }
            info.audio.push({codec: MP4_AUDIO[fmt] || fmt, channels, lang, isDefault, name: ''})
        } else if (['sbtl', 'text', 'subt'].includes(handler)) {
            info.subs.push({number: 0, format: fmt === 'wvtt' ? 'vtt' : fmt === 'tx3g' ? 'tx3g' : fmt, lang, name: ''})
        }
    }
    return info
}

// ---------------------------------------------------------------------------
// MP3 / ADTS (audio-only files)
// ---------------------------------------------------------------------------

const MP3_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
function parseMp3(buf, totalSize) {
    let pos = 0
    if (buf.toString('latin1', 0, 3) === 'ID3' && buf.length > 10) {
        pos = 10 + ((buf[6] & 0x7f) << 21 | (buf[7] & 0x7f) << 14 | (buf[8] & 0x7f) << 7 | (buf[9] & 0x7f))
    }
    if (pos + 4 > buf.length) return null
    if (buf[pos] === 0xFF && (buf[pos + 1] & 0xF6) === 0xF0) {
        return {container: 'aac', durationSec: 0, video: null, audio: [{codec: 'AAC', channels: 0, lang: '', isDefault: true, name: ''}], subs: []}
    }
    if (buf[pos] !== 0xFF || (buf[pos + 1] & 0xE0) !== 0xE0) return null
    const kbps = MP3_KBPS[buf[pos + 2] >> 4] || 0
    const mono = (buf[pos + 3] >> 6) === 3
    return {
        container: 'mp3',
        durationSec: kbps && totalSize ? Math.round((totalSize - pos) * 8 / (kbps * 1000)) : 0,
        video: null,
        audio: [{codec: 'MP3', channels: mono ? 1 : 2, lang: '', isDefault: true, name: ''}],
        subs: [],
    }
}

// ---------------------------------------------------------------------------
// Subtitle text helpers
// ---------------------------------------------------------------------------

function srtTime(ms) {
    ms = Math.max(0, Math.round(ms))
    const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`
}

export function subtitlePayloadToText(payload, format) {
    let text = payload.toString('utf8')
    if (format === 'ass') {
        // ReadOrder, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text
        let commas = 0, i = 0
        for (; i < text.length && commas < 8; i++) if (text[i] === ',') commas++
        text = text.slice(i).replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ')
    }
    return text.replace(/\r/g, '').trim()
}

export function buildSrt(events) {
    return events
        .filter((e) => e.text)
        .sort((a, b) => a.startMs - b.startMs)
        .map((e, i) => `${i + 1}\n${srtTime(e.startMs)} --> ${srtTime(e.endMs)}\n${e.text}\n`)
        .join('\n')
}

export function decompress(payload, comp) {
    if (!comp) return payload
    if (comp.algo === 0) return zlib.inflateSync(payload, {maxOutputLength: 256 << 10}) // a line of text; stops a zlib bomb
    if (comp.algo === 3 && comp.settings) return Buffer.concat([comp.settings, payload])
    throw new Error(`unsupported compression ${comp.algo}`)
}

/** Parse the CuePoints of a Cues element buffer for one track. */
export function parseCues(buf, trackNumber) {
    const top = readElement(buf, 0)
    if (!top || top.id !== ID.Cues) return []
    const out = []
    for (const cp of children(buf, top.dataStart, top.end)) {
        if (cp.id !== ID.CuePoint) continue
        let time = 0
        const positions = []
        for (const c of children(buf, cp.dataStart, cp.end)) {
            if (c.id === ID.CueTime) time = readUint(buf, c.dataStart, c.end)
            if (c.id === ID.CueTrackPositions) {
                const p = {track: 0, cluster: -1, relative: -1, duration: 0}
                for (const x of children(buf, c.dataStart, c.end)) {
                    if (x.id === ID.CueTrack) p.track = readUint(buf, x.dataStart, x.end)
                    if (x.id === ID.CueClusterPosition) p.cluster = readUint(buf, x.dataStart, x.end)
                    if (x.id === ID.CueRelativePosition) p.relative = readUint(buf, x.dataStart, x.end)
                    if (x.id === ID.CueDuration) p.duration = readUint(buf, x.dataStart, x.end)
                }
                positions.push(p)
            }
        }
        for (const p of positions) if (p.track === trackNumber) out.push({time, ...p})
    }
    return out
}

/** A BlockGroup or SimpleBlock at the start of buf -> {track, payload, duration|null}. */
export function parseBlockAt(buf) {
    const el = readElement(buf, 0)
    if (!el || el.size === null) return null
    if (el.end > buf.length) return {needBytes: el.end}
    let blockEl = null, duration = null
    if (el.id === ID.SimpleBlock) blockEl = el
    else if (el.id === ID.BlockGroup) {
        for (const c of children(buf, el.dataStart, el.end)) {
            if (c.id === ID.Block) blockEl = c
            if (c.id === ID.BlockDuration) duration = readUint(buf, c.dataStart, c.end)
        }
    }
    if (!blockEl) return null
    const tn = readVint(buf, blockEl.dataStart, false)
    if (!tn) return null
    const flags = buf[blockEl.dataStart + tn.len + 2]
    if (flags & 0x06) return null // laced: not used for subtitles
    return {track: tn.value, payload: buf.subarray(blockEl.dataStart + tn.len + 3, blockEl.end), duration}
}

// ---------------------------------------------------------------------------
// Probe service
// ---------------------------------------------------------------------------

// What a source already knows about a file (the Telegram index: name, size, length, type), set
// on its stream objects. A symbol, not enumerable: never sent to apps, never part of comparisons.
const MEDIA_SEED = Symbol.for('parsstream.mediaSeed')
export function setMediaSeed(stream, seed) {
    Object.defineProperty(stream, MEDIA_SEED, {value: seed, enumerable: false, configurable: true})
    return stream
}
const seedOf = (stream) => stream?.[MEDIA_SEED] || null
const isTelegramRelay = (url) => /\/tg\/v\//.test(url)

const DUB_RE = /dub|دوبله|duble|dooble/i
const SOFTSUB_RE = /soft[ ._-]?sub|زیرنویس|subbed|subtitle|zirnevis|\bsub\b/i // English labels say "Subtitles: Persian"
const RELAY_MEDIA_PATH = /\.(mkv|mp4|m4v|mov|avi|webm|ts|mka|m4a|mp3|aac|ac3|eac3|flac|opus|dts)$/i // as api/headread.js
const SKIP_RE = /\.m3u8(?:[?#]|$)|\.mpd(?:[?#]|$)|^magnet:/i

export function createMediaProbe(options = {}) {
    const o = {...DEFAULTS, ...options}
    const fetcher = o.fetcher || fetch
    const dir = o.dir || null
    const results = new Map() // url -> {info|null, why, until, code}
    const byCode = new Map() // code -> {url, headers, targetUrl}; in memory only (headers may hold cookies)
    const titles = new Map() // titleId -> Set(code)
    const subs = new Map() // code -> {status, lang, file?, from?}
    const active = new Map()
    const waiting = new Map()
    const inflight = new Map()
    let subQueue = Promise.resolve()
    let saveTimer = null

    // ---- persistence ----
    const indexFile = dir ? path.join(dir, 'media-probe.json') : null
    if (indexFile) {
        try {
            const saved = JSON.parse(fs.readFileSync(indexFile, 'utf8'))
            for (const [url, r] of saved.results || []) if (r.until > Date.now()) results.set(url, r)
            for (const [code, s] of saved.subs || []) subs.set(code, s)
            for (const [t, codes] of saved.titles || []) titles.set(t, new Set(codes))
        } catch { /* first run */ }
    }
    function save() {
        if (!indexFile || saveTimer) return
        saveTimer = setTimeout(() => {
            saveTimer = null
            try {
                fs.mkdirSync(dir, {recursive: true})
                const data = {
                    results: [...results].filter(([, r]) => r.info),
                    subs: [...subs],
                    titles: [...titles].map(([t, s]) => [t, [...s]]),
                    // byCode holds request headers (cookies, referer): memory only, never on disk
                }
                fs.writeFileSync(indexFile + '.tmp', JSON.stringify(data))
                fs.renameSync(indexFile + '.tmp', indexFile)
            } catch (e) { console.error(JSON.stringify({level: 'error', message: 'media probe save failed', error: String(e?.message || e)})) }
        }, o.saveDelayMs)
        saveTimer.unref?.()
    }

    // Maps keep insertion order: drop the oldest entries past the cap.
    function cap(map, max) {
        while (map.size > max) map.delete(map.keys().next().value)
    }

    async function acquire(key, limit) {
        if ((active.get(key) || 0) >= limit) await new Promise((r) => { const q = waiting.get(key) || []; q.push(r); waiting.set(key, q) })
        else active.set(key, (active.get(key) || 0) + 1)
    }
    function release(key) {
        const q = waiting.get(key)
        if (q?.length) { q.shift()(); if (!q.length) waiting.delete(key); return }
        const n = (active.get(key) || 1) - 1
        if (n > 0) active.set(key, n); else active.delete(key)
    }

    /** GET bytes [start, end] (inclusive). Returns {buf, total, status, disposition}. */
    async function getRange(url, headers, start, end, timeoutMs = o.timeoutMs) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
            const res = await fetcher(url, {method: 'GET', redirect: 'follow', signal: controller.signal, headers: {'User-Agent': UA, ...headers, Range: `bytes=${start}-${end}`}})
            if (res.status >= 400) { try { await res.body?.cancel() } catch { /* */ } throw new Error(`http ${res.status}`) }
            const type = String(res.headers.get('content-type') || '').toLowerCase()
            if (type.includes('text/html')) { try { await res.body?.cancel() } catch { /* */ } throw new Error('web page') }
            // A server that ignores Range answers 200 with the whole file. From byte 0 that is fine
            // (reading stops after `want` bytes); anywhere else everything before the wanted part
            // would have to be downloaded first, so give up on such a file instead.
            if (res.status !== 206 && start > 0) { try { await res.body?.cancel() } catch { /* */ } throw new Error('range not supported') }
            const want = end - start + 1
            const chunks = []
            let got = 0
            const reader = res.body.getReader()
            while (got < want) {
                const {done, value} = await reader.read()
                if (done) break
                chunks.push(Buffer.from(value))
                got += value.length
            }
            try { await reader.cancel() } catch { /* */ }
            const cr = String(res.headers.get('content-range') || '')
            const total = Number((cr.match(/\/(\d+)$/) || [])[1]) || (res.status === 200 ? Number(res.headers.get('content-length')) || 0 : 0)
            const buf = Buffer.concat(chunks)
            return {buf: buf.length > want ? buf.subarray(0, want) : buf, total, status: res.status, disposition: res.headers.get('content-disposition') || ''}
        } finally { clearTimeout(timer) }
    }

    async function readInfo(targetUrl, headers) {
        const first = await getRange(targetUrl, headers, 0, o.headerBytes - 1)
        const buf = first.buf
        let info = null
        if (buf.length >= 4 && buf.readUInt32BE(0) === ID.EBML) {
            const m = parseMatroska(buf)
            if (m && !m.hasTracks && m.seek[ID.Tracks] != null) {
                const at = m.segStart + m.seek[ID.Tracks]
                const more = await getRange(targetUrl, headers, at, at + (256 << 10) - 1)
                const again = parseMatroska(buf, {extra: [more.buf]})
                if (again) Object.assign(m, {tracks: again.tracks, hasTracks: again.hasTracks})
            }
            if (m && !m.hasInfo && m.seek[ID.Info] != null) {
                const at = m.segStart + m.seek[ID.Info]
                const more = await getRange(targetUrl, headers, at, at + (16 << 10) - 1)
                const again = parseMatroska(buf, {extra: [more.buf]})
                if (again) Object.assign(m, {durationSec: again.durationSec, timestampScale: again.timestampScale})
            }
            if (m) info = m.tracks.length ? summarizeMatroska(m) : null
        } else if (buf.length >= 8 && buf.toString('latin1', 4, 8) === 'ftyp') {
            let moov = null, moovBuf = buf
            const top = boxes(buf, 0, Infinity)
            moov = top.find((b) => b.type === 'moov' && b.end <= buf.length)
            if (!moov) {
                // Index at the end: walk top-level box headers with tiny reads (at most a few).
                let pos = 0
                for (let i = 0; i < 8 && !moov; i++) {
                    let hdr
                    if (pos + 16 <= buf.length) hdr = buf.subarray(pos, pos + 16)
                    else hdr = (await getRange(targetUrl, headers, pos, pos + 15)).buf
                    if (hdr.length < 8) break
                    let size = hdr.readUInt32BE(0)
                    const type = hdr.toString('latin1', 4, 8)
                    if (size === 1 && hdr.length >= 16) size = Number(hdr.readBigUInt64BE(8))
                    if (size === 0 && first.total) size = first.total - pos
                    if (size < 8) break
                    if (type === 'moov') {
                        if (size > 16 << 20) break
                        moovBuf = (await getRange(targetUrl, headers, pos, pos + size - 1, o.timeoutMs * 2)).buf
                        moov = boxes(moovBuf, 0, moovBuf.length)[0]
                        break
                    }
                    pos += size
                }
            }
            if (moov) info = parseMoov(moovBuf, moov)
        } else {
            info = parseMp3(buf, first.total)
        }
        if (!info) return {info: null, why: 'unknown container'}
        info.sizeBytes = first.total || 0
        const dispName = (first.disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i) || [])[1]
        info.dispositionName = dispName ? decodeURIComponent(dispName) : ''
        return {info, why: 'ok'}
    }

    // A site file through the Range relay (never with cookies or other request headers, never a
    // link back to this server).
    const isLocal = (u) => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/i.test(u)
    const isRelayed = (u) => Boolean(o.relayUrl) && u.startsWith(o.relayUrl)
    function relayed(target, headers) {
        if (!o.relayUrl || isTelegramRelay(target) || isLocal(target) || !/^https:\/\//i.test(target)) return null
        if (Object.keys(headers || {}).length) return null
        try { if (!RELAY_MEDIA_PATH.test(new URL(target).pathname)) return null } catch { return null } // the relay takes media files only
        return `${o.relayUrl}${o.relayUrl.includes('?') ? '&' : '?'}url=${encodeURIComponent(target)}${o.relayKey ? `&key=${encodeURIComponent(o.relayKey)}` : ''}`
    }
    const hostOf = (u) => { try { return new URL(u).host } catch { return '' } }
    const preferRelay = new Map() // host -> until

    /**
     * Facts for one file, cached under `url`. Never throws; null info = unknown. `targets` are the
     * addresses to read it from, in order (e.g. a Telegram direct link, then this server's relay);
     * a site file also gets the Range relay as a last try.
     */
    async function probe(url, headers = {}, targets = url) {
        const cached = results.get(url)
        if (cached && cached.until > Date.now()) return cached
        if (inflight.has(url)) return inflight.get(url)
        const job = (async () => {
            const list = []
            for (const t of [].concat(targets).filter(Boolean)) {
                const r = relayed(t, headers)
                if (r && (preferRelay.get(hostOf(t)) || 0) > Date.now()) list.push(r, t)
                else list.push(t, ...(r ? [r] : []))
            }
            let why = 'bad url'
            try {
                for (const targetUrl of [...new Set(list)]) {
                    // A relayed read counts against the file's own host, not the relay's: otherwise
                    // every site file would queue behind the same two relay slots.
                    let host = isRelayed(targetUrl) ? `relay ${hostOf(new URL(targetUrl).searchParams.get('url') || '')}` : hostOf(targetUrl)
                    if (!host) continue
                    // Telegram relay: one read at a time, and the relay must not refresh links for it.
                    const tg = isTelegramRelay(targetUrl)
                    const h = tg ? {...headers, 'x-parsstream-probe': '1'} : isRelayed(targetUrl) ? {} : headers
                    if (tg) host = ' telegram'
                    await acquire(host, tg ? 1 : o.perHost)
                    await acquire(' all', o.concurrency)
                    try {
                        const got = await readInfo(targetUrl, h)
                        if (!got.info) return remember(url, null, got.why) // read fine, not a media file
                        if (isRelayed(targetUrl)) {
                            const i = list.indexOf(targetUrl)
                            const direct = [list[i - 1], list[i + 1]].find((u) => u && !isRelayed(u) && relayed(u, headers) === targetUrl)
                            if (direct) { preferRelay.set(hostOf(direct), Date.now() + o.preferRelayMs); cap(preferRelay, 1000) }
                        }
                        return remember(url, got.info, got.why)
                    } catch (e) {
                        why = String(e?.name === 'AbortError' ? 'timeout' : e?.message || e)
                    } finally {
                        release(' all')
                        release(host)
                    }
                }
                return remember(url, null, why)
            } finally {
                inflight.delete(url)
            }
        })()
        inflight.set(url, job)
        return job
    }

    function remember(url, info, why) {
        const r = {info, why, until: Date.now() + (info ? o.okTtlMs : o.failTtlMs)}
        results.set(url, r)
        if (results.size > o.maxEntries) results.delete(results.keys().next().value)
        if (info) save()
        return r
    }

    function codeFor(stream, info, seed) {
        const name = seed?.fileName || stream.behaviorHints?.filename || info?.dispositionName || fileNameFromUrl(stream.url)
        return {name, code: matchCode(name, seed?.size || info?.sizeBytes || 0)}
    }

    // ---- labels ----
    // Always English and plain text (no direction marks) so apps can parse it with simple patterns.
    function factsLine(f) {
        const parts = []
        if (f.audioOnly != null) parts.push(f.audioOnly ? '🎧 Audio only' : '🎬 Video + audio')
        const tech = []
        if (f.video) {
            const res = f.video.height ? (f.video.height >= 2000 || f.video.width >= 3800 ? '2160p' : f.video.height >= 1000 || f.video.width >= 1900 ? '1080p' : f.video.height >= 700 || f.video.width >= 1260 ? '720p' : `${f.video.height}p`) : ''
            tech.push([res, f.video.codec, f.video.hdr].filter(Boolean).join(' '))
        }
        const a = f.audio[0]
        if (a) tech.push([a.codec, channelsLabel(a.channels)].filter(Boolean).join(' '))
        const fps = f.video?.fps || f.sourceFps
        if (fps) tech.push(`${fps}fps`)
        if (f.durationSec) tech.push(formatDuration(f.durationSec))
        const langs = [...new Set(f.audio.map((x) => x.lang).filter(Boolean))]
        if (langs.length) tech.push(`Audio: ${langs.join(', ')}`)
        const subLangs = [...new Set(f.subs.map((x) => x.lang || '?'))]
        // Subs: inside (fa, en) = tracks in the file; external (fa) = our matched .srt; none = neither.
        if (subLangs.length) tech.push(`Subs: inside (${subLangs.join(', ')})`)
        else if (f.matchedSub) tech.push(`Subs: external (${f.matchedSubLang || 'fa'})`)
        else if (!f.partial) tech.push('Subs: none') // header not read yet: don't claim "none"
        tech.push(`🔗${f.code}`)
        return [...parts, ...tech.filter(Boolean)].join(' · ')
    }

    function isDub(stream) {
        const text = `${stream.title || ''} ${stream.name || ''} ${stream.url || ''}`
        return DUB_RE.test(text)
    }
    function isSoftSub(stream) {
        const text = `${stream.title || ''} ${stream.name || ''} ${stream.url || ''}`
        return SOFTSUB_RE.test(text) && !DUB_RE.test(stream.url || '')
    }

    /** Frame rate an audio-only dub was made for, from its length against the videos in the list. */
    function deriveSourceFps(audioInfo, videoInfos) {
        const a = audioInfo.durationSec
        if (!(a > 60)) return null
        // A dubbed video of the same length states its frame rate in its own header.
        const sameLen = videoInfos.find((v) => v.video?.fps && v.durationSec && Math.abs(v.durationSec - a) < 1.5)
        if (sameLen) return {fps: sameLen.video.fps, source: 'header'}
        const refs = videoInfos.filter((v) => v.durationSec > 60 && v.video?.fps)
        for (const v of refs) {
            const r = v.durationSec / a
            if (Math.abs(r - 25 / 23.976) < 0.003 && v.video.fps === 23.976) return {fps: 25, source: 'length'}
            if (Math.abs(r - 23.976 / 25) < 0.003 && v.video.fps === 25) return {fps: 23.976, source: 'length'}
            if (Math.abs(r - 1) < 0.002) return {fps: v.video.fps, source: 'length'}
        }
        return null
    }

    /**
     * Add facts to a stream list: labels, behaviorHints, match codes. Waits at most `budgetMs` for
     * new header reads; the rest finish in the background for the next request.
     */
    async function enrich(streams, {titleId = '', localize = (u) => u, budgetMs = 2500, report = null} = {}) {
        if (!Array.isArray(streams) || !streams.length) return streams
        const candidates = streams.filter((s) => s?.url && /^https?:\/\//i.test(s.url) && !SKIP_RE.test(s.url)).slice(0, o.maxPerRequest)
        const probeUrl = (s) => seedOf(s)?.probeUrl || s.url
        // A file the source identifies (Telegram: name + size) is remembered per file, not per
        // link: its direct link expires after a few hours, and reading the same file again
        // through the relay would cost Telegram traffic for nothing.
        const resultKey = (s) => { const seed = seedOf(s); return seed?.size ? `file:${matchCode(seed.fileName || '', seed.size)}` : probeUrl(s) }
        // Where to read a file: its own link, then (Telegram) this server's relay for it.
        const targetsOf = (s) => [localize(probeUrl(s)), seedOf(s)?.fallbackUrl ? localize(seedOf(s).fallbackUrl) : '']
        const jobs = candidates.map((s) => probe(resultKey(s), s.behaviorHints?.proxyHeaders?.request || {}, targetsOf(s)))
        const all = Promise.all(jobs)
        await Promise.race([all, new Promise((r) => { const t = setTimeout(r, budgetMs); t.unref?.() })])
        if (report) report.complete = candidates.every((s) => results.get(resultKey(s))?.until > Date.now())

        const facts = new Map()
        for (const s of candidates) {
            const r = results.get(resultKey(s))
            const seed = seedOf(s)
            if (!r?.info && !seed) continue
            const {name, code} = codeFor(s, r?.info, seed)
            let f
            if (r?.info) {
                f = {...r.info, code, name, audioOnly: !r.info.video && r.info.audio.length > 0}
                if (!f.durationSec && seed?.durationSec) f.durationSec = seed.durationSec
                if (!f.sizeBytes && seed?.size) f.sizeBytes = seed.size
            } else {
                // Header not read (yet): what the source knows, nothing guessed.
                const mime = String(seed.mimeType || '')
                f = {container: '', durationSec: seed.durationSec || 0, video: null, audio: [], subs: [], sizeBytes: seed.size || 0, code, name, partial: true,
                    audioOnly: /^audio\//.test(mime) ? true : /^video\//.test(mime) ? false : null}
            }
            if (seed?.plain) f.plain = true
            facts.set(s, f)
            byCode.delete(code)
            // Subtitle extraction reads the file directly: its many small reads are fine on a slow
            // link, and would each cost a relay call.
            byCode.set(code, {url: probeUrl(s), targetUrl: localize(probeUrl(s)), headers: s.behaviorHints?.proxyHeaders?.request || {}})
            cap(byCode, o.maxEntries)
            if (titleId) {
                const set = titles.get(titleId) || new Set()
                if (!set.has(code)) { set.add(code); titles.set(titleId, set); save() }
                cap(titles, o.maxEntries)
            }
        }
        const videos = [...facts.values()].filter((f) => f.video)
        for (const f of facts.values()) {
            if (f.audioOnly) {
                const d = deriveSourceFps(f, videos)
                if (d) { f.sourceFps = d.fps; f.fpsSource = d.source }
            }
        }

        // Matched subtitles for dubbed video files without their own.
        for (const [s, f] of facts) {
            if (!f.video || f.subs.length || !isDub(s)) continue
            const known = subs.get(f.code)
            if (known?.status === 'ok') { f.matchedSub = true; f.matchedSubLang = known.lang || 'fa'; continue }
            if (known && !retryDue(known)) continue
            const sibling = [...facts].find(([s2, f2]) => s2 !== s && f2.container === 'mkv' && f2.video && isSoftSub(s2)
                && f2.subs.some((t) => ['srt', 'ass', 'vtt'].includes(t.format) && !t.encrypted)
                && Math.abs((f2.durationSec || 0) - (f.durationSec || -99)) < 1.5
                && Math.abs((f2.video.height || 0) - (f.video.height || 0)) < 40)
            if (!sibling) continue
            queueExtraction(f.code, sibling[1], byCode.get(sibling[1].code), f.name, f)
        }

        return streams.map((s) => {
            const f = facts.get(s)
            if (!f) return s
            const line = factsLine(f)
            // What the file's own header says replaces the guess read from its name or label
            // (the "🔊 ..." and "🎚️ ..." lines from core/format.js), so each fact shows once.
            const audioFromHeader = f.audio.some((a) => a.codec)
            const fpsFromHeader = Boolean(f.video?.fps || f.sourceFps)
            const guessed = (l) => (audioFromHeader && /^🔊 /.test(l)) || (fpsFromHeader && /^🎚️ /.test(l))
            const dropGuess = (text) => (text ? text.split('\n').filter((l) => !guessed(l)).join('\n') : text)
            const withLine = (o2) => {
                if (o2.title) o2.title = dropGuess(o2.title)
                if (o2.description) o2.description = dropGuess(o2.description)
                if (o2.title) o2.title = `${o2.title}\n${line}`
                else if (o2.description) o2.description = `${o2.description}\n${line}`
                else o2.title = line
                return o2
            }
            if (f.plain) return withLine({...s}) // a plain link (e.g. Nuvio's audio source): label only
            const hints = {...(s.behaviorHints || {})}
            if (!hints.filename && f.name) hints.filename = f.name
            if (!hints.videoSize && f.sizeBytes) hints.videoSize = f.sizeBytes
            hints.parsstream = {
                code: f.code,
                audioOnly: f.audioOnly,
                ...(f.partial ? {partial: true} : {}), // only what the source knew; the file header is read later
                container: f.container,
                durationSec: f.durationSec || null,
                ...(f.video ? {video: {codec: f.video.codec, width: f.video.width, height: f.video.height, fps: f.video.fps, hdr: f.video.hdr}} : {}),
                ...(f.audioOnly && f.sourceFps ? {sourceFps: f.sourceFps, fpsSource: f.fpsSource} : {}),
                audio: f.audio.map((a) => ({codec: a.codec, channels: a.channels, lang: a.lang, default: a.isDefault})),
                subs: {
                    inside: f.subs.map((t) => ({lang: t.lang, format: t.format})),
                    external: f.matchedSub ? [{lang: f.matchedSubLang || 'fa', id: `parsstream:${f.code}`}] : [],
                },
            }
            return withLine({...s, behaviorHints: hints})
        })
    }

    // ---- subtitle extraction ----
    // When to try a file again: a job left 'pending' by a restart after 1 hour, a failure (often a
    // timeout) after a day, a file without a usable index after a week.
    function retryDue(known) {
        const age = Date.now() - (known.at || 0)
        if (known.status === 'pending') return age > 3600_000
        if (known.status === 'failed') return age > 24 * 3600_000
        if (known.status === 'none') return age > 7 * 24 * 3600_000
        return false
    }

    /** Keep at most maxSubFiles .srt files (oldest go first) and maxEntries job records. */
    function pruneSubs() {
        const ok = [...subs].filter(([, v]) => v.status === 'ok')
        for (const [code] of ok.slice(0, Math.max(0, ok.length - o.maxSubFiles))) {
            subs.delete(code)
            try { fs.rmSync(path.join(dir, 'dubsubs', `${code}.srt`), {force: true}) } catch { /* */ }
        }
        while (subs.size > o.maxEntries) {
            const [code, v] = subs.entries().next().value
            subs.delete(code)
            if (v.status === 'ok') try { fs.rmSync(path.join(dir, 'dubsubs', `${code}.srt`), {force: true}) } catch { /* */ }
        }
    }

    function queueExtraction(dubCode, softInfo, softRef, dubName, dubInfo = null) {
        if (!dir || !softRef) return
        subs.delete(dubCode)
        subs.set(dubCode, {status: 'pending', at: Date.now()})
        subQueue = subQueue.then(() => extract(dubCode, softInfo, softRef, dubName, dubInfo)).catch(() => {})
    }

    async function extract(dubCode, softInfo, ref, dubName, dubInfo = null) {
        const started = Date.now()
        const mark = (status, extra = {}) => {
            subs.delete(dubCode)
            subs.set(dubCode, {status, at: Date.now(), ...extra})
            pruneSubs()
            save()
        }
        try {
            const track = softInfo.subs.find((t) => t.lang === 'fa' && ['srt', 'ass', 'vtt'].includes(t.format))
                || softInfo.subs.find((t) => ['srt', 'ass', 'vtt'].includes(t.format))
            const {segStart, timestampScale, cuesPos} = softInfo.mkv || {}
            if (!track || cuesPos == null) return mark('none', {why: 'no subtitle index'})
            const at = segStart + cuesPos
            let head = await getRange(ref.targetUrl, ref.headers, at, at + (64 << 10) - 1, o.timeoutMs * 2)
            const el = readElement(head.buf, 0)
            if (!el || el.id !== ID.Cues || el.size === null) return mark('none', {why: 'no subtitle index'})
            const total = el.end
            if (total > o.maxCuesBytes) return mark('none', {why: 'index too big'})
            if (total > head.buf.length) head = await getRange(ref.targetUrl, ref.headers, at, at + total - 1, o.timeoutMs * 4)
            const cues = parseCues(head.buf, track.number)
            if (cues.length < 5 || cues.some((c) => c.relative < 0)) return mark('none', {why: 'subtitle lines not indexed'})
            if (cues.length > o.maxSubEvents) return mark('none', {why: 'too many lines'})
            const scale = timestampScale / 1e6 // ms per tick
            // Keep each line at the same distance from the first video frame in the dubbed file.
            const shiftMs = (dubInfo?.mkv?.videoStartMs ?? 0) - (softInfo.mkv?.videoStartMs ?? 0)
            const events = []
            let bytes = 0
            let next = 0
            // CueRelativePosition counts from the start of the Cluster's DATA, i.e. after the
            // Cluster ID (4 bytes) and its size field (1-8 bytes). Files from one muxer use one
            // size-field length, so learn it from the first cluster and re-check when a read fails.
            let clusterHeader = null
            const readBlock = async (c) => {
                const clusterAt = segStart + c.cluster
                const at = async (hdr) => {
                    const pos = clusterAt + hdr + c.relative
                    let r = await getRange(ref.targetUrl, ref.headers, pos, pos + 4095)
                    let b = parseBlockAt(r.buf)
                    if (b?.needBytes && b.needBytes <= 64 << 10) { bytes += r.buf.length; r = await getRange(ref.targetUrl, ref.headers, pos, pos + b.needBytes - 1); b = parseBlockAt(r.buf) }
                    bytes += r.buf.length
                    return b && !b.needBytes && b.track === track.number ? b : null
                }
                if (clusterHeader != null) { const b = await at(clusterHeader); if (b) return b }
                const h = await getRange(ref.targetUrl, ref.headers, clusterAt, clusterAt + 11)
                bytes += h.buf.length
                const el = readElement(h.buf, 0)
                if (!el || el.id !== ID.Cluster) return null
                clusterHeader = el.dataStart
                return at(clusterHeader)
            }
            // The queue runs one job at a time: a slow or broken site must not hold it for long.
            const deadline = started + o.extractTimeoutMs
            let failed = 0, stop = ''
            const worker = async () => {
                while (next < cues.length && !stop) {
                    if (Date.now() > deadline) { stop = 'took too long'; break }
                    const c = cues[next++]
                    const b = await readBlock(c).catch(() => null)
                    if (!b) { if (++failed >= o.maxFailedReads) stop = 'too many failed reads'; continue }
                    const text = subtitlePayloadToText(decompress(b.payload, track.compression), track.format)
                    const dur = b.duration ?? c.duration ?? 0
                    const startMs = c.time * scale + shiftMs
                    events.push({startMs, endMs: startMs + (dur ? dur * scale : 3000), text})
                }
            }
            await Promise.all(Array.from({length: o.subConcurrency}, worker))
            if (stop) return mark('failed', {why: stop})
            if (events.length < 5) return mark('none', {why: 'no lines read'})
            const file = path.join(dir, 'dubsubs', `${dubCode}.srt`)
            fs.mkdirSync(path.dirname(file), {recursive: true})
            fs.writeFileSync(file, buildSrt(events))
            mark('ok', {lang: track.lang || 'fa', lines: events.length, bytes, ms: Date.now() - started, matchedTo: dubName})
            console.log(JSON.stringify({level: 'info', message: 'dub subtitle made', code: dubCode, lines: events.length, kb: Math.round(bytes / 1024), ms: Date.now() - started}))
        } catch (e) {
            mark('failed', {why: String(e?.message || e)})
        }
    }

    /** Subtitle objects for a title. With the playing file's name/size, only that file's subtitle. */
    function subtitlesFor(titleId, {filename = '', videoSize = 0} = {}, baseUrl = '') {
        const codes = [...(titles.get(titleId) || [])].filter((c) => subs.get(c)?.status === 'ok')
        let pick = codes
        if (filename && videoSize) {
            const wanted = matchCode(filename, videoSize)
            pick = codes.filter((c) => c === wanted)
        }
        return pick.map((code) => {
            const s = subs.get(code)
            return {
                id: `parsstream:${code}`,
                url: `${baseUrl}/dubsub/${code}.srt`,
                lang: `${s.lang === 'fa' || !s.lang ? 'Persian' : s.lang} · Dub · 🔗${code}`,
                matchedTo: {code, filename: s.matchedTo || ''},
            }
        })
    }

    function readSubtitle(code) {
        if (!dir || !/^CS-[0-9a-z]{6}$/.test(code) || subs.get(code)?.status !== 'ok') return null
        try { return fs.readFileSync(path.join(dir, 'dubsubs', `${code}.srt`)) } catch { return null }
    }

    async function idle() { await subQueue }

    return {probe, enrich, subtitlesFor, readSubtitle, idle, stats: () => ({files: results.size, titles: titles.size, codes: byCode.size, subtitles: [...subs.values()].filter((s) => s.status === 'ok').length})}
}

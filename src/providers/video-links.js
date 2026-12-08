const normalizeText = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

/** Generic direct-link extraction for Persian download sites.
 *  Many sites (SerialBlog, AslMoviez, DonyayeSerial mirrors) publish plain .mkv/.mp4 links whose
 *  file names carry everything Stremio needs: SxxEyy, quality, and Dubbed/SoftSub. Reading the file
 *  name is far more robust than depending on each theme's markup, which keeps changing. */

const VIDEO_EXT = /\.(mkv|mp4|avi|m4v|webm)(?:[?#]|$)/i

export function isVideoUrl(href) {
    return VIDEO_EXT.test(String(href || ''))
}

function fileNameOf(url) {
    try {
        return decodeURIComponent(new URL(url).pathname)
    } catch {
        return String(url || '')
    }
}

export function parseVideoFileName(url) {
    const path = fileNameOf(url)
    const name = path.split('/').pop() || ''
    const se = name.match(/S(\d{1,2})[ ._-]?E(\d{1,3})/i) || path.match(/S(\d{1,2})[ ._-]?E(\d{1,3})/i)
    const quality = (name.match(/\b(2160p|4k|1080p|720p|576p|480p|360p)\b/i) || path.match(/\b(2160p|1080p|720p|480p|360p)\b/i) || [])[1] || null
    let audioType = null
    if (/dub(bed)?|duble|dooble|farsi[ ._-]?dub/i.test(path)) audioType = 'dubbed'
    else if (/soft[ ._-]?sub|hard[ ._-]?sub|subbed|zirnevis/i.test(path)) audioType = 'subtitled'
    const extras = []
    if (/x265|hevc/i.test(name)) extras.push('x265')
    if (/10bit/i.test(name)) extras.push('10bit')
    if (/web-?dl/i.test(name)) extras.push('WEB-DL')
    else if (/blu-?ray/i.test(name)) extras.push('BluRay')
    if (/hardsub/i.test(path)) extras.push('HardSub')
    else if (/softsub/i.test(path)) extras.push('SoftSub')
    return {
        season: se ? Number(se[1]) : null,
        episode: se ? Number(se[2]) : null,
        quality: quality ? quality.toLowerCase().replace('4k', '2160p') : null,
        audioType,
        extras,
    }
}

const SIZE_RE = /(\d+(?:[.,]\d+)?)\s*(GB|MB|گیگ|مگ)/i

function sizeNear($, el) {
    let node = $(el)
    for (let i = 0; i < 4 && node.length; i += 1) {
        const text = `${node.attr('title') || ''} ${node.attr('data-original-title') || ''} ${node.find('[title],[data-original-title]').map((_, n) => `${$(n).attr('title') || ''} ${$(n).attr('data-original-title') || ''}`).get().join(' ')} ${normalizeText(node.text())}`
        const m = text.match(SIZE_RE)
        if (m) return `${m[1].replace(',', '.')} ${/گیگ|GB/i.test(m[2]) ? 'GB' : 'MB'}`
        node = node.parent()
    }
    return null
}

function audioFromHeading($, el) {
    // Nearest preceding section title, e.g. "لینک های دانلود دوبله فارسی"
    let node = $(el)
    for (let i = 0; i < 8 && node.length; i += 1) {
        const heading = node.prevAll('h2,h3,h4,.title,[class*=title]').first()
        const text = normalizeText(heading.text())
        if (text) {
            if (text.includes('دوبله')) return 'dubbed'
            if (text.includes('زیرنویس')) return 'subtitled'
        }
        node = node.parent()
    }
    return null
}

/** Returns Stremio-ready link objects from every direct video link on the page. */
export function extractVideoLinks($, {isLoginUrl} = {}) {
    const links = []
    const seen = new Set()
    $('a[href]').each((_, a) => {
        const url = String($(a).attr('href') || '').trim()
        if (!/^https?:\/\//i.test(url) || !isVideoUrl(url) || seen.has(url)) return
        if (isLoginUrl && isLoginUrl(url)) return
        seen.add(url)
        const info = parseVideoFileName(url)
        const audioType = info.audioType || audioFromHeading($, a)
        const size = sizeNear($, a)
        const ep = info.season != null && info.episode != null
            ? `S${info.season}E${String(info.episode).padStart(2, '0')}`
            : null
        const audioLabel = audioType === 'dubbed' ? 'دوبله فارسی' : audioType === 'subtitled' ? 'زیرنویس فارسی' : ''
        links.push({
            url,
            ...(info.season != null ? {season: info.season} : {}),
            ...(info.episode != null ? {episode: info.episode} : {}),
            quality: info.quality || '',
            size,
            audioType: audioType || 'original',
            title: [ep, info.quality, ...info.extras, audioLabel, size].filter(Boolean).join(' - '),
        })
    })
    return links
}

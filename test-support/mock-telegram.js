// A fake Telegram account talking to two fake bots, for full-flow tests of the indexer without
// a network: a search bot (title -> season -> episode pages -> quality -> dub/sub) that hands
// off to a file bot (t.me/MockFileBot?start=CODE) which may ask to join a channel first and
// then sends the video file (or a direct link).
//
// It implements the same transport interface as telegram/transport.js.

const fa = (n) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d])
const cb = (text, action) => ({text, kind: 'callback', data: Buffer.from(JSON.stringify(action)).toString('base64')})
const link = (text, url) => ({text, kind: 'url', url})

export const MOCK_CATALOG = [
    {title: 'Breaking Bad', year: 2008, type: 'series', seasons: {1: 7, 2: 13, 3: 13}, imdb: 'tt0903747'},
    {title: 'Breaking Bad: The Movie Special', year: 2019, type: 'movie', imdb: 'tt9999991'},
    {title: 'Better Call Saul', year: 2015, type: 'series', seasons: {1: 10}, imdb: 'tt3032476'},
    {title: 'Inception', year: 2010, type: 'movie', imdb: 'tt1375666'},
    {title: 'Subtitled Only Show', year: 2020, type: 'series', seasons: {1: 8}, noDub: true, imdb: 'tt9999992'},
]

export function createMockTelegram({
    catalog = MOCK_CATALOG,
    searchBot = 'MockSearchBot',
    fileBot = 'MockFileBot',
    replyDelayMs = 5,
    silentSearches = 0, // ignore the first N searches (retry tests)
    neverAnswer = false,
    requireJoin = false,
    dubAsCallback = false, // dub button is a callback that answers with a new message holding the hand-off link
    fileAsLink = false, // file bot answers with a direct https link instead of a file
    extraGetStep = false, // file bot shows a "دریافت فایل" button first
    pageSize = 10,
    mobo = false,
    fileWithLink = false, // file message also carries a "direct download" URL button (like @Dl1mobobot) // behave like @MoboMoviesBot: inline search, /start tt..., info card, dub/sub, quality hand-off
    fileBytes = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz'.repeat(100)),
    unnamedFiles = false, // files sent without a file name (Telegram allows that)
} = {}) {
    let nextId = 100
    const chats = new Map() // bot -> messages (oldest first)
    const waiters = new Set()
    const actions = []
    const joined = new Set()
    let searches = 0
    const codes = new Map() // code -> {title, season, episode, quality}

    const chat = (bot) => { if (!chats.has(bot)) chats.set(bot, []); return chats.get(bot) }
    const wake = () => { for (const w of [...waiters]) w() }
    const later = (fn) => setTimeout(() => { fn(); wake() }, replyDelayMs)
    const post = (bot, msg) => { const m = {id: nextId++, out: false, date: Date.now(), editDate: 0, text: '', buttons: [], links: [], media: null, ...msg}; chat(bot).push(m); return m }
    const edit = (bot, id, patch) => { const m = chat(bot).find((x) => x.id === id); Object.assign(m, patch, {editDate: (m.editDate || m.date) + 1}) }

    const titleRows = (results, page) => {
        const slice = results.slice(page * 5, page * 5 + 5)
        const rows = slice.map((r) => [cb(`🎬 ${r.title} (${fa(r.year)})`, {a: 'title', t: r.title})])
        if (results.length > (page + 1) * 5) rows.push([cb('بعدی ⬅️', {a: 'tpage', p: page + 1, q: results.map((r) => r.title)})])
        return rows
    }
    const episodeRows = (item, season, page) => {
        const total = item.seasons[season]
        const nums = Array.from({length: total}, (_, i) => i + 1).slice(page * pageSize, page * pageSize + pageSize)
        const rows = []
        for (let i = 0; i < nums.length; i += 5) rows.push(nums.slice(i, i + 5).map((n) => cb(fa(n), {a: 'ep', t: item.title, s: season, e: n})))
        const nav = []
        if (page > 0) nav.push(cb('➡️ قبلی', {a: 'epage', t: item.title, s: season, p: page - 1}))
        if (total > (page + 1) * pageSize) nav.push(cb('صفحه بعد ⬅️', {a: 'epage', t: item.title, s: season, p: page + 1}))
        if (nav.length) rows.push(nav)
        rows.push([cb('🔙 بازگشت', {a: 'title', t: item.title})])
        return rows
    }
    const qualityRows = (sel) => [[cb('1080p (1.4GB)', {...sel, a: 'q', q: 1080}), cb('720p (700MB)', {...sel, a: 'q', q: 720})], [cb('480p', {...sel, a: 'q', q: 480})]]

    const moboCard = (item) => post(searchBot, {
        text: `🎥  ${item.title}\n\n📅 سال ساخت: ${item.year}\n⭐️ امیتاز 7.5 از 10`,
        buttons: [[cb('➕ افزودن به ...', {a: 'noop'}), cb('2 🤍', {a: 'noop'}), cb('🔕 دنبال کردن ', {a: 'noop'})], [cb('⭐️ 7.5', {a: 'noop'}), cb(`📅 ${item.year}`, {a: 'noop'})], [cb('🔗 دانلود', {a: 'mdl', t: item.title})]],
    })
    const moboAudio = (sel) => post(searchBot, {text: `🎬 ${sel.t}\nلطفا نوع زیرنویس یا دوبله را انتخاب کنید`, buttons: [[cb('🖥 نسخه زیرنویس چسبیده', {...sel, a: 'msub'})], [cb('🗣 نسخه دوبله فارسی', {...sel, a: 'mdub'})]]})

    function onSearchText(text) {
        if (text === '/start') return later(() => post(searchBot, {text: 'سلام! نام فیلم یا سریال را بفرستید.'}))
        if (mobo) {
            const start = text.match(/^\/start (tt\d+)$/)
            if (start) {
                const item = catalog.find((c) => c.imdb === start[1])
                return later(() => (item ? moboCard(item) : post(searchBot, {text: 'یافت نشد'})))
            }
            searches++
            if (neverAnswer || searches <= silentSearches) return
            return later(() => post(searchBot, {text: 'نتایج جست و جو :', buttons: [[{text: '🔍 جستجو', kind: 'inline', query: text}]]}))
        }
        searches++
        if (neverAnswer || searches <= silentSearches) return
        const q = text.toLowerCase()
        const results = catalog.filter((c) => q.split(/\s+/).every((w) => c.title.toLowerCase().includes(w)))
        later(() => {
            if (!results.length) return post(searchBot, {text: '❌ نتیجه‌ای یافت نشد.'})
            const wait = post(searchBot, {text: '⏳ در حال جستجو...'})
            setTimeout(() => { edit(searchBot, wait.id, {text: `🔎 نتایج جستجو برای «${text}»:`, buttons: titleRows(results, 0)}); wake() }, replyDelayMs)
        })
    }

    function onSearchPress(msg, action) {
        const item = catalog.find((c) => c.title === action.t)
        later(() => {
            if (action.a === 'noop') return undefined
            if (action.a === 'mdl') {
                if (item.type === 'movie') return moboAudio({t: item.title})
                const rows = Object.keys(item.seasons).map((s) => [cb(`فصل ${fa(s)}`, {a: 'season', t: item.title, s: Number(s)})])
                return post(searchBot, {text: `📺 ${item.title}\nفصل مورد نظر را انتخاب کنید:`, buttons: rows})
            }
            if (action.a === 'msub') return post(searchBot, {text: 'SUBTITLE', buttons: [[link('🔗 720p', `https://t.me/${fileBot}?start=SUB`)]]})
            if (action.a === 'mdub') {
                if (item.noDub) return post(searchBot, {text: 'دوبله موجود نیست'})
                const code = `fileid_${nextId}`
                codes.set(code, {title: item.title, season: action.s, episode: action.e, quality: 720})
                const code2 = `fileid_${nextId + 1}`
                codes.set(code2, {title: item.title, season: action.s, episode: action.e, quality: 480})
                return post(searchBot, {text: `🎬 ${item.title}\n🗣 نسخه دوبله فارسی\nلطفا کیفیت مورد نظر را انتخاب کنید`, buttons: [[link('🔗 WEB-DL - 480p ( 400 MB )', `https://t.me/${fileBot}?start=${code2}`)], [link('🔗 BluRay - 720p ( 1.02 GB )', `https://t.me/${fileBot}?start=${code}`)]]})
            }
            if (mobo && action.a === 'ep') return moboAudio({t: item.title, s: action.s, e: action.e})
            if (action.a === 'tpage') {
                const results = action.q.map((t) => catalog.find((c) => c.title === t))
                return edit(searchBot, msg.id, {buttons: titleRows(results, action.p)})
            }
            if (action.a === 'title') {
                if (item.type === 'movie') return edit(searchBot, msg.id, {text: `🎬 ${item.title}\nکیفیت را انتخاب کنید:`, buttons: qualityRows({t: item.title})})
                const rows = Object.keys(item.seasons).map((s) => [cb(`فصل ${fa(s)}`, {a: 'season', t: item.title, s: Number(s)})])
                return edit(searchBot, msg.id, {text: `📺 ${item.title}\nفصل مورد نظر را انتخاب کنید:`, buttons: rows})
            }
            if (action.a === 'season') return edit(searchBot, msg.id, {text: `فصل ${fa(action.s)} — قسمت را انتخاب کنید:`, buttons: episodeRows(item, action.s, 0)})
            if (action.a === 'epage') return edit(searchBot, msg.id, {text: `فصل ${fa(action.s)} — قسمت را انتخاب کنید:`, buttons: episodeRows(item, action.s, action.p)})
            if (action.a === 'ep') return edit(searchBot, msg.id, {text: `قسمت ${fa(action.e)}\nکیفیت را انتخاب کنید:`, buttons: qualityRows({t: item.title, s: action.s, e: action.e})})
            if (action.a === 'q') {
                const code = `c${nextId}x${action.q}`
                codes.set(code, {title: item.title, season: action.s, episode: action.e, quality: action.q})
                const rows = []
                if (!item.noDub) rows.push(dubAsCallback ? cb('🎙 دوبله فارسی', {a: 'dub', code}) : link('🎙 دوبله فارسی', `https://t.me/${fileBot}?start=${code}`))
                rows.push(cb('📝 زیرنویس فارسی', {a: 'sub', code}))
                return edit(searchBot, msg.id, {text: 'نسخه مورد نظر را انتخاب کنید:', buttons: [rows.flat()]})
            }
            if (action.a === 'dub') return post(searchBot, {text: 'فایل آماده است 👇', buttons: [[link('📥 دریافت فایل', `https://t.me/${fileBot}?start=${action.code}`)]]})
            if (action.a === 'sub') return post(searchBot, {text: 'SUBTITLE VERSION', buttons: [[link('📥 دریافت', `https://t.me/${fileBot}?start=SUB_${action.code}`)]]})
            return undefined
        })
    }

    function sendFile(code) {
        const item = codes.get(code)
        const pad = (n) => String(n).padStart(2, '0')
        const name = item.season != null
            ? `${item.title.replace(/\W+/g, '.')}.S${pad(item.season)}E${pad(item.episode)}.${item.quality}p.Farsi.Dubbed.mkv`
            : `${item.title.replace(/\W+/g, '.')}.${item.quality}p.Farsi.Dubbed.mkv`
        if (fileAsLink) return post(fileBot, {text: `✅ لینک دانلود:\nhttps://dl.example.com/files/${name}`, links: [`https://dl.example.com/files/${name}`]})
        const buttons = fileWithLink ? [[link('📢 کانال', 'https://t.me/MockChannel')], [link('🔗 لینک دانلود مستقیم 🔗', `https://dl.example.com/v2/${name.replace('.mkv', '(Mock).mkv')}`)]] : []
        return post(fileBot, {text: `${name}\n🎙 دوبله فارسی\n⚠️ این فایل تا ۱۰ دقیقه دیگر حذف می‌شود`, buttons, media: {fileName: unnamedFiles ? null : name, size: fileBytes.length, mimeType: 'video/x-matroska', video: true}})
    }

    function onFileText(text) {
        const m = text.match(/^\/start (\S+)$/)
        if (!m) return later(() => post(fileBot, {text: 'دستور نامعتبر'}))
        const code = m[1]
        later(() => {
            if (!codes.has(code)) return post(fileBot, {text: 'لینک منقضی شده است.'})
            if (requireJoin && !joined.has('MockChannel')) return post(fileBot, {text: 'برای دریافت فایل ابتدا در کانال ما عضو شوید:', buttons: [[link('📢 کانال ما', 'https://t.me/MockChannel')], [cb('✅ عضو شدم', {a: 'joined', code})]]})
            if (extraGetStep) return post(fileBot, {text: 'فایل شما آماده است.', buttons: [[cb('📥 دریافت فایل', {a: 'get', code})]]})
            return sendFile(code)
        })
    }

    function onFilePress(msg, action) {
        later(() => {
            if (action.a === 'joined') {
                if (!joined.has('MockChannel')) return post(fileBot, {text: 'هنوز عضو نشده‌اید!'})
                if (extraGetStep) return post(fileBot, {text: 'فایل شما آماده است.', buttons: [[cb('📥 دریافت فایل', {a: 'get', code: action.code})]]})
                return sendFile(action.code)
            }
            if (action.a === 'get') return sendFile(action.code)
            return undefined
        })
    }

    return {
        actions,
        chats,
        joined,
        codes,
        deleteMessage(bot, id) { const list = chat(bot); const i = list.findIndex((m) => m.id === id); if (i >= 0) list.splice(i, 1) },
        async recent(bot, limit = 8) {
            return chat(bot).slice(-limit).reverse().map((m) => structuredClone(m))
        },
        waitForUpdate(_bot, ms) {
            return new Promise((resolve) => {
                const done = () => { clearTimeout(t); waiters.delete(done); resolve() }
                const t = setTimeout(done, Math.max(0, ms))
                waiters.add(done)
            })
        },
        async send(bot, text) {
            actions.push({type: 'send', bot, text})
            const id = nextId++
            chat(bot).push({id, out: true, date: Date.now(), editDate: 0, text, buttons: [], links: [], media: null})
            if (bot === searchBot) onSearchText(text)
            else if (bot === fileBot) onFileText(text)
            return id
        },
        async inlineQuery(bot, query) {
            actions.push({type: 'inline', bot, text: query})
            const q = String(query).toLowerCase().trim()
            return catalog.filter((c) => q.split(/\s+/).every((w) => c.title.toLowerCase().includes(w))).map((c, i) => ({
                id: String(i), queryId: '1', title: '', description: '',
                text: `https://t.me/${searchBot}?start=${c.imdb}\n\n${c.title}\n⭐️ امتیاز: 7.5 از 10`,
                links: [`https://t.me/${searchBot}?start=${c.imdb}`],
            }))
        },
        async press(bot, snapshot, button) {
            actions.push({type: 'press', bot, text: button.text})
            const action = JSON.parse(Buffer.from(button.data, 'base64').toString())
            if (bot === searchBot) onSearchPress(snapshot, action)
            else onFilePress(snapshot, action)
            return null
        },
        async join(target) {
            actions.push({type: 'join', target})
            joined.add(target.username || target.inviteHash)
        },
        async getMessage(bot, msgId) {
            const m = chat(bot).find((x) => x.id === Number(msgId))
            return m ? {raw: {bytes: fileBytes}, snapshot: structuredClone(m)} : null
        },
        async *download(raw, {offset = 0, limit} = {}) {
            const end = limit ? Math.min(raw.bytes.length, offset + limit) : raw.bytes.length
            for (let i = offset; i < end; i += 256) yield raw.bytes.subarray(i, Math.min(end, i + 256))
        },
        async ping() { return true },
    }
}

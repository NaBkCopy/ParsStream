// The flow engine: chats with a source bot the way a person would.
//
// It sends the search text, then after every bot reply it looks at the newest message (text,
// inline/reply keyboard, links, attached file) and decides one action: press the right title,
// season, episode, quality or Dub button, follow a t.me/OtherBot?start=CODE hand-off, join a
// required channel, turn the page, or stop with the final file/link. It never presses a
// subtitle (زیرنویس) choice; if only subtitles exist the result is "nodub".
//
// The engine talks to Telegram only through a small "transport" so it runs the same against
// the real account (telegram/transport.js) and the mock bot used in tests:
//   transport.recent(bot, limit)            -> snapshots, newest first
//   transport.waitForUpdate(bot, ms)        -> resolves on new activity from bot, or after ms
//   transport.send(bot, text)
//   transport.press(bot, snapshot, button)  -> {message?, url?} (callback answer)
//   transport.join({username}|{inviteHash})
//   transport.inlineQuery(bot, query)       -> [{id, queryId, title, description, text, links}] (optional)
//   transport.sendInlineResult(bot, result) (optional)
//
// Snapshot: {id, out, date, editDate, text, buttons: [[{text, kind: 'callback'|'url'|'text'|'other', data?, url?}]],
//            links: [url], media?: {fileName, size, mimeType, duration, video: bool}}
import {
    DEFAULT_LINK_RE,
    isDirectVideoLink,
    isDubLabel,
    isNextLabel,
    isPrevLabel,
    isSubLabel,
    normalizeText,
    parseBareNumber,
    parseChannelLink,
    parseEpisodeLabel,
    parseQuality,
    parseRange,
    parseSeasonLabel,
    parseStartLink,
    parseSxE,
    titleScore,
} from './text.js'
import {fillTemplate} from './recipe.js'

export class FlowError extends Error {
    constructor(code, message) {
        super(message || code)
        this.code = code
    }
}

const VIDEO_EXT = /\.(mkv|mp4|avi|m4v|mov|webm|ts)$/i
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)))

export function isVideoMedia(media) {
    if (!media) return false
    if (media.video) return true
    if (/^video\//i.test(media.mimeType || '')) return true
    return VIDEO_EXT.test(media.fileName || '')
}

function hashString(s) {
    let h = 2166136261
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
    return (h >>> 0).toString(36)
}

export function snapshotSignature(m) {
    const body = JSON.stringify([m.text || '', (m.buttons || []).map((r) => r.map((b) => [b.text, b.url || '', b.data || ''])), m.media?.fileName || '', m.media?.size || 0])
    return `${m.id}:${m.editDate || 0}:${hashString(body)}`
}

/** Incoming messages that are new or changed since `baseline` (a list of snapshots). */
export function changedSince(current, baseline) {
    const before = new Map((baseline || []).map((m) => [m.id, snapshotSignature(m)]))
    return (current || []).filter((m) => !m.out && before.get(m.id) !== snapshotSignature(m))
}

const flatButtons = (msg) => (msg?.buttons || []).flat().filter((b) => b && String(b.text || '').trim())
const isNav = (b) => isNextLabel(b.text) || isPrevLabel(b.text)

function allLinks(msgs) {
    const out = []
    for (const m of msgs) {
        for (const url of m.links || []) out.push({url, label: m.text || '', msg: m})
        for (const b of flatButtons(m)) if (b.url) out.push({url: b.url, label: b.text, msg: m, button: b})
    }
    return out
}

function pickByQuality(items, order, labelOf) {
    const rank = (item) => {
        const q = parseQuality(labelOf(item))
        const i = q ? order.indexOf(q) : -1
        return i === -1 ? order.length + (q ? 0 : 1) : i
    }
    return [...items].sort((a, b) => rank(a) - rank(b))[0]
}

/** Bare-number buttons count only when they are most of the keyboard (not a "2 🤍" like counter). */
function bareNumbers(buttons) {
    const nums = buttons.map((b) => ({b, n: parseBareNumber(b.text)})).filter((x) => x.n != null && x.n < 1000)
    return nums.length >= 2 && nums.length * 2 >= buttons.length ? nums : []
}

function numberKind(msg, ctx) {
    const forced = ctx.recipe.numberButtons
    if (forced === 'season' || forced === 'episode') return forced
    const t = normalizeText(msg.text).toLowerCase()
    const saysEpisode = /قسمت|اپیزود|episode/.test(t)
    const saysSeason = /فصل|سیزن|season/.test(t)
    if (saysEpisode && !saysSeason) return 'episode'
    if (saysSeason && !saysEpisode) return ctx.seasonChosen ? 'episode' : 'season'
    if (ctx.query.season != null && !ctx.seasonChosen) return 'season'
    return 'episode'
}

function dubMarkers(text) {
    return {dub: isDubLabel(text) || /دوبله/.test(normalizeText(text)), sub: isSubLabel(text)}
}

/** Pick among the final files: right episode first, then preferred quality. */
function chooseMedia(mediaMsgs, ctx) {
    const {query, recipe} = ctx
    const describe = (m) => `${m.media.fileName || ''} ${m.text || ''}`
    let pool = mediaMsgs
    if (query.episode != null) {
        const known = pool.map((m) => ({m, sxe: parseSxE(describe(m)), ep: parseEpisodeLabel(describe(m))}))
        const matching = known.filter(({sxe, ep}) => (sxe ? sxe.episode === query.episode && (query.season == null || sxe.season === query.season) : ep === query.episode))
        const unknown = known.filter(({sxe, ep}) => !sxe && ep == null)
        if (matching.length) pool = matching.map((k) => k.m)
        else if (unknown.length) pool = unknown.map((k) => k.m)
        else return {fail: 'wrong-episode'}
    }
    const chosen = pickByQuality(pool, recipe.qualityOrder, describe)
    return {chosen}
}

function dubConfirmed(ctx, extraText = '') {
    if (ctx.dubChosen) return true
    const marks = dubMarkers(extraText)
    if (marks.dub && !marks.sub) return true
    if (marks.sub && !marks.dub) return false
    return ctx.dubSeen && !marks.sub
}

/**
 * Decide the next action for the messages that just changed. Pure: no I/O, so it is unit-tested
 * on saved bot replies. Returns one of:
 *   {type: 'done', result} | {type: 'fail', status, reason} | {type: 'wait'}
 *   {type: 'press', message, button, sets} | {type: 'link', url, label} | {type: 'join', targets, message, button}
 */
export function decide(changed, ctx) {
    const {recipe, query} = ctx
    if (!changed.length) return {type: 'wait'}

    for (const m of changed) {
        const marks = dubMarkers(m.text || '')
        if (marks.dub) ctx.dubSeen = true
    }

    // 1. A video file arrived.
    const mediaMsgs = changed.filter((m) => isVideoMedia(m.media))
    if (mediaMsgs.length) {
        const {chosen, fail} = chooseMedia(mediaMsgs, ctx)
        if (fail) return {type: 'fail', status: 'notfound', reason: fail}
        const describe = `${chosen.media.fileName || ''} ${chosen.text || ''}`
        if (recipe.requireDub && !dubConfirmed(ctx, describe)) return {type: 'fail', status: 'nodub', reason: 'file is not marked as Persian dub'}
        // The same message often carries a direct download link too ("لینک دانلود مستقیم"). Players
        // can use that without this server in the middle, so it wins; the file stays as fallback.
        const sameLink = recipe.preferLink === false ? null : allLinks([chosen]).find((l) => isDirectVideoLink(l.url, recipe.linkPattern || DEFAULT_LINK_RE) && !isSubLabel(l.button?.text || ''))
        return {
            type: 'done',
            result: {
                kind: sameLink ? 'url' : 'file',
                ...(sameLink ? {url: sameLink.url} : {}),
                bot: ctx.bot,
                msgId: chosen.id,
                fileName: chosen.media.fileName || null,
                size: chosen.media.size || null,
                mimeType: chosen.media.mimeType || null,
                duration: chosen.media.duration || null,
                quality: parseQuality(describe),
                caption: (chosen.text || '').slice(0, 300),
            },
        }
    }

    // 2. A direct video link (in text or on a URL button).
    const links = allLinks(changed)
    const direct = links.filter((l) => isDirectVideoLink(l.url, recipe.linkPattern || DEFAULT_LINK_RE) && !isSubLabel(l.button?.text || ''))
    if (direct.length) {
        const best = pickByQuality(direct, recipe.qualityOrder, (l) => `${l.button?.text || ''} ${l.url}`)
        const describe = `${best.button?.text || ''} ${decodeURIComponent(best.url)}`
        if (recipe.requireDub && !dubConfirmed(ctx, describe)) return {type: 'fail', status: 'nodub', reason: 'link is not marked as Persian dub'}
        return {type: 'done', result: {kind: 'url', url: best.url, quality: parseQuality(describe), fileName: decodeURIComponent(best.url.split(/[?#]/)[0].split('/').pop() || '') || null}}
    }

    // The message whose keyboard we act on: newest changed message with buttons.
    const msg = changed.find((m) => flatButtons(m).length) || changed[0]
    const text = normalizeText(msg.text)
    const buttons = flatButtons(msg)
    const P = recipe.patterns

    // 3. "Join our channel first" gate.
    if (P.join.test(text) && ctx.joins < 2) {
        const targets = buttons.map((b) => b.url && parseChannelLink(b.url)).filter((t) => t && !(t.username && /bot$/i.test(t.username)))
        if (targets.length) {
            const joined = buttons.find((b) => !b.url && P.joined.test(normalizeText(b.text)))
            return {type: 'join', targets: targets.slice(0, 5), message: msg, button: joined || null}
        }
    }

    if (!buttons.length) {
        if (P.notFound.test(text)) return {type: 'fail', status: 'notfound', reason: 'bot says not found'}
        const start = (msg.links || []).map(parseStartLink).find(Boolean)
        if (start) return {type: 'link', url: msg.links.find((u) => parseStartLink(u)), label: msg.text}
        return {type: 'wait'}
    }

    const usable = buttons.filter((b) => !isNav(b))
    const nextBtn = buttons.find((b) => isNextLabel(b.text) && !b.url)
    const turnPage = (reason) => {
        if (nextBtn && ctx.pages < recipe.maxPages) return {type: 'press', message: msg, button: nextBtn, sets: {page: true}, why: `next page (${reason})`}
        return null
    }
    const subPat = (b) => isSubLabel(b.text) || (P.sub && P.sub.test(normalizeText(b.text)))
    const dubPat = (b) => !subPat(b) && (P.dub ? P.dub.test(normalizeText(b.text)) : isDubLabel(b.text))

    // 4. Search results: pick the title (first reply after the search only).
    if (!ctx.titleChosen && ctx.lastAction === 'search') {
        // Bots that answer with a "🔍 Search" button that opens Telegram's inline search.
        const inline = buttons.find((b) => b.kind === 'inline')
        if (inline && !ctx.inlineTried) return {type: 'inline', query: inline.query, why: `inline search via "${inline.text}"`}
        const scored = usable
            .map((b) => ({b, score: (P.title && !P.title.test(b.text)) ? 0 : titleScore(b.text, query.title, query.year)}))
            .filter((x) => x.score > 0)
            .sort((a, b) => b.score - a.score)
        const good = scored.filter((x) => x.score >= recipe.titleMinScore)
        if (good.length) {
            const top = good.filter((x) => x.score >= good[0].score - 0.05)
            const notSub = top.filter((x) => !subPat(x.b))
            if (!notSub.length) return {type: 'fail', status: 'nodub', reason: 'only subtitled versions of the title'}
            const dubbed = notSub.filter((x) => dubPat(x.b))
            const pick = (dubbed.length ? dubbed : notSub)[0].b
            return {type: 'press', message: msg, button: pick, sets: {titleChosen: true, dubChosen: dubbed.length > 0}, why: `title "${pick.text}"`}
        }
        const looksLikeOtherStep = usable.some((b) => dubPat(b) || subPat(b) || parseSeasonLabel(b.text) != null || parseEpisodeLabel(b.text) != null || parseQuality(b.text) != null || parseStartLink(b.url))
        if (!looksLikeOtherStep) {
            if (scored.length || usable.length > 1) {
                const page = turnPage('title not on this page')
                if (page) return page
                return {type: 'fail', status: 'notfound', reason: `no result matches "${query.title}"`}
            }
        }
        // The bot jumped straight to the title (single result); carry on with the other steps.
        ctx.titleChosen = true
    }

    // 5. Dub / sub question. Dub only, ever.
    const dubs = usable.filter(dubPat)
    const subs = usable.filter(subPat)
    if (dubs.length || subs.length) {
        if (!dubs.length) return {type: 'fail', status: 'nodub', reason: 'only subtitle choices'}
        const pick = pickByQuality(dubs, recipe.qualityOrder, (b) => b.text)
        const sets = {dubChosen: true}
        if (parseQuality(pick.text)) sets.qualityChosen = true
        return {type: 'press', message: msg, button: pick, sets, why: `dub "${pick.text}"`}
    }

    // 6. Season.
    if (query.season != null && !ctx.seasonChosen) {
        let seasons = usable.map((b) => ({b, n: parseSeasonLabel(b.text)})).filter((x) => x.n != null)
        if (!seasons.length && numberKind(msg, ctx) === 'season') seasons = bareNumbers(usable)
        if (seasons.length) {
            const hit = seasons.find((x) => x.n === query.season && parseEpisodeLabel(x.b.text) == null)
                || seasons.find((x) => x.n === query.season)
            if (hit) {
                const sxe = parseSxE(hit.b.text)
                const sets = {seasonChosen: true}
                if (sxe && sxe.episode === query.episode) sets.episodeChosen = true
                return {type: 'press', message: msg, button: hit.b, sets, why: `season ${query.season}`}
            }
            return turnPage(`season ${query.season} not on this page`) || {type: 'fail', status: 'notfound', reason: `no season ${query.season}`}
        }
    }

    // 7. Episode (also episode ranges like "21-40").
    if (query.episode != null && !ctx.episodeChosen) {
        const ranges = usable.map((b) => ({b, r: parseRange(b.text)})).filter((x) => x.r && parseQuality(x.b.text) == null)
        const range = ranges.find((x) => query.episode >= x.r.from && query.episode <= x.r.to)
        if (range && !ctx.rangesPressed.has(range.b.text)) {
            ctx.rangesPressed.add(range.b.text)
            return {type: 'press', message: msg, button: range.b, sets: {}, why: `episodes ${range.r.from}-${range.r.to}`}
        }
        const single = usable.filter((b) => !parseRange(b.text))
        let eps = single.map((b) => ({b, n: parseEpisodeLabel(b.text)})).filter((x) => x.n != null)
        if (!eps.length && numberKind(msg, ctx) === 'episode') eps = bareNumbers(single)
        if (eps.length) {
            const hit = eps.find((x) => x.n === query.episode)
            if (hit) return {type: 'press', message: msg, button: hit.b, sets: {episodeChosen: true, seasonChosen: true}, why: `episode ${query.episode}`}
            return turnPage(`episode ${query.episode} not on this page`) || {type: 'fail', status: 'notfound', reason: `no episode ${query.episode}`}
        }
    }

    // 8. Quality.
    if (!ctx.qualityChosen) {
        const qs = usable.filter((b) => parseQuality(b.text) != null)
        if (qs.length) {
            const pick = pickByQuality(qs, recipe.qualityOrder, (b) => b.text)
            return {type: 'press', message: msg, button: pick, sets: {qualityChosen: true}, why: `quality "${pick.text}"`}
        }
    }

    // 9. Hand-off to another bot (t.me/OtherBot?start=CODE).
    const starts = usable.filter((b) => b.url && parseStartLink(b.url))
    if (starts.length) {
        const pick = starts.find((b) => P.get.test(normalizeText(b.text))) || starts[0]
        return {type: 'link', url: pick.url, label: pick.text}
    }

    // 10. "Get file" / "Download" button.
    const get = usable.find((b) => !b.url && P.get.test(normalizeText(b.text)))
    if (get) return {type: 'press', message: msg, button: get, sets: {}, why: `get "${get.text}"`}

    // 11. A single unknown button (e.g. "▶️ ادامه").
    const pressable = usable.filter((b) => !b.url && b.kind !== 'other')
    if (recipe.pressLoneButton && pressable.length === 1) return {type: 'press', message: msg, button: pressable[0], sets: {}, why: `only button "${pressable[0].text}"`}

    if (P.notFound.test(text)) return {type: 'fail', status: 'notfound', reason: 'bot says not found'}
    if (P.wait.test(text)) return {type: 'wait'}
    return {type: 'fail', status: 'stuck', reason: `don't know which button to press: ${usable.map((b) => b.text).slice(0, 12).join(' | ')}`}
}

/**
 * Run one full conversation. Resolves to
 *   {status: 'ok', result: {kind: 'file'|'url', ..., handoff}} | {status: 'nodub'|'notfound'|'stuck', reason}
 * and throws FlowError('timeout') when the bot stops answering.
 *
 * `startFrom: {bot, code}` skips the search and resumes at a cached hand-off code (used to get a
 * fresh file or link when the old one has expired).
 */
export async function runFlow({transport, recipe, query, log = () => {}, pace = async () => {}, startFrom = null, pollMs = 1500}) {
    const ctx = {
        recipe,
        query,
        bot: startFrom?.bot || recipe.bot,
        titleChosen: Boolean(startFrom),
        seasonChosen: Boolean(startFrom) || query.season == null,
        episodeChosen: Boolean(startFrom) || query.episode == null,
        qualityChosen: Boolean(startFrom),
        dubChosen: Boolean(startFrom?.dubChosen),
        dubSeen: false,
        joins: 0,
        pages: 0,
        handoffs: 0,
        handoff: startFrom ? {bot: startFrom.bot, code: startFrom.code} : null,
        rangesPressed: new Set(),
        presses: new Map(),
        inlineTried: false,
        lastAction: null,
        lastCommand: null,
    }
    const deadline = Date.now() + recipe.timeouts.flowMs
    const sameBot = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase()

    // Only replies that came after our last action count: new messages above `floor`, or an
    // edit of the message whose button we pressed (`acted`). Older replies are never re-read.
    let watch = {baseline: [], floor: 0, acted: null}
    const maxId = (list) => list.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0)
    const fresh = (current) => changedSince(current, watch.baseline).filter((m) => m.id > watch.floor || m.id === watch.acted)
    const recent = () => transport.recent(ctx.bot, 8)
    const arm = async (acted = null) => {
        const baseline = await recent()
        watch = {baseline, floor: maxId(baseline), acted}
    }
    const waitChange = async () => {
        const end = Math.min(deadline, Date.now() + recipe.timeouts.stepMs)
        while (Date.now() < end) {
            await transport.waitForUpdate(ctx.bot, Math.min(pollMs, end - Date.now()))
            let current = await recent()
            if (fresh(current).length) {
                if (recipe.settleMs) {
                    await sleep(recipe.settleMs)
                    current = await recent()
                }
                return current
            }
        }
        throw new FlowError('timeout', `@${ctx.bot} did not answer in time`)
    }
    const sendCommand = async (text, action) => {
        await arm()
        await pace()
        log('send', {bot: ctx.bot, text})
        const sentId = await transport.send(ctx.bot, text)
        if (Number(sentId) > watch.floor) watch.floor = Number(sentId)
        ctx.lastAction = action
        ctx.lastCommand = text
    }
    const followLink = async (url, label) => {
        const start = parseStartLink(url)
        if (start) {
            // A start link back to the same bot before the dub step only opens a title page.
            if (sameBot(start.bot, ctx.bot) && !ctx.dubChosen) {
                if (++ctx.handoffs > 4) return {fail: {status: 'stuck', reason: 'too many start links'}}
                log('open', {bot: ctx.bot, code: start.code})
                ctx.titleChosen = true
                await sendCommand(`/start ${start.code}`, 'title')
                return {sent: true}
            }
            if (++ctx.handoffs > 4) return {fail: {status: 'stuck', reason: 'too many hand-offs'}}
            if (recipe.requireDub && !ctx.dubChosen && isDubLabel(label || '')) ctx.dubChosen = true
            log('handoff', {from: ctx.bot, to: start.bot, code: start.code})
            ctx.bot = start.bot
            ctx.handoff = {bot: start.bot, code: start.code, dubChosen: ctx.dubChosen}
            ctx.titleChosen = ctx.seasonChosen = ctx.episodeChosen = true
            await sendCommand(`/start ${start.code}`, 'handoff')
            return {sent: true}
        }
        if (isDirectVideoLink(url, recipe.linkPattern || DEFAULT_LINK_RE)) return {direct: url}
        return {ignored: true}
    }
    /** Telegram inline search (@bot query): pick the result that matches the title. */
    const inlineSearch = async (prefix = '') => {
        ctx.inlineTried = true
        if (!transport.inlineQuery) return {fail: {status: 'stuck', reason: 'this transport has no inline search'}}
        // A switch-inline button usually already carries the typed text; use it as it is.
        const q = String(prefix || '').trim() || fillTemplate(recipe.inlineQuery || '{title}', query)
        await pace()
        const results = await transport.inlineQuery(ctx.bot, q)
        const scored = (results || []).map((r) => {
            const head = r.title || String(r.text || '').split('\n').find((l) => l.trim() && !/^https?:/i.test(l.trim())) || ''
            let score = titleScore(head, query.title, null)
            const years = `${r.description || ''} ${r.text || ''} ${head}`.match(/\b(19\d{2}|20\d{2})\b/g) || []
            if (query.year && years.length) score += years.includes(String(query.year)) ? 0.2 : -0.35
            return {r, head, score}
        }).sort((x, y) => y.score - x.score)
        log('inline', {query: q, results: scored.slice(0, 8).map((x) => `${x.head} (${x.score.toFixed(2)})`)})
        const best = scored[0]
        if (!best || best.score < recipe.titleMinScore) return {fail: {status: 'notfound', reason: `no inline result matches "${query.title}"`}}
        const start = (best.r.links || []).find((u) => parseStartLink(u))
        if (start) return followLink(start, best.head)
        if (!transport.sendInlineResult) return {fail: {status: 'stuck', reason: 'inline result has no start link'}}
        await arm()
        await pace()
        const sentId = await transport.sendInlineResult(ctx.bot, best.r)
        if (Number(sentId) > watch.floor) watch.floor = Number(sentId)
        ctx.titleChosen = true
        ctx.lastAction = 'title'
        return {sent: true}
    }
    const done = (url) => ({status: 'ok', result: {kind: 'url', url, handoff: ctx.handoff}})

    if (recipe.startFirst && !startFrom) {
        await sendCommand('/start', 'start')
        try { await waitChange() } catch { /* some bots stay silent on /start */ }
    }
    if (startFrom) {
        await sendCommand(`/start ${startFrom.code}`, 'handoff')
    } else if (recipe.imdbStart && query.imdbId) {
        // Bots keyed by IMDb id (t.me/Bot?start=tt1234567): no search needed.
        ctx.titleChosen = true
        await sendCommand(fillTemplate(recipe.imdbStart, query), 'title')
    } else if (recipe.inline) {
        const r = await inlineSearch()
        if (r.fail) return r.fail
        if (r.direct) return done(r.direct)
    } else {
        await sendCommand(fillTemplate(query.season != null && recipe.searchSeries ? recipe.searchSeries : recipe.search, query), 'search')
    }

    for (let step = 0; step < recipe.maxSteps; step++) {
        if (Date.now() > deadline) throw new FlowError('timeout', 'flow took too long')
        const current = await waitChange()
        const changed = fresh(current)
        const decision = decide(changed, ctx)
        log('step', {step, bot: ctx.bot, message: changed[0] && summarize(changed.find((m) => flatButtons(m).length) || changed[0]), decision: describeDecision(decision)})

        if (decision.type === 'done') {
            return {status: 'ok', result: {...decision.result, handoff: ctx.handoff ? {bot: ctx.handoff.bot, code: ctx.handoff.code, dubChosen: true} : null}}
        }
        if (decision.type === 'fail') return {status: decision.status, reason: decision.reason}
        if (decision.type === 'wait') { watch.baseline = current; continue }

        if (decision.type === 'inline') {
            const r = await inlineSearch(decision.query || '')
            if (r.fail) return r.fail
            if (r.direct) return done(r.direct)
            continue
        }

        if (decision.type === 'join') {
            ctx.joins++
            for (const target of decision.targets) {
                await pace()
                log('join', target)
                try { await transport.join(target) } catch (error) { log('join-failed', {target, error: String(error?.message || error)}) }
            }
            if (decision.button) {
                await arm(decision.message.id)
                await pace()
                await transport.press(ctx.bot, decision.message, decision.button)
                ctx.lastAction = 'press'
            } else {
                await sendCommand(ctx.lastCommand, ctx.lastAction)
            }
            continue
        }

        if (decision.type === 'link') {
            const followed = await followLink(decision.url, decision.label)
            if (followed.fail) return followed.fail
            if (followed.direct) return done(followed.direct)
            if (followed.sent) continue
            return {status: 'stuck', reason: `link not usable: ${decision.url}`}
        }

        // press
        const {message, button, sets} = decision
        const key = `${ctx.bot}|${message.id}|${button.text}|${button.data || ''}`
        const count = (ctx.presses.get(key) || 0) + 1
        ctx.presses.set(key, count)
        if (sets?.page) {
            if (++ctx.pages > recipe.maxPages) return {status: 'notfound', reason: 'ran out of pages'}
        } else if (count > 2) {
            return {status: 'stuck', reason: `pressed "${button.text}" twice without progress`}
        }
        Object.assign(ctx, Object.fromEntries(Object.entries(sets || {}).filter(([k]) => k !== 'page')))
        if (button.url) {
            const followed = await followLink(button.url, button.text)
            if (followed.fail) return followed.fail
            if (followed.direct) return done(followed.direct)
            if (followed.sent) continue
            return {status: 'stuck', reason: `button "${button.text}" opens ${button.url}`}
        }
        const wasSearch = ctx.lastAction === 'search'
        let answer = null
        if (button.kind === 'text') {
            await sendCommand(button.text, 'press')
        } else {
            await arm(message.id)
            await pace()
            answer = await transport.press(ctx.bot, message, button)
        }
        // Paging inside search results keeps us in the "pick a title" phase.
        ctx.lastAction = sets?.page && wasSearch ? 'search' : 'press'
        if (answer?.url) {
            const followed = await followLink(answer.url, button.text)
            if (followed.fail) return followed.fail
            if (followed.direct) return done(followed.direct)
        }
    }
    return {status: 'stuck', reason: 'too many steps'}
}

export function summarize(m) {
    if (!m) return null
    return {
        id: m.id,
        text: String(m.text || '').slice(0, 200),
        buttons: (m.buttons || []).map((r) => r.map((b) => b.text + (b.url ? ` <${b.url}>` : ''))),
        media: m.media ? `${m.media.fileName || 'file'} (${m.media.size || '?'} bytes)` : undefined,
        links: m.links?.length ? m.links : undefined,
    }
}

function describeDecision(d) {
    if (d.type === 'press') return `press "${d.button.text}"${d.why ? ` — ${d.why}` : ''}`
    if (d.type === 'link') return `open ${d.url}`
    if (d.type === 'inline') return `inline search${d.why ? ` — ${d.why}` : ''}`
    if (d.type === 'join') return `join ${d.targets.map((t) => t.username || `+${t.inviteHash}`).join(', ')}`
    if (d.type === 'done') return `done: ${d.result.kind === 'file' ? d.result.fileName || 'file' : d.result.url}`
    if (d.type === 'fail') return `${d.status}: ${d.reason}`
    return d.type
}

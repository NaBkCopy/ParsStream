// Real Telegram transport: a user account over MTProto (teleproto, the maintained GramJS fork).
//
// Logs in with TG_API_ID / TG_API_HASH / TG_SESSION (make the session once with
// `npm run tg:login`). Turns Telegram messages into the plain snapshots the engine reads, and
// exposes the few actions it needs: send text, press an inline button, join a channel, and
// stream a file with byte ranges for the /tg/ video relay.
//
// teleproto is imported lazily so the rest of the addon (and every test) runs without it.

function toNumber(v) {
    if (v == null) return null
    if (typeof v === 'number') return v
    try { return Number(v.toString()) } catch { return null }
}

const classOf = (o) => o?.className || o?.constructor?.name || ''

function normalizeButton(b, replyKeyboard = false) {
    const type = b?.type
    const cls = `${classOf(b)} ${classOf(type)}`
    const text = String(b?.text || '')
    const data = type?.data ?? b?.data
    const url = type?.url ?? b?.url
    if (/Callback/.test(cls) && data != null) return {text, kind: 'callback', data: Buffer.from(data).toString('base64')}
    if (/Url|WebView/.test(cls) && url) return {text, kind: 'url', url: String(url)}
    if (/SwitchInline/.test(cls)) return {text, kind: 'inline', query: String(type?.query ?? b?.query ?? '')}
    // Reply-keyboard buttons are pressed by sending their text.
    if (replyKeyboard && (!type || /Default/.test(classOf(type)))) return {text, kind: 'text'}
    return {text, kind: 'other'}
}

/** Telegram Api.Message -> engine snapshot. Exported for tests. */
export function snapshotFromMessage(msg) {
    if (!msg) return null
    const markup = msg.replyMarkup
    const rows = markup?.rows || []
    const replyKeyboard = /ReplyKeyboardMarkup/.test(classOf(markup))
    const buttons = rows.map((row) => (row.buttons || []).map((b) => normalizeButton(b, replyKeyboard))).filter((r) => r.length)
    const text = String(msg.message || '')
    const links = []
    for (const e of msg.entities || []) {
        if (e?.url) links.push(String(e.url))
        else if (/MessageEntityUrl/.test(classOf(e)) && typeof e.offset === 'number') links.push(text.slice(e.offset, e.offset + e.length))
    }
    for (const m of text.matchAll(/(?:https?:\/\/|tg:\/\/)[^\s<>"']+/gi)) if (!links.includes(m[0])) links.push(m[0])
    let media = null
    const doc = msg.media?.document
    if (doc && classOf(msg.media) === 'MessageMediaDocument') {
        const attrs = doc.attributes || []
        const nameAttr = attrs.find((a) => classOf(a) === 'DocumentAttributeFilename')
        const videoAttr = attrs.find((a) => classOf(a) === 'DocumentAttributeVideo')
        media = {
            fileName: nameAttr?.fileName || null,
            size: toNumber(doc.size),
            mimeType: doc.mimeType || null,
            duration: videoAttr ? Math.round(Number(videoAttr.duration) || 0) : null,
            video: Boolean(videoAttr && !videoAttr.roundMessage) || /^video\//.test(doc.mimeType || ''),
        }
    }
    return {
        id: msg.id,
        out: Boolean(msg.out),
        date: msg.date || 0,
        editDate: msg.editDate || 0,
        text,
        keyboard: replyKeyboard ? 'reply' : (buttons.length ? 'inline' : null),
        buttons,
        links,
        media,
    }
}

export async function createTelegramTransport({apiId, apiHash, session, log = () => {}, onFloodWait = () => {}, connectionRetries = 5} = {}) {
    if (!apiId || !apiHash || !session) throw new Error('TG_API_ID, TG_API_HASH and TG_SESSION are required')
    const {TelegramClient, Api, errors} = await import('teleproto')
    const {StringSession} = await import('teleproto/sessions')
    const client = new TelegramClient(new StringSession(String(session)), Number(apiId), String(apiHash), {
        connectionRetries,
        floodSleepThreshold: 20,
        catchUp: false,
    })
    client.setLogLevel?.('error')
    await client.connect()
    if (!(await client.checkAuthorization())) throw new Error('Telegram session is not logged in; run npm run tg:login again')
    const me = await client.getMe()
    log('info', 'telegram connected', {user: me?.username || String(me?.id || '')})

    // Wake waiters on any new or edited private message; they re-read the chat themselves.
    const waiters = new Set()
    const wake = () => { for (const w of [...waiters]) w() }
    try {
        client.updates.on(['newMessage', 'editMessage'], async (_update, next) => { wake(); await next?.() })
    } catch (error) {
        log('warn', 'telegram update handler not installed; falling back to polling', {error: String(error?.message || error)})
    }

    const rawCache = new Map() // `${bot}:${id}` -> Api.Message, for pressing buttons and downloads
    const queryIds = new Map() // string -> the query id object Telegram returned (a big integer)

    async function guard(fn) {
        try {
            return await fn()
        } catch (error) {
            if (error instanceof errors.FloodWaitError || /FLOOD_WAIT/.test(String(error?.errorMessage || error?.message))) {
                const seconds = Number(error.seconds) || 60
                onFloodWait(seconds)
                const e = new Error(`Telegram FLOOD_WAIT ${seconds}s`)
                e.code = 'flood'
                e.seconds = seconds
                throw e
            }
            throw error
        }
    }

    return {
        me,
        client,
        async recent(bot, limit = 8) {
            const msgs = await guard(() => client.getMessages(bot, {limit}))
            const out = []
            for (const m of msgs) {
                if (!m || classOf(m) !== 'Message') continue
                rawCache.set(`${bot}:${m.id}`, m)
                out.push(snapshotFromMessage(m))
            }
            if (rawCache.size > 2000) for (const k of [...rawCache.keys()].slice(0, 1000)) rawCache.delete(k)
            return out
        },
        waitForUpdate(_bot, ms) {
            return new Promise((resolve) => {
                const done = () => { clearTimeout(t); waiters.delete(done); resolve() }
                const t = setTimeout(done, Math.max(0, ms))
                waiters.add(done)
            })
        },
        async send(bot, text) {
            const sent = await guard(() => client.sendMessage(bot, {message: String(text), parseMode: false}))
            return sent?.id ?? null
        },
        /** Inline search (@bot query) -> plain results with the text and links they would send. */
        async inlineQuery(bot, query) {
            const res = await guard(() => client.invoke(new Api.messages.GetInlineBotResults({bot, peer: bot, query: String(query), offset: ''})))
            queryIds.set(String(res?.queryId), res?.queryId)
            if (queryIds.size > 200) queryIds.delete(queryIds.keys().next().value)
            return (res?.results || []).map((r) => {
                const sm = r.sendMessage || {}
                const text = String(sm.message || '')
                const links = []
                for (const row of sm.replyMarkup?.rows || []) for (const b of row.buttons || []) {
                    const u = b?.type?.url ?? b?.url
                    if (u) links.push(String(u))
                }
                for (const e of sm.entities || []) if (e?.url) links.push(String(e.url))
                for (const m of text.matchAll(/(?:https?:\/\/|tg:\/\/)[^\s<>"']+/gi)) links.push(m[0])
                return {id: r.id, queryId: String(res.queryId), title: r.title || '', description: r.description || '', text, links}
            })
        },
        async sendInlineResult(bot, result) {
            const {helpers} = await import('teleproto')
            await guard(() => client.invoke(new Api.messages.SendInlineBotResult({
                peer: bot,
                queryId: queryIds.get(String(result.queryId)),
                id: result.id,
                randomId: helpers.generateRandomLong(),
            })))
            const [last] = await client.getMessages(bot, {limit: 1})
            return last?.out ? last.id : null
        },
        async press(bot, snapshot, button) {
            if (button.kind === 'text') { await this.send(bot, button.text); return null }
            if (button.kind !== 'callback') return null
            try {
                const answer = await guard(() => client.invoke(new Api.messages.GetBotCallbackAnswer({
                    peer: bot,
                    msgId: snapshot.id,
                    data: Buffer.from(button.data, 'base64'),
                })))
                return {message: answer?.message || null, url: answer?.url || null, alert: Boolean(answer?.alert)}
            } catch (error) {
                // Bots that answer slowly still edit the message; the engine waits for that.
                if (/BOT_RESPONSE_TIMEOUT|Timeout|TimedOut/i.test(String(error?.errorMessage || error?.message || classOf(error)))) return null
                throw error
            }
        },
        async join(target) {
            try {
                if (target.inviteHash) await guard(() => client.invoke(new Api.messages.ImportChatInvite({hash: target.inviteHash})))
                else await guard(() => client.invoke(new Api.channels.JoinChannel({channel: target.username})))
            } catch (error) {
                if (/USER_ALREADY_PARTICIPANT|INVITE_REQUEST_SENT/.test(String(error?.errorMessage || error?.message))) return
                throw error
            }
        },
        /** The live message (fresh file reference) or null if it is gone. */
        async getMessage(bot, msgId) {
            const [m] = await guard(() => client.getMessages(bot, {ids: [Number(msgId)]}))
            if (!m || classOf(m) !== 'Message') return null
            rawCache.set(`${bot}:${m.id}`, m)
            return {raw: m, snapshot: snapshotFromMessage(m)}
        },
        /** Async iterator of file bytes from `offset`, `limit` bytes long (undefined = to the end). */
        download(raw, {offset = 0, limit, signal} = {}) {
            return client.iterDownload(raw, {offset, limit, requestSize: 512 * 1024, signal})
        },
        async ping() {
            await guard(() => client.getMe())
            return true
        },
        async close() {
            try { await client.disconnect() } catch { /* ignore */ }
        },
    }
}

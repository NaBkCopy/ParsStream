// Serialization and pacing for the Telegram account.
//
// - One conversation per bot at a time: a bot's chat has one state (the last keyboard), so two
//   searches in the same chat would press each other's buttons.
// - One action at a time for the whole account, at least `gapMs` apart (+ a little jitter), so
//   the account looks like a person tapping and stays clear of FLOOD_WAIT limits.
// - A FLOOD_WAIT from Telegram pauses every action until it has passed.

export function createKeyedQueue() {
    const tails = new Map()
    return {
        run(key, fn) {
            const prev = tails.get(key) || Promise.resolve()
            const job = prev.catch(() => {}).then(fn)
            const tail = job.catch(() => {})
            tails.set(key, tail)
            tail.then(() => { if (tails.get(key) === tail) tails.delete(key) })
            return job
        },
        busy(key) { return tails.has(key) },
    }
}

export function createPacer({gapMs = 1500, jitterMs = 400, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms))} = {}) {
    let nextAt = 0
    let pausedUntil = 0
    let chain = Promise.resolve()
    return {
        /** Resolves when the next action may go out. */
        pace() {
            const turn = chain.then(async () => {
                const wait = Math.max(nextAt, pausedUntil) - now()
                if (wait > 0) await sleep(wait)
                nextAt = now() + gapMs + Math.floor(Math.random() * jitterMs)
            })
            chain = turn.catch(() => {})
            return turn
        },
        /** Telegram said FLOOD_WAIT_X: hold everything for X seconds. */
        floodWait(seconds) {
            pausedUntil = Math.max(pausedUntil, now() + seconds * 1000 + 500)
        },
        pausedFor() { return Math.max(0, pausedUntil - now()) },
    }
}

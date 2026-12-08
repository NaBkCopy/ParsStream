#!/usr/bin/env node
// Debug CLI for the Telegram indexer: runs one live conversation and logs every step.
//
//   npm run tg:test-bot -- "Breaking Bad" S02E05
//   npm run tg:test-bot -- "Inception" --year 2010
//   npm run tg:test-bot -- "Show" S01E03 --bot mybot --dump test/fixtures/telegram/mybot-run.json
//
// Options:
//   --bot <name>     recipe name (default: every recipe)
//   --year <yyyy>    year hint for picking the title
//   --imdb <tt...>   IMDb id (used by recipes with "imdbStart", like the addon does)
//   --dump <file>    save every bot message seen, for offline tests
//   --from <bot:code> resume from a hand-off code instead of searching
// Reads TG_API_ID, TG_API_HASH, TG_SESSION and the recipes like the server (env or .env file).
// Nothing is written to the stream cache.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

import {runFlow, summarize} from '../src/telegram/engine.js'
import {loadRecipes} from '../src/telegram/recipe.js'
import {createPacer} from '../src/telegram/queue.js'
import {createTelegramTransport} from '../src/telegram/transport.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args.splice(i, 2)[1] : null }
const botName = opt('bot')
const year = Number(opt('year')) || null
const imdbId = opt('imdb')
const dumpFile = opt('dump')
const from = opt('from')
const [title, sxe] = args
if (!title) {
    console.log('usage: npm run tg:test-bot -- "Title" [S02E05] [--year 2020] [--imdb tt1234567] [--bot name] [--dump file.json] [--from bot:code]')
    process.exit(1)
}
const m = String(sxe || '').match(/^S(\d+)E(\d+)$/i)
const query = {type: m ? 'series' : 'movie', title, year, imdbId, season: m ? Number(m[1]) : null, episode: m ? Number(m[2]) : null}

const env = {...process.env}
const recipes = loadRecipes({
    env,
    log: (l, msg, meta) => console.error(l, msg, meta || ''),
    readFile: (file) => {
        const p = path.isAbsolute(file) ? file : path.join(root, file)
        return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''
    },
}).filter((r) => !botName || r.name === botName)
if (!recipes.length) {
    console.error('No recipe found. Add one to telegram/recipes.json (see telegram/recipes.example.json) or set TG_RECIPES.')
    process.exit(1)
}

const pacer = createPacer({gapMs: Number(env.TG_ACTION_GAP_MS) || 1500})
const transport = await createTelegramTransport({
    apiId: env.TG_API_ID,
    apiHash: env.TG_API_HASH,
    session: env.TG_SESSION,
    log: (l, msg, meta) => console.log(`[${l}] ${msg}`, meta ? JSON.stringify(meta) : ''),
    onFloodWait: (s) => { console.log(`[flood] Telegram asks to wait ${s}s`); pacer.floodWait(s) },
})

// Record every snapshot the engine reads, for --dump.
const seen = []
const recording = {
    ...transport,
    async recent(bot, limit) {
        const list = await transport.recent(bot, limit)
        for (const s of list) {
            const key = `${bot}:${s.id}:${s.editDate}:${s.text.length}`
            if (!seen.some((x) => x.key === key)) seen.push({key, bot, at: new Date().toISOString(), snapshot: s})
        }
        return list
    },
    press: transport.press.bind(transport),
}

const t0 = Date.now()
const stamp = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`
for (const recipe of recipes) {
    console.log(`\n=== ${recipe.name} (@${recipe.bot}) — ${title}${m ? ` S${m[1]}E${m[2]}` : ''} ===`)
    const startFrom = from ? {bot: from.split(':')[0], code: from.split(':').slice(1).join(':')} : null
    try {
        const outcome = await runFlow({
            transport: recording,
            recipe,
            query,
            startFrom,
            pace: () => pacer.pace(),
            log: (event, data) => {
                if (event === 'step') {
                    console.log(`\n${stamp()} step ${data.step} @${data.bot}`)
                    if (data.message) {
                        console.log(`  text: ${JSON.stringify(data.message.text)}`)
                        for (const row of data.message.buttons || []) console.log(`  [ ${row.join(' | ')} ]`)
                        if (data.message.media) console.log(`  file: ${data.message.media}`)
                        if (data.message.links) console.log(`  links: ${data.message.links.join(' ')}`)
                    }
                    console.log(`  -> ${data.decision}`)
                } else {
                    console.log(`${stamp()} ${event} ${JSON.stringify(data)}`)
                }
            },
        })
        console.log(`\n${stamp()} RESULT ${outcome.status}${outcome.reason ? `: ${outcome.reason}` : ''}`)
        if (outcome.result) console.log(JSON.stringify(outcome.result, null, 2))
    } catch (error) {
        console.log(`\n${stamp()} FAILED ${error?.code || ''} ${error?.message || error}`)
        const last = seen.at(-1)
        if (last) console.log('last message:', JSON.stringify(summarize(last.snapshot)))
    }
}

if (dumpFile) {
    fs.mkdirSync(path.dirname(path.resolve(dumpFile)), {recursive: true})
    fs.writeFileSync(dumpFile, JSON.stringify({query, recipes: recipes.map((r) => r.name), messages: seen.map(({key, ...rest}) => rest)}, null, 2))
    console.log(`\nSaved ${seen.length} bot messages to ${dumpFile}`)
}
await transport.close()
process.exit(0)

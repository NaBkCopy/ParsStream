#!/usr/bin/env node
// Non-interactive Telegram login from a fill-in text file (see "telegram login/fill-me.txt").
//
//   node scripts/tg-login-file.js "../telegram login/fill-me.txt"
//
// Reads API_ID, API_HASH, PHONE, PASSWORD_2FA and TEST_BOT from the file, asks Telegram for a
// login code, then waits (up to 3 minutes) for the person to write LOGIN_CODE into the same file.
// On success it writes session.txt next to the file, updates ParsStream/.env with the TG_*
// lines, creates telegram/recipes.json for TEST_BOT if there is none, and clears the code and
// password lines in the file.
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const file = path.resolve(process.argv[2] || path.join(root, '..', 'telegram login', 'fill-me.txt'))
const read = () => {
    const out = {}
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const m = line.match(/^([A-Z_0-9]+)=(.*)$/)
        if (m) out[m[1]] = m[2].trim()
    }
    return out
}
const clearLines = (keys) => {
    const text = fs.readFileSync(file, 'utf8').split(/(\r?\n)/).map((part) => {
        const m = part.match(/^([A-Z_0-9]+)=/)
        return m && keys.includes(m[1]) ? `${m[1]}=` : part
    }).join('')
    fs.writeFileSync(file, text)
}

const v = read()
const missing = ['API_ID', 'API_HASH', 'PHONE'].filter((k) => !v[k])
if (missing.length) {
    console.error(`Missing in ${file}: ${missing.join(', ')}`)
    process.exit(2)
}
if (v.LOGIN_CODE) clearLines(['LOGIN_CODE']) // an old code is useless; wait for a fresh one

const {TelegramClient} = await import('teleproto')
const {StringSession} = await import('teleproto/sessions')
const client = new TelegramClient(new StringSession(''), Number(v.API_ID), v.API_HASH, {connectionRetries: 5, deviceModel: 'parsstream', appVersion: '1.0'})
client.setLogLevel?.('error')

const waitForCode = async () => {
    console.log('CODE_REQUESTED: write the code from the Telegram app into LOGIN_CODE= and save the file')
    const end = Date.now() + 180_000
    while (Date.now() < end) {
        await new Promise((r) => setTimeout(r, 2000))
        const code = (read().LOGIN_CODE || '').replace(/\D/g, '')
        if (code.length >= 5) return code
    }
    throw new Error('no LOGIN_CODE written within 3 minutes')
}

let failures = 0
try {
    await client.start({
        phoneNumber: async () => v.PHONE,
        phoneCode: waitForCode,
        password: async () => v.PASSWORD_2FA || '',
        onError: async (error) => {
            console.error(`login error: ${error?.errorMessage || error?.message || error}`)
            if (/PHONE_CODE_INVALID/.test(String(error?.errorMessage || error?.message))) clearLines(['LOGIN_CODE'])
            return ++failures >= 3 // stop after 3 errors
        },
    })
} catch (error) {
    console.error(`LOGIN_FAILED: ${error?.message || error}`)
    clearLines(['LOGIN_CODE'])
    process.exit(1)
}

const me = await client.getMe()
const session = client.session.save()
fs.writeFileSync(path.join(path.dirname(file), 'session.txt'), `TG_API_ID=${v.API_ID}\nTG_API_HASH=${v.API_HASH}\nTG_SESSION=${session}\n`)

// ParsStream/.env (gitignored): replace TG_ login lines, keep everything else.
const envPath = path.join(root, '.env')
const old = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8').split(/\r?\n/).filter((l) => !/^TG_(API_ID|API_HASH|SESSION)=/.test(l)) : []
while (old.length && old.at(-1) === '') old.pop()
fs.writeFileSync(envPath, [...old, `TG_API_ID=${v.API_ID}`, `TG_API_HASH=${v.API_HASH}`, `TG_SESSION=${session}`, ''].join('\n'))

const bot = String(v.TEST_BOT || '').trim().replace(/^@/, '').replace(/^https?:\/\/t\.me\//i, '')
const recipesPath = path.join(root, 'telegram', 'recipes.json')
if (bot && !fs.existsSync(recipesPath)) {
    fs.writeFileSync(recipesPath, `${JSON.stringify([{name: 'testbot', label: bot, bot: `@${bot}`}], null, 2)}\n`)
}
clearLines(['LOGIN_CODE', 'PASSWORD_2FA'])
console.log(`LOGIN_OK as ${me?.username ? '@' + me.username : me?.firstName || me?.id}`)
await client.disconnect()
process.exit(0)

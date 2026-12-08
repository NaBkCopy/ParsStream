#!/usr/bin/env node
// One-time Telegram login for the indexer. Prints a session string for TG_SESSION.
//
//   npm run tg:login
//
// It asks for the API id/hash (from https://my.telegram.org > API development tools) unless
// TG_API_ID / TG_API_HASH are already set, then the phone number, the login code Telegram
// sends to your other devices, and the 2FA password if the account has one.
// Use a spare account: it chats with download bots and joins their channels.
// The session string is a full login to that account. Keep it secret (server env file only).
import {createInterface} from 'node:readline/promises'
import {stdin as input, stdout as output} from 'node:process'

const rl = createInterface({input, output})
const ask = async (q, fallback = '') => (fallback ? fallback : (await rl.question(q)).trim())

const apiId = Number(await ask('API id (my.telegram.org): ', process.env.TG_API_ID || ''))
const apiHash = await ask('API hash: ', process.env.TG_API_HASH || '')
if (!apiId || !apiHash) {
    console.error('API id and hash are required.')
    process.exit(1)
}

const {TelegramClient} = await import('teleproto')
const {StringSession} = await import('teleproto/sessions')
const client = new TelegramClient(new StringSession(''), apiId, apiHash, {connectionRetries: 5})
client.setLogLevel?.('error')

await client.start({
    phoneNumber: () => rl.question('Phone number (with country code, e.g. +46...): '),
    phoneCode: (_, info) => rl.question(`Login code${info?.type ? ` (${info.type})` : ''}: `),
    password: () => rl.question('2FA password (empty if none): '),
    emailAddress: () => rl.question('Login email: '),
    emailVerification: () => rl.question('Email code: '),
    onError: (error) => console.error(String(error?.message || error)),
})

const me = await client.getMe()
const session = client.session.save()
console.log(`\nLogged in as ${me?.username ? '@' + me.username : me?.firstName || me?.id}.`)
console.log('\nPut these lines in the server settings (/etc/parsstream.env on the Oracle server):\n')
console.log(`TG_API_ID=${apiId}`)
console.log(`TG_API_HASH=${apiHash}`)
console.log(`TG_SESSION=${session}`)
console.log('\nKeep TG_SESSION secret: anyone with it is logged in to this Telegram account.')
await client.disconnect()
rl.close()
process.exit(0)

// Fails when a tracked file looks like it holds a key, token, cookie or Telegram session.
// Runs in CI and in `npm run check`. Usage: node scripts/secret-scan.js [files...]
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'

const RULES = [
    ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
    ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/],
    ['JWT / bearer token', /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/],
    ['Telegram string session', /\b1[A-Za-z0-9_-]{2}[A-Za-z0-9+/=_-]{300,}/],
    ['Telegram bot token', /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/],
    ['Cloudflare API token', /\b(?:CF|CLOUDFLARE)_API_TOKEN\s*=\s*[A-Za-z0-9_-]{30,}/],
    ['filled secret setting', /^\s*(?:TMDB_API_KEY|MOBOMOVIES_TOKEN|TG_API_HASH|TG_SESSION|TG_API_ID|DIGIMOVIE_COOKIE|AVAMOVIE_COOKIE|RELAY_KEY|F2MEDIA_RELAY_KEY|TG_ADMIN_KEY|ADMIN_PASSWORD)[ \t]*=[ \t]*\S{6,}/m],
    ['TMDB key in a URL', /api_key=[0-9a-f]{32}\b/],
]
const SKIP = /(^|\/)(node_modules|test\/fixtures\/media)\/|\.(png|ico|jpg|jpeg|webp|mp4|mkv|woff2?)$|\.svg$|persianhive-index\.js$|package-lock\.json$/

const files = process.argv.length > 2
    ? process.argv.slice(2)
    : execFileSync('git', ['ls-files', '-co', '--exclude-standard'], {encoding: 'utf8'}).split('\n').filter(Boolean)

const found = []
for (const file of files) {
    if (SKIP.test(file) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) continue
    const text = fs.readFileSync(file, 'utf8')
    for (const [name, re] of RULES) {
        const m = text.match(re)
        if (m) found.push(`${file}: ${name} (line ${text.slice(0, m.index).split('\n').length})`)
    }
}
if (found.length) {
    console.error('Possible secrets found. Move them to .env or the platform secret store:\n  ' + found.join('\n  '))
    process.exit(1)
}
console.log(`secret scan: ${files.length} files clean`)

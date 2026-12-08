// Tiny page relay for F2Media.
//
// F2Media's sites answer every request from a Cloudflare Worker with 400, but they
// serve normal servers abroad. Deploy this repo on Vercel and set the Worker's
// F2MEDIA_RELAY_URL to https://<project>.vercel.app/api/f2relay: the Worker then
// reads F2Media pages through here. Only F2Media hosts (plus CartoonFlix and PersianHive) are allowed, so this can't be
// used as an open proxy. Optional RELAY_KEY env: then callers must send ?key=.
// Video files are NOT relayed; players fetch them directly from F2Media's CDN.
import {isRelayHost} from '../core/hosts.js'

const allowedHost = (host) => isRelayHost(host)

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export default async function handler(req, res) {
    const query = new URL(req.url, 'http://relay.local').searchParams
    const key = String(process.env.RELAY_KEY || '')
    if (key && query.get('key') !== key) {
        res.statusCode = 403
        return res.end('forbidden')
    }
    let target
    try {
        target = new URL(query.get('url') || '')
    } catch {
        res.statusCode = 400
        return res.end('missing url')
    }
    if (target.protocol !== 'https:' || !allowedHost(target.hostname.toLowerCase())) {
        res.statusCode = 403
        return res.end('host not allowed')
    }
    try {
        const upstream = await fetch(target, {
            headers: {
                'User-Agent': BROWSER_UA,
                Accept: req.headers.accept || 'text/html,application/json;q=0.9,*/*;q=0.8',
                'Accept-Language': 'fa-IR,fa;q=0.9,en;q=0.8',
            },
            redirect: 'follow',
            signal: AbortSignal.timeout(20_000),
        })
        const body = Buffer.from(await upstream.arrayBuffer())
        res.statusCode = upstream.status
        res.setHeader('Content-Type', upstream.headers.get('content-type') || 'text/html; charset=utf-8')
        res.setHeader('X-Relay-Final-Url', upstream.url)
        res.setHeader('Cache-Control', 'public, s-maxage=600')
        return res.end(body)
    } catch (error) {
        res.statusCode = 502
        return res.end(`relay failed: ${error?.message || error}`)
    }
}

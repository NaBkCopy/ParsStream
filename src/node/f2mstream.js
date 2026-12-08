// Film2Movie video relay.
//
// Film2Movie's download hosts (cdn.ftk.pw -> dlNN.ftk.pw) serve Persian dubs abroad, but the
// *.ftk.pw certificate has expired, so players refuse them. This function fetches ONLY those
// hosts with certificate checking turned off (for that one request, nothing else) and streams
// the bytes through with Range support. Any other host is refused, so it is not an open proxy.
// Optional RELAY_KEY env: then callers must send ?key=.
import https from 'node:https'
import http from 'node:http'

const FTK = /^(cdn|dl\d*)\.ftk\.pw$/i
const MAX_REDIRECTS = 4
const PASS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// Certificate checks are off only for this agent, which is used only for FTK hosts.
const insecureFtkAgent = new https.Agent({rejectUnauthorized: false, keepAlive: true})

export const isFtkStreamHost = (host) => FTK.test(String(host || ''))

function open(url, method, range, hops = 0) {
    return new Promise((resolve, reject) => {
        let target
        try { target = new URL(url) } catch { return reject(new Error('bad url')) }
        if (!isFtkStreamHost(target.hostname)) return reject(Object.assign(new Error('host not allowed'), {status: 403}))
        const lib = target.protocol === 'http:' ? http : https
        const headers = {'User-Agent': UA, Accept: '*/*'}
        if (range) headers.Range = range
        const req = lib.request(target, {method, headers, agent: target.protocol === 'https:' ? insecureFtkAgent : undefined, timeout: 20_000}, (up) => {
            if ([301, 302, 303, 307, 308].includes(up.statusCode) && up.headers.location) {
                up.resume()
                if (hops >= MAX_REDIRECTS) return reject(new Error('too many redirects'))
                return resolve(open(new URL(up.headers.location, target).toString(), method, range, hops + 1))
            }
            resolve(up)
        })
        req.on('timeout', () => req.destroy(new Error('upstream timeout')))
        req.on('error', reject)
        req.end()
    })
}

export default async function handler(req, res) {
    const query = new URL(req.url, 'http://relay.local').searchParams
    const key = String(process.env.RELAY_KEY || '')
    if (key && query.get('key') !== key) {
        res.statusCode = 403
        return res.end('forbidden')
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
        res.statusCode = 405
        return res.end('method not allowed')
    }
    let target
    try { target = new URL(query.get('u') || '') } catch {
        res.statusCode = 400
        return res.end('missing u')
    }
    if (!isFtkStreamHost(target.hostname)) {
        res.statusCode = 403
        return res.end('host not allowed')
    }
    try {
        const up = await open(target.toString(), req.method, req.headers.range)
        res.statusCode = up.statusCode
        for (const h of PASS) if (up.headers[h]) res.setHeader(h, up.headers[h])
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Cache-Control', 'no-store')
        if (req.method === 'HEAD') { up.resume(); return res.end() }
        req.on('close', () => up.destroy())
        up.pipe(res)
    } catch (error) {
        res.statusCode = error?.status || 502
        res.end(`relay failed: ${error?.message || error}`)
    }
}

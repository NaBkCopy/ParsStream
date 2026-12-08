// Vercel entry: every path is rewritten here (see vercel.json). Vercel's Node runtime calls
// these Web-standard handlers with a Request and sends back the Response.
import {createAddon} from '../src/core/addon.js'

const addon = createAddon({env: Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === 'string'))})

// The rewrite keeps the original path in the request URL.
const handle = (request) => addon.handle(request)
export const GET = handle
export const HEAD = handle
export const OPTIONS = handle

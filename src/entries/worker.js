// Cloudflare Workers entry. Settings come from wrangler vars and secrets.
import {createAddon} from '../core/addon.js'

let addon = null
let builtFor = null

export default {
    async fetch(request, env) {
        // The env object is stable per deployment; build once per isolate.
        if (!addon || builtFor !== env) {
            const plain = Object.fromEntries(Object.entries(env || {}).filter(([, v]) => typeof v === 'string'))
            addon = createAddon({env: plain})
            builtFor = env
        }
        return addon.handle(request)
    },
}

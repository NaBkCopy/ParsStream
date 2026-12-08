// Writes site/sources.json from the source list, for the website when no server is reachable.
// Run after adding or renaming a source: npm run sources
import fs from 'node:fs'
import {PROVIDERS, describeSources} from '../src/providers/index.js'

const out = new URL('../site/sources.json', import.meta.url)
// Ticked by default on the website when it can't ask a server (same as .env.example).
const DEFAULT_ON = ['cartoonflix', 'persianhive', 'namakade', 'farsiplex', 'f2media', 'aslmoviez', 'serialblog']
const data = {sources: describeSources(PROVIDERS).map((s) => ({...s, serverDefault: DEFAULT_ON.includes(s.id)}))}
fs.writeFileSync(out, JSON.stringify(data, null, 2) + '\n')
console.log(`wrote ${data.sources.length} sources to site/sources.json`)

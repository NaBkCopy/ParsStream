# Telegram indexer (Persian dub from Telegram download bots)

The server (`src/node/server.js`, the Oracle/VPS/Docker runtime) can find Persian-dubbed episodes and movies
through Telegram download bots. A normal Telegram **user account** (not a bot token) chats with
the source bot the way a person would:

1. sends the title (or a `/start CODE`),
2. reads the inline keyboard and presses title → season → episode (turning pages with
   "بعدی"/"Next" when needed) → quality → **Dub** (دوبله / Dubbed),
3. follows the hand-off button (`t.me/OtherBot?start=CODE`) to the file bot, joins a required
   channel if asked, presses one more "دریافت" button if there is one,
4. takes the video file (or the direct link) it gets back.

It **never presses Sub** (زیرنویس). If a title has no dub, it returns no stream.

Streams appear first in the list, labelled `✈️ Telegram`. They play through this server:
`/tg/v/<id>/<file>` streams the Telegram file with seeking (Range), or redirects to the
bot's direct link. Files that bots auto-delete and links that expire are fetched again from the
saved start code, so a cached stream keeps working.

Only the single-server runtime runs it (it needs a long-lived Telegram connection). The
Cloudflare Worker and Vercel setups ignore it.

## 1. One-time login

Use a **spare Telegram account**: it talks to download bots and joins their channels.

1. Get an API id and hash at <https://my.telegram.org> → *API development tools*.
2. On any computer with the project and Node 24: `npm install`, then `npm run tg:login`.
   It asks for the API id/hash, the phone number, the code Telegram sends to the account's
   other devices, and the 2FA password if there is one.
3. It prints three lines. Put them in the server settings (`/etc/parsstream.env` on Oracle):

```
TG_API_ID=<api id>
TG_API_HASH=<api hash>
TG_SESSION=<long session text>
```

`TG_SESSION` is a full login to that account. Keep it only in the server env file, never in git
or chat. Run `npm run tg:login` twice if you also want to test from your own PC: one session for
the server, one for local testing. Two processes should not share one session string.

## 2. Add the bot (a "recipe")

Each source bot is described by a recipe in `telegram/recipes.json` (a JSON array; start from
`telegram/recipes.example.json`). Only `name` and `bot` are required:

```json
[{"name": "mybot", "label": "MyBot", "bot": "@MyDownloadBot"}]
```

Optional fields, all with defaults that fit most Persian bots (see `telegram/recipe.js`):

| field | default | what it does |
| --- | --- | --- |
| `types` | `["movie","series"]` | what to ask this bot for |
| `search` / `searchSeries` | `"{title}"` | first message; `{title} {year} {season} {episode} {s} {e} {sxe}` |
| `startFirst` | `false` | send `/start` before searching |
| `numberButtons` | `"auto"` | what bare-number keyboards mean: `season`, `episode` or `auto` |
| `qualityOrder` | `[1080,720,2160,...]` | which quality to press |
| `linkPattern` | video file extensions | which http links count as the final link |
| `requireDub` | `true` | refuse anything not confirmed as Persian dub |
| `patterns` | built in | extra regexes for `dub`, `sub`, `next`, `get`, `join`, `joined`, `notFound`, `wait`, `title` |
| `timeouts` | `{"stepMs":20000,"flowMs":90000}` | per reply / whole conversation |
| `health.command` | `"/start"` | what the health check sends |

Recipes can also be given inline with `TG_RECIPES='[...]'`, or from another file with
`TG_RECIPES_FILE=/path/recipes.json`.

## 3. Try it live (debug CLI)

```
npm run tg:test-bot -- "Breaking Bad" S02E05
npm run tg:test-bot -- "Inception" --year 2010
npm run tg:test-bot -- "Show" S01E03 --bot mybot --dump test/fixtures/telegram/mybot-run.json
```

It prints every bot message (text, buttons, file) and the action taken, with timings, and the
final result. `--dump` saves the bot's messages so they can become offline tests. It reads the
same `TG_*` settings (from `.env` or the environment) and does not touch the stream cache.
On the server, stop the service first (`sudo systemctl stop parsstream`) or use a second session.

## 4. Settings

| variable | default | |
| --- | --- | --- |
| `TG_API_ID`, `TG_API_HASH`, `TG_SESSION` | — | login (step 1). Without them the indexer is off. |
| `TG_ENABLED` | on | `0` turns it off without removing the login |
| `TG_RECIPES_FILE` / `TG_RECIPES` | `telegram/recipes.json` | bot recipes |
| `TG_DB_PATH` | `./data/telegram-index.json` | cache file. On Oracle use `/var/lib/parsstream/telegram-index.json` |
| `TG_STREAM_WAIT_MS` | `14000` | how long a stream request waits for a new lookup. Longer lookups keep running and show up the next time the episode is opened. |
| `TG_ACTION_GAP_MS` | `1500` | minimum time between two actions of the account (flood protection) |
| `TG_STEP_TIMEOUT_MS`, `TG_FLOW_TIMEOUT_MS` | `20000`, `90000` | defaults for all recipes |
| `TG_QUALITY_ORDER` | `1080,720,2160,1440,576,480,360` | default quality preference |
| `TG_URL_TTL_MIN` | `180` | after this, a direct link is fetched again from the start code |
| `TG_HEALTH_INTERVAL_MIN` | `60` | health check interval, `0` = off |
| `TG_ADMIN_KEY` | `ADMIN_PASSWORD` | key for the detailed health page |
| `TG_LINK_SECRET` | random, saved in the cache file | signs the `/tg/v/` ids |
| `TG_DEBUG` | off | `1` logs every step of every lookup |
| `LINK_CHECK` | on | `0` turns off the dead-link filter (each non-Telegram link gets a 1-byte request, 3 s max; links answering 404/5xx, a 401/403/429/503 HTML error page, a web page or error message, a file under 512 KB, a missing host or refused connection, or an HLS playlist whose media is gone are hidden; timeouts, resets and bare 401/403/429/503 are kept) |
| `LINK_CHECK_TIMEOUT_MS` | `3000` | how long a link may take to answer |

## How it behaves

- **Cache**: found streams are kept 30 days (start code + message id, not just the link);
  "no dub" / "not found" for 12 hours; a failed lookup is not retried for 15 minutes.
- **One conversation per bot** at a time, and all actions of the account at least
  `TG_ACTION_GAP_MS` apart. A `FLOOD_WAIT` from Telegram pauses everything until it passes.
- **One retry**, then the lookup returns nothing instead of hanging.
- **Health**: `GET /tg/health` → `{"ok":true}`. With `?key=TG_ADMIN_KEY` it shows the account,
  each bot, cache size and flood pauses; add `&run=1` to check right now.
- Logs: `journalctl -u parsstream -f | grep telegram`.

## Tests

`npm test` runs `test/telegram.test.js` offline: label parsing (Persian digits and ordinals,
SxE, ranges, quality, dub vs sub, start and channel links), decisions on saved bot replies in
`test/fixtures/telegram/samples.json`, and full conversations against a mock search bot + file
bot (`test-support/mock-telegram.js`) including paging, channel join, retries, timeouts,
caching, refreshing a deleted file and the Range relay.

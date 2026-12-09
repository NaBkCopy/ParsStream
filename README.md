<p align="center"><img src="brand/logo-with-name.png" alt="ParsStream" width="360"></p>

# ParsStream

A Stremio and Nuvio addon for **Persian-dubbed** movies, series and anime.
It looks a title up on several Iranian sources at once and lists the dubbed files first.

**[فارسی](#فارسی)** · **Website and config builder:** https://nabkcopy.github.io/ParsStream

## Install

- **Quick:** add `https://<server>/manifest.json` in Stremio or Nuvio.
- **Personal:** open the website's config builder, pick your sources, paste your own VIP logins
  (for example a MoboMovies token) and install the link it makes. The link is made in your
  browser; nothing is stored on any server.

## Sources

| Source | Kind | Notes |
| --- | --- | --- |
| MoboMovies | VIP | API only, 1080p MKV with Persian dub and Persian subtitles, direct links |
| Film2Movie | free | large Persian-dub library |
| CartoonFlix | free | dubbed cartoons, animation and anime, with catalogs |
| PersianHive | free | Iranian series and films, with catalogs |
| Namakade | free | Iranian and dubbed titles, matched by file name |
| Telegram | self-host | Persian-dub files through Telegram bots (see [docs/TELEGRAM.md](docs/TELEGRAM.md)) |

### Catalogs and title pages

Sources with their own lists (Namakade, PersianHive, FarsiPlex, CartoonFlix, F2Media Turkish) are
gathered into four rows: **Iranian Series**, **Iranian Movies**, **Dubbed Series & Cartoons** and
**Dubbed Movies & Animation**. Each item is matched to its IMDb/TMDB title, so tapping it opens the
normal title page, where every source adds its streams; the same title from several sources shows
once. Items with no IMDb/TMDB entry keep their own page.

The matching runs once a day on GitHub (workflow *Id list*, `scripts/build-id-map.js`) and is
published as `site/id-map.json`; servers only look it up. Add the repository secret
`TMDB_API_KEY` for Persian-title matching. Items without a match are listed in
[id-map/report.md](id-map/report.md); pin one by hand in
[id-map/overrides.json](id-map/overrides.json).

## Self-hosting

| Option | Cost | Good for |
| --- | --- | --- |
| Oracle Cloud free tier (Docker or `deploy/oracle`) | free | **best overall:** every feature, incl. Telegram, link check and subtitle matching |
| Any VPS with Docker | ~3–5 €/month | same as Oracle, easiest to keep running |
| Cloudflare Workers | free | fast and zero-maintenance, no Telegram or link check |
| Vercel | free | like Workers; also hosts the page relay (`/api/f2relay`) |

The full guide (English and Persian) is on the website. In short:

```bash
cp .env.example .env      # fill in what you use; never commit .env
docker compose up -d      # or: npm ci && npm start
```

Cloudflare: `npx wrangler deploy` (secrets with `npx wrangler secret put NAME`).
Oracle/Ubuntu: `DOMAIN=your.name bash deploy/oracle/setup.sh`.

## Development

```bash
npm ci
npm test          # unit tests, no network
npm run check     # secret scan + syntax checks
```

Code layout: `src/core` (addon, lookup, config link, cache, rate limit), `src/providers` (one
file per source, listed in `src/providers/index.js`), `src/relay` (video and page relays),
`src/node` (server-only parts), `src/telegram` (Telegram indexer), `site` (website).

Keys, tokens, cookies and Telegram sessions belong in `.env` or the platform's secret store.
CI runs a secret scan on every push.

## License

MIT © NaBkCopy. See [LICENSE](LICENSE).

---

<div dir="rtl">

## فارسی

**پارس‌استریم** افزونه‌ای برای Stremio و Nuvio است که فیلم، سریال و انیمه با **دوبله فارسی** را از چند منبع ایرانی پیدا می‌کند و فایل‌های دوبله را اول نشان می‌دهد.

- **نصب سریع:** آدرس `https://<سرور>/manifest.json` را در Stremio یا Nuvio اضافه کنید.
- **نصب شخصی:** در سایت، منابع را انتخاب کنید و اگر حساب VIP دارید (مثلاً توکن موبو مووی) آن را وارد کنید. لینک در مرورگر خودتان ساخته می‌شود و روی هیچ سروری ذخیره نمی‌شود.
- **راه‌اندازی روی سرور خودتان:** بهترین گزینه سرور رایگان Oracle است (همهٔ امکانات، از جمله تلگرام). Cloudflare Workers ساده‌ترین و رایگان است ولی تلگرام ندارد. راهنمای کامل در سایت است.

کلیدها، توکن‌ها و نشست تلگرام فقط در فایل `.env` یا بخش Secrets سرویس میزبان قرار می‌گیرند و هرگز در گیت‌هاب نیستند.

</div>

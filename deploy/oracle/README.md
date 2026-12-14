# Running ParsStream on one server (Oracle Cloud Ampere / any Ubuntu VPS)

`src/node/server.js` runs the same addon as the Cloudflare Worker, in one Node process, plus the
parts that need a server: the Telegram indexer, the dead-link filter, the file-info probe and the
relays (`/nk/`, `/hp/`, `/api/f2relay`, `/api/f2mstream`, `/api/headread`).

It listens on port 7100 and adds its own Caddy site file, so it can run next to another addon on
the same server.

1. Open TCP 22/80/443 in the cloud firewall (Oracle: subnet security list).
2. Point a DNS name (e.g. DuckDNS) at the server's public IP.
3. On the server: `DOMAIN=your.name bash setup.sh` (optional: `BRANCH=`, `PORT=`, `RELAY_URL=`)
4. Add `TMDB_API_KEY=...` to `/etc/parsstream.env`, then `sudo systemctl restart parsstream`.

Install link: `https://your.name/manifest.json`

- Logs: `journalctl -u parsstream -f`
- Updates: a timer pulls the branch in `/etc/parsstream-branch` every 10 minutes and restarts on changes.
- MoboMovies: a daily timer checks the sign-in and warns before VIP ends (`docs/MOBOMOVIES.md`).
- HTTPS: Caddy gets and renews the certificate by itself.
- Some Iranian sites throttle Oracle addresses; see the notes in `setup.sh` and `/etc/parsstream.env`.

## Telegram indexer (optional)

Finds Persian-dub streams through Telegram download bots. Full guide: `docs/TELEGRAM.md`.

1. On your PC: `npm install && npm run tg:login` (spare Telegram account). It prints `TG_API_ID`, `TG_API_HASH`, `TG_SESSION`.
2. Add them to `/etc/parsstream.env`. `TG_DB_PATH` is already set by `setup.sh`.
3. Add the bot to `telegram/recipes.json` (pushed to the branch), then `sudo systemctl restart parsstream`.
4. Check: `curl -s https://your.name/tg/health` and `journalctl -u parsstream -f | grep -i telegram`.

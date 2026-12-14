# MoboMovies source

Persian-dub movies and series from the MoboMovies app API. The server only asks the API which
files exist; Nuvio/Stremio plays the file straight from MoboMovies' download host, so no video
passes through the server.

## What it shows
- Only **1080p MKV** files of type **Dubbed** (Persian dub audio + Persian subtitles inside the MKV).
- Titles are matched by IMDb id, so there are no wrong matches by name.
- Streams are plain direct links without `notWebReady`, so Nuvio's player lists the file's own
  audio and subtitle tracks. Only links that need request headers (a Referer) carry that flag.
- Links are checked by the server's dead-link filter before they are listed.
- When a title has a working MoboMovies link, the Telegram results are left out. Telegram fills in
  when MoboMovies has nothing (or the account stops working).

## Settings (`/etc/parsstream.env` on the server, never in git)
| Setting | Meaning |
| --- | --- |
| `ENABLE_MOBOMOVIES=1` | Turn the source on |
| `MOBOMOVIES_TOKEN=...` | The app's sign-in token (`flutter.remember_token` in `%APPDATA%\co.mobomocies\mobopc\shared_preferences.json`). Several accounts: separate with commas; a refused one is skipped and the next is used |
| `MOBOMOVIES_EMAIL=...` / `MOBOMOVIES_PASSWORD=...` | Automatic sign-in (see below). Then no token needs copying |
| `MOBOMOVIES_SESSION_FILE` | Where the signed-in token is kept. Default: next to `TG_DB_PATH` (`/var/lib/parsstream/mobomovies-session.json`), mode 600 |
| `MOBOMOVIES_DEVICE_ID=...` | Optional, `flutter.stable_install_device_id` from the same file (same order as the tokens) |
| `MOBOMOVIES_RESOLUTIONS` | Default `1080p`: preferred resolutions. A title that has none of them (Frozen 2013 is dubbed in 720p/480p only) gets its best one instead |
| `MOBOMOVIES_FILE_TYPES` | Default `Dubbed`; `Dubbed,SoftSub` also lists subtitled-only files |
| `MOBOMOVIES_REPLACES_TELEGRAM` | Default on: when a MoboMovies link works, Telegram is not waited for. `0` lists Telegram results next to MoboMovies |
| `MOBOMOVIES_PROBE_WAIT_MS` | Default 5000: how long the first list waits for the audio/subtitle tracks of MoboMovies files |

## Automatic sign-in (no token copying)
Put the account's e-mail and password in `/etc/parsstream.env`:

```
MOBOMOVIES_EMAIL=you@example.com
MOBOMOVIES_PASSWORD=...
```

then `sudo systemctl restart parsstream`. The server signs in the same way the Windows app does
(`POST /user/auth/login`), keeps the token on disk, and signs in again by itself when the token is
refused (signed out on another device, expired). Any `MOBOMOVIES_TOKEN` values stay as backups
and are tried after it. Every 12 hours it also checks the account and logs whether VIP is active
and how many days are left:

```
journalctl -u parsstream | grep mobomovies
cd /opt/parsstream && sudo -u parsstream node --env-file=/etc/parsstream.env scripts/mobo-check.js
```

The e-mail sign-in only works for accounts that have a password. An account made with "Sign in with
Google" has none: set one in the app (Profile > change password) or keep using a token. The
sign-in does not renew VIP; when VIP ends, the files are refused until it is renewed.

## Daily VIP check (renewal reminder)
`parsstream-mobo-watch.timer` (installed by `setup.sh`) runs `scripts/mobo-watch.js` once a day. It
signs in again only if MoboMovies signed the saved token out, and warns when VIP has ended or ends
within `MOBOMOVIES_WARN_DAYS` days (default 3), so you can renew it in time. It never makes accounts.

| Setting | Meaning |
| --- | --- |
| `MOBOMOVIES_WARN_DAYS` | Default 3: warn this many days before VIP ends |
| `MOBOMOVIES_ALERT_BOT_TOKEN` / `MOBOMOVIES_ALERT_CHAT_ID` | Optional: also send the warning as a Telegram message (a bot from @BotFather and your chat id) |

```
journalctl -u parsstream-mobo-watch
cd /opt/parsstream && sudo -u parsstream node --env-file=/etc/parsstream.env scripts/mobo-watch.js
```

On a server set up before this timer existed, install it once:

```
sudo install -m 644 /opt/parsstream/deploy/oracle/parsstream-mobo-watch.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now parsstream-mobo-watch.timer
```

## Making the server's own account
`cd /opt/parsstream && sudo node scripts/mobo-signup.js you@example.com` makes one account with a
random password that is written only into `/etc/parsstream.env` (never printed). It prints
`SIGN-UP SUCCESSFUL` or `SIGN-UP FAILED` with MoboMovies' reason, then signs in once: on success the
API token is saved for the server, VIP is checked, and `parsstream` is restarted so MoboMovies shows
up in Nuvio. If the confirmation mail has not been clicked yet, click it and restart the service.
`scripts/mobo-status.js` shows whether the server is logged in at any time.

To switch accounts by hand: sign in to the MoboMovies app with the other account, copy the two values into
the settings file, then `sudo systemctl restart parsstream`.

The account needs an active VIP subscription; without it the file list is refused and the source
stays empty (Telegram takes over).

## Personal tokens (config link)
Each viewer can also bring their own token: on the website's config builder, tick MoboMovies
(marked VIP) and paste the token. It is put in that person's install link only, never stored on
the server, and used instead of the server's token. A server's own token is used for personal
links only when its owner sets `SHARE_SERVER_LOGINS=1`.

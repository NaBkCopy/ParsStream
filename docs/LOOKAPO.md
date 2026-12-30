# Lookapo source

Persian-dubbed movies and series from lookapo.com, played from Lookapo's own file hosts
(`s2.soledana.com`, `s4.soledana.com`). Nothing passes through this server.

## How it works

- Sign-in: `POST /api/app/account/signin` with the account's mobile number and password →
  `{token, user_id}`. Every later call sends `Token: <token>` and `Authorization: <user_id>`.
- The account allows **one active session**: signing in again elsewhere makes the old token
  answer `401`.
- On every stream request the provider first calls `GET /api/app/account/profile`:
  - `200` → still logged in, carry on;
  - `401` → sign in again and continue the same request.
  Concurrent requests share one sign-in. The token is kept in `LOOKAPO_SESSION_FILE` so a
  restart does not sign in again.
- Search: `GET /api/app/explore/search?q=<title>` (no IMDb id in the list); then
  `GET /api/app/titles/<id>` → `data.imdb` plus `links[]` (`quality`, `encode`, `sound`, `size`
  bytes, `is_dubbed`, `season_number`, `episode_number`, `download_link`). Series carry every
  episode in that one list. The title whose `imdb` matches the requested one wins.
- Rows: dubbed files of the wanted episode, preferred resolutions first (`LOOKAPO_RESOLUTIONS`,
  default `1080p,720p`), at most 6. The link is the file's direct signed URL and plays without
  any login.

## Settings (`/etc/parsstream.env`, never in git)

| Setting | Meaning |
| --- | --- |
| `ENABLE_LOOKAPO=1` | Turn the source on |
| `LOOKAPO_USER` | Account mobile number (`09xxxxxxxxx`) |
| `LOOKAPO_PASSWORD` | Account password |
| `LOOKAPO_RESOLUTIONS` | Default `1080p,720p` |
| `LOOKAPO_RELAY_URL` | Optional: Vercel relay endpoint (`.../api/relay`) for the API calls |
| `LOOKAPO_RELAY_KEY` | Key of that relay |
| `LOOKAPO_SESSION_FILE` | Default `<data dir>/lookapo-session.json` |
| `LOOKAPO_BASEURL` | Default `https://www.lookapo.com` |

## Note on the relay

From an Oracle/cloud IP the site's API stalls after the first ~150 KB (a 120 KB series page
took 12–33 s and tripped `SOURCE_TIMEOUT_MS`). With `LOOKAPO_RELAY_URL` set, API calls go
through the Vercel relay (`parsstream-relay.vercel.app/api/relay`, hosts `lookapo.com` /
`lookapo.top`, auth headers forwarded) and the provider answers in ~1–2 s. The file links
themselves do not need the relay — Nuvio plays them directly and fast.

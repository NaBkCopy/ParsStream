# FilmKio source

Persian-dubbed and Persian-subtitled movies and series from filmkio.run, played from FilmKio's
own file hosts (`s1.dlserfes.info`, `s2-dlserfes.filmcdn.site`, ...). Nothing passes through this
server.

## How it works

- Search the site: `GET https://filmkio.run/?s=<title>`, keep the result whose page carries the
  same IMDb id (`imdb.com/title/tt...`).
- Read that page's download box (`#download_box`). Every row has its edition (dubbed, hardsub,
  softsub, FilmKio exclusive, none), quality (`BluRay 1080p`), size, encoder and a signed direct
  link. Series rows hold one link per episode (`...S01E02...`).
- Return the preferred resolutions (`FILMKIO_RESOLUTIONS`, default `1080p`) in edition order
  `FILMKIO_EDITIONS` (default `dubbed,hard,soft,exclusive,none`), at most 6 rows.

## Settings (`/etc/parsstream.env`, never in git)

| Setting | Meaning |
| --- | --- |
| `ENABLE_FILMKIO=1` | Turn the source on |
| `FILMKIO_COOKIE=...` | Cookie header of a signed-in FilmKio account (`wordpress_logged_in_...=...; wordpress_sec_...=...; _lscache_vary=...`). The links are only printed for a logged-in account with an active subscription. |
| `FILMKIO_RESOLUTIONS` | Default `1080p`: preferred resolutions (comma list). A title without any of them gets its best one |
| `FILMKIO_EDITIONS` | Default `dubbed,hard,soft,exclusive,none`: order in which editions are listed |
| `FILMKIO_BASEURL` | Default `https://filmkio.run` |
| `FILMKIO_TORBOX=1` | TorBox speed-up (needs `TORBOX_API_KEY`), see below |
| `FILMKIO_TORBOX_QUEUE` | Default `1`: ask TorBox to fetch files it does not have yet. `0` = only use files already there |
| `TORBOX_API_KEY=...` | API key of the owner's TorBox account (torbox.app → Settings). Never logged, never put in a stream link |

## Notes

- Links are signed (`?md5=...&u=<userId>&expires=<unix>`) and expire about 12 hours after the page
  is opened. The file hosts serve them without cookies, so any player can fetch them; the addon
  reads a fresh page for each `stream` request, so the link handed to Nuvio/Stremio is always new.
- `_lscache_vary` matters: without it LiteSpeed may answer with the logged-out cached page. Copy the
  whole `document.cookie` string.
- A free account gets no links (the download box shows «خرید اشتراک» / pricing links).

## TorBox speed-up

FilmKio's file hosts can be slow far from Iran. With `FILMKIO_TORBOX=1` the addon also uses the
owner's TorBox account (web downloads, `api.torbox.app/v1/api/webdl/...`):

- On each stream request it reads the TorBox list once. A file is matched by **file name** (the
  signed FilmKio link changes every time, the file name does not).
- File already finished on TorBox → an extra stream «FilmKio ⚡ · TorBox» is put first, with a fresh
  TorBox CDN link (`requestdl`, minted per request). The normal FilmKio links stay below it.
- File not on TorBox → the first picked file, plus the next episode for a series, is sent to
  TorBox (`createwebdownload`) in the background. It plays fast from the next request on. A file
  TorBox is still fetching is not sent again.
- If TorBox is down or refuses, the normal FilmKio links are returned as before.
- Files stay in the TorBox account until TorBox removes them or the owner deletes them there.

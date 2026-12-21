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

## Notes

- Links are signed (`?md5=...&u=<userId>&expires=<unix>`) and expire about 12 hours after the page
  is opened. The file hosts serve them without cookies, so any player can fetch them; the addon
  reads a fresh page for each `stream` request, so the link handed to Nuvio/Stremio is always new.
- `_lscache_vary` matters: without it LiteSpeed may answer with the logged-out cached page. Copy the
  whole `document.cookie` string.
- A free account gets no links (the download box shows «خرید اشتراک» / pricing links).

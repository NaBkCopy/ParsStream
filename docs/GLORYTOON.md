# Glorytoon (glorytoon.com) — source `glorytoon`

Official site of the **Glory** dubbing studio (گلوری). Free, no login, works from outside Iran.

- **Search:** `https://glorytoon.com/?s=<title>` → result pages `https://glorytoon.com/<slug>`.
- **Match:** the title page carries `imdb.com/title/tt…`; the provider keeps the page with the
  requested IMDb id (pages without an IMDb link — episode pages — are accepted only when the page
  itself names the requested title, and the episode marker for a series episode).
- **Downloads:** `<a href="https://dl.glorycartoon.com/…mp4">` buttons per resolution
  (`دانلود 1080p/720p/480p`, size in the `title` attribute like «دانلود با حجم 3.4GB»). The page
  also has an audio-only `.rar` («دانلود صوت دوبله فارسی») which the provider skips.
- **Speed:** CDN is fast from Europe (≈16 MB/s from Stockholm and from the Oracle box).

## Env

```
ENABLE_GLORYTOON=1
# GLORYTOON_RESOLUTIONS=1080p,720p
```

## Limits

- Catalogue is Glory's own dubs — mostly animations/cartoons and some series; not Hollywood films.
- Series episodes are separate posts; the addon searches by title and matches the episode
  marker (`SxxEyy` / «فصل x قسمت y») when one is requested.

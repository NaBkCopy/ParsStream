# Bolboli (bolboli.cc) — source `bolboli`

A free-account mirror of the **MyMoviz** library: movies, series, anime, Korean, Indian. Pages
carry «نسخهٔ دوبله فارسی» (dubbed), «نسخهٔ زبان اصلی» (original) and, for premium accounts,
«فایل صوتی جداگانه» (audio-only MKA — currently premium-only).

- **Login:** the site is members-only and asks a 5-digit image captcha at `/signin`
  (`/captcha_new.php`, session cookie `PSESSD`, valid 30 days). Paste the logged-in cookie
  (`PSESSD=...`) as `BOLBOLI_COOKIE`.
  Login steps for a script: GET `/signin` (keep the `PSESSD` cookie and the hidden `_csrf`),
  GET `/captcha_new.php` with the same cookie, POST `/signin` with `_csrf`, `random_param=1`,
  `email`, `password`, `capcode=<5 digits>`. Success shows «تبریک … وارد حساب کاربری خود شدید»;
  then GET `/` to continue.
- **What a free account can download:** rows marked `data-state="ready" data-tier="free"` — files
  below 1080p and under 1 GB (usually 720p/480p, e.g. series episodes 720p ≈ 288 MB). Premium rows
  only link to `/panel/charge`. Free rows carry a direct link on `beta.rapidstorecdn.com`
  (alternate: `…cold-storage.cdn-50.com`), very fast from abroad (≈35–60 MB/s) and not bound to the
  requesting IP.
- **Parsing:** each `li.t-row[data-lid]` has `tier`, quality (`t-q`, e.g. «BluRay 720p»), size
  (`t-sz`) and a direct link only when free. The block above it (`t-g-dubbed` vs `t-g-original`)
  says which version it is; for series the row sits inside `id="ep<season>-<episode>"` blocks,
  which are loaded with `?s=<season>` on the title page.
- **Search:** `/search?q=<title>` → `/movies/<id>/<slug>`, `/tvshows/<id>/<slug>`,
  `/anime/<id>/<slug>`. Pages carry `imdb.com/title/tt…`; the provider requires the IMDb id to match.

## Env

```
ENABLE_BOLBOLI=1
BOLBOLI_COOKIE=PSESSD=...
# BOLBOLI_RESOLUTIONS=720p,480p
```

When the cookie expires (30 days) log in again with the captcha flow above and replace the value.

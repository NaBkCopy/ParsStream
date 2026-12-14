#!/usr/bin/env bash
# One-time setup of an Ubuntu 22.04/24.04 server (Oracle Cloud Ampere or any VPS) for ParsStream.
# Usage (as the default user, e.g. ubuntu):  DOMAIN=parsstream.duckdns.org bash setup.sh
# Runs on port 7100 and adds its own Caddy site, so it can live next to another addon on the
# same server without touching it.
# Safe to run again: every step checks what is already there.
set -euo pipefail
DOMAIN="${DOMAIN:?set DOMAIN, e.g. parsstream.duckdns.org}"
BRANCH="${BRANCH:-main}"
REPO="${REPO:-https://github.com/NaBkCopy/ParsStream.git}"
PORT="${PORT:-7100}"
APP_DIR=/opt/parsstream
SVC_USER=parsstream

echo "== Firewall: open 80/443 in iptables (Oracle images allow only 22) =="
for p in 80 443; do
  sudo iptables -C INPUT -p tcp -m state --state NEW --dport "$p" -j ACCEPT 2>/dev/null \
    || sudo iptables -I INPUT 5 -p tcp -m state --state NEW --dport "$p" -j ACCEPT
done
sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq iptables-persistent git curl ca-certificates debian-keyring debian-archive-keyring apt-transport-https gnupg >/dev/null
sudo netfilter-persistent save >/dev/null

echo "== Node.js (22 or newer) =="
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - >/dev/null
  sudo apt-get install -y -qq nodejs >/dev/null
fi
node -v

echo "== Caddy (automatic HTTPS) =="
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -qq && sudo apt-get install -y -qq caddy >/dev/null
fi

echo "== App user and code =="
id "$SVC_USER" >/dev/null 2>&1 || sudo useradd --system --create-home --home-dir /var/lib/$SVC_USER --shell /usr/sbin/nologin "$SVC_USER"
if [ ! -d "$APP_DIR/.git" ]; then
  sudo git clone -q --branch "$BRANCH" "$REPO" "$APP_DIR"
fi
sudo chown -R "$SVC_USER:$SVC_USER" "$APP_DIR"
sudo -u "$SVC_USER" git -C "$APP_DIR" fetch -q origin "$BRANCH"
sudo -u "$SVC_USER" git -C "$APP_DIR" checkout -q -B "$BRANCH" "origin/$BRANCH"
sudo -u "$SVC_USER" bash -c "cd $APP_DIR && npm ci --omit=dev --no-audit --no-fund --loglevel=error"
echo "$BRANCH" | sudo tee /etc/parsstream-branch >/dev/null

echo "== Settings file /etc/parsstream.env (secrets live only here) =="
if [ ! -f /etc/parsstream.env ]; then
  sudo install -m 600 -o "$SVC_USER" -g "$SVC_USER" /dev/null /etc/parsstream.env
  # Some Iranian sites throttle Oracle Cloud addresses; their *pages* can be read through a relay
  # (this repo on Vercel, /api/f2relay). Videos always play directly.
  {
    printf 'PORT=%s\nHOST=127.0.0.1\nPUBLIC_BASE_URL=https://%s\n' "$PORT" "$DOMAIN"
    printf 'ENABLE_CARTOONFLIX=1\nENABLE_PERSIANHIVE=1\nENABLE_NAMAKADE=1\nENABLE_FARSIPLEX=1\nENABLE_F2MEDIA=1\nENABLE_ASLMOVIEZ=1\nENABLE_SERIALBLOG=1\n'
    printf 'TG_DB_PATH=/var/lib/parsstream/telegram-index.json\nMEDIA_PROBE_DIR=/var/lib/parsstream/media\n'
    if [ -n "${RELAY_URL:-}" ]; then printf 'F2MEDIA_RELAY_URL=%s\nSITE_RELAY_HOSTS=cartoonflix.ir\n' "$RELAY_URL"; fi
  } | sudo tee /etc/parsstream.env >/dev/null
  echo "Add secrets with: sudo nano /etc/parsstream.env  (TMDB_API_KEY=...)"
fi

echo "== systemd service, auto-update timer, Caddy site =="
sudo install -m 644 "$APP_DIR/deploy/oracle/parsstream.service" /etc/systemd/system/
sudo install -m 644 "$APP_DIR/deploy/oracle/parsstream-update.service" /etc/systemd/system/
sudo install -m 644 "$APP_DIR/deploy/oracle/parsstream-update.timer" /etc/systemd/system/
sudo install -m 644 "$APP_DIR/deploy/oracle/parsstream-mobo-watch.service" /etc/systemd/system/
sudo install -m 644 "$APP_DIR/deploy/oracle/parsstream-mobo-watch.timer" /etc/systemd/system/
sudo install -m 755 "$APP_DIR/deploy/oracle/update.sh" /usr/local/bin/parsstream-update
# Own site file, imported from the main Caddyfile: other sites on this server stay as they are.
sed "s/{DOMAIN}/$DOMAIN/; s/7100/$PORT/" "$APP_DIR/deploy/oracle/Caddyfile" | sudo tee /etc/caddy/parsstream.caddy >/dev/null
grep -qxF 'import /etc/caddy/parsstream.caddy' /etc/caddy/Caddyfile 2>/dev/null \
  || echo 'import /etc/caddy/parsstream.caddy' | sudo tee -a /etc/caddy/Caddyfile >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now parsstream.service parsstream-update.timer parsstream-mobo-watch.timer
sudo systemctl restart parsstream.service
sudo systemctl reload caddy || sudo systemctl restart caddy
sleep 2
curl -fsS "http://127.0.0.1:$PORT/health" && echo " <- addon is up"
echo "Done. Install link: https://$DOMAIN/manifest.json"

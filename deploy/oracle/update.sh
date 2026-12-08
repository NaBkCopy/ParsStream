#!/usr/bin/env bash
# Pull the latest code from GitHub; restart only if something changed. Run by parsstream-update.timer.
set -euo pipefail
APP_DIR=/opt/parsstream
BRANCH="$(cat /etc/parsstream-branch 2>/dev/null || echo main)"
cd "$APP_DIR"
sudo -u parsstream git fetch -q origin "$BRANCH"
G="sudo -u parsstream git"
OLD="$($G rev-parse HEAD)"; NEW="$($G rev-parse "origin/$BRANCH")"
[ "$OLD" = "$NEW" ] && exit 0
sudo -u parsstream git checkout -q -B "$BRANCH" "origin/$BRANCH"
if ! $G diff --quiet "$OLD" "$NEW" -- package.json package-lock.json; then
  sudo -u parsstream npm ci --omit=dev --no-audit --no-fund --loglevel=error
fi
systemctl restart parsstream.service
echo "updated $OLD -> $NEW"

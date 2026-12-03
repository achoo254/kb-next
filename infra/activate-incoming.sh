#!/bin/bash
# Switches kb.hoandat.com to an uploaded release. Root-owned; installed as
# /usr/local/sbin/kb-activate-incoming by setup-deploy-user.sh (and refreshed
# by every manual deploy.sh setup or release), and the only command the CI user
# `kb-deploy` may run through sudo.
#   kb-activate-incoming <release-id>
# The release waits in /var/www/kb/ci-incoming/<id> (writable by the deploy
# user). It is moved out of the deploy user's reach before any check, must hold
# only plain files and directories with the web app, the server bundle and the
# migrations, then becomes
# releases/<id> and `current`. kb-server restarts and
# /healthz (loopback) and https://kb.hoandat.com/offline-migration.html (origin;
# the host is Chat's share site now, which serves that page from `current`) are checked; on
# failure `current` goes back to the previous release, the service restarts and
# the script exits 1. The five newest releases stay. The release id is written
# to apps/web/dist/RELEASE. nginx, the unit and these scripts are never taken from the
# upload: they change only through `deploy.sh setup`.
set -euo pipefail
ROOT=/var/www/kb
HOST=kb.hoandat.com
PORT=5320
ID="${1:?usage: kb-activate-incoming <release-id>}"
[[ "$ID" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]{12}$ ]] || { echo "bad release id" >&2; exit 2; }

# One activation at a time: a CI deploy and a manual release from a dev machine may meet.
exec 9>/run/kb-activate.lock
flock -w 600 9 || { echo "another activation still holds /run/kb-activate.lock" >&2; exit 1; }
SRC="$ROOT/ci-incoming/$ID"
STAGE="$ROOT/staging"
DST="$ROOT/releases/$ID"
[ ! -e "$DST" ] || { echo "release $ID already exists" >&2; exit 2; }
[ -d "$SRC" ] && [ ! -L "$SRC" ] || { echo "incoming release $ID missing" >&2; exit 2; }

# Checks run only once the tree is root-owned in a root-only directory, so the
# deploy user cannot swap a checked file for a symlink in between.
install -d -m 700 -o root -g root "$STAGE"
rm -rf "${STAGE:?}/$ID"
mv "$SRC" "$STAGE/$ID"
chown -R root:root "$STAGE/$ID"
reject() {
	rm -rf "${STAGE:?}/$ID"
	echo "incoming release $ID $1" >&2
	exit 2
}
[ -z "$(find "$STAGE/$ID" ! -type f ! -type d -print -quit)" ] || reject "has links or special files"
for f in apps/web/dist/index.html apps/server/dist/server/index.mjs apps/server/drizzle/meta/_journal.json; do
	[ -f "$STAGE/$ID/$f" ] || reject "has no $f"
done
find "$STAGE/$ID" -type d -exec chmod 755 {} +
find "$STAGE/$ID" -type f -exec chmod 644 {} +
printf '%s\n' "$ID" >"$STAGE/$ID/apps/web/dist/RELEASE"
mkdir -p "$ROOT/releases"
mv "$STAGE/$ID" "$DST"

cd "$ROOT"
prev="$(readlink -f current || true)"
ln -sfn "$DST" current.next
mv -T current.next current

healthy() {
	for _ in $(seq 1 20); do
		curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null && return 0
		sleep 1
	done
	return 1
}
origin_ok() {
	local code=""
	# Right after a reload old nginx workers can still answer; give them a moment.
	for _ in 1 2 3 4 5; do
		code="$(curl -sk -o /dev/null -w '%{http_code}' --resolve "$HOST:443:127.0.0.1" "https://$HOST/offline-migration.html")"
		[ "$code" = 200 ] && return 0
		sleep 1
	done
	echo "origin https://$HOST/offline-migration.html -> $code" >&2
	return 1
}

systemctl restart kb-server
if ! healthy || ! origin_ok; then
	journalctl -u kb-server -n 40 --no-pager || true
	if [ -n "$prev" ] && [ -d "$prev" ] && [ "$prev" != "$DST" ]; then
		echo "release $ID failed: switching back to $prev" >&2
		ln -sfn "$prev" current.next
		mv -T current.next current
		systemctl restart kb-server
		if healthy; then echo "previous release is back and healthy" >&2; else echo "previous release is not healthy either" >&2; fi
	fi
	exit 1
fi
echo "healthz ok, origin 200: kb-server and the offline migration page now run $ID"
# shellcheck disable=SC2012 # release names are plain stamps
ls -1dt releases/*/ | tail -n +6 | xargs -r rm -rf

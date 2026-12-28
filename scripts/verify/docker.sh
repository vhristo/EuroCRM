#!/usr/bin/env bash
#
# Builds the production images, starts everything in docker-compose.yml with
# HTTPS for localhost, checks it from the outside and removes it again.
#
#   pnpm verify:docker
#
# It needs Docker and the free ports 80, 443 and 3000. It uses its own project
# name, so its database and certificates are separate from a real installation.
# Next to a running one it stops with an error, because the container names are
# taken.

set -uo pipefail
cd "$(dirname "$0")/../.."

# Not from .env: this must not depend on, or use, the secrets of a real installation
export DOMAIN=localhost MONGO_USER=admin MONGO_PASS JWT_SECRET JWT_REFRESH_SECRET ENCRYPTION_KEY
MONGO_PASS="$(openssl rand -hex 16)"
JWT_SECRET="$(openssl rand -hex 32)"
JWT_REFRESH_SECRET="$(openssl rand -hex 32)"
ENCRYPTION_KEY="$(openssl rand -hex 16)" # 32 characters

compose() {
  docker compose --project-name eurocrm-check --env-file /dev/null \
    --file docker-compose.yml --file scripts/verify/docker-compose.check.yml "$@"
}

TMP="$(mktemp -d)"
OUT="$TMP/out"; HEAD="$TMP/headers"; JAR="$TMP/cookies"; CA="$TMP/ca.crt"
BASE=https://localhost
failed=0

finish() {
  if [ "$failed" -ne 0 ]; then
    compose ps --all
    compose logs --no-color --tail 100
  fi
  compose down --volumes --rmi local --timeout 5 > /dev/null 2>&1
  rm -rf "$TMP"
}
trap finish EXIT

check() {
  if [ "$2" = "$3" ]; then echo "  PASS  $1"
  else echo "  FAIL  $1 (got '$2', want '$3')"; failed=$((failed + 1)); fi
}
has() { if grep -qi -- "$2" "$3"; then check "$1" yes yes; else check "$1" no yes; fi; }
stop() { echo "  FAIL  $1"; failed=$((failed + 1)); exit 1; }

# fetch PATH [curl options] — prints the status; the answer is in $OUT and $HEAD
fetch() {
  local path="$1"; shift
  curl --silent --max-time 30 --cacert "$CA" --cookie "$JAR" --cookie-jar "$JAR" \
    --output "$OUT" --dump-header "$HEAD" --write-out '%{http_code}' "$@" "$BASE$path"
}
# send PATH JSON [TOKEN]
send() {
  fetch "$1" --header 'Content-Type: application/json' \
    ${3:+--header "Authorization: Bearer $3"} --data-raw "$2"
}
# The first text field with this name in the last answer
field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" "$OUT" | head -n 1; }

wait_for_https() {
  # Caddy signs the certificate for localhost itself
  for _ in $(seq 60); do
    compose cp caddy:/data/caddy/pki/authorities/local/root.crt "$CA" > /dev/null 2>&1 &&
      [ "$(fetch /login)" = 200 ] && return
    sleep 1
  done
  stop 'the app did not answer over https within a minute'
}

if command -v ss > /dev/null; then
  echo '== Programs already on ports 80, 443 and 3000'
  sudo -n ss -Hltnp '( sport = :80 or sport = :443 or sport = :3000 )'
fi

echo '== Build and start'
compose build || stop 'the images could not be built'
compose up --detach --wait --wait-timeout 120 || stop 'the containers did not start'
wait_for_https
echo '  PASS  started'

echo '== Pages through the proxy'
check 'the sign-in page' "$(fetch /login)" 200
has 'it is the page of EuroCRM' EuroCRM "$OUT"
has 'security headers' '^x-content-type-options: nosniff' "$HEAD"
SCRIPT="$(grep -o '/_next/static/[^"\\]*\.js' "$OUT" | head -n 1)"
check 'a script of the page' "$(fetch "${SCRIPT:-/no-script-found}")" 200
STYLE="$(fetch /login > /dev/null; grep -o '/_next/static/[^"\\]*\.css' "$OUT" | head -n 1)"
check 'a style sheet of the page' "$(fetch "${STYLE:-/no-style-found}")" 200
check 'http redirects to https' \
  "$(curl --silent --max-time 30 --output /dev/null --write-out '%{redirect_url}' http://localhost/login)" \
  "$BASE/login"

echo '== Accounts and data'
PASSWORD="Aa1-$(openssl rand -hex 8)"
ACCOUNT='{"email":"docker@check.example","password":"'"$PASSWORD"'"'
check 'create an account' \
  "$(send /api/auth/register "$ACCOUNT"',"firstName":"Docker","lastName":"Check","organizationName":"Check"}')" 201
has 'the session cookie is only for https' '^set-cookie:.*; *secure' "$HEAD"
check 'renew the session with the cookie' "$(fetch /api/auth/refresh --request POST)" 200
TOKEN="$(field accessToken)"
check 'create a contact' "$(send /api/contacts '{"firstName":"Kept","lastName":"Contact"}' "$TOKEN")" 201
check 'invite a colleague' \
  "$(send /api/settings/invitations '{"email":"colleague@check.example","role":"sales_rep"}' "$TOKEN")" 201
LINK="$(field link)"
check 'links in emails use the domain' "${LINK%/*}" "$BASE/invite"

echo '== Safety'
check 'the app does not run as root' "$(compose exec -T app id -u)" 1001
check 'the database cannot be reached from outside' \
  "$(docker port "$(compose ps --quiet mongo)" && echo 'no ports')" 'no ports'
check 'the app is reachable only from this machine, or through Caddy' \
  "$(compose port app 3000)" 127.0.0.1:3000

echo '== After replacing the containers, as in an update'
compose up --detach --wait --wait-timeout 120 --force-recreate || stop 'the containers did not start again'
wait_for_https
check 'sign in' "$(send /api/auth/login "$ACCOUNT}")" 200
TOKEN="$(field accessToken)"
check 'load the contacts' "$(fetch /api/contacts --header "Authorization: Bearer $TOKEN")" 200
has 'the contact is still there' '"Kept"' "$OUT"

echo '== Backups'
backup() { compose exec -T backup backup "$@" < /dev/null; }
# mongo JAVASCRIPT, for what the app has no button for
mongo() {
  compose exec -T mongo sh -c 'mongosh --quiet -u "$MONGO_INITDB_ROOT_USERNAME" \
    -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin eurocrm --eval "$1"' sh "$1" < /dev/null
}
status_of() { mongo "print(db.campaigns.findOne({ name: '$1' }).status)" | tail -n 1; }
check 'there is one for today' "$(backup list | grep -c "^daily-$(date -u +%F).archive.gz")" 1
check 'only root can read it' \
  "$(compose exec -T backup sh -c 'stat -c %a /backups/daily-*' < /dev/null)" 600
mongo 'const campaign = (name, status, days) => ({ name, status, scheduledAt: new Date(Date.now() + days * 864e5) })
  db.campaigns.insertMany([campaign("running", "sending", -1), campaign("missed", "scheduled", -1), campaign("later", "scheduled", 1)])
  db.webhookdeliveries.insertOne({ nextAttemptAt: new Date(Date.now() + 864e5) })' > /dev/null
backup now
NAME="$(backup list | sed -n 's/^\(manual-.*\)\.archive\.gz.*/\1/p' | tail -n 1)"
check 'make one by hand' "${NAME%%-*}" manual

fetch /api/contacts --header "Authorization: Bearer $TOKEN" > /dev/null
CONTACT="$(grep -oE '"_?id":"[0-9a-f]{24}"' "$OUT" | head -n 1 | grep -oE '[0-9a-f]{24}')"
check 'delete the contact' \
  "$(fetch "/api/contacts/$CONTACT" --request DELETE --header "Authorization: Bearer $TOKEN")" 200
check 'create another one' "$(send /api/contacts '{"firstName":"Newer","lastName":"Contact"}' "$TOKEN")" 201
mongo 'db.notInTheBackup.insertOne({})' > /dev/null
backup restore "$NAME" > "$OUT" 2>&1
check 'no restore while the app is running' "$?" 1
has 'it says why' 'docker compose stop app' "$OUT"
compose stop app > /dev/null 2>&1
compose exec -T backup sh -c "head -c 1000 /backups/$NAME.archive.gz > /backups/damaged.archive.gz" < /dev/null
backup restore damaged > "$OUT" 2>&1
check 'no restore of a damaged file' "$?" 1
has 'nothing was changed' 'nothing was changed' "$OUT"
backup restore "$NAME"
check 'restore' "$?" 0
check 'running campaigns are paused' "$(status_of running)" paused
check 'campaigns that were due become drafts' "$(status_of missed)" draft
check 'later campaigns stay scheduled' "$(status_of later)" scheduled
check 'no webhook is sent again' \
  "$(mongo 'print(db.webhookdeliveries.countDocuments({ nextAttemptAt: { $exists: true } }))' | tail -n 1)" 0
check 'nothing newer is left' \
  "$(mongo 'print(db.getCollectionNames().includes("notInTheBackup"))' | tail -n 1)" false
check 'the indexes are back' \
  "$(mongo 'print(db.users.getIndexes().some(({ key, unique }) => key.email && unique))' | tail -n 1)" true
compose start app > /dev/null 2>&1
wait_for_https
check 'sign in after the restore' "$(send /api/auth/login "$ACCOUNT}")" 200
TOKEN="$(field accessToken)"
fetch /api/contacts --header "Authorization: Bearer $TOKEN" > /dev/null
has 'the deleted contact is back' '"Kept"' "$OUT"
check 'the newer contact is gone' "$(grep -c '"Newer"' "$OUT")" 0
check 'the data from before the restore was saved' "$(backup list | grep -c '^before-restore-')" 1

# As if today's was not made yet, with fifteen older ones
compose exec -T backup sh -c 'mv /backups/daily-*.archive.gz /backups/daily-2020-01-10.archive.gz
  for day in $(seq 11 24); do touch "/backups/daily-2020-01-$day.archive.gz"; done' < /dev/null
compose restart backup > /dev/null 2>&1
for _ in $(seq 30); do backup list | grep -q "^daily-$(date -u +%F)" && break; sleep 1; done
sleep 1
check 'fourteen daily ones are kept' "$(backup list | grep -c '^daily-')" 14
check 'the oldest are removed' "$(backup list | grep -cE '^daily-2020-01-1[01]')" 0
check 'the ones made by hand stay' "$(backup list | grep -c "^$NAME")" 1

echo
if [ "$failed" -eq 0 ]; then echo 'All Docker checks passed.'; else echo "$failed failed."; exit 1; fi

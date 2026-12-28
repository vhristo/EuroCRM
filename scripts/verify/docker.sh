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

compose() { docker compose --project-name eurocrm-check --env-file /dev/null --file docker-compose.yml "$@"; }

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

# start [compose options] — tries again only if another program has one of the ports.
# That has happened on GitHub's machines, and a new run was fine.
start() {
  for attempt in 1 2 3 4; do
    compose up --detach --wait --wait-timeout 120 "$@" 2>&1 | tee "$TMP/up"
    [ "${PIPESTATUS[0]}" -eq 0 ] && return
    grep -q 'address already in use' "$TMP/up" || return 1
    echo "  A port is in use (attempt $attempt of 4). Programs that listen on 80, 443 or 3000:"
    if command -v ss > /dev/null; then
      sudo -n ss -Hltnp '( sport = :80 or sport = :443 or sport = :3000 )'
    fi
    [ "$attempt" -lt 4 ] && sleep 10
  done
  return 1
}

wait_for_https() {
  # Caddy signs the certificate for localhost itself
  for _ in $(seq 60); do
    compose cp caddy:/data/caddy/pki/authorities/local/root.crt "$CA" > /dev/null 2>&1 &&
      [ "$(fetch /login)" = 200 ] && return
    sleep 1
  done
  stop 'the app did not answer over https within a minute'
}

echo '== Build and start'
compose build || stop 'the images could not be built'
start || stop 'the containers did not start'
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
start --force-recreate || stop 'the containers did not start again'
wait_for_https
check 'sign in' "$(send /api/auth/login "$ACCOUNT}")" 200
TOKEN="$(field accessToken)"
check 'load the contacts' "$(fetch /api/contacts --header "Authorization: Bearer $TOKEN")" 200
has 'the contact is still there' '"Kept"' "$OUT"

echo
if [ "$failed" -eq 0 ]; then echo 'All Docker checks passed.'; else echo "$failed failed."; exit 1; fi

#!/usr/bin/env bash
#
# Checks an image on its own, the way people use it from Docker Hub.
#
#   bash scripts/verify/image.sh NEW          a new installation
#   bash scripts/verify/image.sh NEW OLD      an update from OLD, with data in it
#
# It needs only Docker, and removes everything it starts.

set -uo pipefail

NEW="${1:?Which image?}"
OLD="${2:-}"
NAME="eurocrm-image-check-$$"
TMP="$(mktemp -d)"
OUT="$TMP/out"
TOKEN=''
failed=0

finish() {
  [ "$failed" -eq 0 ] || docker logs "$NAME-app" 2>&1 | tail -n 100
  docker rm --force --volumes "$NAME-app" "$NAME-mongo" > /dev/null 2>&1
  docker network rm "$NAME" > /dev/null 2>&1
  rm -rf "${TMP:?}"
}
trap finish EXIT

check() {
  if [ "$2" = "$3" ]; then echo "  PASS  $1"
  else echo "  FAIL  $1 (got '$2', want '$3')"; failed=$((failed + 1)); fi
}
stop() { echo "  FAIL  $1"; failed=$((failed + 1)); exit 1; }

# request METHOD PATH [JSON] — prints the status; the answer is in $OUT
request() {
  curl --silent --max-time 30 --output "$OUT" --write-out '%{http_code}' --request "$1" \
    --header 'Content-Type: application/json' ${TOKEN:+--header "Authorization: Bearer $TOKEN"} \
    ${3:+--data-raw "$3"} "$BASE$2"
}
read_token() { TOKEN="$(sed -n 's/.*"accessToken":"\([^"]*\)".*/\1/p' "$OUT")"; }

MONGO_PASS="$(openssl rand -hex 16)"
JWT_SECRET="$(openssl rand -hex 32)"
JWT_REFRESH_SECRET="$(openssl rand -hex 32)"
ENCRYPTION_KEY="$(openssl rand -hex 16)"

start() { # IMAGE
  docker rm --force "$NAME-app" > /dev/null 2>&1
  docker run --detach --name "$NAME-app" --network "$NAME" --publish 127.0.0.1::3000 \
    --env MONGODB_URI="mongodb://admin:$MONGO_PASS@mongo:27017/eurocrm?authSource=admin" \
    --env JWT_SECRET="$JWT_SECRET" --env JWT_REFRESH_SECRET="$JWT_REFRESH_SECRET" \
    --env ENCRYPTION_KEY="$ENCRYPTION_KEY" --env NEXT_PUBLIC_APP_URL=http://localhost:3000 \
    "$1" > /dev/null || stop "$1 could not be started"
  BASE="http://$(docker port "$NAME-app" 3000)"
  for _ in $(seq 60); do
    [ "$(request GET /login)" = 200 ] && return
    sleep 1
  done
  stop "$1 did not answer within a minute"
}

echo "== $NEW ${OLD:+as an update from $OLD }($(docker version --format '{{.Server.Arch}}'))"
docker network create "$NAME" > /dev/null || stop 'no network'
docker run --detach --name "$NAME-mongo" --network "$NAME" --network-alias mongo \
  --env MONGO_INITDB_ROOT_USERNAME=admin --env MONGO_INITDB_ROOT_PASSWORD="$MONGO_PASS" \
  mongo:9.0 > /dev/null || stop 'MongoDB could not be started'
for _ in $(seq 60); do
  # Over the network: while MongoDB is being set up, it only answers inside the container
  docker exec "$NAME-mongo" mongosh --quiet --host mongo --eval 'db.runCommand({ ping: 1 })' > /dev/null 2>&1 && break
  sleep 1
done

# Not written inside "$( )", where the shell would take the braces apart
LOGIN='{"email":"image@check.example","password":"Aa1-'"$(openssl rand -hex 8)"'"}'
ACCOUNT="${LOGIN%\}}"',"firstName":"Image","lastName":"Check","organizationName":"Check"}'
CONTACT='{"firstName":"Kept","lastName":"Contact"}'
start "${OLD:-$NEW}"
check 'create an account' "$(request POST /api/auth/register "$ACCOUNT")" 201
read_token
check 'create a contact' "$(request POST /api/contacts "$CONTACT")" 201
if [ -n "$OLD" ]; then
  start "$NEW"
  TOKEN=''
fi
check 'sign in' "$(request POST /api/auth/login "$LOGIN")" 200
read_token
for path in contacts deals leads activities pipeline campaigns workflows reports/pipeline-summary; do
  check "load $path" "$(request GET "/api/$path")" 200
done
request GET /api/contacts > /dev/null
check 'the contact is there' "$(grep -c '"Kept"' "$OUT")" 1
check 'it does not run as root' "$(docker exec "$NAME-app" id -u)" 1001
check 'no .env file in it' "$(docker exec "$NAME-app" find /app -maxdepth 1 -name '.env*')" ''

echo
if [ "$failed" -eq 0 ]; then echo 'All image checks passed.'; else echo "$failed failed."; exit 1; fi

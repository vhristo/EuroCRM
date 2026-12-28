#!/usr/bin/env bash
#
# Backs up the database every day. Runs in the `backup` container of
# docker-compose.yml, see docs/backups.md.
#
#   docker compose exec backup backup now              make one right away
#   docker compose exec backup backup list
#   docker compose exec backup backup restore NAME     replaces all current data

set -uo pipefail
umask 077 # The files hold everybody's personal data

DB=eurocrm
REHEARSAL=eurocrm_restore_check
KEEP="${BACKUP_KEEP:-14}"
# A failed backup is tried again after this time too
CHECK_SECONDS=600

log() { echo "[backup] $*"; }
fail() { echo "[backup] $*" >&2; exit 1; }

[[ "$KEEP" =~ ^[1-9][0-9]*$ ]] || fail "BACKUP_KEEP must be a number from 1, not '$KEEP'"
cd /backups || fail 'There is no folder for the backups'

# In a file, because other processes can see the arguments of a command
CONFIG="$(mktemp)"
trap 'rm -f "${CONFIG:?}"' EXIT
printf "password: '%s'\n" "${MONGO_PASS//\'/\'\'}" > "$CONFIG"
LOGIN=(--host mongo --username "$MONGO_USER" --authenticationDatabase admin --config "$CONFIG" --quiet)

# mongo_eval JAVASCRIPT
mongo_eval() {
  mongosh --quiet --host mongo --eval "
    db.getSiblingDB('admin').auth(process.env.MONGO_USER, process.env.MONGO_PASS)
    const crm = db.getSiblingDB('$DB'), rehearsal = db.getSiblingDB('$REHEARSAL')
    $1"
}

# Never at the same time: a backup during a restore would be half of the data
lock() { exec 9> /tmp/backup.lock; flock 9; }

# make NAME — the file only gets its name once it is complete
make() {
  local file="$1.archive.gz" partial="$1.partial"
  if mongodump "${LOGIN[@]}" --db "$DB" --archive="$partial" --gzip &&
    gzip --test < "$partial" && sync "$partial" && mv "$partial" "$file"; then
    log "saved $1 ($(numfmt --to=iec "$(stat --format=%s "$file")"))"
  else
    rm -f "/backups/${partial:?}"
    return 1
  fi
}

daily() {
  local name
  name="daily-$(date -u +%F)"
  [ -e "$name.archive.gz" ] && return
  # Left behind when the container was stopped during a backup
  rm -f /backups/daily-*.partial /backups/manual-*.partial /backups/before-restore-*.partial
  make "$name" || return
  # By number and not by age: when backups fail for weeks, the old ones must stay
  find . -maxdepth 1 -name 'daily-*.archive.gz' -printf '%f\n' | sort --reverse | tail -n "+$((KEEP + 1))" |
    while read -r old; do rm -f "/backups/${old:?}" && log "removed ${old%.archive.gz}"; done
}

restore_into() { # DATABASE FILE
  mongorestore "${LOGIN[@]}" --archive="$2" --gzip --stopOnError \
    --nsInclude "$DB.*" --nsFrom "$DB.*" --nsTo "$1.*"
}

restore() {
  local name file before users=0
  name="$(basename "${1:-}" .archive.gz)"
  file="$name.archive.gz"
  [ -n "$name" ] && [ -f "$file" ] || fail "There is no backup '$name'. See: backup list"
  if getent hosts app > /dev/null; then
    fail 'The app is running and would write into the restored data. First: docker compose stop app'
  fi
  lock

  log "checking $name"
  gzip --test "$file" || fail 'The file is damaged. Nothing was changed.'
  mongo_eval 'rehearsal.dropDatabase()' > /dev/null || fail 'The database does not answer. Nothing was changed.'
  restore_into "$REHEARSAL" "$file" && users="$(mongo_eval 'print(rehearsal.users.countDocuments())' | tail -n 1)"
  mongo_eval 'rehearsal.dropDatabase()' > /dev/null
  [[ "$users" =~ ^[1-9][0-9]*$ ]] || fail 'It cannot be restored, or has no accounts in it. Nothing was changed.'

  before="before-restore-$(date -u +%F-%H%M%S)"
  make "$before" || fail 'The current data could not be saved first. Nothing was changed.'

  log "restoring $name"
  # Everything goes, because collections that are not in the backup would stay otherwise
  if ! { mongo_eval 'crm.dropDatabase()' > /dev/null && restore_into "$DB" "$file" && stop_sending; }; then
    fail "This failed halfway. Do not start the app. Restore again, or go back with: backup restore $before"
  fi
  log "restored $name with $users accounts. The data from before is in $before."
  log 'Now start the app: docker compose start app'
}

# What was about to be sent then may have been sent since. Sending it again cannot be undone.
stop_sending() {
  mongo_eval '
    const lastError = "Stopped because a backup was restored. Some people may have received it already."
    const release = { leaseOwner: "", leaseUntil: "", "delivery.nextRunAt": "" }
    const paused = crm.campaigns.updateMany(
      { status: "sending" }, { $set: { status: "paused", lastError }, $unset: release })
    const drafts = crm.campaigns.updateMany(
      { status: "scheduled", scheduledAt: { $lte: new Date() } },
      { $set: { status: "draft", lastError }, $unset: { scheduledAt: "" } })
    const webhooks = crm.webhookdeliveries.updateMany(
      { nextAttemptAt: { $exists: true } }, { $unset: { nextAttemptAt: "" } })
    print(`[backup] stopped ${paused.modifiedCount + drafts.modifiedCount} campaigns and ` +
      `${webhooks.modifiedCount} webhook deliveries that were waiting`)' | tail -n 1
}

case "${1:-}" in
  run)
    log "one backup a day, keeping $KEEP"
    while true; do
      (lock; daily) || log "FAILED, trying again in $((CHECK_SECONDS / 60)) minutes"
      sleep "$CHECK_SECONDS"
    done
    ;;
  now) lock; make "manual-$(date -u +%F-%H%M%S)" || fail 'The backup failed.' ;;
  list) find . -maxdepth 1 -name '*.archive.gz' -printf '%f\t%s bytes\n' | sort ;;
  restore) restore "${2:-}" ;;
  # Healthy while the last daily backup is not much older than a day
  check) [ -n "$(find . -maxdepth 1 -name 'daily-*.archive.gz' -mmin -1560 -print -quit)" ] ;;
  *) fail 'Use: backup now | list | restore NAME' ;;
esac

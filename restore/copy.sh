#!/bin/bash
# Copies of the whole MongoDB, users included, in a bucket of its own.
#   copy.sh save <object>   dump, upload, and compare the size that arrived
#   copy.sh load <object>   fill an empty set from an object
#   copy.sh daily           save once a day, for as long as the app runs
# Seven days and twelve months stay, because an object of the same name is
# replaced. So the key needs no right to delete.
set -euo pipefail
DATA=/data
WORK=$DATA/.copy
say() { echo "mongo-copy: $*"; }
quoted() { local v=${1//\\/\\\\}; printf '"%s"' "${v//\"/\\\"}"; }

# Neither the password nor the key is ever an argument of a program.
login() { (umask 077; printf 'password: %s\n' "$(quoted "$MONGO_ROOT_PASSWORD")" > "$WORK/login"); }
tool() { "$1" --config="$WORK/login" --host=127.0.0.1 --port=27017 --username="$MONGO_ROOT_USER" --authenticationDatabase=admin "${@:2}"; }
s3() { # s3 <object> <curl arguments>
  local object=$1; shift
  curl --config - --silent --show-error --fail --retry 4 --retry-all-errors --connect-timeout 20 \
    --aws-sigv4 "aws:amz:$COPY_REGION:s3" "$@" "$COPY_ENDPOINT/$COPY_BUCKET/${COPY_PREFIX:-mongo}/$object" \
    <<<"user = $(quoted "$COPY_KEY_ID:$COPY_KEY_SECRET")"
}

save() {
  local object=$1 size arrived
  tool mongodump --quiet --oplog --gzip --archive="$WORK/dump"
  size=$(stat -c %s "$WORK/dump")
  s3 "$object" --upload-file "$WORK/dump" --output /dev/null
  arrived=$(s3 "$object" --head | tr -d '\r' | awk 'tolower($1)=="content-length:"{n=$2} END{print n}')
  rm -f "$WORK/dump"
  [ "$size" = "$arrived" ] || { say "$object: sent $size bytes, $arrived arrived"; return 1; }
  say "saved $object, $size bytes"
}

load() {
  local object=$1
  s3 "$object" --output "$WORK/dump"
  # The user of MONGO_ROOT_PASSWORD exists already and stays as it is.
  tool mongorestore --quiet --oplogReplay --gzip --archive="$WORK/dump" --stopOnError
  rm -f "$WORK/dump"
  say "loaded $object"
}

daily() {
  while true; do
    local today; today=$(date -u +%F)
    if [ "$(cat "$DATA/.copy-day" 2>/dev/null)" != "$today" ]; then
      # In processes of their own: "set -e" does not work inside a condition.
      if "$0" save "day-$(date -u +%u)" && { [ "$(cat "$DATA/.copy-month" 2>/dev/null)" = "${today%-*}" ] || "$0" save "month-$(date -u +%m)"; }; then
        echo "$today" > "$DATA/.copy-day"; echo "${today%-*}" > "$DATA/.copy-month"
      else say "the copy of $today FAILED, next try in 15 minutes"; fi
    fi
    sleep 900
  done
}

mkdir -p "$WORK"; chmod 700 "$WORK"
login
"$@"

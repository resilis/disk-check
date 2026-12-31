#!/bin/bash
# One-member replica set on the disk at /data. The key and the root password
# come from the app's secret variables and are never printed.
set -euo pipefail
: "${MONGO_KEY:?set the secret variable MONGO_KEY}"
: "${MONGO_ROOT_PASSWORD:?set the secret variable MONGO_ROOT_PASSWORD}"
: "${MONGO_MEMBER_HOST:?set MONGO_MEMBER_HOST, the name clients use}"
export MONGO_ROOT_USER=${MONGO_ROOT_USER:-root}
DATA=/data
KEYFILE=/run/mongo-key
say() { echo "trial-entrypoint: $*"; }

say "start $(date -u +%FT%TZ) uid=$(id -u) memory_kb=$(awk '/MemTotal/{print $2}' /proc/meminfo)"
# mongod must reach itself under the member's name directly, not through the host.
# The file may be a mount, so it is written and not replaced.
own_name() { # own_name <name> <hosts file>
  local rest
  rest=$(awk -v own="$1" '
    /^[[:space:]]*#/ || NF == 0 { print; next }
    { line = $1; for (i = 2; i <= NF && $i !~ /^#/; i++) if ($i != own) line = line " " $i
      if (line != $1) print line }' "$2")
  printf '127.0.0.1 %s\n%s\n' "$1" "$rest" > "$2"
}
for name in "$MONGO_MEMBER_HOST" ${MONGO_OWN_NAMES:-}; do
  own_name "$name" /etc/hosts && say "hosts: $name is this app" || say "hosts: could not write $name"
done

umask 077
printf '%s\n' "$MONGO_KEY" > "$KEYFILE"
chown mongodb:mongodb "$KEYFILE"; chmod 0400 "$KEYFILE"
unset MONGO_KEY
chown mongodb:mongodb "$DATA"
say "disk: $(df -k "$DATA" | awk 'NR==2{print "size_kb="$2" used_kb="$3}') set_marker=$([ -f "$DATA/.rs-initiated" ] && echo yes || echo no)"

initiate() {
  for _ in $(seq 1 120); do
    mongosh --quiet --host 127.0.0.1 --port 27017 --eval 'db.runCommand({ping:1}).ok' >/dev/null 2>&1 && break
    sleep 0.5
  done
  if [ ! -f "$DATA/.rs-initiated" ]; then
    say "first start on this disk: initiating the set"
    # Before the marker of the set, so that a stop in between is noticed.
    [ -z "${COPY_LOAD:-}" ] || touch "$DATA/.load-open"
    mongosh --quiet --host 127.0.0.1 --port 27017 --eval '
      rs.initiate({_id: "rs0", members: [{_id: 0, host: process.env.MONGO_MEMBER_HOST + ":27017"}]});
      for (let i = 0; i < 120 && !db.hello().isWritablePrimary; i++) sleep(500);
      db.getSiblingDB("admin").createUser({user: process.env.MONGO_ROOT_USER, pwd: process.env.MONGO_ROOT_PASSWORD, roles: ["root"]});
      print("trial-entrypoint: set initiated, root user created");
    ' && gosu mongodb touch "$DATA/.rs-initiated" || { say "initiation FAILED"; return; }
    # A disk that already has a set is never filled again.
    if [ -n "${COPY_LOAD:-}" ]; then
      copy.sh load "$COPY_LOAD" && rm "$DATA/.load-open" || say "the load of $COPY_LOAD FAILED: use a new disk"
    fi
  fi
  # A half-filled database must not replace a good copy.
  if [ -f "$DATA/.load-open" ]; then
    while true; do say "NOT ready: the load of this disk did not finish"; sleep 60; done
  fi
  say "ready $(date -u +%FT%TZ)"
  # Again for some minutes: a busy log can lose a single line.
  (for _ in $(seq 1 10); do sleep 30; say "ready"; done) &
  if [ -n "${COPY_BUCKET:-}" ]; then exec copy.sh daily; fi
}
initiate &

# mongod writes hundreds of lines at its start, and the lines above would drown
# in them. Warnings, errors and lines of another form pass; MONGO_LOG=all shows all.
quiet() { exec env -i PATH="$PATH" grep --line-buffered -vE '^[{]"t":[{][^}]*[}],"s":"[ID]'; }
[ "${MONGO_LOG:-}" = all ] || exec > >(quiet) 2>&1

exec env -u MONGO_ROOT_PASSWORD -u COPY_KEY_SECRET gosu mongodb mongod --replSet=rs0 --oplogSize=512 --bind_ip_all --port=27017 \
  --keyFile="$KEYFILE" --dbpath="$DATA" --wiredTigerCacheSizeGB=0.5 \
  --setParameter shutdownTimeoutMillisForSignaledShutdown=2000

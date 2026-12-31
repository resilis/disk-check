#!/bin/bash
# One-member replica set on the disk at /data. The key and the root password
# come from the app's secret variables and are never printed.
set -euo pipefail
: "${MONGO_KEY:?set the secret variable MONGO_KEY}"
: "${MONGO_ROOT_PASSWORD:?set the secret variable MONGO_ROOT_PASSWORD}"
: "${MONGO_MEMBER_HOST:?set MONGO_MEMBER_HOST, the name clients use}"
DATA=/data
KEYFILE=/run/mongo-key
say() { echo "trial-entrypoint: $*"; }

say "start $(date -u +%FT%TZ) uid=$(id -u) memory_kb=$(awk '/MemTotal/{print $2}' /proc/meminfo)"
# mongod must find itself under the member's name.
for name in "$MONGO_MEMBER_HOST" ${MONGO_OWN_NAMES:-}; do
  if grep -qE "[[:space:]]${name}\$" /etc/hosts; then say "hosts: $name already there"
  elif echo "127.0.0.1 $name" >> /etc/hosts 2>/dev/null; then say "hosts: added $name"
  else say "hosts: /etc/hosts is NOT writable, $name not added"; fi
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
    mongosh --quiet --host 127.0.0.1 --port 27017 --eval '
      rs.initiate({_id: "rs0", members: [{_id: 0, host: process.env.MONGO_MEMBER_HOST + ":27017"}]});
      for (let i = 0; i < 120 && !db.hello().isWritablePrimary; i++) sleep(500);
      db.getSiblingDB("admin").createUser({user: "root", pwd: process.env.MONGO_ROOT_PASSWORD, roles: ["root"]});
      print("trial-entrypoint: set initiated, root user created");
    ' && gosu mongodb touch "$DATA/.rs-initiated" || say "initiation FAILED"
  fi
  say "ready $(date -u +%FT%TZ)"
}
initiate &

exec gosu mongodb mongod --replSet=rs0 --oplogSize=512 --bind_ip_all --port=27017 \
  --keyFile="$KEYFILE" --dbpath="$DATA" --wiredTigerCacheSizeGB=0.5

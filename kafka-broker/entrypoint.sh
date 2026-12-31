#!/usr/bin/env bash
# Single-node Kafka (KRaft, broker and controller in one JVM) on port 8080.
set -u

say() { echo "kafka-trial: $*"; }

child=""
checker=""
stopping=0

stop() {
  [ "$stopping" = 1 ] && return
  stopping=1
  say "stop requested"
  [ -n "$checker" ] && kill "$checker" 2>/dev/null
  if [ -z "$child" ]; then
    exit 0
  fi
  kill -TERM "$child" 2>/dev/null
  # Hard limit: never take longer than about 8 seconds to stop.
  ( sleep 8; kill -KILL "$child" 2>/dev/null ) &
}
trap stop TERM INT

host="${KAFKA_ADVERTISED_HOST:-}"
host="${host%%:*}"
port="${KAFKA_ADVERTISED_PORT:-80}"
if [ -z "$host" ]; then
  host="localhost"
  port="8080"
fi
say "start $(date -u +%Y-%m-%dT%H:%M:%SZ) advertised=$host:$port"

config=/tmp/kafka-trial-server.properties
cp /opt/trial/server.base.properties "$config" || exit 1
echo "advertised.listeners=PLAINTEXT://$host:$port" >> "$config"

# Normally done while building the image.
if [ ! -f /opt/trial/data/meta.properties ]; then
  say "formatting storage"
  KAFKA_HEAP_OPTS=-Xmx256m /opt/kafka/bin/kafka-storage.sh format \
    -t "$(/opt/kafka/bin/kafka-storage.sh random-uuid)" -c "$config" >/dev/null || exit 1
fi
[ "$stopping" = 1 ] && exit 0

export KAFKA_HEAP_OPTS="${KAFKA_HEAP_OPTS:--Xms256m -Xmx512m}"
export KAFKA_LOG4J_OPTS="-Dlog4j.configuration=file:/opt/trial/log4j.properties"
export KAFKA_JVM_PERFORMANCE_OPTS="-server -XX:+UseSerialGC -Djava.awt.headless=true -XX:SharedArchiveFile=/opt/kafka/kafka.jsa"
export KAFKA_JMX_OPTS="-Dcom.sun.management.jmxremote=false"
export LOG_DIR=/opt/trial/logs
export EXTRA_ARGS="-name kafkaServer"   # no GC log files

/opt/kafka/bin/kafka-server-start.sh "$config" &
child=$!

(
  until (exec 3<>/dev/tcp/127.0.0.1/8080) 2>/dev/null; do sleep 0.5; done
  say "listening"
) &
checker=$!

# A trapped signal interrupts wait, so wait again while the broker still runs.
status=0
while :; do
  wait "$child"
  status=$?
  kill -0 "$child" 2>/dev/null || break
done
kill "$checker" 2>/dev/null
if [ "$stopping" = 1 ]; then
  say "stopped"
  exit 0
fi
say "broker exited status=$status"
exit "$status"

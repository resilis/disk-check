# Kafka trial: broker and client over the private network

Two apps of the same environment:

| App | Folder | Branch | Memory |
| --- | --- | --- | --- |
| broker | `kafka-broker/` | `kafka-trial` | 1024 MiB |
| client | `kafka-client/` | `kafka-trial-client` | 512 MiB |

## Steps

1. Deploy the broker without variables. It must stay up.
2. Read the broker app's name.
3. Set `KAFKA_ADVERTISED_HOST=<broker name>-service` on the broker and redeploy.
   The log shows `advertised=<broker name>-service:80` and then `listening`.
4. Deploy the client without variables. Its page says "not configured".
5. Set `KAFKA_BROKER=<broker name>-service:80` on the client and redeploy.

## Pass

Watch `GET /stats` on the client for at least 10 minutes, better 21 (two idle calls).

- `produced` is about equal to `consumed` (a `lag` of a few is normal) and `gaps` is 0.
- `advertised` is `["<broker name>-service:80"]`.
- After 10 idle minutes: `idle.failed` 0, `idle.reconnects` 0, `idle.closed` 0,
  and `idle.ok` 2 or more.
- `POST /burst?n=1000&size=1024` answers with a time, and `consumed` catches up.

## Recovery

Restart the broker. Expect errors and then, without touching the client:
`sessions` or `idle.reconnects` goes up, `produced` and `consumed` rise again.
The broker loses all data, so messages that were not yet read may count as `gaps`.
The idle connection is only checked every 10 minutes, so its counters move late.

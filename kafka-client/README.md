# kafka-client

A small Node.js client (`kafkajs` 2.2.4) that tests a Kafka broker over a private
network. It serves HTTP on port 8080.

## Variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `KAFKA_BROKER` | empty | `<broker app name>-service:80`. Empty: the page says "not configured". |
| `KAFKA_TOPIC` | `trial` | Topic to use. It is created if it is missing. |

## What it does

- Sends one small numbered message per second.
- Reads the topic with a consumer group of its own and checks the numbers.
- Keeps a third connection idle. It asks for the cluster description at the start
  and then every 10 minutes. TCP keepalive is off on this connection.
- After a failure it connects again by itself.

## Pages

- `GET /` one line of status.
- `GET /stats` JSON, described below.
- `POST /burst?n=1000&size=1024` sends `n` messages of `size` bytes and returns the
  time taken. Limits: `n` 100000, `size` 32 to 100000, and 200 MB in total.
  Sent messages are counted in `produced` and `consumed`.

## Statistics

All counts start at zero when the client starts.

| Field | Meaning |
| --- | --- |
| `configured`, `broker`, `topic` | The settings in use. |
| `runId`, `startedAt` | Identity and start time of this client process. |
| `produced` | Messages the broker acknowledged. |
| `produceErrors` | Failed send requests. |
| `consumed` | Different messages of this run that were read. |
| `gaps` | Numbers that were skipped: acknowledged but never read. |
| `duplicates` | Messages read again. A send that failed but was stored counts here. |
| `lastProducedAt`, `lastConsumedAt` | Time of the latest of each. |
| `lag` | `produced - consumed`. A lost message stays in it. |
| `idle.calls`, `idle.ok`, `idle.failed` | Calls on the idle connection and their result. |
| `idle.reconnects` | New TCP connections of the idle client after its first good call. |
| `idle.lastOkAt` | Time of the latest good idle call. |
| `idle.closed`, `idle.lastClosedAt` | Closed TCP connections of the idle client, and when. |
| `connections`, `disconnects` | TCP connections opened and closed, all clients. Setup connections close normally. |
| `sessions` | Times the producer and consumer were set up. More than 1 means a recovery. |
| `errors` | Number of errors by kind. |
| `lastError` | `text` and `at` of the latest error. |
| `advertised` | Broker addresses learned from the broker's metadata. |

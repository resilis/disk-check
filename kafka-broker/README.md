# kafka-broker

A single-node Apache Kafka broker for a connectivity trial.

- Image: `apache/kafka:3.9.2`, KRaft combined mode (broker and controller).
- Clients connect to port 8080. The controller listens on `127.0.0.1:9093`.
- PLAINTEXT, no authentication. Use it only on a private network.
- No data survives a restart.

## Variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `KAFKA_ADVERTISED_HOST` | empty | Name the clients must use, `<broker app name>-service`. Empty: the broker advertises `localhost:8080`. |
| `KAFKA_ADVERTISED_PORT` | `80` | Port the clients must use. Ignored when the host is empty. |
| `KAFKA_HEAP_OPTS` | `-Xms256m -Xmx512m` | Java heap. |

## Log lines

`kafka-trial: start <time> advertised=<host:port>`, `kafka-trial: listening`,
`kafka-trial: stopped`. Kafka itself logs warnings and errors only.

The image has no statistics page. Port 8080 speaks the Kafka protocol, not HTTP.

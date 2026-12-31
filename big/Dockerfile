# Trial: MongoDB as an ordinary app with a disk. No data of anyone is used here.
FROM mongo:8.0.23@sha256:73ee3180f0a3d8a8a20b8c01a9e62cb99de3b9ba11d108a88165e4762d48ce83
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
COPY entrypoint.sh /usr/local/bin/trial-entrypoint.sh
COPY copy.sh /usr/local/bin/copy.sh
COPY sums.js /usr/local/lib/mongo-sums.js
RUN chmod 0755 /usr/local/bin/trial-entrypoint.sh /usr/local/bin/copy.sh
EXPOSE 27017
ENTRYPOINT ["/usr/local/bin/trial-entrypoint.sh"]

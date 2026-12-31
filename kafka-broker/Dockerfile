FROM apache/kafka:3.9.2

USER root
RUN mkdir -p /opt/trial/data /opt/trial/logs && chown -R appuser:appuser /opt/trial
USER appuser

COPY --chown=appuser:appuser entrypoint.sh log4j.properties server.base.properties /opt/trial/

# Format the storage while building, so that a start only has to run the broker.
RUN KAFKA_HEAP_OPTS=-Xmx256m /opt/kafka/bin/kafka-storage.sh format \
      -t "$(/opt/kafka/bin/kafka-storage.sh random-uuid)" \
      -c /opt/trial/server.base.properties

EXPOSE 8080
ENTRYPOINT ["bash", "/opt/trial/entrypoint.sh"]

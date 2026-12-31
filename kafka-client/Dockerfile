FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY app.js ./
ENV KAFKAJS_NO_PARTITIONER_WARNING=1
USER node
EXPOSE 8080
CMD ["node", "--disable-warning=TimeoutNegativeWarning", "app.js"]

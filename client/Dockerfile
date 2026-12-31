FROM node:22-alpine
WORKDIR /app
RUN npm install --omit=dev mongodb@6.12.0
COPY server.js .
EXPOSE 8080
ENV PORT=8080
CMD ["node", "server.js"]

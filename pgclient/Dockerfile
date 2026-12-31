FROM node:22-alpine
WORKDIR /app
RUN npm install --omit=dev pg@8.13.1
COPY server.js .
EXPOSE 8080
ENV PORT=8080
CMD ["node", "server.js"]

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=7100
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY telegram ./telegram
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
EXPOSE 7100
VOLUME ["/app/data"]
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:7100/health || exit 1
CMD ["node", "src/node/server.js"]

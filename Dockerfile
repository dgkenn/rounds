# Render builds this image (the service runtime is Docker). Local simulation only: payments and Toast stay simulated.
# Do not set NODE_ENV=production here: the server refuses to start with it, by design.
FROM litestream/litestream:0.5.19 AS litestream

FROM node:24-slim
COPY --from=litestream /usr/local/bin/litestream /usr/local/bin/litestream
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .
RUN mkdir -p data && chown node:node data
USER node
# Render sets PORT and RENDER_EXTERNAL_HOSTNAME. The owner sign-in (ROUNDS_OWNER_USERNAME and
# ROUNDS_OWNER_PASSWORD_HASH from npm run owner:hash) must be set in the Render dashboard, or the server will not start.
EXPOSE 10000
# Durable storage: set the four LITESTREAM_* variables (see deploy/litestream.yml). Without them the data is lost on restart.
CMD ["/app/deploy/start.sh"]

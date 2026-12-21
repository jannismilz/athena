# Athena: one image that serves the wiki, API, MCP server, indexer and statistics.

# deps and web run on the build machine's own platform: dist/ is the same files for every image.
# The final stage takes node_modules from prod-deps, which runs on the target platform.
FROM --platform=$BUILDPLATFORM oven/bun:1.4-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# The browser app, built once into dist/.
FROM deps AS web
COPY tsconfig.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src
RUN bun run build

FROM oven/bun:1.4-alpine AS prod-deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# Bun runs the server's TypeScript directly, so only the web app has a build step.
FROM oven/bun:1.4-alpine
WORKDIR /app
RUN apk add --no-cache tini tzdata \
 && addgroup -g 10001 athena \
 && adduser -u 10001 -G athena -s /bin/sh -D athena
# Owned by the app user: files keep their host permissions, which may not be world-readable.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --chown=athena:athena package.json tsconfig.json ./
COPY --chown=athena:athena src ./src
# For a locked-out admin: docker compose exec wiki bun run reset-password <username>
COPY --chown=athena:athena scripts/reset-password.ts ./scripts/
COPY --chown=athena:athena --from=web /app/dist ./dist
ENV NODE_ENV=production PORT=3000
USER athena
EXPOSE 3000
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["bun", "src/server/main.ts"]

FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS dependencies
WORKDIR /app
ENV HUSKY=0
COPY package.json bun.lock ./
COPY apps/web/package.json apps/web/package.json
COPY apps/client/package.json apps/client/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN bun install --frozen-lockfile --network-concurrency 8

FROM dependencies AS build
COPY . .
RUN bun run build && bun run typecheck

FROM dependencies AS production-dependencies
RUN rm -rf node_modules apps/web/node_modules apps/client/node_modules packages/shared/node_modules && bun install --production --frozen-lockfile --ignore-scripts --network-concurrency 8

FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS runtime
WORKDIR /app
ARG CABMATE_REVISION=development
LABEL org.opencontainers.image.source="https://github.com/kylescudder/cabmate" \
      org.opencontainers.image.revision="${CABMATE_REVISION}"
ENV NODE_ENV=production PORT=3000 CABMATE_REVISION=${CABMATE_REVISION}
COPY --from=production-dependencies --chown=bun:bun /app/node_modules ./node_modules
COPY --from=build --chown=bun:bun /app/apps/web/dist ./apps/web/dist
COPY --from=build --chown=bun:bun /app/apps/web/drizzle ./apps/web/drizzle
COPY --chown=bun:bun apps/web/server ./apps/web/server
COPY --chown=bun:bun apps/web/package.json ./apps/web/package.json
COPY --chown=bun:bun packages/shared ./packages/shared
USER bun
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=10s --start-period=20s --retries=3 CMD ["bun", "apps/web/server/healthcheck.ts"]
CMD ["bun", "apps/web/server/index.ts"]

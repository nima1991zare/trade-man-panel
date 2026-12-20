# Trade Man panel — runs the Node app + SQLite in one container.
# Built for a small VPS (1 vCPU / 1 GB is enough). The DB lives on a mounted volume.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
# better-sqlite3 may need to compile on some archs; the toolchain is removed again below.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && npm ci --omit=dev \
 && apt-get purge -y --auto-remove python3 make g++ \
 && rm -rf /var/lib/apt/lists/* /root/.npm

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
COPY --from=build /app/node_modules ./node_modules
COPY . .
RUN mkdir -p /app/logs /app/backups /data
EXPOSE 3000
# /api/version is public and cheap — good liveness probe.
HEALTHCHECK --interval=60s --timeout=10s --start-period=45s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/version').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]

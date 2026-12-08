# syntax=docker/dockerfile:1

# ── 依赖层：只装生产依赖，利用缓存 ──────────────────────────────
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ── 运行层 ──────────────────────────────────────────────────────
FROM node:24-slim
ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    APP_HOST=0.0.0.0 \
    APP_PORT=8080 \
    DATA_DIR=/data \
    INVOICE_STORAGE_DIR=/files \
    SQLITE_PATH=/data/invoice.db

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY public ./public
COPY migrations ./migrations
COPY samples ./samples
COPY scripts ./scripts

RUN groupadd --system --gid 10001 app \
 && useradd --system --uid 10001 --gid app --home /app app \
 && mkdir -p /data /files \
 && chown -R app:app /data /files /app

USER app
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.APP_PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.ts"]

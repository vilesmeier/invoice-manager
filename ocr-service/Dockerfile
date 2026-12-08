# syntax=docker/dockerfile:1
FROM node:24-slim

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund || npm install --omit=dev --ignore-scripts --no-audit --no-fund

COPY server.mjs ./
COPY lib ./lib
COPY scripts ./scripts
# 语言数据不打进仓库，构建时下载（约 20MB）；离线环境可改为 COPY tessdata ./tessdata
RUN node scripts/fetch-lang.mjs

RUN groupadd --system --gid 10002 ocr \
 && useradd --system --uid 10002 --gid ocr --home /app ocr \
 && mkdir -p /tmp/ocr-cache \
 && chown -R ocr:ocr /app /tmp/ocr-cache

ENV NODE_ENV=production \
    OCR_HOST=0.0.0.0 \
    OCR_PORT=8001 \
    OCR_LANG=chi_sim \
    OCR_DPI=200 \
    OCR_MAX_PAGES=5 \
    OCR_TESSDATA=/app/tessdata \
    OCR_CACHE=/tmp/ocr-cache

USER ocr
EXPOSE 8001

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8001/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]

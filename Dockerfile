# ===== 阶段 1：构建前端 =====
FROM node:24-alpine AS web-build
WORKDIR /build/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
COPY server/skins/modern/1.0.0/skin.json /build/server/skins/modern/1.0.0/skin.json
RUN npm run build

# ONNX Runtime 的 Linux wheels 使用 glibc。构建时校验并打包模型，用户端只读本地文件。
FROM node:24-bookworm-slim AS runtime-base
ARG NAS_REFRESH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3 libgomp1 \
    && rm -rf /var/lib/apt/lists/*

FROM runtime-base AS ocr-build
WORKDIR /models
COPY server/ocr/requirements.txt server/ocr/models.sha256 ./
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv curl \
    && python3 -m venv /opt/ocr \
    && /opt/ocr/bin/pip install --no-cache-dir --only-binary=:all: -r requirements.txt
RUN set -eu; for part in det rec; do \
      curl -fsSL --retry 3 --connect-timeout 15 --max-time 150 \
        "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/$part/ch_PP-OCRv5_${part}_mobile.onnx" \
        -o "$part.onnx"; \
    done; sha256sum -c models.sha256

FROM runtime-base AS server-deps
WORKDIR /app
ENV NODE_ENV=production
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM runtime-base
WORKDIR /app
ENV NODE_ENV=production TZ=Asia/Shanghai WEB_DIST_DIR=/app/web/dist SKIN_STORAGE_DIR=/app/data/skins
RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium chromium-sandbox tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-eng openssl tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && ln -s /usr/bin/chromium /usr/local/bin/wechat-article-chromium
ENV WECHAT_ARTICLE_CHROMIUM=/usr/local/bin/wechat-article-chromium SCREENSHOT_OCR_PYTHON=/opt/ocr/bin/python
COPY --link --from=ocr-build /opt/ocr /opt/ocr
COPY --link --from=ocr-build /models/*.onnx /app/ocr/
COPY --link --from=server-deps /app/node_modules /app/node_modules
COPY server/ocr/ /app/ocr/
USER node
RUN /opt/ocr/bin/python -I ocr/smoke.py
USER root

# 源码 + Prisma
COPY server/ ./
COPY THIRD-PARTY-NOTICES.md ./
# generate 只需要格式有效的数据源配置，不会连接该构建期占位数据库
RUN DATABASE_URL=mysql://build:build@127.0.0.1:3306/build ./node_modules/.bin/prisma generate

# 前端产物
COPY --link --from=web-build /build/web/dist /app/web/dist

RUN mkdir -p /app/data/skins && chown -R node:node /app/data

EXPOSE 3000
# NAS 项目先通过原项目的 updater 获取已校验的备份，再启动迁移。
ARG NAS_PROTECT=0
RUN if [ "$NAS_PROTECT" = 1 ]; then touch nas-update/guard-required; fi
USER node
CMD ["sh", "-c", "node --import tsx nas-update/before-migrate.mjs && ./node_modules/.bin/prisma migrate deploy && exec ./node_modules/.bin/tsx src/index.ts"]

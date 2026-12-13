# syntax=docker/dockerfile:1

# ---- build: install everything, build the editor UI ----
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY web web
RUN npm run build --workspace web

# ---- production dependencies only (native modules built for this base) ----
FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev \
 # onnxruntime-node ships every platform plus GPU providers (~500 MB we never
 # load: face detection runs on CPU, in a linux container).
 && rm -rf node_modules/onnxruntime-node/bin/napi-v6/darwin \
           node_modules/onnxruntime-node/bin/napi-v6/win32 \
           node_modules/onnxruntime-node/bin/napi-v6/linux/*/libonnxruntime_providers_cuda.so \
           node_modules/onnxruntime-node/bin/napi-v6/linux/*/libonnxruntime_providers_tensorrt.so

# ---- runtime ----
FROM node:24-bookworm-slim
# Chromium renders the PDF export and the Strava widget (server/src/browser.js);
# fonts-* so those PDFs have real glyphs rather than tofu.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium ghostscript fonts-liberation fonts-noto-core fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*

# Stamped by the image build (see docs/versioning.md); shown in the UI footer.
ARG STORYPRISM_VERSION=
ARG GIT_SHA=
ENV NODE_ENV=production \
    STORYPRISM_VERSION=$STORYPRISM_VERSION \
    GIT_SHA=$GIT_SHA \
    PORT=3001 \
    STORYPRISM_DATA_DIR=/data \
    CHROME_EXECUTABLE_PATH=/usr/bin/chromium \
    CHROME_NO_SANDBOX=1

WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY package.json LICENSE ./
COPY server server
COPY --from=build /app/web/dist web/dist

# Everything the app persists (SQLite DB, book exports, optional saal-fonts/)
# lives in /data - mount a volume there.
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||3001)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
WORKDIR /app/server
CMD ["node", "src/index.js"]

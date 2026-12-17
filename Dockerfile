# Design Curation: app, API, MCP and captures in one container.
# Built on the home server from an rsync'd copy of this repo (`pnpm run deploy`); how it runs is in
# deploy/casaos/docker-compose.yml. Library and browser profile live on the /data mount, not in the image.
FROM node:24-bookworm-slim

# Capture tools: ffmpeg/ffprobe, heif-convert for HEIC uploads, fonts so pages render
# like they do on a Mac (CJK and emoji included), tzdata for TZ.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ffmpeg libheif-examples \
      fonts-noto fonts-noto-cjk fonts-noto-color-emoji \
      ca-certificates curl unzip tzdata \
 && rm -rf /var/lib/apt/lists/*

# yt-dlp (the self-contained build) and Deno, which current yt-dlp uses for YouTube.
# Both are "latest", so Docker's cache would keep an old copy: change TOOLS_REFRESH (for example
# `--build-arg TOOLS_REFRESH=$(date +%F)`) to fetch them again.
ARG TOOLS_REFRESH=initial
RUN echo "tools: ${TOOLS_REFRESH}" \
 && curl -fsSL -o /usr/local/bin/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux \
 && chmod 755 /usr/local/bin/yt-dlp \
 && curl -fsSL -o /tmp/deno.zip https://github.com/denoland/deno/releases/latest/download/deno-x86_64-unknown-linux-gnu.zip \
 && unzip -q /tmp/deno.zip -d /usr/local/bin \
 && chmod 755 /usr/local/bin/deno \
 && rm /tmp/deno.zip

# pnpm at the version package.json pins. Dev dependencies stay: the web build and the
# smoke tests (run inside the container) need them, so NODE_ENV is not set to production.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

# Chromium outside /data, readable by UID 1000. --with-deps adds the system libraries it needs.
# The ~200 MB download has stalled on the server's connection before, so allow longer stalls
# (Playwright's default is 30 s) and up to three attempts.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT=120000
RUN ok=; for attempt in 1 2 3; do \
      pnpm exec playwright install --with-deps chromium && ok=1 && break; \
      echo "Chromium download failed (attempt $attempt of 3)"; sleep 15; \
    done; \
    [ -n "$ok" ] && chmod -R a+rX /ms-playwright

COPY . .
RUN pnpm exec vite build web --logLevel warn

# Listening models (speech and sound recognition) download on the first video and stay on the /data mount.
ENV DC_MODELS_DIR=/data/models

USER 1000:1000
EXPOSE 4637
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server/main.ts"]

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium util-linux \
    && rm -rf /var/lib/apt/lists/* && mkdir -p /data/thumbnails
WORKDIR /worker
ENV HOME=/tmp XDG_CONFIG_HOME=/tmp/config XDG_CACHE_HOME=/tmp/cache
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY worker.cjs ./
COPY entrypoint.sh ./
RUN chmod 755 entrypoint.sh
ENTRYPOINT ["/worker/entrypoint.sh"]

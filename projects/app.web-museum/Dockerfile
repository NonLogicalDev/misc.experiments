FROM node:22-bookworm AS ui
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi
COPY frontend/ ./
RUN npm run build

FROM rust:1.90-bookworm AS builder
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY --from=ui /app/frontend/dist ./frontend/dist
RUN cargo build --locked --release

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=builder /app/target/release/web-library-poc /usr/local/bin/web-library-poc
ENV WEB_LIBRARY_BIND=0.0.0.0:8443
ENV WEB_LIBRARY_DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 8443
CMD ["web-library-poc"]

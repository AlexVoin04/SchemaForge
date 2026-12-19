# Stage 1: Build React/Vite frontend
FROM node:22-alpine AS frontend-builder
WORKDIR /app/frontend

COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund

COPY frontend/ ./
RUN npm run build

# Stage 2: Build pure-Rust schemaforge-server (without Tauri/GTK desktop crate)
FROM rust:1.90-bookworm AS rust-builder
WORKDIR /app

COPY Cargo.toml ./
COPY Cargo.lock* ./
COPY crates/db-core ./crates/db-core
COPY crates/server ./crates/server
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

# Remove crates/desktop from workspace members so Linux Docker does not require WebKit/GTK.
RUN sed -i '/"crates\/desktop",/d' Cargo.toml

RUN cargo build --release -p schemaforge-server --bin schemaforge-server

# Stage 3: Minimal runtime image
FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -r -u 10001 -m -d /app -s /sbin/nologin schemaforge

WORKDIR /app
COPY --from=rust-builder /app/target/release/schemaforge-server /usr/local/bin/schemaforge-server
COPY presets.example.json /app/presets.example.json

RUN chown -R schemaforge:schemaforge /app

USER schemaforge

ENV BIND_ADDR=0.0.0.0:8080 \
    PRESETS_PATH=/app/presets.json \
    ALLOWED_DB_HOSTS="" \
    SESSION_TTL_SECS=3600 \
    COOKIE_SECURE=false \
    RUST_LOG=info

EXPOSE 8080

ENTRYPOINT ["/usr/local/bin/schemaforge-server"]


# Vite frontend (ui/) — install dependencies and copy sources
FROM node:22-alpine AS ui_build
WORKDIR /app/src/ui
COPY ui/package.json ui/package-lock.json ./
# Persist npm's tarball cache across builds, so a package-lock change only
# downloads what changed.
RUN --mount=type=cache,target=/root/.npm npm ci --prefer-offline --no-audit --no-fund
COPY ui .
# Production build is triggered at runtime via docker compose (npm run build → ui/dist)

# Vite development server (only used with deploy/compose.dev.yml)
FROM ui_build AS ui_dev
# Vite reads this via `server.watch.usePolling` in ui/vite.config.ts. Bind-mounted
# sources on non-Linux Docker hosts do not deliver inotify events, so the dev
# server needs polling to pick up edits.
ENV VITE_USE_POLLING=true
EXPOSE 5173
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0"]




FROM ghcr.io/astral-sh/uv:0.9.12-bookworm AS uv

# -----------------------------------
# STAGE 2: prod stage
# Only install main dependencies
# -----------------------------------
FROM python:3.14-slim-bookworm AS prod
# libexpat1: the python-libsbml and python-libcombine wheels (pulled in by
# pyenzyme) link against the system libexpat.so.1. The official python slim
# images no longer ship it (CPython now uses its bundled expat), so without
# this the api dies at startup with "libexpat.so.1: cannot open shared object
# file". The docker CI job's /health smoke test catches a regression.
RUN apt-get update && apt-get install -y \
    gcc \
    libexpat1 \
    && rm -rf /var/lib/apt/lists/*

ENV UV_COMPILE_BYTECODE=1
ENV UV_LINK_MODE=copy
ENV UV_PROJECT_ENVIRONMENT=/usr/local
ENV UV_PYTHON_DOWNLOADS=never
ENV UV_NO_MANAGED_PYTHON=1

WORKDIR /app/src

# labnexus-plate-parsers is a `path` source pointing at a git submodule,
# so this dependency-only sync has to see its sources too - without the bind mount
# uv fails with "Distribution not found at: file:///app/src/labnexus_plate_parsers". A fresh
# clone therefore needs `git submodule update --init labnexus_plate_parsers`
# before `docker compose build`.
RUN --mount=from=uv,source=/usr/local/bin/uv,target=/bin/uv \
    --mount=type=cache,target=/root/.cache/uv \
    --mount=type=bind,source=uv.lock,target=uv.lock \
    --mount=type=bind,source=pyproject.toml,target=pyproject.toml \
    --mount=type=bind,source=labnexus_plate_parsers,target=labnexus_plate_parsers \
    uv sync --locked --no-install-project --no-dev

COPY . .

RUN --mount=from=uv,source=/usr/local/bin/uv,target=/bin/uv \
    --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev

CMD ["/usr/local/bin/python", "-m", "labnexus_server"]

# -----------------------------------
# STAGE 3: development build
# Includes dev dependencies
# -----------------------------------
FROM prod AS dev

RUN --mount=from=uv,source=/usr/local/bin/uv,target=/bin/uv \
    --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --all-groups

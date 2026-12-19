# Opentrons protocol simulator (see README.md in this directory).
FROM ghcr.io/astral-sh/uv:0.9.12-bookworm AS uv

# Not 3.14 like the API: opentrons needs numpy<2, which has no 3.13+ wheels.
FROM python:3.12-slim-bookworm
WORKDIR /app
COPY requirements.txt .
RUN --mount=from=uv,source=/usr/local/bin/uv,target=/bin/uv \
    --mount=type=cache,target=/root/.cache/uv \
    uv pip install --system --compile-bytecode --link-mode=copy --require-hashes -r requirements.txt
COPY server.py worker.py ./
CMD ["python", "-I", "server.py"]
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD ["python", "-I", "-c", "import socket; s = socket.socket(socket.AF_UNIX); s.connect('/run/opentrons/simulator.sock')"]

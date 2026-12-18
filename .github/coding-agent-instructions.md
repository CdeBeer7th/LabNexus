# Copilot Instructions for LabNexus Server

## Project Overview

LabNexus Server is a full-stack laboratory information management system (LIMS). The backend is built with **FastAPI** (Python 3.13), uses **SQLAlchemy** (async) with **PostgreSQL**, and is served via **Uvicorn**/**Gunicorn**. The frontend is a **React** (Create React App, Node 22) SPA. The stack is orchestrated with **Docker Compose** and reverse-proxied by **Traefik** with automatic TLS.

Package management uses **uv** (not Poetry — Poetry references in CI and pre-commit are outdated).

## Repository Layout

```
/                           # Project root
├── .github/workflows/      # CI workflows (tests.yml — currently outdated, uses Poetry)
├── labnexus_server/        # Python backend package
│   ├── __main__.py         # Application entrypoint (uvicorn / gunicorn)
│   ├── settings.py         # Pydantic-based settings (env prefix: LABNEXUS_SERVER_)
│   ├── conftest.py         # Shared pytest fixtures (DB, FastAPI app, async client)
│   ├── gunicorn_runner.py  # Gunicorn worker configuration
│   ├── logging.py          # Loguru logging setup
│   ├── web/
│   │   ├── application.py  # FastAPI app factory (get_app)
│   │   ├── lifetime.py     # Startup/shutdown event hooks
│   │   └── api/
│   │       ├── router.py   # Main API router (aggregates sub-routers)
│   │       ├── rest/       # Core REST API endpoints
│   │       ├── users/      # User auth endpoints (fastapi-users)
│   │       ├── dummy/      # Dummy/example endpoints
│   │       ├── echo/       # Echo endpoints
│   │       ├── monitoring/ # Health check endpoints
│   │       └── docs/       # Swagger/OpenAPI docs endpoints
│   ├── db/
│   │   ├── models/         # SQLAlchemy ORM models
│   │   ├── dao/            # Data Access Objects
│   │   ├── dependencies.py # DB session dependency for FastAPI
│   │   ├── meta.py         # SQLAlchemy metadata
│   │   ├── base.py         # Base model class
│   │   └── utils.py        # DB creation/drop helpers
│   ├── communication/      # Email and external service integrations
│   ├── static/             # Backend static assets (Swagger UI files)
│   ├── templates/          # Jinja2 templates
│   └── tests/              # Pytest test suite
│       ├── test_dummy.py   # Tests for dummy CRUD endpoints
│       ├── test_echo.py    # Tests for echo endpoint
│       └── test_labnexus_server.py
├── ux/                     # React frontend (CRA)
├── pyproject.toml          # Python project config, dependencies, ruff/mypy/pytest settings
├── compose.yml             # Production Docker Compose
├── Dockerfile              # Multi-stage build (react_build, react_dev, prod, dev)
├── development_example.env          # Dev environment variable template
├── production_example.env               # Prod environment variable template
└── .pre-commit-config.yaml # Pre-commit hooks (basic checks; ruff hooks planned)
```

## Key Configuration Files

- **`pyproject.toml`** — All Python tooling config: dependencies, ruff lint rules, mypy settings, pytest options.
- **`labnexus_server/settings.py`** — Application settings via `pydantic-settings`. All env vars use the prefix `LABNEXUS_SERVER_` (e.g. `LABNEXUS_SERVER_DB_HOST`).
- **`compose.yml`** — Production Docker Compose (Traefik + API + React build + Postgres).
- **`Dockerfile`** — Multi-stage: `react_build`, `react_dev`, `prod`, `dev`.

## Building and Running

### Prerequisites

- Python 3.13 and [uv](https://docs.astral.sh/uv/) (v0.9+)
- Node.js 22+ and npm 10+ (for frontend)
- PostgreSQL 16+ (or use Docker)

### Install Python Dependencies

```bash
uv sync          # Install all dependencies including dev
uv sync --no-dev # Production only
```

### Run the Backend Server (native)

```bash
uv run python -m labnexus_server
```

The server starts at `http://localhost:8000`. Swagger docs available at `/devdocs` in dev mode.

### Docker (recommended for full stack)

```bash
cp development_example.env .env   # Create env file first
docker compose up --build
```

## Linting

The project uses **ruff** for linting and formatting. Configuration is in `pyproject.toml` under `[tool.ruff]`.

```bash
uv run ruff check .       # Lint
uv run ruff check --fix . # Auto-fix lint issues
uv run ruff format .      # Format code
```

Always run `ruff check` before committing Python changes. The target Python version is 3.13.

## Testing

Tests use **pytest** with **anyio** for async support. Fixtures are in `labnexus_server/conftest.py`.

**Tests require a running PostgreSQL database.** Start one with:

```bash
docker run -p 5432:5432 \
  -e POSTGRES_PASSWORD=labnexus_server \
  -e POSTGRES_USER=labnexus_server \
  -e POSTGRES_DB=labnexus_server \
  postgres:16-bookworm
```

Then run tests:

```bash
uv run pytest -vv .
```

To run a specific test file:

```bash
uv run pytest -vv labnexus_server/tests/test_dummy.py
```

## Code Style and Conventions

- Follow **PEP 257** docstring conventions (pydocstyle).
- Use **type annotations** on all public functions (enforced by ruff ANN rules and mypy strict mode).
- Use `from __future__ import annotations` where needed (FA102 rule enabled).
- Imports are sorted with isort profile "black" (handled by ruff I rules).
- Maximum line length: 88 characters.
- Maximum function complexity (McCabe): 10.
- Use `pathlib.Path` instead of `os.path` (PTH rules enabled).
- Use `loguru.logger` for logging (not the stdlib `logging` module).
- Avoid `print()` statements (T20 rules enabled); use `logger.info/debug/warning/error` instead.
- FastAPI dependencies use `fastapi.Depends`; these are exempt from B008 (function calls in defaults).

## Architecture Notes

- **FastAPI app factory**: `labnexus_server/web/application.py::get_app()` creates the app.
- **Router structure**: Sub-routers are registered in `labnexus_server/web/api/router.py`.
- **Database sessions**: Injected via `get_db_session` dependency from `labnexus_server/db/dependencies.py`.
- **ORM models**: Located in `labnexus_server/db/models/`. Load all with `load_all_models()`.
- **DAOs**: Data access layer in `labnexus_server/db/dao/`.
- **User auth**: Managed by `fastapi-users` with cookie and JWT auth strategies.
- **Test fixtures**: `conftest.py` provides `fastapi_app`, `client`, `dbsession`, and `_engine` fixtures. Tests use savepoint-based rollback for isolation.

## Important Notes

- The CI workflow (`.github/workflows/tests.yml`) is **outdated** — it still references Poetry and Python 3.9. Do not rely on it passing. Use local `uv run pytest` and `uv run ruff check` to validate changes.
- The `.pre-commit-config.yaml` has commented-out Poetry-based hooks. Active hooks are: `check-ast`, `trailing-whitespace`, `check-toml`, `end-of-file-fixer`, and `add-trailing-comma`.
- Environment variables are loaded from a `.env` file (not committed). Use `development_example.env` or `production_example.env` as templates.
- The React frontend build output goes into `ux/build/` and is served by the FastAPI backend in production via a catch-all route.

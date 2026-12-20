# LabNexus

> **Cloning:** this repository has one submodule. Use
> `git clone --recurse-submodules <url>`, or run
> `git submodule update --init` in an existing clone.
>
> `labnexus_plate_parsers/` tracks the private package
> [`CdeBeer7th/labnexus_plate_parsers`](https://github.com/CdeBeer7th/labnexus_plate_parsers)
> on branch `main` — the plate-reader parsers and unified structured schema shared
> with the [pyProbe](https://github.com/CdeBeer7th/labnexus_pyprobe) bench client,
> which vendors the same submodule (under `vendor/`) so the two cannot disagree
> about what an instrument file means. It is a **build dependency**:
> `docker compose build` and `uv sync` both fail without it.



Laboratory Information Management System (LIMS) for enzyme kinetics and EnzymeML data. Full-stack app: **FastAPI** (Python 3.14), **Vite + React** (`ui/`), **PostgreSQL**, **Docker Compose**, and **Traefik** in production.

Overview of request routing in each environment (details in [Routing](#routing)):





**Development**

```mermaid
flowchart TB
    subgraph DEV["Development"]
        B_DEV[Browser]
        VITE["ui / Vite dev<br/>port 5173"]
        API_DEV["api / FastAPI<br/>port 8000"]
        CAP_DEV["cap / CapJS<br/>port 3333"]
        DB_DEV["db / PostgreSQL<br/>port 5432"]

        B_DEV -->|UI localhost:5173| VITE
        B_DEV -->|API localhost:8000| API_DEV
        VITE -->|proxy /api /auth /users| API_DEV
        VITE -->|proxy /cap| CAP_DEV
        API_DEV --> DB_DEV
    end
```

**Production**

```mermaid
flowchart TB
    subgraph PROD["Production"]
        B_PROD[Browser]
        TRAEFIK["traefik / TLS path-split<br/>80 to 443"]
        API_PROD["api / FastAPI<br/>port 8000"]
        WEB["web / nginx SPA<br/>port 80"]
        UI_BUILD["ui / Vite build<br/>ui-dist volume"]
        CAP_PROD["cap / CapJS<br/>port 3000"]
        DB_PROD["db / PostgreSQL<br/>port 5432"]

        B_PROD -->|https TRAEFIK_HOST| TRAEFIK
        TRAEFIK -->|API paths priority 100| API_PROD
        TRAEFIK -->|SPA catch-all priority 1| WEB
        TRAEFIK -->|PathPrefix /cap| CAP_PROD
        UI_BUILD -.->|npm run build| WEB
        API_PROD --> DB_PROD
    end
```


---

## Table of Contents

1. [Quick Start (Docker)](#quick-start-docker)
2. [Development with Docker](#development-with-docker)
3. [Routing](#routing)
4. [FAQ](#faq)
5. [Native Deployment](#native-deployment)
6. [Project Structure](#project-structure)
7. [Configuration](#configuration)
8. [Error tracking (Sentry)](#error-tracking-sentry)
9. [Email and notifications](#email-and-notifications)
10. [User settings and admin panel](#user-settings-and-admin-panel)
11. [EnzymeML equations, reactions, and parameters (v2)](#enzymeml-equations-reactions-and-parameters-v2)
12. [Relational EnzymeML storage](#relational-enzymeml-storage)
13. [Plate reader / spectrometer parsing](#plate-reader--spectrometer-parsing)
14. [Opentrons protocols](#opentrons-protocols)
15. [API reference](#api-reference)
16. [Migrations](#migrations)
17. [Testing](#testing)
18. [Pre-commit hooks](#pre-commit-hooks)
19. [Continuous integration](#continuous-integration)
20. [Tech Stack](#tech-stack)
21. [Glossary](#glossary)

---

## Quick Start (Docker)

> **Recommended for production.** Starts Traefik (TLS), FastAPI, Vite build + nginx, and PostgreSQL. Set `COMPOSE_PROFILES=prod` in `.env` (included in `production_example.env`).

### 1. Clone the repository

This repo has one git submodule:

- [`labnexus_plate_parsers/`](https://github.com/CdeBeer7th/labnexus_plate_parsers) — the plate-reader parsers and unified structured schema. **Required to build** — `docker compose build` and `uv sync` both fail without it.

It is currently a private repository, so cloning it requires access.

```bash
git clone --recurse-submodules https://github.com/CdeBeer7th/LabNexus.git
cd LabNexus
```

Already have a clone without `--recurse-submodules`?

```bash
git submodule update --init labnexus_plate_parsers   # required to build
```

`git submodule status` shows a leading `+` if a submodule checkout has drifted
from the commit the parent repo records — see `CLAUDE.md` before touching
the submodule further.

> **GeoIP databases are not included.** MaxMind's licence does not let this
> repository redistribute them. To enable country lookups, download
> `GeoLite2-Country.mmdb` and `GeoLite2-City.mmdb` from MaxMind into
> `files/maxmind_db/` before building. Without them the
> server runs with geo lookups disabled.

### 2. Create your environment file

```bash
cp production_example.env .env      # production defaults
# or
cp development_example.env .env     # local development defaults
```

Both files are heavily commented — skim the one you copied before editing it;
the comments call out which values are safe to leave as-is and which must
change. At minimum, for a first run:

1. **Generate the two required secrets.** These sign JWTs / share tokens;
   the app fails at first use if they're left blank:
   ```bash
   openssl rand -base64 64   # -> LABNEXUS_SERVER_USERS_SECRET
   openssl rand -hex 32      # -> LABNEXUS_SERVER_SHARE_TOKEN_SECRET
   ```
   (`production_example.env` ships these empty; `development_example.env`
   ships working dev-only values so you can skip this step for local dev.)
2. **Decide `COMPOSE_PROFILES`.** `production_example.env` ships with
   `COMPOSE_PROFILES=prod`, which builds the `ui` (Vite) bundle and starts the
   `web` (nginx) service — leave it unset for an API-only stack. See
   [Why didn't the `web` (nginx) container start?](#why-didnt-the-web-nginx-container-start).
3. **Set `ACME_EMAIL`** before bringing up `compose-proxy.yml` — Traefik
   refuses to start without it (Let's Encrypt registration contact).
4. **Set `LABNEXUS_SERVER_ADMIN_EMAIL` / `_ADMIN_PASSWORD`.** This bootstraps
   the first admin account the first time the app starts against an empty
   database.
5. Everything else — OAuth providers, CapJS, Sentry, SMTP/mail — is
   **optional and off by default**. CapJS in particular needs no setup at all
   until you explicitly want CAPTCHA enforcement; see
   [CapJS / CAPTCHA setup](#capjs--captcha-setup).

See [Configuration](#configuration) for the full variable reference, and
`production_example.env` / `development_example.env` themselves for the
authoritative, current comments (this README summarizes them, but the `.env`
files are what ships).

### 3. Build and run

The stack is split across three compose files, each its own Compose **project**,
so any tier can be restarted without disturbing the others:

| File | Project | Contains |
|------|---------|----------|
| [`compose-proxy.yml`](compose-proxy.yml) | `labnexus-proxy` | Traefik. **Owns the `traefik-shared` network** and the `:80`/`:443`/`:465` entrypoints + ACME |
| [`compose.yml`](compose.yml) | `labnexus` | `api`, `ui`, `web`, `cap`, `valkey`, `db` |
| [`compose-mail.yml`](compose-mail.yml) | `labnexus-mail` | Postal (web/smtp/submission/worker + MariaDB), `postal-relay`, `traefik-certs-dumper`, `mailserver` (docker-mailserver — IMAP mailboxes) — see [Email and notifications](#email-and-notifications) |
| [`compose-allinone.yml`](compose-allinone.yml) | `labnexus` | All three via `include:`; no service definitions of its own |

Traefik routes by Docker label **across** Compose projects, so a service only has
to sit on the `traefik-shared` network to be routed — it does not need to live in
the same file as Traefik.

```bash
docker compose -f compose-proxy.yml up -d      # first: owns traefik-shared
docker compose up --build -d                   # the app stack
docker compose -f compose-mail.yml up -d       # optional; order-independent vs the app
```

Or bring everything up as a single project:

```bash
docker compose -f compose-allinone.yml up --build -d
```

> **Do not mix the two forms.** They still fight over the same host ports
> (`:80`, `:443`, `:465`, `:25`, `:587`, `:993`) and the same named volumes.
>
> `compose.yml` and `compose-allinone.yml` do share the project name `labnexus`,
> which is what stops the app tier from ever running as two copies: `api`, `ui`,
> `web`, `cap`, `valkey` and `db` are the only services without a fixed
> `container_name`, so before this they appeared as both `labnexus-app-api-1`
> and `labnexus-api-1` and happily ran side by side. Sharing the name makes them
> the same objects.
>
> The trade-off is that a partial `up` warns about orphan containers when the
> proxy or mail tiers are running — **never answer that with `--remove-orphans`,
> it deletes them** — and `docker compose down` removes every container in the
> project, not just the file's own services. Use `stop`, or name the services.

[`compose.yml`](compose.yml) lives in the project root (not `deploy/`), so
Compose discovers the app stack automatically — no `-f` flag needed for it.

Startup order within the app stack:

1. **`ui`** — Runs `npm run build` → `ui/dist`, then exits (ephemeral build)
2. **`web`** — nginx serves the static build from the `ui-dist` volume
3. **`db`** — PostgreSQL; stack waits for health checks
4. **`api`** — FastAPI (API only; no SPA)

Traefik is started separately from `compose-proxy.yml` and does the path-split
routing to `api` / `web` plus HTTPS via Let's Encrypt.

| Service   | Compose file | Internal port | Exposed on host | Notes                            |
|-----------|--------------|---------------|-----------------|----------------------------------|
| `api`     | `compose.yml` | 8000         | —               | API routes via Traefik path-split |
| `web`     | `compose.yml` | 80           | —               | SPA and `/assets` (catch-all)    |
| `ui`      | `compose.yml` | —            | —               | Ephemeral Vite build container   |
| `db`      | `compose.yml` | 5432         | 127.0.0.1:5432  | Loopback only — never bind `0.0.0.0` once the router forwards ports |
| `traefik` | `compose-proxy.yml` | 80, 443, 465 | 80, 443, 465 | HTTP → HTTPS redirect; `:465` is SMTPS for Postal |
| `postal-smtp` | `compose-mail.yml` | 25 | 25 | Inbound MX for the mail domain |
| `postal-smtp-submission` | `compose-mail.yml` | 587 | 587 | Authenticated submission; where `api` sends |
| `mailserver` | `compose-mail.yml` | 993 | 993 | IMAP over TLS; the only port it publishes (fail2ban on) |

See [Routing — Production](#production--traefik-path-split-routing) for path-split diagrams.

> **Before any destructive compose operation on the mail stack**, check the relay
> queue with `docker exec postal-relay postqueue -p`. `down -v` with mail still
> queued discards it.

> **`ui` and `web` are gated behind `COMPOSE_PROFILES=prod`.** If it is unset, Compose silently skips both — you get `api`/`db`/`cap` only, and the SPA 404s. See [Why didn't the `web` (nginx) container start?](#why-didnt-the-web-nginx-container-start).

### 4. Run without rebuilding

```bash
docker compose up
```

### 5. Rebuild when dependencies change

```bash
docker compose build
```

Rebuild when `pyproject.toml`, `uv.lock`, `ui/package.json`, or `ui/package-lock.json` change.

### Automatic redeploys from `master`

A production server can redeploy itself: a systemd timer on the server
fetches `master` every two minutes and, once that commit's **CI** workflow has
passed (tests, UI build, and a build-and-boot check of every Docker image),
rebuilds and restarts the app tier, checks `/health`, and rolls back if the new
version doesn't come up. Nothing is pushed to the server and GitHub holds no
secret for it. Setup and day-to-day commands:
[`deploy/autodeploy/README.md`](deploy/autodeploy/README.md).

### 6. Mail (optional, advanced)

Everything above runs a fully working app **without** email. Skip this step
unless you specifically need outbound transactional mail (registration
verification, password reset, workspace share links, anonymous-access admin
alerts) or the inbound IMAP mailboxes it also sets up. With no SMTP
configured, those flows just no-op or return `503` — nothing else in the app
depends on mail. See [Email and notifications](#email-and-notifications) for
what's affected.

`compose-mail.yml` is a **real, self-hosted mail server** (Postal + a
Postfix relay sidecar + docker-mailserver for IMAP), tuned to one specific
deployment's domain and hosting constraints — residential-ISP outbound `:25`
blocking, Postal 3.3.7 having no relay-auth support, etc. Every service in
the file has a comment block explaining its own constraint; read it
top-to-bottom before attempting this. Standing it up for your own domain
needs, beyond `.env`:

- Your own DNS zone (MX, SPF, DKIM, a return-path CNAME) pointed at wherever
  you run this stack.
- `compose-proxy.yml` (Traefik) running first — mail depends on it for TLS
  certificate issuance and the `:465` entrypoint.
- A transactional-email provider account (Mailgun, SendGrid, Postmark, …)
  for `postal-relay` to authenticate through, since Postal itself cannot log
  in to a relay.
- Manual, one-time setup through the Postal admin UI (`postal-web`) after
  first boot — creating the mail server and DKIM keys, and, if you also want
  IMAP mailboxes, the SMTP Endpoint + Route that hands specific addresses to
  `mailserver`.

`production_example.env` only ships the mail vars needed to get the *app*
running (`ACME_EMAIL`, `POSTAL_VERSION`, `POSTAL_DB_ROOT_PASSWORD`). Bringing
up `compose-mail.yml` itself additionally requires `POSTAL_RAILS_SECRET_KEY`
and `MAIL_RELAY_HOST` / `_USERNAME` / `_PASSWORD` in `.env` — Compose refuses
to start without them (the `:?` guards in `compose-mail.yml`). See
[Configuration](#configuration) for the full variable list.

```bash
docker compose -f compose-proxy.yml up -d   # if not already running
docker compose -f compose-mail.yml up -d
```

> **Before any destructive operation on this stack** (`down -v`, wiping
> volumes), check the relay queue: `docker exec postal-relay postqueue -p`.

---

## Development with Docker

> **Recommended for active development.** Backend and frontend hot-reload on file changes.

[`deploy/compose.dev.yml`](deploy/compose.dev.yml) overlays the base compose file to:

- Mount source and enable Uvicorn reload on the API
- Run the Vite dev server on port **5173**
- Expose `localhost:8000` and `localhost:5173` directly

Bring up `compose-proxy.yml` (Traefik) as part of the normal dev stack, same
as production — `api` carries Traefik labels unconditionally, so Traefik
routes to it whether or not `compose.dev.yml` is layered on top. `cap` also
has Traefik labels, but the `cap` service itself is profile-gated (off by
default) — set `LABNEXUS_SERVER_CAP_ENABLED=true` if you want `/cap` reachable
through Traefik too. That flag drives the profile on its own; there is no
separate profile name to add.
It's a separate Compose project (owns `traefik-shared`), so none of this
touches hot reload; Vite and Uvicorn behave exactly as if it weren't running.

```bash
docker compose -f compose-proxy.yml up -d                         # first: owns traefik-shared
docker compose -f compose.yml -f deploy/compose.dev.yml up --build
```

The mail stack (`compose-mail.yml`) is still not part of normal dev — it's
optional and aimed at advanced/production use even in Quick Start. Bring it up
separately only if you're testing real email delivery; see
[Mail (optional, advanced)](#6-mail-optional-advanced).

### Start the dev stack

```bash
docker compose -f compose-proxy.yml up -d
docker compose -f compose.yml -f deploy/compose.dev.yml up --build
```

| Service  | URL                   | Hot reload |
|----------|-----------------------|------------|
| Backend  | http://localhost:8000 | Yes        |
| Frontend | http://localhost:5173 | Yes        |
| Postgres | localhost:5432        | —          |
| Traefik → `api`/`cap` | https://127.0.0.1/... (see caveats below) | N/A |

**Hot reload**

- **Vite** runs in the `ui_dev` Docker stage; `./ui` is bind-mounted for HMR.
- **Proxy** paths are in [`ui/vite.config.ts`](ui/vite.config.ts). Docker sets `VITE_API_PROXY_TARGET=http://api:8000`.
- **API** reloads when Python files change (`LABNEXUS_SERVER_RELOAD=True`).

**What Traefik does and doesn't cover in dev**

- **Use `http://localhost:5173` for the app itself.** `web` (nginx, the
  Traefik-routed SPA/`web` catch-all) is gated behind `COMPOSE_PROFILES=prod`,
  and the Vite dev container (`ui_dev`) carries no Traefik labels — Traefik
  never serves the frontend in dev. What it *does* route, unconditionally, is
  `/api`, `/auth`, `/users`, `/captcha`, `/staticz`, etc. → `api`, same rule
  set as production. `/cap` → `cap` too, but only once
  `LABNEXUS_SERVER_CAP_ENABLED=true` (it's off by default — see
  [CapJS / CAPTCHA setup](#capjs--captcha-setup)). That's useful for testing
  CapJS, the security-response-header middleware, or the Traefik path-split
  rule itself without a full prod build.
- **HTTPS will not come up cleanly for `127.0.0.1`.** `compose-proxy.yml`'s
  ACME config (TLS-ALPN-01) is pinned to the production mail domain
  (`POSTAL_WEB_HOST`/`POSTAL_TRACK_HOST`) and will not — and is not meant to —
  get Let's Encrypt to issue a certificate for a loopback address. Traefik
  falls back to its own self-signed default cert for `127.0.0.1`, so
  `https://127.0.0.1/api/...` works but the browser (or `curl`) flags it as
  untrusted; use `curl -k` or click through the browser warning.
- **Plain `:80` always redirects to `:443`** (`compose-proxy.yml`'s global
  `web` → `websecure` redirect), so hit `https://…` directly rather than
  expecting content back on port 80.
- `ACME_EMAIL` must still be set in `.env` even in dev — Traefik refuses to
  start without it, regardless of whether ACME actually succeeds for the host
  you're using.

See [Routing — Development](#development-request-routing) for the Vite/API
request-flow diagram (Traefik is not shown there since it's not in the
critical path for normal frontend work) and
[Routing — Production](#production--traefik-path-split-routing) for the
path-split rules Traefik applies here too.

### Run without rebuilding

```bash
docker compose -f compose-proxy.yml up -d
docker compose -f compose.yml -f deploy/compose.dev.yml up
```

---

## Routing

How HTTP requests are routed in development vs production.

Keep [`ui/vite.config.ts`](ui/vite.config.ts) proxy paths in sync with `LABNEXUS_TRAEFIK_API_PATH_RULE` in `.env` / [`production_example.env`](production_example.env).

Diagram labels use a consistent two-line pattern: **service / role** on the first line, **port or path** on the second.

---

### Development request routing

Dev exposes **two entry points for day-to-day work** — the browser uses Vite
on `:5173`, which proxies API paths inside Docker. `compose-proxy.yml`
(Traefik) also runs as part of the standard dev stack (see
[Development with Docker](#development-with-docker)) and routes `/api`,
`/auth`, `/users`, `/captcha`, `/staticz`, etc. to `api` and `/cap` to `cap`
the same way it does in production — but nothing below depends on it, so it's
omitted from this diagram; normal frontend work never touches it.

```mermaid
flowchart TB
    REQ[Browser request]

    subgraph Host["Host localhost"]
        VITE["ui_dev / Vite HMR<br/>port 5173"]
        API["api / FastAPI reload<br/>port 8000"]
        CAP["cap / CapJS<br/>port 3333"]
    end

    REQ -->|UI assets HMR routes| VITE
    REQ -->|API direct access| API
    REQ -->|Cap admin optional| CAP

    VITE -->|proxy /api /auth /users| API
    VITE -->|proxy /captcha /staticz| API
    VITE -->|proxy /cap stripped| CAP
    API --> DB[(PostgreSQL)]
```

#### Dev proxy table (Vite → backend)

| Path prefix | Target | Notes |
|-------------|--------|-------|
| `/api` | `http://api:8000` | WebSocket upgrade enabled (`ws: true`) |
| `/auth` | `http://api:8000` | OAuth, JWT/cookie auth |
| `/users` | `http://api:8000` | User management |
| `/captcha` | `http://api:8000` | CapJS verification |
| `/staticz` | `http://api:8000` | FastAPI static files |
| `/cap` | `http://cap:3000` | Prefix stripped (`/cap/foo` → `/foo`); only resolves once `cap` is running — see below |

`cap` is gated behind the `cap` Compose profile (its Valkey store is the shared, always-on `valkey` service) and CapJS
is off by default (`LABNEXUS_SERVER_CAP_ENABLED=false`), so out of the box
`/api/captcha`/`/cap` routes exist but the `cap` container isn't running —
`/captcha/config` just reports `enabled: false` and the frontend never
mounts the widget. See [CapJS / CAPTCHA setup](#capjs--captcha-setup).

**Not proxied by Vite** — reach the API directly at `http://localhost:8000`:

`/echo` · `/dummy` · `/devdocs` · `/health`

#### Dev request sequence

```mermaid
sequenceDiagram
    participant Browser
    participant Vite as Vite 5173
    participant API as FastAPI 8000
    participant Cap as CapJS 3000

    Note over Browser,Cap: SPA page load
    Browser->>Vite: GET /dash/canvas
    Vite-->>Browser: index.html and HMR

    Note over Browser,Cap: API call
    Browser->>Vite: GET /api/workspaces
    Vite->>API: proxy request
    API-->>Vite: JSON
    Vite-->>Browser: JSON

    Note over Browser,Cap: WebSocket
    Browser->>Vite: WS /api/ws
    Vite->>API: upgrade
    API-->>Browser: stream

    Note over Browser,Cap: CAPTCHA
    Browser->>Vite: POST /cap
    Vite->>Cap: POST stripped prefix
    Cap-->>Browser: challenge
```

---

### Production — Traefik path-split routing

Production uses a **single hostname** (`LABNEXUS_SERVER_TRAEFIK_HOST`). Traefik terminates TLS and splits traffic by path prefix and router priority.

The `cap` router/backend below only exists once
`LABNEXUS_SERVER_CAP_ENABLED=true` (off by default) — see
[CapJS / CAPTCHA setup](#capjs--captcha-setup). Without it, `/cap` simply has
no backend to route to; nothing else in this diagram is affected.

```mermaid
flowchart TB
    Browser["Browser<br/>https TRAEFIK_HOST"]

    subgraph Entry["Traefik entrypoints"]
        HTTP["web port 80"]
        HTTPS["websecure port 443"]
        HTTP -->|301 redirect| HTTPS
    end

    subgraph Routers["Routers same Host"]
        R_API["labnexus_api_secure<br/>priority 100"]
        R_CAP["cap<br/>PathPrefix /cap"]
        R_WEB["labnexus_web_secure<br/>priority 1"]
    end

    subgraph Backends["Backends"]
        API["api / FastAPI<br/>port 8000"]
        CAP_SVC["cap / CapJS<br/>port 3000"]
        NGINX["web / nginx<br/>port 80"]
    end

    Browser --> HTTPS
    HTTPS --> R_API
    HTTPS --> R_CAP
    HTTPS --> R_WEB
    R_API --> API
    R_CAP -->|cap-strip middleware| CAP_SVC
    R_WEB --> NGINX
```

#### Traefik routing decision

```mermaid
flowchart TD
    START(["Request<br/>Host TRAEFIK_HOST"])

    START --> TLS{"HTTPS on 443?"}
    TLS -->|port 80 only| REDIR[Redirect to HTTPS]
    TLS -->|port 443| MATCH{Path match?}
    REDIR --> MATCH

    MATCH -->|PathPrefix cap| CAP["cap port 3000<br/>StripPrefix"]
    MATCH -->|API rule p100| API["api port 8000<br/>FastAPI"]
    MATCH -->|catch-all p1| WEB["web port 80<br/>nginx SPA"]

    API --> API_PATHS["/api /auth /users<br/>/captcha /staticz<br/>/echo /dummy /devdocs<br/>/health"]
    WEB --> SPA["/ /dash /login<br/>/myfiles /assets"]
```

#### Production API path rule

Configured via `LABNEXUS_TRAEFIK_API_PATH_RULE`:

```text
Host(`LABNEXUS_SERVER_TRAEFIK_HOST`) &&
  (PathPrefix(`/api`)     ||
   PathPrefix(`/auth`)    ||
   PathPrefix(`/users`)   ||
   PathPrefix(`/captcha`) ||
   PathPrefix(`/staticz`) ||
   PathPrefix(`/echo`)    ||
   PathPrefix(`/dummy`)   ||
   PathPrefix(`/devdocs`) ||
   Path(`/health`))
```

| Router | Priority | Match | Backend | Port |
|--------|----------|-------|---------|------|
| `labnexus_api_secure` | **100** | API path rule above | `api` | 8000 |
| `cap` | default | `PathPrefix(/cap)` + strip prefix | `cap` | 3000 |
| `labnexus_web_secure` | **1** | Host only (catch-all) | `web` | 80 |

Higher priority wins when multiple routers match the same host.

#### nginx SPA routing

The `web` service serves the Vite production build from the `ui-dist` volume. React Router handles client-side paths.

```mermaid
flowchart TD
    TRAEFIK["Traefik<br/>non-API request"] --> NGINX["nginx port 80"]

    NGINX --> ASSETS{assets path?}
    ASSETS -->|yes| STATIC["Hashed bundle<br/>cache 1y immutable"]
    ASSETS -->|no| SPA{File exists?}
    SPA -->|yes| FILE[Static file]
    SPA -->|no| INDEX["index.html<br/>React Router"]
```

---

### Application routes (both environments)

#### Frontend — React Router

Handled **client-side** after `index.html` loads. In prod via nginx; in dev via Vite.

```mermaid
flowchart TB
    subgraph Public["Public routes"]
        HOME["/"]
        LOGIN["/login /register /reset<br/>/reverify /verify/resend"]
        DOCS["/docs /prober /refs"]
        TOKENS["/verify/:token<br/>/recovery/:token<br/>/workspaces/claim/:token"]
    end

    subgraph Auth["Protected PrivateRoute"]
        DASH["/dash<br/>import canvas export"]
        FILES["/myfiles"]
        SETTINGS["/settings/:tab"]
        ADMIN["/admin admin only"]
    end

    subgraph OAuthUI["OAuth UI"]
        OAUTH["/auth/:provider"]
    end

    HOME --> LOGIN
    LOGIN --> DASH
    DASH --> FILES
```

#### Backend — FastAPI

All routers mount on the `api` service:

```mermaid
flowchart TB
    FASTAPI["FastAPI api:8000"]

    FASTAPI --> MON["/health"]
    FASTAPI --> REST["/api REST<br/>CAPTCHA middleware"]
    FASTAPI --> WS["/api WebSockets"]
    FASTAPI --> SCRAPER["/api Scraper"]
    FASTAPI --> SEARCH["/api Search"]
    FASTAPI --> USERS["/users"]
    FASTAPI --> ADMIN["/api/admin<br/>admin only"]
    FASTAPI --> AUTH["/auth<br/>JWT cookie OAuth"]
    FASTAPI --> CAPTCHA["/captcha"]
    FASTAPI --> ECHO["/echo"]
    FASTAPI --> DUMMY["/dummy"]
    FASTAPI --> DOCS["/devdocs dev only"]
    FASTAPI --> STATIC["/staticz StaticFiles"]
```

---

### Dev vs prod — routing contract

```mermaid
flowchart TB
    subgraph Contract["Paths must stay aligned"]
        VITE_PROXY["ui/vite.config.ts<br/>server.proxy"]
        TRAEFIK_RULE["LABNEXUS_TRAEFIK_API_PATH_RULE<br/>production_example.env"]
    end

    VITE_PROXY <-->|sync on change| TRAEFIK_RULE
    VITE_PROXY --> PATHS["/api /auth /users<br/>/captcha /staticz"]
    TRAEFIK_RULE --> PATHS_PLUS["/echo /dummy<br/>/devdocs /health"]
```

| Concern | Development | Production |
|---------|-------------|------------|
| Entry URL | `http://localhost:5173` (UI) · `http://localhost:8000` (API) | `https://<TRAEFIK_HOST>` (single host) |
| Reverse proxy | Vite dev proxy | Traefik · TLS + path-split |
| Frontend delivery | Vite HMR (`ui_dev` stage) | `ui` build → `ui-dist` → nginx `web` |
| API delivery | Direct `:8000` or Vite proxy | Traefik → `api:8000` |
| CAPTCHA | Vite `/cap` → `cap:3000` | Traefik `/cap` → `cap:3000` (strip prefix) |
| SPA fallback | Vite dev server | nginx `try_files → index.html` |
| Hot reload | `LABNEXUS_SERVER_RELOAD=True` | Static build · no reload |

#### End-to-end production sequence

```mermaid
sequenceDiagram
    participant Browser
    participant Traefik
    participant Nginx as nginx web
    participant API as FastAPI api
    participant DB as PostgreSQL

    Note over Browser,DB: SPA navigation
    Browser->>Traefik: GET /dash/canvas
    Traefik->>Nginx: catch-all p1
    Nginx-->>Browser: index.html

    Browser->>Traefik: GET /assets/index-abc.js
    Traefik->>Nginx: static asset
    Nginx-->>Browser: JS bundle

    Note over Browser,DB: API call
    Browser->>Traefik: GET /api/workspaces
    Traefik->>API: API rule p100
    API->>DB: query
    DB-->>API: rows
    API-->>Browser: JSON

    Note over Browser,DB: Auth OAuth
    Browser->>Traefik: GET /auth callback
    Traefik->>API: /auth prefix
    API-->>Browser: Set-Cookie redirect
```

#### Operational notes

| Topic | Detail |
|-------|--------|
| Start commands | Dev: `docker compose -f compose-proxy.yml up -d` then `docker compose -f compose.yml -f deploy/compose.dev.yml up --build` · Prod: same proxy step, then `docker compose up --build` with `COMPOSE_PROFILES=prod` · plus `docker compose -f compose-mail.yml up -d` for mail (optional/advanced either way — see [Mail (optional, advanced)](#6-mail-optional-advanced)) |
| Compose layout | `compose-proxy.yml` (Traefik) · `compose.yml` (app) · `compose-mail.yml` (Postal) · `compose-allinone.yml` (all three via `include:`) |
| New API prefix | Update `ui/vite.config.ts`, `LABNEXUS_TRAEFIK_API_PATH_RULE`, and Traefik labels in `compose.yml` |
| `/auth` duality | Infrastructure routes `/auth/*` to FastAPI; OAuth callbacks are handled by the backend auth router |

---

## Security

### Trusted reverse proxy

Client IP resolution (`web/middleware/geoip.py:get_client_ip`) drives anonymous-token
IP binding, CAPTCHA region checks, session geolocation, and rate limiting. Because
`X-Forwarded-For` / `X-Real-IP` are attacker-controllable, the app trusts them only
under an explicit contract:

- **`LABNEXUS_SERVER_TRUSTED_PROXY_COUNT`** (int, default `0`) — the number of trusted
  proxy hops in front of the app. With Traefik as the single hop, set `1`. The resolver
  then takes the entry `COUNT` positions **from the right** of the `X-Forwarded-For`
  chain (trusted proxies append rightward; anything further left is attacker-prependable).
- **`LABNEXUS_SERVER_TRUSTED_PROXY_IPS`** (JSON array of IPs/CIDRs, default `[]`) — when
  non-empty, forwarded headers are honored only if the direct socket peer matches one of
  these (e.g. the Docker/Traefik network `["172.16.0.0/12"]`).
- **Fail closed:** when `COUNT` is `0`, forwarded headers are ignored entirely and the
  direct socket peer IP is used. A misconfigured deployment therefore degrades to "no
  GeoIP / bind to the proxy IP" rather than accepting spoofed values.
- **`LABNEXUS_SERVER_FORWARDED_ALLOW_IPS`** (default `127.0.0.1`) — the ASGI-layer
  (uvicorn/gunicorn `forwarded_allow_ips`) allow-list, kept scoped to the proxy network
  and never `*`. `proxy_headers` stays disabled so `request.client` remains the true
  socket peer; the app-level resolver above is authoritative.

Verified by `labnexus_server/tests/test_client_ip.py`. See defaults in
`production_example.env`.

### Password policy

[`labnexus_server/password_policy.py`](labnexus_server/password_policy.py) is the single
source of truth for what counts as an acceptable password.
`UserManager.validate_password` delegates to it, so it applies to **every** path that
sets one — `POST /auth/register`, `PATCH /users/me`, reset-by-token, and the admin
`POST /api/admin/users/{id}/set-password`. Before this, `fastapi-users`' default
`validate_password` was a no-op and the 8-character rule lived only in the React client,
so calling the API directly registered accounts with a 1-character password.

A password must:

| Rule | Constant |
|---|---|
| Be at least 8 characters | `MIN_LENGTH` |
| Be at most 128 characters (Argon2/bcrypt truncate; unbounded input is a cheap CPU burn) | `MAX_LENGTH` |
| Use at least 3 of {lowercase, uppercase, digit, symbol} | `REQUIRED_CHARACTER_CLASSES` |
| Use at least 5 distinct characters | `MIN_DISTINCT_CHARACTERS` |
| Not start or end with whitespace | — |
| Not contain the account's email, its local part, or the first domain label | — |
| Not reduce to a blocked root word after un-leetspeak and stripping decoration | `_BLOCKED_ROOTS` |

The last rule is what makes an 8-character minimum defensible against guessing: the root
check normalises before comparing, so `P@ssw0rd2024`, `Qwerty123!` and `LabNexus2026!`
are all rejected as `password`, `qwerty` and `labnexus`. Rejections come back as
`{"detail": {"code": "...INVALID_PASSWORD", "reason": "<which rule>"}}`; the UI shows
`reason` verbatim rather than duplicating the rules in TypeScript, so the two cannot drift.

**Operational note:** `LABNEXUS_SERVER_ADMIN_PASSWORD` must satisfy the policy. If it does
not, `ensure_admin_user` logs the reason and **skips creating the admin** rather than
giving the most privileged account the weakest credential on the system; the process
stays up so you can fix the variable and restart.

**Who must prove they know the current password:** `UserManager.update` demands
`current_password` only for *self-service* changes (`safe=True`, i.e. `PATCH /users/me`),
which is the case the check exists for — a stolen session cookie must not be enough to
change the account's email or password. Privileged callers (`safe=False`: the admin
set-password endpoint and the startup bootstrap) are exempt; they are authorised as
admins rather than as the account's owner and cannot know its current password. They are
exempt from proving ownership only, never from the policy above.

Verified by [`labnexus_server/tests/test_password_policy.py`](labnexus_server/tests/test_password_policy.py)
and [`test_auth_management.py`](labnexus_server/tests/test_auth_management.py).

### Login brute-force protection

[`web/middleware/login_throttle.py`](labnexus_server/web/middleware/login_throttle.py)
throttles every password and second-factor route: `/auth/login` (the MFA-aware route
the UI uses), the stock `/auth/cookie/login` and `/auth/jwt/login`, and
`/auth/mfa/challenge`. Before this, twenty wrong passwords in a row drew no delay, no
lockout and no CAPTCHA, and the correct password succeeded immediately afterwards.

It is deliberately **not** `SlidingWindowRateLimiter`. That one counts *requests*, which
is right for an expensive endpoint but wrong here: it would throttle a busy lab's
successful logins as hard as an attacker's misses. This one counts **failures**, clears
them on success, and escalates — so an attacker's cost doubles while a user who mistypes
twice notices nothing.

Every attempt is scored against two independent scopes, so neither one host working
through many accounts nor many hosts working through one account stays under the limit:

| Scope | Escalates to | Why |
|---|---|---|
| Client IP | `LOGIN_LOCKOUT_MAX_SECONDS` (1 h) | The attacker's own resource; locking it out costs no legitimate user anything they cannot avoid. |
| Account | `LOGIN_ACCOUNT_LOCKOUT_MAX_SECONDS` (5 min) | The **victim's** resource. Anyone who knows an email can fail logins against it on purpose, so a long escalating lockout here would swap a brute-force hole for an account denial-of-service one. |

A lockout answers `429` with a `Retry-After` header; the UI reads it and tells the user
how long to wait instead of "check your credentials", which would only have them retry
and extend the lockout. `LOGIN_NO_PASSWORD` and `LOGIN_USER_NOT_VERIFIED` are *not*
counted as failures — they are returned without testing the password, so they are no
guessing oracle, and counting them would punish OAuth-only and unverified users.

`/auth/mfa/challenge` gets its own budget (`MFA_MAX_FAILURES`): a second factor is six
digits, so unlimited guesses would undo the factor for anyone whose password is known.

**Still open from finding #4:** requiring a CAPTCHA after N failures. `require_captcha_valid`
keys off an authenticated user, so it cannot gate an unauthenticated login without new
frontend work. **Also note:** state is per-process, exactly like `rate_limit.py` — under
multiple Gunicorn workers the effective budget is multiplied by the worker count. That
still bounds online guessing by orders of magnitude; back it with Redis for an exact
global budget.

Verified by [`labnexus_server/tests/test_login_throttle.py`](labnexus_server/tests/test_login_throttle.py).

### Workspace sharing is owner-only

`POST /api/workspaces/share` mints a share token and emails the raw secret to a
caller-supplied address. The token is committed **before** the email is sent, so the grant
exists even when delivery fails — which means authorisation has to happen before the DAO is
reached, not after. Two checks enforce that:

- [`web/api/rest/access.py:require_workspace_owner`](labnexus_server/web/api/rest/access.py)
  gates the endpoint. It is stricter than `require_workspace_access(require_edit=True)`:
  holding edit rights on a workspace is not the right to hand those rights to someone else,
  and it matches `POST /api/workspaces/revoke`, which was already owner-only.
- `WorkSpaceDAO.generate_share_token` takes an `owner_id` and re-checks it, raising
  `WorkspaceOwnershipError` (surfaced as `403`) before writing anything.

Verified by [`labnexus_server/tests/test_workspace_share_acl.py`](labnexus_server/tests/test_workspace_share_acl.py).

### Security response headers

`web/middleware/security_headers.py` (registered in `web/application.py:get_app`) is the
single source of truth for security headers on every FastAPI response, in dev and prod:
`Content-Security-Policy`, `X-Content-Type-Options: nosniff`,
`Referrer-Policy: strict-origin-when-cross-origin`,
`Permissions-Policy: camera=(), microphone=(), geolocation=()`, `X-Frame-Options: DENY`,
plus `Strict-Transport-Security` (emitted only outside dev — never on `http://localhost`).
Clickjacking is blocked at the CSP level via `frame-ancestors 'none'` with
`X-Frame-Options: DENY` for older-client parity.

- **CSP scope:** the policy accommodates the SPA, the CapJS widget and its `/cap`
  endpoints (same-origin), 3Dmol and CapJS WebAssembly (`script-src 'wasm-unsafe-eval'`),
  the inline styles Vite/shadcn emit (`style-src 'unsafe-inline'`), external chemistry
  imagery such as RHEA diagrams (`img-src … https:`), and OAuth redirects (top-level 302
  navigations, which CSP does not block). Fonts (Instrument Sans, IBM Plex Mono) are
  self-hosted via `@fontsource` and bundled into `/assets`, so `font-src 'self'` needs no
  Google Fonts exception and first paint makes no third-party request.
- **Rollout:** CSP ships as `Content-Security-Policy-Report-Only` by default. Confirm the
  report log is clean across the app, CapJS challenge, 3Dmol render, and OAuth flows, then
  set **`LABNEXUS_SERVER_CSP_ENFORCE=true`** to enforce.
- **No inline scripts:** `script-src` carries no nonce or hash, so `ui/index.html` must stay
  free of inline `<script>` blocks. `window.CAP_CUSTOM_WASM_URL` (the CapJS solver's WASM
  location) is set from the bundle in `ui/src/cap-wasm-url.ts`, imported first by
  `main.tsx`, for exactly this reason.
- **CapJS "Instrumentation" must be off for the site key.** With it on, the Cap server sends
  a per-challenge script that the widget runs inside an inline `srcdoc` iframe; the iframe
  inherits the page CSP, `script-src 'self'` blocks it, and every solve fails with
  `[cap] Instrumentation failed` once CSP is enforced. The hash changes per challenge, so it
  cannot be allow-listed. Turn it off in the Cap dashboard (`:3333`, key settings) — the
  standalone server's default is off. Verified: with instrumentation off, the widget solves
  under the enforced production policy with zero violations; with it on, it cannot.
- **Defense in depth:** the nginx-served SPA (which the app middleware cannot reach) is
  covered by a mirrored Traefik `headers` middleware on the `web` router in `compose.yml`;
  keep it in lockstep with the app policy. Set `LABNEXUS_SERVER_SECURITY_HEADERS_ENABLED=false`
  to disable the app middleware.

Verified by `labnexus_server/tests/test_security_headers.py`.

### CORS

No `CORSMiddleware` is registered, and that is intentional, not an oversight. Both
supported topologies are same-origin:

- **Dev:** the browser talks to Vite (`:5173`), which proxies `/api`, `/auth`, `/users`,
  etc. to FastAPI (`:8000`) server-side (see [Dev proxy table](#dev-proxy-table-vite--backend)) —
  the browser never makes a cross-origin request to the API.
- **Prod:** Traefik path-splits a single hostname (`LABNEXUS_SERVER_TRAEFIK_HOST`) between
  the API and the nginx-served SPA (see [Production — Traefik path-split routing](#production--traefik-path-split-routing)) —
  again one origin from the browser's perspective.

Since auth is cookie-based (`fastapiusersauth`, 12h JWT), an accidental
`allow_origins=["*"]` combined with `allow_credentials=True` would let any third-party
site ride the user's session. **If a future deployment serves the frontend from a
different origin than the API** (e.g. a separately hosted SPA, a mobile app origin, or a
public API for external integrations), it must add `CORSMiddleware` explicitly, scoped to
an exact allow-list of trusted origins — never a wildcard while cookies/credentials are in
play — rather than relying on the current same-origin assumption silently continuing to hold.

---

## Error tracking (Sentry)

LabNexus integrates the [Sentry](https://sentry.io) SDK on both sides of the stack for
error tracking and (optionally) performance tracing. The integration is **off by default**
— nothing is sent anywhere until a DSN is configured — so existing dev/test workflows are
unaffected either way.

### What's wired up

- **Backend** — [`labnexus_server/sentry.py:init_sentry()`](labnexus_server/sentry.py) runs
  first thing in [`web/application.py:get_app()`](labnexus_server/web/application.py), once
  per Gunicorn worker (i.e. after fork — the correct point to initialize the SDK under a
  forking server, and also covers the `uvicorn --reload` dev path since it calls the same
  factory). It registers `StarletteIntegration` + `FastApiIntegration` (request context,
  unhandled-exception capture, optional tracing) and `LoguruIntegration` (`loguru` calls at
  `ERROR`+ become Sentry events; `INFO`+ become breadcrumbs attached to the next event).
- **Frontend** — [`ui/src/main.tsx`](ui/src/main.tsx) calls `Sentry.init()` only when
  `VITE_SENTRY_DSN` is set, and wraps `<App />` in a top-level `Sentry.ErrorBoundary` so an
  uncaught render error is reported and shows a "Something went wrong" / reload prompt
  instead of a blank white page.
- Backend and frontend report to **separate Sentry projects** (Python vs. React) — use two
  different DSNs, not the same one twice.
- Events are tagged by environment automatically: the backend uses
  `LABNEXUS_SERVER_ENVIRONMENT` (`dev` / anything else), the frontend uses Vite's built-in
  `import.meta.env.MODE` (`development` / `production`). Dev and prod can safely report to
  the same Sentry project and stay distinguishable by that tag.

### Enabling it

1. Create a Sentry project for the backend (Python/FastAPI) and one for the frontend
   (React), and copy each project's DSN.
2. Set in `.env` (see `development_example.env` / `production_example.env` for the full,
   already-uncommented block):

   ```bash
   LABNEXUS_SERVER_SENTRY_DSN="https://<key>@o0.ingest.sentry.io/<project>"
   LABNEXUS_SERVER_SENTRY_TRACES_SAMPLE_RATE=0.1   # 0 disables performance tracing
   LABNEXUS_SERVER_SENTRY_PROFILES_SAMPLE_RATE=0.0
   LABNEXUS_SERVER_SENTRY_SEND_DEFAULT_PII=false   # only enable if your data policy allows it

   VITE_SENTRY_DSN="https://<key>@o0.ingest.sentry.io/<project>"
   VITE_SENTRY_TRACES_SAMPLE_RATE=0.1
   ```

3. Apply the change:
   - **Backend** — restart the `api` service (or the native dev process); `init_sentry()`
     picks up the new settings the next time `get_app()` runs.
   - **Frontend** — `VITE_*` vars are read at **build / dev-server start time**, not at
     runtime, so a running `npm run dev` needs a restart and a prod deployment needs a
     rebuild. In Docker both the `ui` build service and the dev-mode `ui` service load
     `.env` via `env_file` ([`compose.yml`](compose.yml), merged into
     [`deploy/compose.dev.yml`](deploy/compose.dev.yml)), so `docker compose up --build ui`
     (prod) or restarting the dev stack (dev) is enough — no separate `ui/.env` to maintain.

Leaving either DSN empty keeps that side of the SDK completely inert (no network calls, no
overhead), which is why both example env files ship the same variables uncommented but
blank rather than commented out — filling in a DSN is the only thing that activates it.

### Verifying it works

- **Backend**: with `LABNEXUS_SERVER_SENTRY_DSN` set, run
  `uv run python -c "from labnexus_server.sentry import init_sentry; init_sentry(); import sentry_sdk; sentry_sdk.capture_message('test event')"`
  and confirm the event lands in the backend Sentry project. Raising inside any endpoint
  works the same way once the server is running.
- **Frontend**: with `VITE_SENTRY_DSN` set and the dev server (or a prod build) running,
  throw inside any component — the `Sentry.ErrorBoundary` fallback should render locally and
  the event should appear in the frontend Sentry project.

---

## FAQ

### Why didn't the `web` (nginx) container start?

Because `COMPOSE_PROFILES=prod` was not set. Both `web` (nginx) and the `ui` build container it depends on are declared with `profiles: ["prod"]` in [`compose.yml`](compose.yml). Compose **silently skips** any profiled service unless that profile is active — no error, no container. Running a plain `docker compose up` therefore starts only the profile-less services (`api`, `db`) and quietly omits `ui` and `web` — and also `cap`, which is gated on `LABNEXUS_SERVER_CAP_ENABLED` (see [CapJS / CAPTCHA setup](#capjs--captcha-setup)).

Symptom: `docker compose ps` shows the backend stack but no `web`/`ui`, and every non-API route (the SPA itself) returns a Traefik **404** — the catch-all router that points at `web:80` has no backend to route to.

Fix — activate the profile with any of:

```bash
echo 'COMPOSE_PROFILES=prod' >> .env      # persistent (already in production_example.env)
docker compose up --build

# or, one-off without editing .env:
COMPOSE_PROFILES=prod docker compose up --build
docker compose --profile prod up --build
```

Because `web` has `depends_on: ui (condition: service_completed_successfully)`, activating the profile runs the Vite build to completion first, then starts nginx against the freshly populated `ui-dist` volume. After changing frontend code, re-run the build container to refresh that volume: `docker compose --profile prod up --build ui`.

### Why does the `ui` container exit in production?

It is an **ephemeral build step**: `npm run build` writes to the `ui-dist` volume, then the container stops. The `web` (nginx) service serves those files.

### Does `npm run build` start an HTTP server?

No. It runs `vite build` and outputs static files. Production HTTP is handled by the `web` container behind Traefik.

### Which URL should I open?

| Mode | Frontend | Backend |
|------|----------|---------|
| Dev (`compose.yml` + `deploy/compose.dev.yml`) | http://localhost:5173 | http://localhost:8000 |
| Prod (`COMPOSE_PROFILES=prod`) | `https://<LABNEXUS_SERVER_TRAEFIK_HOST>` | Same host (API paths routed by Traefik) |

### How do API requests reach the backend?

- **Dev:** Vite proxies `/api`, `/auth`, `/users`, etc. (see `ui/vite.config.ts`).
- **Prod:** Traefik path-split sends API prefixes to `api:8000` and other paths to `web`. Keep `LABNEXUS_TRAEFIK_API_PATH_RULE` in `.env` aligned with the Vite proxy list.

### Why is Traefik (`compose-proxy.yml`) running in dev if I use Vite on `:5173`?

It's part of the standard dev stack (see
[Development with Docker](#development-with-docker)), but it's not in the
critical path for frontend work — keep using `:5173`. Bringing it up lets you
exercise the same path-split routing, TLS, and security-header middleware
production uses, without a full prod build; that's mainly useful for testing
CapJS or the Traefik rules themselves. Expect two dev-only quirks: no real
cert for `127.0.0.1`/`localhost` (self-signed fallback, ACME is pinned to the
production mail domain) and `:80` always redirecting to `:443`.

### Do I need the mail stack (`compose-mail.yml`) running?

No — it's optional and aimed at advanced/production use. The app runs fully
without it; mail-dependent flows (registration verification, password reset,
workspace share links, anonymous-access admin alerts) just no-op or return
`503` with no SMTP configured. See
[Mail (optional, advanced)](#6-mail-optional-advanced) and
[Email and notifications](#email-and-notifications).

---

### Sizing the API and static tiers

The production defaults are sized for the reference host — an **Intel i7-4790K
(4 cores / 8 threads), 8 GB RAM, SSD** — running the *whole* stack on one box:
Traefik, the API, nginx, CapJS + Valkey, PostgreSQL and the mail tier
(`compose-mail.yml`). Nothing here is a hard limit; it is a budget.

| Tier | Setting | Value | Where |
|---|---|---|---|
| API | Gunicorn workers | `4` — one per physical core | `LABNEXUS_SERVER_WORKERS_COUNT` (`compose.yml` default, override in `.env`) |
| API | worker recycling | `max_requests=1000` ± 100 | `gunicorn_runner.py` |
| API | heartbeat / graceful timeout | `120 s` / `30 s` | `gunicorn_runner.py` |
| API | keep-alive to Traefik | `15 s` | `gunicorn_runner.py` (`timeout_keep_alive`) |
| web | nginx workers × connections | `2 × 2048` | `deploy/nginx/nginx.conf` |
| web | gzip, sendfile, open_file_cache | on | `deploy/nginx/nginx.conf` |
| web | access log | off (Traefik logs) | `deploy/nginx/nginx.conf` |

**Why 4 workers, not `2–4 × CPU`.** Each worker is a full copy of the app —
about 350 MB RSS after import (PyEnzyme, pandas, the plate parsers) and more
once it has served a few uploads. Four workers is roughly 1.5–2 GB, which
leaves 8 GB with room for PostgreSQL (~0.5 GB), Postal + MariaDB + RabbitMQ
(~1.5–2 GB), `mailserver` (ClamAV/rspamd are off) and page cache for the
SSD. The uvicorn workers are async, so four of them already hold far more
concurrent connections than the box can serve; the reason to have several at
all is that CPU-bound work (OMEX parsing, plate-reader files, kinetic fits)
blocks one worker's event loop. Workers are recycled after ~1000 requests so
memory growth from those parses stays bounded. Going to 8 workers on this
host would trade page cache for idle interpreter copies and start swapping
under a mail burst.

**Connections.** SQLAlchemy's default pool is 5 + 10 overflow per worker, so
4 workers can hold 60 PostgreSQL connections, under the container's default
`max_connections = 100`. If you raise the worker count past 6, either shrink
the pool or put PgBouncer in front of the database.

**More than one worker needs the backplane.** Gunicorn workers are separate
processes, and each only holds the WebSocket connections it accepted. Fan-out
between them goes through Valkey (`LABNEXUS_SERVER_REDIS_URL`, set by
`compose.yml` to the always-on `valkey` service). Startup refuses to run
`LABNEXUS_SERVER_WORKERS_COUNT > 1` without it rather than let collaborators
on different workers silently diverge. See
[Cross-worker backplane](#cross-worker-backplane-startup-guard-and-revision-poll).

**Per-process throttles.** `login_throttle.py` and `rate_limit.py` keep their
counters in worker memory, so the effective budget for a brute-force client is
the configured value × workers (4× with the default). This is documented under
[Security hardening](#security-hardening) and still bounds online guessing.
The messaging limits (invitations, messages) already use the shared Valkey
counter, so they are global; the login throttles can move there the same way
if an exact global budget matters.

**Why nginx gets only two workers.** It serves a few hundred static files
from page cache behind Traefik, which terminates TLS. Two workers with 2048
connections each saturate a gigabit link long before a core; `worker_processes
auto` would claim all eight threads and contend with the API and PostgreSQL.
`sendfile`, `tcp_nopush` and `open_file_cache` keep it zero-copy, gzip level 5
cuts the ~1 MB JS bundle about 3×, and `index.html` is served `no-cache` so a
new build is picked up on the next load while `/assets/*` stays immutable.

**Scaling down.** On a 2-core / 4 GB VPS set `LABNEXUS_SERVER_WORKERS_COUNT=2`
and leave everything else. **Scaling up** past 8 cores / 16 GB, raise workers
to the physical core count and revisit the pool and throttle notes above.
Several `api` containers behind Traefik work the same way as several workers:
they only need to share one Valkey.

### Cross-worker backplane, startup guard and revision poll

Live collaboration and messaging are WebSocket features, and a WebSocket is
owned by the one worker process that accepted it. With more than one worker
an edit saved on worker A would reach only the sockets on worker A. Three
mechanisms close that gap:

| Mechanism | Where | What it does |
|---|---|---|
| Valkey pub/sub backplane | [`communication/backplane.py`](labnexus_server/communication/backplane.py), [`communication/websockets.py`](labnexus_server/communication/websockets.py) | Every broadcast is delivered locally and published on `lnx:doc:<file_id>` / `lnx:user:<user_id>`; every worker subscribes to `lnx:*`, drops its own echoes (`origin` = worker id) and delivers the rest to its local sockets. Presence lives in sorted sets scored by time with a heartbeat every `presence_ttl / 3`, so viewer counts and "is online" are global and a crashed worker's entries expire on their own. Shared `INCR`-with-TTL counters back the messaging rate limits. |
| Startup guard | [`web/lifetime.py`](labnexus_server/web/lifetime.py) | `LABNEXUS_SERVER_WORKERS_COUNT > 1` without `LABNEXUS_SERVER_REDIS_URL` raises at startup, before any side effect. One worker with no URL uses an in-process backplane (`LocalBackplane`) and behaves exactly as before. The same hook serialises `alembic upgrade head` and the bootstrap rows behind a Postgres advisory lock so workers booting together cannot race the migration. |
| Client revision poll | [`ui/src/contexts/OmexContext.tsx`](ui/src/contexts/OmexContext.tsx) | Every WebSocket message, ack and save response carries the document `revision`. While a document is open the client probes `GET /api/enzymeml/{id}/revision` every 5 s (`REVISION_POLL_MS`; skipped while the tab is hidden or a write is in flight) and, if the server is ahead, fetches the document and **merges** it with any local edits not yet sent (the same three-way merge as a broadcast), with a "Document updated by a collaborator" notice when the view changed. A tab's own writes advance its known revision through their acks, so they never trigger it. This is the safety net for anything the socket path can lose: a reconnecting socket, a Valkey restart, a worker outside the backplane. |

Operationally: the backplane tolerates Valkey going away — publishes log a
warning and are dropped, presence falls back to the worker's own socket count,
the subscriber reconnects with backoff, and the Redis client retries commands
on stale pooled connections after a restart — and the poll reconverges the
clients meanwhile. Sockets are keyed per connection, so one person with several
tabs receives every broadcast in each tab and closing one tab never unregisters
another; presence is per person per worker, so viewer counts stay "people",
not "tabs".

### Direct messaging

`/messages` (sidebar entry with an unread badge) is a small contact-based
messaging service built on the user channel of the backplane, rendered with
the shadcn `Bubble` component. People find each other by **email invitation**,
designed so the service cannot be used to enumerate accounts:

- `POST /api/messages/contacts/invite` stores the lower-cased address and
  returns the same `202` text whether or not an account exists, with the same
  work done either way (the address is never looked up at invite time).
- The recipient is resolved lazily: an invite appears under "Requests for you"
  only for the signed-in user whose own email matches. The sender's list shows
  the address as pending until it is accepted, declined or cancelled, and a
  decline looks identical to an address that was never registered.
- Accepting creates a symmetric contact pair; only contacts can message each
  other (`403` otherwise), and removing a contact severs both directions.
- Invitations are limited to 20 per hour and messages to 60 per minute per
  user, counted in Valkey so the limit holds across workers.

Messages are stored in `messaging_messages` with a `read_at` stamp. Delivery
is push: `POST /api/messages/threads/{contact_id}` notifies both people's open
tabs over `/api/messages/ws` (any worker), the recipient's tab marks the thread
read when it is open, and the sender's bubbles flip from "sent" to "read".

## Native Deployment

> **Note:** parts of this section are outdated (Poetry, Python 3.11). Prefer Docker until native docs are updated.

### Prerequisites

| Tool       | Version | Notes                          |
|------------|---------|--------------------------------|
| Python     | 3.14+   | Required by `pyproject.toml`   |
| uv         | 0.9+    | Package manager (not Poetry)   |
| Node.js    | 20+     | Frontend toolchain             |
| npm        | 10+     | Ships with Node 22             |
| PostgreSQL | 13+     | Running and configured         |

### 1. Environment

```bash
cp development_example.env .env
# Edit .env with local DB credentials and secrets
```

### 2. Python dependencies

```bash
uv sync              # including dev dependencies
uv sync --no-dev     # production only
```

### 3. Database

```bash
docker run -p 5432:5432 \
  -e POSTGRES_PASSWORD=labnexus_server \
  -e POSTGRES_USER=labnexus_server \
  -e POSTGRES_DB=labnexus_server \
  postgres:16-bookworm
```

### 4. API server

```bash
uv run python -m labnexus_server
```

Default: http://localhost:8000. OpenAPI / Swagger in dev: `/devdocs`.

### 5. Frontend (`ui/`)

```bash
cd ui
npm install
npm run dev         # :5173, proxies API via vite.config.ts
npm run build       # static output → ui/dist/
npm run typecheck   # tsc -b (separate from production build)
```

Uses shadcn/ui (`ui/src/components/ui/`) and Tailwind CSS.

---

## Project Structure

```text
labnexus_server/
├── compose.yml                  # app stack   (project: labnexus)
├── compose-proxy.yml            # Traefik     (project: labnexus-proxy)
├── compose-mail.yml             # Postal + IMAP (project: labnexus-mail)
├── compose-allinone.yml         # all three via include: (project: labnexus)
├── Dockerfile
├── alembic.ini
├── .pre-commit-config.yaml
├── .github/workflows/tests.yml  # CI: ruff, mypy, pytest, ui typecheck/build
├── deploy/
│   ├── compose.dev.yml
│   ├── postal/                  # postal.yml, signing key, dumped TLS certs
│   ├── mailserver/data/         # docker-mailserver mail, state, logs, config
│   ├── traefik/dynamic/         # optional static routes (usually empty)
│   └── nginx/                   # static SPA config (web service)
├── ui/                          # official frontend (Vite + React 19)
│   ├── src/
│   │   ├── components/
│   │   ├── contexts/
│   │   └── hooks/
│   ├── package.json
│   └── vite.config.ts
├── labnexus_server/             # FastAPI backend
│   ├── db/
│   │   ├── dao/
│   │   ├── models/
│   │   └── migrations/
│   ├── web/
│   │   ├── api/
│   │   └── application.py
│   └── tests/
├── pyproject.toml
├── uv.lock
├── development_example.env
└── production_example.env
```

### Dockerfile stages

| Stage      | Base image         | Purpose                                      |
|------------|--------------------|----------------------------------------------|
| `ui_build` | `node:22-alpine`   | `npm run build` → `ui/dist`                  |
| `ui_dev`   | extends `ui_build` | Vite dev server (port 5173)                  |
| `prod`     | `python:3.14-slim` | Production API image                         |
| `dev`      | extends `prod`     | Adds test and dev Python dependencies        |

---

## Configuration

Settings use environment variables with the prefix `LABNEXUS_SERVER_`. Each field in [`labnexus_server/settings.py`](labnexus_server/settings.py) maps to an env var (e.g. `reload` → `LABNEXUS_SERVER_RELOAD`).

### Example `.env`

```bash
LABNEXUS_SERVER_RELOAD="True"
LABNEXUS_SERVER_PORT="8000"
LABNEXUS_SERVER_ENVIRONMENT="dev"
LABNEXUS_SERVER_LOG_LEVEL="DEBUG"

LABNEXUS_SERVER_DB_HOST="localhost"
LABNEXUS_SERVER_DB_PORT="5432"
LABNEXUS_SERVER_DB_USER="labnexus_server"
LABNEXUS_SERVER_DB_PASS="labnexus_server"
LABNEXUS_SERVER_DB_BASE="labnexus_server"

# OAuth (optional)
LABNEXUS_SERVER_GOOGLE_CLIENT_ID="..."
LABNEXUS_SERVER_GOOGLE_CLIENT_SECRET="..."

# SMTP (required for registration emails, password reset, workspace invites)
LABNEXUS_SERVER_EMAIL="sender@example.com"
LABNEXUS_SERVER_EMAIL_PASSWORD="app-password"
LABNEXUS_SERVER_EMAIL_SERVER="smtp.gmail.com"

# Bootstrap admin (first user on empty DB) and admin notification recipient
LABNEXUS_SERVER_ADMIN_EMAIL="admin@example.com"
LABNEXUS_SERVER_ADMIN_PASSWORD="..."

# Anonymous / public API (env default; admin panel can override — see below)
LABNEXUS_SERVER_ANONYMOUS_ACCESS_ENABLED=false

# Required JWT/token signing secrets (see "Required secrets" below)
LABNEXUS_SERVER_USERS_SECRET="$(openssl rand -base64 64)"
LABNEXUS_SERVER_SHARE_TOKEN_SECRET="$(openssl rand -hex 32)"
```

### Environment variables reference

Every field in [`labnexus_server/settings.py`](labnexus_server/settings.py) is an env var
with the `LABNEXUS_SERVER_` prefix (e.g. `reload` → `LABNEXUS_SERVER_RELOAD`). This is the
full list; see [Required secrets](#required-secrets) and
[CapJS / CAPTCHA setup](#capjs--captcha-setup) below for the ones that need extra care.

**Core / server**

| Variable | Default | Purpose |
|---|---|---|
| `LABNEXUS_SERVER_HOST` | `127.0.0.1` | Bind address (compose sets `0.0.0.0`) |
| `LABNEXUS_SERVER_PORT` | `8000` | API port |
| `LABNEXUS_SERVER_WORKERS_COUNT` | `1` (`4` via `compose.yml`) | Gunicorn worker processes — see [Sizing the API and static tiers](#sizing-the-api-and-static-tiers) |
| `LABNEXUS_SERVER_RELOAD` | `false` | Uvicorn autoreload (dev only; incompatible with Gunicorn) |
| `LABNEXUS_SERVER_REDIS_URL` | `None` (`redis://valkey:6379/0` via `compose.yml`) | Valkey URL for the cross-worker WebSocket backplane, presence and shared counters. **Required when `WORKERS_COUNT > 1`** (startup refuses otherwise) — see [Cross-worker backplane](#cross-worker-backplane-startup-guard-and-revision-poll) |
| `LABNEXUS_SERVER_OPENTRONS_SIMULATOR_URL` | `None` (`unix:/run/opentrons/simulator.sock` via `compose.yml`) | Protocol simulator, `unix:/path` or `http://host:port`. Unset, protocols are stored but stay unverified — see [Opentrons protocols](#opentrons-protocols) |
| `LABNEXUS_SERVER_OPENTRONS_SIMULATOR_TIMEOUT` | `100` | Seconds the API waits for a verdict |
| `LABNEXUS_SERVER_PRESENCE_TTL` | `45` | Seconds a viewer's presence entry lives without a heartbeat (heartbeat runs at a third of this) |
| `LABNEXUS_SERVER_REVISION_POLL_INTERVAL` | `10` | Intended interval for the client's document-revision probes. **Not currently read**: the client polls every 5 s (`REVISION_POLL_MS` in `OmexContext.tsx`) |
| `LABNEXUS_SERVER_ENVIRONMENT` | `dev` | `dev` enables `/devdocs`; anything else is treated as production |
| `LABNEXUS_SERVER_LOG_LEVEL` | `INFO` | Loguru level |
| `LABNEXUS_SERVER_FRONTEND_PORT` | `5173` | Vite dev port, used to build `frontend_dev_address` |
| `LABNEXUS_SERVER_TRAEFIK_HOST` | `None` | Public domain; drives `frontend_url` (email links, OAuth redirects) outside dev |

**Database**

| Variable | Default | Purpose |
|---|---|---|
| `LABNEXUS_SERVER_DB_HOST` | `localhost` | Postgres host (`labnexus_server-db` inside Docker) |
| `LABNEXUS_SERVER_DB_PORT` | `5432` | Postgres port |
| `LABNEXUS_SERVER_DB_USER` | `labnexus_server` | Postgres role |
| `LABNEXUS_SERVER_DB_PASS` | `labnexus_server` | Postgres password |
| `LABNEXUS_SERVER_DB_BASE` | `labnexus_server` | Database name; auto-created on startup if missing (`db/utils.py:ensure_database_exists`) |
| `LABNEXUS_SERVER_DB_ECHO` | `false` | Log every SQL statement (SQLAlchemy `echo`) |

**Secrets (required — see [Required secrets](#required-secrets))**

| Variable | Default | Purpose |
|---|---|---|
| `LABNEXUS_SERVER_USERS_SECRET` | `None` | fastapi-users JWT signing key |
| `LABNEXUS_SERVER_SHARE_TOKEN_SECRET` | `None` | HMAC signing for workspace share tokens |

**Bootstrap admin & anonymous access**

| Variable | Default | Purpose |
|---|---|---|
| `LABNEXUS_SERVER_ADMIN_EMAIL` | `None` | Creates/promotes a verified admin on an empty database; also the recipient for anonymous-access alert emails |
| `LABNEXUS_SERVER_ADMIN_PASSWORD` | `None` | Password for the auto-created bootstrap admin |
| `LABNEXUS_SERVER_ANONYMOUS_USER_EMAIL` | `anonymous@labnexus.internal` | Internal attribution account for approved anonymous API access (not a login) |
| `LABNEXUS_SERVER_ANONYMOUS_ACCESS_ENABLED` | `false` | Startup default for the public API toggle; ignored once an admin overrides it in `/admin` |
| `LABNEXUS_SERVER_ANONYMOUS_ACCESS_GRANT_TTL_HOURS` | `168` | Approved anonymous grant lifetime |
| `LABNEXUS_SERVER_SHARE_TOKEN_CLEANUP_INTERVAL_SECONDS` | `3600` | Background sweep interval for expired workspace share tokens |

**OAuth (optional, per-provider — omit a pair to hide that provider)**

| Variable | Purpose |
|---|---|
| `LABNEXUS_SERVER_GOOGLE_CLIENT_ID` / `_GOOGLE_CLIENT_SECRET` | Google OAuth |
| `LABNEXUS_SERVER_MICROSOFT_CLIENT_ID` / `_MICROSOFT_CLIENT_SECRET` | Microsoft OAuth |
| `LABNEXUS_SERVER_ORCID_CLIENT_ID` / `_ORCID_CLIENT_SECRET` | ORCID OAuth |
| `LABNEXUS_SERVER_APPLE_CLIENT_ID` / `_APPLE_TEAM_ID` / `_APPLE_KEY_ID` / `_APPLE_PRIVATE_KEY` | Apple OAuth |

**SMTP / email** (see [Email and notifications](#email-and-notifications))

| Variable | Default | Purpose |
|---|---|---|
| `LABNEXUS_SERVER_EMAIL` | `None` | SMTP sender (`From`) address; unset disables outbound mail (registration mailbox checks return 503) |
| `LABNEXUS_SERVER_EMAIL_USERNAME` | Falls back to `LABNEXUS_SERVER_EMAIL` | SMTP login, if different from the `From` address (e.g. Postal's `<organisation>/<mail-server>` credential shape) |
| `LABNEXUS_SERVER_EMAIL_PASSWORD` | `None` | SMTP password / app password |
| `LABNEXUS_SERVER_EMAIL_SERVER` | `None` | SMTP host (e.g. `smtp.gmail.com`, or `postal-smtp-submission` in Docker) |
| `LABNEXUS_SERVER_EMAIL_PORT` | `587` | SMTP port (submission + STARTTLS; do not use `25`, see [Delivery architecture](#delivery-architecture)) |
| `LABNEXUS_SERVER_EMAIL_USE_TLS` | `true` | STARTTLS on the SMTP connection |
| `LABNEXUS_SERVER_EMAIL_VERIFY_RECIPIENT_SMTP` | `false` | Pre-registration `RCPT TO` probe; off by default — see [Two SMTP operations](#two-smtp-operations) |
| `LABNEXUS_SERVER_EMAIL_VERIFY_RATE_LIMIT_WINDOW` | `3600` | Rate-limit window (s) for `/auth/user/email/verify` |
| `LABNEXUS_SERVER_EMAIL_VERIFY_RATE_LIMIT_MAX_REQUESTS` | `10` | Max pre-registration SMTP probes per window per IP |
| `LABNEXUS_SERVER_LOGIN_MAX_FAILURES` | `5` | Failed logins per scope before a lockout starts |
| `LABNEXUS_SERVER_LOGIN_FAILURE_WINDOW` | `900` | Window (s) over which login failures are counted |
| `LABNEXUS_SERVER_LOGIN_LOCKOUT_BASE_SECONDS` | `60` | First lockout duration; doubles on each further burst |
| `LABNEXUS_SERVER_LOGIN_LOCKOUT_MAX_SECONDS` | `3600` | Cap on the per-IP lockout |
| `LABNEXUS_SERVER_LOGIN_ACCOUNT_LOCKOUT_MAX_SECONDS` | `300` | Cap on the per-account lockout (kept short to avoid account DoS) |
| `LABNEXUS_SERVER_MFA_MAX_FAILURES` | `5` | Failed second-factor codes before a lockout starts |

**Trusted proxy & security headers** (see [Trusted reverse proxy](#trusted-reverse-proxy))

| Variable | Default | Purpose |
|---|---|---|
| `LABNEXUS_SERVER_TRUSTED_PROXY_COUNT` | `0` | Trusted proxy hops in front of the app; `0` fails closed (forwarded headers ignored) |
| `LABNEXUS_SERVER_TRUSTED_PROXY_IPS` | `[]` | JSON array of IPs/CIDRs allowed to set forwarded headers |
| `LABNEXUS_SERVER_FORWARDED_ALLOW_IPS` | `127.0.0.1` | ASGI-layer (uvicorn/gunicorn) proxy allow-list |
| `LABNEXUS_SERVER_SECURITY_HEADERS_ENABLED` | `true` | Toggles `SecurityHeadersMiddleware` (CSP, HSTS, etc.) |
| `LABNEXUS_SERVER_CSP_ENFORCE` | `false` | Switches CSP from `Report-Only` to enforced |

**CapJS / CAPTCHA** — full detail in [CapJS / CAPTCHA setup](#capjs--captcha-setup)

| Variable | Default | Purpose |
|---|---|---|
| `LABNEXUS_SERVER_CAP_ENABLED` | `false` | Master switch for CAPTCHA (initial + reverify) |
| `LABNEXUS_SERVER_CAP_API_URL` | `http://cap:3000` | Backend → `cap` service URL |
| `LABNEXUS_SERVER_CAP_SITE_KEY` | `""` | Public key served to the frontend widget |
| `LABNEXUS_SERVER_CAP_SECRET_KEY` | `""` | Server-side verification key |
| `LABNEXUS_SERVER_CAP_ADMIN_KEY` | `""` | CapJS dashboard/API admin key |
| `LABNEXUS_SERVER_CAP_CORS_ORIGIN` | `*` | `cap` container `CORS_ORIGIN` |
| `LABNEXUS_SERVER_CAP_REGION_CHECK_ENABLED` | `false` | Reverify trigger on IP-region change |
| `LABNEXUS_SERVER_CAP_RATE_LIMIT_WINDOW` | `3600` | Reverify rate-limit window (s) |
| `LABNEXUS_SERVER_CAP_RATE_LIMIT_MAX_REQUESTS` | `100` | Requests per window before reverify is required |
| `LABNEXUS_SERVER_CAP_REVERIFY_TTL` | `86400` | Reverify pass lifetime (s) |

**Sentry (error tracking, optional)** — full detail in [Error tracking (Sentry)](#error-tracking-sentry)

| Variable | Default | Purpose |
|---|---|---|
| `LABNEXUS_SERVER_SENTRY_DSN` | `None` | Backend Sentry DSN; empty (default) disables the SDK entirely |
| `LABNEXUS_SERVER_SENTRY_TRACES_SAMPLE_RATE` | `0.0` | Performance tracing sample rate, `0`–`1` (`0` disables) |
| `LABNEXUS_SERVER_SENTRY_PROFILES_SAMPLE_RATE` | `0.0` | Profiling sample rate, `0`–`1` (`0` disables) |
| `LABNEXUS_SERVER_SENTRY_SEND_DEFAULT_PII` | `false` | Include PII (IPs, headers, cookies) in events |
| `VITE_SENTRY_DSN` | — | Frontend Sentry DSN (separate React project); read by Vite at build/dev-server start, not runtime |
| `VITE_SENTRY_TRACES_SAMPLE_RATE` | — | Frontend performance tracing sample rate |

**Compose / Traefik (read directly by the compose files, no app-settings equivalent)**

| Variable | Read by | Purpose |
|---|---|---|
| `COMPOSE_PROFILES` | Compose itself | Comma-separated list activating profiled services in `compose.yml`: `prod` for `ui`/`web`. The shipped value is `prod,cap-${LABNEXUS_SERVER_CAP_ENABLED:-false}`, whose second term expands to the `cap-true` profile on `cap` when CAPTCHA is on and to a profile matching nothing when it is off — so CAPTCHA needs no profile edit of its own. Not referenced by name inside any compose file |
| `LABNEXUS_TRAEFIK_API_PATH_RULE` | `compose.yml` | Traefik API path matcher — keep in sync with `ui/vite.config.ts` `server.proxy` |
| `LABNEXUS_SERVER_VERSION` | `compose.yml` | Image tag for the `api` service (`labnexus_server:${LABNEXUS_SERVER_VERSION:-latest}`) |
| `ACME_EMAIL` | `compose-proxy.yml` | Let's Encrypt registration contact. **Required** — Traefik refuses to start without it |
| `POSTAL_VERSION` | `compose-mail.yml` | Postal image tag (default `3.3.7`) |
| `MAILSERVER_VERSION` | `compose-mail.yml` | docker-mailserver image tag (default `15.1.0`) |
| `POSTAL_DB_ROOT_PASSWORD` | `compose-mail.yml` | Postal's MariaDB root password. **Required** — passed in as `MAIN_DB_PASSWORD` / `MESSAGE_DB_PASSWORD`, since `postal.yml` is tracked in git and must not hold secrets |
| `POSTAL_RAILS_SECRET_KEY` | `compose-mail.yml` | Postal's `secret_key_base` (signs UI cookies/sessions). **Required** — passed in as `RAILS_SECRET_KEY`. If unset, Postal does not fail; it invents a per-process random key, so logins break on every restart |
| `POSTAL_WEB_HOST` / `POSTAL_SMTP_HOST` / `POSTAL_TRACK_HOST` | `compose-proxy.yml`, `compose-mail.yml` | Postal hostnames; defaults are correct for this deployment |
| `MAIL_RELAY_HOST` / `MAIL_RELAY_USERNAME` / `MAIL_RELAY_PASSWORD` | `compose-mail.yml` | Upstream SMTP relay for `postal-relay`. **Required** — see [Email and notifications](#email-and-notifications) |

### Required secrets

Two settings default to `None` in `settings.py` but are **required in any real
deployment** — they are used directly as JWT / token signing keys:

| Setting | Env var | Used for |
|---------|---------|----------|
| `users_secret` | `LABNEXUS_SERVER_USERS_SECRET` | fastapi-users JWT auth, password-reset / verification tokens, workspace share-token verification, anonymous-token signing |
| `share_token_secret` | `LABNEXUS_SERVER_SHARE_TOKEN_SECRET` | HMAC signing of workspace share tokens |

If unset, token signing fails at first use (e.g. `share_token_secret.encode()`
raises, and `users_secret` falls back to an insecure hard-coded value for
anonymous tokens), so treat both as mandatory. Generate them with
`openssl rand -base64 64` and `openssl rand -hex 32` respectively; see
`production_example.env`.

See [Pydantic Settings](https://docs.pydantic.dev/latest/concepts/pydantic_settings/) for resolution rules.

### CapJS / CAPTCHA setup

The `cap` service (`tiago2/cap` image) is a self-hosted, privacy-first proof-of-work
CAPTCHA. Unlike the rest of the stack, its site key/secret pair is **not** generated by
LabNexus — it must be created once through the CapJS dashboard and copied into `.env`.

**On a genuinely fresh clone, none of this is required to get running.** Both
`development_example.env` and `production_example.env` ship with:

```bash
LABNEXUS_SERVER_CAP_ENABLED=false
LABNEXUS_SERVER_CAP_SITE_KEY=""
LABNEXUS_SERVER_CAP_SECRET_KEY=""
LABNEXUS_SERVER_CAP_ADMIN_KEY="change-me-to-a-32-char-or-longer-secret"
```

CapJS is off by default, so `docker compose up` / the native dev server work
immediately with no CapJS setup at all — signup, login, etc. just skip the
CAPTCHA challenge. The `cap` service is profile-gated (its store is the always-on shared `valkey`), so a
plain `docker compose up` doesn't even start those containers while CapJS is
off — nothing is running, listening, or reachable for something that's
disabled.

That gate follows `LABNEXUS_SERVER_CAP_ENABLED` on its own. The shipped
`COMPOSE_PROFILES=prod,cap-${LABNEXUS_SERVER_CAP_ENABLED:-false}` expands its
second term to `cap-true` when the flag is on, which is one of the profiles
listed on both services in `compose.yml`; when the flag is off it expands to
`cap-false`, which matches nothing. There is no separate profile to remember,
and the app and the containers cannot end up disagreeing. Only walk through
[First-time setup](#first-time-setup) below when you actually want CAPTCHA
enforcement turned on (e.g. before a public-facing deployment).

#### Is CapJS already set up?

Before deciding whether you need [First-time setup](#first-time-setup), check
your `.env`:

- **Not present / needs setup** — `LABNEXUS_SERVER_CAP_SITE_KEY` and
  `LABNEXUS_SERVER_CAP_SECRET_KEY` are empty (as shipped), or `LABNEXUS_SERVER_CAP_ADMIN_KEY`
  is still the placeholder value above. Run first-time setup.
- **Already present** — both keys are filled in and
  `LABNEXUS_SERVER_CAP_ENABLED="true"` (which brings the containers up by
  itself, provided `COMPOSE_PROFILES` still carries the shipped
  `cap-${LABNEXUS_SERVER_CAP_ENABLED:-false}` term). Nothing to
  do, unless you're hitting the ["Invalid site key or secret"](#gotcha-invalid-site-key-or-secret-in-the-browser-console)
  error below, which means the keys in `.env` no longer match the `cap` instance's own
  database (e.g. its volume was wiped) — that's a re-setup, not a fresh one, and is covered
  in the Gotcha section, not here.

Also change `LABNEXUS_SERVER_CAP_ADMIN_KEY` away from the example placeholder before
running anything beyond local dev — it's the credential that authenticates you to the
CapJS dashboard in the next step, and shipping the example value in a real deployment
would let anyone reach it.

#### First-time setup

1. Start the two containers *without* turning enforcement on yet — you need
   the dashboard up to mint the keys that enforcement will need:

   ```bash
   docker compose up -d cap
   ```

   Naming a profiled service explicitly activates its profile for that
   command, so this works while `LABNEXUS_SERVER_CAP_ENABLED` is still
   `false`. Leave the flag alone until step 5; flipping it first would enforce
   CAPTCHA against keys you have not generated yet.
2. Open the CapJS dashboard:
   - Dev: `http://localhost:3333` (`3333:3000` mapping in `deploy/compose.dev.yml`)
   - Prod: via Traefik at `https://<TRAEFIK_HOST>/cap` — there is no direct host
     port published for `cap` in production.
3. Authenticate with `LABNEXUS_SERVER_CAP_ADMIN_KEY` (passed to the `cap` container as `ADMIN_KEY`).
4. Create a site key and copy the generated **site key** and **secret key** into `.env`:
   ```bash
   LABNEXUS_SERVER_CAP_SITE_KEY="<site key>"
   LABNEXUS_SERVER_CAP_SECRET_KEY="<secret key>"
   ```
5. Set `LABNEXUS_SERVER_CAP_ENABLED="true"` and restart the `api` service so it reloads `.env`.
   From here on the flag is the only switch: it turns enforcement on *and*
   activates the `cap-true` profile, so `cap` comes back with a
   plain `docker compose up -d` and you never name them explicitly again.

**Don't confuse the dashboard URL above with `LABNEXUS_SERVER_CAP_API_URL`.**
They're different consumers of `cap`:

| Context | Who uses it | Correct value |
|---|---|---|
| Dashboard (step 2, browser) | You, to create/manage site keys | `http://localhost:3333` (dev) / `https://<TRAEFIK_HOST>/cap` (prod) |
| `LABNEXUS_SERVER_CAP_API_URL` (server-to-server) | The `api` container, to verify tokens | `http://cap:3000` — the in-Docker-network service name |

`http://cap:3000` is the app's default (`settings.py`), and both compose
files reach it correctly without you setting anything: `deploy/compose.dev.yml`
overrides it explicitly for Docker dev, and production's compose.yml doesn't
need to override the default at all. The only time you set
`LABNEXUS_SERVER_CAP_API_URL` yourself is running the API **natively**
(`uv run python -m labnexus_server`) against a dockerized `cap` — then it's the
host-published port, e.g. `http://localhost:3333` in dev. See the comments in
`production_example.env` / `development_example.env` next to this variable.

See [Environment variables reference](#environment-variables-reference) above for the full
list of `CAP_*` variables (region-check / rate-limit / reverify TTL tuning).

#### Gotcha: "Invalid site key or secret" in the browser console

```
[cap] Invalid site key or secret
Uncaught (in promise) Error: Invalid site key or secret
```

The site key/secret pair is **stored inside the `cap` service's own SQLite database**
(the `cap-data` named volume) — it is not derived from or re-creatable purely from `.env`.
If `cap-data` is ever wiped or recreated independently of `.env` (`docker compose down -v`,
a fresh clone/host, or manually removing the volume), the fresh `cap` instance has no
record of the key pair your `.env` still references. The widget then fails client-side
with the error above — nothing shows up in the backend logs, since the request never
reaches the API.

`down -v` removes **every** named volume declared in the compose file it is run against,
so a wiped `cap-data` volume commonly coincides with a wiped `labnexus_server-db-data`
volume (fresh Postgres init, stale JWT cookies referencing deleted users, etc.) — if you
hit this CapJS error, check for those symptoms too.

> **`down -v` against the mail stack also discards queued mail.** `postal-relay`'s spool
> is the `postal-relay-spool` named volume. Check `docker exec postal-relay postqueue -p`
> before any destructive compose operation on `compose-mail.yml`.

**Fix:** repeat [First-time setup](#first-time-setup) — generate a new key pair against
the current `cap` instance, update `.env`, and restart `api`.

Production also uses:

- `COMPOSE_PROFILES=prod` — enables `ui` build and `web` services
- `LABNEXUS_TRAEFIK_API_PATH_RULE` — Traefik API path matcher (sync with `ui/vite.config.ts`)

Mail runs from [`compose-mail.yml`](compose-mail.yml) (Postal + the `postal-relay`
SMTP sidecar) and needs `POSTAL_DB_ROOT_PASSWORD`, `POSTAL_RAILS_SECRET_KEY` and
the three `MAIL_RELAY_*` variables — see [Email and notifications](#email-and-notifications).

`deploy/postal/config/postal.yml` is tracked in git, so it deliberately holds no
credentials: the database password and Rails secret arrive as environment
variables. Postal builds its config with the environment source ahead of the YAML
file, and Konfig derives each variable name by upcasing and joining the schema
path — `main_db.password` → `MAIN_DB_PASSWORD`, `rails.secret_key` →
`RAILS_SECRET_KEY`, with no prefix.

---

## Email and notifications

LabNexus sends mail through a single SMTP client ([`labnexus_server/communication/mail.py`](labnexus_server/communication/mail.py)). The singleton `get_email_sender()` is built from `LABNEXUS_SERVER_EMAIL`, `LABNEXUS_SERVER_EMAIL_PASSWORD`, and `LABNEXUS_SERVER_EMAIL_SERVER`, plus `LABNEXUS_SERVER_EMAIL_USERNAME`, `LABNEXUS_SERVER_EMAIL_PORT` (default `587`) and `LABNEXUS_SERVER_EMAIL_USE_TLS`. If the first three are missing, outbound email is skipped and registration-time mailbox checks return **503**.

`LABNEXUS_SERVER_EMAIL` is the **From address only**. It is not the SMTP login — relaying through Postal authenticates with a credential shaped `<organisation>/<mail-server>`, which is not an address. `EMAIL_USERNAME` falls back to `EMAIL` when unset, so older single-account configs (where login and From were the same string) keep working.

### Delivery architecture

Outbound mail leaves the app through the mail stack ([`compose-mail.yml`](compose-mail.yml)), not directly to the internet:

```text
api ──STARTTLS :587 + AUTH──▶ postal-smtp-submission
                                     │  (Postal queues, signs DKIM, tracks bounces)
                                     ▼
                              postal-relay  ──STARTTLS :587 + SASL──▶ provider ──▶ recipient
```

Two constraints drive this shape:

- **Outbound `:25` is blocked by the ISP on this host.** Receiving MX servers listen only on `:25` and MX records carry no port, so direct-to-MX delivery is impossible — mail can only leave via a provider on `:587`. There is no configuration that routes around this; see the [`postal.yml`](deploy/postal/config/postal.yml) comments.
- **Postal 3.3.7 cannot authenticate to a relay.** Its config schema parses each `postal.smtp_relays` entry into `{host, port, ssl_mode}` and `SMTPClient::Server` takes no credentials, so any username/password is silently discarded. Every transactional provider requires AUTH on `:587`, hence the `postal-relay` Postfix sidecar, which does the SASL login upstream. It has no published ports and accepts only the private Docker network, so it is not an open relay.

Switching providers is three variables in `.env` (`MAIL_RELAY_HOST`, `MAIL_RELAY_USERNAME`, `MAIL_RELAY_PASSWORD`) plus one DNS edit — swap the `include:` in `spf.mail.labnexus.africa`. Postal keeps signing DKIM for the sending domain regardless of provider, so DMARC alignment survives the change.

> **SPF is evaluated against the envelope sender**, which Postal rewrites to `<server-token>@psrp.<domain>` — not the `From:` header. That name CNAMEs to the return-path domain, which includes `spf.mail.labnexus.africa`. That single record is therefore the only one that needs the provider's `include:`.

All user-facing links use `settings.frontend_url` — Traefik host in production, `http://<host>:<frontend_port>`
(the Vite dev server, not the API's own `port`) in dev, since `/recovery/{token}`, `/verify/{token}`, and OAuth
redirects are frontend SPA routes the API itself doesn't serve.

The password-reset and email-verification emails (`on_after_forgot_password` / `on_after_request_verify` in
[`db/models/users.py`](labnexus_server/db/models/users.py)) render through a shared, table-based branded HTML
layout ([`communication/email_templates.py`](labnexus_server/communication/email_templates.py):`render_email`) —
inline-styled for Outlook/client compatibility, with a CTA button plus the raw link as a plain-text fallback (some
clients/scanners strip `href`s). A plain-text `body` is always sent alongside the HTML part.

### Inbound mail and IMAP mailboxes

Outbound is only half the stack. A handful of addresses on `mail.labnexus.africa` need to **receive** mail — `support@`, `alice@`, `bob@` — so [`compose-mail.yml`](compose-mail.yml) also runs `mailserver` ([docker-mailserver](https://github.com/docker-mailserver/docker-mailserver)) to hold real mailboxes:

```text
internet ──:25──▶ postal-smtp ──(Postal route: SMTP Endpoint)──▶ mailserver:25 ──▶ mailbox
                                                                       │
                                                        mail client ──IMAP :993──┘
```

Postal stays the MX. Delivery to a local mailbox is configured as an **SMTP Endpoint route** in the Postal admin UI, pointing at `mailserver:25` on `postal-internal` — nothing about it is file-configured, so it survives a `compose-mail.yml` edit but not a `down -v` on Postal's MariaDB volume.

| Setting | Value | Why |
|---------|-------|-----|
| `ENABLE_IMAP` / `ENABLE_POP3` | `1` / `0` | IMAP only; `:993` is the sole published port |
| `ENABLE_FAIL2BAN` | `1` (+ `NET_ADMIN`) | `:993` is internet-facing — guards against IMAP login brute-forcing |
| `ENABLE_CLAMAV` / `ENABLE_SPAMASSASSIN` / `ENABLE_RSPAMD` | `0` | Postal already filters ahead of it; these are the expensive parts of the image |
| `PERMIT_DOCKER` | `none` | Postal delivering to a local mailbox is *final delivery*, not relaying — no unauthenticated relay trust is ever needed |
| `SSL_TYPE` | `manual` | Reuses the PEM files `traefik-certs-dumper` writes for Postal (`./deploy/postal/certs`, mounted read-only) |

Mail data, state, logs and config live under `./deploy/mailserver/data/` as bind mounts. **Mailboxes are not file-provisioned** — create them once, after the container is up:

```bash
docker exec -it mailserver setup email add support@mail.labnexus.africa 'choose-a-password'
docker exec -it mailserver setup email list
```

The image tag is pinned by `MAILSERVER_VERSION` (default `15.1.0`), matching how `POSTAL_VERSION` pins Postal.

> **`:993` is published directly, not routed through Traefik** — deliberately. Terminating IMAP TLS at the proxy would mean forwarding real mailbox credentials decrypted across the `traefik-shared` bridge to reach this container; the same reasoning keeps STARTTLS on `:25` off Traefik. It publishes **no** SMTP port (`:25`/`:465`/`:587`), only ever receives mail relayed in from Postal over `postal-internal`, and never sends outbound — so it cannot become a second, uncoordinated DKIM/SPF identity for the domain.

### Two SMTP operations

| Method | Purpose |
|--------|---------|
| `verify_email(recipient)` | SMTP `RCPT TO` probe. **Disabled by default** — returns `True` without opening a socket unless `LABNEXUS_SERVER_EMAIL_VERIFY_RECIPIENT_SMTP=true` |
| `send_email(...)` | Sends multipart plain + HTML messages for links and admin alerts |

The probe only carries information when talking to the recipient's own MX. Against a submission/relay host it answers for the domains that host is authorised to send **for**, so it says nothing about whether the recipient exists — and because `on_after_register` **deletes the newly created user** when it returns `False`, a transient relay fault would silently reject every signup at once. Hence the default-off.

### Registration and verification

```mermaid
sequenceDiagram
    participant UI as Signup form
    participant API as FastAPI
    participant SMTP as SMTP server
    participant UM as UserManager

    Note over UI,UM: 1. Pre-check (before submit)
    UI->>API: POST /auth/user/email/verify
    opt EMAIL_VERIFY_RECIPIENT_SMTP=true (off by default)
        API->>SMTP: RCPT TO
    end
    API-->>UI: 200 or generic 400

    Note over UI,UM: 2. Register (same HTTP request / DB transaction)
    UI->>API: POST /auth/register
    API->>UM: create(user)
    UM->>UM: verify_email (probe skipped by default, returns true)
    alt mailbox invalid (only reachable with the probe enabled)
        UM->>UM: delete user
    else mailbox valid
        UM->>UM: request_verify(user)
        UM->>SMTP: send_email → /verify/{token}
    end
    API-->>UI: 201 Created

    Note over UI,UM: 3. Optional resend (separate request, after commit)
    UI->>API: POST /auth/request-verify-token
    API->>UM: on_after_request_verify
    UM->>SMTP: send_email → /verify/{token}
```

**Pre-registration check** — `POST /auth/user/email/verify` ([`web/api/users/views.py`](labnexus_server/web/api/users/views.py)) runs before the signup form calls `POST /auth/register`. It rejects addresses that fail SMTP validation or are already registered, using one generic error message to avoid user enumeration.

**First verification email** — Handled entirely on the backend in `UserManager.on_after_register` ([`db/models/users.py`](labnexus_server/db/models/users.py)):

1. Re-run SMTP mailbox validation.
2. On failure, delete the just-created user and stop.
3. On success, call `request_verify(user, request)` in the **same** registration request. That generates a JWT verification token and invokes `on_after_request_verify`, which emails a link to `{frontend_url}/verify/{token}`.

The signup form ([`ui/src/components/signup-form.tsx`](ui/src/components/signup-form.tsx)) does **not** call `POST /auth/request-verify-token` after registration. A previous race existed: the UI fired that endpoint immediately while the DB session had not committed yet, so fastapi-users returned **202** without sending mail (anti-enumeration). Resend still uses `request-verify-token` once the user row is committed.

**Completing verification** — The user opens `/verify/:token`; the UI posts the token to `POST /auth/verify` (fastapi-users verify router).

### Password reset

| Trigger | Handler | Link target |
|---------|---------|-------------|
| User: `POST /auth/forgot-password` | `on_after_forgot_password` | `/recovery/{token}` |
| Admin: `POST /api/admin/users/{id}/send-password-reset` | `user_manager.forgot_password` | same |

### Workspace sharing

`POST /api/workspaces/share` ([`web/api/rest/views.py`](labnexus_server/web/api/rest/views.py)) emails a workspace claim link to `{frontend_url}/workspaces/claim/{token}`.

### Anonymous access admin alerts

When a client submits `POST /auth/anonymous/request`, [`notify_admin_of_anonymous_request`](labnexus_server/web/api/users/anonymous_access.py) emails `LABNEXUS_SERVER_ADMIN_EMAIL` with request metadata and a link to `/admin`. Requires both admin email and SMTP to be configured.

### Other email-related env vars

| Variable | Role |
|----------|------|
| `LABNEXUS_SERVER_ADMIN_EMAIL` | Bootstrap admin account; recipient for anonymous-access alerts (not the SMTP `From` address) |
| `LABNEXUS_SERVER_ADMIN_PASSWORD` | Password for auto-created bootstrap admin on an empty database |
| `LABNEXUS_SERVER_TRAEFIK_HOST` / dev host+port | Drives `frontend_url` embedded in all email links |

---

## User settings and admin panel

Authenticated users reach account pages from the user menu ([`ui/src/components/nav-user.tsx`](ui/src/components/nav-user.tsx), [`ui/src/components/ui/avatar-drop.tsx`](ui/src/components/ui/avatar-drop.tsx)). Both routes live under `PrivateRoute` in [`ui/src/App.tsx`](ui/src/App.tsx).

| Route | Page | Access |
|-------|------|--------|
| `/settings/:tab` | [`SettingsPage.tsx`](ui/src/components/auth/SettingsPage.tsx) | Any signed-in user |
| `/admin` | [`AdminPage.tsx`](ui/src/components/auth/AdminPage.tsx) | `is_superuser` |

Admin API routes are mounted at `/api/admin/...` ([`web/api/users/views.py`](labnexus_server/web/api/users/views.py)) so they are not swallowed by fastapi-users `/users/{id}`.

### User settings (`/settings/:tab`)

Tabbed layout with sidebar navigation; each tab is a real route (`/settings/profile`, `/settings/mfa`, etc.), not a query
parameter, so it's directly linkable/bookmarkable. Bare `/settings` (or an unrecognized `:tab` segment) redirects to
`/settings/profile`.

| Tab (route) | Features | API / behaviour |
|-----|----------|-----------------|
| **Profile** (`/settings/profile`) | Display name, avatar placeholder (upload not yet supported) | `PATCH /users/me` |
| **Account** (`/settings/account`) | Read-only email, verified / unverified badge, disabled self-delete (contact admin) | — |
| **Security** (`/settings/security`) | Change password (min 8 chars, confirmation field) | `PATCH /users/me` with `password` |
| **Two-Factor Auth** (`/settings/mfa`) | Enable/disable TOTP or email-OTP as a second factor, backup codes | See [`MFATab.tsx`](ui/src/components/auth/MFATab.tsx) and the `/auth/mfa/*` endpoints |
| **pyProbe** (`/settings/pyprobe`) | Mint, list and revoke bench-client access tokens; shows the account email and exchange endpoint to paste into pyProbe | [`PyProbeTab.tsx`](ui/src/components/auth/PyProbeTab.tsx) and the `/api/pyprobe/tokens` endpoints — see [pyProbe bench client access](#pyprobe-bench-client-access) |
| **Connected** (`/settings/connected`) | Link or unlink OAuth providers (Google, Microsoft, ORCID, Apple — only configured providers shown) | `GET /auth/user/linked-accounts`, associate flows, `POST /auth/user/unlink/{provider}` (cannot remove last auth method without a password) |
| **Appearance** (`/settings/appearance`) | Light / dark / system theme | Client-side via `ThemeProvider` |

Admins see an **Admin panel** shortcut in the settings sidebar.

`/mfa-setup-prompt` (reached after `/verify/:token` succeeds) offers a shortcut into
`/settings/mfa`. Since `/auth/verify` confirms the account without establishing a session
(same as `register()` not logging the user in), that link routes through
`/login?redirect=%2Fsettings%2Fmfa` when there's no active session yet rather than being
silently swallowed by `PrivateRoute`'s auth gate — `PrivateRoute` itself now preserves the
attempted destination as `redirect` for any protected route, not just this one.

### Admin panel (`/admin`)

#### Public API toggle

Controls whether anonymous clients can request access to public search endpoints. Stored in the `system_settings` table (`anonymous_access_enabled`).

- **GET/PATCH** `/api/admin/settings`
- Default on startup comes from `LABNEXUS_SERVER_ANONYMOUS_ACCESS_ENABLED` unless an admin has toggled the switch (sets `anonymous_access_set_by_admin`; env sync is then skipped)
- When disabled: new anonymous requests are rejected; existing anonymous tokens stop working

Public endpoints (when access is granted): `/auth/anonymous/me`, `/echo/`, `/captcha/config`.

> **Note.** The server-side compound/protein search router was removed once the `ui/`
> frontend was found to query UniProt, PubChem, EBI OLS4/ChEBI, RCSB PDB and Rhea
> directly from the browser (`ui/src/utils/metadata-search.ts`). Anonymous grants
> therefore no longer confer a data-bearing endpoint; the mechanism is retained for
> the profile probe and as the hook for a future read-only surface.

#### User list and detail

- **GET** `/api/admin/users` — all users with latest session summary (last IP, location, last seen)
- Search by email or display name in the UI
- Per-user detail: verified/active flags, display name, user ID
- Badges: Admin (`is_superuser`), System (`is_system`, the anonymous attribution account), Unverified

#### Per-user actions

| Action | Endpoint |
|--------|----------|
| Send password reset email | `POST /api/admin/users/{id}/send-password-reset` |
| Set password directly | `POST /api/admin/users/{id}/set-password` |
| Promote / demote admin | `PATCH /users/{id}` (`is_superuser`) |
| Delete user | `DELETE /users/{id}` (cannot delete self) |

#### Session history

`UserSessionTrackingMiddleware` records IP, geolocation, and user-agent on authenticated requests into `user_session_records`.

- **GET** `/api/admin/users/{id}/sessions` — full history for the selected user (first seen, last seen, user-agent)

#### Workspace management

- **GET** `/api/admin/users/{id}/workspaces` — owned workspaces with file counts
- **POST** `/api/admin/workspaces/transfer` — transfer ownership to another user

#### Anonymous access requests

Workflow for clients without accounts:

1. `POST /auth/anonymous/request` — creates a pending request; emails admin
2. Admin approves or denies in the panel
3. Client polls `GET /auth/anonymous/status/{id}` and activates via `POST /auth/anonymous/activate/{id}`

Admin endpoints:

- **GET** `/api/admin/anonymous-requests?status=pending`
- **POST** `/api/admin/anonymous-requests/{id}/approve`
- **POST** `/api/admin/anonymous-requests/{id}/deny`

### Bootstrap and admin privileges

On startup ([`db/bootstrap.py`](labnexus_server/db/bootstrap.py)):

- **Bootstrap admin** — If `LABNEXUS_SERVER_ADMIN_EMAIL` / `PASSWORD` are set and the database has no users, creates a verified admin. If that email already exists, promotes it to admin. The password must satisfy the [password policy](#password-policy); if it does not, creation is skipped with a logged reason rather than the admin being created with a weak credential.
- **Anonymous system user** — `anonymous@labnexus.internal` (configurable via `LABNEXUS_SERVER_ANONYMOUS_USER_EMAIL`) — internal attribution for approved anonymous API access, not a login account.

Admin checks: `is_superuser` (`current_admin_user` dependency). There is no user `role`
column — it was self-assignable through `PATCH /users/me` and is dropped by migration
`b7a91c3d5e02`, which first promotes any surviving `role = 'admin'` account to `is_superuser`
so no one is locked out.

---

## EnzymeML equations, reactions, and parameters (v2)

EnzymeML v2 documents ([`ui/src/types/enzymeml-v2-types.ts`](ui/src/types/enzymeml-v2-types.ts)) model kinetics with three collections that look related but are **structurally independent**: a reaction's own embedded kinetic law, the document-level `equations[]` list, and the document-level `parameters[]` list. There is no foreign key between any of them — associations are informal, based on matching `species_id` / `Variable.id` / `Variable.symbol` strings. This section documents how each is edited and how (loosely) they connect, since that gap is a common source of confusion.

### Two different "equation" concepts

| Concept | Where it lives | Type | Edited via |
|---|---|---|---|
| **Reaction kinetic law** | Embedded 1:1 inside a `Reaction` | `V2Reaction.kinetic_law` (v2, [`enzymeml-v2-types.ts:130`](ui/src/types/enzymeml-v2-types.ts)) / `Reaction.model` (v1, a `KineticModel`) | [`EditReactionModal.tsx`](ui/src/components/modals/EditReactionModal.tsx) "Model" section |
| **Document-level equation** | Top-level, species-keyed collection (v2 only) | `EnzymeMLV2Document.equations: Equation[]` ([`enzymeml-v2-types.ts:52`](ui/src/types/enzymeml-v2-types.ts)) | [`EditEquationModal.tsx`](ui/src/components/modals/EditEquationModal.tsx), opened from [`EquationsDisplay.tsx`](ui/src/components/display/EquationsDisplay.tsx) |

Both share the same shape — `equation_type` (`rateLaw` \| `assignment` \| `initialAssignment` \| `ode`), a plain-text RHS `equation` string, and a `variables: Variable[]` list (`{id, name, symbol}`) — but **nothing links a reaction to a top-level equation, or vice versa.** Neither the frontend nor the backend cross-references them; giving a top-level equation the same `species_id` as one of a reaction's products, for example, is a human/EnzymeML-spec convention only, not something the UI displays or enforces. Adding a reaction → equation selector is an open TODO (see the EnzymeML TODO list near the top of this file).

v1 documents have no top-level `equations`/`parameters` collections at all — kinetics live entirely inside each reaction's `model.parameters` (`KineticParameter[]`, local to that one reaction). `EquationsDisplay` / `ParametersDisplay` only render for v2 documents ([`EditCreateTab.tsx`](ui/src/components/display/EditCreateTab.tsx)); `EditEquationModal` self-closes if opened against a v1 document.

### Variables → Parameters

`Equation.variables` (and, for v1, each reaction's local `KineticModel.parameters`) reference document `Parameter`s only by string match on `id`/`symbol` — again, not a foreign key. When saving an equation in `EditEquationModal`:

1. Typing in the RHS expression live-detects identifier tokens (`extractEquationSymbols`, [`utils/equation-expression.ts`](ui/src/utils/equation-expression.ts)) and auto-adds/removes rows in the variables list (tagged "auto"), alongside the LHS species/target symbol.
2. On submit, any variable that doesn't already match a known species or parameter (by `id` or `symbol`) is turned into a new `Parameter` (`{id, name, symbol, constant: true}`).
3. New parameters are created first — `onCreateParameters` → `handleCreateParameters` in [`use-parameter-handlers.ts`](ui/src/hooks/use-parameter-handlers.ts) — then the equation itself is saved — `onEditEquation` → [`use-equation-handlers.ts`](ui/src/hooks/use-equation-handlers.ts). Both calls go through `OmexContext.setOmexData` synchronously in the same submit handler (see the `setOmexData` gotcha noted in `CLAUDE.md`/`AGENT.md`).

```mermaid
sequenceDiagram
    participant User
    participant Modal as EditEquationModal
    participant ParamH as use-parameter-handlers
    participant EqH as use-equation-handlers
    participant Ctx as OmexContext.setOmexData

    User->>Modal: Type RHS expression / pick LHS species
    Modal->>Modal: extractEquationSymbols() detects tokens
    Modal->>Modal: auto add/remove Variable rows ("auto" badge)
    User->>Modal: Save Equation
    Modal->>Modal: isKnown(variable)? species or existing parameter
    alt unknown variables found
        Modal->>ParamH: onCreateParameters(newParameters)
        ParamH->>Ctx: setOmexData(add parameters)
    end
    Modal->>EqH: onEditEquation(equation)
    EqH->>Ctx: setOmexData(add/update equation)
    Ctx-->>Ctx: omexDataRef synced immediately per call
    Ctx-->>Ctx: debounced ops frame over the socket, REST batch if it is down (parameters + equation in one revision)
```

### Reaction editing workflow

A reaction's reactants/products/modifiers (species + stoichiometry/role) and its embedded kinetic law are edited together in one modal; the kinetic law here is **not** the same object as a top-level `Equation` and never touches `equations[]`.

```mermaid
flowchart TB
    START(["Open Reactions panel"]) --> NEWQ{New or existing?}
    NEWQ -->|New| BLANK["EditReactionModal: blank reaction"]
    NEWQ -->|Edit| LOAD["EditReactionModal: load reaction<br/>isV2Reaction() sniffs reactants[]/kinetic_law vs educts/model"]
    BLANK --> SPECIES["Reactants / Products / Modifiers<br/>species_id + stoichiometry (or role for modifiers)"]
    LOAD --> SPECIES
    SPECIES --> MODEL["Model section:<br/>equation_type, RHS expression, variables[]"]
    MODEL --> SUBMIT["Submit"]
    SUBMIT --> VCHECK{sourceVersion}
    VCHECK -->|v2| KLAW["reaction.kinetic_law = { equation_type, equation, variables }"]
    VCHECK -->|v1| KMODEL["reaction.model = KineticModel<br/>(local KineticParameter[] per reaction)"]
    KLAW --> SAVE["setOmexData → reactions[] / reactions{} updated"]
    KMODEL --> SAVE
    SAVE -.->|"no cross-reference"| EQDOC[("Document-level equations[]<br/>edited separately via EquationsDisplay")]
```

### Known limitations

- No UI to link/select a top-level `Equation` from `EditReactionModal` or display it in `ReactionsDisplay` — reactions only ever show their own embedded kinetic law.
- Deleting a `Parameter` or `Equation` doesn't check whether a reaction's kinetic-law variables reference it — only reactant, vessel, and complex deletion conflicts are checked today.
- Nothing on the backend validates or enforces any of the above. The entire `EnzymeMLV2Document` (including `reactions`, `equations`, `parameters`) is serialized client-side to a JSON string and stored/round-tripped as an opaque blob via `UpdateAnnotationState` ([`web/api/rest/schema.py`](labnexus_server/web/api/rest/schema.py)) — see [API reference](#api-reference).

---

## Relational EnzymeML storage

EnzymeML documents are stored **decomposed into relational tables**, not as a
JSON blob. The `eml_*` tables
(`labnexus_server/db/models/enzymeml_models.py`) are the source of truth;
`file_data_store.updated_annotation_state` is kept as a *derived cache* of the
assembled document, rewritten from those rows on every mutation.

### STRENDA provenance (LabNexus extension, never exported)

Seven STRENDA items have no field in EnzymeML v1 or v2: a protein's gene names,
preparation and purity, a small molecule's purity, and the document's assay
method, method of data analysis and instrument calibration. LabNexus stores them
in dedicated columns (`eml_species.strenda_*`, `eml_documents.strenda_*`) and
projects them under one namespaced key:

```json
{"strenda": {"assay_method": "…", "analysis_method": "…", "instrument_calibration": "…"},
 "proteins": [{"id": "p0", "strenda": {"gene_names": ["ADH1"], "preparation": "…", "purity": "…"}}],
 "small_molecules": [{"id": "s0", "strenda": {"purity": "…"}}]}
```

Species values travel with the normal entity update; the document object goes
through `PATCH …/document` as `strenda` (replaced whole; `null` clears it). The
key is **not EnzymeML**: `strip_strenda_extension` (`db/enzymeml_mapping.py`)
removes it in `/files/export/omex` before PyEnzyme sees the document, and
`stripStrendaExtension` (`ui/src/utils/strenda.ts`) removes it before client-side
schema validation. The editors and the Export page tell users these values are
not exported; v1 → v2 conversion does not carry them either.

### Root metadata: rename, references, timestamps

The root of the document is editable on its own through
`PATCH /api/enzymeml/{file_id}/document` (`name`, `description`, `version`,
`created`, v2 `references`, and the v1 citation fields `pubmedid`, `doi`, `url`).
Only the fields sent change; `null` clears one. Each call is one undoable
revision in the change log. The server stamps `modified` (ISO 8601, UTC) on
*every* write — entity edits, whole-document replaces, restores and metadata
patches alike — and sets `created` the first time it is missing, so clients
never send either field. In the canvas the pencil next to the title opens the
document details dialog: a DOI or PubMed ID typed there is stored as a
resolvable link, and v1 documents keep their `pubmedid`/`doi`/`url` fields,
which the v1 → v2 conversion folds into `references`.

Linking a plate-reader file to a v2 document (`POST /api/files/spectrometer/{id}/links`)
appends the file's URL (`{frontend_url}/api/files/spectrometer/{id}`) to the
document's `references`, so the raw data travels with the exported document;
deleting the last link to that file removes the entry again.
`POST /api/files/enzymeml/{id}/spectrometer-links` links several files in one
request, all or none. With `write_references: false` it leaves the document
alone and returns the URLs, so the caller can add them in the same revision as
the measurements.

**Adding stored plate files.** *From plate files* on the canvas opens one dialog
for one or many files already in the workspace: select them, then convert whole
plates (species and calibration shared by all files, or a file's own) or assign
chosen wells to species. Files already linked to the document, or whose readings
differ from the rest, are pointed out first. The import is a single revision.

**Data files inside the COMBINE archive.** An OMEX export
(`POST /api/files/export/omex` with `file_format: "omex"`) bundles the
document's constituent data files, not just links to them: every plate-reader
file linked to the document, plus any `./files/*` members the originally
uploaded archive carried. For **v1** documents they are registered in PyEnzyme's
`file_dict`, so the writer stores them under `./files/<name>` with manifest
entries and a re-import restores them; for **v2** they are added as
`./files/<name>` manifest entries next to `./model.xml` and `./data.tsv`,
leaving PyEnzyme's own layout untouched. Name clashes get a numbered suffix.

PyEnzyme 2.x has no notion of attached files, and `pe.to_sbml` silently drops
the document's `references`, so a v2 `model.xml` would otherwise not say what
the archive carries. The export therefore names every bundled file on the SBML
model as a URL — a MIRIAM `bqmodel:isDerivedFrom` annotation pointing at
`./files/<percent-encoded name>`, relative to `model.xml` so it resolves inside
the archive — and writes the document's `references` back as
`bqmodel:isDescribedBy`. PyEnzyme's reader ignores these annotations, so the
archive still re-imports unchanged (references are not restored on import).
The helpers live in `web/api/rest/export_files.py` and are covered by
`tests/test_export_files.py`. The document details dialog lists the linked
files that will be bundled.


That split is what makes both access patterns cheap: "give me the whole
document" (export, download, WebSocket broadcast) stays a single-row read, while
an edit that touches one vessel writes one row instead of rewriting the
document.

### Schema

| Table | Holds |
|-------|-------|
| `eml_documents` | Document metadata, `source_version` (`v1`/`v2`), `revision` |
| `eml_creators` | v2 `creators` / v1 `author` |
| `eml_vessels` | Vessels |
| `eml_species` | Proteins, small molecules, reactants and complexes, keyed by a `species_type` discriminator |
| `eml_complex_participants` | Complex membership |
| `eml_reactions`, `eml_reaction_elements` | Reactions; reactants/products/modifiers share one table with a `role` column |
| `eml_equations`, `eml_variables` | Document equations and v1 kinetic laws (the latter carry a `reaction_id`) |
| `eml_parameters` | Document parameters and v1 reaction-scoped kinetic parameters |
| `eml_measurements`, `eml_measurement_data`, `eml_replicates` | Measurements and their series |
| `eml_change_log` | Append-only edit history (see [Undo and history](#undo-and-history)) |

Two modelling choices are deliberate and documented in the module docstring:

- **Unit definitions are JSONB value objects, not a table.** EnzymeML v2 embeds
  `UnitDefinition` inline at each use site — there is no document-level unit
  collection to reference — so a unit table would add a join to nearly every
  read and buy no integrity.
- **Bulk numeric series are `float8[]` columns, not a row per point.** A
  measurement's `data`/`time` arrays are always read and written whole and never
  queried element-wise; a row per point would multiply row counts by ~10³–10⁴
  per document. Structure is normalised; bulk scalars are not.

### v1 / v2 fidelity

`db/enzymeml_mapping.py` maps both directions and **round-trips losslessly**: a
v1 document projects back with its own spellings (`vessel_dict`, `educts`,
`protein_id`, `upper`/`lower`/`stdev`), and a v2 document with v2 arrays. Fields
the schema does not model are preserved verbatim in each row's `extra` JSONB
column, so unknown or future spec additions survive a round trip. This is
covered by `tests/test_enzymeml_relational.py`.

### Granular endpoints

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/api/enzymeml/{file_id}/document` | Whole document + revision |
| `GET` | `/api/enzymeml/{file_id}/revision` | Cheap staleness probe |
| `PUT` | `/api/enzymeml/{file_id}/document` | Replace the whole document (`?base_revision=` enforced strictly) — the editor's REST fallback for changes a batch cannot express |
| `POST` | `/api/enzymeml/{file_id}/batch` | Several operations as **one** revision (`?base_revision=` checked per entity) |
| `GET` | `/api/enzymeml/{file_id}/entities/{type}` | One collection |
| `POST` | `/api/enzymeml/{file_id}/entities/{type}` | Create an entity |
| `PATCH` | `/api/enzymeml/{file_id}/entities/{type}/{id}` | Replace an entity in place |
| `DELETE` | `/api/enzymeml/{file_id}/entities/{type}/{id}` | Delete an entity |
| `GET` | `/api/enzymeml/{file_id}/changes` | Paged edit history |
| `POST` | `/api/enzymeml/{file_id}/undo` | Revert the last revision |
| `POST` | `/api/enzymeml/{file_id}/restore/{revision}` | Roll back to a revision |

Entity types: `creator`, `vessel`, `protein`, `small_molecule`, `reactant`,
`complex`, `reaction`, `equation`, `parameter`, `measurement`,
`measurement_data`. Nested types take the owner via `?parent_id=` (only
`measurement_data`, owned by a measurement, today).

Validation runs on both sides. The client checks payloads against
`utils/enzymeml-entity-validation.ts` before sending; the server validates
against the Pydantic DTOs in `rest/enzymeml_schema.py` and then checks that
every id the payload references actually exists in the document, returning 422
with the offending references. Mutations accept an optional
`?expected_revision=`; a mismatch returns **409** rather than silently
overwriting a collaborator's edit. The batch endpoint also takes
`?base_revision=`, the per-entity form the editor uses: it returns 409 only if
a revision after the base touched one of the *same* entities (or the same
root-metadata field, or replaced/restored the whole document), so
collaborators editing different parts of a document both land. Every write
locks the document row (`SELECT … FOR UPDATE`) for its transaction, which
serialises writers to one document and makes that check race-free.

### How the frontend uses them

Editing handlers were **not** rewritten — they still call `setOmexData` with a
whole document. `OmexContext` diffs the new document against the last
server-confirmed state (`utils/enzymeml-diff.ts`) and sends only the entities
that changed, ordered so references resolve (species before the reactions naming
them, deletions last), as one batch carrying the server revision that state
reflects. It falls back to a whole-document replace only when the change cannot
be expressed granularly — v2 creators (which carry no id to address), or more
than 40 entities at once.

There is **one write path whether or not anyone else is connected**. While the
document socket is open the batch travels over it as an `ops` frame; while it
is down, the same batch goes to `POST …/batch` (and a whole-document change to
`PUT …/document`). Both reach the same DAO code, so socket edits get the same
payload validation, reference checks, one-revision-per-gesture history and
per-entity undo as REST edits.

### Live collaborative editing

[`websockets/edits.py`](labnexus_server/web/api/websockets/edits.py) defines the
frames; [`websockets/views.py`](labnexus_server/web/api/websockets/views.py)
runs each in a short database session of its own.

| Direction | Frame | Meaning |
|-----------|-------|---------|
| client → server | `{"type": "ops", "client_seq", "base_revision", "operations": [...]}` | A gesture's entity operations (same shape as `POST …/batch`) |
| client → server | `{"type": "replace", "client_seq", "base_revision", "document"}` | Fallback for changes a batch cannot express; any intervening revision refuses it |
| server → sender | `{"status": "ack", "client_seq", "revision", "modified", "data"?}` | Applied. `data` (the document, as a JSON string) is included only when another revision landed between `base_revision` and this write |
| server → sender | `{"status": "rejected", "client_seq", "reason", "detail", "conflicts", "revision", "data"}` | Refused — `conflict` (stale entity), `invalid` (validation / dangling reference) or `not_found` — with the current state to resync to |
| server → others | `{"status": "update", "data", "revision", "origin", "user"}` | The authoritative projected document after someone else's write. Sent to every *other* socket on the document — including the author's other tabs, on any worker — and never echoed to the socket that wrote |

**Consistency model.** Conflicts are resolved per entity, first writer wins.
The server refuses a write built on a stale copy of an entity someone else has
since changed; edits to different entities merge. The client keeps at most one
write in flight, and folds every incoming state (broadcast, ack with `data`,
rejection, revision poll) into the editor with a three-way merge
(`mergeDocuments` in `utils/enzymeml-diff.ts`; base = the last state both sides
agreed on). Local edits not yet sent survive it, and where both sides changed
the same entity the server's version is kept and the user is told what was
overridden. Self-checks: `npm run check:merge`.

Broadcasts are filtered by revision, not by user: a frame whose revision is not
newer than the one the tab already holds is ignored. That is what lets a tab
receive changes made by the same person in another tab or through REST (undo, a
kinetic fit) while ignoring the broadcast of its own REST write.

### Undo and history

Every mutation bumps `eml_documents.revision` once and appends rows to
`eml_change_log` carrying the affected entity's `before` and `after` state. That
pair is what makes both features work off the same data: **undo** re-applies
`before` for the newest revision, and **restoring** to revision *N* walks every
row newer than *N* backwards doing the same, through the same granular
primitives that applied them.

History is never rewritten. A restore is recorded as a *new* revision, so a
restore can itself be undone — which is why the log keeps growing after one, and
why the UI shows rolled-past entries as superseded rather than removing them.

Users reach this through **History** on the canvas toolbar
(`components/modals/DocumentHistoryModal.tsx`).

### Migrating existing documents

The Alembic migration is **schema only**. Decomposing a stored document needs
the full v1/v2 mapping layer, and calling application code from a migration pins
it to today's models. Existing documents convert instead:

- **lazily** — the first granular request for a file decomposes its blob on the
  spot, so nothing needs to have run in advance; or
- **eagerly** — `uv run python -m labnexus_server.db.backfill_enzymeml`
  (`--dry-run` to preview). Re-running is safe; already-converted files are
  skipped.

Until a document is converted its blob stays authoritative and every
whole-document endpoint keeps working unchanged.


## Opentrons protocols

The **Opentrons** tab of the Import page accepts Python protocols (OT-2 and Flex)
and Protocol Designer JSON, with custom labware definitions if needed. Each upload
is simulated in a sandboxed container
([`deploy/opentrons`](deploy/opentrons/README.md)) and gets a verdict:

| Verdict | Meaning | Usable in a document |
|---------|---------|----------------------|
| Valid | Runs to the end in the simulator | Yes |
| Invalid | Fails; the error and line are shown | No |
| Unverified | Could not be checked (simulator unavailable, or a newer API level) | Only with well contents |

The report shows metadata, parameters, liquids, deck, pipettes and the final
contents of every well, calculated from the simulated pipetting. It appears after
upload, under **View protocol** in My Files, and when adding to a document.

**From protocol** on the Canvas, or **Use in a document** on the report, adds any
combination of vessels (one per plate), species (one per liquid) and measurements
(one per filled well). Each plate and liquid can be something new, an existing entry
of the document, or left out; one with the name of an existing entry reuses it.

Names are editable and start as the protocol's own: the declared liquid name or
labware label, else the variable holding the well or labware (`enzyme = rack["A1"]`
becomes `enzyme`), else the position. Protocols uploaded before variable names were
read need **Check again** once.

Initial concentrations are calculated when the stock concentration is given. Only v2
documents are supported. Readings, pH and reactions are not in a protocol and have
to be added separately. The protocol file is linked to the document and included
in its OMEX export.

Limits: runtime parameters use their default values, and evaporation, dead volume
and pipetting error are not modelled.

Code: `labnexus_server/opentrons_bridge/` (client, liquid tracking, report,
mapping), `labnexus_server/web/api/opentrons/`, `ui/src/components/opentrons/`.

## Plate reader / spectrometer parsing

The `labnexus_server/web/api/spectrometers/` module implements a structured pipeline for importing microplate reader instrument exports. Uploads are stored as [`UnifiedPlateReaderOutput`](labnexus_server/web/api/spectrometers/structured_schema.py) JSON alongside the raw file binary, then displayed in the `SpectrometerSummary` UI on the **My Files** page.

### Supported instruments

| `SpectrometerModel` enum value | Instrument | Parser | Formats |
|-------------------------------|-----------|--------|---------|
| `multiSkanSkyHigh` | Thermo Fisher Multiskan SkyHigh | `parse_multiskan_file()` | SkanIt `.xlsx`; kinetic + endpoint |
| `tecanSparkControl` | Tecan Spark / SparkControl | `SparkControlParser.parse()` | SparkControl `.xlsx`; kinetic + endpoint |
| `tecanMagellan` | Tecan Magellan | `parse_magellan_file()` | Magellan `.xlsx`; long-format endpoint and grid-format kinetic |
| `tecanSpark` | Tecan Spark (legacy) | `SparkControlParser.parse()` | Same as `tecanSparkControl`; kept for backward-compat |
| `spectroStarNano` | BMG Labtech SPECTROStar Nano | `parse_spectrostar_file()` | MARS `.xlsx`; kinetic; absorbance plus instrument temperature trace |
| `spectraMax190` | Molecular Devices SpectraMax 190 | `parse_spectramax_file()` | SoftMax Pro Classic `.txt`; kinetic; European decimal separator |
| `biotekEpoch2` | Agilent BioTek Epoch 2 | `parse_epoch2_file()` | Gen5 `.xlsx`; kinetic; elapsed-time datetime/timedelta encoding |
| `multiskanSpectrum1500` | Thermo Multiskan Spectrum 1500 | `parse_multiskan_spectrum_file()` | `.txt`; multi-wavelength; iteration-index domain (no timestamps) |

Example source files for all models live in `files/readers/`.

### `UnifiedPlateReaderOutput` schema (v2 columnar)

Defined in [`structured_schema.py`](labnexus_server/web/api/spectrometers/structured_schema.py). The root object is `UnifiedPlateReaderOutput`:

```
UnifiedPlateReaderOutput
├── schema_version: "2.0.0"
├── metadata: InstrumentMetadata
│   ├── file: FileMetadata        (file_name, raw_file_format, …)
│   ├── software: SoftwareMetadata (software_name, software_version)
│   ├── device: DeviceMetadata    (manufacturer, model_number, serial, firmware)
│   ├── experiment: ExperimentMetadata (experiment_type, protocol_name, analyst,
│   │                                   measurement_time, container_type,
│   │                                   well_count, plate_layout_rows/columns)
│   └── custom_info: dict         (vendor-specific catch-all)
└── measurement_groups: list[MeasurementGroup]
    └── MeasurementGroup
        ├── device_control: DeviceControl (measurement_type, detector_wavelength,
        │                                  excitation_wavelength, emission_wavelength,
        │                                  compartment_temperature, number_of_averages, …)
        ├── measure_unit: str     ("AU" for absorbance, "RFU" for fluorescence, "C" for temperature)
        ├── domain: Domain | None (shared time / wavelength axis; None for endpoint reads)
        │   └── {name, unit, values: list[float]}
        ├── series: list[Series]  (one per well)
        │   └── Series {location, values: list[float|null] | null, value: float | null}
        └── auxiliary: list[AuxiliarySeries]  (e.g. temperature trace for kinetics)
```

**Endpoint reads** (`domain=None`): each `Series` carries a scalar `value`; well count matches `plate_well_count`.

**Kinetic / spectral reads** (`domain` set): each `Series.values` vector aligns positionally to `domain.values`. Environmental traces (temperature) attach as `AuxiliarySeries` at the group level instead of duplicating the domain per well.

`MeasurementGroup.expand()` and `UnifiedPlateReaderOutput.expand()` rehydrate the columnar layout back to self-describing per-well `Measurement` records (each with its own `DeviceControl`, `Sample`, and `DataCube`).

### Magellan export formats

Magellan produces two structurally incompatible xlsx layouts.

**Long format** (endpoint reads, single metadata block): a wide-table layout with a `"Well positions"` header row. Labels are columns; wells are rows. Each label column may carry a `"Label=<wavelength>"` annotation header. Format detection: presence of `"Well positions"` in row 0.

**Grid format** (kinetic/multi-label reads): repeated cycles, each headed by a `"Date of measurement:"` metadata block. Within each cycle, labels appear as horizontal plate-map grids preceded by a timepoint row (e.g. `"45s"`) that encodes the within-cycle time offset. Format detection: presence of a `<>` cell in the first 25 rows.

### Upload flow

```
POST /api/files/spectrometer/upload
    ├── form: workspace_id (UUID), model (SpectrometerModel), file (.xlsx)
    ├── Parser selected by model enum value
    ├── Parsed → UnifiedPlateReaderOutput
    ├── Stored: raw bytes (file_content), JSON (original_state), spec_type
    └── Returns: {file_id, data: <parsed JSON>}
```

#### Batch import

Files dropped on the **Spectrophotometric** tab (or picked, or whole folders) are
listed first and nothing is sent until the user imports a selection. A single file
dropped on an empty list goes straight to the duplicate check.

| Input | Effect |
|-------|--------|
| Click / drag across rows | Select that row / those rows only |
| Ctrl or ⌘ + click, checkbox | Toggle a row; dragging on applies the same to further rows |
| Shift + click, Shift + ↑ ↓ Home End PgUp PgDn | Range from the last row picked (with Ctrl/⌘: added to the selection) |
| ↑ ↓ Home End PgUp PgDn, then Space | Move without selecting, then toggle |
| Ctrl/⌘ + A; Esc or Ctrl/⌘ + Shift + A | Select all; select none |
| Enter; Delete | Import the selection; take it off the list |

The selection is then checked in one request, `POST /api/files/spectrometer/duplicates`,
which takes SHA-256 digests rather than contents:

- **Same content** as a file in the workspace (under any name) or as an earlier file in
  the selection: skipped unless the user chooses to import it.
- **Same name, different content**: imported as `name (2).xlsx` unless skipped.

Stored files are never replaced. Browsers can hash only on HTTPS or localhost; elsewhere
only names are compared and the page says so. Uploads then run one after another with
`reject_mismatch`, so a file from another instrument than the chosen one is refused with
409 and the user is asked which reader to use. Files that fail stay on the list.

After upload, `SpectrometerSummary.tsx` fetches `GET /api/files/spectrometer/{file_id}` and renders the structured result — instrument metadata, per-group device control settings, per-well tabular data (endpoint), or kinetic time series (per-well charts). The user can edit metadata fields and save via `PUT /api/files/spectrometer/{file_id}`.

---

## API reference

All routes mount on the FastAPI `api` service. Router aggregation lives in [`labnexus_server/web/api/router.py`](labnexus_server/web/api/router.py). OpenAPI/Swagger is available in development at `/devdocs`.

### Router map

| Prefix | Module | CAPTCHA reverify | Typical auth |
|--------|--------|------------------|--------------|
| `/api` (REST) | [`rest/views.py`](labnexus_server/web/api/rest/views.py) | Yes (`require_captcha_valid`) | Active verified user |
| `/api` (WebSocket) | [`websockets/views.py`](labnexus_server/web/api/websockets/views.py) | No | Cookie JWT + workspace ACL |
| `/api/messages` | [`messaging/views.py`](labnexus_server/web/api/messaging/views.py) | Yes (REST); no for `/api/messages/ws` | Active verified user; contacts only for threads — see [Direct messaging](#direct-messaging) |
| `/auth`, `/users` | [`users/views.py`](labnexus_server/web/api/users/views.py) | Login/register/forgot only (CapJS ASGI) | Mixed (see auth table) |
| `/api/admin` | [`users/views.py`](labnexus_server/web/api/users/views.py) | No | Admin |
| `/captcha` | [`captcha/views.py`](labnexus_server/web/api/captcha/views.py) | N/A | Public / active user |
| `/health` | [`monitoring/views.py`](labnexus_server/web/api/monitoring/views.py) | No | Public |
| `/echo`, `/dummy` | echo / dummy | No | Public (test) |

### Security model

```mermaid
flowchart TB
    REQ[HTTP request]

    REQ --> CAP_ASGI{CapJS enabled and<br/>auth POST path?}
    CAP_ASGI -->|yes| CAP_TOKEN[Require cap_token in body]
    CAP_ASGI -->|no| AUTH_ROUTE{Route type?}

    CAP_TOKEN --> AUTH_ROUTE

    AUTH_ROUTE -->|/api REST| REV[require_captcha_valid]
    AUTH_ROUTE -->|/api/search| ANON[require_authenticated_or_approved_anonymous]
    AUTH_ROUTE -->|/api/admin| ADMIN[current_admin_user]
    AUTH_ROUTE -->|/users/me etc.| USER[current_active_user verified]
    AUTH_ROUTE -->|public| PUB[No auth]

    REV --> JWT[JWT cookie or Bearer]
    ANON --> JWT2[JWT or lnx_anon_token cookie]
    ADMIN --> JWT
    USER --> JWT

    JWT --> SESSION[UserSessionTrackingMiddleware]
    JWT2 --> SESSION
```

| Mechanism | Where | Behaviour |
|-----------|-------|-----------|
| **CapJS (initial)** | `CaptchaASGIMiddleware` on `POST /auth/register`, `/auth/cookie/login`, `/auth/jwt/login`, `/auth/forgot-password` | Strips `cap_token` from body after verification |
| **CapJS (reverify)** | `require_captcha_valid` on `/api` REST router | Active users must pass region/rate checks or call `POST /captcha/reverify` |
| **JWT session** | `fastapiusersauth` cookie or `Authorization: Bearer` | 12-hour lifetime; used by REST, admin, settings |
| **Email verification** | fastapi-users `requires_verification=True` on login and `/users/me` | Unverified users cannot obtain a session for protected routes |
| **Workspace ACL** | [`rest/access.py`](labnexus_server/web/api/rest/access.py) | Owner, `user_edit_access`, or `user_view_access` on workspace-scoped file operations |
| **WebSocket ACL** | [`websockets/views.py`](labnexus_server/web/api/websockets/views.py) | Cookie JWT only; edit vs view based on workspace lists |
| **Anonymous access** | `lnx_anon_token` cookie + IP binding | Search endpoints; gated by admin-approved grant and `anonymous_access_enabled` |
| **Admin** | `is_superuser` | `/api/admin/*`; superuser also required for `PATCH/DELETE /users/{id}` |
| **Session audit** | `UserSessionTrackingMiddleware` | Records IP, geolocation, user-agent per authenticated request |

Workspace and file authorization helpers (`require_workspace_access`, `require_file_access`) enforce ACL on REST file/workspace endpoints. Shared editors may delete files; viewers may read and export.

### Authentication and user endpoints

fastapi-users provides the core auth surface (prefixes relative to app root):

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| `POST` | `/auth/register` | Public + CAPTCHA | Create account |
| `POST` | `/auth/cookie/login` | Public + CAPTCHA | Session cookie |
| `POST` | `/auth/jwt/login` | Public + CAPTCHA | Bearer token |
| `POST` | `/auth/forgot-password` | Public + CAPTCHA | Password reset request |
| `POST` | `/auth/reset-password` | Public (token) | Set new password |
| `POST` | `/auth/request-verify-token` | Public | Resend verification email |
| `POST` | `/auth/verify` | Public (token) | Confirm email |
| `GET/PATCH` | `/users/me` | Verified active user | Profile and password |
| `GET/PATCH/DELETE` | `/users/{id}` | Superuser | Admin user CRUD |
| `GET` | `/auth/{provider}/cookie/authorize` | Public | OAuth login (per configured provider) |
| `GET` | `/auth/{provider}/cookie/associate/authorize` | Verified user | Link OAuth account |

Custom auth routes ([`users/views.py`](labnexus_server/web/api/users/views.py)):

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/auth/user/email/verify` | Pre-registration SMTP + availability check |
| `GET` | `/auth/user/linked-accounts` | OAuth link status |
| `POST` | `/auth/user/unlink/{provider}` | Remove linked OAuth provider |
| `GET` | `/auth/public` | Anonymous access flag + public endpoint list |
| `POST` | `/auth/anonymous/request` | Request anonymous API access |
| `GET` | `/auth/anonymous/status/{id}` | Poll approval (IP-bound) |
| `POST` | `/auth/anonymous/activate/{id}` | Receive anonymous token |
| `GET` | `/auth/anonymous/me` | Profile for auth or anonymous client |

Admin routes are documented in [User settings and admin panel](#user-settings-and-admin-panel).

### Experimental data management (REST `/api`)

Primary handlers: [`rest/views.py`](labnexus_server/web/api/rest/views.py). All endpoints require an **active verified user** plus CAPTCHA reverify when enabled.

#### Workspaces

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/api/workspaces/` | List owned and shared workspaces with files and pending invites |
| `POST` | `/api/workspace/create` | Create workspace (optional time-series schema) |
| `POST` | `/api/workspace/createblank` | Create empty workspace |
| `POST` | `/api/workspace/delete` | Delete workspace (owner only) |
| `GET` | `/api/workspace/byuserid` | Raw workspace list for current user |
| `GET` | `/api/workspace/wsname_userid` | Lookup workspace by name |
| `GET` | `/api/workspace/check` | Check workspace exists for user |

#### Workspace sharing

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/api/workspaces/share` | Email share link (`/workspaces/claim/{token}`) |
| `GET` | `/api/workspaces/claim/{token}` | Accept invitation |
| `POST` | `/api/workspaces/revoke` | Revoke view/edit access for an email |

#### EnzymeML / OMEX files

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/api/files/omex/create` | Create blank EnzymeML v2 document in workspace |
| `POST` | `/api/files/upload/omex` | Upload `.omex` archive (PyEnzyme v1 parse) |
| `POST` | `/api/files/upload/omex2` | Upload `.omex` archive (PyEnzyme v2 parse; v2-native or SBML-master archive) |
| `POST` | `/api/files/upload/enzymeml-json` | Upload EnzymeML **v1** JSON (PyEnzyme v1) |
| `POST` | `/api/files/upload/enzymeml-json2` | Upload EnzymeML **v2** JSON body (PyEnzyme v2 Pydantic model) |
| `POST` | `/api/files/convert/v1-to-v2` | Persist a client-converted v1→v2 document as a new file (source untouched); see [EnzymeML v1 and v2 compatibility](#enzymeml-v1-and-v2-compatibility) |
| `GET` | `/api/files/omex/original_state` | Original parsed state |
| `GET` | `/api/files/omex/updated_state` | Current annotation state (editor load) |
| `GET` | `/api/files/omex/meas_data` | Measurement dict from stored OMEX binary |
| `POST` | `/api/update_omex_state` | Persist full document JSON (+ WebSocket broadcast). Legacy: still used by the spectrometer modals; the canvas editor uses the granular endpoints |
| `POST` | `/api/files/state` | Read annotation state by file ID |
| `POST` | `/api/files/export/omex` | Export as xml/json/yaml/omex from stored state |
| `POST` | `/api/files/state/toomex` | Build OMEX from spectrometer Excel + annotations |
| `POST` | `/api/files/delete` | Delete file (workspace edit access) |
| `GET` | `/api/files/listdict` | File metadata dict for a workspace |
| `GET` | `/api/files/{file_id}/viewers` | Live WebSocket viewer count (global across workers) |

#### Direct messaging

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/api/messages/contacts` | Contacts (with unread counts and last-message time), incoming requests, outgoing pending requests |
| `POST` | `/api/messages/contacts/invite` | Invite an email address; constant `202` reply regardless of whether it is registered (20/hour) |
| `POST` | `/api/messages/contacts/invites/{id}/accept` · `/decline` | Answer a request addressed to you |
| `DELETE` | `/api/messages/contacts/invites/{id}` | Cancel a request you sent |
| `DELETE` | `/api/messages/contacts/{contact_id}` | Remove a contact (both directions) |
| `GET` | `/api/messages/threads/{contact_id}?before&limit` | Page through a conversation, newest last |
| `POST` | `/api/messages/threads/{contact_id}` | Send a message (contacts only, ≤ 4000 chars, 60/minute); pushes to both people's tabs |
| `POST` | `/api/messages/threads/{contact_id}/read` | Mark the thread read; the sender's tabs learn of it |
| `GET` | `/api/messages/unread` | Total unread (sidebar badge) |
| `WS` | `/api/messages/ws` | Per-user notification socket (`message`, `read`, `contacts_changed`) |

#### Spectrometer / plate data

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/api/files/spectrometer/upload` | Parse and store an instrument xlsx export as `UnifiedPlateReaderOutput` (`model` form field required; `workspace_id` optional — omitting it targets the caller's [Pyprobe workspace](#pyprobe-bench-client-access)); see [Plate reader parsing](#plate-reader--spectrometer-parsing) |
| `POST` | `/api/files/spectrometer/duplicates` | Which files (`size`, `sha256`) a workspace already holds, and the file names in use in it (edit access required) |
| `GET` | `/api/files/spectrometer/{file_id}` | Retrieve stored structured data for a spectrometer file |
| `PUT` | `/api/files/spectrometer/{file_id}` | Replace stored structured data (edit access required) |
| `DELETE` | `/api/files/spectrometer/{file_id}` | Delete a spectrometer file and its stored data (edit access required) |
| `POST` | `/api/files/opentrons/upload` | Store a protocol (and optional custom labware), simulate it and return the report; see [Opentrons protocols](#opentrons-protocols) |
| `GET` | `/api/files/opentrons/{file_id}` | Stored report of a protocol |
| `POST` | `/api/files/opentrons/{file_id}/verify` | Simulate again and update the report (edit access required) |
| `POST` | `/api/files/opentrons/{file_id}/enzymeml` | Preview the EnzymeML v2 content, nothing is saved |
| `POST` | `/api/files/opentrons/{file_id}/document` | Create a v2 document, or add to the one in `omex_file_id` as a single revision |
| `POST` | `/api/files/getplatedata` | Processed plate time-series (legacy `tecanSpark` handler) |
| `GET` | `/api/files/getrawjson` | Raw spreadsheet as JSON (`file_id` UUID) |
| `POST` | `/api/files/spectrometer/activewells` | Active well/column headers |
| `POST` | `/api/files/spectrometer/dict` | Column headers + empty measurement scaffold |
| `POST` | `/api/files/download` | Download raw file bytes |

#### Misc

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/api/files/upload/pyprobe` | Save file to server disk (pyProbe bench client) |
| `WS` | `/api/group-edit/{file_id}/ws` | Real-time collaborative editing |

#### pyProbe access tokens

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/auth/pyprobe/token` | **Unauthenticated.** Exchange `email` + pyProbe token for a bearer session |
| `GET` | `/api/pyprobe/tokens` | List the caller's tokens (secrets are never returned) |
| `POST` | `/api/pyprobe/tokens` | Mint a token; the raw value is in this response only |
| `DELETE` | `/api/pyprobe/tokens/{token_id}` | Revoke one of the caller's tokens |

### pyProbe bench client access

pyProbe runs unattended next to an instrument, so it cannot complete the
cookie + CAPTCHA + MFA sign-in the browser uses. Instead the user mints a
**personal access token** under `/settings/pyprobe`, and the bench client
exchanges it for a short-lived session on each run:

```
POST /auth/pyprobe/token   {"email": "...", "token": "lnxp_..."}
  -> {"access_token": "<JWT>", "expires_in": 43200, "default_workspace_id": "..."}

Authorization: Bearer <JWT>   on every subsequent /api call
```

Properties worth knowing:

- **Only the HMAC is stored** (`pyprobe_tokens.token_hash`, keyed by
  `users_secret`). The raw value is shown once at creation and is
  unrecoverable — a lost token is replaced, not recovered.
- **Expiry is chosen by the user** (1–365 days) and is mandatory. A session
  minted from a token never outlives that token: its lifetime is
  `min(pyprobe_session_lifetime_seconds, time left on the token)`.
- **Both halves are required.** A token alone is not enough — the request must
  also carry the owner's email. Every failure returns the same opaque 401 so
  the endpoint is not an oracle for which addresses have bench clients.
- **The session JWT carries a `pyprobe` claim**, which waives CAPTCHA
  re-verification (`web/middleware/reverify.py`) — there is no browser at the
  bench to render a CapJS challenge, so a region change or an upload burst
  would otherwise strand the client. The claim's signature is verified, so it
  cannot be forged into a waiver.
- **`mfa_authenticated` is set** on that JWT: the access token *is* the second
  factor here, having been minted from an already-MFA-satisfied browser
  session. Without it `MFAAwareJWTStrategy` would reject every request from an
  MFA-enabled user's bench client.
- **The exchange endpoint is throttled per IP**
  (`pyprobe_auth_rate_limit_*`), since it is unauthenticated by definition.

**Default workspace.** A spectrometer upload that names no `workspace_id`
lands in the caller's workspace named `Pyprobe`, created on first use
(`WorkSpaceDAO.get_or_create_pyprobe_workspace`). Rename or delete it and the
next sync simply creates a fresh one.

### EnzymeML v1 and v2 compatibility

The backend stores documents in their **native shape** per upload path:

| Upload route | Parser | `spec_type` | Stored shape |
|--------------|--------|-------------|--------------|
| `/api/files/upload/omex` | PyEnzyme v1 | `EnzymeMLV1 Omex` | v1 dict keys (`vessels`, `meas_data`, …) |
| `/api/files/upload/omex2` | PyEnzyme v2 | `EnzymeMLV2 Omex` | v2 arrays (`vessels[]`, `measurements[]`, …) |
| `/api/files/upload/enzymeml-json` | PyEnzyme v1 | `EnzymeMLV1 JSON` | Full v1 dump (`vessel_dict`, `measurement_dict`, …) |
| `/api/files/upload/enzymeml-json2` | PyEnzyme v2 | `EnzymeMLV2 JSON` | v2 arrays (`vessels[]`, `measurements[]`, …) |
| `/api/files/omex/create` | DAO template | `EnzymeMLV2 Definition` | Empty v2 skeleton (`version: "2.0"`) |

Frontend compatibility ([`ui/src`](ui/src)):

```mermaid
flowchart LR
    UPLOAD[ImportPage upload] --> API[REST upload endpoint]
    API --> DB[(updated_annotation_state JSON)]
    DB --> LOAD[OmexContext selectOmex]
    LOAD --> PREP[prepareLoadedOmexData]
    PREP --> V1{v1?}
    V1 -->|yes| ADAPT[v1ToInternal — dict format]
    V1 -->|no| V2[v2 arrays unchanged]
    ADAPT --> CANVAS[Canvas + unified hooks]
    V2 --> CANVAS
    CANVAS --> SAVE[WebSocket ops frame, or POST /api/enzymeml/id/batch]
```

- **Version detection** — [`detectEnzymeMLVersion`](ui/src/utils/enzymeml-adapter.ts): `version` field or arrays → v2; `*_dict` keys → v1.
- **Load normalization** — `prepareLoadedOmexData` (called from [`OmexContext`](ui/src/contexts/OmexContext.tsx)) runs `v1ToInternal` for v1 payloads, mapping `meas_data` / `measurement_dict` into the internal dict model the editor expects.
- **v2 upload validation** — ImportPage runs AJV against [`ui/src/specs/enzymeml-v2.json`](ui/src/specs/enzymeml-v2.json) and optional JSON-LD expansion before `POST /api/files/upload/enzymeml-json2`.
- **v1 upload validation** — Structural checks via [`validateEnzymeMLV1`](ui/src/types/enzymeml-v1-types.ts).
- **UI branching** — `sourceVersion` and `isV2Doc()` (array vs dict collections) drive labels, modals, and handlers in Canvas/EditCreateTab.
- **Live sync** — edits go out as granular operation frames; broadcasts carry the server's projected document, which the client normalises with `prepareLoadedOmexData` (a no-op for an already-internal v1 document) and merges with its unsent local edits.

**Note:** Each ImportPage OMEX tab posts to the endpoint for its own version — the v2 tab to `/api/files/upload/omex2` (PyEnzyme v2), the v1 tab to `/api/files/upload/omex` (PyEnzyme v1). `upload/omex2` accepts both a v2-native archive and an SBML-master archive (the v1-style OMEX convention), which PyEnzyme converts to v2 on ingest.

#### Permanent v1 → v2 upgrade (Convert page)

The compatibility layer above lets v1 documents load and edit in the same UI as v2, but it never
changes what's stored — a v1 file stays v1 forever unless the user explicitly upgrades it. That's
what [`/dash/:id/convert`](ui/src/components/dash/ConvertPage.tsx) does: it builds a real, standalone
v2 document from a v1 source and saves it as a **new** file, leaving the original untouched.

```mermaid
flowchart LR
    LOAD[fetchOmexData v1 file] --> INTERNAL[v1ToInternal]
    INTERNAL --> IDS[normalizeV1Identifiers]
    IDS --> ANALYZE[analyzeConversionRequirements]
    ANALYZE -->|blocking issues| RESOLVE[User assigns vessels / creators in ConvertPage]
    RESOLVE --> ANALYZE
    ANALYZE -->|clear| BUILD[internalToV2]
    BUILD --> CVALID[Client AJV validation]
    CVALID -->|valid| POST[POST /api/files/convert/v1-to-v2]
    POST --> SVALID[pe.EnzymeMLDocument re-validation]
    SVALID --> STORE[(New file: name_to_v2_date.json)]
```

- **Blocking prerequisites** — [`analyzeConversionRequirements`](ui/src/utils/v1-to-v2-convert.ts) flags
  anything v2 requires that v1 doesn't guarantee: every protein/small molecule/complex needs a
  `vessel_id` naming an existing vessel, every vessel needs a volume and unit, and the document needs
  at least one creator with a first name, last name, and email.
  `ConvertPage` renders these as inline fix-it forms (assign an existing vessel, create a new one,
  fill in creator fields) and disables the Convert button until `analyzeConversionRequirements`
  returns no issues.
- **Identifiers** — [`normalizeV1Identifiers`](ui/src/utils/v1-normalize-ids.ts) gives every entity the
  unique `id` and the `name` v2 requires. Existing ids are kept; a missing one falls back to the v1 dict
  key and otherwise is generated (`p0`, `s1`, …), as is a duplicate (proteins, small molecules and
  complexes share one id space). Every reference is rewritten to match.
- **Automatic transformations** — handled by [`internalToV2`](ui/src/utils/enzymeml-adapter.ts), same
  function the live editor uses to normalize v1 data for display:
  - **Replicate expansion** — v2 has no replicate concept (one data series per species per
    measurement). A species with a single replicate converts directly; a species with N replicates
    keeps its first on the original measurement and spins each additional replicate into its own new
    measurement, so every data point survives.
  - **Unit carry-over** — v1 unit strings are wrapped into v2's structured `UnitDefinition.name`
    unchanged rather than dropped or re-parsed, so [`MetricConverter`](ui/src/lib/metric-converter.ts)'s
    existing `KIND_ALIASES` table (already keyed off the same v1-style abbreviations, e.g.
    `mmol`/`ml`/`mg`) recognizes them for chart/unit conversion after the round-trip.
  - **Parameter consolidation** — v1's document-level and inline-per-reaction kinetic parameters are
    merged into v2's single top-level parameter list, with each reaction's equation re-linked to its
    parameters by name. Reactions that use one name for different values keep both: the later one is
    renamed (`Km_r1`), in its equation too.
  - **Schema conformance** — nulls, non-numeric points and values outside v2's vocabulary (the v1 data
    types `feed`/`biomass`, pH outside 0–14) are left out rather than exported. Each change made to a
    particular document is listed on the page. `npm run check:convert` (in `ui/`) checks all of this
    against the v2 schema; pass it v1 JSON files to check those as well.
  - Defaults are filled in for fields v2 requires but v1 doesn't always set (`reversible` on
    reactions, and modifier `role` where v1's SBO term does not give it), and v1's "reactants"/"educts" collections are renamed to v2's "small
    molecules"/"reactants" — same data, new vocabulary.
- **Double validation** — the built document is validated client-side against the v2 JSON schema
  ([`getEnzymeMLValidator`](ui/src/utils/jsonschema-enzymeml-validator.ts)) before the network call;
  errors surface inline via `ValidationWarningsDrawer` and nothing is sent. The server independently
  re-validates via the `pe.EnzymeMLDocument` Pydantic body parameter on
  `POST /api/files/convert/v1-to-v2` (`convert_v1_to_v2` in
  [`rest/views.py`](labnexus_server/web/api/rest/views.py)) before persisting — the same
  parse-as-validation pattern `/files/upload/enzymeml-json2` uses.
- **Non-destructive** — the converted document is stored as a new file (`{name}_to_v2_{date}.json`,
  `spec_type: "EnzymeMLV2 JSON"`) alongside the source; the source v1 file is never modified, so
  conversion can be re-run at any time (e.g. after fixing the source document).

### Utilities

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| `GET` | `/captcha/config` | Public | CapJS `enabled` + `site_key` |
| `POST` | `/captcha/reverify` | Active user | Clear CAPTCHA reverify flag |
| `GET` | `/health` | Public | Health check |
| `POST` | `/echo/` | Public | Echo test payload |

### Data model (backend)

EnzymeML documents are persisted relationally in [`db/models/enzymeml_models.py`](labnexus_server/db/models/enzymeml_models.py) and file metadata in [`db/models/file_meta_models.py`](labnexus_server/db/models/file_meta_models.py). DAOs in [`db/dao/`](labnexus_server/db/dao/) encapsulate queries — views should not embed complex SQL.

Key concepts:

- **Workspace** — User-owned project container; share lists (`user_view_access`, `user_edit_access`) and email/token-based sharing.
- **FileDataStoreModel** — Uploaded file bytes + `original_state` / `updated_annotation_state` JSON blobs.
- **Time series / vessels / compounds** — Linked experimental entities (EnzymeML domain); populated on OMEX parse and export paths.

---

## Migrations

Schema changes use **Alembic**, which is the single source of truth: the app runs
`alembic upgrade head` on startup (`_migrate_schema` in
[`web/lifetime.py`](labnexus_server/web/lifetime.py)) instead of `create_all()`. Scripts live in
`labnexus_server/db/migrations/versions/`.

`alembic upgrade head` builds a database from empty. Revision `9f2b7c41a05e` is the **baseline**:
the fifteen tables (`user`, `workspaces`, `containers`, …) that originally came from `create_all()`
and were never in any migration, which is why the chain could not previously run on a fresh
database. It is a historical snapshot and must not be edited to match current models.

A database provisioned by the old `create_all()` path is **adopted automatically** on first
startup: it is stamped at `ADOPTED_SCHEMA_REVISION` (the last revision whose effects such a
database already contains) and only later revisions are applied. No manual `alembic stamp` needed.

[`tests/test_migrations.py`](labnexus_server/tests/test_migrations.py) builds a throwaway database
from the chain and diffs it against the ORM metadata, so a model change without a migration fails
CI with the exact missing operation.

```bash
uv run alembic upgrade head
uv run alembic upgrade "<revision_id>"
```

### Revert

```bash
uv run alembic downgrade <revision_id>
uv run alembic downgrade base
```

### Generate

```bash
uv run alembic revision --autogenerate -m "description"
uv run alembic revision -m "description"
```

Review autogenerated migrations before applying — renames and data migrations are not detected automatically.

---

## Testing

### Docker (recommended)

```bash
docker compose -f compose.yml -f deploy/compose.dev.yml run --build --rm api pytest -vv .
docker compose -f compose.yml -f deploy/compose.dev.yml down
```

### Native

1. Start Postgres (if needed):

```bash
docker run -p 5432:5432 \
  -e POSTGRES_PASSWORD=labnexus_server \
  -e POSTGRES_USER=labnexus_server \
  -e POSTGRES_DB=labnexus_server \
  postgres:16-bookworm
```

2. Run tests:

```bash
uv run pytest -vv .
```

The same suite runs on every push and PR against a PostgreSQL service container — see [Continuous integration](#continuous-integration).

---

## Pre-commit hooks

```bash
uv run pre-commit install          # once
uv run pre-commit run --all-files  # run everything now
```

[`.pre-commit-config.yaml`](.pre-commit-config.yaml) runs on every commit:

| Hook | Notes |
|------|-------|
| `ruff check --fix`, `ruff format` | **Local** hooks invoked via `uv run`, not the upstream mirror repo, so they use the exact versions in `uv.lock` and the `[tool.ruff]` config in `pyproject.toml`. This project is uv-only. |
| `check-ast`, `check-toml`, `check-yaml`, `check-json` | `check-yaml` runs `--unsafe` (syntax-only) because compose files use Compose-specific tags (`!reset` in `deploy/compose.dev.yml`); `check-json` skips `ui/tsconfig*.json`, which are JSONC. |
| `trailing-whitespace`, `end-of-file-fixer` | Excluded from `files/`, `labnexus_server/static/` and `ui/src/specs/` — byte-sensitive fixtures, vendored assets and upstream spec copies. |
| `check-merge-conflict`, `check-case-conflict`, `check-added-large-files` (1 MB), `detect-private-key` | See the caveat below. |

Two hooks are **manual-stage** — they need the whole project and are too slow for every commit:

```bash
uv run pre-commit run --hook-stage manual mypy
uv run pre-commit run --hook-stage manual ui-typecheck
```

The whole config skips `files/notebooks/` (shell snippets saved with a `.py` extension), plus the deprecated `ux/`, `uui/` and `vite_ui_example/` trees.

Two deliberate omissions:

- **`mixed-line-ending` is not enabled.** The instrument fixtures under `files/readers/` are CRLF and the parsers depend on it (`spectramax_190_parse.py` does `text.split("\r\n")`) — normalizing to LF would silently break spectrometer parsing.
- **`detect-private-key` runs with no exclusions.** `deploy/postal/config/signing.key` is generated per deployment and is gitignored.

---

## Continuous integration

[`.github/workflows/tests.yml`](.github/workflows/tests.yml) runs on every push and pull request, with `concurrency` set so a new push to the same branch cancels the run still in flight.

| Job | Blocking? | What it runs |
|-----|-----------|--------------|
| `pytest` | **Yes** | `uv run pytest -vv --cov=labnexus_server labnexus_server/tests/` against a `postgres:16-bookworm` service container (health-checked). `LABNEXUS_SERVER_SENTRY_DSN` is forced empty so a CI run can never report into a real Sentry project. |
| `ui typecheck + build` | **Yes** | `npm ci`, `npm run typecheck`, `npm run build` in `ui/`. `eslint` runs in the same job but advisory. |
| `ruff (advisory)` | No | `ruff check --output-format=github` + `ruff format --check --diff` |
| `mypy (advisory)` | No | `mypy labnexus_server/` |

Python is 3.14 (`PYTHON_VERSION`, keep in sync with `requires-python` in `pyproject.toml`) and Node is 22 (`NODE_VERSION`, keep in sync with the `ui_build` stage in the `Dockerfile`). Dependencies install with `uv sync --locked --group dev`, so a drifted `uv.lock` fails the run rather than silently resolving something else.

**Why three jobs are advisory:** they were switched on against an existing backlog — ruff ~1200 findings, mypy ~350, eslint ~209 — so `continue-on-error: true` keeps the backlog visible in the job summary without blocking every change. Flip a job to blocking once its backlog reaches zero.

Image publishing is **not** wired up yet — see [Publishing and Distribution](#publishing-and-distribution).

---

## Tech Stack

| Layer            | Technology                               | Version      |
|------------------|------------------------------------------|--------------|
| Backend          | FastAPI, Uvicorn, Gunicorn               | Latest       |
| Package manager  | uv                                       | 0.9+         |
| Python           | CPython                                  | 3.14         |
| Frontend         | React, Vite, shadcn/ui, Tailwind (`ui/`) | 19 / Vite 8  |
| Static (prod)    | nginx (`web` service)                    | Alpine       |
| Node             | Node.js                                  | 20           |
| Database         | PostgreSQL, asyncpg, SQLAlchemy 2 async  | 13.8         |
| Migrations       | Alembic                                  | Latest       |
| Reverse proxy    | Traefik (Let's Encrypt)                  | Latest       |
| Containers       | Docker Compose                           | v2+          |
| Mail (outbound)  | Postal + Postfix relay sidecar           | 3.3.7 / 4.3  |
| Mail (inbound)   | docker-mailserver (IMAP)                 | 15.1.0       |
| CAPTCHA          | CapJS + Valkey                           | Latest       |
| Error tracking   | Sentry (separate backend/frontend DSNs)  | Latest       |
| Lint / format    | Ruff                                     | 0.15         |
| Type checking    | mypy (backend), `tsc -b` (frontend)      | 1.20 / TS 5.9 |
| Tests            | Pytest                                   | Latest       |
| CI               | GitHub Actions (`uv`, Python 3.14, Node 22) | —         |
| Hooks            | pre-commit (ruff on commit; mypy manual) | Latest       |
| Logging          | Loguru                                   | Latest       |

---

## Glossary

Definitions for terms, acronyms, and tools used in this repository.

### Infrastructure and deployment

| Term | Definition |
|------|------------|
| **ACME** | Automatic Certificate Management Environment — protocol Let's Encrypt uses to issue TLS certificates. Stored in Traefik's `acme.json`. |
| **Bind mount** | Docker volume mapping a host directory into a container (e.g. `./ui` in dev). |
| **Catch-all route** | Low-priority router rule serving SPA `index.html` for unmatched paths (e.g. `/dash/canvas`). |
| **Compose profile** | Docker Compose feature gating services. Production `ui` and `web` use `profiles: ["prod"]`; set `COMPOSE_PROFILES=prod`. |
| **Compose project** | Namespace Compose puts a file's containers, networks and volumes in. Each tier here is its own project (`labnexus`, `labnexus-proxy`, `labnexus-mail`), which is what lets one be restarted without touching the others. |
| **Container** | Isolated runtime for one process or service (`api`, `web`, `db`, `cap`, …). |
| **certs-dumper** | Sidecar that watches Traefik's `acme.json` and writes the certificate as PEM files on disk, because Postal and docker-mailserver read certs from files, not from Traefik. |
| **DKIM** | DomainKeys Identified Mail — signature Postal adds to outbound mail so recipients can verify the sending domain. |
| **Docker** | Platform for building and running containers. |
| **Docker Compose** | Multi-container orchestration from YAML (`compose.yml` + overlays). |
| **docker-mailserver** | The `mailserver` container — holds the real IMAP mailboxes for `support@` and friends. Receives only; never sends. |
| **Entrypoint** | Traefik listener (e.g. `web` :80, `websecure` :443). |
| **Ephemeral container** | Short-lived container that runs one task and exits (production `ui` build). |
| **GHCR** | GitHub Container Registry for published images (planned). |
| **HMR** | Hot Module Replacement — Vite updates modules without full page reload. |
| **IMAP** | Internet Message Access Protocol — how a mail client reads a mailbox. Served on `:993` (TLS) by `mailserver`, published directly rather than through Traefik. |
| **Let's Encrypt** | Free certificate authority; Traefik renews certs via ACME. |
| **MX** | The DNS record naming the host that accepts mail for a domain — `postal-smtp` on `:25`. |
| **Named volume** | Docker-managed persistent storage (`ui-dist`, `labnexus_server-db-data`). |
| **nginx** | HTTP server in the `web` service; serves `ui/dist` with SPA fallback. |
| **Path-split routing** | Traefik sends API prefixes to `api:8000`, other paths to `web`. |
| **Postal** | Self-hosted mail server: queues, DKIM-signs and tracks outbound mail, and is the MX for inbound. |
| **Relay / submission** | Submission is authenticated mail *into* a server (`:587`); relaying is passing it onward. `postal-relay` is the Postfix sidecar that does the SASL login Postal itself can't. |
| **Reverse proxy** | Front door that terminates TLS and forwards requests (Traefik). |
| **SPA** | Single Page Application — one `index.html`, client-side routing (React Router). |
| **SPF** | Sender Policy Framework — DNS record listing who may send for a domain. Evaluated against the *envelope* sender, which Postal rewrites. |
| **TLS / HTTPS** | Encrypted HTTP; terminated at Traefik on :443. |
| **Traefik** | Production reverse proxy; Docker label discovery, HTTP→HTTPS redirect. |

### Backend (Python / API)

| Term | Definition |
|------|------------|
| **Alembic** | SQLAlchemy migration tool (`db/migrations/versions/`). |
| **asyncpg** | Async PostgreSQL driver. |
| **DAO** | Data Access Object — query logic in `db/dao/`. |
| **FastAPI** | Python API framework (`web/application.py`). |
| **fastapi-users** | Auth: registration, OAuth, JWT/cookie sessions. |
| **Gunicorn** | Production process manager for Uvicorn workers. |
| **JWT** | JSON Web Token; used in HTTP-only cookies for auth. |
| **Loguru** | Application logging library. |
| **ORM** | Object-Relational Mapping (SQLAlchemy 2.0 models). |
| **Pydantic** | Validation and settings (`settings.py`, API schemas). |
| **Pytest** | Test runner (`@pytest.mark.anyio` for async tests). |
| **REST** | HTTP API style; routes under `/api/`, `/auth/`, `/users/`. |
| **Ruff** | Python linter and formatter. |
| **SQLAlchemy** | Async ORM and query toolkit. |
| **Uvicorn** | ASGI server (dev reload or Gunicorn worker). |
| **uv** | Python package manager (`uv sync`, `uv run`). |
| **WebSocket** | Persistent connection for real-time workspace sync. |

### Frontend (`ui/`)

| Term | Definition |
|------|------------|
| **CORS** | Cross-Origin Resource Sharing; avoided in dev via Vite proxy. |
| **React** | UI library (v19). |
| **React Router** | Client-side routes in `App.tsx`. |
| **shadcn/ui** | Component primitives in `components/ui/`. |
| **Tailwind CSS** | Utility-first CSS (v4). |
| **TypeScript** | Typed JavaScript; `npm run typecheck` runs `tsc -b`. |
| **Vite** | Dev server (:5173) and production bundler (`ui/dist/`). |
| **Vite proxy** | Dev forwarding of API paths to the backend. |

### Security, auth, and abuse prevention

| Term | Definition |
|------|------------|
| **CapJS / `cap`** | Self-hosted proof-of-work CAPTCHA at `/cap`. |
| **OAuth** | Delegated login (Google, Microsoft, ORCID, Apple). |
| **ORCID** | Researcher ID and OAuth provider. |
| **Re-verification** | Middleware requiring CAPTCHA again on rate/region triggers. |
| **`user_session_records`** | Per-user IP / geolocation / user-agent history for admin session audit. |
| **`system_settings`** | Runtime flags (e.g. `anonymous_access_enabled`) with optional admin override of env defaults. |

### Scientific and domain

| Term | Definition |
|------|------------|
| **ChEBI** | Chemical Entities of Biological Interest database. |
| **COMBINE / OMEX** | Archive standard; `.omex` import/export format. |
| **EnzymeML** | Standard for enzyme kinetics experiments (v1 + partial v2). |
| **LIMS** | Laboratory Information Management System. |
| **PubChem** | NIH compound database integration. |
| **PyEnzyme** | Python EnzymeML library. |
| **SBML** | Systems Biology Markup Language inside OMEX archives. |
| **Workspace** | User project container for files and collaboration. |

### Configuration and conventions

| Term | Definition |
|------|------------|
| **Advisory job** | CI job with `continue-on-error: true` — it reports findings but cannot fail the run. Used for `ruff`, `mypy` and `eslint` while their backlogs are worked down. |
| **`LABNEXUS_SERVER_` prefix** | Env var prefix for all backend settings. |
| **`LABNEXUS_TRAEFIK_API_PATH_RULE`** | Traefik matcher for API paths; sync with Vite proxy. |
| **Local pre-commit hook** | Hook that runs a command from this project's own environment (`uv run …`) instead of a pinned upstream mirror, so tool versions track `uv.lock`. |
| **Manual-stage hook** | Pre-commit hook that never fires automatically; run it by name (`uv run pre-commit run --hook-stage manual mypy`). |
| **Modal registry** | Open modals via `ModalRegistry.tsx`, not direct imports. |
| **Native deployment** | Host-run stack without Docker. |
| **Overlay compose file** | Merged compose file (e.g. `deploy/compose.dev.yml`). |
| **Service container** | Sidecar container GitHub Actions starts for a job — the PostgreSQL instance the `pytest` job runs against. |

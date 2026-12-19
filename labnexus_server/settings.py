import enum
import socket
from pathlib import Path
from tempfile import gettempdir

from loguru import logger
from pydantic_settings import BaseSettings, SettingsConfigDict
from yarl import URL

TEMP_DIR = Path(gettempdir())


class LogLevel(str, enum.Enum):
    """Possible log levels."""

    NOTSET = "NOTSET"
    DEBUG = "DEBUG"
    INFO = "INFO"
    WARNING = "WARNING"
    ERROR = "ERROR"
    FATAL = "FATAL"


class Settings(BaseSettings):
    """
    Application settings.

    These parameters can be configured
    with environment variables.
    """

    try:
        hostname: str = socket.gethostname()
        docker_host: str = socket.gethostbyname(hostname)
        logger.info(f"Internal IPv4 Address for {hostname} {docker_host}")
    except socket.gaierror:
        logger.error("There was an error resolving the hostname.")
    except Exception as e:
        logger.error(f"An unexpected error occurred: {e}")
    host: str = "127.0.0.1"
    port: int = 8000
    # Gunicorn/uvicorn worker processes. 1 suits `uv run python -m
    # labnexus_server` on a laptop; compose.yml defaults production to 4 (one
    # per physical core of the 4-core / 8 GB target host -- see README
    # "Sizing the API and static tiers"). Override with
    # LABNEXUS_SERVER_WORKERS_COUNT.
    workers_count: int = 1
    # Enable uvicorn reloading
    reload: bool = False
    # Threads per worker that may run blocking parse/export work at once
    # (`web/blocking.py`). These are CPU-bound and share the GIL, so more than
    # one mostly adds contention; scale throughput with workers_count instead.
    blocking_work_concurrency: int = 1

    # Current environment
    environment: str = "dev"
    log_level: LogLevel = LogLevel.INFO
    frontend_port: int = 5173

    users_secret: str | None = None
    share_token_secret: str | None = None
    admin_email: str | None = None
    admin_password: str | None = None
    anonymous_user_email: str = "anonymous@labnexus.internal"
    anonymous_access_enabled: bool = False
    anonymous_access_grant_ttl_hours: int = 168
    share_token_cleanup_interval_seconds: int = 3600
    google_client_id: str | None = None
    google_client_secret: str | None = None
    microsoft_client_id: str | None = None
    microsoft_client_secret: str | None = None
    orcid_client_id: str | None = None
    orcid_client_secret: str | None = None
    apple_client_id: str | None = None
    apple_team_id: str | None = None
    apple_key_id: str | None = None
    apple_private_key: str | None = None
    traefik_host: str | None = None

    # Trusted reverse-proxy contract for client-IP resolution.
    # `trusted_proxy_count` is the number of trusted proxy hops in front of the
    # app (e.g. 1 when Traefik is the only proxy). When 0 (the default) the app
    # fails closed: forwarded headers are ignored and the direct socket peer IP
    # is used, so a misconfigured deployment degrades to "no GeoIP / bind to the
    # proxy IP" rather than accepting spoofed values.
    # `trusted_proxy_ips` optionally restricts which direct socket peers may set
    # forwarding headers (plain IPs or CIDR ranges); when non-empty the peer
    # must match or forwarded headers are ignored. Provide as a JSON array, e.g.
    # LABNEXUS_SERVER_TRUSTED_PROXY_IPS=["172.16.0.0/12"].
    trusted_proxy_count: int = 0
    trusted_proxy_ips: list[str] = []
    # ASGI-layer allow-list for proxy peers (uvicorn/gunicorn `forwarded_allow_ips`).
    # Kept scoped (loopback by default, the Traefik network in prod) rather than
    # "*"; the app-level resolver above remains authoritative.
    forwarded_allow_ips: str = "127.0.0.1"

    # Sentry error tracking & performance monitoring (see sentry.py).
    # Empty DSN (the default) disables the SDK entirely, so dev/test never
    # report to Sentry unless explicitly configured with a DSN.
    sentry_dsn: str | None = None
    sentry_traces_sample_rate: float = 0.0
    sentry_profiles_sample_rate: float = 0.0
    # PII (request headers/cookies, user IPs) is scrubbed by default; only
    # enable if your Sentry project/data policy explicitly allows it.
    sentry_send_default_pii: bool = False

    # Security response headers (see web/middleware/security_headers.py).
    # CSP ships in Report-Only mode by default so violations can be observed
    # without breaking the app; flip csp_enforce to True once the report log is
    # clean. HSTS is emitted only outside dev (never on http://localhost).
    security_headers_enabled: bool = True
    csp_enforce: bool = False

    # `email` is the From address on everything the app sends. It is NOT the
    # SMTP login: relaying through Postal authenticates with a credential of the
    # form <organisation>/<mail-server> plus an API key, which is not an address.
    # email_username therefore falls back to `email` only to keep the older
    # "Gmail app password" style config working unchanged.
    email: str | None = None
    email_username: str | None = None
    email_password: str | None = None
    email_server: str | None = None
    # 587 = submission with STARTTLS. Do not use 25: outbound 25 is blocked by
    # the ISP on this host, and a connection there hangs until timeout instead
    # of failing fast.
    email_port: int = 587
    email_use_tls: bool = True

    # SMTP RCPT probe run by /auth/user/email/verify before registration.
    # Meaningless once mail goes through a relay -- a relay answers RCPT for the
    # domains it is authorised to send FOR, not for arbitrary recipients, so the
    # probe reports nothing about whether the address exists. Left off by
    # default because a false negative blocks registration outright.
    email_verify_recipient_smtp: bool = False

    # Cross-worker backplane (Valkey/Redis URL). Required whenever
    # workers_count > 1: WebSocket fan-out and shared counters cannot cross
    # process boundaries without it, and startup refuses the combination.
    # e.g. redis://valkey:6379/0 -- compose sets this for the api service.
    redis_url: str | None = None
    # Seconds a viewer stays counted without a heartbeat (crashed worker).
    presence_ttl: int = 45
    # Seconds between the client's revision probes for an open document.
    revision_poll_interval: int = 10

    # Opentrons protocol simulator (deploy/opentrons): "unix:/path/to.sock" or
    # "http://host:port". Unset, protocols are stored but stay unverified.
    opentrons_simulator_url: str | None = None
    # Seconds to wait for a verdict; must exceed the sidecar's queueing time
    # plus its own per-protocol limit (SIMULATOR_TIMEOUT).
    opentrons_simulator_timeout: float = 100

    # CapJS CAPTCHA settings
    cap_enabled: bool = False
    cap_api_url: str = "http://cap:3000"
    cap_site_key: str = ""
    cap_secret_key: str = ""
    cap_admin_key: str = ""
    cap_cors_origin: str = "*"

    # Re-verification thresholds
    cap_region_check_enabled: bool = False
    cap_rate_limit_window: int = 3600
    cap_rate_limit_max_requests: int = 100
    cap_reverify_ttl: int = 86400

    # Per-IP rate limit for the unauthenticated pre-registration email check
    # (/auth/user/email/verify). It triggers an SMTP RCPT probe, so it is not
    # CAPTCHA-gated but is throttled to mitigate abuse.
    email_verify_rate_limit_window: int = 3600
    email_verify_rate_limit_max_requests: int = 10

    # pyProbe bench-client access tokens (web/api/pyprobe/). The token exchange
    # at /auth/pyprobe/token is unauthenticated, so it is throttled per IP; the
    # session it hands back is deliberately short-lived and is further capped
    # to whatever is left of the access token's own lifetime.
    pyprobe_auth_rate_limit_window: int = 3600
    pyprobe_auth_rate_limit_max_requests: int = 60
    pyprobe_session_lifetime_seconds: int = 43200

    # Brute-force protection for the password and MFA login routes
    # (web/middleware/login_throttle.py). Counts *failures*, not requests, so a
    # legitimate user is never locked out by their own successful logins.
    # Lockout is applied per client IP and per account independently, and
    # doubles on each further burst up to the cap.
    login_max_failures: int = 5
    login_failure_window: int = 900
    login_lockout_base_seconds: int = 60
    # The IP is the attacker's own resource, so it escalates hard. The account
    # is the *victim's*, and anyone who knows an email can fail logins against
    # it on purpose — so its lockout is capped short, enough to make guessing
    # uneconomic without handing out a way to keep someone locked out for an
    # hour at a time.
    login_lockout_max_seconds: int = 3600
    login_account_lockout_max_seconds: int = 300
    # Second-factor codes are only six digits, so the challenge step needs a
    # tighter budget than the password step.
    mfa_max_failures: int = 5

    # Variables for the database
    db_host: str = "localhost"
    db_port: int = 5432
    db_user: str = "labnexus_server"
    db_pass: str = "labnexus_server"
    db_base: str = "labnexus_server"
    db_echo: bool = False

    @property
    def db_url(self) -> URL:
        """
        Assemble database URL from settings.

        :return: database URL.
        """
        return URL.build(
            scheme="postgresql+asyncpg",
            host=self.db_host,
            port=self.db_port,
            user=self.db_user,
            password=self.db_pass,
            path=f"/{self.db_base}",
        )

    model_config = SettingsConfigDict(
        env_file=".env",
        env_prefix="LABNEXUS_SERVER_",
        env_file_encoding="utf-8",
        # .env is shared with Docker Compose (COMPOSE_PROFILES, Traefik labels, …)
        extra="ignore",
    )

    @property
    def frontend_dev_address(self) -> str:
        """
        Reachable address for the Vite dev server (host IP and port).

        :return: ``host:port`` string for local development.
        """
        return f"{self.host}:{self.frontend_port}"

    @property
    def frontend_url(self) -> str:
        """
        Assemble the public-facing URL using URL.build.

        Uses the `traefik_host` if provided (assuming standard HTTPS),
        otherwise falls back to the local `host` and `frontend_port` (HTTP).

        :return: public URL string.
        """
        if self.environment != "dev":
            # If traefik_host is set, assume it's a public domain
            # handled by a reverse proxy with SSL.
            url = URL.build(
                scheme="https",
                host=self.traefik_host or self.host,
            )
        else:
            # Dev: paths built on this (e.g. /recovery/{token}, /verify/{token},
            # /auth/{provider} OAuth redirects) are frontend SPA routes, only
            # served by the Vite dev server on `frontend_port` (5173) — not the
            # FastAPI backend on `port` (8000), which 404s on all of them.
            url = URL.build(
                scheme="http",
                host=self.host,
                port=self.frontend_port,
            )
        return str(url)


settings = Settings()

from pathlib import Path
from typing import Any

from gunicorn.app.base import BaseApplication
from gunicorn.util import import_app
from uvicorn.workers import UvicornWorker as BaseUvicornWorker

from labnexus_server.settings import settings

try:
    import uvloop
except ImportError:
    uvloop = None  # type: ignore


class UvicornWorker(BaseUvicornWorker):
    """
    Configuration for uvicorn workers.

    This class is subclassing UvicornWorker and defines
    some parameters class-wide, because it's impossible,
    to pass these parameters through gunicorn.
    """

    # proxy_headers stays False so ``request.client`` remains the true socket
    # peer; the app-level ``get_client_ip`` resolver is authoritative for
    # forwarded-header handling. forwarded_allow_ips is kept scoped (never "*")
    # as defense-in-depth in case proxy_headers is ever enabled.
    CONFIG_KWARGS = {
        "loop": "uvloop" if uvloop is not None else "asyncio",
        "http": "httptools",
        "lifespan": "on",
        "factory": True,
        "proxy_headers": False,
        "forwarded_allow_ips": settings.forwarded_allow_ips,
        # Traefik reuses upstream connections; uvicorn's 5 s default closes
        # them between a page's bursts of API calls and pays a handshake each
        # time. Kept below Traefik's idle timeout so nginx/uvicorn, not the
        # proxy, is the side that closes.
        "timeout_keep_alive": 15,
    }


class GunicornApplication(BaseApplication):
    """
    Custom gunicorn application.

    This class is used to start guncicorn
    with custom uvicorn workers.
    """

    def __init__(
        self,
        app: str,
        host: str,
        port: int,
        workers: int,
        **kwargs: Any,
    ):
        self.options = {
            "bind": f"{host}:{port}",
            "workers": workers,
            "worker_class": "labnexus_server.gunicorn_runner.UvicornWorker",
            # Each worker is a full copy of the app (~350 MB RSS at import,
            # more after pandas/PyEnzyme have handled a few uploads). Recycling
            # a worker every ~1000 requests bounds that growth on a small box;
            # the jitter keeps the workers from all restarting at once.
            "max_requests": 1000,
            "max_requests_jitter": 100,
            # Gunicorn's timeout is a liveness heartbeat, not a request
            # deadline: an async worker only misses it when its event loop is
            # blocked. A large OMEX/plate-reader parse can legitimately hold
            # the loop for longer than the 30 s default on a 4790K.
            "timeout": 120,
            "graceful_timeout": 30,
            # Heartbeat files on tmpfs (compose gives the container shm_size
            # 1gb) -- on an overlay filesystem a stalled disk can look like a
            # dead worker.
            # (Absent on macOS/native dev runs, where gunicorn's default is fine.)
            "worker_tmp_dir": "/dev/shm" if Path("/dev/shm").is_dir() else None,  # noqa: S108
            **kwargs,
        }
        self.app = app
        super().__init__()

    def load_config(self) -> None:
        """
        Load config for web server.

        This function is used to set parameters to gunicorn
        main process. It only sets parameters that
        gunicorn can handle. If you pass unknown
        parameter to it, it crash with error.
        """
        for key, value in self.options.items():
            if key in self.cfg.settings and value is not None:
                self.cfg.set(key.lower(), value)

    def load(self) -> str:
        """
        Load actual application.

        Gunicorn loads application based on this
        function's returns. We return python's path to
        the app's factory.

        :returns: python path to app factory.
        """
        return import_app(self.app)

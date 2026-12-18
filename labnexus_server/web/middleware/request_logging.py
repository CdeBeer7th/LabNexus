"""HTTP request logging middleware."""

import time

from loguru import logger
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response

from labnexus_server.settings import LogLevel, settings
from labnexus_server.web.middleware.geoip import (
    format_geo,
    get_client_ip,
    get_geo_location,
)


class RequestLoggingMiddleware(BaseHTTPMiddleware):
    """Log request IP and geolocation when log level is DEBUG."""

    async def dispatch(
        self,
        request: Request,
        call_next: RequestResponseEndpoint,
    ) -> Response:
        start = time.perf_counter()
        response = await call_next(request)
        elapsed_ms = (time.perf_counter() - start) * 1000

        if settings.log_level == LogLevel.DEBUG:
            client_ip = get_client_ip(request)
            geo = get_geo_location(client_ip)
            logger.debug(
                "{method} {path} → {status} ({elapsed:.1f}ms) | {geo}",
                method=request.method,
                path=request.url.path,
                status=response.status_code,
                elapsed=elapsed_ms,
                geo=format_geo(geo),
            )

        return response

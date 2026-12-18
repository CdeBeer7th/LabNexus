"""Security response headers middleware.

Registered at the app layer (``web/application.py:get_app``) so it is the single
source of truth for security headers across dev and prod and is unit-testable.
In production the nginx-served SPA sits behind Traefik; the compose ``headers``
middleware mirrors these values there for defense-in-depth, but this middleware
remains authoritative for every FastAPI response.
"""

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp

from labnexus_server.settings import settings

# Content-Security-Policy tuned for the SPA + its runtime dependencies:
#   - script-src 'wasm-unsafe-eval' covers the CapJS proof-of-work solver and
#     3Dmol's WebAssembly paths without allowing arbitrary eval().
#   - style-src 'unsafe-inline' covers the inline styles Vite/shadcn emit.
#   - img-src allows data:/blob: (3Dmol canvas, generated images) and https:
#     (external chemistry artwork such as RHEA reaction diagrams).
#   - frame-ancestors 'none' is the CSP-level clickjacking defense (paired with
#     X-Frame-Options: DENY for older clients).
# OAuth flows are top-level 302 navigations, which CSP does not block; the CapJS
# widget and its /cap endpoints are same-origin, so 'self' suffices for both.
CSP_POLICY = "; ".join(
    [
        "default-src 'self'",
        "base-uri 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "img-src 'self' data: blob: https:",
        "font-src 'self' data:",
        "style-src 'self' 'unsafe-inline'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "connect-src 'self'",
        "worker-src 'self' blob:",
        "frame-src 'self'",
        "form-action 'self'",
    ],
)

PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=()"

HSTS_VALUE = "max-age=63072000; includeSubDomains; preload"


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """Attach security headers to every response.

    CSP is emitted as ``Content-Security-Policy`` when ``settings.csp_enforce``
    is set, otherwise as ``Content-Security-Policy-Report-Only`` so violations
    can be observed before enforcing. HSTS is emitted only outside dev.
    """

    def __init__(self, app: ASGIApp) -> None:
        super().__init__(app)
        self._csp_header = (
            "content-security-policy"
            if settings.csp_enforce
            else "content-security-policy-report-only"
        )

    async def dispatch(
        self,
        request: Request,
        call_next: RequestResponseEndpoint,
    ) -> Response:
        """Attach security headers to the downstream response."""
        response = await call_next(request)

        response.headers[self._csp_header] = CSP_POLICY
        response.headers["x-content-type-options"] = "nosniff"
        response.headers["referrer-policy"] = "strict-origin-when-cross-origin"
        response.headers["permissions-policy"] = PERMISSIONS_POLICY
        response.headers["x-frame-options"] = "DENY"

        # Only advertise HSTS in non-dev environments (behind Traefik TLS), never
        # on http://localhost where it would pin the browser to HTTPS.
        if settings.environment != "dev":
            response.headers["strict-transport-security"] = HSTS_VALUE

        return response

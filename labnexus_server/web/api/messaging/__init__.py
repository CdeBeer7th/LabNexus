"""Direct messaging API."""

from labnexus_server.web.api.messaging.views import router, ws_router

__all__ = ["router", "ws_router"]

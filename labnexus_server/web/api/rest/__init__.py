"""EnzymeML model API."""

from labnexus_server.web.api.rest.enzymeml_views import router as enzymeml_router
from labnexus_server.web.api.rest.views import router

__all__ = ["enzymeml_router", "router"]

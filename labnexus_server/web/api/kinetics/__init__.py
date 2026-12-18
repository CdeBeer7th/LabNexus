"""Kinetics and plate-reader-to-EnzymeML API."""

from fastapi import APIRouter

from labnexus_server.web.api.kinetics.analysis_views import router as analysis_router
from labnexus_server.web.api.kinetics.views import router as views_router

router = APIRouter()
router.include_router(views_router)
router.include_router(analysis_router)

__all__ = ["router"]

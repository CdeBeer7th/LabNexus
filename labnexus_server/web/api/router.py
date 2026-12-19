from fastapi import Depends
from fastapi.routing import APIRouter

from labnexus_server.web.api import (
    captcha,
    docs,
    dummy,
    echo,
    kinetics,
    messaging,
    monitoring,
    opentrons,
    pyprobe,
    rest,
    spectrometers,
    users,
    websockets,
)
from labnexus_server.web.middleware.reverify import require_captcha_valid

api_router = APIRouter()


api_router.include_router(monitoring.router)
api_router.include_router(
    rest.router,
    prefix="/api",
    tags=["api"],
    dependencies=[Depends(require_captcha_valid)],
)
api_router.include_router(
    rest.enzymeml_router,
    prefix="/api",
    tags=["api", "enzymeml"],
    dependencies=[Depends(require_captcha_valid)],
)
api_router.include_router(
    spectrometers.router,
    prefix="/api",
    tags=["api"],
    dependencies=[Depends(require_captcha_valid)],
)
api_router.include_router(
    kinetics.router,
    prefix="/api",
    tags=["api", "kinetics"],
    dependencies=[Depends(require_captcha_valid)],
)
api_router.include_router(
    opentrons.router,
    prefix="/api",
    tags=["api", "opentrons"],
    dependencies=[Depends(require_captcha_valid)],
)
api_router.include_router(
    pyprobe.router,
    prefix="/api",
    tags=["api", "pyprobe"],
    dependencies=[Depends(require_captcha_valid)],
)
# The token exchange itself cannot sit behind the authenticated dependencies
# above — it is what a bench client calls *before* it has a session.
api_router.include_router(pyprobe.auth_router)
api_router.include_router(
    messaging.router,
    prefix="/api",
    tags=["api", "messaging"],
    dependencies=[Depends(require_captcha_valid)],
)
api_router.include_router(messaging.ws_router, prefix="/api", tags=["api", "messaging"])
api_router.include_router(
    websockets.ws_router,
    prefix="/api",
    tags=["api"],
)

# api_router.include_router(webapp.router)
api_router.include_router(users.router)
api_router.include_router(docs.router)
api_router.include_router(echo.router, prefix="/echo", tags=["echo"])
api_router.include_router(dummy.router, prefix="/dummy", tags=["dummy"])
api_router.include_router(captcha.router, prefix="/captcha", tags=["captcha"])
# api_router.include_router(clienthtml.router)

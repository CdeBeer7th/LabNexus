"""Lightweight IP geolocation using MaxMind GeoLite2 databases."""

import ipaddress
from dataclasses import dataclass
from pathlib import Path

from loguru import logger

from labnexus_server.settings import settings

_country_reader = None
_city_reader = None
_country_init_attempted = False
_city_init_attempted = False

# <repo root>/files/maxmind_db; not in git, see "GeoIP databases" in README.md.
_GEO_DB_DIR = Path(__file__).resolve().parents[3] / "files" / "maxmind_db"

# Sentinel returned when no client IP can be determined (not a bind address).
_UNKNOWN_IP = "0.0.0.0"  # noqa: S104

_COUNTRY_DB_PATHS = [
    _GEO_DB_DIR / "GeoLite2-Country.mmdb",
]

_CITY_DB_PATHS = [
    _GEO_DB_DIR / "GeoLite2-City.mmdb",
]


@dataclass(frozen=True)
class GeoLocation:
    """Resolved geolocation for a client IP."""

    ip: str
    country_code: str | None = None
    country_name: str | None = None
    city: str | None = None
    region: str | None = None


def _load_country_reader():
    global _country_reader, _country_init_attempted
    if _country_reader is not None or _country_init_attempted:
        return _country_reader
    _country_init_attempted = True
    try:
        import geoip2.database

        for db_path in _COUNTRY_DB_PATHS:
            if db_path.is_file():
                _country_reader = geoip2.database.Reader(str(db_path))
                logger.info("GeoIP country database loaded from {}", db_path)
                break
        else:
            logger.warning(
                "GeoLite2-Country.mmdb not found in {}. "
                "Country lookups will be disabled.",
                _GEO_DB_DIR,
            )
    except ImportError:
        logger.warning("geoip2 package not installed. Geo lookups disabled.")
    return _country_reader


def _load_city_reader():
    global _city_reader, _city_init_attempted
    if _city_reader is not None or _city_init_attempted:
        return _city_reader
    _city_init_attempted = True
    try:
        import geoip2.database

        for db_path in _CITY_DB_PATHS:
            if db_path.is_file():
                _city_reader = geoip2.database.Reader(str(db_path))
                logger.info("GeoIP city database loaded from {}", db_path)
                break
    except ImportError:
        pass
    return _city_reader


def get_country(ip: str) -> str | None:
    """Resolve an IP address to a two-letter ISO country code."""
    reader = _load_country_reader()
    if reader is None:
        return None
    try:
        resp = reader.country(ip)
        return resp.country.iso_code
    except Exception:
        return None


def get_geo_location(ip: str) -> GeoLocation:
    """Resolve IP to country and, when available, city/region."""
    country_code: str | None = None
    country_name: str | None = None
    city: str | None = None
    region: str | None = None

    country_reader = _load_country_reader()
    if country_reader is not None:
        try:
            resp = country_reader.country(ip)
            country_code = resp.country.iso_code
            country_name = resp.country.name
        except Exception:
            pass

    city_reader = _load_city_reader()
    if city_reader is not None:
        try:
            resp = city_reader.city(ip)
            country_code = country_code or resp.country.iso_code
            country_name = country_name or resp.country.name
            city = resp.city.name
            region = resp.subdivisions.most_specific.name if resp.subdivisions else None
        except Exception:
            pass

    return GeoLocation(
        ip=ip,
        country_code=country_code,
        country_name=country_name,
        city=city,
        region=region,
    )


def _peer_is_trusted(peer: str | None, trusted: list[str]) -> bool:
    """Return True when the direct socket peer matches a trusted proxy entry.

    Entries may be plain IPs or CIDR ranges. An empty ``trusted`` list means no
    peer restriction is configured (the caller decides how to treat that).
    """
    if peer is None:
        return False
    try:
        peer_addr = ipaddress.ip_address(peer)
    except ValueError:
        return False
    for entry in trusted:
        entry = entry.strip()
        if not entry:
            continue
        try:
            if "/" in entry:
                if peer_addr in ipaddress.ip_network(entry, strict=False):
                    return True
            elif peer_addr == ipaddress.ip_address(entry):
                return True
        except ValueError:
            continue
    return False


def get_client_ip(request) -> str:
    """Resolve the real client IP, trusting forwarded headers only from proxies.

    ``X-Forwarded-For`` / ``X-Real-IP`` are attacker-controllable, so they are
    honored only when the deployment declares a trusted-proxy hop count and the
    direct socket peer is an allowed proxy. Otherwise the direct socket peer IP
    is used (fail closed).
    """
    peer = request.client.host if request.client else None

    # Fail closed: without a declared trusted-proxy hop count we never trust
    # forwarding headers — use the direct socket peer.
    if settings.trusted_proxy_count <= 0:
        return peer or _UNKNOWN_IP

    # When a proxy allow-list is configured, the direct peer must be one of the
    # listed proxies for forwarding headers to be honored.
    if settings.trusted_proxy_ips and not _peer_is_trusted(
        peer,
        settings.trusted_proxy_ips,
    ):
        return peer or _UNKNOWN_IP

    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        chain = [part.strip() for part in forwarded.split(",") if part.strip()]
        if chain:
            # Trusted proxies append the peer they received from to the right of
            # the chain, so the real client sits ``trusted_proxy_count`` hops
            # from the right. Anything further left is attacker-prependable.
            idx = max(0, len(chain) - settings.trusted_proxy_count)
            return chain[idx]

    real_ip = request.headers.get("x-real-ip")
    if real_ip:
        return real_ip.strip()

    return peer or _UNKNOWN_IP


def format_location(geo: GeoLocation) -> str | None:
    """Format city/region/country without the IP address."""
    parts: list[str] = []
    if geo.city:
        parts.append(geo.city)
    if geo.region:
        parts.append(geo.region)
    if geo.country_name:
        parts.append(geo.country_name)
    elif geo.country_code:
        parts.append(geo.country_code)
    return ", ".join(parts) if parts else None


def format_geo(geo: GeoLocation) -> str:
    """Format geolocation for logs and alerts."""
    parts = [geo.ip]
    location = format_location(geo)
    if location:
        parts.append(location)
    return ", ".join(parts)

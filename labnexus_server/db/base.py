from sqlalchemy.orm import DeclarativeBase

from labnexus_server.db.meta import meta


class Base(DeclarativeBase):
    """Base for all models."""

    metadata = meta

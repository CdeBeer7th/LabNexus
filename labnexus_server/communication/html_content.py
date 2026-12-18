from uuid import UUID

from sqlalchemy import ForeignKey, Index
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql.sqltypes import String

from labnexus_server.db.base import Base


class PageDataCache(Base):
    __tablename__ = "page_cache"
    __table_args__ = (Index("ix_page_cache_user_page", "user_id", "page_view"),)

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    generated_date: Mapped[str] = mapped_column(String(length=200))
    #  user: Mapped["User"] = relationship()
    user_id: Mapped[UUID] = mapped_column(ForeignKey("user.id"))
    json_content: Mapped[str | None] = mapped_column(String())
    page_view: Mapped[str | None] = mapped_column(String(length=200))
    is_null: Mapped[bool | None] = mapped_column()

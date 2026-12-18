import uuid
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import (
    DateTime,
    ForeignKey,
    Index,
    Uuid,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql.sqltypes import String

from labnexus_server.db.base import Base

# Association tables for many-to-many relationships
# workspace_viewers = Table(
#     'workspace_viewers',
#     Base.metadata,
#     Column('workspace_id', ForeignKey('workspaces.id')),
#     Column('user_id', ForeignKey('user.id'))
# )

# workspace_editors = Table(
#     'workspace_editors',
#     Base.metadata,
#     Column('workspace_id', ForeignKey('workspaces.id')),
#     Column('user_id', ForeignKey('user.id'))
# )


class WorkSpaceModel(Base):
    __tablename__ = "workspaces"

    id: Mapped[UUID] = mapped_column(primary_key=True)
    user: Mapped["User"] = relationship(
        back_populates="workspaces",
        # foreign_keys="workspace_ids"
    )

    last_updated: Mapped[str | None] = mapped_column(String(length=200))
    name: Mapped[str | None] = mapped_column(String(length=200))
    user_id: Mapped[UUID] = mapped_column(ForeignKey("user.id"), index=True)
    files: Mapped[list["FileDataStoreModel"] | None] = relationship(
        cascade="all, delete-orphan",
        back_populates="workspace",
    )
    # file_ids: Mapped[Optional[List[int]]] = mapped_column(ForeignKey("file_data_store.id"))
    user_view_access: Mapped[list[UUID] | None] = mapped_column(ARRAY(Uuid))
    user_view_emails: Mapped[list[str] | None] = mapped_column(ARRAY(String))
    user_edit_access: Mapped[list[UUID] | None] = mapped_column(ARRAY(Uuid))
    user_edit_emails: Mapped[list[str] | None] = mapped_column(ARRAY(String))

    access_token_view: Mapped[list[str] | None] = mapped_column(ARRAY(String))
    token_view_emails: Mapped[list[str] | None] = mapped_column(ARRAY(String))

    access_token_edit: Mapped[list[str] | None] = mapped_column(ARRAY(String))
    token_edit_emails: Mapped[list[str] | None] = mapped_column(ARRAY(String))

    token_created_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    token_expiration: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    workspace_updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=datetime.now(UTC),
        onupdate=datetime.now(UTC),
    )


class WorkspaceShareToken(Base):
    __tablename__ = "workspace_share_tokens"
    __table_args__ = (
        Index("ix_wst_workspace_email", "workspace_id", "recipient_email"),
        Index("ix_wst_workspace_expires", "workspace_id", "expires_at"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    workspace_id: Mapped[UUID] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE")
    )
    recipient_email: Mapped[str] = mapped_column(String(length=320), index=True)
    token_hash: Mapped[str] = mapped_column(String(length=64), index=True)
    salt: Mapped[str] = mapped_column(String(length=32))
    permission_level: Mapped[str] = mapped_column(String(length=10))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

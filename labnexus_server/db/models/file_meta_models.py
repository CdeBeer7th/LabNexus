from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import ForeignKey, LargeBinary
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql.sqltypes import Float, Integer, String

from labnexus_server.db.base import Base


class FileDataStoreModel(Base):
    __tablename__ = "file_data_store"

    id: Mapped[UUID] = mapped_column(primary_key=True)
    uploaded_date: Mapped[str] = mapped_column(String(length=200))
    last_modified: Mapped[str] = mapped_column(String(length=200))
    file_name: Mapped[str] = mapped_column(String(length=200))
    spec_type: Mapped[str | None] = mapped_column(String(length=200))
    file_type: Mapped[str] = mapped_column(String(length=50))
    file_size: Mapped[float] = mapped_column(Float)
    user: Mapped["User"] = relationship(
        back_populates="file_records",
    )
    user_id: Mapped[UUID] = mapped_column(ForeignKey("user.id"), index=True)
    xml_string: Mapped[str | None] = mapped_column(String())
    json_string: Mapped[str | None] = mapped_column(String())
    file_content: Mapped[bytes | None] = mapped_column(LargeBinary())
    original_state: Mapped[dict[str, Any] | None] = mapped_column(String())
    annotation_state: Mapped[dict[str, Any] | None] = mapped_column(String())
    # No longer the source of truth for document contents — the `eml_*` tables
    # in `enzymeml_models.py` are. This is now a *derived* cache of the whole
    # document, rewritten from those rows on every mutation so that
    # whole-document readers (export, download, WebSocket broadcast) stay a
    # single-row fetch. Do not write to it directly; go through EnzymeMLDAO.
    #
    # For files that predate the relational schema it is still authoritative
    # until the first granular access (or a backfill run) decomposes it.
    updated_annotation_state: Mapped[dict[str, Any] | None] = mapped_column(String())
    workspace: Mapped["WorkSpaceModel | None"] = relationship(
        back_populates="files",
    )
    workspace_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        index=True,
    )
    parent_state_file_id: Mapped[int | None] = mapped_column(Integer)


class SpectrometerMeasurementLink(Base):
    __tablename__ = "spectrometer_measurement_links"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    spectrometer_file_id: Mapped[UUID] = mapped_column(
        ForeignKey("file_data_store.id", ondelete="CASCADE"), index=True
    )
    omex_file_id: Mapped[UUID] = mapped_column(
        ForeignKey("file_data_store.id", ondelete="CASCADE"), index=True
    )
    well_mapping: Mapped[str | None] = mapped_column(String())
    group_index: Mapped[int | None] = mapped_column(Integer)
    label: Mapped[str | None] = mapped_column(String(500))
    created_at: Mapped[str] = mapped_column(String(200))

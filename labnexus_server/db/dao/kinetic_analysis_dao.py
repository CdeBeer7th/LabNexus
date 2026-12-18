"""Persistence for stored kinetic analyses (see ``kinetic_analysis_models``)."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import Depends
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.kinetic_analysis_models import KineticAnalysisModel


def analysis_summary(row: KineticAnalysisModel) -> dict[str, Any]:
    """The listing form of an analysis: everything except the bulky result."""
    return {
        "id": str(row.id),
        "file_id": str(row.file_id),
        "kind": row.kind,
        "label": row.label,
        "document_revision": row.document_revision,
        "source_analysis_id": (
            str(row.source_analysis_id) if row.source_analysis_id else None
        ),
        "created_by": str(row.created_by) if row.created_by else None,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


def analysis_full(row: KineticAnalysisModel) -> dict[str, Any]:
    """The full form, including the options and the result."""
    return {**analysis_summary(row), "parameters": row.parameters, "result": row.result}


class KineticAnalysisDAO:
    """CRUD for :class:`KineticAnalysisModel`. Callers check file access first."""

    def __init__(self, session: AsyncSession = Depends(get_db_session)) -> None:
        self.session = session

    async def create(
        self,
        file_id: UUID,
        kind: str,
        parameters: dict[str, Any],
        result: dict[str, Any],
        *,
        label: str | None = None,
        document_revision: int | None = None,
        source_analysis_id: UUID | None = None,
        created_by: UUID | None = None,
    ) -> KineticAnalysisModel:
        """Store one analysis and commit."""
        row = KineticAnalysisModel(
            file_id=file_id,
            kind=kind,
            label=label,
            parameters=parameters,
            result=result,
            document_revision=document_revision,
            source_analysis_id=source_analysis_id,
            created_by=created_by,
        )
        self.session.add(row)
        await self.session.flush()
        await self.session.commit()
        return row

    async def list_for_file(
        self, file_id: UUID, kind: str | None = None
    ) -> list[KineticAnalysisModel]:
        """Analyses of one document, newest first."""
        query = select(KineticAnalysisModel).where(
            KineticAnalysisModel.file_id == file_id
        )
        if kind is not None:
            query = query.where(KineticAnalysisModel.kind == kind)
        result = await self.session.execute(
            query.order_by(desc(KineticAnalysisModel.created_at))
        )
        return list(result.scalars().all())

    async def get(
        self, file_id: UUID, analysis_id: UUID
    ) -> KineticAnalysisModel | None:
        """One analysis, only if it belongs to ``file_id``."""
        result = await self.session.execute(
            select(KineticAnalysisModel).where(
                KineticAnalysisModel.id == analysis_id,
                KineticAnalysisModel.file_id == file_id,
            )
        )
        return result.scalar_one_or_none()

    async def delete(self, file_id: UUID, analysis_id: UUID) -> bool:
        """Delete one analysis; returns whether it existed."""
        row = await self.get(file_id, analysis_id)
        if row is None:
            return False
        await self.session.delete(row)
        await self.session.commit()
        return True

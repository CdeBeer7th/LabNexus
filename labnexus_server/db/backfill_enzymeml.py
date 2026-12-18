"""Eagerly decompose stored EnzymeML blobs into the relational schema.

    uv run python -m labnexus_server.db.backfill_enzymeml [--dry-run]

Conversion is otherwise lazy — the first granular request for a file decomposes
it — so this is an optimisation, not a prerequisite. Run it to get the cost out
of the way (and to surface unparseable documents) before users hit the new
endpoints.

Re-running is safe: files that already have relational rows are skipped, so an
interrupted run can simply be repeated.
"""

import argparse
import asyncio
from uuid import UUID

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from labnexus_server.db.dao.enzymeml_dao import EnzymeMLDAO
from labnexus_server.db.models import load_all_models
from labnexus_server.db.models.file_meta_models import FileDataStoreModel
from labnexus_server.settings import settings


async def backfill(*, dry_run: bool = False) -> tuple[int, int, int]:
    """Convert every file that has a document blob but no relational rows.

    Returns ``(converted, skipped, failed)``.
    """
    load_all_models()
    engine = create_async_engine(str(settings.db_url))
    converted = skipped = failed = 0

    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            result = await session.execute(
                select(FileDataStoreModel.id, FileDataStoreModel.workspace_id).where(
                    FileDataStoreModel.updated_annotation_state.isnot(None)
                )
            )
            candidates: list[tuple[UUID, UUID | None]] = list(result.all())

        logger.info("Found {} file(s) with a stored document.", len(candidates))

        for file_id, workspace_id in candidates:
            # A fresh session per document keeps one bad file from poisoning the
            # transaction for every file after it.
            async with AsyncSession(engine, expire_on_commit=False) as session:
                dao = EnzymeMLDAO(session)
                try:
                    if await dao.get_revision(file_id) is not None:
                        skipped += 1
                        continue
                    if dry_run:
                        logger.info("[dry-run] would convert {}", file_id)
                        converted += 1
                        continue
                    doc = await dao.backfill_from_blob(
                        file_id, workspace_id=workspace_id
                    )
                    if doc is None:
                        logger.warning("No usable document blob for {}", file_id)
                        failed += 1
                    else:
                        converted += 1
                except Exception as exc:
                    await session.rollback()
                    failed += 1
                    logger.error("Failed to convert {}: {}", file_id, exc)
    finally:
        await engine.dispose()

    return converted, skipped, failed


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Report what would be converted without writing anything.",
    )
    args = parser.parse_args()

    converted, skipped, failed = asyncio.run(backfill(dry_run=args.dry_run))
    logger.info(
        "Backfill complete: {} converted, {} already present, {} failed.",
        converted,
        skipped,
        failed,
    )
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()

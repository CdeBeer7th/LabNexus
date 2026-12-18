from fastapi import Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.dummy_model import DummyModel


class AdminDBOperations:
    """Class for validating database tables."""

    def __init__(self, session: AsyncSession = Depends(get_db_session)):
        self.session = session

    async def create_dummy_table(self, name: str) -> None:
        """
        Create dummy table if it does not exist.

        :param name: name of dummy table.
        """

        if not self.session.get_bind().has_table(DummyModel.__tablename__):
            self.session.add(DummyModel(name=name))

    async def get_all_dummies(self, limit: int, offset: int) -> list[DummyBase]:
        """
        Get all dummy models with limit/offset pagination.

        :param limit: limit of dummies.
        :param offset: offset of dummies.
        :return: stream of dummies.
        """
        raw_dummies = await self.session.execute(
            select(DummyBase).limit(limit).offset(offset),
        )

        return list(raw_dummies.scalars().fetchall())

    async def filter(
        self,
        name: str | None = None,
    ) -> list[DummyBase]:
        """
        Get specific dummy model.

        :param name: name of dummy instance.
        :return: dummy models.
        """
        query = select(DummyBase)
        if name:
            query = query.where(DummyBase.name == name)
        rows = await self.session.execute(query)
        return list(rows.scalars().fetchall())

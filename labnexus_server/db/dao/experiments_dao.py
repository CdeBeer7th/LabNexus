import json
import uuid
from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from fastapi import Depends

# from labnexus_server.db.models.users import User
from sqlalchemy import delete, desc, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.file_meta_models import (
    FileDataStoreModel,
    SpectrometerMeasurementLink,
)


class DataStoreDAO:
    """Class for accessing DB for userdata."""

    def __init__(self, session: AsyncSession = Depends(get_db_session)):
        self.session = session

    async def add_omex_file(
        self,
        name: str | None,
        file_type: str | None = None,
        file_size: int | None = None,
        file_content: bytes | None = None,
        xml_string: str | None = None,
        user_id: UUID | None = None,
        workspace_id: UUID | None = None,
    ) -> None:
        dt = str(datetime.now())
        self.session.add(
            FileDataStoreModel(
                id=uuid.uuid4(),
                file_name=name,
                file_type=file_type,
                file_size=file_size,
                file_content=file_content,
                uploaded_date=dt,
                last_modified=dt,
                xml_string=xml_string,
                user_id=user_id,
                workspace_id=workspace_id,
            ),
        )
        await self.session.commit()  # before the reply: clients refetch at once

    async def delete_file_by_id(self, file_id: UUID) -> None:
        query = delete(FileDataStoreModel).where(FileDataStoreModel.id == file_id)
        await self.session.execute(query)
        await self.session.commit()  # before the reply: clients refetch at once

    async def create_mock_file(
        self,
        user_id: UUID,
    ) -> None:
        dt = str(datetime.now())
        self.session.add(
            FileDataStoreModel(
                id=uuid.uuid4(),
                file_name="mock_file",
                file_type="mock",
                file_size=0.0,
                file_content=b"",
                uploaded_date=dt,
                last_modified=dt,
                user_id=user_id,
            ),
        )

    async def get_newest_file_id(
        self,
        user_id: UUID,
    ) -> UUID:
        """
        Get all files belonging to a user with limit/offset pagination.

        :param user_id: id of the user.
        :param limit: limit of files.
        :param offset: offset of files.
        :return: list of files.
        """
        query = (
            select(FileDataStoreModel.id)
            .where(FileDataStoreModel.user_id == user_id)
            .order_by(desc(FileDataStoreModel.uploaded_date))
            .limit(1)
        )
        result = await self.session.execute(query)
        return result.scalar_one()

    async def create_new_omex(
        self,
        name: str,
        user_id: UUID,
        workspace_id: UUID,
    ) -> UUID:
        fresh_state = {
            "name": name,
            "version": "2.0",
            "creators": [],
            "vessels": [],
            "proteins": [],
            "complexes": [],
            "small_molecules": [],
            "reactions": [],
            "measurements": [],
            "equations": [],
            "parameters": [],
            "references": [],
        }

        dt = str(datetime.now())
        new_id = uuid.uuid4()
        self.session.add(
            FileDataStoreModel(
                id=new_id,
                uploaded_date=dt,
                last_modified=dt,
                file_name=name,
                file_type="definition",
                spec_type="EnzymeMLV2 Definition",
                file_size=0,
                user_id=user_id,
                workspace_id=workspace_id,
                annotation_state=json.dumps(fresh_state),
                updated_annotation_state=json.dumps(fresh_state),
            ),
        )
        await self.session.commit()  # before the reply: clients refetch at once
        return new_id

    async def add_file(
        self,
        name: str,
        file_type: str,
        file_size: int,
        file_content: bytes,
        user_id: UUID,
        workspace_id: UUID | None = None,
        parent_id: int | None = None,
        original_state: dict | str | None = None,
        state_dict: dict | str | None = None,
        updated_state: dict | str | None = None,
        spec_type: str | None = None,
        xml_string: str | None = None,
        json_string: str | None = None,
    ) -> UUID:
        if isinstance(original_state, dict):
            original_state = json.dumps(original_state)
        if isinstance(state_dict, dict):
            state_dict = json.dumps(state_dict)
        if isinstance(updated_state, dict):
            updated_state = json.dumps(updated_state)

        dt = str(datetime.now())
        new_id = uuid.uuid4()
        self.session.add(
            FileDataStoreModel(
                id=new_id,
                uploaded_date=dt,
                last_modified=dt,
                file_name=name,
                file_type=file_type,
                file_size=file_size,
                file_content=file_content,
                user_id=user_id,
                workspace_id=workspace_id,
                parent_state_file_id=parent_id,
                original_state=original_state,
                annotation_state=state_dict,
                updated_annotation_state=updated_state,
                spec_type=spec_type,
                xml_string=xml_string,
                json_string=json_string,
            ),
        )
        await self.session.commit()  # before the reply: clients refetch at once
        return new_id

    async def get_file_original_state(self, file_id: UUID) -> str | None:
        """Return just the original_state string for a file (avoids loading file_content bytes)."""
        query = select(FileDataStoreModel.original_state).where(
            FileDataStoreModel.id == file_id
        )
        result = await self.session.execute(query)
        return result.scalar_one_or_none()

    async def update_spectrometer_data(
        self,
        file_id: UUID,
        new_data: str,
    ) -> bool:
        query = (
            update(FileDataStoreModel)
            .where(FileDataStoreModel.id == file_id)
            .values(
                original_state=new_data,
                last_modified=str(datetime.now()),
            )
        )
        await self.session.execute(query)
        await self.session.commit()
        return True

    async def get_file_by_id(self, file_id: UUID) -> FileDataStoreModel | None:
        """
        Get a file by its id.

        :param file_id: id of the file.
        :return: the file if it exists, otherwise None.
        """
        query = select(FileDataStoreModel).where(FileDataStoreModel.id == file_id)
        result = await self.session.execute(query)
        return result.scalar_one_or_none()

    async def get_file_by_name_userid(
        self,
        name: str,
        userid: UUID,
    ) -> FileDataStoreModel | None:
        query = (
            select(FileDataStoreModel)
            .where(FileDataStoreModel.user_id == userid)
            .where(FileDataStoreModel.file_name == name)
        )
        result = await self.session.execute(query)
        return result.scalars().all()

    async def get_files_by_user_id(
        self,
        user_id: UUID,
        limit: int,
        offset: int,
    ) -> list[FileDataStoreModel]:
        """
        Get all files belonging to a user with limit/offset pagination.

        :param user_id: id of the user.
        :param limit: limit of files.
        :param offset: offset of files.
        :return: list of files.
        """
        query = (
            select(FileDataStoreModel)
            .where(FileDataStoreModel.user_id == user_id)
            .limit(limit)
            .offset(offset)
        )
        result = await self.session.execute(query)
        return result.scalars().all()

    async def get_all_files(
        self,
        limit: int,
        offset: int,
    ) -> list[FileDataStoreModel]:
        """
        Get all files with limit/offset pagination.

        :param limit: limit of files.
        :param offset: offset of files.
        :return: list of files.
        """
        query = select(FileDataStoreModel).limit(limit).offset(offset)
        result = await self.session.execute(query)
        return result.scalars().all()

    async def create_spectrometer_link(
        self,
        spectrometer_file_id: UUID,
        omex_file_id: UUID,
        well_mapping: str | None,
        group_index: int | None,
        label: str | None,
    ) -> SpectrometerMeasurementLink:
        dt_now = str(datetime.now())
        link = SpectrometerMeasurementLink(
            id=uuid4(),
            spectrometer_file_id=spectrometer_file_id,
            omex_file_id=omex_file_id,
            well_mapping=well_mapping,
            group_index=group_index,
            label=label,
            created_at=dt_now,
        )
        self.session.add(link)
        await self.session.commit()  # before the reply: clients refetch at once
        return link

    async def create_spectrometer_links(
        self,
        omex_file_id: UUID,
        links: list[dict[str, Any]],
    ) -> list[SpectrometerMeasurementLink]:
        """Link several spectrometer files to one document, all or none.

        :param omex_file_id: the document.
        :param links: per link ``spectrometer_file_id``, ``well_mapping``,
            ``group_index`` and ``label``.
        :return: the stored links.
        """
        created_at = str(datetime.now())
        rows = [
            SpectrometerMeasurementLink(
                id=uuid4(), omex_file_id=omex_file_id, created_at=created_at, **link
            )
            for link in links
        ]
        self.session.add_all(rows)
        await self.session.commit()  # before the reply: clients refetch at once
        return rows

    async def get_spectrometer_links_for_spec(
        self,
        spectrometer_file_id: UUID,
    ) -> list[SpectrometerMeasurementLink]:
        query = select(SpectrometerMeasurementLink).where(
            SpectrometerMeasurementLink.spectrometer_file_id == spectrometer_file_id
        )
        result = await self.session.execute(query)
        return list(result.scalars().all())

    async def get_spectrometer_links_for_omex(
        self,
        omex_file_id: UUID,
    ) -> list[SpectrometerMeasurementLink]:
        query = select(SpectrometerMeasurementLink).where(
            SpectrometerMeasurementLink.omex_file_id == omex_file_id
        )
        result = await self.session.execute(query)
        return list(result.scalars().all())

    async def get_spectrometer_link_by_id(
        self,
        link_id: UUID,
    ) -> SpectrometerMeasurementLink | None:
        query = select(SpectrometerMeasurementLink).where(
            SpectrometerMeasurementLink.id == link_id
        )
        result = await self.session.execute(query)
        return result.scalar_one_or_none()

    async def delete_spectrometer_link(self, link_id: UUID) -> None:
        query = delete(SpectrometerMeasurementLink).where(
            SpectrometerMeasurementLink.id == link_id
        )
        await self.session.execute(query)
        await self.session.commit()  # before the reply: clients refetch at once

    async def get_files_by_workspace_id(
        self,
        workspace_id: UUID,
    ) -> list[FileDataStoreModel]:
        """
        Delete a file by its id.

        :param file_id: id of the file.
        """
        query = select(FileDataStoreModel).where(
            FileDataStoreModel.workspace_id == workspace_id,
        )
        result = await self.session.execute(query)
        return list(result.scalars().all())

    async def get_file_names_in_workspace(self, workspace_id: UUID) -> list[str]:
        """Every file name in a workspace, without loading any contents."""
        result = await self.session.execute(
            select(FileDataStoreModel.file_name).where(
                FileDataStoreModel.workspace_id == workspace_id
            )
        )
        return list(result.scalars().all())

    async def find_files_by_content(
        self,
        workspace_id: UUID,
        digests: dict[str, int],
    ) -> list[tuple[UUID, str, str, str]]:
        """Files in a workspace whose stored bytes have one of these digests.

        PostgreSQL computes the digests, so no contents leave the database and
        no stored hash has to be kept in step. The size filter keeps it from
        reading files that cannot match.

        :param digests: SHA-256 hex digest to size in bytes.
        :return: ``(id, name, uploaded date, digest)``, oldest first.
        """
        if not digests:
            return []
        same_size = (
            select(
                FileDataStoreModel.id,
                FileDataStoreModel.file_name,
                FileDataStoreModel.uploaded_date,
                func.encode(func.sha256(FileDataStoreModel.file_content), "hex").label(
                    "digest"
                ),
            )
            .where(
                FileDataStoreModel.workspace_id == workspace_id,
                FileDataStoreModel.file_size.in_(set(digests.values())),
            )
            .subquery()
        )
        result = await self.session.execute(
            select(same_size)
            .where(same_size.c.digest.in_(digests))
            .order_by(same_size.c.uploaded_date)
        )
        return [tuple(row) for row in result.all()]

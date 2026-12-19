import hashlib
import hmac
import secrets
import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import TYPE_CHECKING

# from labnexus_server.db.models.users import User
import jwt
import pytz
from fastapi import Depends
from loguru import logger
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.users import User
from labnexus_server.db.models.workspace_models import (
    WorkSpaceModel,
    WorkspaceShareToken,
)
from labnexus_server.settings import settings

if TYPE_CHECKING:
    # Import-time only: a DAO reaching into the API layer closes an import
    # cycle (web.api.rest's package __init__ pulls views, which import this
    # module), which surfaces as soon as anything imports the DAO first.
    from labnexus_server.web.api.rest.schema import WorkspaceRevokeDTO


class WorkspaceOwnershipError(Exception):
    """Raised when a caller tries to act on a workspace it does not own."""


# Where pyProbe uploads land when the bench client did not name a workspace.
PYPROBE_WORKSPACE_NAME = "Pyprobe"


class WorkSpaceDAO:
    """Class for accessing DB for user workspaces."""

    def __init__(self, session: AsyncSession = Depends(get_db_session)):
        self.session = session

    async def create_new_workspace(
        self,
        user: User,
        name: str | None = None,
    ) -> uuid.UUID:
        id = uuid.uuid4()
        if not name:
            name = f"workspace_{datetime.now().isoformat().split('.')[-1]}"
        self.session.add(
            WorkSpaceModel(
                id=id,
                last_updated=datetime.now().isoformat(),
                user=user,
                name=name,
            ),
        )
        await self.session.commit()  # before the reply: clients refetch at once
        return id

    async def get_or_create_pyprobe_workspace(self, user: User) -> WorkSpaceModel:
        """Return the user's "Pyprobe" workspace, creating it on first use.

        pyProbe syncs from a bench where nobody is around to pick a
        destination, so an upload with no workspace goes here rather than
        failing. Matched by name within the owner's own workspaces, so a user
        who renames or deletes it simply gets a fresh one next sync.
        """
        result = await self.session.execute(
            select(WorkSpaceModel)
            .where(
                WorkSpaceModel.user_id == user.id,
                WorkSpaceModel.name == PYPROBE_WORKSPACE_NAME,
            )
            # Deterministic pick: nothing stops a user from creating a second
            # workspace with this name by hand, and two concurrent first syncs
            # could also race one into existence twice.
            .order_by(WorkSpaceModel.id)
            .limit(1),
        )
        workspace = result.scalars().first()
        if workspace is not None:
            return workspace

        workspace = WorkSpaceModel(
            id=uuid.uuid4(),
            last_updated=datetime.now().isoformat(),
            user=user,
            name=PYPROBE_WORKSPACE_NAME,
        )
        self.session.add(workspace)
        await self.session.flush()
        logger.info("Created default Pyprobe workspace for user {}", user.id)
        return workspace

    async def get_by_wsname_user(
        self,
        user_id: uuid.UUID,
        name: str,
    ) -> WorkSpaceModel | Sequence[WorkSpaceModel] | None:

        query = select(WorkSpaceModel)
        if name:
            query = query.where(WorkSpaceModel.name == name).where(
                WorkSpaceModel.user_id == user_id,
            )
        rows = await self.session.execute(query)
        return rows.scalars().fetchall()

    async def get_by_id_userid(
        self,
        user_id: uuid.UUID,
        workspace_id: uuid.UUID,
    ) -> WorkSpaceModel | Sequence[WorkSpaceModel] | None:

        query = select(WorkSpaceModel)
        if workspace_id:
            query = query.where(
                WorkSpaceModel.user_id == user_id,
            ).where(WorkSpaceModel.id == workspace_id)

        rows = await self.session.execute(query)
        return rows.scalars().fetchall()

    async def get_by_id(
        self,
        workspace_id: uuid.UUID,
    ) -> WorkSpaceModel | None:

        query = select(WorkSpaceModel)
        if workspace_id:
            query = query.where(WorkSpaceModel.id == workspace_id)
        rows = await self.session.execute(query)
        return rows.scalars().one_or_none()

    # async def get_by_id(
    #     self,
    #     id: Optional[str] = None,
    # ) -> List[WorkSpaceModel]:

    #     query = select(WorkSpaceModel)
    #     if name:
    #         query = query.where(WorkSpaceModel.name == name)
    #     rows = await self.session.execute(query)
    #     return list(rows.scalars().fetchall())

    async def get_all_user_workspaces(
        self,
        user_id: uuid.UUID,
    ):

        query = select(WorkSpaceModel).where(WorkSpaceModel.user_id == user_id)
        rows = await self.session.execute(query)
        return rows.scalars().fetchall()

    async def get_owned_workspaces_for_admin(
        self,
        user_id: uuid.UUID,
    ) -> Sequence[WorkSpaceModel]:
        """Return owned workspaces with files loaded for admin summaries."""
        query = (
            select(WorkSpaceModel)
            .where(WorkSpaceModel.user_id == user_id)
            .options(selectinload(WorkSpaceModel.files))
        )
        rows = await self.session.execute(query)
        return rows.scalars().all()

    async def delete_workspace(self, workspace_id: uuid.UUID) -> None:

        query = delete(WorkSpaceModel).where(WorkSpaceModel.id == workspace_id)
        await self.session.execute(query)
        await self.session.commit()  # before the reply: clients refetch at once

    # Shared workspaces and permissions (access levels) section:

    async def retrieve_workspace_using_token(
        self,
        user_recipient: User | None,
        raw_token: str,
    ) -> None:
        """Verify a share token and grant workspace access.

        Computes ``HMAC(server_secret, raw_token)`` and looks up the
        result via the indexed ``token_hash`` column — O(1).
        The recipient-email check is applied only when *user_recipient*
        is provided (i.e. the caller is logged in).
        """
        token_hash = self._hmac_token(raw_token)

        query = select(WorkspaceShareToken).where(
            WorkspaceShareToken.token_hash == token_hash,
        )
        result = await self.session.execute(query)
        db_token = result.scalars().first()

        if not db_token:
            raise ValueError("Invalid or already-claimed token")

        if db_token.expires_at < datetime.now(pytz.timezone("UTC")):
            raise ValueError("Token has expired")

        if user_recipient and db_token.recipient_email != user_recipient.email:
            raise ValueError("This share link is not intended for your account")

        query = select(WorkSpaceModel).where(
            WorkSpaceModel.id == db_token.workspace_id,
        )
        result = await self.session.execute(query)
        workspace = result.scalars().first()

        if not workspace:
            raise ValueError("Workspace not found")

        if not user_recipient:
            raise ValueError("You must be logged in to claim this workspace")

        if db_token.permission_level == "edit":
            await self._grant_edit_access(workspace, user_recipient, db_token)
        else:
            await self._grant_view_access(workspace, user_recipient, db_token)

    async def _grant_edit_access(
        self,
        workspace: WorkSpaceModel,
        user_recipient: User,
        token: WorkspaceShareToken,
    ) -> None:
        """Remove the one-time edit token and grant permanent edit access."""
        current = workspace.user_edit_access or []
        current_user_emails = workspace.user_edit_emails or []

        query = (
            update(WorkSpaceModel)
            .where(WorkSpaceModel.id == workspace.id)
            .values(
                user_edit_access=[*current, user_recipient.id],
                user_edit_emails=[*current_user_emails, user_recipient.email],
            )
        )
        await self.session.execute(query)
        await self.session.delete(token)
        await self.session.commit()

    async def _grant_view_access(
        self,
        workspace: WorkSpaceModel,
        user_recipient: User,
        token: WorkspaceShareToken,
    ) -> None:
        """Remove the one-time view token and grant permanent view access."""
        current = workspace.user_view_access or []
        current_user_emails = workspace.user_view_emails or []

        query = (
            update(WorkSpaceModel)
            .where(WorkSpaceModel.id == workspace.id)
            .values(
                user_view_access=[*current, user_recipient.id],
                user_view_emails=[*current_user_emails, user_recipient.email],
            )
        )
        await self.session.execute(query)
        await self.session.delete(token)
        await self.session.commit()

    #  User may verify/register after token generated unless expired.
    async def is_already_shared(
        self,
        workspace_id: uuid.UUID,
        recipient_email: str,
    ) -> str | None:
        """Return a reason string if the email already has access or a pending invite, else None."""
        workspace = await self.session.get(WorkSpaceModel, workspace_id)
        if not workspace:
            return None

        if recipient_email in (workspace.user_edit_emails or []):
            return "This user already has edit access."
        if recipient_email in (workspace.user_view_emails or []):
            return "This user already has view access."

        tz = pytz.timezone("UTC")
        query = select(WorkspaceShareToken).where(
            WorkspaceShareToken.workspace_id == workspace_id,
            WorkspaceShareToken.recipient_email == recipient_email,
            WorkspaceShareToken.expires_at >= datetime.now(tz),
        )
        result = await self.session.execute(query)
        pending = result.scalars().first()
        if pending:
            return f"A pending {pending.permission_level} invitation already exists for this email."

        return None

    @staticmethod
    def _hmac_token(raw_token: str) -> str:
        """Derive a deterministic hash from a raw token using the server secret."""
        return hmac.new(
            settings.share_token_secret.encode(),
            raw_token.encode(),
            hashlib.sha256,
        ).hexdigest()

    async def generate_share_token(
        self,
        workspace_id: uuid.UUID,
        recipient_email: str,
        owner_id: uuid.UUID,
        permission_level: str = "view",
    ) -> str:
        """Create a one-time share token and return only the raw secret.

        ``owner_id`` must be the workspace's owner. The check is repeated here
        rather than left to the caller because the token is committed before the
        invitation email is sent: a request that fails later still leaves a
        usable grant behind, so nothing may reach this point unverified.
        """
        workspace = await self.get_by_id(workspace_id)
        if workspace is None or workspace.user_id != owner_id:
            raise WorkspaceOwnershipError(
                "Only the owner of a workspace may generate share tokens for it."
            )

        raw_token = secrets.token_urlsafe(32)
        token_hash = self._hmac_token(raw_token)
        exp = datetime.now(pytz.timezone("UTC")) + timedelta(days=7)

        db_token = WorkspaceShareToken(
            workspace_id=workspace_id,
            recipient_email=recipient_email,
            token_hash=token_hash,
            salt="",
            permission_level=permission_level,
            expires_at=exp,
        )
        self.session.add(db_token)
        await self.session.commit()

        return raw_token

    # async def check_access_token(self, workspace_id: int, access_token: str, user:User) -> bool:
    #     if access_token in self.access_tokens:
    #         token_info = self.access_tokens[access_token]
    #         if token_info["expiration"] > datetime.utcnow():
    #             return True
    #     return False

    # after validation

    async def get_pending_invitations(
        self,
        workspace_id: uuid.UUID,
    ) -> list[dict]:
        """Return pending (non-expired) share invitations for a workspace."""
        tz = pytz.timezone("UTC")
        query = select(WorkspaceShareToken).where(
            WorkspaceShareToken.workspace_id == workspace_id,
            WorkspaceShareToken.expires_at >= datetime.now(tz),
        )
        result = await self.session.execute(query)
        tokens = result.scalars().all()
        return [
            {
                "email": t.recipient_email,
                "permission_level": t.permission_level,
                "expires_at": t.expires_at.isoformat(),
            }
            for t in tokens
        ]

    async def clean_expired_tokens(self, workspace_id: uuid.UUID) -> None:
        tz = pytz.timezone("UTC")
        query = delete(WorkspaceShareToken).where(
            WorkspaceShareToken.workspace_id == workspace_id,
            WorkspaceShareToken.expires_at < datetime.now(tz),
        )
        await self.session.execute(query)
        await self.session.commit()

    async def clean_all_expired_share_tokens(self) -> int:
        """Delete expired share tokens across all workspaces."""
        tz = pytz.timezone("UTC")
        query = delete(WorkspaceShareToken).where(
            WorkspaceShareToken.expires_at < datetime.now(tz),
        )
        result = await self.session.execute(query)
        await self.session.commit()
        return result.rowcount or 0

    async def transfer_workspace_ownership(
        self,
        workspace_id: uuid.UUID,
        new_owner_id: uuid.UUID,
    ) -> WorkSpaceModel | None:
        """Transfer workspace ownership to another user."""
        query = (
            update(WorkSpaceModel)
            .where(WorkSpaceModel.id == workspace_id)
            .values(user_id=new_owner_id)
            .returning(WorkSpaceModel.id)
        )
        result = await self.session.execute(query)
        transferred_id = result.scalar_one_or_none()
        await self.session.commit()
        if transferred_id is None:
            return None

        # Re-load with files eager-loaded: RETURNING does not populate the
        # relationship, and lazy loading is unavailable under async, so callers
        # (e.g. the admin summary) that read `.files` would otherwise raise
        # MissingGreenlet.
        reloaded = await self.session.execute(
            select(WorkSpaceModel)
            .where(WorkSpaceModel.id == transferred_id)
            .options(selectinload(WorkSpaceModel.files)),
        )
        return reloaded.scalar_one_or_none()

    async def add_viewer_permission(
        self,
        workspace: WorkSpaceModel,
        user: User,
    ) -> None:
        # async with self.session.begin():
        workspace.user_view_access.append(user)
        await self.session.flush()

    async def add_editor_permission(
        self,
        workspace: WorkSpaceModel,
        user: User,
    ) -> None:
        # async with self.session.begin():
        workspace.user_edit_access.append(user)
        await self.session.flush()

    # async def remove_viewer_permission(
    #     self, instruct: WorkspaceRevokeDTO, user:User
    # ) -> None:

    #     workspace = await self.session.get(WorkSpaceModel, workspace_id)
    #     if instruct.revoke_view_acccess and workspace.access_token_view is not None:
    #         for token in workspace.access_token_view:
    #             try:
    #                 payload = jwt.decode(token, settings.users_secret, algorithms=["HS256"])
    #                 email = payload.get("recipient_email")
    #                 if email == instruct.recipient_email:
    #                     workspace.access_token_view.remove(token)
    #             except jwt.InvalidTokenError:
    #                 continue
    #     if workspace and user.id in workspace.user_view_access:
    #         workspace.user_view_access.remove(user.id)
    #         await self.session.flush()

    # async def remove_permissions(
    #     self, instruct: WorkspaceRevokeDTO, user:User|None = None, owner: User|None = None
    # ) -> bool:
    #     logger.debug(instruct.json())
    #     workspace = await self.session.get(WorkSpaceModel, instruct.workspace_id)
    #     await self.session.refresh(workspace)
    #     if not workspace or workspace.user is not owner:
    #         return False
    #     if instruct.revoke_view_acccess and workspace.access_token_view:
    #         for token in workspace.access_token_view:
    #             try:

    #                 payload = jwt.decode(token, settings.users_secret, algorithms=["HS256"])
    #                 email = payload.get("recipient_email")
    #                 if email == instruct.recipient_email:

    #                     workspace.access_token_view.remove(token)
    #             except jwt.InvalidTokenError:
    #                 continue
    #     if workspace.token_view_emails and instruct.revoke_view_acccess: workspace.token_view_emails.remove(instruct.recipient_email)

    #     if instruct.revoke_edit_access and workspace.access_token_edit:
    #         for token in workspace.access_token_edit:
    #             try:
    #                 payload = jwt.decode(token, settings.users_secret, algorithms=["HS256"])
    #                 email = payload.get("recipient_email")
    #                 if email == instruct.recipient_email:
    #                     workspace.access_token_edit.remove(token)
    #             except jwt.InvalidTokenError:
    #                 continue
    #     if workspace.token_edit_emails and instruct.revoke_edit_access: workspace.token_edit_emails.remove(instruct.recipient_email)
    #     logger.debug(user.email)
    #     if user:
    #         if instruct.revoke_view_acccess:
    #             if workspace.user_view_access: workspace.user_view_access.remove(user.id)
    #             if workspace.user_view_emails: workspace.user_view_emails.remove(user.email)
    #             # await self.session.flush()
    #         if instruct.revoke_edit_access:
    #             if workspace.user_edit_access: workspace.user_edit_access.remove(user.id)
    #             if workspace.user_edit_emails :workspace.user_edit_emails.remove(user.email)
    #     await self.session.flush()
    #     self.session.add(workspace)
    #     await self.session.commit()

    #     return True

    async def remove_permissions(
        self,
        instruct: "WorkspaceRevokeDTO",
        user: User | None = None,
        owner: User | None = None,
    ) -> bool:
        logger.debug("Revoking permissions: {}", instruct.json())

        # Fetch the workspace to validate ownership
        workspace = await self.session.get(WorkSpaceModel, instruct.workspace_id)
        if not workspace or workspace.user is not owner:
            return False

        # Remove recipient_email from token_view_emails and access_token_view
        if instruct.revoke_view_acccess:
            # Get current lists in memory
            token_view_emails = workspace.token_view_emails or []
            access_token_view = workspace.access_token_view or []

            # Modify the lists
            if instruct.recipient_email in token_view_emails:
                token_view_emails.remove(instruct.recipient_email)
            updated_access_token_view = [
                token
                for token in access_token_view
                if jwt.decode(token, settings.users_secret, algorithms=["HS256"]).get(
                    "recipient_email"
                )
                != instruct.recipient_email
            ]

            # Update database
            query = (
                update(WorkSpaceModel)
                .where(WorkSpaceModel.id == instruct.workspace_id)
                .values(
                    token_view_emails=token_view_emails,
                    access_token_view=updated_access_token_view,
                )
            )
            await self.session.execute(query)

        # Remove recipient_email from token_edit_emails and access_token_edit
        if instruct.revoke_edit_access:
            # Get current lists in memory
            token_edit_emails = workspace.token_edit_emails or []
            access_token_edit = workspace.access_token_edit or []

            # Modify the lists
            if instruct.recipient_email in token_edit_emails:
                token_edit_emails.remove(instruct.recipient_email)
            updated_access_token_edit = [
                token
                for token in access_token_edit
                if jwt.decode(token, settings.users_secret, algorithms=["HS256"]).get(
                    "recipient_email"
                )
                != instruct.recipient_email
            ]

            # Update database
            query = (
                update(WorkSpaceModel)
                .where(WorkSpaceModel.id == instruct.workspace_id)
                .values(
                    token_edit_emails=token_edit_emails,
                    access_token_edit=updated_access_token_edit,
                )
            )
            await self.session.execute(query)

        if user:
            if instruct.revoke_view_acccess:
                # Get current lists in memory
                user_view_access = workspace.user_view_access or []
                user_view_emails = workspace.user_view_emails or []

                # Modify lists
                if user.id in user_view_access:
                    user_view_access.remove(user.id)
                if user.email in user_view_emails:
                    user_view_emails.remove(user.email)

                # Update database
                query = (
                    update(WorkSpaceModel)
                    .where(WorkSpaceModel.id == instruct.workspace_id)
                    .values(
                        user_view_access=user_view_access,
                        user_view_emails=user_view_emails,
                    )
                )
                await self.session.execute(query)

            if instruct.revoke_edit_access:
                # Get current lists in memory
                user_edit_access = workspace.user_edit_access or []
                user_edit_emails = workspace.user_edit_emails or []

                # Modify lists
                if user.id in user_edit_access:
                    user_edit_access.remove(user.id)
                if user.email in user_edit_emails:
                    user_edit_emails.remove(user.email)

                # Update database
                query = (
                    update(WorkSpaceModel)
                    .where(WorkSpaceModel.id == instruct.workspace_id)
                    .values(
                        user_edit_access=user_edit_access,
                        user_edit_emails=user_edit_emails,
                    )
                )
                await self.session.execute(query)
        # Also revoke any unclaimed pending share tokens for this email
        permission_levels = []
        if instruct.revoke_view_acccess:
            permission_levels.append("view")
        if instruct.revoke_edit_access:
            permission_levels.append("edit")
        if permission_levels:
            del_query = delete(WorkspaceShareToken).where(
                WorkspaceShareToken.workspace_id == instruct.workspace_id,
                WorkspaceShareToken.recipient_email == instruct.recipient_email,
                WorkspaceShareToken.permission_level.in_(permission_levels),
            )
            await self.session.execute(del_query)

        # Commit changes
        await self.session.commit()

        return True

    # after token-to-user validation, retrieve workspaces for this user (no need to check verification status).
    # For oauth accounts (if email is accessible) the user must also verify if possible.

    async def get_shared_workspaces_view(
        self,
        user_id: uuid.UUID,
    ):

        query = select(WorkSpaceModel).where(
            WorkSpaceModel.user_view_access.contains([user_id]),
        )

        rows = await self.session.execute(query)

        return rows.scalars().fetchall()

    async def get_shared_workspaces_edit(
        self,
        user_id: uuid.UUID,
    ):

        query = select(WorkSpaceModel).where(
            WorkSpaceModel.user_edit_access.contains([user_id]),
        )

        rows = await self.session.execute(query)

        return rows.scalars().fetchall()

    # combine
    async def get_shared_and_owned_workspaces(
        self,
        user_id: uuid.UUID,
    ) -> list:
        edit = await self.get_shared_workspaces_edit(user_id)
        view = await self.get_shared_workspaces_view(user_id)
        owned = await self.get_all_user_workspaces(user_id)

        return [edit, view, owned]

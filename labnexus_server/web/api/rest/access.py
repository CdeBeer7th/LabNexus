"""Workspace and file access control for REST endpoints."""

from uuid import UUID

from fastapi import HTTPException

from labnexus_server.db.dao.experiments_dao import DataStoreDAO
from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO
from labnexus_server.db.models.file_meta_models import FileDataStoreModel
from labnexus_server.db.models.users import User
from labnexus_server.db.models.workspace_models import WorkSpaceModel


def user_has_workspace_access(
    ws: WorkSpaceModel,
    user_id: UUID,
    *,
    require_edit: bool = False,
) -> bool:
    """Return True if user_id has sufficient access to the workspace."""
    owner = user_id == ws.user_id
    edit_access = ws.user_edit_access is not None and user_id in ws.user_edit_access
    if require_edit:
        return owner or edit_access
    view_access = ws.user_view_access is not None and user_id in ws.user_view_access
    return owner or edit_access or view_access


async def require_workspace_access(
    workspace_id: UUID,
    user: User,
    workspace_dao: WorkSpaceDAO,
    *,
    require_edit: bool = False,
) -> WorkSpaceModel:
    """Load a workspace and ensure the user may access it."""
    ws = await workspace_dao.get_by_id(workspace_id)
    if ws is None:
        raise HTTPException(status_code=404, detail="Workspace not found")
    if not user_has_workspace_access(ws, user.id, require_edit=require_edit):
        detail = (
            "User does not have permission to edit this workspace."
            if require_edit
            else "User does not have permission to access this workspace."
        )
        raise HTTPException(status_code=403, detail=detail)
    return ws


async def require_workspace_owner(
    workspace_id: UUID,
    user: User,
    workspace_dao: WorkSpaceDAO,
) -> WorkSpaceModel:
    """Load a workspace and ensure the user *owns* it.

    Stricter than :func:`require_workspace_access` with ``require_edit=True``:
    granting or revoking access to a workspace is the owner's prerogative, so a
    collaborator who merely holds edit rights must not be able to pass those
    rights on.
    """
    ws = await workspace_dao.get_by_id(workspace_id)
    if ws is None:
        raise HTTPException(status_code=404, detail="Workspace not found")
    if user.id != ws.user_id:
        raise HTTPException(
            status_code=403,
            detail="Only the owner of this workspace can share it.",
        )
    return ws


async def require_file_access(
    file_id: UUID,
    user: User,
    datastore_dao: DataStoreDAO,
    workspace_dao: WorkSpaceDAO,
    *,
    require_edit: bool = False,
) -> tuple[FileDataStoreModel, WorkSpaceModel]:
    """Load a file and ensure the user may access its workspace."""
    row = await datastore_dao.get_file_by_id(file_id)
    if row is None:
        raise HTTPException(status_code=404, detail="File not found")
    ws = await workspace_dao.get_by_id(row.workspace_id)
    if ws is None:
        raise HTTPException(status_code=404, detail="Workspace not found")
    if not user_has_workspace_access(ws, user.id, require_edit=require_edit):
        detail = (
            "User does not have permission to edit this file."
            if require_edit
            else "User does not have permission to view this file."
        )
        raise HTTPException(status_code=403, detail=detail)
    return row, ws

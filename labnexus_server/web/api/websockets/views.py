from collections.abc import AsyncGenerator, Callable
from uuid import UUID

from fastapi import (
    APIRouter,
    WebSocket,
    WebSocketDisconnect,
    WebSocketException,
)
from fastapi.param_functions import Depends
from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import HTTPConnection

from labnexus_server.communication.websockets import (
    ConnectionManager,
    get_connection_manager,
)
from labnexus_server.db.dao.enzymeml_dao import EnzymeMLDAO
from labnexus_server.db.dao.experiments_dao import DataStoreDAO
from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO
from labnexus_server.db.models.users import (
    User,
    UserManager,
    auth_cookie,
    auth_jwt,
    get_user_manager,
)
from labnexus_server.web.api.websockets.edits import (
    apply_edit_frame,
    fill_resync_state,
)

ws_router = APIRouter()


def get_session_factory(connection: HTTPConnection) -> Callable[[], AsyncSession]:
    """Factory for the short per-frame sessions the edit loop uses."""
    return connection.app.state.db_session_factory


async def get_user_from_websocket(
    websocket: WebSocket,
    user_manager: UserManager = Depends(get_user_manager),
) -> AsyncGenerator[User]:
    """Authenticate a WebSocket via cookie or ``Authorization: Bearer`` JWT."""
    user: User | None = None
    strategy = auth_cookie.get_strategy()

    cookie = websocket.cookies.get("fastapiusersauth")
    if cookie:
        user = await strategy.read_token(cookie, user_manager)

    if user is None or not user.is_active:
        auth_header = websocket.headers.get("authorization", "")
        if auth_header.lower().startswith("bearer "):
            token = auth_header[7:].strip()
            if token:
                user = await auth_jwt.get_strategy().read_token(token, user_manager)

    if not user or not user.is_active:
        raise WebSocketException(code=1008, reason="Invalid user")
    yield user


# Sync works only when the frontend URL matches precisely (localhost != 127.0.0.1).
@ws_router.websocket("/group-edit/{file_id}/ws")
async def communicate_edits(  # noqa: PLR0912, PLR0915, C901
    websocket: WebSocket,
    file_id: UUID,
    user: User = Depends(get_user_from_websocket),
    datastore_dao: DataStoreDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    manager: ConnectionManager = Depends(get_connection_manager),
    session_factory: Callable[[], AsyncSession] = Depends(get_session_factory),
) -> None:
    """Collaborative EnzymeML editing over WebSocket.

    Edits arrive as granular operation frames (see ``edits.py``), are written
    through the same data-access path as the REST batch endpoint, acknowledged
    to the sender and broadcast — as the authoritative projected document —
    to every other socket on the document, on any worker.
    """
    file_row = await datastore_dao.get_file_by_id(file_id)
    if file_row is None:
        raise WebSocketException(code=1008, reason="File not found")

    workspace_id = file_row.workspace_id
    ws = await workspace_dao.get_by_id(workspace_id)
    if ws is None:
        raise WebSocketException(code=1008, reason="Workspace not found")

    can_edit = user.id == ws.user_id or (
        ws.user_edit_access is not None and user.id in ws.user_edit_access
    )
    can_view = ws.user_view_access is not None and user.id in ws.user_view_access

    if not (can_edit or can_view):
        await websocket.accept()
        await websocket.send_json(
            {
                "status": "unauthorised",
                "message": "User does not have permission to view or edit.",
            }
        )
        await websocket.close(code=1008)
        return

    connection_key = await manager.connect(websocket, user.id, file_id)

    access_level = "edit" if can_edit else "view"
    viewer_count = await manager.count_viewers(file_id)
    await websocket.send_json(
        {
            "status": "access",
            "access": access_level,
            "user": str(user.id),
            # Lets the client recognise broadcasts it caused (it is excluded
            # from them, but REST-originated ones carry no origin).
            "connection": connection_key,
            "viewer_count": viewer_count,
            "revision": await enzymeml_dao.get_revision(file_id),
        }
    )

    action = "editing" if can_edit else "viewing"
    await manager.broadcast(
        {
            "status": "up",
            "message": f"{user.display_name} started {action}.",
            "user": str(user.id),
            "viewer_count": viewer_count,
        },
        file_id,
    )

    user_id = user.id
    user_id_str = str(user_id)
    user_label = user.display_name or user.email
    # Hand the handshake's connection back to the pool: otherwise every open
    # editor would pin one (idle in transaction) for as long as it stays open.
    # Each edit below runs in a short session of its own, which also means a
    # write never sees objects cached from an earlier frame.
    await enzymeml_dao.session.close()

    try:
        while True:
            try:
                # receive_text avoids the parse+re-serialize round-trip of receive_json
                raw = await websocket.receive_text()
            except WebSocketDisconnect:
                break
            except Exception as e:
                # Starlette raises RuntimeError on every receive once the
                # peer has gone; `continue` here turned that into a tight
                # loop that never yielded and starved every other socket on
                # the worker. Treat any receive failure as the end.
                logger.warning(f"WebSocket receive error for file {file_id}: {e}")
                break

            if not can_edit:
                await websocket.send_json(
                    {
                        "status": "error",
                        "message": "View-only access — edits are not permitted.",
                        "user": user_id_str,
                    }
                )
                continue

            try:
                async with session_factory() as session:
                    dao = EnzymeMLDAO(session)
                    result = await apply_edit_frame(
                        dao,
                        raw,
                        file_id=file_id,
                        user_id=user_id,
                        user_label=user_label,
                        workspace_id=workspace_id,
                    )
                    broadcast_data = (
                        await dao.get_cached_state_json(file_id)
                        if result.changed_revision is not None
                        else None
                    )
                if result.needs_resync_state:
                    # The failed write's session is closed (rolled back, lock
                    # released); read what the client should resync to afresh.
                    async with session_factory() as session:
                        await fill_resync_state(EnzymeMLDAO(session), file_id, result)
                await websocket.send_json(result.reply)
                if result.changed_revision is not None and broadcast_data is not None:
                    await manager.broadcast(
                        {
                            "status": "update",
                            "message": f"{user_label} edited.",
                            "data": broadcast_data,
                            "user": user_id_str,
                            "origin": connection_key,
                            "revision": result.changed_revision,
                        },
                        file_id,
                        exclude=connection_key,
                    )
            except WebSocketDisconnect:
                break
            except Exception as e:
                logger.error(f"WebSocket edit error for file {file_id}: {e}")
                try:
                    await websocket.send_json(
                        {"status": "error", "message": str(e), "user": user_id_str}
                    )
                except Exception:
                    break

    finally:
        await manager.disconnect(connection_key, file_id)
        await manager.broadcast(
            {
                "status": "down",
                "message": f"{user_label} left.",
                "user": user_id_str,
                "viewer_count": await manager.count_viewers(file_id),
            },
            file_id,
        )

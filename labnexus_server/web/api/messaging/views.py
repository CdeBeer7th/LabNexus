"""Direct messaging between contacts, delivered live over the backplane.

Contacts are made by inviting an *email address*. The invite endpoint gives
the same answer whether or not the address belongs to an account, stores the
request by address, and rate-limits senders through the shared backplane
counter, so it cannot be used to enumerate users. Messages flow only between
accepted contacts and are pushed to every open tab of the recipient on any
worker via ``ConnectionManager.notify_user``.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket
from loguru import logger
from pydantic import BaseModel, EmailStr, Field
from starlette.websockets import WebSocketDisconnect

from labnexus_server.communication.websockets import (
    ConnectionManager,
    get_connection_manager,
)
from labnexus_server.db.dao.messaging_dao import MessagingDAO
from labnexus_server.db.models.users import User, current_active_user
from labnexus_server.web.api.websockets.views import get_user_from_websocket

router = APIRouter(prefix="/messages", tags=["messaging"])
ws_router = APIRouter(prefix="/messages", tags=["messaging"])

INVITES_PER_HOUR = 20
MESSAGES_PER_MINUTE = 60
INVITE_RESPONSE = (
    "If that address belongs to a LabNexus account, its owner can now accept "
    "your request. It stays pending until they do."
)


class InviteRequest(BaseModel):
    email: EmailStr


class SendMessageRequest(BaseModel):
    body: str = Field(min_length=1, max_length=4000)


class StatusResponse(BaseModel):
    detail: str


async def _limit(
    manager: ConnectionManager, key: str, ttl: int, maximum: int, what: str
) -> None:
    count = await manager.incr(key, ttl)
    if count > maximum:
        raise HTTPException(
            status_code=429, detail=f"Too many {what}; please try again later."
        )


# ── contacts ────────────────────────────────────────────────────────────────


@router.get("/contacts")
async def list_contacts(
    user: User = Depends(current_active_user),
    dao: MessagingDAO = Depends(),
) -> dict[str, Any]:
    """Accepted contacts plus incoming and outgoing pending invites."""
    return {
        "contacts": await dao.contacts(user),
        "incoming": await dao.incoming_invites(user),
        "outgoing": await dao.outgoing_invites(user),
    }


@router.post("/contacts/invite", status_code=202)
async def invite_contact(
    body: InviteRequest,
    user: User = Depends(current_active_user),
    dao: MessagingDAO = Depends(),
    manager: ConnectionManager = Depends(get_connection_manager),
) -> StatusResponse:
    """Send a friend request to an email address.

    Always answers 202 with the same text: the address is never resolved to
    an account here, so the response cannot reveal who is registered.
    """
    await _limit(manager, f"invites:{user.id}", 3600, INVITES_PER_HOUR, "invitations")
    await dao.invite(user, body.email)
    return StatusResponse(detail=INVITE_RESPONSE)


@router.post("/contacts/invites/{invite_id}/accept")
async def accept_invite(
    invite_id: UUID,
    user: User = Depends(current_active_user),
    dao: MessagingDAO = Depends(),
    manager: ConnectionManager = Depends(get_connection_manager),
) -> StatusResponse:
    sender_id = await dao.respond(user, invite_id, accept=True)
    if sender_id is None:
        raise HTTPException(status_code=404, detail="Invitation not found.")
    await dao.session.commit()
    for uid in (sender_id, user.id):
        await manager.notify_user(uid, {"type": "contacts_changed"})
    return StatusResponse(detail="Contact added.")


@router.post("/contacts/invites/{invite_id}/decline")
async def decline_invite(
    invite_id: UUID,
    user: User = Depends(current_active_user),
    dao: MessagingDAO = Depends(),
) -> StatusResponse:
    if await dao.respond(
        user, invite_id, accept=False
    ) is None and not await _pending_for(dao, user, invite_id):
        raise HTTPException(status_code=404, detail="Invitation not found.")
    return StatusResponse(detail="Invitation declined.")


async def _pending_for(dao: MessagingDAO, user: User, invite_id: UUID) -> bool:
    # `respond` returns None on decline too; distinguish "declined" from "not found".
    return any(inv["id"] == str(invite_id) for inv in await dao.incoming_invites(user))


@router.delete("/contacts/invites/{invite_id}", status_code=204)
async def cancel_invite(
    invite_id: UUID,
    user: User = Depends(current_active_user),
    dao: MessagingDAO = Depends(),
) -> None:
    if not await dao.cancel_invite(user, invite_id):
        raise HTTPException(status_code=404, detail="Invitation not found.")


@router.delete("/contacts/{contact_id}", status_code=204)
async def remove_contact(
    contact_id: UUID,
    user: User = Depends(current_active_user),
    dao: MessagingDAO = Depends(),
    manager: ConnectionManager = Depends(get_connection_manager),
) -> None:
    if not await dao.remove_contact(user, contact_id):
        raise HTTPException(status_code=404, detail="Contact not found.")
    await dao.session.commit()
    for uid in (contact_id, user.id):
        await manager.notify_user(uid, {"type": "contacts_changed"})


# ── threads ─────────────────────────────────────────────────────────────────


@router.get("/threads/{contact_id}")
async def get_thread(
    contact_id: UUID,
    before: datetime | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    user: User = Depends(current_active_user),
    dao: MessagingDAO = Depends(),
) -> dict[str, Any]:
    if not await dao.are_contacts(user.id, contact_id):
        raise HTTPException(status_code=404, detail="Contact not found.")
    other = await dao.get_user(contact_id)
    messages = await dao.thread(user, contact_id, before=before, limit=limit)
    return {
        "contact": {
            "id": str(contact_id),
            "display_name": (other.display_name if other else None)
            or (other.email.split("@")[0] if other else "Unknown"),
        },
        "messages": messages,
        "has_more": len(messages) == limit,
    }


@router.post("/threads/{contact_id}", status_code=201)
async def send_message(
    contact_id: UUID,
    body: SendMessageRequest,
    user: User = Depends(current_active_user),
    dao: MessagingDAO = Depends(),
    manager: ConnectionManager = Depends(get_connection_manager),
) -> dict[str, Any]:
    await _limit(manager, f"messages:{user.id}", 60, MESSAGES_PER_MINUTE, "messages")
    try:
        message = await dao.send(user, contact_id, body.body)
    except PermissionError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    await dao.session.commit()
    rendered = dao.render(message)
    event = {
        "type": "message",
        "message": rendered,
        "from": {
            "id": str(user.id),
            "display_name": user.display_name or user.email.split("@")[0],
        },
    }
    # Recipient's tabs and the sender's other tabs, on whichever worker.
    await manager.notify_user(contact_id, event)
    await manager.notify_user(user.id, event)
    return rendered


@router.post("/threads/{contact_id}/read")
async def mark_thread_read(
    contact_id: UUID,
    user: User = Depends(current_active_user),
    dao: MessagingDAO = Depends(),
    manager: ConnectionManager = Depends(get_connection_manager),
) -> dict[str, int]:
    n = await dao.mark_read(user, contact_id)
    await dao.session.commit()
    if n:
        await manager.notify_user(contact_id, {"type": "read", "by": str(user.id)})
    return {"marked": n}


@router.get("/unread")
async def unread(
    user: User = Depends(current_active_user),
    dao: MessagingDAO = Depends(),
) -> dict[str, int]:
    return {"total": await dao.unread_total(user)}


# ── live delivery ───────────────────────────────────────────────────────────


@ws_router.websocket("/ws")
async def messaging_socket(
    websocket: WebSocket,
    user: User = Depends(get_user_from_websocket),
    manager: ConnectionManager = Depends(get_connection_manager),
) -> None:
    """Per-user notification socket: new messages, read receipts, contact changes."""
    key = await manager.connect_user(websocket, user.id)
    try:
        await websocket.send_json({"type": "hello", "user": str(user.id)})
        while True:
            try:
                # Clients send periodic pings; anything else is ignored.
                await websocket.receive_text()
            except WebSocketDisconnect:
                break
            except Exception as exc:
                # A receive that keeps failing (the peer is gone but no close
                # frame arrived) must end the loop, not spin on the event loop
                # and delay every other user's delivery on this worker.
                logger.debug("messaging socket receive: {}", exc)
                break
    finally:
        await manager.disconnect_user(user.id, key)

"""Direct messaging: invites by email (enumeration-safe), contacts, threads."""

import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dao.messaging_dao import MessagingDAO
from labnexus_server.db.models.users import User


async def _user(session: AsyncSession, email: str, name: str | None = None) -> User:
    user = User(
        id=uuid.uuid4(),
        email=email,
        hashed_password="x",
        is_active=True,
        is_superuser=False,
        is_verified=True,
        display_name=name,
    )
    session.add(user)
    await session.flush()
    return user


@pytest.mark.anyio
async def test_invite_is_stored_by_address_and_resolved_lazily(dbsession) -> None:
    """The invite never looks the address up; the recipient finds it by their email."""
    dao = MessagingDAO(dbsession)
    alice = await _user(dbsession, "alice@example.org", "Alice")
    # Bob does not exist yet: the invite still lands and looks identical.
    await dao.invite(alice, "  Bob@Example.org ")
    await dao.invite(alice, "nobody@example.org")
    await dao.invite(alice, "alice@example.org")  # self: ignored
    outgoing = await dao.outgoing_invites(alice)
    assert sorted(o["to_email"] for o in outgoing) == [
        "bob@example.org",
        "nobody@example.org",
    ]
    assert all(
        set(o) == {"id", "to_email", "created_at"} for o in outgoing
    )  # no existence hint

    bob = await _user(dbsession, "bob@example.org", "Bob")
    incoming = await dao.incoming_invites(bob)
    assert [i["from"]["display_name"] for i in incoming] == ["Alice"]
    assert await dao.contacts(bob) == []


@pytest.mark.anyio
async def test_accept_links_both_sides_and_gates_messaging(dbsession) -> None:
    dao = MessagingDAO(dbsession)
    alice = await _user(dbsession, "a@example.org", "Alice")
    bob = await _user(dbsession, "b@example.org", "Bob")
    carol = await _user(dbsession, "c@example.org", "Carol")

    with pytest.raises(PermissionError):
        await dao.send(alice, bob.id, "hello?")

    await dao.invite(alice, bob.email)
    invite_id = uuid.UUID((await dao.incoming_invites(bob))[0]["id"])
    # Carol cannot accept Alice's invite to Bob.
    assert await dao.respond(carol, invite_id, accept=True) is None
    assert await dao.respond(bob, invite_id, accept=True) == alice.id
    assert await dao.are_contacts(alice.id, bob.id) and await dao.are_contacts(
        bob.id, alice.id
    )
    assert [c["email"] for c in await dao.contacts(alice)] == ["b@example.org"]
    assert await dao.incoming_invites(bob) == []

    m1 = await dao.send(alice, bob.id, "hi bob")
    m2 = await dao.send(bob, alice.id, "hi alice")
    thread = await dao.thread(alice, bob.id, before=None, limit=50)
    assert [m["body"] for m in thread] == ["hi bob", "hi alice"]
    assert thread[0]["id"] == str(m1.id) and thread[1]["id"] == str(m2.id)

    assert await dao.unread_total(bob) == 1
    contacts_bob = await dao.contacts(bob)
    assert contacts_bob[0]["unread"] == 1 and contacts_bob[0]["last_message_at"]
    assert await dao.mark_read(bob, alice.id) == 1
    assert await dao.unread_total(bob) == 0

    with pytest.raises(ValueError):
        await dao.send(alice, bob.id, "   ")
    with pytest.raises(ValueError):
        await dao.send(alice, bob.id, "x" * 4001)

    assert await dao.remove_contact(alice, bob.id)
    assert not await dao.are_contacts(bob.id, alice.id)
    with pytest.raises(PermissionError):
        await dao.send(bob, alice.id, "still there?")


@pytest.mark.anyio
async def test_declined_invite_can_be_renewed(dbsession) -> None:
    dao = MessagingDAO(dbsession)
    alice = await _user(dbsession, "a2@example.org")
    bob = await _user(dbsession, "b2@example.org")
    await dao.invite(alice, bob.email)
    invite_id = uuid.UUID((await dao.incoming_invites(bob))[0]["id"])
    assert await dao.respond(bob, invite_id, accept=False) is None
    assert await dao.incoming_invites(bob) == []
    await dao.invite(alice, bob.email)
    assert len(await dao.incoming_invites(bob)) == 1

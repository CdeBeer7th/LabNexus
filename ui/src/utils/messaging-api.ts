// src/utils/messaging-api.ts
// Client for the direct-messaging API (labnexus_server/web/api/messaging).
// Contacts are made by inviting an email address; the server answers the
// same way whether or not the address is registered, so nothing here can
// tell the two apart — and the UI must not pretend it can.

import { apiFetch } from "@/utils/api-fetch";

export interface Person {
    id: string;
    display_name: string;
    email?: string;
}

export interface ContactSummary extends Person {
    unread: number;
    last_message_at: string | null;
}

export interface IncomingInvite {
    id: string;
    from: Person;
    created_at: string;
}

export interface OutgoingInvite {
    id: string;
    to_email: string;
    created_at: string;
}

export interface ContactsResponse {
    contacts: ContactSummary[];
    incoming: IncomingInvite[];
    outgoing: OutgoingInvite[];
}

export interface DirectMessage {
    id: string;
    sender_id: string;
    recipient_id: string;
    body: string;
    created_at: string;
    read_at: string | null;
}

export interface ThreadResponse {
    contact: { id: string; display_name: string };
    messages: DirectMessage[];
    has_more: boolean;
}

/** Live events on /api/messages/ws — plus `resync`, raised client-side when
 *  the socket comes back after a gap, so listeners re-read what they missed. */
export type MessagingEvent =
    | { type: "hello"; user: string }
    | { type: "message"; message: DirectMessage; from: Person }
    | { type: "read"; by: string }
    | { type: "contacts_changed" }
    | { type: "resync" };

export class MessagingApiError extends Error {
    status: number;

    constructor(message: string, status: number) {
        super(message);
        this.status = status;
    }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await apiFetch(url, {
        credentials: "same-origin",
        ...init,
        headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    if (!response.ok) {
        let detail = response.statusText;
        try {
            const body = await response.json();
            if (typeof body?.detail === "string") detail = body.detail;
        } catch {
            /* keep statusText */
        }
        throw new MessagingApiError(detail, response.status);
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
}

const BASE = "/api/messages";

export const fetchContacts = () => request<ContactsResponse>(`${BASE}/contacts`);
export const inviteContact = (email: string) =>
    request<{ detail: string }>(`${BASE}/contacts/invite`, {
        method: "POST",
        body: JSON.stringify({ email }),
    });
export const acceptInvite = (id: string) =>
    request<{ detail: string }>(`${BASE}/contacts/invites/${id}/accept`, { method: "POST" });
export const declineInvite = (id: string) =>
    request<{ detail: string }>(`${BASE}/contacts/invites/${id}/decline`, { method: "POST" });
export const cancelInvite = (id: string) =>
    request<void>(`${BASE}/contacts/invites/${id}`, { method: "DELETE" });
export const removeContact = (id: string) =>
    request<void>(`${BASE}/contacts/${id}`, { method: "DELETE" });
export const fetchThread = (contactId: string, before?: string, limit = 50) =>
    request<ThreadResponse>(
        `${BASE}/threads/${contactId}?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ""}`,
    );
export const sendMessage = (contactId: string, body: string) =>
    request<DirectMessage>(`${BASE}/threads/${contactId}`, {
        method: "POST",
        body: JSON.stringify({ body }),
    });
export const markThreadRead = (contactId: string) =>
    request<{ marked: number }>(`${BASE}/threads/${contactId}/read`, { method: "POST" });
export const fetchUnread = () => request<{ total: number }>(`${BASE}/unread`);

const RETRY_BASE_MS = 1000;
/** Ten seconds, not thirty: a worker recycle drops every socket at once, and
 *  half a minute of silence per tab is what "messages take forever" feels like. */
const RETRY_MAX_MS = 10_000;
const PING_MS = 25_000;

/**
 * Open the per-user notification socket; returns a close function.
 *
 * Reconnects with exponential backoff capped at `RETRY_MAX_MS`, and at once
 * when the browser reports the network is back or the tab becomes visible.
 * Every reconnection after the first emits a `resync` event so listeners can
 * fetch whatever was sent while the socket was down.
 */
export function openMessagingSocket(
    onEvent: (event: MessagingEvent) => void,
    onState?: (open: boolean) => void,
): () => void {
    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    let socket: WebSocket | null = null;
    let closed = false;
    let retry = RETRY_BASE_MS;
    let ping: number | null = null;
    let reconnectTimer: number | null = null;
    let hadConnection = false;

    const clearReconnect = () => {
        if (reconnectTimer !== null) {
            window.clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
    };
    const connect = () => {
        if (closed) return;
        clearReconnect();
        socket = new WebSocket(`${protocol}://${window.location.host}${BASE}/ws`);
        socket.onopen = () => {
            retry = RETRY_BASE_MS;
            onState?.(true);
            if (hadConnection) onEvent({ type: "resync" });
            hadConnection = true;
            ping = window.setInterval(
                () => socket?.readyState === WebSocket.OPEN && socket.send("ping"),
                PING_MS,
            );
        };
        socket.onmessage = (e) => {
            try {
                onEvent(JSON.parse(e.data) as MessagingEvent);
            } catch {
                /* ignore malformed frames */
            }
        };
        socket.onclose = () => {
            onState?.(false);
            if (ping !== null) window.clearInterval(ping);
            ping = null;
            if (!closed) {
                reconnectTimer = window.setTimeout(connect, retry);
                retry = Math.min(retry * 2, RETRY_MAX_MS);
            }
        };
        socket.onerror = () => socket?.close();
    };
    // A pending timer means the socket is down and waiting out its backoff;
    // the network coming back or the tab being looked at is reason enough
    // to try now.
    const reconnectNow = () => {
        if (closed || document.hidden || reconnectTimer === null) return;
        connect();
    };
    window.addEventListener("online", reconnectNow);
    document.addEventListener("visibilitychange", reconnectNow);
    connect();
    return () => {
        closed = true;
        clearReconnect();
        window.removeEventListener("online", reconnectNow);
        document.removeEventListener("visibilitychange", reconnectNow);
        if (ping !== null) window.clearInterval(ping);
        socket?.close();
    };
}

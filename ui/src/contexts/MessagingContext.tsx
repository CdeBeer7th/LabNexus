// src/contexts/MessagingContext.tsx
// One notification socket per signed-in tab, owned by the dashboard layout
// rather than by the messages page.
//
// Before this the socket only existed while /messages was mounted. Everywhere
// else a new message surfaced as a badge count polled every 30 s — which is
// what "messages take too long to arrive" looked like from the outside. Now
// every dashboard route hears about a message the moment the server fans it
// out over the backplane, the badge follows instantly, and a reconnect after
// a gap tells listeners to catch up on what they missed.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";

import { useAuth } from "@/contexts/auth-context";
import { MessagingContext, type MessagingListener } from "@/contexts/messaging-context";
import { fetchUnread, openMessagingSocket, type MessagingEvent } from "@/utils/messaging-api";

/** Safety net under the socket: a slow re-read of the unread total. */
const UNREAD_REFRESH_MS = 60_000;

export function MessagingProvider({ children }: { children: ReactNode }) {
    const { user } = useAuth();
    const userId = user?.id ?? null;
    const location = useLocation();
    const navigate = useNavigate();
    const [live, setLive] = useState(false);
    const [unread, setUnread] = useState(0);
    const listenersRef = useRef(new Set<MessagingListener>());
    // Read inside the socket callback, so refs rather than deps: the socket
    // must not be torn down and reopened on every navigation.
    const onMessagesRouteRef = useRef(false);
    const navigateRef = useRef(navigate);
    useEffect(() => {
        onMessagesRouteRef.current = location.pathname.startsWith("/messages");
        navigateRef.current = navigate;
    }, [location.pathname, navigate]);

    const refreshUnread = useCallback(() => {
        if (!userId || document.hidden) return;
        fetchUnread()
            .then((r) => setUnread(r.total))
            .catch(() => undefined);
    }, [userId]);

    const subscribe = useCallback((listener: MessagingListener) => {
        listenersRef.current.add(listener);
        return () => {
            listenersRef.current.delete(listener);
        };
    }, []);

    useEffect(() => {
        if (!userId) return;
        refreshUnread();
        const close = openMessagingSocket((event: MessagingEvent) => {
            if (event.type === "message" && event.message.sender_id !== userId) {
                // Count it straight away; the messages page corrects the total
                // after it marks an open thread read.
                setUnread((n) => n + 1);
                if (!onMessagesRouteRef.current) {
                    toast.message(event.from.display_name, {
                        description: event.message.body.slice(0, 120),
                        action: {
                            label: "Open",
                            onClick: () => navigateRef.current("/messages"),
                        },
                    });
                }
            } else if (event.type === "resync") {
                refreshUnread();
            }
            for (const listener of listenersRef.current) listener(event);
        }, setLive);
        const timer = window.setInterval(refreshUnread, UNREAD_REFRESH_MS);
        document.addEventListener("visibilitychange", refreshUnread);
        return () => {
            close();
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", refreshUnread);
        };
    }, [userId, refreshUnread]);

    // Signed out: nothing is live and nothing is unread, whatever the last
    // socket callback left behind before the effect above tore it down.
    const value = useMemo(
        () => ({
            live: userId ? live : false,
            unread: userId ? unread : 0,
            subscribe,
            refreshUnread,
        }),
        [userId, live, unread, subscribe, refreshUnread],
    );

    return <MessagingContext.Provider value={value}>{children}</MessagingContext.Provider>;
}

export default MessagingProvider;

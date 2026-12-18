// src/contexts/messaging-context.ts
// Context + hook for the app-wide messaging socket (see MessagingContext.tsx).
// Split from the provider so fast refresh keeps working and consumers that
// only need the hook do not import the provider's dependencies.

import { createContext, useContext } from "react";

import type { MessagingEvent } from "@/utils/messaging-api";

export type MessagingListener = (event: MessagingEvent) => void;

export interface MessagingContextValue {
    /** True while the per-user notification socket is open. */
    live: boolean;
    /** Unread direct messages across every thread (the sidebar badge). */
    unread: number;
    /** Receive every live messaging event; returns an unsubscribe function. */
    subscribe: (listener: MessagingListener) => () => void;
    /** Re-read the unread total from the server, e.g. after marking a thread read. */
    refreshUnread: () => void;
}

export const MessagingContext = createContext<MessagingContextValue | null>(null);

export function useMessaging(): MessagingContextValue {
    const ctx = useContext(MessagingContext);
    if (!ctx) throw new Error("useMessaging must be used within MessagingProvider");
    return ctx;
}

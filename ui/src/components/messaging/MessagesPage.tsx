// src/components/messaging/MessagesPage.tsx
// Direct messages between contacts. Contacts are made by inviting an email
// address; the server answers identically whether or not the address belongs
// to an account, and this page never claims to know either way.
//
// Live delivery comes from the app-wide MessagingProvider (one socket per tab,
// mounted by DashboardLayout), which the Valkey backplane feeds across gunicorn
// workers. This page only subscribes to it — and re-reads the open thread when
// the provider reports the socket came back after a gap, so nothing sent in
// the meantime goes missing. Sends are optimistic: the bubble appears at once
// and is swapped for the server's copy when the request lands.
//
// Layout and styling follow shadcn's Message and MessageScroller components
// (ui/message.tsx, ui/message-scroller.tsx) on the stock neutral palette,
// scoped by `.messenger-theme` in index.css.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    ArrowUpIcon,
    Check,
    Clock,
    MailPlus,
    MessageSquare,
    UserMinus,
    UserPlus,
    X,
} from "lucide-react";
import { toast } from "sonner";
import { LoadError } from "@/components/common/LoadError";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
    Empty,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
    InputGroup,
    InputGroupAddon,
    InputGroupButton,
    InputGroupText,
    InputGroupTextarea,
} from "@/components/ui/input-group";
import {
    Message,
    MessageAvatar,
    MessageContent,
    MessageFooter,
} from "@/components/ui/message";
import {
    MessageScroller,
    MessageScrollerButton,
    MessageScrollerContent,
    MessageScrollerItem,
    MessageScrollerProvider,
    MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { Spinner } from "@/components/ui/spinner";
import { useAuth } from "@/contexts/auth-context";
import { useMessaging } from "@/contexts/messaging-context";
import { cn } from "@/lib/utils";
import {
    acceptInvite,
    cancelInvite,
    declineInvite,
    fetchContacts,
    fetchThread,
    inviteContact,
    markThreadRead,
    removeContact,
    sendMessage,
    type ContactsResponse,
    type DirectMessage,
    type MessagingEvent,
} from "@/utils/messaging-api";

/** A message as shown in the thread; `pending` marks an optimistic send. */
type ThreadMessage = DirectMessage & { pending?: boolean };

const INVITE_HINT =
    "If that address belongs to a LabNexus account, its owner can accept your request. It stays pending until they do.";

function timeLabel(iso: string): string {
    const d = new Date(iso);
    const sameDay = d.toDateString() === new Date().toDateString();
    return sameDay
        ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : d.toLocaleString([], {
              day: "numeric",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
          });
}

function initialOf(name: string): string {
    return name.trim().slice(0, 1).toUpperCase() || "?";
}

/** Consecutive messages from one sender within five minutes form one group. */
function groupMessages(messages: ThreadMessage[]): ThreadMessage[][] {
    const groups: ThreadMessage[][] = [];
    for (const m of messages) {
        const last = groups[groups.length - 1];
        const prev = last?.[last.length - 1];
        if (
            prev &&
            prev.sender_id === m.sender_id &&
            new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() < 5 * 60_000
        ) {
            last.push(m);
        } else {
            groups.push([m]);
        }
    }
    return groups;
}

function statusLabel(last: ThreadMessage, mine: boolean): string {
    const when = timeLabel(last.created_at);
    if (!mine) return when;
    if (last.pending) return `${when} · sending`;
    return `${when} · ${last.read_at ? "read" : "sent"}`;
}

export default function MessagesPage() {
    const { user } = useAuth();
    const myId = user?.id ?? "";
    const { live, subscribe, refreshUnread } = useMessaging();

    const [contacts, setContacts] = useState<ContactsResponse | null>(null);
    const [contactsFailed, setContactsFailed] = useState(false);
    const [selected, setSelected] = useState<string | null>(null);
    const [messages, setMessages] = useState<ThreadMessage[]>([]);
    const [hasMore, setHasMore] = useState(false);
    const [loadingThread, setLoadingThread] = useState(false);
    const [draft, setDraft] = useState("");
    const [inviteEmail, setInviteEmail] = useState("");
    const [inviting, setInviting] = useState(false);
    const selectedRef = useRef<string | null>(null);
    selectedRef.current = selected;

    const reloadContacts = useCallback(async () => {
        try {
            setContacts(await fetchContacts());
            setContactsFailed(false);
        } catch (e) {
            setContactsFailed(true);
            toast.error(e instanceof Error ? e.message : "Could not load contacts");
        }
    }, []);

    useEffect(() => {
        void reloadContacts();
    }, [reloadContacts]);

    const clearUnreadFor = useCallback((contactId: string) => {
        setContacts((c) =>
            c
                ? {
                      ...c,
                      contacts: c.contacts.map((x) =>
                          x.id === contactId ? { ...x, unread: 0 } : x,
                      ),
                  }
                : c,
        );
    }, []);

    /** (Re)read a thread from the server, keeping any send still in flight. */
    const reloadThread = useCallback(
        async (contactId: string) => {
            const t = await fetchThread(contactId);
            if (selectedRef.current !== contactId) return;
            // Also keep what arrived over the socket while this was loading.
            setMessages((prev) => {
                const known = new Set(t.messages.map((m) => m.id));
                const newest = t.messages.at(-1)?.created_at ?? "";
                return [
                    ...t.messages,
                    ...prev.filter((m) => !known.has(m.id) && (m.pending || m.created_at > newest)),
                ];
            });
            setHasMore(t.has_more);
            await markThreadRead(contactId);
            clearUnreadFor(contactId);
            refreshUnread();
        },
        [clearUnreadFor, refreshUnread],
    );

    // Load the thread whenever a different contact is picked.
    useEffect(() => {
        setMessages([]);
        setHasMore(false);
        if (!selected) return;
        let cancelled = false;
        setLoadingThread(true);
        reloadThread(selected)
            .catch((e) => {
                if (!cancelled)
                    toast.error(e instanceof Error ? e.message : "Could not load conversation");
            })
            .finally(() => {
                if (!cancelled) setLoadingThread(false);
            });
        return () => {
            cancelled = true;
        };
    }, [selected, reloadThread]);

    // Live events from the app-wide notification socket.
    useEffect(
        () =>
            subscribe((event: MessagingEvent) => {
                if (event.type === "message") {
                    const m = event.message;
                    const other = m.sender_id === myId ? m.recipient_id : m.sender_id;
                    if (other === selectedRef.current) {
                        setMessages((prev) =>
                            prev.some((x) => x.id === m.id) ? prev : [...prev, m],
                        );
                        if (m.sender_id !== myId) {
                            void markThreadRead(other)
                                .then(refreshUnread)
                                .catch(() => undefined);
                        }
                    } else if (m.sender_id !== myId) {
                        setContacts((c) =>
                            c
                                ? {
                                      ...c,
                                      contacts: c.contacts.map((x) =>
                                          x.id === other
                                              ? {
                                                    ...x,
                                                    unread: x.unread + 1,
                                                    last_message_at: m.created_at,
                                                }
                                              : x,
                                      ),
                                  }
                                : c,
                        );
                        toast.message(`${event.from.display_name}: ${m.body.slice(0, 80)}`);
                    }
                } else if (event.type === "read") {
                    if (event.by === selectedRef.current) {
                        const now = new Date().toISOString();
                        setMessages((prev) =>
                            prev.map((x) =>
                                x.sender_id === myId && !x.read_at ? { ...x, read_at: now } : x,
                            ),
                        );
                    }
                } else if (event.type === "contacts_changed") {
                    void reloadContacts();
                } else if (event.type === "resync") {
                    // The socket was down for a while; anything sent meanwhile
                    // never reached this tab, so read it back.
                    void reloadContacts();
                    const open = selectedRef.current;
                    if (open) void reloadThread(open).catch(() => undefined);
                }
            }),
        [subscribe, myId, reloadContacts, reloadThread, refreshUnread],
    );

    const loadOlder = async () => {
        if (!selected || messages.length === 0) return;
        try {
            const t = await fetchThread(selected, messages[0].created_at);
            if (selectedRef.current !== selected) return;
            setMessages((prev) => [...t.messages, ...prev]);
            setHasMore(t.has_more);
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "Could not load earlier messages");
        }
    };

    const submitMessage = async () => {
        const text = draft.trim();
        if (!selected || !text) return;
        const contactId = selected;
        const tempId = `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const optimistic: ThreadMessage = {
            id: tempId,
            sender_id: myId,
            recipient_id: contactId,
            body: text,
            created_at: new Date().toISOString(),
            read_at: null,
            pending: true,
        };
        setMessages((prev) => [...prev, optimistic]);
        setDraft("");
        try {
            const m = await sendMessage(contactId, text);
            if (selectedRef.current !== contactId) return; // another thread is on screen now
            setMessages((prev) => {
                const rest = prev.filter((x) => x.id !== tempId);
                return rest.some((x) => x.id === m.id) ? rest : [...rest, m];
            });
        } catch (e) {
            setMessages((prev) => prev.filter((x) => x.id !== tempId));
            const reason = e instanceof Error ? e.message : "Could not send";
            if (selectedRef.current === contactId) {
                setDraft((current) => current || text);
                toast.error(reason);
            } else {
                // Not back into the box: it now belongs to another conversation.
                toast.error(reason, { description: `Not sent: “${text}”`, duration: 15_000 });
            }
        }
    };

    const submitInvite = async () => {
        const email = inviteEmail.trim();
        if (!email || inviting) return;
        setInviting(true);
        try {
            const r = await inviteContact(email);
            toast.success(r.detail);
            setInviteEmail("");
            await reloadContacts();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "Could not send the invitation");
        } finally {
            setInviting(false);
        }
    };

    const act = (fn: () => Promise<unknown>) => async () => {
        try {
            await fn();
            await reloadContacts();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "Request failed");
        }
    };

    const current = useMemo(
        () => contacts?.contacts.find((c) => c.id === selected) ?? null,
        [contacts, selected],
    );
    const groups = useMemo(() => groupMessages(messages), [messages]);
    const pendingCount = (contacts?.incoming.length ?? 0) + (contacts?.outgoing.length ?? 0);

    return (
        <div className="messenger-theme text-foreground flex min-h-0 w-full flex-1 flex-col gap-4 animate-in fade-in duration-300">
            <header className="flex shrink-0 flex-wrap items-center gap-3">
                <h1 className="text-[26px] font-semibold tracking-[-0.02em]">Messages</h1>
                <span
                    className={cn(
                        "bg-background inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-xs font-medium",
                        live ? "text-foreground" : "text-muted-foreground",
                    )}
                    title={live ? "Live: new messages arrive instantly" : "Reconnecting…"}
                >
                    <span
                        className={cn(
                            "size-2 rounded-full",
                            live ? "bg-success" : "bg-muted-foreground/50",
                        )}
                    />
                    {live ? "Live" : "Offline"}
                </span>
            </header>

            <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-4 lg:grid-cols-[19rem_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
                {/* ── Contacts ─────────────────────────────────────────── */}
                <aside className="bg-background flex max-h-[min(14rem,30svh)] min-h-0 flex-col overflow-hidden rounded-xl border lg:max-h-none">
                    <div className="shrink-0 border-b p-3">
                        <p className="mb-1.5 text-[13px] font-medium">Add a contact</p>
                        <div className="flex gap-2">
                            <Input
                                type="email"
                                value={inviteEmail}
                                onChange={(e) => setInviteEmail(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") void submitInvite();
                                }}
                                placeholder="their@email.org"
                                className="h-8 text-[13px]"
                                aria-label="Email address to invite"
                            />
                            <Button
                                size="sm"
                                className="h-8 gap-1"
                                onClick={() => void submitInvite()}
                                disabled={!inviteEmail.trim() || inviting}
                            >
                                {inviting ? (
                                    <Spinner className="size-3.5" />
                                ) : (
                                    <MailPlus className="size-3.5" />
                                )}
                                Invite
                            </Button>
                        </div>
                        <p className="text-muted-foreground mt-1.5 text-[11px] leading-snug">
                            {INVITE_HINT}
                        </p>
                    </div>

                    <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
                        {contacts === null && contactsFailed ? (
                            <LoadError
                                message="Your contacts could not be loaded."
                                onRetry={() => void reloadContacts()}
                            />
                        ) : contacts === null ? (
                            <div className="flex justify-center py-8">
                                <Spinner />
                            </div>
                        ) : (
                            <>
                                {contacts.incoming.length > 0 && (
                                    <section className="border-b p-2">
                                        <p className="text-muted-foreground px-1 pb-1 text-[11px] font-medium tracking-wider uppercase">
                                            Requests for you
                                        </p>
                                        {contacts.incoming.map((inv) => (
                                            <div
                                                key={inv.id}
                                                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px]"
                                            >
                                                <UserPlus className="size-4 shrink-0" />
                                                <span className="min-w-0 flex-1 truncate">
                                                    <span className="font-medium">
                                                        {inv.from.display_name}
                                                    </span>
                                                    <span className="text-muted-foreground ml-1 text-xs">
                                                        {inv.from.email}
                                                    </span>
                                                </span>
                                                <Button
                                                    size="icon"
                                                    variant="ghost"
                                                    className="size-7"
                                                    aria-label={`Accept ${inv.from.display_name}`}
                                                    onClick={act(() => acceptInvite(inv.id))}
                                                >
                                                    <Check className="size-4" />
                                                </Button>
                                                <Button
                                                    size="icon"
                                                    variant="ghost"
                                                    className="text-muted-foreground size-7"
                                                    aria-label={`Decline ${inv.from.display_name}`}
                                                    onClick={act(() => declineInvite(inv.id))}
                                                >
                                                    <X className="size-4" />
                                                </Button>
                                            </div>
                                        ))}
                                    </section>
                                )}

                                <section className="p-2">
                                    <p className="text-muted-foreground px-1 pb-1 text-[11px] font-medium tracking-wider uppercase">
                                        Contacts
                                        {contacts.contacts.length > 0 && (
                                            <span className="ml-1 tabular-nums">
                                                {contacts.contacts.length}
                                            </span>
                                        )}
                                    </p>
                                    {contacts.contacts.length === 0 ? (
                                        <p className="text-muted-foreground px-2 py-3 text-[13px]">
                                            No contacts yet. Invite someone by email above.
                                        </p>
                                    ) : (
                                        <ul className="flex flex-col gap-0.5">
                                            {contacts.contacts.map((c) => (
                                                <li key={c.id}>
                                                    <button
                                                        type="button"
                                                        onClick={() => setSelected(c.id)}
                                                        className={cn(
                                                            "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-[13px] transition-colors",
                                                            selected === c.id
                                                                ? "bg-muted text-foreground"
                                                                : "hover:bg-muted/60",
                                                        )}
                                                        aria-current={
                                                            selected === c.id ? "true" : undefined
                                                        }
                                                    >
                                                        <Avatar className="size-7">
                                                            <AvatarFallback className="text-xs">
                                                                {initialOf(c.display_name)}
                                                            </AvatarFallback>
                                                        </Avatar>
                                                        <span className="min-w-0 flex-1">
                                                            <span className="block truncate font-medium">
                                                                {c.display_name}
                                                            </span>
                                                            {c.last_message_at && (
                                                                <span className="text-muted-foreground block text-[11px]">
                                                                    {timeLabel(c.last_message_at)}
                                                                </span>
                                                            )}
                                                        </span>
                                                        {c.unread > 0 && (
                                                            <Badge className="h-5 min-w-5 justify-center px-1.5 text-[11px] tabular-nums">
                                                                {c.unread}
                                                            </Badge>
                                                        )}
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </section>

                                {contacts.outgoing.length > 0 && (
                                    <section className="border-t p-2">
                                        <p className="text-muted-foreground px-1 pb-1 text-[11px] font-medium tracking-wider uppercase">
                                            Sent requests
                                        </p>
                                        {contacts.outgoing.map((inv) => (
                                            <div
                                                key={inv.id}
                                                className="text-muted-foreground flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px]"
                                            >
                                                <Clock className="size-3.5 shrink-0" />
                                                <span className="min-w-0 flex-1 truncate">
                                                    {inv.to_email}
                                                </span>
                                                <span className="text-[11px]">pending</span>
                                                <Button
                                                    size="icon"
                                                    variant="ghost"
                                                    className="size-7"
                                                    aria-label={`Cancel request to ${inv.to_email}`}
                                                    onClick={act(() => cancelInvite(inv.id))}
                                                >
                                                    <X className="size-3.5" />
                                                </Button>
                                            </div>
                                        ))}
                                    </section>
                                )}
                            </>
                        )}
                    </div>
                </aside>

                {/* ── Thread ───────────────────────────────────────────── */}
                <section className="bg-background flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border">
                    {!selected || !current ? (
                        <Empty className="flex-1">
                            <EmptyHeader>
                                <EmptyMedia variant="icon">
                                    <MessageSquare />
                                </EmptyMedia>
                                <EmptyTitle>
                                    {contacts?.contacts.length
                                        ? "Pick a contact"
                                        : "No conversations yet"}
                                </EmptyTitle>
                                <EmptyDescription>
                                    {contacts?.contacts.length
                                        ? "Choose someone on the left to open the conversation."
                                        : pendingCount
                                          ? "Your requests are pending. Conversations open once a request is accepted."
                                          : "Invite a colleague by email to start messaging."}
                                </EmptyDescription>
                            </EmptyHeader>
                        </Empty>
                    ) : (
                        <>
                            <header className="flex shrink-0 items-center gap-3 border-b px-4 py-2.5">
                                <Avatar className="size-8">
                                    <AvatarFallback className="text-sm">
                                        {initialOf(current.display_name)}
                                    </AvatarFallback>
                                </Avatar>
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-[15px] font-medium">
                                        {current.display_name}
                                    </p>
                                    {current.email && (
                                        <p className="text-muted-foreground truncate text-xs">
                                            {current.email}
                                        </p>
                                    )}
                                </div>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    className="text-muted-foreground hover:text-destructive gap-1"
                                    onClick={() => {
                                        if (
                                            !window.confirm(
                                                `Remove ${current.display_name} from your contacts?`,
                                            )
                                        ) {
                                            return;
                                        }
                                        void act(async () => {
                                            await removeContact(current.id);
                                            setSelected(null);
                                        })();
                                    }}
                                >
                                    <UserMinus className="size-3.5" /> Remove
                                </Button>
                            </header>

                            <MessageScrollerProvider>
                                <MessageScroller className="h-auto w-full min-h-0 flex-1">
                                    <MessageScrollerViewport
                                        preserveScrollOnPrepend
                                        className="flex-1 px-4 py-4"
                                        aria-label={`Conversation with ${current.display_name}`}
                                    >
                                        <MessageScrollerContent className="gap-6">
                                            {hasMore && (
                                                <Button
                                                    variant="outline"
                                                    size="sm"
                                                    className="self-center"
                                                    onClick={() => void loadOlder()}
                                                >
                                                    Load earlier messages
                                                </Button>
                                            )}
                                            {loadingThread && messages.length === 0 ? (
                                                <div className="flex justify-center py-8">
                                                    <Spinner />
                                                </div>
                                            ) : messages.length === 0 ? (
                                                <p className="text-muted-foreground self-center py-8 text-[13px]">
                                                    Say hello. This is the start of your
                                                    conversation.
                                                </p>
                                            ) : (
                                                groups.map((group) => {
                                                    const mine = group[0].sender_id === myId;
                                                    const last = group[group.length - 1];
                                                    return (
                                                        <MessageScrollerItem
                                                            key={group[0].id}
                                                            messageId={last.id}
                                                            scrollAnchor={mine}
                                                        >
                                                            <Message
                                                                align={mine ? "end" : "start"}
                                                            >
                                                                {!mine && (
                                                                    <MessageAvatar>
                                                                        <Avatar className="size-8">
                                                                            <AvatarFallback className="text-xs">
                                                                                {initialOf(
                                                                                    current.display_name,
                                                                                )}
                                                                            </AvatarFallback>
                                                                        </Avatar>
                                                                    </MessageAvatar>
                                                                )}
                                                                <MessageContent>
                                                                    {group.map((m) => (
                                                                        <Bubble
                                                                            key={m.id}
                                                                            align={
                                                                                mine
                                                                                    ? "end"
                                                                                    : "start"
                                                                            }
                                                                            variant={
                                                                                mine
                                                                                    ? "default"
                                                                                    : "secondary"
                                                                            }
                                                                            className={cn(
                                                                                m.pending &&
                                                                                    "opacity-60",
                                                                            )}
                                                                        >
                                                                            <BubbleContent className="whitespace-pre-wrap">
                                                                                {m.body}
                                                                            </BubbleContent>
                                                                        </Bubble>
                                                                    ))}
                                                                    <MessageFooter>
                                                                        {statusLabel(last, mine)}
                                                                    </MessageFooter>
                                                                </MessageContent>
                                                            </Message>
                                                        </MessageScrollerItem>
                                                    );
                                                })
                                            )}
                                        </MessageScrollerContent>
                                    </MessageScrollerViewport>
                                    <MessageScrollerButton />
                                </MessageScroller>
                            </MessageScrollerProvider>

                            <form
                                className="shrink-0 border-t p-3"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    void submitMessage();
                                }}
                            >
                                <InputGroup>
                                    <InputGroupTextarea
                                        value={draft}
                                        onChange={(e) => setDraft(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter" && !e.shiftKey) {
                                                e.preventDefault();
                                                void submitMessage();
                                            }
                                        }}
                                        placeholder={`Message ${current.display_name}`}
                                        rows={2}
                                        maxLength={4000}
                                        className="min-h-0 text-[13px]"
                                        aria-label="Message"
                                    />
                                    <InputGroupAddon align="block-end">
                                        <InputGroupText className="text-xs">
                                            Enter to send · Shift+Enter for a new line
                                        </InputGroupText>
                                        <InputGroupButton
                                            type="submit"
                                            variant="default"
                                            size="icon-sm"
                                            className="ml-auto rounded-full"
                                            disabled={!draft.trim()}
                                            aria-label="Send"
                                        >
                                            <ArrowUpIcon />
                                        </InputGroupButton>
                                    </InputGroupAddon>
                                </InputGroup>
                            </form>
                        </>
                    )}
                </section>
            </div>
        </div>
    );
}

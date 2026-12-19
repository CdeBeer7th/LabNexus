import {
    createContext,
    useState,
    useEffect,
    useCallback,
    useMemo,
    useRef,
    useContext,
    type ReactNode,
} from "react";
import { toast } from "sonner";

import { fetchOmexData, fetchResetOmexData } from "../utils/api";
import {
    EnzymeMLApiError,
    applyOperations,
    fetchRevision,
    fetchDocument,
    replaceDocument,
    type BatchOperationPayload,
} from "../utils/enzymeml-api";
import {
    diffDocuments,
    documentsEqual,
    mergeDocuments,
    orderOperations,
    type EntityOperation,
} from "../utils/enzymeml-diff";
import { prepareLoadedOmexData } from "../utils/enzymeml-adapter";
import type { ValidationError } from "../utils/jsonschema-enzymeml-validator";
import { createValidationScheduler } from "../utils/validation-scheduler";
import { validateEnzymeMLV1 } from "../types/enzymeml-v1-types";
import { stripStrendaExtension } from "../utils/strenda";
import { useAuth } from "./auth-context";
import { useWorkspaces } from "./WorkspacesContext";
import type {
    EnzymeMLVersion,
    EnzymeMLV2Document,
    EnzymeMLV1RawDocument,
} from "../types/enzymeml";

type OmexData = EnzymeMLV2Document | EnzymeMLV1RawDocument | null;
type OmexDataUpdater = OmexData | ((prev: OmexData) => OmexData);

/** Lightweight session state — safe to subscribe from layout/sidebar without omexData fan-out. */
export interface OmexShellContextType {
    selectedOmexId: string | null;
    setSelectedOmexId: (id: string | null) => void;
    sourceVersion: EnzymeMLVersion;
    isLoading: boolean;
    loadorcreateOmex: boolean;
    setLoadOrCreateOmex: (v: boolean) => void;
    clearOmexState: () => void;
}

/** Heavy editing state — mount only on Canvas routes. */
export interface OmexDataContextType {
    omexData: OmexData;
    setOmexData: (data: OmexDataUpdater) => void;
    selectOmex: (omexId: string) => Promise<void>;
    resetOmex: (omexId: string) => Promise<void>;
    isConnected: boolean;
    /** True once a fetched doc is ready for the websocket to (re)attach —
     *  including through the automatic reconnect loop after an unexpected
     *  drop. Consumers can use `socketArmed && !isConnected` to show a
     *  "connecting/reconnecting" state instead of a dead-end "disconnected"
     *  one, since the socket effect will keep retrying on its own. */
    socketArmed: boolean;
    accessLevel: "edit" | "view" | null;
    peerCount: number;
    refreshSocket: () => Promise<void>;
    createNewOmex: (omexName: string, workspaceId: string) => Promise<void>;
    suspendOmexSession: (workspaceId: string) => void;
    resumeOmexSession: (workspaceId: string) => Promise<void>;
    validationWarnings: ValidationError[];
    clearValidationWarnings: () => void;
    /**
     * Adopt a document the server has already stored (an undo or a restore),
     * without saving it back. Distinct from `setOmexData`, which treats its
     * argument as a local edit and schedules an outbound write. Pass the
     * server `revision` when known, so the revision poll does not re-fetch the
     * same state and announce it as a collaborator's edit.
     */
    adoptRestoredDocument: (document: unknown, revision?: number) => void;
    /**
     * Resolve once no local edit is debounced or in flight (or after
     * `timeoutMs`). Server-side operations that read the stored document — a
     * kinetic fit — call this first so they see the user's latest edits.
     * Resolves `true` when the queue drained, `false` on timeout.
     */
    waitForPendingSave: (timeoutMs?: number) => Promise<boolean>;
}

/** @deprecated Prefer useOmexShell / useOmexData — kept for gradual migration. */
export type OmexContextType = OmexShellContextType & OmexDataContextType;

export const OmexShellContext = createContext<OmexShellContextType | null>(null);
export const OmexDataContext = createContext<OmexDataContextType | null>(null);
/** @deprecated Use OmexShellContext or OmexDataContext */
export const OmexContext = createContext<OmexContextType | null>(null);

/** Interval for the document revision poll (see the effect in OmexDataProvider).
 *  A cheap probe — one indexed SELECT — so five seconds keeps a lost broadcast
 *  from stranding a collaborator for long without loading the server. */
const REVISION_POLL_MS = 5_000;

const EMPTY_OMEX: OmexData = {
    name: "",
    version: "2",
    creators: [],
    vessels: [],
    proteins: [],
    complexes: [],
    small_molecules: [],
    reactions: [],
    measurements: [],
    equations: [],
    parameters: [],
    references: [],
};

const VALIDATION_DEBOUNCE_MS = 600;
/** Reconnect backoff for the document socket: 1 s, 2 s, 4 s, 8 s, then 10 s. */
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 10_000;
/** Single toast id shared by every step of the connect/disconnect lifecycle
 *  (disconnected → reconnecting → reconnected/failed) so sonner updates one
 *  toast in place instead of stacking a new one at each step. */
const WS_STATUS_TOAST_ID = "omex-ws-status";

/** Coalescing delay before an edit is sent: short over the live socket, the
 *  longer REST delay only applies while the socket is down. */
const WS_SAVE_DEBOUNCE_MS = 250;
const REST_SAVE_DEBOUNCE_MS = 800;
/** A socket write not acknowledged within this long is treated as lost. */
const ACK_TIMEOUT_MS = 15_000;
/** The server closes the socket on a frame over 16 MiB; larger saves (many
 *  plates at once) go over REST instead. */
const MAX_FRAME_CHARS = 8_000_000;
/** Consecutive refusals after which the editor stops re-sending on its own. */
const MAX_REJECT_STREAK = 3;

type Doc = Record<string, unknown>;

/** The one write in flight: what was sent, against which server revision. */
type InflightSave = {
    seq: number;
    fileId: string;
    sent: OmexData;
    base: number | null;
    transport: "ws" | "rest";
};

function toWireOperation(operation: EntityOperation): BatchOperationPayload {
    return {
        op: operation.op,
        entity_type: operation.entityType,
        entity_id: operation.entityType === "document" ? null : operation.entityId,
        parent_id: operation.parentId ?? null,
        payload: operation.op === "delete" ? null : (operation.payload ?? {}),
    };
}

/** `data` on update/ack/rejected frames is the document serialised to JSON;
 *  accept an object too so a sender that forgot to stringify still works. */
function parseFrameDocument(payload: unknown): unknown {
    if (payload == null) return null;
    return typeof payload === "string" ? JSON.parse(payload) : payload;
}

function describeConflicts(conflicts: string[]): string {
    const shown = conflicts.slice(0, 3).join(", ");
    return conflicts.length > 3 ? `${shown} and ${conflicts.length - 3} more` : shown;
}

type OmexDataBridge = {
    clearData: () => void;
};

/**
 * Soft-validate an EnzymeML document. Returns full errors; never throws.
 */
async function validateOmexData(
    data: unknown,
    version: EnzymeMLVersion,
): Promise<{ valid: boolean; errors: ValidationError[] }> {
    // The LabNexus-only STRENDA provenance is not EnzymeML; validate the
    // document as it will be exported, without it.
    data = stripStrendaExtension(data);
    try {
        if (version === "v1") {
            const result = validateEnzymeMLV1(data);
            return {
                valid: result.valid,
                errors: result.valid
                    ? []
                    : [{ code: "SCHEMA_VALIDATION_FAILED", message: result.error }],
            };
        }
        // AJV + the embedded schema and the jsonld expander are loaded on
        // first use so they stay out of the main bundle.
        const { isJsonLd, isSchemaShaped, getEnzymeMLValidator, stripNulls, withoutLdKeywords } =
            await import("../utils/jsonschema-enzymeml-validator");
        if (isJsonLd(data) && isSchemaShaped(data)) {
            // Stored documents already use the schema's field names; their @keys
            // are only annotations. Expanding them instead would drop fields of
            // entities added later, which carry no @context of their own.
            data = stripNulls(withoutLdKeywords(data));
        } else if (isJsonLd(data)) {
            const { validateEnzymeMLJsonLd } = await import("../utils/jsonld-enzymeml-validator");
            const result = await validateEnzymeMLJsonLd(data);
            return { valid: result.valid, errors: result.errors };
        }
        const validator = await getEnzymeMLValidator();
        const valid = validator.validate(data);
        if (!valid && validator.errors) {
            return {
                valid: false,
                errors: validator.errors.map((e) => ({
                    code: "SCHEMA_VALIDATION_FAILED" as const,
                    message: `${e.instancePath || "/"} ${e.message ?? "validation failed"}`,
                    path: e.instancePath || "/",
                    keyword: e.keyword,
                })),
            };
        }
        return { valid, errors: [] };
    } catch {
        return { valid: false, errors: [{ code: "SCHEMA_VALIDATION_FAILED", message: "Validation failed unexpectedly." }] };
    }
}

export function useOmexShell(): OmexShellContextType {
    const ctx = useContext(OmexShellContext);
    if (!ctx) throw new Error("useOmexShell must be used within OmexShellProvider");
    return ctx;
}

export function useOmexData(): OmexDataContextType {
    const ctx = useContext(OmexDataContext);
    if (!ctx) throw new Error("useOmexData must be used within OmexDataProvider");
    return ctx;
}

/** Combined hook for Canvas — merges shell + data contexts. */
export function useOmex(): OmexContextType {
    return { ...useOmexShell(), ...useOmexData() };
}

/** Lightweight provider for authenticated routes (sidebar, import, settings). */
export const OmexShellProvider = ({ children }: { children: ReactNode }) => {
    const [selectedOmexId, setSelectedOmexId] = useState<string | null>(null);
    const [sourceVersion, setSourceVersion] = useState<EnzymeMLVersion>("v2");
    const [isLoading, setIsLoading] = useState(false);
    const [loadorcreateOmex, setLoadOrCreateOmex] = useState(false);

    const dataBridgeRef = useRef<OmexDataBridge>({ clearData: () => {} });

    const registerDataBridge = useCallback((bridge: OmexDataBridge) => {
        dataBridgeRef.current = bridge;
    }, []);

    const clearOmexState = useCallback(() => {
        dataBridgeRef.current.clearData();
        setLoadOrCreateOmex(false);
        setSelectedOmexId(null);
        setSourceVersion("v2");
        setIsLoading(false);
    }, []);

    const shellValue = useMemo<OmexShellContextType>(
        () => ({
            selectedOmexId,
            setSelectedOmexId,
            sourceVersion,
            isLoading,
            loadorcreateOmex,
            setLoadOrCreateOmex,
            clearOmexState,
        }),
        [
            selectedOmexId,
            sourceVersion,
            isLoading,
            loadorcreateOmex,
            clearOmexState,
        ],
    );

    return (
        <OmexShellContext.Provider value={shellValue}>
            <OmexShellBridgeContext.Provider value={{ registerDataBridge, setSourceVersion, setIsLoading }}>
                {children}
            </OmexShellBridgeContext.Provider>
        </OmexShellContext.Provider>
    );
};

/** Internal bridge so OmexDataProvider can update shell state without re-exporting setters. */
interface OmexShellBridge {
    registerDataBridge: (bridge: OmexDataBridge) => void;
    setSourceVersion: (v: EnzymeMLVersion) => void;
    setIsLoading: (v: boolean) => void;
}

const OmexShellBridgeContext = createContext<OmexShellBridge | null>(null);

/** Heavy provider — mount on Canvas routes only (websocket + omexData). */
export const OmexDataProvider = ({ children }: { children: ReactNode }) => {
    const shell = useOmexShell();
    const bridge = useContext(OmexShellBridgeContext);
    if (!bridge) {
        throw new Error("OmexDataProvider must be nested inside OmexShellProvider");
    }

    const [omexData, setOmexDataState] = useState<OmexData>(EMPTY_OMEX);
    const [validationWarnings, setValidationWarnings] = useState<ValidationError[]>([]);
    const { user, apiFetch } = useAuth();
    const { fetchWorkspaces } = useWorkspaces();

    // Bumped to force the connect effect below to (re)run for the *same*
    // selectedOmexId — auto-reconnect after a drop, or a manual refresh.
    // Deliberately not derived from anything the effect itself writes, so
    // the effect can never retrigger its own cleanup (see the effect for
    // why that self-trigger was a real bug: it poisoned intentionalCloseRef
    // right after every successful connect, silently swallowing the
    // disconnect toast on the very next real drop).
    const [connectAttempt, setConnectAttempt] = useState(0);
    const [socketArmed, setSocketArmed] = useState(false);
    const [isConnected, setIsConnected] = useState(false);
    const [socket, setSocket] = useState<WebSocket | null>(null);
    const [accessLevel, setAccessLevel] = useState<"edit" | "view" | null>(null);
    const [peerCount, setPeerCount] = useState(0);

    const intentionalCloseRef = useRef(false);
    // Tracks connection-in-flight/open state synchronously, independent of the
    // `socket` state mirror. The reconnect effect below guards on this ref
    // instead of on `socket` state so the effect doesn't need `socket` in its
    // own dependency array — depending on state the effect itself sets caused
    // the cleanup to run (and potentially close a socket that had just opened)
    // on every socket-state commit, not just on an actual reconnect trigger.
    const hasActiveSocketRef = useRef(false);
    const hadConnectionRef = useRef(false);
    const omexDataRef = useRef<OmexData>(omexData);
    // Document state as the server last confirmed it. The granular save path
    // diffs against this rather than against `omexDataRef`, which has already
    // advanced to the value being saved. `null` means "no trustworthy
    // baseline" and forces the next save to send the whole document.
    const savedDataRef = useRef<OmexData>(null);
    const socketRef = useRef<WebSocket | null>(null);
    const selectedOmexIdRef = useRef<string | null>(null);
    const seenUsersRef = useRef<string[]>([]);
    const suspendedSessionRef = useRef<{ omexId: string; workspaceId: string } | null>(
        null,
    );
    const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const reconnectAttemptsRef = useRef(0);
    // Server revision this client has seen (from the socket handshake, peer
    // updates and our own granular saves). The revision poll compares against
    // it so a broadcast that never arrived — a worker without the backplane,
    // a dropped socket — still gets reconciled within one poll interval.
    const knownRevisionRef = useRef<number | null>(null);
    // Outbound save pump state. At most one write is in flight; edits made
    // meanwhile accumulate locally and go out, re-diffed, once it is answered.
    const inflightRef = useRef<InflightSave | null>(null);
    const clientSeqRef = useRef(0);
    const ackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const resyncingRef = useRef(false);
    const rejectStreakRef = useRef(0);
    const accessLevelRef = useRef<"edit" | "view" | null>(null);
    const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const selectOmexRef = useRef<string | null>(null);
    // Local edits, peer updates and (re)loads share one scheduler, so whichever
    // state came last is the one whose warnings are shown. Every path that
    // replaces the document calls `load`; every path that closes it, `reset`.
    const validation = useMemo(
        () =>
            createValidationScheduler<unknown, EnzymeMLVersion, ValidationError>({
                // The authoritative source version is passed in rather than
                // re-detected: once loaded, a v1 document is adapted to the
                // internal format (which carries version "2.0"), so
                // re-detection would misclassify it.
                validate: async (data, version) =>
                    (await validateOmexData(data, version)).errors,
                publish: setValidationWarnings,
                debounceMs: VALIDATION_DEBOUNCE_MS,
            }),
        [],
    );
    useEffect(() => () => validation.cancel(), [validation]);
    // Authoritative document version, mirrored into a ref so async validation in
    // callbacks (peer WS updates, debounced outbound saves) reads the current
    // value rather than a stale closure.
    const sourceVersionRef = useRef<EnzymeMLVersion>(shell.sourceVersion);

    const { selectedOmexId, setSelectedOmexId, loadorcreateOmex, setLoadOrCreateOmex } =
        shell;

    const clearReconnectTimer = useCallback(() => {
        if (reconnectTimerRef.current !== null) {
            clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = null;
        }
    }, []);

    useEffect(() => {
        omexDataRef.current = omexData;
    }, [omexData]);
    useEffect(() => {
        socketRef.current = socket;
    }, [socket]);
    useEffect(() => {
        selectedOmexIdRef.current = selectedOmexId;
    }, [selectedOmexId]);
    useEffect(() => {
        sourceVersionRef.current = shell.sourceVersion;
    }, [shell.sourceVersion]);
    useEffect(() => {
        accessLevelRef.current = accessLevel;
    }, [accessLevel]);

    /**
     * The collaborative save engine. Every local edit is diffed against the
     * last server-confirmed state into entity operations and sent as one
     * `ops` frame over the document socket (REST batch while the socket is
     * down), carrying the server revision that state reflects. The server
     * applies it through the same granular path as REST, refusing it only if
     * a later revision touched one of the same entities, and answers with an
     * ack or a rejection; everyone else gets an `update` broadcast.
     *
     * Every incoming state — a peer's broadcast, an ack that had to carry the
     * document, a rejection, the revision poll — is folded in with a
     * three-way merge, so local edits not yet sent survive it. Built once:
     * it reads only refs and stable state setters.
     */
    const sync = useMemo(() => {
        const clearAckTimer = () => {
            if (ackTimerRef.current !== null) {
                clearTimeout(ackTimerRef.current);
                ackTimerRef.current = null;
            }
        };

        /** Fold a server state into the editor; `base` is what the local
         *  copy last agreed with the server on. */
        const applyIncoming = (
            raw: unknown,
            revision: number | null,
            base: OmexData,
        ): { changed: boolean; conflicts: string[] } => {
            const theirs = prepareLoadedOmexData(raw).data as OmexData;
            const mine = omexDataRef.current;
            const { merged, conflicts } =
                theirs == null
                    ? { merged: mine as Doc, conflicts: [] as string[] }
                    : mergeDocuments(base as Doc | null, mine as Doc | null, theirs as Doc);
            savedDataRef.current = theirs;
            if (revision !== null) knownRevisionRef.current = revision;
            const changed = !documentsEqual(merged, mine);
            if (changed) {
                omexDataRef.current = merged as OmexData;
                setOmexDataState(merged as OmexData);
                validation.schedule(merged, sourceVersionRef.current);
            }
            if (conflicts.length > 0) {
                toast.warning(
                    `A collaborator changed ${describeConflicts(conflicts)} at the same time; their version was kept.`,
                );
            }
            return { changed, conflicts };
        };

        const schedule = (delayMs: number) => {
            if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
            saveTimerRef.current = setTimeout(() => {
                saveTimerRef.current = null;
                pump();
            }, delayMs);
        };

        const settle = () => {
            clearAckTimer();
            inflightRef.current = null;
            schedule(0);
        };

        /** Re-read the server's copy and merge it (after a lost write). */
        const resync = async (fileId: string) => {
            resyncingRef.current = true;
            try {
                const doc = await fetchDocument(fileId);
                if (fileId === selectedOmexIdRef.current) {
                    applyIncoming(doc.document, doc.revision, savedDataRef.current);
                }
            } catch (error) {
                // No document yet: the next save sends the whole thing.
                if (error instanceof EnzymeMLApiError && error.status === 404) {
                    savedDataRef.current = null;
                }
            } finally {
                resyncingRef.current = false;
            }
        };

        const onLost = (seq: number) => {
            const inflight = inflightRef.current;
            if (!inflight || inflight.seq !== seq) return;
            clearAckTimer();
            inflightRef.current = null;
            // Whether or not it landed, the server's copy decides: merged with
            // base = the pre-send state, an applied write reads as already
            // there and an unapplied one stays local and is sent again.
            void resync(inflight.fileId).finally(() => schedule(0));
        };

        const onAck = async (
            seq: number,
            revision: number,
            modified: string | null | undefined,
            raw: unknown,
        ) => {
            const inflight = inflightRef.current;
            if (!inflight || inflight.seq !== seq) return;
            clearAckTimer();
            rejectStreakRef.current = 0;
            const known = knownRevisionRef.current;
            if (
                known !== null &&
                inflight.base !== null &&
                known > inflight.base &&
                revision <= known
            ) {
                // A broadcast newer than this write was merged while it was in
                // flight, and already contained it.
                settle();
                return;
            }
            let incoming = raw;
            let incomingRevision = revision;
            const landedOnBase =
                inflight.base !== null &&
                (revision === inflight.base + 1 || revision === inflight.base);
            if (incoming == null && !landedOnBase) {
                // REST acks carry no document; fetch it when another write
                // came in between (the socket includes it itself).
                try {
                    const doc = await fetchDocument(inflight.fileId);
                    incoming = doc.document;
                    incomingRevision = doc.revision;
                } catch {
                    inflightRef.current = null;
                    void resync(inflight.fileId).finally(() => schedule(0));
                    return;
                }
            }
            if (inflight.fileId !== selectedOmexIdRef.current) {
                inflightRef.current = null;
                return;
            }
            if (incoming != null) {
                applyIncoming(incoming, incomingRevision, inflight.sent);
            } else {
                // Landed directly on our base: the server holds what we sent.
                const sent = inflight.sent;
                savedDataRef.current =
                    modified && sent && typeof sent === "object"
                        ? ({ ...(sent as Doc), modified } as OmexData)
                        : sent;
                knownRevisionRef.current = revision;
                const current = omexDataRef.current;
                if (modified && current && typeof current === "object") {
                    // `modified` is excluded from the diff, so mirroring the
                    // server stamp never re-triggers a save.
                    omexDataRef.current = { ...(current as Doc), modified } as OmexData;
                    setOmexDataState((prev) =>
                        prev && typeof prev === "object"
                            ? ({ ...(prev as Doc), modified } as OmexData)
                            : prev,
                    );
                }
            }
            settle();
        };

        const onRejected = (
            seq: number,
            reason: string,
            detail: unknown,
            conflicts: string[],
            revision: number | null,
            raw: unknown,
        ) => {
            const inflight = inflightRef.current;
            if (!inflight || inflight.seq !== seq) return;
            clearAckTimer();
            rejectStreakRef.current += 1;
            if (raw != null) {
                // Base = what was sent, so the refused edit is dropped while
                // anything typed since is kept and goes out next.
                applyIncoming(raw, revision, inflight.sent);
            } else {
                savedDataRef.current = null;
                if (revision !== null) knownRevisionRef.current = revision;
            }
            if (reason === "conflict") {
                toast.warning(
                    conflicts.length > 0
                        ? `Not saved: a collaborator changed ${describeConflicts(conflicts)} first.`
                        : "Not saved: a collaborator changed the document first.",
                );
            } else if (reason === "invalid") {
                const text =
                    typeof detail === "string"
                        ? detail
                        : Array.isArray(detail)
                          ? detail.map((d) => (typeof d === "string" ? d : JSON.stringify(d))).join("; ")
                          : "the server refused it";
                toast.error(`Change rejected: ${text}`);
            }
            inflightRef.current = null;
            if (rejectStreakRef.current >= MAX_REJECT_STREAK) {
                toast.error("Saving keeps being refused. Reload the document to continue.");
                return;
            }
            schedule(0);
        };

        const onRestError = async (seq: number, error: unknown) => {
            const inflight = inflightRef.current;
            if (!inflight || inflight.seq !== seq) return;
            if (error instanceof EnzymeMLApiError && [404, 409, 422].includes(error.status)) {
                let raw: unknown = null;
                let revision: number | null = null;
                try {
                    const doc = await fetchDocument(inflight.fileId);
                    raw = doc.document;
                    revision = doc.revision;
                } catch {
                    /* no document yet: the next save replaces it whole */
                }
                const reason =
                    error.status === 409 ? "conflict" : error.status === 422 ? "invalid" : "not_found";
                onRejected(seq, reason, error.message, [], revision, raw);
                return;
            }
            console.error("Save failed:", error);
            inflightRef.current = null;
            toast.error("Failed to save changes. Retrying…");
            schedule(5_000);
        };

        const pump = () => {
            if (inflightRef.current || resyncingRef.current) return;
            const fileId = selectedOmexIdRef.current;
            if (!fileId || accessLevelRef.current !== "edit") return;
            const current = omexDataRef.current;
            if (current == null) return;
            const baseline = savedDataRef.current;
            const operations =
                baseline == null ? null : diffDocuments(baseline as Doc, current as Doc);
            if (operations !== null && operations.length === 0) return;

            const seq = ++clientSeqRef.current;
            const base = knownRevisionRef.current;
            const wire = operations && orderOperations(operations).map(toWireOperation);
            const socket = socketRef.current;
            const frame =
                socket?.readyState === WebSocket.OPEN
                    ? JSON.stringify(
                          wire
                              ? { type: "ops", client_seq: seq, base_revision: base, operations: wire }
                              : { type: "replace", client_seq: seq, base_revision: base, document: current },
                      )
                    : null;
            if (socket && frame !== null && frame.length <= MAX_FRAME_CHARS) {
                inflightRef.current = { seq, fileId, sent: current, base, transport: "ws" };
                socket.send(frame);
                ackTimerRef.current = setTimeout(() => onLost(seq), ACK_TIMEOUT_MS);
                return;
            }
            inflightRef.current = { seq, fileId, sent: current, base, transport: "rest" };
            const write = wire
                ? applyOperations(fileId, wire, { baseRevision: base })
                : replaceDocument(fileId, current, { baseRevision: base });
            write
                .then((response) => onAck(seq, response.revision, response.modified, null))
                .catch((error: unknown) => onRestError(seq, error));
        };

        return {
            schedule,
            onAck,
            onRejected,
            onLost,
            resync,
            /** A peer's (or a REST write's) broadcast. */
            onUpdate(raw: unknown, revision: number | null) {
                const known = knownRevisionRef.current;
                if (revision !== null && known !== null && revision <= known) return;
                applyIncoming(raw, revision, savedDataRef.current);
                if (!inflightRef.current) schedule(0);
            },
            /** The handshake's revision: a reconnect may have missed updates. */
            onAccess(revision: number | null) {
                const known = knownRevisionRef.current;
                const fileId = selectedOmexIdRef.current;
                if (revision === null) return;
                if (known === null) {
                    knownRevisionRef.current = revision;
                } else if (revision > known && fileId && !inflightRef.current) {
                    void resync(fileId).finally(() => schedule(0));
                }
            },
            /** Fold a polled server state in; true if the editor changed. */
            adoptPolled(raw: unknown, revision: number): boolean {
                const { changed } = applyIncoming(raw, revision, savedDataRef.current);
                schedule(0);
                return changed;
            },
            reset() {
                clearAckTimer();
                inflightRef.current = null;
                resyncingRef.current = false;
                rejectStreakRef.current = 0;
            },
        };
        // Reads only refs, stable setters and the validation scheduler, which
        // is itself built once — so this is too.
    }, [validation]);
    // Mount-once cleanup: only fires when the provider itself unmounts (i.e.
    // navigating away from the canvas), not on the connectAttempt/socket
    // churn that happens internally during reconnects — otherwise it would
    // dismiss the "Reconnecting…" toast the instant a reconnect attempt begins.
    useEffect(() => {
        return () => {
            toast.dismiss(WS_STATUS_TOAST_ID);
        };
    }, []);

    const closeSocketConnection = useCallback(
        (resetConnectionHistory = false) => {
            clearReconnectTimer();
            intentionalCloseRef.current = true;
            hasActiveSocketRef.current = false;
            if (resetConnectionHistory) {
                hadConnectionRef.current = false;
                // Full teardown (leaving the file/session), not an in-place
                // reconnect — don't leave a stale status toast behind.
                toast.dismiss(WS_STATUS_TOAST_ID);
            }
            const current = socketRef.current;
            if (current && current.readyState === WebSocket.OPEN) {
                current.close();
            }
            setSocket(null);
            setIsConnected(false);
            setAccessLevel(null);
            setPeerCount(0);
            setSocketArmed(false);
        },
        [clearReconnectTimer],
    );

    const clearDataState = useCallback(() => {
        suspendedSessionRef.current = null;
        if (saveTimerRef.current !== null) {
            clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
        }
        closeSocketConnection(true);
        sync.reset();
        validation.reset();
        setLoadOrCreateOmex(false);
        setSelectedOmexId(null);
        setOmexDataState(EMPTY_OMEX);
        savedDataRef.current = null;
    }, [closeSocketConnection, setLoadOrCreateOmex, setSelectedOmexId, sync, validation]);

    useEffect(() => {
        bridge.registerDataBridge({ clearData: clearDataState });
        return () => {
            bridge.registerDataBridge({ clearData: () => {} });
        };
    }, [bridge, clearDataState]);

    const suspendOmexSession = useCallback(
        (workspaceId: string) => {
            const currentOmexId = selectedOmexIdRef.current;
            if (currentOmexId && workspaceId) {
                suspendedSessionRef.current = { omexId: currentOmexId, workspaceId };
            }
            if (saveTimerRef.current !== null) {
                clearTimeout(saveTimerRef.current);
                saveTimerRef.current = null;
            }
            closeSocketConnection(true);
            sync.reset();
            validation.reset();
            setLoadOrCreateOmex(false);
            setSelectedOmexId(null);
            setOmexDataState(EMPTY_OMEX);
            savedDataRef.current = null;
        },
        [closeSocketConnection, setLoadOrCreateOmex, setSelectedOmexId, sync, validation],
    );

    useEffect(() => {
        if (
            selectedOmexId != null &&
            loadorcreateOmex &&
            socketArmed &&
            !hasActiveSocketRef.current
        ) {
            const protocol = window.location.protocol === "https:" ? "wss" : "ws";
            const newSocket = new WebSocket(
                `${protocol}://${window.location.host}/api/group-edit/${selectedOmexId}/ws`,
            );
            hasActiveSocketRef.current = true;
            // Set synchronously (not via the socket-state mirror effect, which
            // only lands after a render commit) so the staleness guards below
            // are already authoritative by the time any event on an abandoned
            // socket can fire. This matters on mount in particular: StrictMode
            // double-invokes this effect (run → cleanup → run again), so the
            // very first connect always creates a throwaway socket A before
            // the real socket B. A's close is async — without this guard, A's
            // onclose fires after B has taken over and stomps `socket`/
            // `hasActiveSocketRef`/the reconnect toast state with a stale
            // "disconnect" that never really applied to the live connection.
            socketRef.current = newSocket;
            // `closeSocketConnection` (called by selectOmex/refreshSocket/etc.
            // before this effect runs) unconditionally marks the *previous*
            // socket's close as intentional, expecting that socket's own
            // onclose to flip this back to false once it fires. But the
            // identity guards below make an abandoned socket's onclose a
            // total no-op — including the line that resets this flag — so
            // without resetting it here, it stays stuck `true` forever and
            // every future real disconnect on THIS socket gets silently
            // misclassified as intentional (no toast, no reconnect timer).
            // Safe to reset unconditionally: the old socket's onclose already
            // exits before ever reading this flag, so it can't produce a
            // spurious disconnect toast as a side effect of this reset.
            intentionalCloseRef.current = false;

            newSocket.onopen = () => {
                if (socketRef.current !== newSocket) return;
                if (hadConnectionRef.current) {
                    // sonner merges { ...existingToast, ...newArgs } when
                    // updating by id, so the warning toast's
                    // `duration: Infinity` silently carries over unless we
                    // override it explicitly here — otherwise this toast
                    // would never auto-dismiss.
                    toast.success("Live sync reconnected.", {
                        id: WS_STATUS_TOAST_ID,
                        duration: 4000,
                    });
                }
                hadConnectionRef.current = true;
                reconnectAttemptsRef.current = 0;
                setIsConnected(true);
            };

            const applyFrame = (data: Record<string, unknown>) => {
                const loguser = data["user"] as string;
                const stat = data["status"] as string;
                const revision = typeof data["revision"] === "number" ? data["revision"] : null;

                if (stat === "access") {
                    setAccessLevel(data["access"] as "edit" | "view");
                    accessLevelRef.current = data["access"] as "edit" | "view";
                    sync.onAccess(revision);
                    const total = (data["viewer_count"] as number | undefined) ?? 1;
                    setPeerCount(Math.max(0, total - 1));
                    return;
                }
                // Answers to this tab's own writes.
                if (stat === "ack" && revision !== null) {
                    void sync.onAck(
                        data["client_seq"] as number,
                        revision,
                        data["modified"] as string | null | undefined,
                        parseFrameDocument(data["data"]),
                    );
                    return;
                }
                if (stat === "rejected") {
                    sync.onRejected(
                        data["client_seq"] as number,
                        String(data["reason"] ?? "invalid"),
                        data["detail"],
                        Array.isArray(data["conflicts"]) ? (data["conflicts"] as string[]) : [],
                        revision,
                        parseFrameDocument(data["data"]),
                    );
                    return;
                }
                // Someone else's change — another person, this person's other
                // tab, or a REST write (undo, a kinetic fit). The server never
                // echoes a tab's own socket writes back; a REST write by this
                // tab is skipped by revision, as its response already counted.
                if (stat === "update") {
                    sync.onUpdate(parseFrameDocument(data["data"]), revision);
                    return;
                }
                if (stat === "error") {
                    toast.error((data["message"] as string | undefined) ?? "Data sync error.");
                    const inflight = inflightRef.current;
                    if (inflight?.transport === "ws") sync.onLost(inflight.seq);
                    return;
                }

                if (loguser !== user?.id) {
                    const viewerCount = data["viewer_count"] as number | null | undefined;
                    if (stat === "success") {
                        toast.info(data["message"] as string);
                    }
                    if (stat === "up") {
                        if (!seenUsersRef.current.includes(loguser)) {
                            seenUsersRef.current = [...seenUsersRef.current, loguser];
                        }
                        toast.info(data["message"] as string);
                        if (viewerCount != null) {
                            setPeerCount(Math.max(0, viewerCount - 1));
                        }
                    }
                    if (stat === "down") {
                        seenUsersRef.current = seenUsersRef.current.filter(
                            (u) => u !== loguser,
                        );
                        toast.info(data["message"] as string);
                        if (viewerCount != null) {
                            setPeerCount(Math.max(0, viewerCount - 1));
                        }
                    }
                }
            };

            newSocket.onmessage = (event) => {
                if (socketRef.current !== newSocket) return;
                try {
                    applyFrame(JSON.parse(event.data));
                } catch (error) {
                    // One bad frame must not take the handler down with it;
                    // the revision poll reconciles whatever it carried.
                    console.error("Live sync: could not apply frame", error);
                }
            };

            newSocket.onerror = (error) => {
                if (socketRef.current !== newSocket) return;
                console.error("WebSocket error:", error);
            };

            newSocket.onclose = (event) => {
                if (socketRef.current !== newSocket) return;
                console.info(
                    `WebSocket closed: code=${event.code}, reason=${event.reason || "(none)"}`,
                );
                setIsConnected(false);
                setSocket(null);
                hasActiveSocketRef.current = false;
                // A write sent on this socket may or may not have landed.
                const inflight = inflightRef.current;
                if (inflight?.transport === "ws") sync.onLost(inflight.seq);

                if (!intentionalCloseRef.current) {
                    // Exponential backoff from one second: a blip (a worker
                    // recycle, a flaky link) is back within a second or two
                    // instead of a flat five, and a real outage does not
                    // hammer the server.
                    const delay = Math.min(
                        RECONNECT_BASE_MS * 2 ** reconnectAttemptsRef.current,
                        RECONNECT_MAX_MS,
                    );
                    reconnectAttemptsRef.current += 1;
                    // No `duration` — stays on screen for the entire wait so
                    // it can't disappear before the reconnect attempt fires.
                    toast.warning(
                        `Live sync disconnected. Reconnecting in ${Math.round(delay / 1000)}s…`,
                        { id: WS_STATUS_TOAST_ID, duration: Infinity },
                    );
                    reconnectTimerRef.current = setTimeout(() => {
                        reconnectTimerRef.current = null;
                        toast.loading("Reconnecting…", { id: WS_STATUS_TOAST_ID });
                        setConnectAttempt((n) => n + 1);
                    }, delay);
                }
                intentionalCloseRef.current = false;
            };

            setSocket(newSocket);

            return () => {
                clearReconnectTimer();
                hasActiveSocketRef.current = false;
                // Only treat this as an intentional abandonment (and force
                // the close) if the socket isn't already CLOSED. A
                // `connectAttempt` bump re-runs this effect *after* a real
                // disconnect's own onclose has already fired and already
                // reset intentionalCloseRef — if we unconditionally set it
                // true here too, we'd poison the *next* socket's close-intent
                // detection before it even opens, silently swallowing every
                // disconnect after the first. Genuinely abandoning a live/
                // in-flight socket (switching files, unmounting) still hits
                // this branch since it's OPEN or CONNECTING at that point.
                if (newSocket.readyState !== WebSocket.CLOSED) {
                    intentionalCloseRef.current = true;
                    newSocket.close();
                }
            };
        }
    }, [
        selectedOmexId,
        loadorcreateOmex,
        socketArmed,
        connectAttempt,
        user?.id,
        clearReconnectTimer,
        sync,
    ]);

    const refreshSocket = useCallback(async () => {
        if (!selectedOmexId) return;
        bridge.setIsLoading(true);
        closeSocketConnection();
        sync.reset();
        // Loading state only — the success toast is fired by the socket's
        // own `onopen` handler once the connection is actually
        // re-established, not here, since this promise only covers the HTTP
        // refetch and resolves well before the socket reopens.
        toast.loading("Reconnecting…", { id: WS_STATUS_TOAST_ID });
        try {
            const raw = await fetchOmexData(selectedOmexId);
            knownRevisionRef.current = await fetchRevision(selectedOmexId)
                .then((r) => r.revision)
                .catch(() => null);
            const { data, version } = prepareLoadedOmexData(raw);
            bridge.setSourceVersion(version);
            setOmexDataState(data as OmexData);
            omexDataRef.current = data as OmexData;
            savedDataRef.current = data as OmexData;
            validation.load(data, version);
            localStorage.setItem("selected_omex", selectedOmexId);
            // Flipping socketArmed false → true (closeSocketConnection set it
            // false above) is what re-arms the connect effect's guard for
            // this same selectedOmexId.
            setSocketArmed(true);
            setLoadOrCreateOmex(true);
        } catch (error) {
            console.error("Error refreshing file:", error);
            toast.error("Failed to refresh file.", {
                id: WS_STATUS_TOAST_ID,
                duration: 4000,
            });
        } finally {
            bridge.setIsLoading(false);
        }
    }, [
        selectedOmexId,
        closeSocketConnection,
        bridge,
        setLoadOrCreateOmex,
        sync,
        validation,
    ]);

    const createNewOmex = useCallback(
        async (omexName: string, workspaceId: string) => {
            bridge.setIsLoading(true);
            closeSocketConnection(true);
            sync.reset();
            // The new file's revision arrives with the socket handshake.
            knownRevisionRef.current = null;
            try {
                const response = await apiFetch(
                    `/api/files/omex/create?file_name=${encodeURIComponent(omexName)}&workspace_id=${encodeURIComponent(workspaceId)}`,
                    { method: "POST", mode: "cors", credentials: "same-origin" },
                );
                if (!response.ok) {
                    const errorText = await response.text();
                    throw new Error(
                        `HTTP error! Status: ${response.status} - ${errorText}`,
                    );
                }
                const data = await response.json();
                const skeleton: OmexData = {
                    name: omexName,
                    version: "2.0",
                    creators: [],
                    vessels: [],
                    proteins: [],
                    complexes: [],
                    small_molecules: [],
                    reactions: [],
                    measurements: [],
                    equations: [],
                    parameters: [],
                    references: [],
                };
                setOmexDataState(skeleton);
                validation.load(skeleton, "v2");
                // This skeleton is built locally and is not guaranteed to match
                // the document the server just created, so it is not a safe
                // diff baseline — force the first save to send everything.
                savedDataRef.current = null;
                localStorage.setItem("selected_omex", data.new_id);
                setSelectedOmexId(data.new_id);
                bridge.setSourceVersion("v2");
                setSocketArmed(true);
                setLoadOrCreateOmex(true);
                await fetchWorkspaces();
                toast.success(`"${omexName}" created.`);
            } catch (error) {
                console.error("Error creating OMEX:", error);
                toast.error("Failed to create file.");
                throw error;
            } finally {
                bridge.setIsLoading(false);
            }
        },
        [
            fetchWorkspaces,
            closeSocketConnection,
            bridge,
            setSelectedOmexId,
            setLoadOrCreateOmex,
            apiFetch,
            sync,
            validation,
        ],
    );

    const selectOmex = useCallback(
        async (omexId: string) => {
            if (selectOmexRef.current === omexId) return;
            selectOmexRef.current = omexId;
            try {
                bridge.setIsLoading(true);
                setSelectedOmexId(omexId);
                closeSocketConnection(true);
                sync.reset();
                // The previous document's warnings must not sit over this one
                // while it loads, or stay if it fails to.
                validation.reset();

                const raw = await fetchOmexData(omexId);
                // Seed the revision the poll compares against, so a broadcast
                // lost before the first tick is still caught. A file that has
                // never been written reports revision 0, so the first write by
                // anyone (revision 1+) is picked up; a 404 (older server) is
                // treated the same. Only a network failure leaves it null,
                // which the poll then records silently on its first tick.
                const revision = await fetchRevision(omexId)
                    .then((r) => r.revision)
                    .catch((e: unknown) =>
                        e instanceof EnzymeMLApiError && e.status === 404 ? 0 : null,
                    );
                // Another file was picked meanwhile; this one must not land on it.
                if (selectOmexRef.current !== omexId) return;
                knownRevisionRef.current = revision;
                const { data, version } = prepareLoadedOmexData(raw);
                bridge.setSourceVersion(version);
                setOmexDataState(data as OmexData);
                omexDataRef.current = data as OmexData;
                savedDataRef.current = data as OmexData;
                validation.load(data, version);
                localStorage.setItem("selected_omex", omexId);
                setSelectedOmexId(omexId);
                setSocketArmed(true);
                setLoadOrCreateOmex(true);
            } catch (error) {
                if (selectOmexRef.current !== omexId) return;
                console.error("Error selecting OMEX:", error);
                toast.error("Failed to load file.");
                throw error;
            } finally {
                if (selectOmexRef.current === omexId) {
                    selectOmexRef.current = null;
                    bridge.setIsLoading(false);
                }
            }
        },
        [
            closeSocketConnection,
            bridge,
            setSelectedOmexId,
            setLoadOrCreateOmex,
            sync,
            validation,
        ],
    );

    const resumeOmexSession = useCallback(
        async (workspaceId: string) => {
            const suspended = suspendedSessionRef.current;
            if (suspended && suspended.workspaceId === workspaceId) {
                suspendedSessionRef.current = null;
                try {
                    await selectOmex(suspended.omexId);
                } catch {
                    /* file may have been deleted */
                }
            }
        },
        [selectOmex],
    );

    const resetOmex = useCallback(async (omexId: string) => {
        try {
            const raw = await fetchResetOmexData(omexId);
            const { data, version } = prepareLoadedOmexData(raw);
            bridge.setSourceVersion(version);
            setOmexDataState(data as OmexData);
            savedDataRef.current = data as OmexData;
            validation.load(data, version);
            toast.success("OMEX data has been reset!");
        } catch (error) {
            toast.error("Failed to reset OMEX data.");
            console.error("Error resetting OMEX:", error);
        }
    }, [bridge, validation]);

    const handleSync = useCallback(
        (dataOrUpdater: OmexDataUpdater) => {
            setOmexDataState(dataOrUpdater);
            if (accessLevel !== "edit") return;
            const resolved =
                typeof dataOrUpdater === "function"
                    ? dataOrUpdater(omexDataRef.current)
                    : dataOrUpdater;
            if (resolved == null) return;

            // Keep the ref in sync immediately (not just via the post-render
            // effect) so back-to-back synchronous setOmexData calls in the
            // same event handler — e.g. onCreateParameters followed by
            // onEditEquation when saving an equation — each build on the
            // other's result instead of both resolving against the same
            // pre-batch snapshot and clobbering each other's outbound save.
            omexDataRef.current = resolved;

            validation.schedule(resolved, sourceVersionRef.current);

            // One write path whoever else is connected: granular operations,
            // over the socket when it is open, REST batch otherwise.
            const live = socketRef.current?.readyState === WebSocket.OPEN;
            sync.schedule(live ? WS_SAVE_DEBOUNCE_MS : REST_SAVE_DEBOUNCE_MS);
        },
        [sync, accessLevel, validation],
    );

    const clearValidationWarnings = useCallback(() => setValidationWarnings([]), []);

    const adoptRestoredDocument = useCallback((document: unknown, revision?: number) => {
        // The server is already holding this exact state, so this must not go
        // through handleSync — doing so would schedule a redundant write and
        // diff it against a baseline the restore has just invalidated.
        //
        // A debounced save still holding the pre-restore document would fire
        // after this and quietly re-apply what was just undone; drop it.
        if (saveTimerRef.current !== null) {
            clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
        }
        if (typeof revision === "number") knownRevisionRef.current = revision;
        const { data, version } = prepareLoadedOmexData(document);
        bridge.setSourceVersion(version);
        setOmexDataState(data as OmexData);
        omexDataRef.current = data as OmexData;
        savedDataRef.current = data as OmexData;
        validation.load(data, version);
    }, [bridge, validation]);

    // Revision poll: a cheap probe of the server's revision for the open
    // document. If it is ahead of what this client has seen and no local save
    // is pending or in flight, adopt the server's copy. This is the safety net
    // under the WebSocket path: a broadcast can be lost (socket reconnecting,
    // a worker outside the backplane) and the user must still converge.
    useEffect(() => {
        if (!selectedOmexId) {
            knownRevisionRef.current = null;
            return;
        }
        let cancelled = false;
        const tick = async () => {
            if (cancelled || document.hidden) return;
            const fileId = selectedOmexIdRef.current;
            if (!fileId || inflightRef.current || resyncingRef.current) return;
            try {
                const { revision } = await fetchRevision(fileId);
                if (cancelled || fileId !== selectedOmexIdRef.current) return;
                const known = knownRevisionRef.current;
                if (known === null) {
                    knownRevisionRef.current = revision;
                    return;
                }
                if (revision > known) {
                    // A second check after the probe: a save may have started meanwhile.
                    if (inflightRef.current || resyncingRef.current) return;
                    const doc = await fetchDocument(fileId);
                    if (cancelled || fileId !== selectedOmexIdRef.current) return;
                    if (inflightRef.current || resyncingRef.current) return;
                    const current = knownRevisionRef.current;
                    if (current !== null && doc.revision <= current) return;
                    // Merged, not adopted: local edits not yet sent survive.
                    if (sync.adoptPolled(doc.document, doc.revision)) {
                        toast.info("Document updated by a collaborator.", { duration: 3000 });
                    }
                }
            } catch {
                /* offline or not an EnzymeML file yet; try again next tick */
            }
        };
        const timer = window.setInterval(tick, REVISION_POLL_MS);
        // A hidden tab skips its ticks; catch up the moment it is back.
        const onVisible = () => {
            if (!document.hidden) void tick();
        };
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            cancelled = true;
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [selectedOmexId, sync]);

    const waitForPendingSave = useCallback(async (timeoutMs = 10_000): Promise<boolean> => {
        const deadline = Date.now() + timeoutMs;
        while (
            inflightRef.current !== null ||
            resyncingRef.current ||
            saveTimerRef.current !== null
        ) {
            if (Date.now() >= deadline) return false;
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return true;
    }, []);

    const dataValue = useMemo<OmexDataContextType>(
        () => ({
            omexData,
            setOmexData: handleSync,
            selectOmex,
            resetOmex,
            isConnected,
            socketArmed,
            accessLevel,
            peerCount,
            refreshSocket,
            createNewOmex,
            suspendOmexSession,
            resumeOmexSession,
            validationWarnings,
            clearValidationWarnings,
            adoptRestoredDocument,
            waitForPendingSave,
        }),
        [
            omexData,
            handleSync,
            selectOmex,
            resetOmex,
            isConnected,
            socketArmed,
            accessLevel,
            peerCount,
            refreshSocket,
            createNewOmex,
            suspendOmexSession,
            resumeOmexSession,
            validationWarnings,
            clearValidationWarnings,
            adoptRestoredDocument,
            waitForPendingSave,
        ],
    );

    const combinedValue = useMemo<OmexContextType>(
        () => ({ ...shell, ...dataValue }),
        [shell, dataValue],
    );

    return (
        <OmexDataContext.Provider value={dataValue}>
            <OmexContext.Provider value={combinedValue}>{children}</OmexContext.Provider>
        </OmexDataContext.Provider>
    );
};

/** @deprecated Use OmexShellProvider — kept as alias for existing imports. */
const OmexProvider = OmexShellProvider;

export default OmexProvider;

import {
    useCallback,
    useEffect,
    useId,
    useMemo,
    useRef,
    useSyncExternalStore,
} from "react";
import { AppState, type AppStateStatus } from "react-native";

import { BACKEND_URL } from "./backend";
import {
    addSample,
    clockOffsetSample,
    medianOffset,
    parseServerMessage,
    reconnectDelayMs,
    socketUrl,
    topicKey,
    type RealtimeEvent,
    type RealtimeTopic,
} from "./realtime-protocol";
import { getAccessToken } from "./supabase";

export type { RealtimeEvent, RealtimeTopic };

type Listener = (event: RealtimeEvent) => void;

/** Keepalive, and a fresh clock offset sample each time. */
const PING_INTERVAL_MS = 25_000;

/**
 * The app's one realtime socket (`GET /realtime/ws` on the backend). Push
 * only: it says a topic changed and at what version, and subscribers refetch
 * through their normal SWR reads. Mutations stay on HTTP.
 *
 * It opens while anything is subscribed and the app is in the foreground,
 * closes in the background unless something holds it open there (a live
 * session or a shared song playing on this phone, which iOS keeps running for
 * its audio), and
 * reconnects with backoff. After any reconnect
 * every subscriber gets a `resync` event, since changes made while it was
 * down were never pushed.
 *
 * Not SWR: it is a subscription to a changing external store, which the
 * client conventions keep out of SWR. Read it through `useRealtimeTopic`.
 */
class RealtimeClient {
    private socket: WebSocket | null = null;
    private ready = false;
    private listeners = new Map<
        string,
        { topic: RealtimeTopic; set: Set<Listener> }
    >();
    private attempt = 0;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private pingTimer: ReturnType<typeof setInterval> | null = null;
    private pings = new Map<number, number>();
    private nextPingId = 1;
    private offsets: number[] = [];
    private foreground = AppState.currentState === "active";
    /** Holders that keep the socket open in the background. */
    private backgroundHolds = 0;
    /** Bumped on reset, so a socket from a signed out account cannot linger. */
    private generation = 0;
    /** Told whenever the socket connects or disconnects. */
    private connectionListeners = new Set<(connected: boolean) => void>();

    constructor() {
        AppState.addEventListener("change", (state: AppStateStatus) => {
            const foreground = state === "active";
            if (foreground === this.foreground) return;
            this.foreground = foreground;
            if (this.awake) this.connectIfNeeded();
            else this.close();
        });
    }

    /** Foreground, or held open in the background. */
    private get awake() {
        return this.foreground || this.backgroundHolds > 0;
    }

    /** Keeps the socket open in the background until the returned release. */
    holdInBackground(): () => void {
        this.backgroundHolds += 1;
        this.connectIfNeeded();
        let released = false;
        return () => {
            if (released) return;
            released = true;
            this.backgroundHolds -= 1;
            if (!this.awake) this.close();
        };
    }

    /** The server's clock, in ms, from the median of recent pings. */
    serverNow(): number {
        return Date.now() + medianOffset(this.offsets);
    }

    /** Whether a socket is up and authenticated right now. */
    isConnected(): boolean {
        return this.ready;
    }

    /** Subscribes to connect/disconnect. Returns the unsubscribe. */
    onConnectionChange(listener: (connected: boolean) => void): () => void {
        this.connectionListeners.add(listener);
        return () => {
            this.connectionListeners.delete(listener);
        };
    }

    /** Sets the connected flag and tells subscribers when it changed. */
    private setReady(ready: boolean) {
        if (this.ready === ready) return;
        this.ready = ready;
        for (const listener of this.connectionListeners) listener(ready);
    }

    subscribe(topic: RealtimeTopic, listener: Listener): () => void {
        const key = topicKey(topic);
        let entry = this.listeners.get(key);
        if (!entry) {
            entry = { topic, set: new Set() };
            this.listeners.set(key, entry);
            this.send({ type: "subscribe", topic });
        }
        entry.set.add(listener);
        this.connectIfNeeded();

        return () => {
            const current = this.listeners.get(key);
            if (!current) return;
            current.set.delete(listener);
            if (current.set.size > 0) return;
            this.listeners.delete(key);
            this.send({ type: "unsubscribe", topic });
            if (this.listeners.size === 0) this.close();
        };
    }

    /** Drops the socket. The next subscriber opens a new one with a fresh token. */
    reset() {
        this.generation += 1;
        this.close();
    }

    private send(message: unknown) {
        if (this.socket && this.ready)
            this.socket.send(JSON.stringify(message));
    }

    private connectIfNeeded() {
        if (this.socket || this.reconnectTimer) return;
        if (!this.awake || this.listeners.size === 0) return;
        void this.connect();
    }

    private async connect() {
        const generation = this.generation;
        const token = await getAccessToken();
        if (!token || generation !== this.generation) return;
        if (this.socket || !this.awake || this.listeners.size === 0) return;

        const socket = new WebSocket(socketUrl(BACKEND_URL));
        this.socket = socket;
        this.ready = false;

        socket.onopen = () => {
            socket.send(JSON.stringify({ type: "auth", token }));
        };
        socket.onmessage = (frame) => {
            if (socket !== this.socket) return;
            const message = parseServerMessage(String(frame.data));
            if (message) this.handle(message);
        };
        socket.onclose = () => {
            if (socket !== this.socket) return;
            this.socket = null;
            this.setReady(false);
            this.stopPinging();
            this.scheduleReconnect();
        };
        socket.onerror = () => {
            // onclose follows and handles it
        };
    }

    private handle(
        message: NonNullable<ReturnType<typeof parseServerMessage>>,
    ) {
        switch (message.type) {
            case "ready": {
                this.setReady(true);
                const reconnected = this.attempt > 0;
                this.attempt = 0;
                for (const { topic } of this.listeners.values()) {
                    this.send({ type: "subscribe", topic });
                }
                this.startPinging();
                if (reconnected) this.resyncAll();
                break;
            }
            case "event":
                this.emit(message.topic, message);
                break;
            case "lagged":
                this.emit(message.topic, {
                    topic: message.topic,
                    version: 0,
                    kind: "resync",
                });
                break;
            case "pong": {
                const sentAt =
                    message.id === null
                        ? undefined
                        : this.pings.get(message.id);
                if (sentAt === undefined || message.id === null) break;
                this.pings.delete(message.id);
                this.offsets = addSample(
                    this.offsets,
                    clockOffsetSample(
                        sentAt,
                        Date.now(),
                        message.server_time_ms,
                    ),
                );
                break;
            }
            case "error":
                console.warn("Realtime:", message.message);
                break;
            default:
                break;
        }
    }

    private emit(topic: RealtimeTopic, event: RealtimeEvent) {
        const entry = this.listeners.get(topicKey(topic));
        if (!entry) return;
        for (const listener of entry.set) listener(event);
    }

    private resyncAll() {
        for (const { topic } of this.listeners.values()) {
            this.emit(topic, { topic, version: 0, kind: "resync" });
        }
    }

    private startPinging() {
        this.stopPinging();
        const ping = () => {
            const id = this.nextPingId++;
            this.pings.set(id, Date.now());
            this.send({ type: "ping", id });
        };
        ping();
        this.pingTimer = setInterval(ping, PING_INTERVAL_MS);
    }

    private stopPinging() {
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = null;
        this.pings.clear();
    }

    private scheduleReconnect() {
        if (!this.awake || this.listeners.size === 0) return;
        const delay = reconnectDelayMs(this.attempt);
        this.attempt += 1;
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connectIfNeeded();
        }, delay);
    }

    private close() {
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        this.stopPinging();
        const socket = this.socket;
        this.socket = null;
        this.setReady(false);
        // a planned close is not a drop, so the next connect is not a reconnect.
        // subscribers still resync then, since the foreground is new data
        this.attempt = this.listeners.size > 0 ? 1 : 0;
        socket?.close();
    }
}

const client = new RealtimeClient();

/** The server's clock in ms. Falls back to the local one before any ping. */
export function serverNow(): number {
    return client.serverNow();
}

/**
 * Keeps the socket open while the app is in the background, as long as
 * `enabled`. For something that must still hear changes there, like a live
 * session playing on this phone. iOS only keeps the app running while audio
 * plays, so a paused phone still goes quiet.
 */
export function useRealtimeInBackground(enabled: boolean) {
    useEffect(() => {
        if (!enabled) return;
        return client.holdInBackground();
    }, [enabled]);
}

/** Whether the realtime socket is up right now. Not reactive; see `useRealtimeConnected`. */
export function isRealtimeConnected(): boolean {
    return client.isConnected();
}

/** Drops the socket, for an account change. */
export function resetRealtime() {
    client.reset();
}

/**
 * Whether the realtime socket is connected right now, as reactive state. A read
 * that polls as a fallback subscribes to this so it can stop polling while the
 * socket is up and lean on pushed events instead.
 */
export function useRealtimeConnected(): boolean {
    return useSyncExternalStore(
        (onChange) => client.onConnectionChange(onChange),
        () => client.isConnected(),
    );
}

/** Handlers mounted per shared subscription, keyed by group and topic. */
const sharedTopics = new Map<
    string,
    { handlers: Set<{ current: Listener }>; unsubscribe: () => void }
>();

/** Adds `handler` to the shared subscription for `group` and `topic`. */
function joinSharedTopic(
    group: string,
    topic: RealtimeTopic,
    handler: { current: Listener },
): { leave: () => void; fresh: boolean } {
    const key = `${group}|${topicKey(topic)}`;
    let entry = sharedTopics.get(key);
    const fresh = !entry;
    if (!entry) {
        const handlers = new Set<{ current: Listener }>();
        entry = {
            handlers,
            unsubscribe: client.subscribe(topic, (event) =>
                handlers.values().next().value?.current(event),
            ),
        };
        sharedTopics.set(key, entry);
    }
    const shared = entry;
    shared.handlers.add(handler);
    const leave = () => {
        shared.handlers.delete(handler);
        if (shared.handlers.size > 0) return;
        shared.unsubscribe();
        sharedTopics.delete(key);
    };
    return { leave, fresh };
}

/**
 * Calls `onEvent` for every change to `topic` while mounted. A null topic
 * subscribes to nothing. `onEvent` can change between renders without
 * resubscribing.
 */
export function useRealtimeTopic(
    topic: RealtimeTopic | null,
    onEvent: (event: RealtimeEvent) => void,
) {
    useSharedRealtimeTopic(useId(), topic, onEvent);
}

/** Subscribes to several topics at once, like every friend on a list. */
export function useRealtimeTopics(
    topics: readonly RealtimeTopic[],
    onEvent: (event: RealtimeEvent) => void,
) {
    useSharedRealtimeTopics(useId(), topics, onEvent);
}

/**
 * `useRealtimeTopic` for a hook mounted in many places at once, like a read
 * every screen shows. Every mount with the same `group` and `topic` shares one
 * subscription, and each event runs one handler, the earliest still mounted, so
 * one event is one refetch however many components read it. `group` names what
 * the handler does, usually the read's cache key. Handlers in one group must do
 * the same thing.
 *
 * `onFresh` runs when this mount starts the subscription, since nothing was
 * listening before and changes may have been missed. A read that skips
 * refetching on mount refetches its cached value there.
 */
export function useSharedRealtimeTopic(
    group: string,
    topic: RealtimeTopic | null,
    onEvent: (event: RealtimeEvent) => void,
    onFresh?: () => void,
) {
    const topics = useMemo(() => (topic ? [topic] : []), [topic]);
    useSharedRealtimeTopics(group, topics, onEvent, onFresh);
}

/** `useRealtimeTopics`, shared across mounts the way `useSharedRealtimeTopic` is. */
export function useSharedRealtimeTopics(
    group: string,
    topics: readonly RealtimeTopic[],
    onEvent: (event: RealtimeEvent) => void,
    onFresh?: () => void,
) {
    const onEventRef = useRef(onEvent);
    const onFreshRef = useRef(onFresh);
    useEffect(() => {
        onEventRef.current = onEvent;
        onFreshRef.current = onFresh;
    });
    const keys = topics.map(topicKey).sort().join(",");

    useEffect(() => {
        const joined = topics.map((topic) =>
            joinSharedTopic(group, topic, onEventRef),
        );
        if (joined.some((join) => join.fresh)) onFreshRef.current?.();
        return () => {
            for (const { leave } of joined) leave();
        };
        // keys covers the topics' contents
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [group, keys]);
}

/** How long a batched refetch waits for more events before it runs. */
const REFETCH_BATCH_MS = 500;

/**
 * A stable trigger that runs `refetch` once, `REFETCH_BATCH_MS` after the
 * first call, however many calls come in meanwhile. For a read many topics
 * refetch, so a burst of events (every friend resyncing at once) is one fetch.
 */
export function useBatchedRefetch(refetch: () => unknown): () => void {
    const refetchRef = useRef(refetch);
    useEffect(() => {
        refetchRef.current = refetch;
    });
    // not cleared on unmount: a shared subscription may have handed this
    // mount the event for every reader of the key, and the refetch is global
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    return useCallback(() => {
        if (timer.current) return;
        timer.current = setTimeout(() => {
            timer.current = null;
            void refetchRef.current();
        }, REFETCH_BATCH_MS);
    }, []);
}

import { MusicKit } from "@apple-musickit";
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import type { ReactNode } from "react";

import { useToast } from "@/components/custom/toast";

import { useAccount } from "./account";
import { invalidateAPIData } from "./api-actions";
import { ACTIVITY_TAG_READS } from "./routes/activity-tag-reads";
import { useAppleMusic } from "./apple-music-auth";
import {
    createInitializedSongsStore,
    createLibraryCopyStore,
    openInitializedSongsDb,
    setSavedSongsAccount,
} from "./initialized-songs-db";
import { shouldAutoSync } from "./last-synced";
import {
    loadLastFailedSyncAt,
    loadLastSyncedAt,
    loadLibraryCopyAt,
    saveLastFailedSyncAt,
    saveLastSyncedAt,
    saveLibraryCopyAt,
} from "./last-synced-store";
import { refreshSavedLibrary } from "./musickit-hooks";
import { readAppleMusic } from "./apple-music-read";
import { useEditUserSongs } from "./routes/songs";
import { LOG_TAG, syncLibrary } from "./song-init-job";
import { logHandledError } from "./log";
import { useMusicAccess } from "./use-music-access";

const SYNC_LABEL = "Syncing with Apple Music";
const SYNC_FAILURE = "Could not sync with Apple Music";
const SYNC_PARTIAL = "Part of the library could not be read";

type AppleMusicSyncValue = {
    /**
     * Runs a sync now, or joins the one already running, however recently the
     * last one finished. Afterwards the library lists that are open reload in
     * place (`refreshLibrary`). Resolves when it is done; failures land in
     * `error` rather than throwing.
     */
    syncNow: () => Promise<void>;
    isSyncing: boolean;
    /** Epoch milliseconds of this device's last complete sync, or null. */
    lastSyncedAt: number | null;
    /**
     * Why the last run failed or missed part of the library, cleared when the
     * next one starts.
     */
    error: string | null;
    /** False without an account, a connected session, or MusicKit. */
    canSync: boolean;
};

const AppleMusicSyncContext = createContext<AppleMusicSyncValue | null>(null);

export function useAppleMusicSync() {
    const value = useContext(AppleMusicSyncContext);
    if (!value) {
        throw new Error("useAppleMusicSync requires SongInitProvider.");
    }
    return value;
}

/** One run in flight. `cancel` stops it before its next request. */
type SyncRun = {
    /** The account and Apple Music session it syncs for. */
    owner: string;
    cancelled: boolean;
    done: Promise<void>;
    cancel: () => void;
};

/**
 * Keeps the backend's copy of the user's library in step with Apple Music.
 * Considers running on its own once per account and Apple Music session, and
 * does unless this device finished one within the last 6 hours, or one failed
 * within the last 15 minutes (`last-synced.ts::shouldAutoSync`). Every sync
 * reads the whole library from Apple, and Apple rate limits the developer
 * token all of Cadenza shares, so opening the app again should not walk it
 * again. A session the user just signed into always syncs, since it may be a
 * different Apple account. `useAppleMusicSync().syncNow` runs the same job by
 * hand, whenever the last one was.
 *
 * Only one run is ever in flight: a manual sync during an automatic one joins
 * it. Each run shows one task while it works. The work is a walk of Apple
 * Music plus a `PATCH /songs` per batch of changes; `song-init-job.ts` has the
 * shape of the run and `initialized-songs-db.ts` the local record it diffs
 * against.
 *
 * Default tags are not its job any more. The backend generates them the first
 * time something reads them.
 *
 * It is mounted at the root, under the account and Apple Music providers the
 * job needs and under `ToastProvider`.
 */
export function SongInitProvider({ children }: { children: ReactNode }) {
    const { account } = useAccount();
    const { sessionRevision, sessionOrigin, refreshLibrary } = useAppleMusic();
    const { editUserSongs } = useEditUserSongs();
    const { startTask, endTaskSuccess, endTaskFail } = useToast();
    const accountId = account?.id;

    const [isSyncing, setIsSyncing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // keyed by account so a switch never shows the last account's stamps
    const [stamps, setStamps] = useState<{
        accountId: string;
        syncedAt: number | null;
        failedAt: number | null;
        /** The last complete sync that also saved the library on the device. */
        copyAt: number | null;
    } | null>(null);
    const accountStamps =
        stamps && stamps.accountId === accountId ? stamps : null;
    const stampsLoaded = accountStamps !== null;
    const lastSyncedAt = accountStamps?.syncedAt ?? null;
    const lastFailedAt = accountStamps?.failedAt ?? null;
    const libraryCopyAt = accountStamps?.copyAt ?? null;
    const currentRun = useRef<SyncRun | null>(null);
    // the account and session the automatic sync last decided for, so it
    // decides once per session rather than on every render that changes
    // startRun
    const autoDecidedFor = useRef<string | null>(null);

    const syncAllowed = useMusicAccess().can("sync");
    const canSync = Boolean(accountId && syncAllowed && MusicKit.isAvailable());
    const owner = `${accountId}:${sessionRevision}`;

    // lookups by id save the songs Apple returns for this account
    useEffect(() => {
        setSavedSongsAccount(accountId ?? null);
    }, [accountId]);

    useEffect(() => {
        if (!accountId) return;
        let live = true;
        void (async () => {
            const [syncedAt, failedAt, copyAt] = await Promise.all([
                loadLastSyncedAt(accountId),
                loadLastFailedSyncAt(accountId),
                loadLibraryCopyAt(accountId),
            ]);
            if (live) setStamps({ accountId, syncedAt, failedAt, copyAt });
        })();
        return () => {
            live = false;
        };
    }, [accountId]);

    // a run for another account or session, or one that lost Apple Music,
    // must not keep writing. what it already sent stays sent
    const stopStaleRun = useCallback(() => {
        const running = currentRun.current;
        if (!running || (running.owner === owner && canSync)) return;
        running.cancel();
        currentRun.current = null;
        setIsSyncing(false);
    }, [owner, canSync]);

    // Not SWR on purpose: this is a one-off background job that reads only to
    // decide what to write. Nothing it finds is rendered from here.
    const startRun = useCallback((): SyncRun | null => {
        stopStaleRun();
        const running = currentRun.current;
        if (running) return running;
        if (!accountId || !canSync) return null;

        let taskId: number | null = startTask(SYNC_LABEL);
        const endTask = (failure?: string) => {
            if (taskId === null) return;
            if (failure === undefined) endTaskSuccess(taskId);
            else endTaskFail(taskId, failure);
            taskId = null;
        };

        const run: SyncRun = {
            owner,
            cancelled: false,
            done: Promise.resolve(),
            // ends the task now rather than when the run next checks
            cancel: () => {
                run.cancelled = true;
                endTask("Library sync stopped");
            },
        };
        currentRun.current = run;
        // a failed or partial run holds the next automatic one back a while,
        // so a sync that keeps failing does not run on every open
        const recordFailure = () => {
            const failedAt = Date.now();
            setStamps((current) =>
                current && current.accountId === accountId
                    ? { ...current, failedAt }
                    : current,
            );
            void saveLastFailedSyncAt(accountId, failedAt);
        };
        run.done = (async () => {
            setIsSyncing(true);
            setError(null);
            try {
                const db = await openInitializedSongsDb();
                // the file is per device and the library is per account, so
                // the store is bound to the account this run is for
                const store = createInitializedSongsStore(db, accountId);
                const result = await syncLibrary({
                    // the walk also saves each song on the device, which is
                    // what screens read the library from
                    libraryCopy: createLibraryCopyStore(db, accountId),
                    // a background walk sits out a rate limit pause and
                    // carries on, rather than failing and walking again later
                    getLibrarySongs: (options) =>
                        readAppleMusic(
                            () => MusicKit.getLibrarySongs(options),
                            {
                                whenPaused: "wait",
                                isCancelled: () => run.cancelled,
                            },
                        ),
                    store,
                    editUserSongs: (payload) => editUserSongs(payload),
                    now: () => Date.now(),
                    isCancelled: () => run.cancelled,
                });
                if (run.cancelled) return;

                // even a partial walk saved what it read
                void refreshSavedLibrary(accountId);

                // what a query matches follows the library, and so does In My
                // Library, so anything open is stale. once per run, not once
                // per batch
                if (result.added > 0 || result.removed > 0) {
                    invalidateAPIData([
                        { path: "/queries/results" },
                        ...ACTIVITY_TAG_READS,
                    ]);
                }
                // a walk that missed a source did not see the whole library,
                // so it keeps the old stamp and says so
                if (!result.complete) {
                    recordFailure();
                    setError(SYNC_PARTIAL);
                    endTask(SYNC_PARTIAL);
                    return;
                }
                const finishedAt = Date.now();
                setStamps((current) =>
                    current && current.accountId === accountId
                        ? {
                              ...current,
                              syncedAt: finishedAt,
                              copyAt: finishedAt,
                          }
                        : {
                              accountId,
                              syncedAt: finishedAt,
                              failedAt: null,
                              copyAt: finishedAt,
                          },
                );
                void saveLastSyncedAt(accountId, finishedAt);
                void saveLibraryCopyAt(accountId, finishedAt);
                endTask();
            } catch (runError) {
                logHandledError(`${LOG_TAG} the run failed`, runError);
                if (run.cancelled) return;
                recordFailure();
                setError(SYNC_FAILURE);
                endTask(SYNC_FAILURE);
            } finally {
                if (currentRun.current === run) {
                    currentRun.current = null;
                    setIsSyncing(false);
                }
            }
        })();

        return run;
    }, [
        accountId,
        canSync,
        owner,
        stopStaleRun,
        editUserSongs,
        startTask,
        endTaskSuccess,
        endTaskFail,
    ]);

    // decides once per account and session whether to sync on its own. a
    // run that no longer matches is stopped either way, so this effect needs
    // no cleanup of its own
    useEffect(() => {
        stopStaleRun();
        // the stamps load after the account does. deciding before they are
        // in would read "never synced" and walk the library every launch
        if (!canSync || !stampsLoaded) return;
        if (autoDecidedFor.current === owner) return;
        autoDecidedFor.current = owner;
        const run = shouldAutoSync({
            now: Date.now(),
            // the copy's stamp rather than the sync's: a device that synced
            // before the library was saved on it syncs once more to save it
            lastSyncedAt: libraryCopyAt,
            lastFailedAt,
            freshSignIn: sessionOrigin === "signed-in",
        });
        if (!run) {
            console.log(
                `${LOG_TAG} skipped the automatic sync: one ran recently`,
            );
            return;
        }
        startRun();
    }, [
        stopStaleRun,
        startRun,
        canSync,
        stampsLoaded,
        owner,
        libraryCopyAt,
        lastFailedAt,
        sessionOrigin,
    ]);

    useEffect(
        () => () => {
            currentRun.current?.cancel();
            currentRun.current = null;
        },
        [],
    );

    const syncNow = useCallback(async () => {
        const run = startRun();
        if (!run) return;
        await run.done;
        if (run.cancelled) return;
        // someone who added songs in the Music app and synced by hand expects
        // the Library tab to show them. this reloads the library lists that
        // are open, the pages they have loaded, and the saved library from
        // the device. not after the automatic sync: at launch nothing has
        // loaded yet
        refreshLibrary();
    }, [startRun, refreshLibrary]);

    const value = useMemo<AppleMusicSyncValue>(
        () => ({ syncNow, isSyncing, lastSyncedAt, error, canSync }),
        [syncNow, isSyncing, lastSyncedAt, error, canSync],
    );

    return (
        <AppleMusicSyncContext.Provider value={value}>
            {children}
        </AppleMusicSyncContext.Provider>
    );
}

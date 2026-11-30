import { useSyncExternalStore } from "react";

import {
    PlaybackQueueType,
    type MusicItem,
    type PlaybackSnapshot,
    type RepeatMode,
    type ShuffleMode,
} from "./AppleMusicKit.types";

/** Supported playback operations available to package consumers. */
export interface PlaybackApi {
    /** Returns whether the native Apple Music bridge is installed. */
    isAvailable(): boolean;
    /** React hook that subscribes to the latest shared playback state. */
    usePlaybackSnapshot(): PlaybackSnapshot;
    /** React hook that subscribes to whether audio is currently playing. */
    useIsPlaying(): boolean;
    /** Fetches and publishes the latest native playback state. */
    refreshPlaybackSnapshot(): Promise<PlaybackSnapshot>;
    /**
     * Builds the native player before the first play needs it. Android only,
     * and only once the tokens are set; elsewhere it does nothing.
     */
    preparePlayer(): Promise<void>;
    /** Loads a single Apple Music item and starts playing it. */
    playTrack(track: MusicItem, type?: PlaybackQueueType): Promise<void>;
    /** Replaces the native queue with the specified Apple Music item. */
    setPlaybackQueue(id: string, type: PlaybackQueueType): Promise<void>;
    /** Replaces the native queue with songs and starts at the requested index. */
    playSongQueue(
        tracks: readonly MusicItem[],
        startIndex?: number,
    ): Promise<void>;
    /** Appends songs to the native queue without interrupting playback. */
    appendSongQueue(tracks: readonly MusicItem[]): Promise<void>;
    /** Queues songs directly after the entry that is playing. */
    insertSongsNext(tracks: readonly MusicItem[]): Promise<void>;
    /** Moves one queued entry, addressed by its position in the whole queue. */
    moveQueueItem(fromIndex: number, toIndex: number): Promise<void>;
    /** Drops one queued entry, addressed by its position in the whole queue. */
    removeQueueItem(index: number): Promise<void>;
    /** Jumps to a queued entry, dropping everything skipped over to reach it. */
    playQueueItem(index: number): Promise<void>;
    /** Sets how the player picks the next entry. */
    setShuffleMode(mode: ShuffleMode): Promise<void>;
    /** Sets what the player repeats. */
    setRepeatMode(mode: RepeatMode): Promise<void>;
    /** Starts playback of the current queue entry. */
    play(): Promise<void>;
    /** Pauses playback of the current queue entry. */
    pause(): Promise<void>;
    /** Stops playback and empties the queue, so nothing is current. */
    stop(): Promise<void>;
    /** Toggles playback and returns the reconciled playing state. */
    togglePlayerState(): Promise<boolean>;
    /** Returns the current playing state without subscribing. */
    isPlaying(): boolean;
    /** Skips to the next native queue entry. */
    skipToNextEntry(): Promise<void>;
    /** Skips to the previous native queue entry. */
    skipToPreviousEntry(): Promise<void>;
    /** Restarts the current queue entry. */
    restartCurrentEntry(): Promise<void>;
    /** Seeks the current queue entry to a time in seconds. */
    seekToTime(time: number): Promise<void>;
}

/** Commands and React hooks for the shared native Apple Music player. */
export const Playback: PlaybackApi = {
    isAvailable: () => native !== null,
    usePlaybackSnapshot: () => playbackImplementation.usePlaybackSnapshot(),
    useIsPlaying: () => playbackImplementation.useIsPlaying(),
    refreshPlaybackSnapshot: (): Promise<PlaybackSnapshot> => {
        if (!playbackRefreshPromise) {
            playbackRefreshPromise = playbackImplementation
                .refreshPlaybackSnapshot()
                .finally(() => {
                    playbackRefreshPromise = null;
                });
        }
        return playbackRefreshPromise;
    },
    preparePlayer: async (): Promise<void> => {
        // x86 emulators can't load Apple's ARM-only player
        if (process.env.EXPO_PUBLIC_MUSICKIT_TARGET === "android_studio")
            return;
        // the native player, whichever engine is current
        await nativeEngine?.preparePlayer?.();
    },
    playTrack: (track, type) =>
        playbackImplementation.playTrack(
            track,
            type ?? track.playbackType ?? PlaybackQueueType.Song,
        ),
    setPlaybackQueue: (id, type) =>
        playbackImplementation.setPlaybackQueue(id, type),
    playSongQueue: (tracks, startIndex = 0) =>
        playbackImplementation.playSongQueue(tracks, startIndex),
    appendSongQueue: (tracks) => playbackImplementation.appendSongQueue(tracks),
    insertSongsNext: (tracks) => playbackImplementation.insertSongsNext(tracks),
    moveQueueItem: (fromIndex, toIndex) =>
        playbackImplementation.moveQueueItem(fromIndex, toIndex),
    removeQueueItem: (index) => playbackImplementation.removeQueueItem(index),
    playQueueItem: (index) => playbackImplementation.playQueueItem(index),
    setShuffleMode: (mode) => playbackImplementation.setShuffleMode(mode),
    setRepeatMode: (mode) => playbackImplementation.setRepeatMode(mode),
    play: () => playbackImplementation.play(),
    pause: () => playbackImplementation.pause(),
    stop: () => playbackImplementation.stop(),
    togglePlayerState: () => playbackImplementation.togglePlayerState(),
    isPlaying: () => playbackImplementation.isPlaying(),
    skipToNextEntry: () => playbackImplementation.skipToNextEntry(),
    skipToPreviousEntry: () => playbackImplementation.skipToPreviousEntry(),
    restartCurrentEntry: () => playbackImplementation.restartCurrentEntry(),
    seekToTime: (time) => playbackImplementation.seekToTime(time),
};

/** The native event sent when the player's state, buffering, or track changes. */
const PLAYBACK_STATE_EVENT = "onPlaybackStateChange";

/** @internal Supplies the native playback implementation. */
export function configurePlaybackNative(
    nativeModule: PlaybackNativeModule | null,
): void {
    nativeEngine = nativeModule;
    playbackImplementation.configureNative(nativeModule);
    // Android says when its player moves, and a snapshot read then clears the
    // loading spinner as the music starts rather than at the next poll. It
    // skips the shared in-flight read, which may have been taken before the
    // change; native answers reads in order, so this one lands last. iOS
    // sends nothing and keeps to the poll.
    nativeModule?.addListener?.(PLAYBACK_STATE_EVENT, () => {
        if (native !== nativeEngine) return;
        playbackImplementation
            .refreshPlaybackSnapshot()
            .catch((error: unknown) => {
                console.warn("Failed to refresh playback snapshot:", error);
            });
    });
}

/**
 * The player commands `Playback` sends: the native Apple Music player by
 * default, or a JS player with the same surface, like the preview player for
 * someone without a subscription.
 */
export type PlaybackEngine = PlaybackNativeModule;

/**
 * Routes every `Playback` command to `engine`, or back to native with null.
 * The old engine is stopped and emptied and the shared state cleared, so
 * nothing plays on from a player no command reaches any more, and nothing it
 * held comes back on a later swap.
 *
 * The stop waits behind commands already sent, so one still running for the
 * old engine, like a queue that starts playing, cannot sound after it.
 */
export function setPlaybackEngine(engine: PlaybackEngine | null): void {
    const next = engine ?? nativeEngine;
    if (next === native) return;
    const previous = native;
    playbackImplementation.configureNative(next);
    if (previous) {
        playbackImplementation
            .enqueuePlaybackCommand(() => previous.stop())
            .catch((error: unknown) => {
                console.warn(
                    "Failed to stop the previous playback engine:",
                    error,
                );
            });
    }
    playbackImplementation.updatePlaybackSnapshot(EMPTY_SNAPSHOT);
}

/** Nothing loaded and nothing playing. */
const EMPTY_SNAPSHOT: PlaybackSnapshot = {
    isPlaying: false,
    isLoading: false,
    progress: 0,
};

interface PlaybackExpectation {
    revision: number;
    previousSnapshot: PlaybackSnapshot;
}

export interface PlaybackNativeModule {
    /**
     * True when `setPlaybackQueue` and `setSongPlaybackQueue` start playing
     * on their own, so no `play` follows them. Android only.
     */
    readonly queueStartsPlayback?: boolean;
    /** Builds the player ahead of the first play. Android only. */
    preparePlayer?(): Promise<boolean>;
    /** Native events. Android sends `onPlaybackStateChange`; iOS sends none. */
    addListener?(
        eventName: "onPlaybackStateChange",
        listener: () => void,
    ): { remove(): void };
    play(): Promise<void>;
    pause(): Promise<void>;
    /** Stops and empties the queue, so the snapshot has no current track. */
    stop(): Promise<void>;
    togglePlayerState(): Promise<void>;
    getPlaybackSnapshot(): Promise<PlaybackSnapshot>;
    skipToNextEntry(): Promise<void>;
    skipToPreviousEntry(): Promise<void>;
    restartCurrentEntry(): Promise<void>;
    seekToTime(time: number): Promise<void>;
    setPlaybackQueue(id: string, type: string): Promise<void>;
    setSongPlaybackQueue(
        ids: readonly string[],
        types: readonly string[],
        startIndex: number,
    ): Promise<void>;
    appendSongPlaybackQueue(
        ids: readonly string[],
        types: readonly string[],
    ): Promise<void>;
    insertSongsNextInQueue(
        ids: readonly string[],
        types: readonly string[],
    ): Promise<void>;
    moveQueueItem(fromIndex: number, toIndex: number): Promise<void>;
    removeQueueItem(index: number): Promise<void>;
    playQueueItem(index: number): Promise<void>;
    setShuffleMode(mode: ShuffleMode): Promise<void>;
    setRepeatMode(mode: RepeatMode): Promise<void>;
}

type NativeSongQueueItem = { id: string; type: string };

let native: PlaybackNativeModule | null = null;
/** The native module, kept so `setPlaybackEngine(null)` can go back to it. */
let nativeEngine: PlaybackNativeModule | null = null;

const PLAYBACK_STATE_SETTLE_DELAY_MS = 400;
const PLAYBACK_LOAD_TIMEOUT_MS = 15_000;
let playbackSnapshot: PlaybackSnapshot = {
    isPlaying: false,
    isLoading: false,
    progress: 0,
};
let playbackStateRevision = 0;
let optimisticPlaybackUntil = 0;
let playbackLoadDeadline = 0;
let playbackCommandQueue = Promise.resolve();
/** Native commands sent and not yet finished. */
let pendingPlaybackCommands = 0;
/** Past this a pending command is treated as hung, so polling resumes. */
let pendingPlaybackDeadline = 0;
let playbackRefreshPromise: Promise<PlaybackSnapshot> | null = null;
const listeners = new Set<() => void>();

interface PlaybackImplementationApi {
    /** @internal Supplies the native playback implementation. */
    configureNative(nativeModule: PlaybackNativeModule | null): void;
    /** @internal Returns the current in-memory playback snapshot. */
    getPlaybackSnapshot(): PlaybackSnapshot;
    /** @internal Subscribes to changes in the shared playback snapshot. */
    subscribeToPlaybackSnapshot(listener: () => void): () => void;
    /** @internal Publishes a new shared playback snapshot. */
    updatePlaybackSnapshot(nextSnapshot: PlaybackSnapshot): void;
    /** @internal Returns the revision of the latest playback command. */
    getPlaybackStateRevision(): number;
    /** @internal Returns when optimistic playback state may be reconciled. */
    getOptimisticPlaybackUntil(): number;
    /** @internal Whether a native command is still running, so native state is stale. */
    isPlaybackCommandInFlight(): boolean;
    /** @internal Publishes an optimistic playing state and returns its revision. */
    setOptimisticPlaybackState(nextState: boolean): number;
    /** @internal Starts a playback command revision. */
    beginPlaybackCommand(): number;
    /** @internal Publishes an optimistic track load and returns its rollback token. */
    beginExpectedTrack(track: MusicItem): PlaybackExpectation;
    /** @internal Rolls back a matching optimistic track load. */
    cancelExpectedTrack(
        trackId: string,
        expectation: PlaybackExpectation,
    ): PlaybackSnapshot;
    /** @internal Merges native state with optimistic track metadata. */
    resolvePlaybackSnapshot(nextSnapshot: PlaybackSnapshot): PlaybackSnapshot;
    /** @internal Clears the deadline for an expected track load. */
    clearPlaybackLoadDeadline(): void;
    /** Returns shared playback state and re-renders when it changes. */
    usePlaybackSnapshot(): PlaybackSnapshot;
    /** Returns whether the shared Apple Music player is currently playing. */
    useIsPlaying(): boolean;
    /** @internal Serializes a native command after earlier playback commands. */
    enqueuePlaybackCommand(command: () => Promise<void>): Promise<void>;
    /** @internal Waits until the optimistic playback window has elapsed. */
    waitForPlaybackStateToSettle(): Promise<void>;
    /** Fetches and publishes the latest native playback state. */
    refreshPlaybackSnapshot(
        ignoreSettleDelay?: boolean,
        expectedRevision?: number,
    ): Promise<PlaybackSnapshot>;
    /** Reconciles optimistic state with native state after a command settles. */
    reconcilePlaybackSnapshot(
        commandRevision?: number,
    ): Promise<PlaybackSnapshot>;
    /** Optimistically displays a track and returns its rollback token. */
    expectCurrentTrack(track: MusicItem): PlaybackExpectation;
    /** Restores state when the matching optimistic track load fails. */
    cancelExpectedCurrentTrack(
        trackId: string,
        expectation: PlaybackExpectation,
    ): PlaybackSnapshot;
    /** Replaces the native queue with the specified Apple Music item. */
    setPlaybackQueue(id: string, type: PlaybackQueueType): Promise<void>;
    playSongQueue(
        tracks: readonly MusicItem[],
        startIndex: number,
    ): Promise<void>;
    appendSongQueue(tracks: readonly MusicItem[]): Promise<void>;
    insertSongsNext(tracks: readonly MusicItem[]): Promise<void>;
    moveQueueItem(fromIndex: number, toIndex: number): Promise<void>;
    removeQueueItem(index: number): Promise<void>;
    playQueueItem(index: number): Promise<void>;
    setShuffleMode(mode: ShuffleMode): Promise<void>;
    setRepeatMode(mode: RepeatMode): Promise<void>;
    /** Atomically loads and plays one Apple Music item. */
    playTrack(track: MusicItem, type: PlaybackQueueType): Promise<void>;
    /** Starts playback of the current queue entry. */
    play(): Promise<void>;
    /** Pauses playback of the current queue entry. */
    pause(): Promise<void>;
    /** Stops playback and empties the queue, so nothing is current. */
    stop(): Promise<void>;
    /** Toggles playback and returns the reconciled playing state. */
    togglePlayerState(): Promise<boolean>;
    /** Returns the current playing state without subscribing. */
    isPlaying(): boolean;
    /** Skips to the next native queue entry. */
    skipToNextEntry(): Promise<void>;
    /** Skips to the previous native queue entry. */
    skipToPreviousEntry(): Promise<void>;
    /** Restarts the current queue entry. */
    restartCurrentEntry(): Promise<void>;
    /** Seeks the current queue entry to a time in seconds. */
    seekToTime(time: number): Promise<void>;
}

const playbackImplementation: PlaybackImplementationApi = {
    /** @internal Supplies the native playback implementation. */
    configureNative(nativeModule: PlaybackNativeModule | null): void {
        native = nativeModule;
    },

    /** @internal Returns the current in-memory playback snapshot. */
    getPlaybackSnapshot(): PlaybackSnapshot {
        return playbackSnapshot;
    },

    /** @internal Subscribes to changes in the shared playback snapshot. */
    subscribeToPlaybackSnapshot(listener: () => void): () => void {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    },

    /** @internal Publishes a new shared playback snapshot. */
    updatePlaybackSnapshot(nextSnapshot: PlaybackSnapshot): void {
        playbackSnapshot = nextSnapshot;
        listeners.forEach((listener) => listener());
    },

    /** @internal Returns the revision of the latest playback command. */
    getPlaybackStateRevision(): number {
        return playbackStateRevision;
    },

    /** @internal Returns when optimistic playback state may be reconciled. */
    getOptimisticPlaybackUntil(): number {
        return optimisticPlaybackUntil;
    },

    /** @internal Whether a native command is still running, so native state is stale. */
    isPlaybackCommandInFlight(): boolean {
        return (
            pendingPlaybackCommands > 0 && Date.now() < pendingPlaybackDeadline
        );
    },

    /** @internal Publishes an optimistic playing state and returns its revision. */
    setOptimisticPlaybackState(nextState: boolean): number {
        playbackStateRevision += 1;
        optimisticPlaybackUntil = Date.now() + PLAYBACK_STATE_SETTLE_DELAY_MS;
        playbackImplementation.updatePlaybackSnapshot({
            ...playbackSnapshot,
            isPlaying: nextState,
        });
        return playbackStateRevision;
    },

    /** @internal Starts a playback command revision. */
    beginPlaybackCommand(): number {
        playbackStateRevision += 1;
        optimisticPlaybackUntil = Date.now() + PLAYBACK_STATE_SETTLE_DELAY_MS;
        return playbackStateRevision;
    },

    /** @internal Publishes an optimistic track load and returns its rollback token. */
    beginExpectedTrack(track: MusicItem): PlaybackExpectation {
        const previousSnapshot = playbackSnapshot;
        playbackStateRevision += 1;
        playbackLoadDeadline = Date.now() + PLAYBACK_LOAD_TIMEOUT_MS;
        optimisticPlaybackUntil = Date.now() + PLAYBACK_STATE_SETTLE_DELAY_MS;
        playbackImplementation.updatePlaybackSnapshot({
            ...playbackSnapshot,
            isPlaying: false,
            isLoading: true,
            currentTrack: track,
            duration: track.songDuration,
            progress: 0,
        });
        return { revision: playbackStateRevision, previousSnapshot };
    },

    /** @internal Rolls back a matching optimistic track load. */
    cancelExpectedTrack(
        trackId: string,
        expectation: PlaybackExpectation,
    ): PlaybackSnapshot {
        if (
            expectation.revision !== playbackStateRevision ||
            playbackSnapshot.currentTrack?.id !== trackId
        ) {
            return playbackSnapshot;
        }

        playbackStateRevision += 1;
        playbackLoadDeadline = 0;
        optimisticPlaybackUntil = 0;
        playbackImplementation.updatePlaybackSnapshot(
            expectation.previousSnapshot,
        );
        return playbackSnapshot;
    },

    /** @internal Merges authoritative native state with optimistic track metadata. */
    resolvePlaybackSnapshot(nextSnapshot: PlaybackSnapshot): PlaybackSnapshot {
        const nativeTrack = nextSnapshot.currentTrack;
        const previousTrack = playbackSnapshot.currentTrack;
        const isSameTrack =
            previousTrack &&
            nativeTrack &&
            musicItemsReferToSameResource(previousTrack, nativeTrack);
        const currentTrack = !nativeTrack
            ? previousTrack
            : isSameTrack
              ? {
                    ...previousTrack,
                    ...nativeTrack,
                    id: previousTrack.id,
                    source: previousTrack.source,
                    libraryId: previousTrack.libraryId ?? nativeTrack.libraryId,
                    catalogId: previousTrack.catalogId ?? nativeTrack.catalogId,
                    playbackId:
                        previousTrack.playbackId ?? nativeTrack.playbackId,
                    artworkUrl:
                        previousTrack.artworkUrl || nativeTrack.artworkUrl,
                    artworkUrlLarge:
                        previousTrack.artworkUrlLarge ||
                        nativeTrack.artworkUrlLarge,
                }
              : nativeTrack;
        const resolvedSnapshot: PlaybackSnapshot = {
            ...nextSnapshot,
            // A module that cannot report a mode reports nothing rather than a
            // wrong value, so keep what we last set instead of clearing it.
            shuffleMode:
                nextSnapshot.shuffleMode ?? playbackSnapshot.shuffleMode,
            repeatMode: nextSnapshot.repeatMode ?? playbackSnapshot.repeatMode,
            isLoading:
                nextSnapshot.isLoading ||
                (playbackSnapshot.isLoading &&
                    !nextSnapshot.isPlaying &&
                    Date.now() < playbackLoadDeadline),
            currentTrack,
            duration:
                nextSnapshot.duration ??
                nextSnapshot.currentTrack?.songDuration ??
                previousTrack?.songDuration,
        };
        if (resolvedSnapshot.isPlaying || !resolvedSnapshot.isLoading) {
            playbackLoadDeadline = 0;
        }
        return resolvedSnapshot;
    },

    /** @internal Clears the deadline for an expected track load. */
    clearPlaybackLoadDeadline(): void {
        playbackLoadDeadline = 0;
    },

    /** Returns the latest shared native playback state and re-renders on changes. */
    usePlaybackSnapshot(): PlaybackSnapshot {
        return useSyncExternalStore(
            playbackImplementation.subscribeToPlaybackSnapshot,
            playbackImplementation.getPlaybackSnapshot,
            playbackImplementation.getPlaybackSnapshot,
        );
    },

    /** Returns whether the shared Apple Music player is currently playing. */
    useIsPlaying(): boolean {
        return playbackImplementation.usePlaybackSnapshot().isPlaying;
    },

    /** @internal Serializes a native playback command after earlier commands. */
    enqueuePlaybackCommand(command: () => Promise<void>): Promise<void> {
        // x86 emulators can't load Apple's ARM-only player; skip it, keep the UI.
        if (process.env.EXPO_PUBLIC_MUSICKIT_TARGET === "android_studio")
            return Promise.resolve();
        pendingPlaybackCommands += 1;
        pendingPlaybackDeadline = Date.now() + PLAYBACK_LOAD_TIMEOUT_MS;
        const result = playbackCommandQueue.then(command, command);
        playbackCommandQueue = result.catch(() => undefined);
        // native reports the old state until the command returns, and a resume
        // can take longer than the settle delay. so the settle window starts
        // when the command finishes, not when it was sent, or a poll in between
        // flips play back to pause and then to play again
        return result.finally(() => {
            pendingPlaybackCommands -= 1;
            optimisticPlaybackUntil = Math.max(
                optimisticPlaybackUntil,
                Date.now() + PLAYBACK_STATE_SETTLE_DELAY_MS,
            );
        });
    },

    /** @internal Waits until the optimistic playback window has elapsed. */
    waitForPlaybackStateToSettle(): Promise<void> {
        const remainingDelay = Math.max(
            0,
            playbackImplementation.getOptimisticPlaybackUntil() - Date.now(),
        );
        return new Promise<void>((resolve) =>
            setTimeout(resolve, remainingDelay),
        );
    },

    /** Fetches and publishes the native player state unless a newer command supersedes it. */
    refreshPlaybackSnapshot: async (
        ignoreSettleDelay = false,
        expectedRevision?: number,
    ): Promise<PlaybackSnapshot> => {
        if (!native) return playbackImplementation.getPlaybackSnapshot();
        if (
            expectedRevision !== undefined &&
            expectedRevision !==
                playbackImplementation.getPlaybackStateRevision()
        ) {
            return playbackImplementation.getPlaybackSnapshot();
        }
        if (
            !ignoreSettleDelay &&
            (playbackImplementation.isPlaybackCommandInFlight() ||
                Date.now() <
                    playbackImplementation.getOptimisticPlaybackUntil())
        ) {
            return playbackImplementation.getPlaybackSnapshot();
        }

        const requestRevision =
            playbackImplementation.getPlaybackStateRevision();
        const nextSnapshot = await native.getPlaybackSnapshot();
        if (
            requestRevision !==
                playbackImplementation.getPlaybackStateRevision() ||
            (expectedRevision !== undefined &&
                expectedRevision !==
                    playbackImplementation.getPlaybackStateRevision())
        ) {
            return playbackImplementation.getPlaybackSnapshot();
        }

        const resolvedSnapshot =
            playbackImplementation.resolvePlaybackSnapshot(nextSnapshot);
        playbackImplementation.updatePlaybackSnapshot(resolvedSnapshot);
        return resolvedSnapshot;
    },

    /** Waits for an optimistic command to settle, then refreshes authoritative playback state. */
    reconcilePlaybackSnapshot: async (
        commandRevision = playbackImplementation.getPlaybackStateRevision(),
    ): Promise<PlaybackSnapshot> => {
        await playbackImplementation.waitForPlaybackStateToSettle();
        if (
            commandRevision !==
            playbackImplementation.getPlaybackStateRevision()
        ) {
            return playbackImplementation.getPlaybackSnapshot();
        }
        return playbackImplementation.refreshPlaybackSnapshot(
            true,
            commandRevision,
        );
    },

    /** Optimistically displays a track as loading and returns a token for possible rollback. */
    expectCurrentTrack: (track: MusicItem): PlaybackExpectation =>
        playbackImplementation.beginExpectedTrack(track),

    /** Restores the prior snapshot when the matching optimistic track load fails. */
    cancelExpectedCurrentTrack: (
        trackId: string,
        expectation: PlaybackExpectation,
    ): PlaybackSnapshot =>
        playbackImplementation.cancelExpectedTrack(trackId, expectation),

    /** Replaces the native playback queue with the specified Apple Music item. */
    setPlaybackQueue: async (
        id: string,
        type: PlaybackQueueType,
    ): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        const normalizedId = requirePlaybackIdentifier(id);
        const commandRevision = playbackImplementation.beginPlaybackCommand();
        await playbackImplementation.enqueuePlaybackCommand(() =>
            nativeModule.setPlaybackQueue(normalizedId, type),
        );
        await playbackImplementation.reconcilePlaybackSnapshot(commandRevision);
    },

    playSongQueue: async (
        tracks: readonly MusicItem[],
        startIndex: number,
    ): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        const playableTracks = tracks.filter((track) =>
            Boolean(track.playbackId ?? track.id),
        );
        const items = normalizeSongQueueItems(playableTracks);
        if (items.length === 0) return;
        // `startIndex` addresses the caller's list. Resolve the track it means
        // first, then find where that track ended up once unplayable entries
        // were dropped, otherwise the wrong song starts.
        const requestedTrack =
            tracks[Math.max(0, Math.min(startIndex, tracks.length - 1))];
        const requestedId =
            requestedTrack && (requestedTrack.playbackId ?? requestedTrack.id);
        const foundIndex = items.findIndex((item) => item.id === requestedId);
        const boundedIndex = foundIndex >= 0 ? foundIndex : 0;
        const expectedTrack = playableTracks[boundedIndex];
        const expectation =
            playbackImplementation.beginExpectedTrack(expectedTrack);

        try {
            await playbackImplementation.enqueuePlaybackCommand(async () => {
                await nativeModule.setSongPlaybackQueue(
                    items.map(({ id }) => id),
                    items.map(({ type }) => type),
                    boundedIndex,
                );
                if (!nativeModule.queueStartsPlayback)
                    await nativeModule.play();
            });
            await playbackImplementation.reconcilePlaybackSnapshot(
                expectation.revision,
            );
        } catch (error) {
            playbackImplementation.cancelExpectedCurrentTrack(
                expectedTrack.id,
                expectation,
            );
            throw error;
        }
    },

    appendSongQueue: async (tracks: readonly MusicItem[]): Promise<void> => {
        const items = normalizeSongQueueItems(tracks);
        if (items.length === 0) return;
        await playbackImplementation.enqueuePlaybackCommand(() =>
            requirePlaybackNative().appendSongPlaybackQueue(
                items.map(({ id }) => id),
                items.map(({ type }) => type),
            ),
        );
    },

    insertSongsNext: async (tracks: readonly MusicItem[]): Promise<void> => {
        const items = normalizeSongQueueItems(tracks);
        if (items.length === 0) return;
        await playbackImplementation.enqueuePlaybackCommand(() =>
            requirePlaybackNative().insertSongsNextInQueue(
                items.map(({ id }) => id),
                items.map(({ type }) => type),
            ),
        );
    },

    /**
     * Reordering leaves the playing entry alone, so there is nothing to
     * reconcile afterwards. The same is true of a removal that is not the
     * current entry, which is the only removal the queue UI offers.
     */
    moveQueueItem: async (
        fromIndex: number,
        toIndex: number,
    ): Promise<void> => {
        if (fromIndex === toIndex) return;
        const nativeModule = requirePlaybackNative();
        await playbackImplementation.enqueuePlaybackCommand(() =>
            nativeModule.moveQueueItem(fromIndex, toIndex),
        );
    },

    removeQueueItem: async (index: number): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        await playbackImplementation.enqueuePlaybackCommand(() =>
            nativeModule.removeQueueItem(index),
        );
    },

    /** Changes the playing entry, so the snapshot has to catch up. */
    playQueueItem: async (index: number): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        const commandRevision = playbackImplementation.beginPlaybackCommand();
        await playbackImplementation.enqueuePlaybackCommand(() =>
            nativeModule.playQueueItem(index),
        );
        await playbackImplementation.reconcilePlaybackSnapshot(commandRevision);
    },

    setShuffleMode: async (mode: ShuffleMode): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        // Play and Shuffle set the mode before every queue, mostly to what it
        // already is. the snapshot holds what the player last reported, or
        // what was last set, so an unchanged mode skips the native round trip
        if (playbackImplementation.getPlaybackSnapshot().shuffleMode === mode)
            return;
        playbackImplementation.updatePlaybackSnapshot({
            ...playbackImplementation.getPlaybackSnapshot(),
            shuffleMode: mode,
        });
        await playbackImplementation.enqueuePlaybackCommand(() =>
            nativeModule.setShuffleMode(mode),
        );
    },

    setRepeatMode: async (mode: RepeatMode): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        playbackImplementation.updatePlaybackSnapshot({
            ...playbackImplementation.getPlaybackSnapshot(),
            repeatMode: mode,
        });
        await playbackImplementation.enqueuePlaybackCommand(() =>
            nativeModule.setRepeatMode(mode),
        );
    },

    /** Atomically loads and plays one Apple Music item. */
    playTrack: async (
        track: MusicItem,
        type: PlaybackQueueType,
    ): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        const playbackId = requirePlaybackIdentifier(
            track.playbackId ?? track.id,
        );

        const expectation = playbackImplementation.beginExpectedTrack(track);
        playbackImplementation.updatePlaybackSnapshot({
            ...playbackImplementation.getPlaybackSnapshot(),
            isPlaying: true,
        });

        try {
            await playbackImplementation.enqueuePlaybackCommand(async () => {
                await nativeModule.setPlaybackQueue(playbackId, type);
                if (!nativeModule.queueStartsPlayback)
                    await nativeModule.play();
            });
            await playbackImplementation.reconcilePlaybackSnapshot(
                expectation.revision,
            );
        } catch (error) {
            playbackImplementation.cancelExpectedCurrentTrack(
                track.id,
                expectation,
            );
            throw error;
        }
    },

    /** Starts playback of the current native queue entry. */
    play: async (): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        const commandRevision =
            playbackImplementation.setOptimisticPlaybackState(true);
        try {
            await playbackImplementation.enqueuePlaybackCommand(() =>
                nativeModule.play(),
            );
        } catch (error) {
            playbackImplementation.clearPlaybackLoadDeadline();
            playbackImplementation.updatePlaybackSnapshot({
                ...playbackImplementation.getPlaybackSnapshot(),
                isPlaying: false,
                isLoading: false,
            });
            throw error;
        } finally {
            await playbackImplementation.reconcilePlaybackSnapshot(
                commandRevision,
            );
        }
    },

    /** Pauses playback of the current native queue entry. */
    pause: async (): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        playbackImplementation.clearPlaybackLoadDeadline();
        const commandRevision =
            playbackImplementation.setOptimisticPlaybackState(false);
        playbackImplementation.updatePlaybackSnapshot({
            ...playbackImplementation.getPlaybackSnapshot(),
            isLoading: false,
        });
        try {
            await playbackImplementation.enqueuePlaybackCommand(() =>
                nativeModule.pause(),
            );
        } finally {
            await playbackImplementation.reconcilePlaybackSnapshot(
                commandRevision,
            );
        }
    },

    /** Stops the player and empties its queue. */
    stop: async (): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        playbackImplementation.clearPlaybackLoadDeadline();
        playbackImplementation.beginPlaybackCommand();
        playbackImplementation.updatePlaybackSnapshot(EMPTY_SNAPSHOT);
        await playbackImplementation.enqueuePlaybackCommand(() =>
            nativeModule.stop(),
        );
    },

    /** Toggles the current entry and resolves with its reconciled playing state. */
    togglePlayerState: async (): Promise<boolean> => {
        const nativeModule = requirePlaybackNative();
        playbackImplementation.clearPlaybackLoadDeadline();
        const commandRevision =
            playbackImplementation.setOptimisticPlaybackState(
                !playbackImplementation.getPlaybackSnapshot().isPlaying,
            );
        playbackImplementation.updatePlaybackSnapshot({
            ...playbackImplementation.getPlaybackSnapshot(),
            isLoading: false,
        });
        try {
            await playbackImplementation.enqueuePlaybackCommand(() =>
                nativeModule.togglePlayerState(),
            );
        } catch (error) {
            await playbackImplementation.reconcilePlaybackSnapshot(
                commandRevision,
            );
            throw error;
        }
        return (
            await playbackImplementation.reconcilePlaybackSnapshot(
                commandRevision,
            )
        ).isPlaying;
    },

    /** Returns the most recently published playback state without subscribing. */
    isPlaying: (): boolean =>
        playbackImplementation.getPlaybackSnapshot().isPlaying,

    /** Skips to the next entry in the native playback queue. */
    skipToNextEntry: async (): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        const commandRevision = playbackImplementation.beginPlaybackCommand();
        await playbackImplementation.enqueuePlaybackCommand(() =>
            nativeModule.skipToNextEntry(),
        );
        await playbackImplementation.reconcilePlaybackSnapshot(commandRevision);
    },

    /** Skips to the previous entry in the native playback queue. */
    skipToPreviousEntry: async (): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        const commandRevision = playbackImplementation.beginPlaybackCommand();
        await playbackImplementation.enqueuePlaybackCommand(() =>
            nativeModule.skipToPreviousEntry(),
        );
        await playbackImplementation.reconcilePlaybackSnapshot(commandRevision);
    },

    /** Restarts the current queue entry from the beginning. */
    restartCurrentEntry: async (): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        const commandRevision = playbackImplementation.beginPlaybackCommand();
        playbackImplementation.updatePlaybackSnapshot({
            ...playbackImplementation.getPlaybackSnapshot(),
            progress: 0,
        });
        await playbackImplementation.enqueuePlaybackCommand(() =>
            nativeModule.restartCurrentEntry(),
        );
        await playbackImplementation.reconcilePlaybackSnapshot(commandRevision);
    },

    /** Seeks the current queue entry to a time in seconds. */
    seekToTime: async (time: number): Promise<void> => {
        const nativeModule = requirePlaybackNative();
        if (!Number.isFinite(time)) {
            throw new Error("Apple Music seek time must be a finite number.");
        }
        const boundedTime = Math.max(0, time);
        const commandRevision = playbackImplementation.beginPlaybackCommand();
        playbackImplementation.updatePlaybackSnapshot({
            ...playbackImplementation.getPlaybackSnapshot(),
            progress: boundedTime,
        });
        await playbackImplementation.enqueuePlaybackCommand(() =>
            nativeModule.seekToTime(boundedTime),
        );
        await playbackImplementation.reconcilePlaybackSnapshot(commandRevision);
    },
};

function normalizeSongQueueItems(
    tracks: readonly MusicItem[],
): NativeSongQueueItem[] {
    return tracks.flatMap((track) => {
        const id = track.playbackId ?? track.id;
        if (!id) return [];
        return [{ id, type: track.playbackType ?? PlaybackQueueType.Song }];
    });
}

function requirePlaybackNative(): PlaybackNativeModule {
    if (!native) {
        throw new Error(
            "Apple Music playback requires a native development build; it is unavailable in Expo Go and on web.",
        );
    }
    return native;
}

/**
 * Android reports a blank id for a library song with no catalog equivalent, so
 * a snapshot can carry no usable identifier at all. Treat that as "same track"
 * rather than as a different one, otherwise the optimistic metadata we already
 * hold gets thrown away on the next poll.
 */
function musicItemsReferToSameResource(left: MusicItem, right: MusicItem) {
    const leftIds = identifiersOf(left);
    const rightIds = identifiersOf(right);
    if (rightIds.length === 0 || leftIds.length === 0) return true;
    return rightIds.some((id) => leftIds.includes(id));
}

function identifiersOf(item: MusicItem): string[] {
    return [item.id, item.playbackId, item.catalogId, item.libraryId].filter(
        (id): id is string => typeof id === "string" && id.trim() !== "",
    );
}

function requirePlaybackIdentifier(id: string): string {
    const normalized = id.trim();
    if (!normalized)
        throw new Error("Apple Music playback ID cannot be empty.");
    return normalized;
}

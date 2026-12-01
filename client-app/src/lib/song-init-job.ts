/** Prefix on every line the job logs, so one run is greppable out of the console. */
export const LOG_TAG = "[library-sync]";

/** MusicKit returns at most 100 library items a page. */
export const SONG_INIT_PAGE_SIZE = 100;

/**
 * Songs per `PATCH /songs`. The backend counts `add` and `remove` together
 * against one 200 song cap, so a batch holds at most this many of both.
 */
export const SONG_SYNC_BATCH_SIZE = 200;

/** The parts of a MusicKit `MusicItem` the job reads. */
export type SongInitItem = {
    id: string;
    catalogId?: string;
};

/**
 * The id a library song is synced, tagged, and saved under: its catalog id
 * when it has one, else its library id.
 */
export function librarySongId(song: SongInitItem): string {
    return song.catalogId ?? song.id;
}

/** One page of a paged MusicKit read. `LibraryResult` fits it. */
export type SongInitPage<T extends SongInitItem = SongInitItem> = {
    items: T[];
    hasNextPage: boolean;
    nextOffset?: number;
};

type PageOptions = { limit: number; offset: number };

/** The `PATCH /songs` body. Both lists are optional to the backend. */
export type EditUserSongsPayload = {
    add: string[];
    remove: string[];
};

/**
 * The device's record of what the backend's `user_songs` holds, for one
 * account. `initialized-songs-db.ts` backs it with SQLite; the tests use a
 * plain map.
 */
export type InitializedSongsStore = {
    /**
     * Moves the stamp on every one of `songIds` the store already holds up to
     * `timestamp`, and returns the ids it does not hold. Those are the songs
     * the backend has never been told about.
     */
    markSeen: (songIds: string[], timestamp: number) => Promise<string[]>;
    /**
     * Ids still stamped older than `before`, meaning this run did not find them
     * in Apple Music. Only meaningful after a walk that read the whole library.
     */
    getStaleSongIds: (before: number) => Promise<string[]>;
    /**
     * Applies what a `PATCH /songs` just did: `added` is stamped with
     * `timestamp`, `removed` is dropped.
     */
    recordSynced: (
        added: string[],
        removed: string[],
        timestamp: number,
    ) => Promise<void>;
};

/**
 * The device's saved copy of the library's songs, which screens read instead
 * of walking Apple Music themselves (`useAllTracksFromLibrary`).
 * `initialized-songs-db.ts` backs it with SQLite.
 */
export type LibraryCopy<T extends SongInitItem = SongInitItem> = {
    /** Saves each song under its song id, stamped with `timestamp`. */
    save: (
        songs: readonly { songId: string; song: T }[],
        timestamp: number,
    ) => Promise<void>;
    /**
     * Drops songs stamped older than `before`, the ones a complete walk did
     * not find. Only called after a walk that read the whole library.
     */
    dropOlderThan: (before: number) => Promise<void>;
};

/** What the job reads from and writes to. `song-init.tsx` wires in MusicKit and the backend. */
export type SongSyncDeps<T extends SongInitItem = SongInitItem> = {
    getLibrarySongs: (options: PageOptions) => Promise<SongInitPage<T>>;
    store: InitializedSongsStore;
    /**
     * Where each page's songs are also saved in full. Optional: without it the
     * run only syncs ids. A copy that fails to save is logged and skipped, so
     * it never fails the sync.
     */
    libraryCopy?: LibraryCopy<T>;
    /** `PATCH /songs`. */
    editUserSongs: (payload: EditUserSongsPayload) => Promise<unknown>;
    /** Epoch milliseconds. Injected so a test can pin the run's stamp. */
    now: () => number;
    isCancelled: () => boolean;
};

/** What one run did, for the caller to log or report. */
export type SongSyncResult = {
    added: number;
    removed: number;
    /**
     * False when the library failed to read, so the walk did not see all of
     * it. The delete sweep is skipped in that case.
     */
    complete: boolean;
};

/**
 * Brings the backend's copy of the user's library in step with Apple Music.
 *
 * The run stamps itself with one timestamp. Walking Apple Music moves that
 * stamp onto every song the store already holds and collects the ones it does
 * not, which are the adds. Anything left stamped older than the run is a song
 * Apple Music no longer has, which are the removes. Both go out through
 * `PATCH /songs` in batches, and the store is updated after each one, so a run
 * that dies halfway leaves the rest for the next run rather than redoing it.
 *
 * A song is keyed by its catalog id when it has one, the same id tags and
 * queries use.
 *
 * With a `libraryCopy`, every song the walk reads is also saved in full on the
 * device, stamped with the run, and a complete walk drops the saved songs it
 * did not find. Screens read the library from that copy.
 */
export async function syncLibrary<T extends SongInitItem>(
    deps: SongSyncDeps<T>,
): Promise<SongSyncResult> {
    const startedAt = deps.now();

    const { songIdsToAdd, complete } = await findSongsToAdd(deps, startedAt);
    if (deps.isCancelled()) {
        return { added: 0, removed: 0, complete: false };
    }

    // the same rule as the removes below: only a walk that saw everything can
    // tell a song that left the library from one it never reached
    if (complete && deps.libraryCopy) {
        try {
            await deps.libraryCopy.dropOlderThan(startedAt);
        } catch (error) {
            console.log(
                `${LOG_TAG} dropping songs from the saved library failed:`,
                error,
            );
        }
    }

    // a walk that stopped early cannot tell a deleted song from an unread
    // one, and acting on that would strip the library down to what it did read
    const songIdsToRemove = complete
        ? await deps.store.getStaleSongIds(startedAt)
        : [];

    const synced = await sendInBatches(
        deps,
        songIdsToAdd,
        songIdsToRemove,
        startedAt,
    );

    return { ...synced, complete };
}

/**
 * Walks the library songs, stamping songs the store already holds and
 * collecting the rest. A failed read is logged and makes the walk incomplete.
 *
 * Playlists are not walked. A song only in a playlist is not in the library,
 * and `user_songs` is the library: In My Library and the Library tab's sorted
 * list both read it.
 */
async function findSongsToAdd<T extends SongInitItem>(
    deps: SongSyncDeps<T>,
    startedAt: number,
) {
    const songIdsToAdd: string[] = [];
    const seen = new Set<string>();

    const onPage = async (songs: T[]) => {
        // tags key on the catalog id when there is one, same as everywhere
        // else. a song an earlier page already had is skipped
        const unseen: { songId: string; song: T }[] = [];
        for (const song of songs) {
            const songId = librarySongId(song);
            if (seen.has(songId)) continue;
            seen.add(songId);
            unseen.push({ songId, song });
        }
        if (unseen.length === 0 || deps.isCancelled()) return 0;

        const newSongIds = await deps.store.markSeen(
            unseen.map(({ songId }) => songId),
            startedAt,
        );
        songIdsToAdd.push(...newSongIds);

        // every song, not only new ones, so its details stay current and a
        // device that synced before the copy existed fills it in
        if (deps.libraryCopy) {
            try {
                await deps.libraryCopy.save(unseen, startedAt);
            } catch (error) {
                console.log(
                    `${LOG_TAG} saving songs to the saved library failed:`,
                    error,
                );
            }
        }
        return newSongIds.length;
    };

    let complete = true;
    try {
        await forEachPage(
            "library songs",
            deps.getLibrarySongs,
            onPage,
            deps.isCancelled,
        );
    } catch (error) {
        complete = false;
        // console.log, not console.error, the same as `logHandledError`:
        // this file stays import-free so node can test it directly
        console.log(
            `${LOG_TAG} reading library songs from Apple Music failed:`,
            error,
        );
    }

    // a cancelled walk stopped early, so it says nothing about what is gone
    if (deps.isCancelled()) complete = false;

    return { songIdsToAdd, complete };
}

/**
 * Sends the adds and the removes, at most `SONG_SYNC_BATCH_SIZE` songs a
 * request, and records each batch locally once the backend has taken it.
 *
 * Removes go first, so a library that shrank stops matching queries before the
 * slower add pass runs. A batch that fails stops the pass: the store still
 * describes what the backend holds, so the next run picks the rest up.
 */
async function sendInBatches<T extends SongInitItem>(
    deps: SongSyncDeps<T>,
    songIdsToAdd: string[],
    songIdsToRemove: string[],
    timestamp: number,
) {
    let added = 0;
    let removed = 0;

    // materialized so a line can say which batch of how many is going out
    const removeBatches = [...batched(songIdsToRemove)];
    const addBatches = [...batched(songIdsToAdd)];

    const send = async (
        batch: string[],
        kind: "add" | "remove",
        index: number,
        total: number,
    ) => {
        const payload: EditUserSongsPayload = {
            add: kind === "add" ? batch : [],
            remove: kind === "remove" ? batch : [],
        };
        // logged before the request, so a batch that hangs or throws still
        // shows up as one that was attempted
        console.log(
            `${LOG_TAG} PATCH /songs: ${kind} ${batch.length} songs ` +
                `(batch ${index + 1} of ${total})`,
        );
        await deps.editUserSongs(payload);
        await deps.store.recordSynced(payload.add, payload.remove, timestamp);
    };

    try {
        for (const [index, batch] of removeBatches.entries()) {
            if (deps.isCancelled()) break;
            await send(batch, "remove", index, removeBatches.length);
            removed += batch.length;
        }
        for (const [index, batch] of addBatches.entries()) {
            if (deps.isCancelled()) break;
            await send(batch, "add", index, addBatches.length);
            added += batch.length;
        }
    } catch (error) {
        console.log(`${LOG_TAG} sending a batch to the backend failed:`, error);
        throw error;
    }

    return { added, removed };
}

function* batched(songIds: readonly string[]) {
    for (let start = 0; start < songIds.length; start += SONG_SYNC_BATCH_SIZE) {
        yield songIds.slice(start, start + SONG_SYNC_BATCH_SIZE);
    }
}

/**
 * Reads a paged MusicKit source until it runs out or the job is cancelled, and
 * logs a line per page under `source`. `onPage` returns how many of the
 * page's songs were new, which the line reports.
 */
async function forEachPage<T extends SongInitItem>(
    source: string,
    readPage: (options: PageOptions) => Promise<SongInitPage<T>>,
    onPage: (items: T[]) => Promise<number>,
    isCancelled: () => boolean,
) {
    let offset: number | undefined = 0;

    while (offset !== undefined && !isCancelled()) {
        const pageOffset = offset;
        const page: SongInitPage<T> = await readPage({
            limit: SONG_INIT_PAGE_SIZE,
            offset: pageOffset,
        });
        const newCount = await onPage(page.items);

        console.log(
            `${LOG_TAG} ${source} page at offset ${pageOffset}: ` +
                `${page.items.length} items, ${newCount} new` +
                (page.hasNextPage ? "" : ", last page"),
        );

        // move on to the next page, if there is one. an offset that does not
        // advance would read the same page forever, so it fails the source
        // instead: the walk stops, and the run counts as incomplete rather than
        // treating the pages it never reached as songs that are gone
        const next =
            page.hasNextPage && page.items.length > 0
                ? page.nextOffset
                : undefined;
        if (next !== undefined && next <= pageOffset) {
            throw new Error(
                `${source} asked for offset ${next} again after offset ` +
                    `${pageOffset}, so its pages do not advance`,
            );
        }
        offset = next;
    }
}

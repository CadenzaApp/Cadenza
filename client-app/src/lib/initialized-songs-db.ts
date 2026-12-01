import type { MusicItem } from "@apple-musickit";
import * as SQLite from "expo-sqlite";
import type { SQLiteDatabase } from "expo-sqlite";

import { SAVED_SONG_CAP, SAVED_SONG_TTL_MS } from "./saved-songs";
import type { InitializedSongsStore, LibraryCopy } from "./song-init-job";

/**
 * The device's library database. `initialized_songs` mirrors the backend's
 * `user_songs` for the sync to diff against. `library_songs` is the library's
 * songs in full, written by the same sync, and `looked_up_songs` holds songs
 * Apple Music returned for a lookup by id. See `saved-songs.ts`.
 */
const DATABASE_NAME = "cadenza-library.db";

/**
 * How many ids go into one `IN (...)` list. SQLite caps bound parameters per
 * statement, and the library walk hands over a page at a time anyway.
 */
const SQL_PARAM_CHUNK = 100;

const CREATE_SQL = `
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS initialized_songs (
        user_id TEXT NOT NULL,
        song_id TEXT NOT NULL,
        initialized_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, song_id)
    );
    CREATE INDEX IF NOT EXISTS initialized_songs_song_id
        ON initialized_songs (song_id);
    CREATE INDEX IF NOT EXISTS initialized_songs_initialized_at
        ON initialized_songs (user_id, initialized_at);
    CREATE TABLE IF NOT EXISTS library_songs (
        user_id TEXT NOT NULL,
        song_id TEXT NOT NULL,
        item TEXT NOT NULL,
        saved_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, song_id)
    );
    CREATE INDEX IF NOT EXISTS library_songs_saved_at
        ON library_songs (user_id, saved_at);
    CREATE TABLE IF NOT EXISTS looked_up_songs (
        user_id TEXT NOT NULL,
        song_id TEXT NOT NULL,
        item TEXT NOT NULL,
        saved_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, song_id)
    );
    CREATE INDEX IF NOT EXISTS looked_up_songs_saved_at
        ON looked_up_songs (user_id, saved_at);
`;

let databasePromise: Promise<SQLiteDatabase> | null = null;

/**
 * Opens the database and creates the table, once per app run. Later callers get
 * the same connection. A failed open is not cached, so the next sync retries.
 */
export function openInitializedSongsDb(): Promise<SQLiteDatabase> {
    if (databasePromise === null) {
        databasePromise = SQLite.openDatabaseAsync(DATABASE_NAME)
            .then(async (db) => {
                await db.execAsync(CREATE_SQL);
                return db;
            })
            .catch((error) => {
                databasePromise = null;
                throw error;
            });
    }
    return databasePromise;
}

/**
 * The store the sync job writes through, bound to one account.
 *
 * Every row carries the user id it was written for. The file is per device but
 * `user_songs` is per user, so without it a second account signing in on the
 * same device would read the first account's library as its own and send the
 * difference to the server as adds and removes.
 */
export function createInitializedSongsStore(
    db: SQLiteDatabase,
    userId: string,
): InitializedSongsStore {
    return {
        async markSeen(songIds, timestamp) {
            const unknown: string[] = [];

            await db.withTransactionAsync(async () => {
                for (const chunk of chunked(songIds)) {
                    const placeholders = placeholdersFor(chunk);
                    const known = await db.getAllAsync<{ song_id: string }>(
                        `SELECT song_id FROM initialized_songs
                         WHERE user_id = ? AND song_id IN (${placeholders})`,
                        [userId, ...chunk],
                    );
                    const knownIds = new Set(known.map((row) => row.song_id));

                    // a song the server already has only needs its stamp moved
                    // forward, which is what keeps it out of the delete sweep
                    if (knownIds.size > 0) {
                        await db.runAsync(
                            `UPDATE initialized_songs SET initialized_at = ?
                             WHERE user_id = ? AND song_id IN (${placeholders})`,
                            [timestamp, userId, ...chunk],
                        );
                    }

                    for (const songId of chunk) {
                        if (!knownIds.has(songId)) unknown.push(songId);
                    }
                }
            });

            return unknown;
        },

        async getStaleSongIds(before) {
            const rows = await db.getAllAsync<{ song_id: string }>(
                `SELECT song_id FROM initialized_songs
                 WHERE user_id = ? AND initialized_at < ?`,
                [userId, before],
            );
            return rows.map((row) => row.song_id);
        },

        async recordSynced(added, removed, timestamp) {
            await db.withTransactionAsync(async () => {
                for (const chunk of chunked(added)) {
                    const values = chunk.map(() => "(?, ?, ?)").join(", ");
                    const params = chunk.flatMap((songId) => [
                        userId,
                        songId,
                        timestamp,
                    ]);
                    await db.runAsync(
                        `INSERT INTO initialized_songs
                             (user_id, song_id, initialized_at)
                         VALUES ${values}
                         ON CONFLICT (user_id, song_id)
                             DO UPDATE SET initialized_at = excluded.initialized_at`,
                        params,
                    );
                }

                for (const chunk of chunked(removed)) {
                    await db.runAsync(
                        `DELETE FROM initialized_songs
                         WHERE user_id = ? AND song_id IN (${placeholdersFor(chunk)})`,
                        [userId, ...chunk],
                    );
                }
            });
        },
    };
}

/**
 * The library's songs in full, which the sync writes as it walks Apple Music,
 * bound to one account like `createInitializedSongsStore`.
 *
 * No transaction: lookups by id read and write this database at the same
 * time, and a transaction on the shared connection would take them in. One
 * statement per chunk is atomic on its own.
 */
export function createLibraryCopyStore(
    db: SQLiteDatabase,
    userId: string,
): LibraryCopy<MusicItem> {
    return {
        async save(songs, timestamp) {
            for (const chunk of chunkedValues(songs)) {
                await upsertSongs(
                    db,
                    "library_songs",
                    userId,
                    chunk.map(({ songId, song }) => ({ id: songId, song })),
                    timestamp,
                );
            }
        },

        async dropOlderThan(before) {
            await db.runAsync(
                `DELETE FROM library_songs WHERE user_id = ? AND saved_at < ?`,
                [userId, before],
            );
        },
    };
}

/**
 * Every saved library song for `userId`, read from the device. Empty until a
 * sync has saved some. A row that no longer parses is skipped.
 */
export async function loadSavedLibrary(userId: string): Promise<MusicItem[]> {
    const db = await openInitializedSongsDb();
    const rows = await db.getAllAsync<{ item: string }>(
        `SELECT item FROM library_songs WHERE user_id = ?`,
        [userId],
    );
    return parseItems(rows);
}

/** Songs looked up by id that Apple returned, for one account. */
export type LookedUpSongsStore = {
    /** The saved songs among `ids` newer than `SAVED_SONG_TTL_MS`. */
    load: (
        ids: readonly string[],
        now: number,
    ) => Promise<Map<string, MusicItem>>;
    /**
     * Saves `songs` under the id each was asked for by, then drops expired
     * songs and the oldest past `SAVED_SONG_CAP`.
     */
    save: (
        songs: readonly { id: string; song: MusicItem }[],
        now: number,
    ) => Promise<void>;
};

export function createLookedUpSongsStore(
    db: SQLiteDatabase,
    userId: string,
): LookedUpSongsStore {
    return {
        async load(ids, now) {
            const found = new Map<string, MusicItem>();
            for (const chunk of chunked(ids)) {
                const rows = await db.getAllAsync<{
                    song_id: string;
                    item: string;
                }>(
                    `SELECT song_id, item FROM looked_up_songs
                     WHERE user_id = ? AND saved_at >= ?
                       AND song_id IN (${placeholdersFor(chunk)})`,
                    [userId, now - SAVED_SONG_TTL_MS, ...chunk],
                );
                for (const row of rows) {
                    const [item] = parseItems([row]);
                    if (item) found.set(row.song_id, item);
                }
            }
            return found;
        },

        async save(songs, now) {
            for (const chunk of chunkedValues(songs)) {
                await upsertSongs(db, "looked_up_songs", userId, chunk, now);
            }
            await db.runAsync(
                `DELETE FROM looked_up_songs WHERE user_id = ? AND saved_at < ?`,
                [userId, now - SAVED_SONG_TTL_MS],
            );
            // everything past the newest SAVED_SONG_CAP. LIMIT -1 is no limit
            await db.runAsync(
                `DELETE FROM looked_up_songs
                 WHERE user_id = ? AND song_id IN (
                     SELECT song_id FROM looked_up_songs WHERE user_id = ?
                     ORDER BY saved_at DESC LIMIT -1 OFFSET ?
                 )`,
                [userId, userId, SAVED_SONG_CAP],
            );
        },
    };
}

/** The account lookups by id save for, set by `SongInitProvider`. */
let savedSongsUserId: string | null = null;

export function setSavedSongsAccount(userId: string | null) {
    savedSongsUserId = userId;
}

/**
 * The looked up songs store for the signed in account, or null without one.
 * Opens the database on first use.
 */
export async function lookedUpSongsForAccount(): Promise<LookedUpSongsStore | null> {
    const userId = savedSongsUserId;
    if (!userId) return null;
    return createLookedUpSongsStore(await openInitializedSongsDb(), userId);
}

async function upsertSongs(
    db: SQLiteDatabase,
    table: "library_songs" | "looked_up_songs",
    userId: string,
    songs: readonly { id: string; song: MusicItem }[],
    timestamp: number,
) {
    if (songs.length === 0) return;
    const values = songs.map(() => "(?, ?, ?, ?)").join(", ");
    const params = songs.flatMap(({ id, song }) => [
        userId,
        id,
        JSON.stringify(song),
        timestamp,
    ]);
    await db.runAsync(
        `INSERT INTO ${table} (user_id, song_id, item, saved_at)
         VALUES ${values}
         ON CONFLICT (user_id, song_id) DO UPDATE SET
             item = excluded.item, saved_at = excluded.saved_at`,
        params,
    );
}

function parseItems(rows: readonly { item: string }[]): MusicItem[] {
    const items: MusicItem[] = [];
    for (const row of rows) {
        try {
            items.push(JSON.parse(row.item) as MusicItem);
        } catch {
            // a row that does not parse is as good as missing
        }
    }
    return items;
}

function placeholdersFor(ids: readonly string[]) {
    return ids.map(() => "?").join(", ");
}

/** Splits ids into lists short enough to bind in one statement. */
function* chunked(ids: readonly string[]) {
    yield* chunkedValues(ids);
}

function* chunkedValues<T>(values: readonly T[]) {
    for (let start = 0; start < values.length; start += SQL_PARAM_CHUNK) {
        yield values.slice(start, start + SQL_PARAM_CHUNK);
    }
}

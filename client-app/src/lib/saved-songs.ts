/**
 * Songs saved on the device so a screen does not ask Apple Music for them
 * again. Import-free apart from types so it can be unit tested; the SQLite
 * side is in `initialized-songs-db.ts`.
 *
 * Two kinds are saved, per account:
 *
 * - The library, written by the library sync as it walks it, and kept in step
 *   with Apple by every sync. `useAllTracksFromLibrary` reads it instead of
 *   walking Apple Music on the screen's behalf.
 * - Songs looked up by id (`getSongInfo`): whatever Apple returned is saved
 *   for `SAVED_SONG_TTL_MS`, at most `SAVED_SONG_CAP` of them, and a later
 *   lookup of the same id is answered from here.
 */

import type { LibrarySongSort, MusicItem } from "@apple-musickit";

/** How long a song looked up by id is answered from the device. */
export const SAVED_SONG_TTL_MS = 7 * 24 * 60 * 60_000;

/** The most songs looked up by id kept per account, newest first. */
export const SAVED_SONG_CAP = 10_000;

/** What `readThroughSaved` reads from and writes to. */
export type SavedSongLookup = {
    /** The saved songs among `ids` that have not expired, by the id asked for. */
    load: (ids: readonly string[]) => Promise<ReadonlyMap<string, MusicItem>>;
    /** Asks Apple Music for `ids`. */
    fetch: (ids: readonly string[]) => Promise<MusicItem[]>;
    /** Saves what Apple returned, under the id each song was asked for by. */
    save: (songs: readonly { id: string; song: MusicItem }[]) => Promise<void>;
    /** Where a failed load or save is reported. Neither fails the lookup. */
    onStoreError?: (error: unknown) => void;
};

/**
 * Looks `ids` up, the saved songs first and Apple Music for the rest, and
 * saves what Apple returns. Returns the songs found in the order asked for,
 * each once, the way `getSongInfo` does: a song asked for by both of its ids
 * comes back a single time.
 *
 * The saved copy is only ever a shortcut. A load that fails asks Apple for
 * everything, and a save that fails changes nothing about the answer.
 */
export async function readThroughSaved(
    ids: readonly string[],
    lookup: SavedSongLookup,
): Promise<MusicItem[]> {
    let saved: ReadonlyMap<string, MusicItem> = new Map();
    try {
        saved = await lookup.load(ids);
    } catch (error) {
        lookup.onStoreError?.(error);
    }

    const missing = ids.filter((id) => !saved.has(id));
    const fetched = missing.length > 0 ? await lookup.fetch(missing) : [];
    const fetchedById = indexById(fetched);

    const toSave = missing.flatMap((id) => {
        const song = fetchedById.get(id);
        return song ? [{ id, song }] : [];
    });
    if (toSave.length > 0) {
        try {
            await lookup.save(toSave);
        } catch (error) {
            lookup.onStoreError?.(error);
        }
    }

    const found: MusicItem[] = [];
    const added = new Set<MusicItem>();
    for (const id of ids) {
        const song = saved.get(id) ?? fetchedById.get(id);
        if (!song || added.has(song)) continue;
        added.add(song);
        found.push(song);
    }
    return found;
}

/** Indexes songs under every id they carry, so either keyspace finds them. */
function indexById(songs: readonly MusicItem[]) {
    const byId = new Map<string, MusicItem>();
    for (const song of songs) {
        for (const id of [song.id, song.catalogId, song.libraryId]) {
            if (id) byId.set(id, song);
        }
    }
    return byId;
}

/**
 * Saved library songs in the order Apple Music would page them: `sort` where
 * it is given (iOS sorts its library read), else by title, which is how Apple
 * returns the library on Android. Songs missing the value sorted on go last,
 * by title, so a library song uploaded without a date still plays.
 */
export function inLibraryOrder(
    songs: readonly MusicItem[],
    sort?: LibrarySongSort,
): MusicItem[] {
    const byTitle = (a: MusicItem, b: MusicItem) =>
        compareText(a.title, b.title) ||
        compareText(a.artistName, b.artistName);
    const option = sort?.option ?? "title";
    const direction = sort?.direction === "descending" ? -1 : 1;
    const valueOf = (song: MusicItem): string | number | undefined => {
        switch (option) {
            case "dateAdded":
                return song.libraryAddedDate;
            case "artist":
                return song.artistName;
            case "album":
                return song.albumName;
            default:
                return song.title;
        }
    };

    return [...songs].sort((a, b) => {
        const valueA = valueOf(a);
        const valueB = valueOf(b);
        if (valueA === undefined || valueB === undefined) {
            if (valueA !== valueB) return valueA === undefined ? 1 : -1;
            return byTitle(a, b);
        }
        const compared =
            typeof valueA === "number" && typeof valueB === "number"
                ? valueA - valueB
                : compareText(String(valueA), String(valueB));
        return compared * direction || byTitle(a, b);
    });
}

function compareText(a?: string, b?: string) {
    return (a ?? "").localeCompare(b ?? "", undefined, {
        sensitivity: "base",
        numeric: true,
    });
}

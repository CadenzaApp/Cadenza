import {
    type ArtistDetail,
    type ArtistItem,
    type ArtistResult,
    type CollectionFavoriteKind,
    type FavoriteStatus,
    type LibraryCollectionKind,
    type LibrarySongOptions,
    MusicKit,
    type MusicItem,
    type SearchResult,
    type SongFavoriteStatus,
} from "@apple-musickit";
import { Image } from "expo-image";
import { useArtworkTint } from "./artwork-color";
import {
    useCallback,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
} from "react";
import useSWR, { mutate, unstable_serialize, useSWRConfig } from "swr";
import useSWRImmutable from "swr/immutable";
import useSWRInfinite from "swr/infinite";
import { useAccount } from "./account";
import { useAppleMusic } from "./apple-music-auth";
import { isAppleMusicRateLimitError } from "./app-error";
import {
    appleMusicPauseRemainingMs,
    readAppleMusic as read,
} from "./apple-music-read";
import { useListeningEvents } from "./listening-events";
import { collectionRoute, isLibraryId } from "./music-routes";
import {
    catalogIdsToFetch,
    nextGroupedChunk,
    resolvedTracks,
    trackIdentityKeys,
    uniqueBy,
} from "./paged-tracks";
import {
    loadSavedLibrary,
    lookedUpSongsForAccount,
} from "./initialized-songs-db";
import { logHandledError } from "./log";
import { limitConcurrency } from "./limit-concurrency";
import { inLibraryOrder, readThroughSaved } from "./saved-songs";
import { resolveMusicTopic } from "./spotlight-data";

const MUSIC_LIST_PAGE_SIZE = 25;
/**
 * Song ids per `getSongInfo` request: Apple's cap for catalog songs by id.
 * One size everywhere a lookup is chunked, so a chunk already answered is
 * asked for the same way again and its cached answer is reused.
 */
const SONG_LOOKUP_BATCH_SIZE = 300;
/** How many `getSongInfo` requests go to Apple Music at once, app wide. */
const SONG_LOOKUPS_AT_ONCE = 3;
const songLookupSlot = limitConcurrency(SONG_LOOKUPS_AT_ONCE);
/**
 * A paged list's first page stays small, so its rows show up fast. Every page
 * after it is as big as Apple allows, so a long list pages in two or three
 * steps rather than one per 25 songs, each step re-rendering the list.
 */
const FIRST_PAGE_SIZE = MUSIC_LIST_PAGE_SIZE;
const NEXT_PAGE_SIZE = 100;
/**
 * Song ids `usePagedTracksForSongIds` shows per page. Its lookups are rounded
 * up to whole `SONG_LOOKUP_BATCH_SIZE` chunks (`catalogIdsToFetch`), so one
 * request covers several pages ahead.
 */
const SONG_ID_PAGE_SIZE = MUSIC_LIST_PAGE_SIZE * 2;
const ALL_LIBRARY_PAGE_SIZE = 100;
/** The artist sections are rails, not paged lists, so one page is the whole thing. */
const ARTIST_SEARCH_LIMIT = 12;

/**
 * The ids a read can ask for right now. The catalog answers to Cadenza's own
 * developer token, so it works without Apple Music connected; library ids need
 * the user's token and are dropped until they connect.
 */
function readableIds(
    isConnected: boolean,
    ids: readonly string[],
): readonly string[] {
    return isConnected ? ids : ids.filter((id) => !isLibraryId(id));
}

/** One id's version of `readableIds`. */
function isReadable(isConnected: boolean, id: string): boolean {
    return isConnected || !isLibraryId(id);
}

/** A library collection that contains songs. */
export type { LibraryCollectionKind };

/**
 * The shape every paginated Apple Music read comes back in. `LibraryResult`
 * and `ArtistResult` both satisfy it, so one pager serves both.
 */
type PagedResult<Item> = {
    items: Item[];
    hasNextPage: boolean;
    nextOffset?: number;
};

/** Stable reference so an empty result does not re-render the rail every time. */
const EMPTY_ARTISTS: ArtistItem[] = [];

/** The same, for the song reads that other hooks index and re-derive from. */
const EMPTY_SONGS: MusicItem[] = [];
/** Stable reference, so a list with nothing to fetch does not rerender its readers. */
const EMPTY_SONG_IDS: string[] = [];

type LibraryArtistPageKey = readonly [
    "MusicKit.getLibraryArtists",
    number,
    number,
    number,
];

type LibrarySongSort = NonNullable<LibrarySongOptions["sort"]>;
type LibraryPageKey = readonly [
    "MusicKit.getLibrarySongs",
    number,
    number,
    LibrarySongSort["option"] | null,
    LibrarySongSort["direction"] | null,
    number,
];
type CollectionPageKey = readonly [
    "MusicKit.getLibraryAlbums" | "MusicKit.getUserPlaylists",
    number,
    number,
    number,
];
type CollectionSongsPageKey = readonly [
    "MusicKit.getCollectionSongs",
    number,
    LibraryCollectionKind,
    string,
    number,
    number,
];
type SearchPageKey = readonly [
    "MusicKit.catalogSongSearch",
    number,
    string,
    number,
    number,
];
type LibrarySearchPageKey = readonly [string, number, string, number, number];
type SongInfoPageKey = readonly [
    "MusicKit.getSongInfo",
    number,
    readonly string[],
];

/** Returns cached Apple Music metadata for the supplied song IDs. */
export function useSongInfo(songIds?: readonly string[] | null) {
    const normalizedIds = useMemo(
        () => [...new Set(songIds?.filter(Boolean) ?? [])],
        [songIds],
    );
    const idChunks = useMemo(
        () => chunkValues(normalizedIds, SONG_LOOKUP_BATCH_SIZE),
        [normalizedIds],
    );
    return useSongInfoChunks(idChunks);
}

/**
 * The same read as `useSongInfo`, for a caller that splits its ids into
 * requests itself. Each chunk is cached by its ids, so a chunk asked for again,
 * in any position or by another reader, is answered from the cache rather than
 * reloaded.
 *
 * `useSWRInfinite` keeps its page count under its first page's key. If that
 * were a chunk, two readers starting with the same chunk but holding a
 * different number of them (a group of a sorted list and the player looking up
 * the song playing, say) would share one count, set it back and forth, and
 * refetch forever. So the first page is this reader's own, answered with no
 * request, and the chunks come after it. It carries the chunks' ids too, since
 * a new first page key is what tells `useSWRInfinite` the chunks changed.
 */
function useSongInfoChunks(idChunks: readonly (readonly string[])[]) {
    const { isConnected, canReadCatalog, isInitializing, sessionRevision } =
        useAppleMusic();
    const reader = useId();
    const active = canReadCatalog && idChunks.length > 0;
    const chunkIds = useMemo(
        () => idChunks.map((ids) => ids.join(",")).join("|"),
        [idChunks],
    );
    const x = useSWRInfinite<MusicItem[]>(
        (pageIndex) => {
            if (!active) return null;
            if (pageIndex === 0) {
                return [SONG_INFO_READER, reader, chunkIds] as const;
            }
            const ids = idChunks[pageIndex - 1];
            return ids
                ? (["MusicKit.getSongInfo", sessionRevision, ids] as const)
                : null;
        },
        (key: SongInfoPageKey | SongInfoReaderKey) =>
            key[0] === SONG_INFO_READER
                ? Promise.resolve(EMPTY_SONGS)
                : readSongInfo(isConnected, key[2]),
        {
            // the chunks are independent, so ask for them all at once.
            // `songLookupSlot` keeps how many reach Apple at a time down
            parallel: true,
            initialSize: idChunks.length + 1,
            revalidateFirstPage: false,
        },
    );
    const { data, error, setSize, size } = x;
    const { cache } = useSWRConfig();
    useEffect(() => {
        if (active && size !== idChunks.length + 1) {
            void setSize(idChunks.length + 1);
        }
    }, [active, idChunks.length, setSize, size]);
    // one entry per chunk, after the reader's own page. new chunks give the
    // reader a new key, which has no data until it loads, so a chunk already
    // answered is read straight from its own cache entry meanwhile. a list
    // that opens one more group then never blanks the groups already open
    const chunkPages = useMemo(
        () =>
            idChunks.map(
                (ids, index): MusicItem[] | undefined =>
                    data?.[index + 1] ??
                    (cache.get(
                        unstable_serialize([
                            "MusicKit.getSongInfo",
                            sessionRevision,
                            ids,
                        ]),
                    )?.data as MusicItem[] | undefined),
            ),
        [cache, data, idChunks, sessionRevision],
    );
    const chunksLoaded = useMemo(
        () => chunkPages.map((page) => page !== undefined),
        [chunkPages],
    );
    const songInfo = useMemo(
        () =>
            chunkPages.length > 0
                ? chunkPages.flatMap((page) => page ?? [])
                : EMPTY_SONGS,
        [chunkPages],
    );
    return {
        songInfo: idChunks.length > 0 ? songInfo : EMPTY_SONGS,
        songInfoLoading:
            isInitializing ||
            (canReadCatalog &&
                chunksLoaded.some((loaded) => !loaded) &&
                error == null),
        songInfoErr: error,
        /** Whether each chunk has its answer, in the order given. */
        chunksLoaded,
    };
}

/** `MusicKit.getSongInfo` for the ids that can be read right now. */
async function readSongInfo(
    isConnected: boolean,
    ids: readonly string[],
): Promise<MusicItem[]> {
    const readable = readableIds(isConnected, ids);
    if (readable.length === 0) return [];
    return readSongsById(readable);
}

/**
 * `MusicKit.getSongInfo`, answered from the songs saved on the device where it
 * can be (`saved-songs.ts`), with what Apple returns saved for next time. Asks
 * Apple for everything when no account is signed in.
 */
async function readSongsById(ids: readonly string[]): Promise<MusicItem[]> {
    // a few at a time app wide, so a long list's chunks do not all reach
    // Apple at once
    const fetch = (missing: readonly string[]) =>
        songLookupSlot(() => read(() => MusicKit.getSongInfo([...missing])));
    let store: Awaited<ReturnType<typeof lookedUpSongsForAccount>> = null;
    try {
        store = await lookedUpSongsForAccount();
    } catch (error) {
        logHandledError("Could not open the saved songs", error);
    }
    if (!store) return fetch(ids);
    const saved = store;
    return readThroughSaved(ids, {
        load: (wanted) => saved.load(wanted, Date.now()),
        fetch,
        save: (songs) => saved.save(songs, Date.now()),
        onStoreError: (error) =>
            logHandledError("Could not read or write saved songs", error),
    });
}

/** Marks a `useSongInfoChunks` reader's own first page. */
const SONG_INFO_READER = "MusicKit.getSongInfo.reader";
type SongInfoReaderKey = readonly [typeof SONG_INFO_READER, string, string];

function chunkValues<T>(values: readonly T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let index = 0; index < values.length; index += size) {
        chunks.push(values.slice(index, index + size));
    }
    return chunks;
}

/**
 * Provides an explicitly triggered, cached Apple Music catalog search with
 * incremental pages. The query and all request parameters form the cache key.
 */
export function useCatalogSongSearch(enabled = true) {
    const { canReadCatalog, isInitializing, sessionRevision } = useAppleMusic();
    const [query, setQuery] = useState<string | null>(null);
    const x = useSWRInfinite<SearchResult>(
        (pageIndex, previousPage) => {
            if (!enabled || !canReadCatalog || !query) return null;
            if (pageIndex > 0 && !hasNextSearchPage(previousPage)) {
                return null;
            }

            const offset = pageIndex === 0 ? 0 : previousPage?.nextSongsOffset;
            if (offset === undefined) return null;
            return [
                "MusicKit.catalogSongSearch",
                sessionRevision,
                query,
                MUSIC_LIST_PAGE_SIZE,
                offset,
            ] as const;
        },
        (key: SearchPageKey) => {
            const [, , searchQuery, limit, offset] = key;
            return read(() =>
                MusicKit.catalogSearch(searchQuery, ["songs"], {
                    limit,
                    offset,
                }),
            );
        },
        // a next page is only the next page, not page one again first
        { revalidateFirstPage: false },
    );
    const searchResults = useMemo(
        () =>
            appendWithoutDuplicates(
                x.data?.flatMap((page) => page.songs) ?? [],
            ),
        [x.data],
    );
    const lastPage = x.data?.[x.data.length - 1];
    const hasNextPage = hasNextSearchPage(lastPage);
    const isLoadingNextPage =
        x.isValidating &&
        Boolean(x.data?.length) &&
        x.size > (x.data?.length ?? 0);

    function searchCatalog(nextQuery: string) {
        setQuery(nextQuery.trim() || null);
    }

    async function loadNextSearchPage() {
        if (!hasNextPage || isLoadingNextPage) return;
        await x.setSize((size) => size + 1);
    }

    function clearSearchCatalog() {
        setQuery(null);
    }

    return {
        searchResults,
        searchCatalog,
        clearSearchCatalog,
        loadNextSearchPage,
        hasNextSearchPage: hasNextPage,
        searchCatalogLoading: x.isLoading || isInitializing,
        isLoadingNextSearchPage: isLoadingNextPage,
        searchCatalogErr: x.error,
    };
}

/**
 * Searches the user's own library rather than the catalog. Mirrors
 * `useCatalogSongSearch`: it holds the term itself and the caller only submits
 * one, so a screen can swap between the two scopes without changing shape.
 */
export function useLibrarySongSearch(enabled = true) {
    const { isInitializing } = useAppleMusic();
    const [term, setTerm] = useState<string | null>(null);
    const page = useLibrarySongSearchPages(term, enabled);

    function searchLibrary(nextTerm: string) {
        setTerm(nextTerm.trim() || null);
    }

    function clearLibrarySearch() {
        setTerm(null);
    }

    return {
        librarySearchResults: page.items,
        searchLibrary,
        clearLibrarySearch,
        loadNextLibrarySearchPage: page.loadNextPage,
        hasNextLibrarySearchPage: page.hasNextPage,
        librarySearchLoading: page.isLoading || isInitializing,
        isLoadingNextLibrarySearchPage: page.isLoadingNextPage,
        librarySearchErr: page.error,
    };
}

/**
 * Pages of library songs matching `term`, which the caller owns (and should
 * debounce). Nothing is read for a blank term.
 */
export function useLibrarySongSearchPages(term: string | null, enabled = true) {
    return useLibrarySearchPages(
        "MusicKit.searchLibrarySongs",
        term,
        enabled,
        (searchTerm, options) =>
            MusicKit.searchLibrarySongs(searchTerm, options),
    );
}

/** Pages of library albums or playlists matching `term`. */
export function useLibraryCollectionSearchPages(
    kind: LibraryCollectionKind,
    term: string | null,
    enabled = true,
) {
    return useLibrarySearchPages(
        `MusicKit.searchLibraryCollections.${kind}`,
        term,
        enabled,
        (searchTerm, options) =>
            MusicKit.searchLibraryCollections(searchTerm, kind, options),
    );
}

/**
 * Pages of library artists matching `term`. The paged form of
 * `useLibraryArtistSearch`, for a full list rather than a rail.
 */
export function useLibraryArtistSearchPages(
    term: string | null,
    enabled = true,
) {
    return useLibrarySearchPages<ArtistItem>(
        "MusicKit.searchLibraryArtists",
        term,
        enabled,
        (searchTerm, options) =>
            MusicKit.searchLibraryArtists(searchTerm, options),
    );
}

/**
 * The one shape every library search shares: a term, paged like any other
 * library read. `name` keeps each search's cache keys apart.
 */
function useLibrarySearchPages<Item extends { id: string } = MusicItem>(
    name: string,
    term: string | null,
    enabled: boolean,
    search: (
        term: string,
        options: { limit: number; offset: number },
    ) => Promise<PagedResult<Item>>,
) {
    const { isConnected, isInitializing, sessionRevision } = useAppleMusic();
    const normalizedTerm = term?.trim() || null;
    const page = usePagedLibraryResult<LibrarySearchPageKey, Item>(
        (offset, limit) =>
            enabled && isConnected && normalizedTerm
                ? ([
                      name,
                      sessionRevision,
                      normalizedTerm,
                      limit,
                      offset,
                  ] as const)
                : null,
        ([, , searchTerm, limit, offset]: LibrarySearchPageKey) =>
            search(searchTerm, { limit, offset }),
    );
    return {
        ...page,
        isLoading:
            page.isLoading || (normalizedTerm !== null && isInitializing),
    };
}

/**
 * Revalidates a mounted library read in place when `refreshLibrary()` runs,
 * like after a manual sync. In place rather than under a new key, so a long
 * list keeps its loaded pages and scroll position and the old copy is not
 * left in the cache.
 */
function useLibraryRefresh(revalidate: () => unknown) {
    const { libraryRevision } = useAppleMusic();
    // the revision this reader last answered, so mounting does not refetch
    const seen = useRef(libraryRevision);
    useEffect(() => {
        if (seen.current === libraryRevision) return;
        seen.current = libraryRevision;
        void revalidate();
    }, [libraryRevision, revalidate]);
}

/**
 * Pages through any Apple Music library collection. `getKey` is handed the
 * offset of the page being requested and returns the SWR key for it, or null
 * when the read is not authorized or its inputs are missing.
 *
 * Every library read is the same loop: request a page, read `nextOffset` off
 * it, stop when the native side says there is no next page. This owns that
 * loop so the individual hooks are only a key and a fetch.
 */
function usePagedLibraryResult<
    Key extends readonly unknown[],
    Item extends { id: string } = MusicItem,
>(
    /** `limit` is the pager's page size for that page, for the key. */
    getKey: (offset: number, limit: number) => Key | null,
    fetchPage: (key: Key) => Promise<PagedResult<Item>>,
) {
    const x = useSWRInfinite<PagedResult<Item>>(
        (pageIndex, previousPage: PagedResult<Item> | null) => {
            if (pageIndex > 0 && !hasNextLibraryPage(previousPage)) return null;
            const offset = pageIndex === 0 ? 0 : previousPage?.nextOffset;
            if (offset === undefined) return null;
            return getKey(
                offset,
                pageIndex === 0 ? FIRST_PAGE_SIZE : NEXT_PAGE_SIZE,
            );
        },
        (key) => read(() => fetchPage(key as unknown as Key)),
        // a next page is only the next page. by default SWR fetches page one
        // again first and waits for it, which doubled every load more
        { revalidateFirstPage: false },
    );
    useLibraryRefresh(x.mutate);

    const items = useMemo(
        () =>
            appendWithoutDuplicates(
                x.data?.flatMap((page) => page.items) ?? [],
            ),
        [x.data],
    );
    const hasNextPage = hasNextLibraryPage(x.data?.[x.data.length - 1]);
    const isLoadingNextPage =
        x.isValidating &&
        Boolean(x.data?.length) &&
        x.size > (x.data?.length ?? 0);

    const setSize = x.setSize;
    const loadNextPage = useCallback(async () => {
        if (!hasNextPage || isLoadingNextPage) return;
        await setSize((size) => size + 1);
    }, [hasNextPage, isLoadingNextPage, setSize]);

    return {
        items,
        isLoading: x.isLoading,
        isLoadingNextPage,
        loadNextPage,
        hasNextPage,
        error: x.error,
    };
}

/**
 * Returns paginated library songs. iOS native sorting is included in the key,
 * allowing MusicLibraryRequest to retain its global ordering across pages.
 */
export function useTracksFromLibrary({
    enabled = true,
    sort,
}: {
    enabled?: boolean;
    sort?: LibrarySongSort;
} = {}) {
    const { isConnected, isInitializing, sessionRevision } = useAppleMusic();
    const page = usePagedLibraryResult(
        (offset, limit) =>
            enabled && isConnected
                ? ([
                      "MusicKit.getLibrarySongs",
                      sessionRevision,
                      limit,
                      sort?.option ?? null,
                      sort?.direction ?? null,
                      offset,
                  ] as const)
                : null,
        (key: LibraryPageKey) => {
            const [, , limit, sortOption, sortDirection, offset] = key;
            const options: LibrarySongOptions = { limit, offset };
            if (sortOption && sortDirection) {
                options.sort = {
                    option: sortOption,
                    direction: sortDirection,
                };
            }
            return MusicKit.getLibrarySongs(options);
        },
    );

    return {
        tracks: page.items,
        tracksLoading: page.isLoading || isInitializing,
        tracksLoadingNextPage: page.isLoadingNextPage,
        loadNextLibraryPage: page.loadNextPage,
        hasNextLibraryPage: page.hasNextPage,
        tracksErr: page.error,
    };
}

/**
 * Every song in the library, page by page, in `sort` order where the platform
 * sorts (iOS). Uncached: `useAllTracksFromLibrary` is the cached read, and this
 * is for one-off work like queueing the whole library in a chosen order.
 */
export async function readAllLibrarySongs(
    sort?: LibrarySongSort,
): Promise<MusicItem[]> {
    const pages: MusicItem[] = [];
    let offset = 0;

    while (true) {
        const page = await read(() =>
            MusicKit.getLibrarySongs({
                limit: ALL_LIBRARY_PAGE_SIZE,
                offset,
                sort,
            }),
        );
        pages.push(...page.items);
        if (!hasNextLibraryPage(page)) break;

        const nextOffset = page.nextOffset ?? offset + page.items.length;
        if (nextOffset <= offset) {
            throw new Error(
                "Apple Music returned an invalid library page offset.",
            );
        }
        offset = nextOffset;
    }

    return appendWithoutDuplicates(pages);
}

/**
 * Every song in the library for Play and Shuffle, from the copy the library
 * sync saves on the device, put in `sort` order the way Apple would page it.
 * No Apple requests. Falls back to walking Apple Music with
 * `readAllLibrarySongs` only while nothing is saved yet, like the first launch
 * before its first sync finishes.
 */
export async function readSavedLibrarySongs(
    accountId: string,
    sort?: LibrarySongSort,
): Promise<MusicItem[]> {
    let saved: MusicItem[] = [];
    try {
        saved = await loadSavedLibrary(accountId);
    } catch (error) {
        logHandledError("Could not read the saved library", error);
    }
    if (saved.length === 0) return readAllLibrarySongs(sort);
    return inLibraryOrder(saved, sort);
}

/**
 * Every song in one album or playlist, page by page. Uncached, for one-off
 * work like queueing several collections at once.
 */
export async function readAllCollectionSongs(
    kind: LibraryCollectionKind,
    collectionId: string,
): Promise<MusicItem[]> {
    const pages: MusicItem[] = [];
    let offset = 0;

    while (true) {
        const page = await read(() =>
            collectionSongsPage(kind, collectionId, NEXT_PAGE_SIZE, offset),
        );
        pages.push(...page.items);
        if (!hasNextLibraryPage(page)) break;

        const nextOffset = page.nextOffset ?? offset + page.items.length;
        if (nextOffset <= offset) break;
        offset = nextOffset;
    }

    return appendWithoutDuplicates(pages);
}

/** First element of the `useAllTracksFromLibrary` key. */
const SAVED_LIBRARY_KEY = "savedLibrarySongs";

/**
 * Every song in the Apple Music library as one cached read, from the copy the
 * library sync saves on the device (`initialized-songs-db.ts`), not from Apple
 * Music. Reading it costs no Apple requests. It is as fresh as the last sync,
 * and empty until a sync has saved one; a song it does not hold falls back to
 * a lookup by id wherever it is read.
 */
export function useAllTracksFromLibrary(enabled = true) {
    const { isConnected, isInitializing, sessionRevision } = useAppleMusic();
    const { account } = useAccount();
    const accountId = account?.id;
    const x = useSWR(
        enabled && isConnected && accountId
            ? ([SAVED_LIBRARY_KEY, accountId, sessionRevision] as const)
            : null,
        ([, userId]) => loadSavedLibrary(userId),
        {
            // a sync refreshes it in place (`refreshSavedLibrary`). until then
            // a new reader takes what is cached rather than reading it again
            revalidateIfStale: false,
            revalidateOnFocus: false,
            revalidateOnReconnect: false,
        },
    );
    useLibraryRefresh(x.mutate);
    const allLibraryTracks = x.data ?? EMPTY_SONGS;

    return {
        allLibraryTracks,
        libraryTracksById: libraryTrackIndex(allLibraryTracks),
        allLibraryTracksLoading: x.isLoading || isInitializing,
        allLibraryTracksErr: x.error,
        isLibraryConnected: isConnected,
    };
}

/**
 * Reloads the saved library into every cached `useAllTracksFromLibrary` read
 * for `accountId`, mounted or not. The library sync calls it after it saves.
 */
export async function refreshSavedLibrary(accountId: string) {
    await mutate(
        (key) =>
            Array.isArray(key) &&
            key[0] === SAVED_LIBRARY_KEY &&
            key[1] === accountId,
        () => loadSavedLibrary(accountId),
        { revalidate: false },
    );
}

/**
 * Turns song ids from the backend into Apple Music tracks, in the order they
 * were given.
 *
 * The cached library read resolves most ids without a request, and anything it
 * does not hold falls back to `getSongInfo`. Both steps index a track under
 * every id it carries, because a song id that crossed into the backend may be
 * the catalog id or the library id: Apple only attaches a catalog id to a
 * library row when it can resolve one, so the same song can reach `user_songs`
 * under either. Matching on one of them alone silently drops the song.
 *
 * The fallback also covers a song that is in a playlist but not in the library,
 * which the library read never sees at all.
 */
export function useTracksForSongIds(songIds: readonly string[]) {
    const {
        libraryTracksById,
        allLibraryTracksLoading,
        allLibraryTracksErr,
        isLibraryConnected,
    } = useAllTracksFromLibrary();
    const unresolvedIds = useMemo(
        () => songIds.filter((id) => !libraryTracksById.has(id)),
        [libraryTracksById, songIds],
    );
    const { songInfo, songInfoLoading, songInfoErr } =
        useSongInfo(unresolvedIds);
    const fetchedTracksById = useMemo(
        () => indexTracksById(songInfo),
        [songInfo],
    );
    const tracks = useMemo(
        () =>
            songIds.flatMap((id) => {
                const track =
                    libraryTracksById.get(id) ?? fetchedTracksById.get(id);
                return track ? [track] : [];
            }),
        [fetchedTracksById, libraryTracksById, songIds],
    );

    return {
        tracks,
        tracksLoading:
            tracks.length < songIds.length &&
            (allLibraryTracksLoading ||
                (unresolvedIds.length > 0 && songInfoLoading)),
        tracksErr: allLibraryTracksErr ?? songInfoErr,
        isLibraryConnected,
    };
}

/**
 * Like `useTracksForSongIds`, but for a list long enough that it should not all
 * be resolved at once: only the first `SONG_ID_PAGE_SIZE` ids are turned into
 * tracks, and `loadNextPage` adds the next page as the list scrolls. A new
 * `songIds` array starts over at one page, so keep it referentially stable.
 *
 * Rows only ever append. An id still being looked up ends `tracks` until its
 * answer arrives, an id Apple Music cannot see is left out, and two ids for the
 * same track show it once. See `@/lib/paged-tracks`.
 *
 * `resolveTracks` turns any ids into tracks on demand, for a caller that needs
 * ids the list has not reached yet, like a play queue. It reuses what is
 * already resolved and asks Apple Music once for the rest. If that ask fails it
 * returns what it already had rather than nothing.
 */
export function usePagedTracksForSongIds(
    songIds: readonly string[],
    /** False reads nothing, not even the library, for a caller with no list. */
    enabled = true,
    options: {
        /** Resolve a total independently of another caller's visible pages. */
        resolveAll?: boolean;
        /** Stored metadata can satisfy lookups without another Apple request. */
        knownTracks?: ReadonlyMap<string, MusicItem>;
    } = {},
) {
    const { isConnected, canReadCatalog } = useAppleMusic();
    const { resolveAll = false, knownTracks } = options;
    const {
        libraryTracksById,
        allLibraryTracksLoading,
        allLibraryTracksErr,
        isLibraryConnected,
    } = useAllTracksFromLibrary(enabled);
    // the page count belongs to one id list, so a new list starts at one page
    const [paging, setPaging] = useState({ songIds, pageCount: 1 });
    const pageCount = paging.songIds === songIds ? paging.pageCount : 1;
    const requestedCount = Math.min(
        enabled ? songIds.length : 0,
        resolveAll ? songIds.length : pageCount * SONG_ID_PAGE_SIZE,
    );
    // asking before the library has loaded would send Apple ids the library
    // is about to resolve, and then the chunks would change under the list
    const catalogIds = useMemo(
        () =>
            allLibraryTracksLoading
                ? EMPTY_SONG_IDS
                : catalogIdsToFetch(
                      songIds,
                      requestedCount,
                      (songId) =>
                          libraryTracksById.has(songId) ||
                          knownTracks?.has(songId) === true,
                      SONG_LOOKUP_BATCH_SIZE,
                  ),
        [
            allLibraryTracksLoading,
            libraryTracksById,
            knownTracks,
            requestedCount,
            songIds,
        ],
    );
    const { songInfo, songInfoLoading, songInfoErr } = useSongInfo(catalogIds);
    const fetchedTracksById = useMemo(
        () => indexTracksById(songInfo),
        [songInfo],
    );
    const pending = allLibraryTracksLoading || songInfoLoading;
    const { tracks, consumedCount } = useMemo(
        () =>
            resolvedTracks(
                songIds,
                requestedCount,
                (songId) =>
                    libraryTracksById.get(songId) ??
                    knownTracks?.get(songId) ??
                    fetchedTracksById.get(songId),
                trackIdentityKeys,
                pending,
            ),
        [
            fetchedTracksById,
            libraryTracksById,
            knownTracks,
            pending,
            requestedCount,
            songIds,
        ],
    );
    const loadNextPage = useCallback(() => {
        setPaging((current) => ({
            songIds,
            pageCount:
                (current.songIds === songIds ? current.pageCount : 1) + 1,
        }));
    }, [songIds]);
    const resolveTracks = useCallback(
        async (ids: readonly string[]) => {
            const known = (songId: string) =>
                libraryTracksById.get(songId) ??
                knownTracks?.get(songId) ??
                fetchedTracksById.get(songId);
            const missing = ids.filter((songId) => !known(songId));
            let fetched = new Map<string, MusicItem>();
            if (missing.length > 0 && canReadCatalog) {
                try {
                    fetched = indexTracksById(
                        await readSongInfo(isConnected, missing),
                    );
                } catch (error) {
                    // the tracks already resolved are still worth playing
                    logHandledError("Could not resolve songs to play", error);
                }
            }
            return uniqueBy(
                ids.flatMap((songId) => {
                    const track = known(songId) ?? fetched.get(songId);
                    return track ? [track] : [];
                }),
                trackIdentityKeys,
            );
        },
        [
            fetchedTracksById,
            isConnected,
            canReadCatalog,
            libraryTracksById,
            knownTracks,
        ],
    );

    return {
        tracks,
        /** How many ids from the top have been resolved or given up on. */
        loadedCount: consumedCount,
        tracksLoading: pending && tracks.length === 0 && requestedCount > 0,
        isLoadingNextPage: pending && tracks.length > 0,
        hasNextPage: requestedCount < songIds.length,
        loadNextPage,
        resolveTracks,
        tracksErr: allLibraryTracksErr ?? songInfoErr,
        isLibraryConnected,
    };
}

/**
 * Turns song ids into tracks: the library's first, which costs nothing once it
 * has loaded, then Apple Music for the rest. For one-off work like filling in
 * what the backend is missing, not for a list that renders as it scrolls.
 */
export function useTrackLookup(enabled = true) {
    const { isConnected, canReadCatalog } = useAppleMusic();
    const { libraryTracksById } = useAllTracksFromLibrary(enabled);
    return useCallback(
        async (songIds: readonly string[]) => {
            const found = new Map<string, MusicItem>();
            const missing: string[] = [];
            for (const songId of songIds) {
                const track = libraryTracksById.get(songId);
                if (track) found.set(songId, track);
                else missing.push(songId);
            }
            if (missing.length === 0 || !canReadCatalog) return found;
            for (const chunk of chunkValues(missing, SONG_LOOKUP_BATCH_SIZE)) {
                const fetched = indexTracksById(
                    await readSongInfo(isConnected, chunk),
                );
                for (const songId of chunk) {
                    const track = fetched.get(songId);
                    if (track) found.set(songId, track);
                }
            }
            return found;
        },
        [isConnected, canReadCatalog, libraryTracksById],
    );
}

/** How many songs one background request of a grouped list asks Apple for. */
const GROUPED_CHUNK_SIZE = SONG_LOOKUP_BATCH_SIZE;
/** How many of those requests run at once. */
const GROUPED_PARALLEL_CHUNKS = 2;
/** Tries a chunk gets before its songs are left out as ones Apple cannot find. */
const GROUPED_CHUNK_ATTEMPTS = 3;
const GROUPED_RETRY_DELAY_MS = 2000;
/** The most often a grouped list's answers are written to its store. */
const GROUPED_FLUSH_MS = 300;

type GroupedStore = {
    /** The Apple Music session these answers belong to. */
    sessionRevision: number;
    /** Tracks fetched from Apple, by every id they carry. */
    found: ReadonlyMap<string, MusicItem>;
    /** Ids looked up, found or not. A settled id is never asked about again. */
    settled: ReadonlySet<string>;
};

/**
 * Tracks for a grouped list, all of it, loaded once in the background and
 * kept for as long as the screen is open. Opening or closing a group only
 * reads what is here, so it never reloads the groups already showing.
 *
 * The library resolves most songs for free; the rest are asked of Apple 300
 * at a time, two requests at once, walking the groups top down from
 * `startGroup` (`nextGroupedChunk`). The caller moves `startGroup` to a group
 * the user opens, so it is next, and the walk carries on from there. Each
 * chunk's songs go to `afterChunk` once they are in, to warm their tags. Songs
 * the caller already has, `known`, take their turn but are never asked of
 * Apple.
 *
 * A failed request is tried again after a pause, three times in all, and
 * then those songs are left out like ones Apple has no entry for. A request
 * Apple refused for too many requests waits for the Apple Music pause to end
 * instead, and does not count as one of the three.
 */
export function useGroupedTrackLoader({
    groups,
    startGroup,
    enabled,
    afterChunk,
    known,
}: {
    groups: readonly (readonly string[])[] | null;
    startGroup: number;
    enabled: boolean;
    /** Called with each chunk's song ids, as their tags are kept, once it is in. */
    afterChunk?: (songIds: string[]) => Promise<void>;
    /**
     * Songs the caller already has a full track for, like the backend's
     * stored rows, which are never asked of Apple. They still pass through
     * `afterChunk` in their turn.
     */
    known?: (songId: string) => boolean;
}) {
    const { isConnected, canReadCatalog, sessionRevision } = useAppleMusic();
    const { libraryTracksById, allLibraryTracksLoading, allLibraryTracksErr } =
        useAllTracksFromLibrary(enabled);
    const [store, setStore] = useState<GroupedStore>(() => ({
        sessionRevision,
        found: new Map(),
        settled: new Set(),
    }));
    // a new Apple Music session starts over
    const current =
        store.sessionRevision === sessionRevision
            ? store
            : { sessionRevision, found: EMPTY_FOUND, settled: EMPTY_SETTLED };
    const latestRevision = useRef(sessionRevision);
    useEffect(() => {
        latestRevision.current = sessionRevision;
    }, [sessionRevision]);
    const inFlight = useRef(new Set<string>());
    // what the store will hold once React applies it, read by the scheduler.
    // the store itself is state, and a scheduling pass from an earlier render
    // can run after a chunk has left `inFlight` but before the store shows it
    // settled, which would ask for the chunk again
    const settledNow = useRef<{ revision: number; ids: Set<string> }>({
        revision: sessionRevision,
        ids: new Set(),
    });
    const attempts = useRef(new Map<string, number>());
    const running = useRef(0);
    const mounted = useRef(true);
    // starts the next chunks. the scheduling effect points it at its own
    // pass, and a chunk calls it when it finishes, so the walk carries on
    // without re-rendering the screen once per chunk
    const pump = useRef<() => void>(NO_PUMP);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    // answers wait here and go to the store together, at most every
    // `GROUPED_FLUSH_MS`, so a big list filling in re-renders a few times a
    // second rather than once per chunk. the first answer after a quiet spell
    // goes straight in, so a group just opened shows its songs at once
    const pending = useRef<{
        revision: number;
        found: Map<string, MusicItem>;
        settled: string[];
    }>({ revision: sessionRevision, found: new Map(), settled: [] });
    const lastFlush = useRef(0);
    const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const flush = useCallback(() => {
        flushTimer.current = null;
        lastFlush.current = Date.now();
        const batch = pending.current;
        if (batch.settled.length === 0 || !mounted.current) return;
        pending.current = {
            revision: batch.revision,
            found: new Map(),
            settled: [],
        };
        setStore((previous) => {
            const same = previous.sessionRevision === batch.revision;
            const found = new Map(same ? previous.found : []);
            for (const [songId, track] of batch.found) found.set(songId, track);
            const settled = new Set(same ? previous.settled : []);
            for (const songId of batch.settled) settled.add(songId);
            return { sessionRevision: batch.revision, found, settled };
        });
    }, []);
    const scheduleFlush = useCallback(() => {
        if (flushTimer.current) return;
        const wait = lastFlush.current + GROUPED_FLUSH_MS - Date.now();
        if (wait <= 0) flush();
        else flushTimer.current = setTimeout(flush, wait);
    }, [flush]);
    useEffect(
        () => () => {
            if (flushTimer.current) clearTimeout(flushTimer.current);
        },
        [],
    );

    useEffect(() => {
        if (!enabled || !groups || !canReadCatalog || allLibraryTracksLoading) {
            return;
        }
        if (settledNow.current.revision !== sessionRevision) {
            settledNow.current = { revision: sessionRevision, ids: new Set() };
        }
        if (pending.current.revision !== sessionRevision) {
            pending.current = {
                revision: sessionRevision,
                found: new Map(),
                settled: [],
            };
        }
        const settled = settledNow.current.ids;
        const run = () => {
            while (running.current < GROUPED_PARALLEL_CHUNKS) {
                const chunk = nextGroupedChunk(
                    groups,
                    startGroup,
                    (songId) =>
                        settled.has(songId) || inFlight.current.has(songId),
                    GROUPED_CHUNK_SIZE,
                );
                if (chunk.length === 0) break;
                for (const songId of chunk) inFlight.current.add(songId);
                running.current += 1;
                void (async () => {
                    const toFetch = chunk.filter(
                        (songId) =>
                            !libraryTracksById.has(songId) && !known?.(songId),
                    );
                    let fetched = new Map<string, MusicItem>();
                    let failed = false;
                    let rateLimited = false;
                    if (toFetch.length > 0) {
                        try {
                            fetched = indexTracksById(
                                await readSongInfo(isConnected, toFetch),
                            );
                        } catch (error) {
                            logHandledError(
                                "Could not load songs for a grouped list",
                                error,
                            );
                            failed = true;
                            rateLimited = isAppleMusicRateLimitError(error);
                        }
                    }
                    // a rate limit is no fault of these songs, so it does not
                    // use up their tries. the chunk waits the pause out below
                    const tries =
                        (attempts.current.get(chunk[0]) ?? 0) +
                        (rateLimited ? 0 : 1);
                    const settle = !failed || tries >= GROUPED_CHUNK_ATTEMPTS;
                    // an answer from a session that has since been replaced is
                    // dropped. the new session asks again
                    const current = latestRevision.current === sessionRevision;
                    if (settle && current) {
                        for (const songId of chunk) settled.add(songId);
                    }
                    if (settle && mounted.current && current) {
                        for (const [songId, track] of fetched) {
                            pending.current.found.set(songId, track);
                        }
                        pending.current.settled.push(...chunk);
                        scheduleFlush();
                    }
                    if (settle) {
                        // the ids their tags are kept under: a track's catalog
                        // id, or the id itself for a song the caller knows
                        const tagIds = chunk.map((songId) => {
                            const track =
                                libraryTracksById.get(songId) ??
                                fetched.get(songId);
                            return track
                                ? (track.catalogId ?? track.id)
                                : songId;
                        });
                        // one chunk's tags at a time per slot, so a large list
                        // never sends the backend a burst
                        try {
                            await afterChunk?.(tagIds);
                        } catch {
                            // the rows ask again for anything this missed
                        }
                    } else {
                        attempts.current.set(chunk[0], tries);
                        const delay = rateLimited
                            ? appleMusicPauseRemainingMs() +
                              GROUPED_RETRY_DELAY_MS
                            : GROUPED_RETRY_DELAY_MS;
                        await new Promise((resolve) =>
                            setTimeout(resolve, delay),
                        );
                    }
                    for (const songId of chunk) inFlight.current.delete(songId);
                    running.current -= 1;
                    if (mounted.current) pump.current();
                })();
            }
        };
        pump.current = run;
        run();
        return () => {
            if (pump.current === run) pump.current = NO_PUMP;
        };
    }, [
        afterChunk,
        allLibraryTracksLoading,
        enabled,
        groups,
        canReadCatalog,
        isConnected,
        known,
        libraryTracksById,
        scheduleFlush,
        sessionRevision,
        startGroup,
    ]);

    const found = current.found;
    const settled = current.settled;
    const trackFor = useCallback(
        (songId: string) => libraryTracksById.get(songId) ?? found.get(songId),
        [found, libraryTracksById],
    );
    const isSettled = useCallback(
        (songId: string) =>
            libraryTracksById.has(songId) || settled.has(songId),
        [libraryTracksById, settled],
    );

    return {
        trackFor,
        isSettled,
        /** Nothing can be shown until the library, which most songs come from, is in. */
        libraryLoading: enabled && allLibraryTracksLoading,
        tracksErr: allLibraryTracksErr,
    };
}

const EMPTY_FOUND: ReadonlyMap<string, MusicItem> = new Map();
const NO_PUMP = () => {};
const EMPTY_SETTLED: ReadonlySet<string> = new Set();

// Weak keys release old library snapshots after a refresh or account change.
const libraryIndexes = new WeakMap<
    readonly MusicItem[],
    ReadonlyMap<string, MusicItem>
>();
function libraryTrackIndex(tracks: readonly MusicItem[]) {
    let index = libraryIndexes.get(tracks);
    if (!index) {
        index = indexTracksById(tracks);
        libraryIndexes.set(tracks, index);
    }
    return index;
}

/** Indexes tracks under every id they carry, so either keyspace finds them. */
export function indexTracksById(tracks: readonly MusicItem[]) {
    const tracksById = new Map<string, MusicItem>();
    for (const track of tracks) {
        for (const id of [track.id, track.catalogId, track.libraryId]) {
            if (id) tracksById.set(id, track);
        }
    }
    return tracksById;
}

/** Returns the user's paginated library albums. */
export function useLibraryAlbums(enabled = true) {
    const { isConnected, isInitializing, sessionRevision } = useAppleMusic();
    const page = usePagedLibraryResult(
        (offset, limit) =>
            enabled && isConnected
                ? ([
                      "MusicKit.getLibraryAlbums",
                      sessionRevision,
                      limit,
                      offset,
                  ] as const)
                : null,
        ([, , limit, offset]: CollectionPageKey) =>
            MusicKit.getLibraryAlbums({ limit, offset }),
    );

    return {
        albums: page.items,
        albumsLoading: page.isLoading || isInitializing,
        albumsLoadingNextPage: page.isLoadingNextPage,
        loadNextAlbumPage: page.loadNextPage,
        hasNextAlbumPage: page.hasNextPage,
        albumsErr: page.error,
    };
}

/** Returns the user's paginated library playlists. */
/** Returns the user's paginated library artists. */
export function useLibraryArtists(enabled = true) {
    const { isConnected, isInitializing, sessionRevision } = useAppleMusic();
    const page = usePagedLibraryResult<LibraryArtistPageKey, ArtistItem>(
        (offset) =>
            enabled && isConnected
                ? ([
                      "MusicKit.getLibraryArtists",
                      sessionRevision,
                      MUSIC_LIST_PAGE_SIZE,
                      offset,
                  ] as const)
                : null,
        (key: LibraryArtistPageKey) => {
            const [, , limit, offset] = key;
            return MusicKit.getLibraryArtists({ limit, offset });
        },
    );

    return {
        artists: page.items,
        artistsLoading: page.isLoading || isInitializing,
        artistsLoadingNextPage: page.isLoadingNextPage,
        loadNextArtistsPage: page.loadNextPage,
        hasNextArtistsPage: page.hasNextPage,
        artistsErr: page.error,
    };
}

/**
 * Catalog artists matching a term. Unlike the two song searches, this takes the
 * term as an argument rather than holding it: the caller already owns the
 * submitted term, and a second copy in here would be one more thing to keep in
 * sync. One page only, because the results render as a rail.
 */
export function useCatalogArtistSearch(term?: string, enabled = true) {
    const { canReadCatalog, isInitializing, sessionRevision } = useAppleMusic();
    const normalizedTerm = term?.trim();
    const key =
        enabled && canReadCatalog && normalizedTerm
            ? ([
                  "MusicKit.catalogArtistSearch",
                  sessionRevision,
                  normalizedTerm,
                  ARTIST_SEARCH_LIMIT,
              ] as const)
            : null;
    const x = useSWR<SearchResult>(key, () =>
        read(() =>
            MusicKit.catalogSearch(normalizedTerm!, ["artists"], {
                limit: ARTIST_SEARCH_LIMIT,
            }),
        ),
    );

    return {
        artists: x.data?.artists ?? EMPTY_ARTISTS,
        artistsLoading: x.isLoading || isInitializing,
        artistsErr: x.error,
    };
}

/** The library counterpart to `useCatalogArtistSearch`. Same surface. */
export function useLibraryArtistSearch(term?: string, enabled = true) {
    const { isConnected, isInitializing, sessionRevision } = useAppleMusic();
    const normalizedTerm = term?.trim();
    const key =
        enabled && isConnected && normalizedTerm
            ? ([
                  "MusicKit.searchLibraryArtists",
                  sessionRevision,
                  normalizedTerm,
                  ARTIST_SEARCH_LIMIT,
              ] as const)
            : null;
    const x = useSWR<ArtistResult>(key, () =>
        read(() =>
            MusicKit.searchLibraryArtists(normalizedTerm!, {
                limit: ARTIST_SEARCH_LIMIT,
            }),
        ),
    );

    return {
        artists: x.data?.items ?? EMPTY_ARTISTS,
        artistsLoading: x.isLoading || isInitializing,
        artistsErr: x.error,
    };
}

export function useUserPlaylists(enabled = true) {
    const { isConnected, isInitializing, sessionRevision } = useAppleMusic();
    const page = usePagedLibraryResult(
        (offset, limit) =>
            enabled && isConnected
                ? ([
                      "MusicKit.getUserPlaylists",
                      sessionRevision,
                      limit,
                      offset,
                  ] as const)
                : null,
        ([, , limit, offset]: CollectionPageKey) =>
            MusicKit.getUserPlaylists({ limit, offset }),
    );

    return {
        playlists: page.items,
        playlistsLoading: page.isLoading || isInitializing,
        playlistsLoadingNextPage: page.isLoadingNextPage,
        loadNextPlaylistPage: page.loadNextPage,
        hasNextPlaylistPage: page.hasNextPage,
        playlistsErr: page.error,
    };
}

/**
 * Returns the paginated songs inside one library album or playlist. Callers
 * pass the kind rather than picking a hook, so a screen that renders either
 * does not have to branch.
 */
export function useCollectionSongs(
    kind: LibraryCollectionKind,
    collectionId?: string,
) {
    const { isConnected, canReadCatalog, isInitializing, sessionRevision } =
        useAppleMusic();
    const page = usePagedLibraryResult(
        (offset, limit) =>
            canReadCatalog &&
            collectionId &&
            isReadable(isConnected, collectionId)
                ? collectionSongsKey(
                      sessionRevision,
                      kind,
                      collectionId,
                      limit,
                      offset,
                  )
                : null,
        // a page prefetched on press-in is already on its way; join it
        (key: CollectionSongsPageKey) =>
            prefetching.get(unstable_serialize(key)) ??
            fetchCollectionSongs(key),
    );

    return {
        tracks: page.items,
        tracksLoading: page.isLoading || isInitializing,
        tracksLoadingNextPage: page.isLoadingNextPage,
        loadNextCollectionPage: page.loadNextPage,
        hasNextCollectionPage: page.hasNextPage,
        tracksErr: page.error,
    };
}

function collectionSongsKey(
    sessionRevision: number,
    kind: LibraryCollectionKind,
    collectionId: string,
    limit: number,
    offset: number,
): CollectionSongsPageKey {
    return [
        "MusicKit.getCollectionSongs",
        sessionRevision,
        kind,
        collectionId,
        limit,
        offset,
    ] as const;
}

function fetchCollectionSongs([
    ,
    ,
    kind,
    id,
    limit,
    offset,
]: CollectionSongsPageKey) {
    return collectionSongsPage(kind, id, limit, offset);
}

function collectionSongsPage(
    kind: LibraryCollectionKind,
    id: string,
    limit: number,
    offset: number,
) {
    return kind === "album"
        ? MusicKit.getAlbumSongs(id, { limit, offset })
        : MusicKit.getPlaylistSongs(id, { limit, offset });
}

/** First pages requested on press-in and not landed yet, by cache key. */
const prefetching = new Map<string, Promise<PagedResult<MusicItem>>>();

/**
 * Starts loading a collection's first page as a finger lands on it, so the
 * request is underway during the tap and the screen's open. The page lands in
 * the cache under the same key `useCollectionSongs` asks for, and a screen
 * that mounts while it is still in flight joins that request rather than
 * sending its own.
 */
export function usePrefetchCollectionSongs() {
    const { isConnected, canReadCatalog, sessionRevision } = useAppleMusic();
    const { cache, mutate } = useSWRConfig();
    return useCallback(
        (collection: MusicItem) => {
            // the same kind and id the screen will open with
            const { kind, id } = collectionRoute(collection).params;
            if (!canReadCatalog || !id || !isReadable(isConnected, id)) {
                return;
            }
            if (kind !== "album" && kind !== "playlist") return;
            const key = collectionSongsKey(
                sessionRevision,
                kind,
                id,
                FIRST_PAGE_SIZE,
                0,
            );
            const cacheKey = unstable_serialize(key);
            if (
                cache.get(cacheKey)?.data !== undefined ||
                prefetching.has(cacheKey)
            ) {
                return;
            }
            const request = read(() => fetchCollectionSongs(key));
            prefetching.set(cacheKey, request);
            void (async () => {
                try {
                    await mutate(key, await request, { revalidate: false });
                } catch {
                    // the screen's own read reports it
                } finally {
                    prefetching.delete(cacheKey);
                }
            })();
        },
        [cache, canReadCatalog, isConnected, mutate, sessionRevision],
    );
}

/**
 * `useCollectionSongs` for `collectionId`, or for `fallbackId` once that one
 * fails or comes back empty. `collectionId` in the result is the one shown.
 */
export function useCollectionSongsOrFallback(
    kind: LibraryCollectionKind,
    collectionId?: string,
    fallbackId?: string,
) {
    const primary = useCollectionSongs(kind, collectionId);
    const missing =
        fallbackId != null &&
        !primary.tracksLoading &&
        (primary.tracksErr != null || primary.tracks.length === 0);
    const fallback = useCollectionSongs(kind, missing ? fallbackId : undefined);
    return missing
        ? { ...fallback, collectionId: fallbackId }
        : { ...primary, collectionId };
}

/**
 * Returns and updates the cached favorite status for one Apple Music song.
 *
 * A change that Apple Music accepts is also logged as a `song_favorited` or
 * `song_unfavorited` event, which is how the backend's Favorited activity tag
 * learns about it. Apple Music owns favorites, so a change made outside Cadenza
 * never reaches that tag. `songId` should be the id tags use,
 * `catalogId ?? id`, so the tag lands on the same song.
 */
export function useSongFavoriteStatus(songId?: string) {
    const { isConnected, isInitializing, sessionRevision } = useAppleMusic();
    const writeFavorite = useSongFavoriteWriter(sessionRevision);
    const key =
        isConnected && songId ? songFavoriteKey(sessionRevision, songId) : null;
    const x = useSWR<SongFavoriteStatus>(key, () =>
        read(() => MusicKit.getSongFavoriteStatus(songId!)),
    );

    async function setSongFavoriteStatus(
        isFavorite: boolean,
    ): Promise<SongFavoriteStatus> {
        if (!songId) throw new Error("A song ID is required.");

        return writeFavorite(songId, isFavorite);
    }

    return {
        favoriteStatus: x.data,
        favoriteStatusLoading: x.isLoading || isInitializing,
        favoriteStatusErr: x.error,
        setSongFavoriteStatus,
    };
}

const FAVORITE_BATCH_KEY = "MusicKit.songFavoriteStatuses";
const runFavoriteRequest = limitConcurrency(4);
type SelectedFavorite = { id: string; isFavorite: boolean };
const pendingFavoriteReads = new Map<
    string,
    Promise<SongFavoriteStatus | undefined>
>();
const favoriteReadTimes = new Map<string, number>();
const FAVORITE_READ_TTL_MS = 30_000;

function songFavoriteKey(sessionRevision: number, songId: string) {
    return ["MusicKit.getSongFavoriteStatus", sessionRevision, songId] as const;
}

function useSongFavoriteWriter(sessionRevision: number) {
    const { recordEvent } = useListeningEvents();
    const { mutate } = useSWRConfig();

    return async (songId: string, isFavorite: boolean) => {
        const key = songFavoriteKey(sessionRevision, songId);
        const nextStatus = await mutate(
            key,
            MusicKit.setSongFavoriteStatus(songId, isFavorite),
            {
                optimisticData: { isFavorite },
                rollbackOnError: true,
                populateCache: true,
                revalidate: false,
            },
        );
        if (!nextStatus) {
            throw new Error("Apple Music did not return a favorite status.");
        }
        await mutate<SelectedFavorite[]>(
            (key) =>
                Array.isArray(key) &&
                key[0] === FAVORITE_BATCH_KEY &&
                key[1] === sessionRevision &&
                Array.isArray(key[2]) &&
                key[2].includes(songId),
            (current) =>
                current?.map((song) =>
                    song.id === songId
                        ? { ...song, isFavorite: nextStatus.isFavorite }
                        : song,
                ),
            { revalidate: false },
        );
        try {
            await recordEvent(
                nextStatus.isFavorite ? "song_favorited" : "song_unfavorited",
                songId,
            );
        } catch (error) {
            // the favorite itself went through; only the activity tag misses it
            logHandledError("Recording a favorite change failed", error);
        }
        return nextStatus;
    };
}

/** Favorite status for a selection. Failed lookups never imply unfavorited. */
export function useSelectedSongFavorites(
    songIds: readonly string[],
    enabled: boolean,
) {
    const { isConnected, sessionRevision } = useAppleMusic();
    const { cache, mutate } = useSWRConfig();
    const writeFavorite = useSongFavoriteWriter(sessionRevision);

    async function readFavorite(id: string) {
        const key = songFavoriteKey(sessionRevision, id);
        const serialized = unstable_serialize(key);
        const cached = cache.get(serialized)?.data as
            | SongFavoriteStatus
            | undefined;
        if (
            cached &&
            Date.now() - (favoriteReadTimes.get(serialized) ?? 0) <
                FAVORITE_READ_TTL_MS
        )
            return cached;
        const pending = pendingFavoriteReads.get(serialized);
        if (pending) return pending;
        const request = mutate<SongFavoriteStatus>(
            key,
            () =>
                runFavoriteRequest(() =>
                    read(() => MusicKit.getSongFavoriteStatus(id)),
                ),
            { revalidate: false },
        );
        pendingFavoriteReads.set(serialized, request);
        try {
            const status = await request;
            if (status) favoriteReadTimes.set(serialized, Date.now());
            // A write may have superseded the read while it was in flight.
            return (
                (cache.get(serialized)?.data as
                    | SongFavoriteStatus
                    | undefined) ?? status
            );
        } finally {
            pendingFavoriteReads.delete(serialized);
        }
    }

    const x = useSWR(
        enabled && isConnected && songIds.length
            ? ([FAVORITE_BATCH_KEY, sessionRevision, songIds] as const)
            : null,
        async ([, , ids]) => {
            const statuses = await Promise.allSettled(ids.map(readFavorite));
            return ids.flatMap((id, index) => {
                const status = statuses[index];
                return status?.status === "fulfilled" && status.value
                    ? [{ id, isFavorite: status.value.isFavorite }]
                    : [];
            });
        },
    );
    const favorites =
        x.data?.filter((song) => song.isFavorite).map((song) => song.id) ?? [];
    const nonFavorites =
        x.data?.filter((song) => !song.isFavorite).map((song) => song.id) ?? [];

    async function setSelectedFavorites(isFavorite: boolean) {
        const ids = isFavorite ? nonFavorites : favorites;
        const results = await Promise.allSettled(
            ids.map((id) =>
                runFavoriteRequest(() => writeFavorite(id, isFavorite)),
            ),
        );
        const failure = results.find((result) => result.status === "rejected");
        if (failure) throw failure.reason;
    }
    return {
        canFavorite: nonFavorites.length > 0,
        canUnfavorite: favorites.length > 0,
        setSelectedFavorites,
    };
}

function collectionFavoriteKind(
    kind: LibraryCollectionKind,
): CollectionFavoriteKind {
    return kind === "album" ? "albums" : "playlists";
}

function collectionFavoriteKey(
    sessionRevision: number,
    kind: CollectionFavoriteKind,
    collectionId: string,
) {
    return [
        "MusicKit.getCollectionFavoriteStatus",
        sessionRevision,
        kind,
        collectionId,
    ] as const;
}

export function useCollectionFavoriteWriter() {
    const { refreshLibrary, sessionRevision } = useAppleMusic();
    const { mutate } = useSWRConfig();
    return useCallback(
        async (
            kind: LibraryCollectionKind,
            collectionId: string,
            isFavorite: boolean,
        ) => {
            const apiKind = collectionFavoriteKind(kind);
            const status = await mutate<FavoriteStatus>(
                collectionFavoriteKey(sessionRevision, apiKind, collectionId),
                MusicKit.setCollectionFavoriteStatus(
                    apiKind,
                    collectionId,
                    isFavorite,
                ),
                {
                    optimisticData: { isFavorite },
                    rollbackOnError: true,
                    populateCache: true,
                    revalidate: false,
                },
            );
            if (!status) {
                throw new Error(
                    "Apple Music did not return a favorite status.",
                );
            }
            if (kind === "album") refreshLibrary();
            return status;
        },
        [mutate, refreshLibrary, sessionRevision],
    );
}

/** Returns and updates the cached favorite status for one album or playlist. */
export function useCollectionFavoriteStatus(
    kind: LibraryCollectionKind,
    collectionId?: string,
) {
    const { isConnected, isInitializing, sessionRevision } = useAppleMusic();
    const writeFavorite = useCollectionFavoriteWriter();
    const apiKind = collectionFavoriteKind(kind);
    const key =
        isConnected && collectionId
            ? collectionFavoriteKey(sessionRevision, apiKind, collectionId)
            : null;
    const x = useSWR<FavoriteStatus>(key, () =>
        read(() =>
            MusicKit.getCollectionFavoriteStatus(apiKind, collectionId!),
        ),
    );

    async function setCollectionFavoriteStatus(
        isFavorite: boolean,
    ): Promise<FavoriteStatus> {
        if (!collectionId) throw new Error("A collection ID is required.");

        return writeFavorite(kind, collectionId, isFavorite);
    }

    return {
        favoriteStatus: x.data,
        favoriteStatusLoading: x.isLoading || isInitializing,
        favoriteStatusErr: x.error,
        setCollectionFavoriteStatus,
    };
}

/** Returns metadata (title, artwork, share URL) for the album or playlist itself. */
export function useCollectionInfo(
    kind: LibraryCollectionKind,
    collectionId?: string,
) {
    const ids = useMemo(
        () => (collectionId ? [collectionId] : NO_IDS),
        [collectionId],
    );
    const { collections, collectionsLoading, collectionsErr } =
        useCollectionsInfo(kind, ids);

    return {
        collection: collections[0],
        collectionLoading: collectionsLoading,
        collectionErr: collectionsErr,
    };
}

/**
 * Returns metadata for many albums or playlists in one request, in the order
 * asked, minus any Apple Music could not find. Ids may be catalog or library.
 */
export function useCollectionsInfo(
    kind: LibraryCollectionKind,
    collectionIds: readonly string[],
) {
    const { isConnected, canReadCatalog, isInitializing, sessionRevision } =
        useAppleMusic();
    const apiKind = collectionFavoriteKind(kind);
    const ids = readableIds(isConnected, collectionIds);
    const key =
        canReadCatalog && ids.length > 0
            ? ([
                  "MusicKit.getCollectionInfo",
                  sessionRevision,
                  apiKind,
                  ...ids,
              ] as const)
            : null;
    const x = useSWR<MusicItem[]>(key, () =>
        read(() => MusicKit.getCollectionInfo(apiKind, [...ids])),
    );

    return {
        collections: x.data ?? EMPTY_COLLECTIONS,
        collectionsLoading: x.isLoading || isInitializing,
        collectionsErr: x.error,
    };
}

const NO_IDS: readonly string[] = [];
const EMPTY_COLLECTIONS: MusicItem[] = [];

/**
 * One catalog search per term, of one type, all under one cache key. A null
 * term searches nothing and answers null in its place, so results line up with
 * the terms. Results are cached for the session: a name finds the same catalog
 * resource every time.
 */
export function useCatalogSearches(
    type: "artists" | "albums",
    terms: readonly (string | null)[],
) {
    const { canReadCatalog, isInitializing, sessionRevision } = useAppleMusic();
    const key =
        canReadCatalog && terms.some(Boolean)
            ? ([
                  "MusicKit.catalogSearches",
                  sessionRevision,
                  type,
                  ...terms,
              ] as const)
            : null;
    const x = useSWRImmutable<(SearchResult | null)[]>(key, () =>
        Promise.all(
            terms.map((term) =>
                term
                    ? read(() =>
                          MusicKit.catalogSearch(term, [type], { limit: 10 }),
                      )
                    : null,
            ),
        ),
    );

    return {
        searches: x.data ?? null,
        searchesLoading: x.isLoading || isInitializing,
    };
}

/**
 * Returns name and artwork for many artists in one request, in the order
 * asked, minus any Apple Music could not find. Ids may be catalog or library.
 */
export function useArtistsInfo(artistIds: readonly string[]) {
    const { isConnected, canReadCatalog, isInitializing, sessionRevision } =
        useAppleMusic();
    const ids = readableIds(isConnected, artistIds);
    const key =
        canReadCatalog && ids.length > 0
            ? (["MusicKit.getArtistsInfo", sessionRevision, ...ids] as const)
            : null;
    const x = useSWR<ArtistItem[]>(key, () =>
        read(() => MusicKit.getArtistsInfo([...ids])),
    );

    return {
        artists: x.data ?? EMPTY_ARTISTS,
        artistsLoading: x.isLoading || isInitializing,
        artistsErr: x.error,
    };
}

/**
 * Resolves the catalog artists credited on a song. Separate from `useArtist`
 * because the song only knows ids, and the menu needs to know whether there is
 * an artist to open before it has to load one.
 */
export function useSongArtists(songId?: string) {
    const { isConnected, canReadCatalog, isInitializing, sessionRevision } =
        useAppleMusic();
    const key =
        canReadCatalog && songId && isReadable(isConnected, songId)
            ? (["MusicKit.getSongArtists", sessionRevision, songId] as const)
            : null;
    const x = useSWRImmutable<string[]>(key, () =>
        read(() => MusicKit.getSongArtists(songId!)),
    );

    return {
        artistIds: x.data,
        artistIdsLoading: x.isLoading || isInitializing,
        artistIdsErr: x.error,
    };
}

/** Resolves an untyped post topic with a bounded read and explicit error state. */
export function useMusicTopic(id?: string, enabled = true) {
    const { canReadCatalog, isInitializing, sessionRevision } = useAppleMusic();
    const result = useSWR(
        enabled && id && canReadCatalog
            ? (["MusicKit.resolveTopic", sessionRevision, id] as const)
            : null,
        ([, , topicId]) =>
            resolveMusicTopic(
                topicId,
                (ids) => readSongsById(ids),
                (artistId) => read(() => MusicKit.getArtist(artistId)),
            ),
        {
            errorRetryCount: 0,
            onError: (error) =>
                logHandledError(`MusicKit.resolveTopic ${id}`, error),
        },
    );
    return {
        resolvedTopic: result.data,
        topicLoading:
            enabled && Boolean(id) && (result.isLoading || isInitializing),
        topicError: result.error,
        retryTopic: () => {
            void result.mutate();
        },
    };
}

/** Returns one catalog artist with their top songs and albums. */
export function useArtist(artistId?: string) {
    const { canReadCatalog, isInitializing, sessionRevision } = useAppleMusic();
    const key =
        canReadCatalog && artistId
            ? (["MusicKit.getArtist", sessionRevision, artistId] as const)
            : null;
    const x = useSWRImmutable<ArtistDetail>(key, () =>
        read(() => MusicKit.getArtist(artistId!)),
    );

    return {
        artist: x.data,
        artistLoading: x.isLoading || isInitializing,
        artistErr: x.error,
    };
}

/** Warm the same artist data, tint, and image caches the destination uses. */
export function useArtistPreview(artistId?: string) {
    const { artist } = useArtist(artistId);
    useArtworkTint(artist);
    const thumbnail = artist?.artworkUrlSmall;
    const hero = artist?.artworkUrl;
    useSWRImmutable(
        thumbnail || hero ? ["Artist.previewArtwork", thumbnail, hero] : null,
        async () => {
            const urls = [thumbnail, hero].filter((url): url is string =>
                Boolean(url),
            );
            return await Image.prefetch(urls, "memory-disk");
        },
    );
}

/**
 * Playlist writes. Both invalidate every cached playlist read, because adding
 * a track changes a playlist's track count and creating one changes the list
 * itself.
 */
export function usePlaylistMutations() {
    const { mutate } = useSWRConfig();

    function invalidatePlaylists() {
        return mutate(
            (key) =>
                Array.isArray(key) &&
                (key[0] === "MusicKit.getUserPlaylists" ||
                    key[0] === "MusicKit.getCollectionSongs"),
            undefined,
            { revalidate: true },
        );
    }

    async function addSongsToPlaylist(
        playlistId: string,
        songIds: readonly string[],
    ) {
        await MusicKit.addSongsToPlaylist(playlistId, songIds);
        await invalidatePlaylists();
    }

    async function createPlaylist(name: string, songIds: readonly string[]) {
        const playlist = await MusicKit.createPlaylist(name, songIds);
        await invalidatePlaylists();
        return playlist;
    }

    return { addSongsToPlaylist, createPlaylist };
}

function hasNextLibraryPage(page?: PagedResult<{ id: string }> | null) {
    return Boolean(page?.items.length && page.hasNextPage);
}

function hasNextSearchPage(page?: SearchResult | null) {
    return Boolean(page?.songs.length && page.hasNextSongs);
}

function appendWithoutDuplicates<Item extends { id: string }>(items: Item[]) {
    const seenIDs = new Set<string>();
    return items.filter((item) => {
        if (seenIDs.has(item.id)) return false;
        seenIDs.add(item.id);
        return true;
    });
}

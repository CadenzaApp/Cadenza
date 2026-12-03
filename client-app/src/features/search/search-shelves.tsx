import type { MusicItem } from "@apple-musickit";
import Ionicons from "@expo/vector-icons/Ionicons";
import type { Href } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";

import { CollectionListItem } from "@/components/custom/collection-list";
import { ErrorNotice } from "@/components/custom/error-notice";
import { MusicListItemSkeleton } from "@/components/custom/music-list/music-list-item";
import { PagedCarousel } from "@/components/custom/paged-carousel";
import { toPages } from "@/components/custom/paged-carousel-pages";
import { useSortedUserTags, useTagTiles } from "@/components/custom/tag-shelf";
import { Text } from "@/components/ui/text";
import {
    DeleteSavedQueryDialog,
    SavedQueryRow,
    useQueryTagNames,
} from "@/features/library/saved-queries-view";
import {
    SharedPlaylistRow,
    useSharedPlaylistArtwork,
} from "@/features/shared-playlists/SharedPlaylistsScreen";
import { useUserPlaylists } from "@/lib/musickit-hooks";
import { useOpenScreen } from "@/lib/open-screen";
import { describeQuery } from "@/lib/query-json";
import { useSavedQueries, type SavedQuery } from "@/lib/routes/saved-queries";
import {
    useSharedPlaylists,
    type SharedPlaylistSummary,
} from "@/lib/routes/shared-playlists";
import { useAppTheme } from "@/lib/theme";
import { useMusicAccess } from "@/lib/use-music-access";

/** Tag tiles on one page, three rows of two. */
const TAGS_PER_PAGE = 6;
/** Query or playlist rows on one page. */
const ROWS_PER_PAGE = 3;
/** Pages a shelf turns through. The heading opens the rest. */
const MAX_PAGES = 6;
/**
 * Each shelf's first turn waits this much longer than the one above it, so
 * the three never turn at the same moment.
 */
const STAGGER_MS = 2000;

const NO_QUERIES: SavedQuery[] = [];
const NO_SHARED: SharedPlaylistSummary[] = [];
const NO_PLAYLISTS: MusicItem[] = [];

const pageKey = (_page: unknown, index: number) => String(index);

/**
 * A shelf's title with a chevron after it. The whole line is the button, and
 * it opens the shelf's full page.
 */
function ShelfHeading({
    title,
    onPress,
}: {
    title: string;
    onPress: () => void;
}) {
    const { mutedForeground } = useAppTheme().colors;
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${title}, see all`}
            onPress={onPress}
            hitSlop={8}
            className="mx-5 mb-3 flex-row items-center gap-1 self-start active:opacity-60"
        >
            <Text className="text-xl font-bold text-foreground">{title}</Text>
            <Ionicons
                name="chevron-forward"
                size={20}
                color={mutedForeground}
            />
        </Pressable>
    );
}

function EmptyShelf({ text }: { text: string }) {
    return <Text className="px-5 text-sm text-muted-foreground">{text}</Text>;
}

function SkeletonRows() {
    return (
        <View>
            {Array.from({ length: ROWS_PER_PAGE }, (_, index) => (
                <MusicListItemSkeleton key={index} fullBleed />
            ))}
        </View>
    );
}

/**
 * The user's tags, six tiles to a page in the order the Tags page uses,
 * most songs first. Holding a tile edits the tag, as it does there.
 */
export function TagsShelf({ onOpenAll }: { onOpenAll: () => void }) {
    const { tags, isLoading } = useSortedUserTags();
    const { tileFor, popup, managing } = useTagTiles();
    const pages = useMemo(
        () => toPages(tags ?? [], TAGS_PER_PAGE, MAX_PAGES),
        [tags],
    );

    return (
        <View>
            <ShelfHeading title="Your Tags" onPress={onOpenAll} />
            {isLoading && !tags ? null : pages.length === 0 ? (
                <EmptyShelf text="Tag some songs and they will show up here." />
            ) : (
                <PagedCarousel
                    pages={pages}
                    keyOf={pageKey}
                    label="Your Tags"
                    paused={managing}
                    renderPage={(page) => (
                        <View className="flex-row flex-wrap justify-between gap-y-3 px-5">
                            {page.map(tileFor)}
                        </View>
                    )}
                />
            )}
            {popup}
        </View>
    );
}

/**
 * Every saved query, shared on the profile or not, in the order of the
 * Queries page, on the same rows.
 */
export function QueriesShelf({ onOpenAll }: { onOpenAll: () => void }) {
    const { savedQueries, savedQueriesLoading, savedQueriesErr } =
        useSavedQueries();
    const tagNames = useQueryTagNames();
    const [deleting, setDeleting] = useState<SavedQuery | null>(null);
    const pages = useMemo(
        () => toPages(savedQueries ?? NO_QUERIES, ROWS_PER_PAGE, MAX_PAGES),
        [savedQueries],
    );

    let body;
    if (savedQueriesErr && !savedQueries) {
        body = <ErrorNotice error={savedQueriesErr} />;
    } else if (savedQueriesLoading && !savedQueries) {
        body = <SkeletonRows />;
    } else if (pages.length === 0) {
        body = (
            <EmptyShelf text="Save a query from its results and it will show up here." />
        );
    } else {
        body = (
            <PagedCarousel
                pages={pages}
                keyOf={pageKey}
                label="Your Queries"
                firstDelayMs={STAGGER_MS}
                paused={deleting !== null}
                renderPage={(page) => (
                    <View>
                        {page.map((saved) => (
                            <SavedQueryRow
                                key={saved.saved_query_id}
                                saved={saved}
                                description={describeQuery(
                                    saved.query,
                                    tagNames,
                                )}
                                onDelete={setDeleting}
                            />
                        ))}
                    </View>
                )}
            />
        );
    }

    return (
        <View>
            <ShelfHeading title="Your Queries" onPress={onOpenAll} />
            {body}
            <DeleteSavedQueryDialog
                saved={deleting}
                onClose={() => setDeleting(null)}
            />
        </View>
    );
}

type PlaylistEntry =
    | { kind: "shared"; playlist: SharedPlaylistSummary }
    | { kind: "library"; playlist: MusicItem };

const entryKey = (entry: PlaylistEntry) =>
    entry.kind === "shared"
        ? `shared:${entry.playlist.playlist_id}`
        : `library:${entry.playlist.id}`;

/**
 * Shared playlists, then the Apple Music library's, each on the row the
 * Playlists page draws it with. Shared ones go first: there are few of them,
 * and the library's would otherwise fill every page. Without library access
 * only the shared ones show.
 */
export function PlaylistsShelf({ onOpenAll }: { onOpenAll: () => void }) {
    const openScreen = useOpenScreen();
    const libraryAllowed = useMusicAccess().can("library");
    const library = useUserPlaylists(libraryAllowed);
    const { sharedPlaylists, sharedPlaylistsLoading, sharedPlaylistsErr } =
        useSharedPlaylists();
    const artworkFor = useSharedPlaylistArtwork(sharedPlaylists);
    const libraryPlaylists = libraryAllowed ? library.playlists : NO_PLAYLISTS;

    const pages = useMemo(() => {
        const entries: PlaylistEntry[] = [
            ...(sharedPlaylists ?? NO_SHARED).map(
                (playlist) => ({ kind: "shared", playlist }) as const,
            ),
            ...libraryPlaylists.map(
                (playlist) => ({ kind: "library", playlist }) as const,
            ),
        ];
        return toPages(entries, ROWS_PER_PAGE, MAX_PAGES);
    }, [libraryPlaylists, sharedPlaylists]);

    const loading =
        (sharedPlaylistsLoading && !sharedPlaylists) ||
        (libraryAllowed && library.playlistsLoading);
    const error =
        (!sharedPlaylists && sharedPlaylistsErr) ||
        (libraryAllowed && library.playlists.length === 0
            ? library.playlistsErr
            : undefined);

    let body;
    if (pages.length > 0) {
        body = (
            <PagedCarousel
                pages={pages}
                keyOf={pageKey}
                label="Your Playlists"
                firstDelayMs={STAGGER_MS * 2}
                renderPage={(page) => (
                    <View>
                        {page.map((entry) =>
                            entry.kind === "shared" ? (
                                <SharedPlaylistRow
                                    key={entryKey(entry)}
                                    playlist={entry.playlist}
                                    artworkUrls={artworkFor(entry.playlist)}
                                    onPress={() =>
                                        openScreen(
                                            `/shared-playlist/${entry.playlist.playlist_id}` as Href,
                                        )
                                    }
                                />
                            ) : (
                                <CollectionListItem
                                    key={entryKey(entry)}
                                    collection={entry.playlist}
                                />
                            ),
                        )}
                    </View>
                )}
            />
        );
    } else if (loading) {
        body = <SkeletonRows />;
    } else if (error) {
        body = <ErrorNotice error={error} />;
    } else {
        body = (
            <EmptyShelf text="Playlists in your library and shared playlists show up here." />
        );
    }

    return (
        <View>
            <ShelfHeading title="Your Playlists" onPress={onOpenAll} />
            {body}
        </View>
    );
}

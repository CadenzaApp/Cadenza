import Ionicons from "@expo/vector-icons/Ionicons";
import type { Href } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useMemo, useState } from "react";
import { Pressable, View } from "react-native";

import { ArtworkMosaic } from "@/components/custom/artwork-mosaic";
import { ErrorNotice } from "@/components/custom/error-notice";
import { PeekCarousel } from "@/components/custom/peek-carousel";
import { useSortedUserTags, useTagTiles } from "@/components/custom/tag-shelf";
import { Text } from "@/components/ui/text";
import { ShelfTile } from "@/features/analytics/ShelfTile";
import { useSharedPlaylistArtwork } from "@/features/shared-playlists/SharedPlaylistsScreen";
import { collectionRoute } from "@/lib/music-routes";
import {
    indexTracksById,
    useArtistsInfo,
    useCollectionsInfo,
    useUserPlaylists,
} from "@/lib/musickit-hooks";
import { useOpenScreen } from "@/lib/open-screen";
import {
    savedQueryResultsHref,
    savedQuerySourceKey,
    useSavedQueries,
} from "@/lib/routes/saved-queries";
import { useSharedPlaylists } from "@/lib/routes/shared-playlists";
import { useAppTheme } from "@/lib/theme";
import {
    decodeQuerySource,
    formatPlaybackAgo,
    querySourceKey,
} from "@/lib/play-source";
import { trackIdentityKeys } from "@/lib/paged-tracks";
import { useSourcePlayback } from "@/lib/routes/analytics";
import { useMusicAccess } from "@/lib/use-music-access";

export function useSearchSourceRecency() {
    const { data } = useSourcePlayback();
    const focused = useIsFocused();
    const [now, setNow] = useState(Date.now);
    const recency = useMemo(() => {
        const byKind = {
            query: new Map<string, number>(),
            playlist: new Map<string, number>(),
            shared_playlist: new Map<string, number>(),
        };
        for (const play of data ?? []) {
            if (play.kind === "artist" || play.kind === "album") continue;
            const playedAt = Date.parse(play.played_at);
            if (!Number.isFinite(playedAt)) continue;
            const query =
                play.kind === "query" ? decodeQuerySource(play.id) : null;
            if (play.kind === "query" && !query) continue;
            const key = query
                ? querySourceKey(query, play.name ?? undefined)
                : play.id;
            const plays = byKind[play.kind];
            plays.set(key, Math.max(playedAt, plays.get(key) ?? 0));
        }
        return byKind;
    }, [data]);

    useEffect(() => {
        if (!focused || !data?.length) return;
        let timer: ReturnType<typeof setTimeout>;
        function tick() {
            const time = Date.now();
            setNow(time);
            timer = setTimeout(tick, 30_000);
        }
        tick();
        return () => clearTimeout(timer);
    }, [focused, data]);

    return {
        plays: recency,
        now,
        hasHistory: data !== undefined,
        sources: data,
    };
}

export type SearchSourceRecency = ReturnType<typeof useSearchSourceRecency>;

export function playbackSubtitle(
    playedAt: number,
    { now, hasHistory }: SearchSourceRecency,
) {
    if (!playedAt) return hasHistory ? "No plays yet" : undefined;
    return formatPlaybackAgo(playedAt, now);
}

const TAG_LIMIT = 6;
const RECENT_TILE_LIMIT = 12;
const PLACEHOLDERS = ["one", "two", "three"];
const CAROUSEL_SIZE = { visible: 2, peekFraction: 0.5 };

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

export function TagsShelf({ onOpenAll }: { onOpenAll: () => void }) {
    const { tags, isLoading } = useSortedUserTags();
    const { tileFor, popup } = useTagTiles();
    const firstTags = tags?.slice(0, TAG_LIMIT) ?? [];

    return (
        <View>
            <ShelfHeading title="Your Tags" onPress={onOpenAll} />
            {isLoading && !tags ? null : firstTags.length === 0 ? (
                <EmptyShelf text="Tag some songs and they will show up here." />
            ) : (
                <View className="flex-row flex-wrap justify-between gap-y-3 px-5">
                    {firstTags.map(tileFor)}
                </View>
            )}
            {popup}
        </View>
    );
}

type Tile = {
    key: string;
    title: string;
    playedAt: number;
    artworkUrl?: string;
    artworkUrls?: readonly string[];
    favoriteCollection?: { kind: "album" | "playlist"; id: string };
    isFavorite?: boolean;
    href: Href;
    round?: boolean;
};

function TileShelf({
    tiles,
    recency,
}: {
    tiles: readonly Tile[];
    recency?: SearchSourceRecency;
}) {
    const openScreen = useOpenScreen();
    const { mutedForeground } = useAppTheme().colors;
    return (
        <View className="px-5">
            <PeekCarousel
                {...CAROUSEL_SIZE}
                items={tiles}
                keyOf={(tile) => tile.key}
                renderItem={(tile, width) => (
                    <ShelfTile
                        width={width}
                        round={tile.round}
                        favoriteCollection={tile.favoriteCollection}
                        isFavorite={tile.isFavorite}
                        recencyLabel={
                            recency && playbackSubtitle(tile.playedAt, recency)
                        }
                        row={{
                            title: tile.title,
                            artworkUrl: tile.artworkUrl,
                            onPress: () => openScreen(tile.href),
                        }}
                        art={
                            tile.artworkUrls ? (
                                <ArtworkMosaic
                                    artworkUrls={tile.artworkUrls}
                                    size={width}
                                    placeholderColor={mutedForeground}
                                    className="rounded-xl"
                                />
                            ) : undefined
                        }
                    />
                )}
            />
        </View>
    );
}

function SkeletonTiles() {
    return (
        <View className="px-5">
            <PeekCarousel
                {...CAROUSEL_SIZE}
                items={PLACEHOLDERS}
                keyOf={(key) => key}
                renderItem={() => (
                    <View className="gap-2">
                        <View className="aspect-square rounded-xl bg-muted" />
                        <View className="h-4 w-3/4 rounded bg-muted" />
                    </View>
                )}
            />
        </View>
    );
}

type ShelfProps = { onOpenAll: () => void; recency: SearchSourceRecency };

export function RecentArtistsShelf({ recency, onOpenAll }: ShelfProps) {
    const recent = useMemo(
        () =>
            (recency.sources ?? [])
                .filter((play) => play.kind === "artist")
                .sort(
                    (a, b) => Date.parse(b.played_at) - Date.parse(a.played_at),
                )
                .slice(0, RECENT_TILE_LIMIT),
        [recency.sources],
    );
    const ids = useMemo(() => recent.map((play) => play.id), [recent]);
    const { artists } = useArtistsInfo(ids);
    if (recent.length === 0) return null;
    return (
        <View>
            <ShelfHeading title="Recent Artists" onPress={onOpenAll} />
            <TileShelf
                recency={recency}
                tiles={recent.map((play) => {
                    const artist = artists.find(
                        (item) =>
                            item.catalogId === play.id || item.id === play.id,
                    );
                    return {
                        key: play.id,
                        title: artist?.name ?? play.name ?? "Artist",
                        artworkUrl: artist?.artworkUrl,
                        playedAt: Date.parse(play.played_at),
                        href: {
                            pathname: "/artist/[id]",
                            params: { id: play.id },
                        },
                        round: true,
                    };
                })}
            />
        </View>
    );
}

export function RecentAlbumsShelf({ recency, onOpenAll }: ShelfProps) {
    const recent = useMemo(
        () =>
            (recency.sources ?? [])
                .filter((play) => play.kind === "album")
                .sort(
                    (a, b) => Date.parse(b.played_at) - Date.parse(a.played_at),
                )
                .slice(0, RECENT_TILE_LIMIT),
        [recency.sources],
    );
    const ids = useMemo(() => recent.map((play) => play.id), [recent]);
    const { collections } = useCollectionsInfo("album", ids);
    const byId = indexTracksById(collections);
    if (recent.length === 0) return null;
    const tiles = recent.map((play): Tile => {
        const album = byId.get(play.id);
        const title = album?.title ?? play.name ?? "Album";
        return {
            key: play.id,
            favoriteCollection: {
                kind: "album",
                id: album?.catalogId ?? play.id,
            },
            title,
            playedAt: Date.parse(play.played_at),
            artworkUrl: album?.artworkUrl,
            href: album
                ? collectionRoute(album)
                : {
                      pathname: "/collection/[kind]/[id]",
                      params: { kind: "album", id: play.id, title },
                  },
        };
    });
    return (
        <View>
            <ShelfHeading title="Recent Albums" onPress={onOpenAll} />
            <TileShelf tiles={tiles} recency={recency} />
        </View>
    );
}

export function QueriesShelf({ onOpenAll, recency }: ShelfProps) {
    const { savedQueries, savedQueriesLoading, savedQueriesErr } =
        useSavedQueries(true, true);
    const plays = recency.plays.query;
    const tiles = useMemo(
        () =>
            (savedQueries ?? [])
                .map((saved) => ({
                    key: String(saved.saved_query_id),
                    title: saved.name,
                    artworkUrls: saved.artwork_urls,
                    isFavorite: saved.favorite,
                    playedAt: Math.max(
                        plays.get(savedQuerySourceKey(saved)) ?? 0,
                        plays.get(savedQuerySourceKey(saved, true)) ?? 0,
                    ),
                    href: savedQueryResultsHref(saved),
                }))
                .sort((a, b) => b.playedAt - a.playedAt)
                .slice(0, RECENT_TILE_LIMIT),
        [plays, savedQueries],
    );

    let body;
    if (tiles.length > 0) {
        body = <TileShelf tiles={tiles} recency={recency} />;
    } else if (savedQueriesErr && !savedQueries) {
        body = <ErrorNotice error={savedQueriesErr} />;
    } else if (savedQueriesLoading && !savedQueries) {
        body = <SkeletonTiles />;
    } else {
        body = (
            <EmptyShelf text="Save a query from its results and it will show up here." />
        );
    }

    return (
        <View>
            <ShelfHeading title="Recent Queries" onPress={onOpenAll} />
            {body}
        </View>
    );
}

export function PlaylistsShelf({ onOpenAll, recency }: ShelfProps) {
    const libraryAllowed = useMusicAccess().can("library");
    const focused = useIsFocused();
    const {
        playlists,
        playlistsLoading,
        playlistsLoadingNextPage,
        loadNextPlaylistPage,
        hasNextPlaylistPage,
        playlistsErr,
    } = useUserPlaylists(libraryAllowed);
    const { sharedPlaylists, sharedPlaylistsLoading, sharedPlaylistsErr } =
        useSharedPlaylists();
    const artworkFor = useSharedPlaylistArtwork(sharedPlaylists);
    const plays = recency.plays;
    const tiles = useMemo(() => {
        const shared = (sharedPlaylists ?? []).map(
            (playlist): Tile => ({
                key: `shared:${playlist.playlist_id}`,
                title: playlist.name,
                artworkUrls: artworkFor(playlist),
                playedAt:
                    plays.shared_playlist.get(String(playlist.playlist_id)) ??
                    0,
                href: `/shared-playlist/${playlist.playlist_id}` as Href,
            }),
        );
        const apple = libraryAllowed
            ? playlists.map((playlist): Tile => {
                  const href = collectionRoute(playlist);
                  return {
                      key: `library:${href.params.id}`,
                      title: playlist.title,
                      favoriteCollection: {
                          kind: "playlist",
                          id: playlist.libraryId ?? href.params.id,
                      },
                      artworkUrl: href.params.artworkUrl,
                      playedAt: Math.max(
                          ...trackIdentityKeys(playlist).map(
                              (id) => plays.playlist.get(id) ?? 0,
                          ),
                      ),
                      href,
                  };
              })
            : [];
        return [...shared, ...apple]
            .sort((a, b) => b.playedAt - a.playedAt)
            .slice(0, RECENT_TILE_LIMIT);
    }, [artworkFor, playlists, libraryAllowed, plays, sharedPlaylists]);

    // A later page matters only if it could fill or change the preview.
    const needsMorePlaylists = useMemo(() => {
        if (!recency.hasHistory) return false;
        if (tiles.length < RECENT_TILE_LIMIT) return true;
        const oldest = tiles[tiles.length - 1].playedAt;
        const loadedIds = new Set(playlists.flatMap(trackIdentityKeys));
        return [...plays.playlist].some(
            ([id, playedAt]) => playedAt > oldest && !loadedIds.has(id),
        );
    }, [recency.hasHistory, tiles, playlists, plays.playlist]);
    useEffect(() => {
        if (
            focused &&
            libraryAllowed &&
            hasNextPlaylistPage &&
            needsMorePlaylists &&
            !playlistsLoadingNextPage &&
            !playlistsErr
        ) {
            void loadNextPlaylistPage();
        }
    }, [
        focused,
        libraryAllowed,
        hasNextPlaylistPage,
        needsMorePlaylists,
        playlistsLoadingNextPage,
        playlistsErr,
        loadNextPlaylistPage,
        playlists.length,
    ]);

    const loading =
        (sharedPlaylistsLoading && !sharedPlaylists) ||
        (libraryAllowed && playlistsLoading);
    const error =
        (!sharedPlaylists && sharedPlaylistsErr) ||
        (libraryAllowed && playlistsErr);

    let body;
    if (tiles.length > 0) {
        body = <TileShelf tiles={tiles} recency={recency} />;
    } else if (loading) {
        body = <SkeletonTiles />;
    } else if (error) {
        body = <ErrorNotice error={error} />;
    } else {
        body = (
            <EmptyShelf text="Playlists in your library and shared playlists show up here." />
        );
    }

    return (
        <View>
            <ShelfHeading title="Recent Playlists" onPress={onOpenAll} />
            {body}
        </View>
    );
}

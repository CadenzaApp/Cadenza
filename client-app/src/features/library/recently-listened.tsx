import Ionicons from "@expo/vector-icons/Ionicons";
import { useTheme } from "expo-router/react-navigation";
import type { ReactNode } from "react";
import { FlatList, View } from "react-native";
import Animated from "react-native-reanimated";

import { ErrorNotice } from "@/components/custom/error-notice";
import { ZoomTile } from "@/components/custom/zoom-tile";
import { PlaybackRecencyArtwork } from "@/components/custom/playback-recency-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { RemoteArtwork } from "@/components/ui/remote-artwork";
import { Text } from "@/components/ui/text";
import { useAlbumRouteForTrack } from "@/lib/album-route";
import {
    useCollectionFavoriteStatus,
    useSongFavoriteStatus,
} from "@/lib/musickit-hooks";
import { useScreenOverlayInsets } from "@/lib/screen-overlay";
import { useScreenScroll } from "@/lib/screen-scroll";
import { ScreenScrollMarker } from "@/lib/screen-scroll-marker";
import { formatPlaybackAgo } from "@/lib/play-source";
import {
    useRecentListening,
    type RecentListeningItem,
} from "./use-recent-listening";

const SKELETON_TILE_COUNT = 6;
const COLUMN_COUNT = 2;

/**
 * Two-column playback history grid. It owns the Library index scroll and
 * receives the category rows as its header.
 */
export function RecentlyListenedGrid({ header }: { header?: ReactNode }) {
    const { items, now, isLoading, error } = useRecentListening();
    const { listBottomInset } = useScreenOverlayInsets();
    const scroll = useScreenScroll<FlatList<RecentListeningItem>>();

    return (
        <ScreenScrollMarker>
            <Animated.FlatList
                {...scroll}
                className="flex-1 bg-background"
                data={items}
                numColumns={COLUMN_COUNT}
                keyExtractor={(item) =>
                    item.kind === "song" ? `song:${item.track.id}` : item.key
                }
                renderItem={({ item }) => (
                    <RecentlyListenedTile item={item} now={now} />
                )}
                columnWrapperStyle={{
                    paddingHorizontal: 24,
                    justifyContent: "space-between",
                }}
                contentContainerStyle={[
                    { paddingTop: 8, paddingBottom: listBottomInset },
                    scroll.contentContainerStyle,
                ]}
                ListHeaderComponent={
                    <View>
                        {header}
                        <Text className="mb-4 mt-6 px-6 text-2xl font-bold tracking-tight">
                            Recently Listened
                        </Text>
                    </View>
                }
                ListEmptyComponent={
                    isLoading ? (
                        <TileSkeletons />
                    ) : error ? (
                        <ErrorNotice error={error} />
                    ) : (
                        <Text className="px-6 py-10 text-center text-muted-foreground">
                            No listening history yet.
                        </Text>
                    )
                }
                ListFooterComponent={<View className="h-5" />}
                showsVerticalScrollIndicator={false}
            />
        </ScreenScrollMarker>
    );
}

function TileSkeletons() {
    return (
        <View className="flex-row flex-wrap justify-between gap-y-5 px-6">
            {Array.from({ length: SKELETON_TILE_COUNT }, (_, index) => (
                <View key={index} className="w-[48%]">
                    <Skeleton className="aspect-square w-full rounded-lg" />
                    <Skeleton className="mt-2 h-4 w-3/4 rounded" />
                    <Skeleton className="mt-1 h-3 w-1/2 rounded" />
                </View>
            ))}
        </View>
    );
}

function RecentlyListenedTile({
    item,
    now,
}: {
    item: RecentListeningItem;
    now: number;
}) {
    const { colors } = useTheme();
    const isSong = item.kind === "song";
    const { albumRoute, albumRouteLoading } = useAlbumRouteForTrack(
        isSong ? item.track : null,
        isSong ? item.albumId : undefined,
    );
    const href = isSong ? (albumRouteLoading ? null : albumRoute) : item.href;
    const { favoriteStatus: songFavorite } = useSongFavoriteStatus(
        isSong ? (item.track.catalogId ?? item.track.id) : undefined,
    );
    const { favoriteStatus: collectionFavorite } = useCollectionFavoriteStatus(
        item.kind === "playlist" ? "playlist" : "album",
        item.kind === "album" || item.kind === "playlist"
            ? item.collectionId
            : undefined,
    );
    const isFavorite = isSong
        ? songFavorite?.isFavorite
        : (collectionFavorite?.isFavorite ?? item.isFavorite);
    const title = isSong ? item.track.title : item.title;
    const subtitle = isSong
        ? (item.track.artistName ?? "Song")
        : (item.subtitle ?? KIND_LABEL[item.kind]);
    const artworkUrl = isSong
        ? (item.track.artworkUrlLarge ?? item.track.artworkUrl)
        : item.artworkUrl;
    const recencyLabel = formatPlaybackAgo(item.playedAt, now);

    return (
        <ZoomTile
            href={href}
            disabled={!href}
            accessibilityRole="button"
            accessibilityLabel={[
                !href
                    ? title
                    : isSong
                      ? `Open album for ${title}`
                      : `Open ${title}`,
                recencyLabel,
                isFavorite ? "Favorited" : undefined,
            ]
                .filter(Boolean)
                .join(", ")}
            className="mb-5 w-[48%] active:opacity-80"
            artwork={
                <PlaybackRecencyArtwork
                    collapsable={false}
                    className="aspect-square w-full"
                    label={recencyLabel}
                    isFavorite={isFavorite}
                    corners="lg"
                >
                    <RemoteArtwork
                        url={artworkUrl}
                        className="h-full w-full rounded-lg"
                        fallback={
                            <Ionicons
                                name={KIND_ICON[item.kind]}
                                size={28}
                                color={colors.text}
                            />
                        }
                    />
                </PlaybackRecencyArtwork>
            }
        >
            <Text
                className="mt-2 font-semibold leading-tight"
                numberOfLines={1}
            >
                {title}
            </Text>
            <Text
                className="mt-0.5 text-sm leading-tight text-muted-foreground"
                numberOfLines={1}
            >
                {subtitle}
            </Text>
        </ZoomTile>
    );
}

const KIND_LABEL = {
    album: "Album",
    playlist: "Playlist",
    shared_playlist: "Shared playlist",
    query: "Query",
} as const;

const KIND_ICON = {
    album: "disc",
    song: "musical-notes",
    playlist: "list",
    shared_playlist: "list",
    query: "funnel",
} as const;

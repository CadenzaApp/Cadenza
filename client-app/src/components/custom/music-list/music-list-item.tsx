import { thumbnailArtworkUrl } from "@/lib/artwork";
import {
    memo,
    useCallback,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useTheme } from "expo-router/react-navigation";
import Animated, {
    Easing,
    FadeIn,
    FadeInLeft,
    FadeOut,
    FadeOutLeft,
    ZoomIn,
    useAnimatedStyle,
    withTiming,
} from "react-native-reanimated";
import type { MusicItem } from "@apple-musickit";

import { Button } from "@/components/ui/button";
import { RemoteArtwork } from "@/components/ui/remote-artwork";
import { Skeleton } from "@/components/ui/skeleton";
import { Text } from "@/components/ui/text";
import { useAppTheme, type ThemeColorToken } from "@/lib/theme";
import type { AppliedTag, Tag, TagMetadata } from "@/lib/types";
import { cn } from "@/lib/utils";

import type { RailLead } from "./sort-tags";
import { TagFadeRail } from "./tag-fade-rail";

export type MusicListItemProps = {
    item: MusicItem;
    tags?: readonly AppliedTag[];
    /** Shared default tags on the song, rendered unfilled after the user's own. */
    defaultTags?: readonly Tag[];
    mostRelevantTags?: readonly string[];
    tagMetadata?: Readonly<Record<number, TagMetadata>>;
    /** Every activity tag on the song for this user, as the backend returns them. */
    activityTags?: readonly AppliedTag[];
    /** Which of `activityTags` to show, and in what order. */
    activityTagIds?: readonly number[];
    /** The tag the list is sorted by, which leads the tag rail. */
    lead?: RailLead;
    selected: boolean;
    selectionMode: boolean;
    multiSelectEnabled: boolean;
    animateSelectionTransition: boolean;
    fullBleed?: boolean;
    fullBleedHorizontalPadding?: number;
    rowSurfaceColor?: ThemeColorToken;
    compact?: boolean;
    onPress: (item: MusicItem) => void;
    onLongPress?: (item: MusicItem) => void;
    onOpenMenu: (item: MusicItem) => void;
    /**
     * Something to show between the song and the options button, like a play
     * count on a ranked list. Opt in: without it the row is laid out exactly as
     * it was before this existed.
     */
    accessory?: ReactNode;
};

const ARTWORK_SIZE = 58;
const COMPACT_ARTWORK_SIZE = 48;
const REGULAR_ROW_VERTICAL_PADDING = 7.5;
const COMPACT_ROW_VERTICAL_PADDING = 5.5;
const MENU_CONTROL_SHIFT = 8;
const TAG_RAIL_END_MARGIN = -4;
const EMPTY_APPLIED_TAGS: readonly AppliedTag[] = [];
const EMPTY_DEFAULT_TAGS: readonly Tag[] = [];

/** The fixed artwork and vertical padding determine the height of every row. */
export const MUSIC_LIST_ITEM_HEIGHT = {
    regular: ARTWORK_SIZE + 2 * REGULAR_ROW_VERTICAL_PADDING,
    compact: COMPACT_ARTWORK_SIZE + 2 * COMPACT_ROW_VERTICAL_PADDING,
} as const;

/**
 * Stretches a view down into the row's bottom padding and takes it back with
 * a negative margin, so nothing moves. Android only gives a touch to a view
 * that lies inside every one of its parents, so each view around the tag rail
 * needs this for the rail's touch band under its pills to work.
 */
const REACH_ROW_BOTTOM = {
    regular: {
        paddingBottom: REGULAR_ROW_VERTICAL_PADDING,
        marginBottom: -REGULAR_ROW_VERTICAL_PADDING,
    },
    compact: {
        paddingBottom: COMPACT_ROW_VERTICAL_PADDING,
        marginBottom: -COMPACT_ROW_VERTICAL_PADDING,
    },
} as const;

export const MusicListItem = memo(function MusicListItem({
    item,
    tags,
    defaultTags,
    activityTags,
    mostRelevantTags,
    tagMetadata,
    activityTagIds,
    lead,
    selected,
    selectionMode,
    multiSelectEnabled,
    animateSelectionTransition,
    fullBleed = false,
    fullBleedHorizontalPadding = 18,
    compact = false,
    onPress,
    onLongPress,
    onOpenMenu,
    accessory,
}: MusicListItemProps) {
    const { colors } = useTheme();
    const foreground = colors.text;
    const { colors: theme } = useAppTheme();
    const [rowPressed, setRowPressed] = useState(false);
    const longPressConsumedRef = useRef(false);
    const itemTags = tags ?? EMPTY_APPLIED_TAGS;
    const itemDefaultTags = defaultTags ?? EMPTY_DEFAULT_TAGS;
    const shownActivityTags = useMemo(
        () => pickActivityTags(activityTags, activityTagIds),
        [activityTags, activityTagIds],
    );
    const selectionColor = hexWithAlpha(theme.foreground, 0.12);
    const reachRowBottom = REACH_ROW_BOTTOM[compact ? "compact" : "regular"];
    const animatedRowStyle = useAnimatedStyle(
        () => ({
            backgroundColor: withTiming(
                selected ? selectionColor : "transparent",
                {
                    duration: 180,
                    easing: Easing.out(Easing.cubic),
                },
            ),
        }),
        [selected, selectionColor],
    );
    const animatedContentStyle = useAnimatedStyle(() => {
        const translateX = selectionMode ? (fullBleed ? 28 : 52) : 0;
        return {
            transform: [
                {
                    translateX: animateSelectionTransition
                        ? withTiming(translateX, {
                              duration: 180,
                              easing: Easing.out(Easing.cubic),
                          })
                        : translateX,
                },
            ],
        };
    }, [animateSelectionTransition, fullBleed, selectionMode]);

    const handlePress = useCallback(() => {
        if (longPressConsumedRef.current) {
            longPressConsumedRef.current = false;
            return;
        }
        onPress(item);
    }, [item, onPress]);
    const handleLongPress = useCallback(() => {
        longPressConsumedRef.current = true;
        onLongPress?.(item);
    }, [item, onLongPress]);
    const handlePressIn = useCallback(() => {
        setRowPressed(true);
        longPressConsumedRef.current = false;
    }, []);
    const handlePressOut = useCallback(() => setRowPressed(false), []);
    const longPress =
        !selectionMode && multiSelectEnabled && onLongPress
            ? handleLongPress
            : undefined;

    return (
        <Animated.View
            className={cn("relative flex-row items-center justify-between")}
            style={[
                animatedRowStyle,
                {
                    paddingVertical: compact
                        ? COMPACT_ROW_VERTICAL_PADDING
                        : REGULAR_ROW_VERTICAL_PADDING,
                    paddingHorizontal: fullBleed
                        ? fullBleedHorizontalPadding
                        : 0,
                },
            ]}
        >
            <Pressable
                style={StyleSheet.absoluteFill}
                onPressIn={handlePressIn}
                onPressOut={handlePressOut}
                onPress={handlePress}
                onLongPress={longPress}
                delayLongPress={300}
                accessibilityRole="button"
                accessibilityLabel={`${item.title} by ${item.artistName}`}
                accessibilityState={{ selected }}
            />
            {selectionMode ? (
                <View
                    className={cn(
                        "absolute bottom-0 top-0 z-10 justify-center",
                        fullBleed ? "left-1" : "left-0",
                    )}
                >
                    <Animated.View
                        key="selection-control"
                        entering={
                            animateSelectionTransition
                                ? FadeInLeft.duration(160).easing(
                                      Easing.out(Easing.cubic),
                                  )
                                : undefined
                        }
                        exiting={
                            animateSelectionTransition
                                ? FadeOutLeft.duration(100)
                                : undefined
                        }
                    >
                        <Button
                            size="icon"
                            className={cn("h-11 w-11 shrink-0 rounded-full")}
                            variant="ghost"
                            onPress={() => onPress(item)}
                            accessibilityLabel={
                                selected
                                    ? `Deselect ${item.title}`
                                    : `Select ${item.title}`
                            }
                        >
                            <Animated.View
                                key={selected ? "selected" : "unselected"}
                                entering={ZoomIn.duration(80)}
                            >
                                <Ionicons
                                    name={
                                        selected
                                            ? "checkmark-circle"
                                            : "ellipse-outline"
                                    }
                                    size={28}
                                    color={foreground}
                                />
                            </Animated.View>
                        </Button>
                    </Animated.View>
                </View>
            ) : null}

            <Animated.View
                pointerEvents="box-none"
                className="flex-1"
                style={[reachRowBottom, animatedContentStyle]}
            >
                <View
                    pointerEvents="box-none"
                    // always a native view. Otherwise the press dim below
                    // turns it from a flattened view into a real one on press
                    // in and back on press out, and each time React Native
                    // moves the tag rail to a new native parent. Android
                    // cancels the touch of a view taken out of its parent, so
                    // the rail stopped scrolling mid drag and its tap could
                    // fire instead
                    collapsable={false}
                    className="flex-1 flex-row items-center"
                    style={[
                        {
                            marginRight: selectionMode
                                ? 12
                                : TAG_RAIL_END_MARGIN,
                        },
                        reachRowBottom,
                        rowPressed ? { opacity: 0.85 } : undefined,
                    ]}
                >
                    <MusicListItemVisuals
                        item={item}
                        tags={itemTags}
                        defaultTags={itemDefaultTags}
                        activityTags={shownActivityTags}
                        mostRelevantTags={mostRelevantTags}
                        tagMetadata={tagMetadata}
                        lead={lead}
                        compact={compact}
                        onPress={handlePress}
                        onLongPress={longPress}
                        onPressIn={handlePressIn}
                        onPressOut={handlePressOut}
                    />
                </View>
            </Animated.View>

            {!selectionMode && accessory ? (
                <Animated.View
                    key="accessory"
                    style={{ zIndex: 1 }}
                    entering={
                        animateSelectionTransition
                            ? FadeIn.duration(140)
                            : undefined
                    }
                    exiting={
                        animateSelectionTransition
                            ? FadeOut.duration(80)
                            : undefined
                    }
                >
                    {accessory}
                </Animated.View>
            ) : null}

            {!selectionMode ? (
                <Animated.View
                    key="menu-control"
                    style={{
                        zIndex: 1,
                        transform: [{ translateX: MENU_CONTROL_SHIFT }],
                    }}
                    entering={
                        animateSelectionTransition
                            ? FadeIn.duration(140)
                            : undefined
                    }
                    exiting={
                        animateSelectionTransition
                            ? FadeOut.duration(80)
                            : undefined
                    }
                >
                    <Button
                        size="icon"
                        className="h-10 w-10 shrink-0 rounded-full"
                        onPress={() => onOpenMenu(item)}
                        variant="ghost"
                        accessibilityLabel={`Options for ${item.title}`}
                    >
                        <Ionicons
                            name="ellipsis-horizontal"
                            size={24}
                            color={foreground}
                        />
                    </Button>
                </Animated.View>
            ) : null}
        </Animated.View>
    );
});

/**
 * The expensive, selection-independent part of a row. Tags arriving re-render
 * this, but the artwork and title are memo'd leaves of their own, so only the
 * tag rail does real work then.
 */
const MusicListItemVisuals = memo(function MusicListItemVisuals({
    item,
    tags,
    defaultTags,
    activityTags,
    mostRelevantTags,
    tagMetadata,
    lead,
    compact,
    onPress,
    onLongPress,
    onPressIn,
    onPressOut,
}: {
    item: MusicItem;
    tags: readonly AppliedTag[];
    defaultTags: readonly Tag[];
    activityTags: readonly AppliedTag[];
    mostRelevantTags?: readonly string[];
    tagMetadata?: Readonly<Record<number, TagMetadata>>;
    lead?: RailLead;
    compact: boolean;
    onPress: () => void;
    onLongPress?: () => void;
    onPressIn: () => void;
    onPressOut: () => void;
}) {
    const hasTags =
        tags.length > 0 ||
        defaultTags.length > 0 ||
        activityTags.length > 0 ||
        lead?.kind === "pill";

    return (
        <>
            <View pointerEvents="none">
                <TrackArtwork artworkUrl={item.artworkUrl} compact={compact} />
            </View>

            <View
                pointerEvents="box-none"
                className="flex-1 flex-col justify-center overflow-hidden"
                style={[
                    hasTags ? WITH_TAGS_STYLE : WITHOUT_TAGS_STYLE,
                    REACH_ROW_BOTTOM[compact ? "compact" : "regular"],
                ]}
            >
                <TrackTitle title={item.title} artistName={item.artistName} />

                {hasTags ? (
                    <TagFadeRail
                        tags={tags}
                        defaultTags={defaultTags}
                        activityTags={activityTags}
                        mostRelevantTags={mostRelevantTags}
                        tagMetadata={tagMetadata}
                        lead={lead}
                        compact={compact}
                        onPress={onPress}
                        onLongPress={onLongPress}
                        onPressIn={onPressIn}
                        onPressOut={onPressOut}
                    />
                ) : null}
            </View>
        </>
    );
});

const WITH_TAGS_STYLE = { rowGap: 3, transform: [{ translateY: 1 }] };
const WITHOUT_TAGS_STYLE = { rowGap: 1, transform: [{ translateY: 5 }] };

/** A row's cover, or a placeholder when it has none or it fails to load. */
const TrackArtwork = memo(function TrackArtwork({
    artworkUrl,
    compact,
}: {
    artworkUrl?: string;
    compact: boolean;
}) {
    return (
        <RemoteArtwork
            url={thumbnailArtworkUrl(artworkUrl)}
            className="mr-2 shrink-0 rounded"
            style={{
                width: compact ? COMPACT_ARTWORK_SIZE : ARTWORK_SIZE,
                aspectRatio: 1,
                transform: [{ translateY: compact ? 2 : 4 }],
            }}
            fallback={
                <Text className="text-xs text-muted-foreground text-center">
                    No Art
                </Text>
            }
        />
    );
});

/** A row's title and artist. */
const TrackTitle = memo(function TrackTitle({
    title,
    artistName,
}: {
    title: string;
    artistName?: string;
}) {
    return (
        <View pointerEvents="none">
            <Text
                className="text-base font-bold leading-tight text-foreground"
                numberOfLines={1}
            >
                {title}
            </Text>
            <Text
                className="text-sm leading-tight text-muted-foreground"
                style={ARTIST_STYLE}
                numberOfLines={1}
            >
                {artistName}
            </Text>
        </View>
    );
});

const ARTIST_STYLE = { transform: [{ translateY: -1 }] };

export function MusicListItemSkeleton({
    fullBleed = false,
    fullBleedHorizontalPadding = 18,
    compact = false,
}: {
    fullBleed?: boolean;
    fullBleedHorizontalPadding?: number;
    compact?: boolean;
}) {
    const artworkSize = compact ? COMPACT_ARTWORK_SIZE : ARTWORK_SIZE;
    return (
        <View
            className="relative flex-row items-center justify-between"
            style={{
                paddingVertical: compact
                    ? COMPACT_ROW_VERTICAL_PADDING
                    : REGULAR_ROW_VERTICAL_PADDING,
                paddingHorizontal: fullBleed ? fullBleedHorizontalPadding : 0,
            }}
        >
            <View
                className="flex-1 flex-row items-center overflow-hidden"
                style={{ marginRight: TAG_RAIL_END_MARGIN }}
            >
                <Skeleton
                    className="mr-2 shrink-0 rounded"
                    style={{
                        width: artworkSize,
                        aspectRatio: 1,
                        transform: [{ translateY: 4 }],
                    }}
                />
                <View className="flex-1 justify-center gap-1 overflow-hidden">
                    <Skeleton className="h-4 w-3/4 rounded-sm" />
                    <Skeleton className="h-3 w-1/2 rounded-sm" />
                    <View className="h-4 flex-row gap-1">
                        <Skeleton className="h-4 w-16 rounded-full" />
                        <Skeleton className="h-4 w-11 rounded-full" />
                    </View>
                </View>
            </View>
            <Skeleton
                className="h-10 w-10 shrink-0 rounded-full"
                style={{ transform: [{ translateX: MENU_CONTROL_SHIFT }] }}
            />
        </View>
    );
}

function hexWithAlpha(hex: string, alpha: number) {
    const normalized = hex.replace("#", "");
    const red = Number.parseInt(normalized.slice(0, 2), 16);
    const green = Number.parseInt(normalized.slice(2, 4), 16);
    const blue = Number.parseInt(normalized.slice(4, 6), 16);
    return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

const NO_ACTIVITY_TAGS: readonly AppliedTag[] = [];

/** The activity tags named by `ids`, in that order, out of the song's. */
function pickActivityTags(
    activityTags: readonly AppliedTag[] | undefined,
    ids: readonly number[] | undefined,
): readonly AppliedTag[] {
    if (!activityTags?.length || !ids?.length) return NO_ACTIVITY_TAGS;
    const byId = new Map(activityTags.map((tag) => [tag.id, tag]));
    return ids.flatMap((id) => {
        const tag = byId.get(id);
        return tag ? [tag] : [];
    });
}

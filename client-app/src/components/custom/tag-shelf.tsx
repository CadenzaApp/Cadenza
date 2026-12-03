import Ionicons from "@expo/vector-icons/Ionicons";
import * as Haptics from "expo-haptics";
import { useMemo, useState } from "react";
import { ManageTagPopup } from "@/components/custom/tag-selector/manage-tag-popup";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { Pressable, StyleSheet, View } from "react-native";

import { readableTextColor } from "@/components/custom/tag-pill";
import { Text } from "@/components/ui/text";
import { thumbnailArtworkUrl } from "@/lib/artwork";
import { mixHex, normalizeHex } from "@/lib/color-math";
import { useOpenScreen } from "@/lib/open-screen";
import { useUserTags } from "@/lib/routes/tags";
import { TAG_TYPE_ICONS } from "@/lib/tag-values";
import type { Tag } from "@/lib/types";

const TILE_HEIGHT = 120;
const TILE_RADIUS = 18;
/** How many covers a tile fans out, the most played in front. */
const SHOWN_COVERS = 3;
const COVER_SIZE = 54;
/** How far left of the one in front each cover behind it sits. */
const COVER_STEP = 20;
/** Each cover's tilt, front first, so the stack fans out. */
const COVER_TILTS = ["6deg", "-4deg", "-12deg"] as const;
const EMPTY_COVERS: readonly string[] = [];

/**
 * The user's tags as a two-up grid of tiles. This is the slot Apple fills
 * with browse categories. We have no catalog to browse, so we surface the
 * one set of collections that is actually ours.
 *
 * Each tile is a gradient of the tag's color with a few of its albums fanned
 * in the corner. The covers come with the tag list (`cover_urls`, from the
 * backend's stored song metadata), so they cost no Apple requests, and the
 * list is the cached `GET /tags` read the rest of the app shares. expo-image
 * keeps the images on disk, so they show at once after the first time.
 */
export function TagShelf({
    showHeading = true,
    filterText = "",
}: {
    showHeading?: boolean;
    filterText?: string;
}) {
    const { tags, isLoading } = useSortedUserTags(filterText);
    const { tileFor, popup } = useTagTiles();

    if (isLoading || !tags) return null;

    return (
        <View className="pt-4">
            {showHeading ? (
                <Text className="px-5 pb-2 text-lg font-bold">Your Tags</Text>
            ) : null}

            <View className="flex-row flex-wrap justify-between gap-y-3 px-5">
                {tags.map(tileFor)}
            </View>
            {popup}
            {tags.length === 0 && filterText ? (
                <Text className="px-5 text-muted-foreground">
                    No matching tags.
                </Text>
            ) : null}
        </View>
    );
}

/**
 * The user's tags whose name holds `filterText`, most songs first. `tags` is
 * undefined until the first read lands, and also when there are none at all,
 * so a caller can draw nothing either way.
 */
export function useSortedUserTags(filterText = "") {
    const { userTags, userTagsMeta, userTagsLoading } = useUserTags();
    const tags = useMemo(() => {
        if (!userTags || userTags.length === 0) return undefined;
        const term = filterText.toLowerCase();
        return userTags
            .filter((tag) => tag.name.toLowerCase().includes(term))
            .sort(
                (a, b) =>
                    (userTagsMeta?.[b.id]?.count ?? 0) -
                    (userTagsMeta?.[a.id]?.count ?? 0),
            );
    }, [filterText, userTags, userTagsMeta]);
    return { tags, isLoading: userTagsLoading };
}

/**
 * Draws tag tiles that open their tag, and hold to rename, recolor, or delete
 * it. `popup` is that editor, to render once beside the tiles; `managing` is
 * true while it is open.
 */
export function useTagTiles() {
    const [managedTag, setManagedTag] = useState<Tag | null>(null);
    const openScreen = useOpenScreen();
    const { userTagsMeta } = useUserTags();

    const tileFor = (tag: Tag) => {
        const meta = userTagsMeta?.[tag.id];
        return (
            <TagTile
                key={tag.id}
                tag={tag}
                count={meta?.count ?? 0}
                covers={meta?.cover_urls ?? EMPTY_COVERS}
                onPress={() => openScreen(`/tag/${tag.id}`)}
                onLongPress={() => {
                    void Haptics.impactAsync(
                        Haptics.ImpactFeedbackStyle.Medium,
                    );
                    setManagedTag(tag);
                }}
            />
        );
    };

    const popup = managedTag ? (
        <ManageTagPopup
            key={managedTag.id}
            tag={managedTag}
            onClose={() => setManagedTag(null)}
            onUpdated={setManagedTag}
            onDeleted={() => setManagedTag(null)}
        />
    ) : null;

    return { tileFor, popup, managing: managedTag !== null };
}

function TagTile({
    tag,
    count,
    covers,
    onPress,
    onLongPress,
}: {
    tag: Tag;
    count: number;
    covers: readonly string[];
    onPress: () => void;
    onLongPress: () => void;
}) {
    const base = normalizeHex(tag.color) ?? "#6b7280";
    const textColor = readableTextColor(base);
    const shown = covers.slice(0, SHOWN_COVERS);

    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Open tag ${tag.name}`}
            onPress={onPress}
            onLongPress={onLongPress}
            delayLongPress={300}
            accessibilityHint="Hold to rename, change color, or delete this tag"
            // Two per row, sharing the gap between them. A plain style, not
            // one computed from the press: NativeWind drops a style function
            // on Pressable, which left the tile with no size at all
            style={{ height: TILE_HEIGHT }}
            className="w-[48%] active:opacity-80"
        >
            <View style={styles.tile}>
                <LinearGradient
                    colors={[base, mixHex(base, "#000000", 0.38)]}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={StyleSheet.absoluteFill}
                />

                {shown.length > 0 ? (
                    // back to front, so the most played cover sits on top
                    [...shown].reverse().map((url, reversedIndex) => {
                        const index = shown.length - 1 - reversedIndex;
                        return (
                            <View
                                key={url}
                                style={[
                                    styles.cover,
                                    {
                                        right: 12 + index * COVER_STEP,
                                        transform: [
                                            { rotate: COVER_TILTS[index] },
                                        ],
                                    },
                                ]}
                            >
                                <Image
                                    source={{ uri: thumbnailArtworkUrl(url) }}
                                    style={styles.coverImage}
                                    contentFit="cover"
                                    transition={150}
                                    recyclingKey={url}
                                    accessibilityIgnoresInvertColors
                                />
                            </View>
                        );
                    })
                ) : (
                    // a tag with no stored artwork yet shows its type instead
                    <Ionicons
                        name={TAG_TYPE_ICONS[tag.type]}
                        size={64}
                        color={textColor}
                        style={styles.typeIcon}
                    />
                )}

                <View style={styles.label}>
                    <Text
                        className="text-base font-semibold leading-tight"
                        style={{ color: textColor }}
                        numberOfLines={1}
                    >
                        {tag.name}
                    </Text>
                    <Text
                        className="text-xs leading-tight opacity-80"
                        style={{ color: textColor }}
                    >
                        {count === 1 ? "1 song" : `${count} songs`}
                    </Text>
                </View>
            </View>
        </Pressable>
    );
}

const styles = StyleSheet.create({
    tile: {
        flex: 1,
        borderRadius: TILE_RADIUS,
        overflow: "hidden",
    },
    cover: {
        position: "absolute",
        top: 12,
        width: COVER_SIZE,
        height: COVER_SIZE,
        borderRadius: 8,
        backgroundColor: "#000000",
        shadowColor: "#000000",
        shadowOpacity: 0.35,
        shadowRadius: 6,
        shadowOffset: { width: 0, height: 3 },
        elevation: 4,
    },
    coverImage: {
        width: "100%",
        height: "100%",
        borderRadius: 8,
    },
    typeIcon: {
        position: "absolute",
        top: 4,
        right: -6,
        opacity: 0.2,
        transform: [{ rotate: "-12deg" }],
    },
    label: {
        position: "absolute",
        left: 12,
        right: 12,
        bottom: 12,
    },
});

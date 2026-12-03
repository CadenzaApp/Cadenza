import Ionicons from "@expo/vector-icons/Ionicons";
import { RepeatMode, ShuffleMode, type MusicItem } from "@apple-musickit";
import { Pressable, StyleSheet, View, type ColorValue } from "react-native";
import { useState, type ReactNode } from "react";

import { ModalPopup } from "@/components/custom/modal-popup";
import { MusicListActionButton } from "@/components/custom/music-list/music-list-action-button";
import { ReorderableList } from "@/components/custom/reorderable-list";
import { SongTagSelectorPopup } from "@/components/custom/tag-selector/song-popup";
import {
    GlassSurface,
    shouldShowGlassOutline,
} from "@/components/ui/glass-surface";
import { RemoteArtwork } from "@/components/ui/remote-artwork";
import { Text } from "@/components/ui/text";

import { MediaPlayerTrackHeading } from "./playback-details";

/** Row height the reorderable list positions against. */
const QUEUE_ROW_HEIGHT = 60;
/** Height of the two mode pills, and so their radius. */
const MODE_PILL_HEIGHT = 44;
/** What the on state inverts to: a solid white pill with a dark glyph. */
const MODE_PILL_ACTIVE_BG = "#ffffff";
const MODE_PILL_ACTIVE_FG = "#000000";

type MediaPlayerQueueProps = {
    track: MusicItem;
    /** Everything queued after the song that is playing, in order. */
    upcoming: MusicItem[];
    shuffleMode: ShuffleMode;
    repeatMode: RepeatMode;

    textColor: ColorValue;
    onOpenTags: () => void;
    onOpenMenu: () => void;
    onOpenArtist?: () => void;
    onToggleShuffle: () => void;
    onCycleRepeat: () => void;
    /**
     * False when the queue is not the user's to change, like a live session
     * role below queue editor: no dragging, no remove, no handles.
     */
    editable?: boolean;
    canPlayUpcoming?: boolean;
    /** Shown at the end of the Continue Playing heading, like `37/500`. */
    queueCount?: string;
    /** Positions address the upcoming list, not the whole queue. */
    onPlayUpcoming: (upcomingIndex: number) => void;
    onRemoveUpcoming: (upcomingIndex: number) => void;
    onMoveUpcoming: (
        fromUpcomingIndex: number,
        toUpcomingIndex: number,
    ) => void;
    /** True while a finger is on a row's reorder handle. */
    onHandleTouchChange?: (touching: boolean) => void;
};

/**
 * What the now playing sheet shows in place of the artwork once the queue
 * button is on: the song that is playing as a compact heading, the two playback
 * modes, and everything queued behind it.
 *
 * Positions here are upcoming-list positions. The playing entry is not in this
 * list and cannot be dragged, removed, or jumped to, so the caller converts
 * before it touches the real queue.
 */
export function MediaPlayerQueue({
    track,
    upcoming,
    shuffleMode,
    repeatMode,

    textColor,
    onOpenTags,
    onOpenMenu,
    onOpenArtist,
    onToggleShuffle,
    onCycleRepeat,
    editable = true,
    canPlayUpcoming = true,
    queueCount,
    onPlayUpcoming,
    onRemoveUpcoming,
    onMoveUpcoming,
    onHandleTouchChange,
}: MediaPlayerQueueProps) {
    const shuffleOn = shuffleMode !== ShuffleMode.Off;
    const repeatOn = repeatMode !== RepeatMode.Off;
    const [menu, setMenu] = useState<{
        track: MusicItem;
        index: number;
    } | null>(null);
    const [tagTrack, setTagTrack] = useState<MusicItem | null>(null);
    const currentMenu =
        menu && upcoming[menu.index] === menu.track ? menu : null;

    function runQueueAction(action: () => void) {
        setMenu(null);
        action();
    }

    return (
        <View className="flex-1">
            <MediaPlayerTrackHeading
                track={track}
                textColor={textColor}
                compact
                onOpenTags={onOpenTags}
                onOpenMenu={onOpenMenu}
                onOpenArtist={onOpenArtist}
            />

            <View className="mt-3 flex-row gap-2">
                <ModePill
                    label="Shuffle"
                    icon="shuffle"
                    active={shuffleOn}
                    textColor={textColor}
                    onPress={onToggleShuffle}
                />
                <ModePill
                    label={repeatLabel(repeatMode)}
                    icon={
                        repeatMode === RepeatMode.One
                            ? "repeat-outline"
                            : "repeat"
                    }
                    badge={repeatMode === RepeatMode.One ? "1" : undefined}
                    active={repeatOn}
                    textColor={textColor}
                    onPress={onCycleRepeat}
                />
            </View>

            <View className="mb-1 mt-4 flex-row items-baseline justify-between">
                <Text className="text-xl font-bold text-foreground">
                    Continue Playing
                </Text>
                {queueCount ? (
                    <Text className="text-sm text-muted-foreground">
                        {queueCount}
                    </Text>
                ) : null}
            </View>

            <ReorderableList
                style={{ flex: 1 }}
                data={upcoming}
                itemHeight={QUEUE_ROW_HEIGHT}
                keyExtractor={(item, index) => `${item.id}-${index}`}
                onReorder={onMoveUpcoming}
                onHandleTouchChange={onHandleTouchChange}
                reorderable={editable}
                dragOnLongPress={false}
                empty={
                    <Text className="py-8 text-center text-muted-foreground">
                        Nothing else is queued.
                    </Text>
                }
                renderItem={({ item, index, dragHandle }) => (
                    <QueueRow
                        track={item}
                        textColor={textColor}
                        dragHandle={dragHandle}
                        onPress={
                            canPlayUpcoming
                                ? () => onPlayUpcoming(index)
                                : undefined
                        }
                        onLongPress={() => setMenu({ track: item, index })}
                        onRemove={
                            editable ? () => onRemoveUpcoming(index) : undefined
                        }
                    />
                )}
            />
            {currentMenu ? (
                <ModalPopup
                    visible
                    title={currentMenu.track.title}
                    onClose={() => setMenu(null)}
                >
                    {editable && currentMenu.index > 0 ? (
                        <MusicListActionButton
                            target={null}
                            action={{
                                id: "move-to-top",
                                label: "Move to top",
                                icon: "arrow-up",
                                onPress: () =>
                                    runQueueAction(() =>
                                        onMoveUpcoming(currentMenu.index, 0),
                                    ),
                            }}
                        />
                    ) : null}
                    {editable && currentMenu.index < upcoming.length - 1 ? (
                        <MusicListActionButton
                            target={null}
                            action={{
                                id: "move-to-bottom",
                                label: "Move to bottom",
                                icon: "arrow-down",
                                onPress: () =>
                                    runQueueAction(() =>
                                        onMoveUpcoming(
                                            currentMenu.index,
                                            upcoming.length - 1,
                                        ),
                                    ),
                            }}
                        />
                    ) : null}
                    {canPlayUpcoming ? (
                        <MusicListActionButton
                            target={null}
                            action={{
                                id: "play-now",
                                label: "Play now",
                                icon: "play-outline",
                                onPress: () =>
                                    runQueueAction(() =>
                                        onPlayUpcoming(currentMenu.index),
                                    ),
                            }}
                        />
                    ) : null}
                    <MusicListActionButton
                        target={null}
                        action={{
                            id: "modify-tags",
                            label: "Modify tags",
                            icon: "pricetags-outline",
                            onPress: () =>
                                runQueueAction(() =>
                                    setTagTrack(currentMenu.track),
                                ),
                        }}
                    />
                </ModalPopup>
            ) : null}
            {tagTrack ? (
                <SongTagSelectorPopup
                    visible
                    track={tagTrack}
                    onClose={() => setTagTrack(null)}
                />
            ) : null}
        </View>
    );
}

function repeatLabel(mode: RepeatMode) {
    if (mode === RepeatMode.One) return "Repeat One";
    if (mode === RepeatMode.All) return "Repeat";
    return "Repeat";
}

/**
 * One of the two playback mode toggles. Off it is glass, like every other
 * floating control in the app. On it inverts to a solid white pill with a dark
 * glyph, so the state reads at a glance rather than from a tint difference.
 */
function ModePill({
    label,
    icon,
    badge,
    active,
    textColor,
    onPress,
}: {
    label: string;
    icon: React.ComponentProps<typeof Ionicons>["name"];
    badge?: string;
    active: boolean;
    textColor: ColorValue;
    onPress: () => void;
}) {
    const foreground = active ? MODE_PILL_ACTIVE_FG : textColor;
    const outlined = shouldShowGlassOutline();

    // The width lives on a wrapper: a nativewind class and a `style` function
    // on the same pressable fight, and putting the `flex: 1` inside the
    // function instead leaves the pill sized to its icon. Same split the glass
    // icon button uses.
    return (
        <View className="flex-1">
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ selected: active }}
                onPress={onPress}
                style={({ pressed }) => (pressed ? styles.pressed : null)}
            >
                <View
                    className={
                        outlined
                            ? "flex-row items-center justify-center gap-1 border border-border"
                            : "flex-row items-center justify-center gap-1"
                    }
                    style={{
                        height: MODE_PILL_HEIGHT,
                        borderRadius: MODE_PILL_HEIGHT / 2,
                        overflow: "hidden",
                        backgroundColor: active
                            ? MODE_PILL_ACTIVE_BG
                            : "transparent",
                    }}
                >
                    {/* Off only. The glass layer is a plain view away from the
                    touch path, and the solid on state has nothing to show
                    through it anyway. */}
                    {active ? null : (
                        <View
                            pointerEvents="none"
                            style={StyleSheet.absoluteFill}
                        >
                            <GlassSurface
                                style={[
                                    StyleSheet.absoluteFill,
                                    {
                                        borderRadius:
                                            MODE_PILL_HEIGHT / 2 -
                                            (outlined ? 1 : 0),
                                        overflow: "hidden",
                                    },
                                ]}
                            />
                        </View>
                    )}
                    <Ionicons name={icon} size={20} color={foreground} />
                    {badge ? (
                        <Text
                            className="text-xs font-bold"
                            style={{ color: foreground }}
                        >
                            {badge}
                        </Text>
                    ) : null}
                </View>
            </Pressable>
        </View>
    );
}

const styles = StyleSheet.create({
    pressed: { opacity: 0.65 },
});

function QueueRow({
    track,
    textColor,
    dragHandle,
    onPress,
    onRemove,
    onLongPress,
}: {
    track: MusicItem;
    textColor: ColorValue;
    dragHandle: (handle: ReactNode) => ReactNode;
    onPress?: () => void;
    onLongPress: () => void;
    /** Leave out for a row that cannot be removed or dragged. */
    onRemove?: () => void;
}) {
    return (
        <View className="flex-1 flex-row items-center gap-3 pr-1">
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                    onPress ? `Play ${track.title}` : track.title
                }
                accessibilityActions={[
                    { name: "longpress", label: "Queue options" },
                ]}
                onAccessibilityAction={({ nativeEvent }) => {
                    if (nativeEvent.actionName === "longpress") onLongPress();
                }}
                onPress={onPress}
                onLongPress={onLongPress}
                className="h-full flex-1 flex-row items-center gap-3 active:opacity-60"
            >
                <RemoteArtwork
                    url={track.artworkUrl}
                    className="h-11 w-11 rounded"
                    fallback={
                        <Ionicons
                            name="musical-notes"
                            size={18}
                            color={textColor}
                        />
                    }
                />
                <View className="flex-1">
                    <Text
                        className="text-base font-semibold text-foreground"
                        numberOfLines={1}
                    >
                        {track.title || "Unknown Title"}
                    </Text>
                    <Text
                        className="text-sm text-muted-foreground"
                        numberOfLines={1}
                    >
                        {track.artistName || "Unknown Artist"}
                    </Text>
                </View>
            </Pressable>

            {onRemove ? (
                <>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Remove ${track.title} from the queue`}
                        onPress={onRemove}
                        hitSlop={8}
                        className="h-11 w-9 items-center justify-center active:opacity-60"
                    >
                        <Ionicons name="close" size={20} color={textColor} />
                    </Pressable>
                    {/* The handle drags straight away and wins over the sheet's
                        drag to dismiss. The row body opens options on hold. */}
                    {dragHandle(
                        <View
                            accessibilityLabel={`Reorder ${track.title}`}
                            className="w-11 items-center justify-center"
                            style={{ height: QUEUE_ROW_HEIGHT }}
                        >
                            <Ionicons
                                name="reorder-three"
                                size={24}
                                color={textColor}
                            />
                        </View>,
                    )}
                </>
            ) : null}
        </View>
    );
}

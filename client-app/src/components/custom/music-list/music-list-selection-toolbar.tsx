import Ionicons from "@expo/vector-icons/Ionicons";
import type { MusicItem } from "@apple-musickit";
import { useCallback, useMemo, useState } from "react";
import { StyleSheet, View, type LayoutChangeEvent } from "react-native";
import { useIsFocused, useTheme } from "expo-router/react-navigation";
import { usePanGesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
    SlideInLeft,
    SlideOutLeft,
    runOnJS,
    useAnimatedStyle,
    useSharedValue,
    withSpring,
    withTiming,
} from "react-native-reanimated";

import { useScreenOverlayInsets } from "@/lib/screen-overlay";
import { useRegisterBottomSelectionOverlay } from "@/lib/bottom-selection-overlay";

import { ModalPopup } from "@/components/custom/modal-popup";
import {
    BulkTagSelectorPopup,
    type BulkTagMode,
} from "@/components/custom/tag-selector/bulk-popup";
import { Button } from "@/components/ui/button";
import { GlassSurface } from "@/components/ui/glass-surface";
import { Text } from "@/components/ui/text";
import { usePlaybackCommands } from "@/lib/playback";
import { classifyError } from "@/lib/app-error";
import { useSelectedSongFavorites } from "@/lib/musickit-hooks";
import { useOpenScreen } from "@/lib/open-screen";
import { uniqueBy } from "@/lib/paged-tracks";
import { useMusicAccess } from "@/lib/use-music-access";
import { sessionSongs } from "@/features/live-session/session-commands";
import { useShownLiveSession } from "@/features/live-session/use-current-session";
import { useLiveSessionWrites } from "@/lib/routes/live-sessions";
import type { AppliedTag, Tag, TagMetadata } from "@/lib/types";

import { MusicListActionButton } from "./music-list-action-button";
import type {
    MusicListMultiSelectConfig,
    MusicListSelectionAction,
    MusicListSelectionActionDefinition,
} from "./types";

export type MusicListSelectionToolbarProps = {
    tracks: readonly MusicItem[];
    config: MusicListMultiSelectConfig;
    bottom: number;
    onClear: () => void;
    onHeightChange: (height: number) => void;
    userTags: readonly Tag[];
    userTagsMeta?: Readonly<Record<number, TagMetadata>>;
    tagsBySong: Readonly<Record<string, AppliedTag[]>>;
    defaultTagsBySong: Readonly<Record<string, Tag[]>>;
    tagsLoading: boolean;
    suggestedTagsLoading: boolean;
};

const SWIPE_DISMISS_DISTANCE = 80;
const SWIPE_DISMISS_VELOCITY = 700;
const DEFAULT_ACTIONS: readonly MusicListSelectionActionDefinition[] = [
    { kind: "apply-tags" },
    { kind: "remove-tags" },
    { kind: "add-to-queue" },
];

type TagAction = {
    mode: BulkTagMode;
    excludedTagIds?: readonly number[];
};

type ResolvedSelectionAction = MusicListSelectionAction & {
    tagAction?: TagAction;
};

/**
 * The toolbar sits in the shared bottom overlay when the screen has the bottom
 * row, and on the screen itself otherwise. The Apply and Remove tags popup is
 * always rendered here, by the screen, never inside the overlay: the overlay
 * hides whenever the keyboard is up, and a popup inside it hid with it, so
 * typing a new tag's name (or a tag value) raised the keyboard, hid the popup,
 * dropped the field's focus, and closed the keyboard again.
 */
export function MusicListSelectionToolbar(
    props: MusicListSelectionToolbarProps,
) {
    const focused = useIsFocused();
    const { bottomControlRowAvailable } = useScreenOverlayInsets();
    const shared = focused && bottomControlRowAvailable;
    const [tagAction, setTagAction] = useState<TagAction | null>(null);
    const content = useMemo(
        () => (
            <MusicListSelectionToolbarContent
                {...props}
                bottom={0}
                inOverlay
                onTagAction={setTagAction}
            />
        ),
        [props],
    );
    useRegisterBottomSelectionOverlay(shared ? content : null);
    const {
        tracks,
        userTags,
        userTagsMeta,
        tagsBySong,
        defaultTagsBySong,
        tagsLoading,
        suggestedTagsLoading,
    } = props;
    return (
        <>
            {!shared && focused ? (
                <MusicListSelectionToolbarContent
                    {...props}
                    onTagAction={setTagAction}
                />
            ) : null}
            {tagAction ? (
                <BulkTagSelectorPopup
                    mode={tagAction.mode}
                    tracks={tracks}
                    userTags={userTags}
                    userTagsMeta={userTagsMeta}
                    tagsBySong={tagsBySong}
                    defaultTagsBySong={defaultTagsBySong}
                    loading={
                        tagsLoading ||
                        (tagAction.mode === "apply" &&
                            tracks.length === 1 &&
                            suggestedTagsLoading)
                    }
                    excludedTagIds={tagAction.excludedTagIds}
                    onCancel={() => setTagAction(null)}
                    onComplete={() => setTagAction(null)}
                />
            ) : null}
        </>
    );
}

function MusicListSelectionToolbarContent({
    tracks,
    config,
    bottom,
    onClear,
    onHeightChange,
    inOverlay = false,
    onTagAction,
}: MusicListSelectionToolbarProps & {
    inOverlay?: boolean;
    /** Opens the Apply or Remove tags popup, which the screen renders. */
    onTagAction: (action: TagAction) => void;
}) {
    const [moreOpen, setMoreOpen] = useState(false);
    const [pendingActionId, setPendingActionId] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const { colors } = useTheme();
    const { addToQueue } = usePlaybackCommands();
    const openScreen = useOpenScreen();
    const session = useShownLiveSession();
    const { addSongs } = useLiveSessionWrites(session?.session_id ?? "");
    const requestSongs = useMemo(
        () => uniqueBy(sessionSongs(tracks), (song) => song.song_id),
        [tracks],
    );
    const [requestProgress, setRequestProgress] = useState<{
        sessionId: string;
        sent: Set<string>;
    } | null>(null);
    const songIds = useMemo(
        () => [...new Set(tracks.map((track) => track.catalogId ?? track.id))],
        [tracks],
    );
    const { canFavorite, canUnfavorite, setSelectedFavorites } =
        useSelectedSongFavorites(songIds, useMusicAccess().can("favorites"));
    const translateX = useSharedValue(0);
    const swipeStyle = useAnimatedStyle(() => {
        const offset = translateX.get();
        return {
            transform: [{ translateX: offset }],
            opacity: Math.max(0.35, 1 - Math.abs(offset) / 300),
        };
    });
    const dismissSelection = useCallback(() => onClear(), [onClear]);
    const swipeGesture = usePanGesture({
        activeOffsetX: [-16, 16],
        failOffsetY: [-12, 12],
        onUpdate: (event) => {
            "worklet";
            translateX.set(event.translationX);
        },
        onDeactivate: (event) => {
            "worklet";
            if (event.canceled) return;

            const shouldDismiss =
                Math.abs(event.translationX) >= SWIPE_DISMISS_DISTANCE ||
                Math.abs(event.velocityX) >= SWIPE_DISMISS_VELOCITY;
            if (shouldDismiss) {
                const direction =
                    event.translationX === 0
                        ? Math.sign(event.velocityX)
                        : Math.sign(event.translationX);
                translateX.set(
                    withTiming(direction * 500, { duration: 140 }, () =>
                        runOnJS(dismissSelection)(),
                    ),
                );
            } else {
                translateX.set(
                    withSpring(0, {
                        damping: 18,
                        stiffness: 220,
                    }),
                );
            }
        },
    });
    const configuredActions = useMemo<ResolvedSelectionAction[]>(
        () =>
            (config.actions ?? DEFAULT_ACTIONS).map((definition) => {
                switch (definition.kind) {
                    case "add-to-queue":
                        return {
                            id: "music-list:add-to-queue",
                            label: definition.label ?? "Add to queue",
                            icon: "list-outline",
                            onPress: addToQueue,
                        };
                    case "apply-tags":
                        return {
                            id: "music-list:apply-tags",
                            label: definition.label ?? "Apply tags",
                            icon: "pricetags",
                            onPress: () => undefined,
                            tagAction: {
                                mode: "apply",
                                excludedTagIds: definition.excludedTagIds,
                            },
                        };
                    case "remove-tags":
                        return {
                            id: "music-list:remove-tags",
                            label: definition.label ?? "Remove tags",
                            icon: "pricetags-outline",
                            onPress: () => undefined,
                            tagAction: { mode: "remove" },
                        };
                    case "custom":
                        return definition.action;
                }
            }),
        [addToQueue, config.actions],
    );
    const actions: ResolvedSelectionAction[] = [
        ...configuredActions,
        {
            id: "music-list:add-to-playlist",
            label: "Add to playlist",
            icon: "add-circle-outline",
            onPress: () =>
                openScreen({
                    pathname: "/add-to-playlist",
                    params: {
                        songIds: songIds.join(","),
                        title:
                            songIds.length === 1
                                ? tracks[0]?.title
                                : `${songIds.length} songs`,
                    },
                }),
        },
    ];
    if (canFavorite)
        actions.push({
            id: "music-list:favorite",
            label: "Favorite all",
            icon: "star-outline",
            onPress: () => setSelectedFavorites(true),
        });
    if (canUnfavorite)
        actions.push({
            id: "music-list:unfavorite",
            label: "Unfavorite all",
            icon: "star",
            onPress: () => setSelectedFavorites(false),
        });
    if (session?.can.suggest && requestSongs.length > 0) {
        // A role that can edit the queue adds the songs straight to it,
        // anyone else only suggests them to the host.
        const requestLabel = session.can.edit_queue
            ? "Queue all"
            : "Request all";
        actions.push({
            id: "music-list:request-all",
            label: requestLabel,
            icon: "hand-left-outline",
            onPress: async () => {
                const sessionId = session.session_id;
                const sentIds = new Set(
                    requestProgress?.sessionId === sessionId
                        ? requestProgress.sent
                        : [],
                );
                const remaining = requestSongs.filter(
                    (song) => !sentIds.has(song.song_id),
                );
                // The live-session endpoint accepts up to 100 songs per write.
                try {
                    for (let i = 0; i < remaining.length; i += 100) {
                        const batch = remaining.slice(i, i + 100);
                        await addSongs({ songs: batch });
                        for (const song of batch) sentIds.add(song.song_id);
                    }
                    setRequestProgress(null);
                } catch (error) {
                    const sent = requestSongs.filter((song) =>
                        sentIds.has(song.song_id),
                    ).length;
                    if (!sent) throw error;
                    setRequestProgress({ sessionId, sent: sentIds });
                    setActionError(
                        `${sent} of ${requestSongs.length} songs sent. ${classifyError(error).detail} ${requestLabel} again to send the rest.`,
                    );
                }
            },
        });
    }
    const overflowActions = actions.length > 3 ? actions.slice(2) : [];
    const visibleActions =
        overflowActions.length > 0
            ? [
                  ...actions.slice(0, 2),
                  {
                      id: "music-list:more",
                      label: "More",
                      icon: "ellipsis-horizontal" as const,
                      onPress: () => setMoreOpen(true),
                  },
              ]
            : actions;

    async function runAction(action: ResolvedSelectionAction) {
        if (pendingActionId || tracks.length === 0) return;
        setActionError(null);
        setPendingActionId(action.id);
        try {
            await action.onPress(tracks);
        } catch (error) {
            console.error(
                `Music list selection action failed: ${action.id}`,
                error,
            );
            setActionError(classifyError(error).detail);
        } finally {
            setPendingActionId(null);
        }
    }

    function handleAction(action: ResolvedSelectionAction) {
        if (tracks.length === 0) return;
        if (action.tagAction) {
            setMoreOpen(false);
            onTagAction(action.tagAction);
            return;
        }
        void runAction(action);
    }

    function handleLayout(event: LayoutChangeEvent) {
        onHeightChange(event.nativeEvent.layout.height);
    }

    return (
        <Animated.View
            className={inOverlay ? undefined : "absolute left-4 right-4 z-20"}
            style={inOverlay ? undefined : { bottom, borderRadius: 12 }}
            entering={
                inOverlay
                    ? undefined
                    : SlideInLeft.springify()
                          .damping(32)
                          .stiffness(520)
                          .mass(0.8)
            }
            exiting={inOverlay ? undefined : SlideOutLeft.duration(180)}
        >
            <GestureDetector gesture={swipeGesture}>
                <Animated.View
                    className="gap-1 rounded-xl p-2"
                    style={swipeStyle}
                    onLayout={handleLayout}
                >
                    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                        <GlassSurface
                            style={[
                                StyleSheet.absoluteFill,
                                { borderRadius: 12 },
                            ]}
                        />
                    </View>
                    <View className="relative min-h-7 justify-center">
                        <Text className="px-8 text-center text-sm font-bold text-popover-foreground">
                            {tracks.length} selected
                        </Text>
                        <Button
                            size="icon"
                            variant="ghost"
                            className="absolute right-0 h-7 w-7 rounded-full"
                            onPress={onClear}
                            accessibilityLabel="Clear track selection"
                        >
                            <Ionicons
                                name="close"
                                size={18}
                                color={colors.text}
                            />
                        </Button>
                    </View>
                    {tracks.length > 0 && actions.length ? (
                        <View className="flex-row items-stretch">
                            {visibleActions.map((action, index) => (
                                <View
                                    key={action.id}
                                    className="min-w-0 flex-1 flex-row items-stretch"
                                >
                                    {index > 0 ? (
                                        <View
                                            className="my-1 bg-border"
                                            style={{
                                                width: StyleSheet.hairlineWidth,
                                            }}
                                        />
                                    ) : null}
                                    <MusicListActionButton
                                        action={action}
                                        target={tracks}
                                        toolbar
                                        busy={pendingActionId === action.id}
                                        disabled={pendingActionId != null}
                                        onPress={() => {
                                            if (
                                                overflowActions.length > 0 &&
                                                index === 2
                                            ) {
                                                setMoreOpen(true);
                                            } else {
                                                handleAction(action);
                                            }
                                        }}
                                    />
                                </View>
                            ))}
                        </View>
                    ) : null}
                    {actionError ? (
                        <Text className="px-2 pb-1 text-sm text-destructive">
                            {actionError}
                        </Text>
                    ) : null}

                    <ModalPopup
                        visible={moreOpen && tracks.length > 0}
                        onClose={() => setMoreOpen(false)}
                        title="More actions"
                    >
                        {overflowActions.map((action) => (
                            <MusicListActionButton
                                key={action.id}
                                action={action}
                                target={tracks}
                                onPress={() => {
                                    setMoreOpen(false);
                                    handleAction(action);
                                }}
                                busy={pendingActionId === action.id}
                                disabled={pendingActionId != null}
                            />
                        ))}
                    </ModalPopup>
                </Animated.View>
            </GestureDetector>
        </Animated.View>
    );
}

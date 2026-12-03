import type { MusicItem } from "@apple-musickit";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { MusicListMultiSelectConfig } from "./types";
import {
    previewDragSelection,
    reduceMusicListSelection,
} from "./selection-utils";

const EMPTY_SELECTION: ReadonlySet<string> = new Set();
const NO_TRACKS: MusicItem[] = [];
const NO_TRACK_INDEX: ReadonlyMap<string, { track: MusicItem; index: number }> =
    new Map();

export function useMusicListSelection(
    displayedTracks: readonly MusicItem[],
    config?: MusicListMultiSelectConfig | null,
) {
    const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
        () => new Set(),
    );
    const [active, setActive] = useState(false);
    const spanBase = useRef<ReadonlySet<string>>(new Set());
    const clearHapticRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(
        () => () => {
            if (clearHapticRef.current) clearTimeout(clearHapticRef.current);
        },
        [],
    );
    const enabled = config != null;
    // only built while something is selected: a grouped list's rows change
    // every time a group opens, and nothing reads these otherwise
    const hasSelection = enabled && selectedIds.size > 0;
    const displayedTrackIndex = useMemo(
        () =>
            hasSelection
                ? new Map(
                      displayedTracks.map((track, index) => [
                          track.id,
                          { track, index },
                      ]),
                  )
                : NO_TRACK_INDEX,
        [displayedTracks, hasSelection],
    );
    const selectedTracks = useMemo(() => {
        if (!hasSelection) return NO_TRACKS;
        return [...selectedIds]
            .flatMap((id) => {
                const item = displayedTrackIndex.get(id);
                return item ? [item] : [];
            })
            .sort((left, right) => left.index - right.index)
            .map(({ track }) => track);
    }, [displayedTrackIndex, hasSelection, selectedIds]);
    const isSelecting = enabled && active;

    const onSelectionChange = config?.onSelectionChange;
    useEffect(() => {
        onSelectionChange?.(selectedTracks);
    }, [onSelectionChange, selectedTracks]);

    useEffect(() => {
        // Selection is scoped to the currently displayed result set.
        if (!hasSelection && enabled) return;
        // eslint-disable-next-line react-hooks/set-state-in-effect
        if (!enabled) setActive(false);
        setSelectedIds((currentIds) =>
            reduceMusicListSelection(
                currentIds,
                enabled
                    ? {
                          type: "reconcile",
                          availableIds: new Set(displayedTrackIndex.keys()),
                      }
                    : { type: "clear" },
            ),
        );
    }, [displayedTrackIndex, enabled, hasSelection]);

    const beginSelection = useCallback(
        (track: MusicItem) => {
            if (!enabled) return;
            triggerSelectionHaptic();
            setActive(true);
            setSelectedIds((currentIds) =>
                reduceMusicListSelection(currentIds, {
                    type: "select",
                    id: track.id,
                }),
            );
        },
        [enabled],
    );

    const toggleSelection = useCallback(
        (track: MusicItem) => {
            if (!enabled) return;
            triggerSelectionHaptic();
            setSelectedIds((currentIds) =>
                reduceMusicListSelection(currentIds, {
                    type: "toggle",
                    id: track.id,
                }),
            );
        },
        [enabled],
    );

    const clearSelection = useCallback(() => {
        // Double tap, so leaving selection mode feels different from toggling.
        triggerSelectionHaptic();
        const secondTap = setTimeout(triggerSelectionHaptic, 150);
        clearHapticRef.current = secondTap;
        setActive(false);
        setSelectedIds((currentIds) =>
            reduceMusicListSelection(currentIds, { type: "clear" }),
        );
    }, []);

    const addSpan = useCallback(
        (tracks: readonly MusicItem[], first: boolean) => {
            if (!enabled || tracks.length === 0) return;
            triggerSelectionHaptic();
            setActive(true);
            setSelectedIds((current) => {
                if (first) spanBase.current = new Set(current);
                return previewDragSelection(
                    spanBase.current,
                    tracks.map((track) => track.id),
                );
            });
        },
        [enabled],
    );

    return {
        enabled,
        isSelecting,
        selectedIds: enabled ? selectedIds : EMPTY_SELECTION,
        selectedTracks,
        beginSelection,
        toggleSelection,
        clearSelection,
        addSpan,
    };
}

function triggerSelectionHaptic() {
    void Haptics.selectionAsync().catch(() => {
        // Haptics are best-effort and should never block selection.
    });
}

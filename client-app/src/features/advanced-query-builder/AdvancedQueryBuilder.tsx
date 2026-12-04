import { useMemo, useState, type ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { LayoutAnimationConfig } from "react-native-reanimated";

import { Text } from "@/components/ui/text";
import {
    useBottomRowAnchor,
    useRaiseAssistantButton,
    useScreenOverlayInsets,
} from "@/lib/screen-overlay";
import {
    OVERLAY_GAP,
    PLAYER_CONTROL_SIZE,
    PLAYER_ROW_GAP,
} from "@/lib/screen-overlay-geometry";
import { Tag } from "@/lib/types";

import {
    addChild,
    createFilter,
    createGroup,
    removeNode,
    setConjunction,
    updateFilter,
    withField,
    withOp,
} from "./AdvancedQueryUtils";
import { BuilderActions, BuilderTags, FilterGroup } from "./FilterGroup";
import { AdvancedGroupNode } from "./types";

type Props = {
    resultsAction?: ReactNode;
    historyAction?: ReactNode;
    /** The user's own tags. */
    tags: Tag[];
    /** My Plays and the rest, offered after the user's own tags. */
    activityTags: Tag[];
    /** Include suggested tags is on, so the field picker offers them. */
    includeSuggested: boolean;
    /** The suggested tags the drafts already use. */
    suggestedTags: Tag[];
    root: AdvancedGroupNode;
    setRoot: (
        update: (root: AdvancedGroupNode) => AdvancedGroupNode,
        coalesceKey?: string,
    ) => void;
    /** `setRoot` for an edit that puts `tag`, a suggested tag, in the tree. */
    setRootWithSuggestedTag: (
        update: (root: AdvancedGroupNode) => AdvancedGroupNode,
        tag: Tag,
    ) => void;
    /** Shown beneath the editor when the current tree cannot be compiled. */
    message?: string | null;
};

/**
 * Obsidian-style filter builder: nested groups of "where <tag> <op> <value>"
 * lines. The screen owns the tree and the fetch; this only edits the tree.
 */
export function AdvancedQueryBuilder({
    resultsAction,
    historyAction,
    tags,
    activityTags,
    includeSuggested,
    suggestedTags,
    root,
    setRoot,
    setRootWithSuggestedTag,
    message,
}: Props) {
    const { bottomControlRowVisible } = useScreenOverlayInsets();
    // The results and history row sits on the bottom row itself, undo and
    // redo at its left, results at its right: a gap over the player, or over
    // the tab bar with no player. The assistant button, which otherwise takes
    // the row's right end, sits the same gap above it while this screen shows.
    const {
        bottom: actionsBottom,
        measureRef,
        onMeasureLayout,
    } = useBottomRowAnchor();
    const [rowHeight, setRowHeight] = useState(0);
    useRaiseAssistantButton(rowHeight > 0 ? rowHeight + PLAYER_ROW_GAP : 0);
    // the scroll runs on under the row and the raised assistant above it
    const scrollBottom =
        OVERLAY_GAP * 2 +
        rowHeight +
        (bottomControlRowVisible ? PLAYER_ROW_GAP + PLAYER_CONTROL_SIZE : 0);
    const builderTags = useMemo<BuilderTags>(() => {
        const ownIds = new Set([...tags, ...activityTags].map((tag) => tag.id));
        const suggested = includeSuggested
            ? suggestedTags.filter((tag) => !ownIds.has(tag.id))
            : [];
        const every = [...tags, ...activityTags, ...suggested];
        return {
            list: tags,
            activity: activityTags,
            includeSuggested,
            suggested,
            suggestedIds: new Set(suggested.map((tag) => tag.id)),
            byId: new Map(every.map((tag) => [tag.id, tag])),
            types: new Map(every.map((tag) => [tag.id, tag.type])),
        };
    }, [tags, activityTags, includeSuggested, suggestedTags]);

    const actions = useMemo<BuilderActions>(
        () => ({
            addFilter: (groupId) =>
                setRoot((r) => addChild(r, groupId, createFilter())),
            addGroup: (groupId) =>
                setRoot((r) => addChild(r, groupId, createGroup())),
            remove: (nodeId) => setRoot((r) => removeNode(r, nodeId)),
            setConjunction: (groupId, conjunction) =>
                setRoot((r) => setConjunction(r, groupId, conjunction)),
            setFilterField: (filterId, field) =>
                setRoot((r) =>
                    updateFilter(r, filterId, (f) =>
                        withField(f, field, builderTags.types),
                    ),
                ),
            pickSuggestedTag: (filterId, tag) => {
                // the tag is not in `types` until the edit lands
                const types = new Map(builderTags.types).set(tag.id, tag.type);
                setRootWithSuggestedTag(
                    (r) =>
                        updateFilter(r, filterId, (f) =>
                            withField(f, { kind: "tag", tagId: tag.id }, types),
                        ),
                    tag,
                );
            },
            setFilterOp: (filterId, op) =>
                setRoot((r) =>
                    updateFilter(r, filterId, (f) =>
                        withOp(f, op, builderTags.types),
                    ),
                ),
            updateFilter: (filterId, update) =>
                setRoot(
                    (r) => updateFilter(r, filterId, update),
                    `value:${filterId}`,
                ),
        }),
        [setRoot, setRootWithSuggestedTag, builderTags],
    );

    return (
        <View
            ref={measureRef}
            onLayout={onMeasureLayout}
            className="flex-1 gap-3 px-4 pt-4"
            style={{ paddingBottom: actionsBottom }}
        >
            <ScrollView
                className="flex-1"
                contentContainerStyle={{ paddingBottom: scrollBottom }}
                keyboardShouldPersistTaps="handled"
            >
                {/* the filters already there when the builder opens, like the
                    default empty one, just appear. their fade in could fail to
                    start while the whole builder mounts and leave the row at
                    zero opacity, a blank gap. filters added later still
                    animate */}
                <LayoutAnimationConfig skipEntering>
                    <FilterGroup
                        group={root}
                        isRoot
                        tags={builderTags}
                        actions={actions}
                    />
                </LayoutAnimationConfig>
            </ScrollView>

            <View
                pointerEvents="box-none"
                className="absolute right-5 left-5 flex-row items-start justify-between"
                style={{ bottom: actionsBottom }}
                onLayout={(event) =>
                    setRowHeight(event.nativeEvent.layout.height)
                }
            >
                <View>{historyAction}</View>
                {resultsAction}
            </View>
            {message && (
                <Text className="mb-14 text-center text-sm text-muted-foreground">
                    {message}
                </Text>
            )}
        </View>
    );
}

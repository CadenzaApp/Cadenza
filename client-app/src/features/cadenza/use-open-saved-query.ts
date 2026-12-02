import { useCallback } from "react";

import { useToast } from "@/components/custom/toast";
import { useAccount } from "@/lib/account";
import type { SavedQuery } from "@/lib/routes/saved-queries";
import {
    useActivityTags,
    useDefaultTags,
    useUserTags,
} from "@/lib/routes/tags";
import type { Tag } from "@/lib/types";

import {
    isQueryJSON,
    prepareQueryLoad,
    unknownQueryTagIds,
} from "./query-load";
import { readQuerySettings, setQuerySetting } from "./query-settings";
import { needsSuggestions } from "./query-workspace";
import {
    dispatchWorkspace,
    getWorkspaceHistory,
} from "./query-workspace-store";
import { useShowQueryBuilder } from "./use-show-query-builder";

const NO_TAGS: Tag[] = [];
/**
 * Suggested tags looked up for a query that names one. There is no lookup by
 * id, so this is the most used ones, the most the backend gives.
 */
const SUGGESTED_TAG_LOOKUP = 50;

/**
 * Opens `saved` in the query builder, for editing into a new query: loads it
 * into Simple when it fits and Advanced when it does not, as one undo step,
 * and switches to the Cadenza tab. The builder's Undo brings back what was
 * there.
 *
 * The builder's two matching settings, library or tagged and Include
 * suggested tags, are set to the ones the query was saved with, so it matches
 * the same songs, and a toast says which changed. Include suggested tags is
 * never turned off while a draft holds a suggested tag.
 *
 * A query naming a tag the user no longer has does not open; a toast says so.
 */
export function useOpenSavedQueryInBuilder(saved: SavedQuery | null) {
    const showQueryBuilder = useShowQueryBuilder();
    const { showToast } = useToast();
    const accountId = useAccount().account?.id ?? null;
    const { userTags } = useUserTags();
    const { activityTags } = useActivityTags();
    const own = userTags ?? NO_TAGS;
    const activity = activityTags ?? NO_TAGS;
    const tagsLoaded = userTags !== undefined && activityTags !== undefined;
    // suggested tags are read only when the query names a tag that is not
    // the user's own or an activity tag
    const needsSuggested =
        saved !== null &&
        tagsLoaded &&
        isQueryJSON(saved.query) &&
        unknownQueryTagIds(saved.query, { own, activity }).length > 0;
    const { defaultTags, defaultTagsLoading } = useDefaultTags(
        "",
        needsSuggested,
        SUGGESTED_TAG_LOOKUP,
    );

    return useCallback(async () => {
        if (!saved) return;
        if (!tagsLoaded || (needsSuggested && defaultTagsLoading)) {
            showToast(
                "Your tags are still loading. Try again in a moment.",
                "Couldn't Open Query",
                "error",
            );
            return;
        }
        const loaded = prepareQueryLoad(saved.query, "simple", {
            own,
            activity,
            suggested: defaultTags ?? NO_TAGS,
        });
        if (!loaded) {
            showToast(
                "It uses a tag that no longer exists.",
                "Couldn't Open Query",
                "error",
            );
            return;
        }

        const settings = await readQuerySettings();
        dispatchWorkspace(accountId, { type: "load", update: loaded.load });

        // the settings it was saved with, so it matches the same songs
        const changed: string[] = [];
        if (settings.libraryOrTagged !== saved.library_or_tagged) {
            setQuerySetting("libraryOrTagged", saved.library_or_tagged);
            changed.push(
                `${saved.library_or_tagged ? "turned on" : "turned off"} Show songs only in library or tagged`,
            );
        }
        const present = getWorkspaceHistory(accountId).present;
        if (
            present.includeSuggested !== saved.consider_default_tags &&
            (saved.consider_default_tags || !needsSuggestions(present))
        ) {
            setQuerySetting("includeSuggested", saved.consider_default_tags);
            changed.push(
                `${saved.consider_default_tags ? "turned on" : "turned off"} Show suggested tags`,
            );
        }

        showQueryBuilder();
        if (changed.length > 0) {
            const sentence = changed.join(" and ");
            showToast(
                `${sentence[0].toUpperCase()}${sentence.slice(1)} to match this query.`,
                "Query Settings Changed",
                "info",
            );
        }
    }, [
        accountId,
        activity,
        defaultTags,
        defaultTagsLoading,
        needsSuggested,
        own,
        saved,
        showQueryBuilder,
        showToast,
        tagsLoaded,
    ]);
}

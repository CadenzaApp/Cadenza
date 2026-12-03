/**
 * Turns a stored query (an assistant card's, a saved query's) into a `load`
 * of the query builder: Simple when the query fits it, Advanced when it does
 * not, which holds any query. Pure, so `query-load.test.ts` runs it under
 * `node --test`.
 */

import { queryTagIds, type QueryJSON } from "../../lib/query-json.ts";
import type { Tag } from "../../lib/types.ts";
import {
    queryToAdvanced,
    queryToSimple,
} from "../query-builder/QueryImport.ts";
import type { QueryWorkspace } from "./query-workspace.ts";

/** The tags a loaded query can name. */
export type LoadTags = {
    own: readonly Tag[];
    activity: readonly Tag[];
    /** Shared default tags, shown as suggested. */
    suggested?: readonly Tag[];
};

export type QueryLoad = {
    query: QueryJSON;
    /** The builder the query loads into. */
    mode: "simple" | "advanced";
    /** The `load` update: the query replaces that builder's draft. */
    load: (current: QueryWorkspace) => QueryWorkspace;
};

export function isQueryJSON(value: unknown): value is QueryJSON {
    return (
        typeof value === "object" &&
        value !== null &&
        "where" in value &&
        typeof (value as { where: unknown }).where === "object" &&
        (value as { where: unknown }).where !== null
    );
}

/** The ids of tags `query` names that are in none of `tags`. */
export function unknownQueryTagIds(query: QueryJSON, tags: LoadTags): number[] {
    const known = new Set(
        [...tags.own, ...tags.activity, ...(tags.suggested ?? [])].map(
            (tag) => tag.id,
        ),
    );
    return queryTagIds(query).filter((id) => !known.has(id));
}

/** `current` with `added` in it, each tag once. */
function withTags(current: Tag[], added: readonly Tag[]): Tag[] {
    if (added.every((tag) => current.some((held) => held.id === tag.id))) {
        return current;
    }
    return [
        ...new Map([...current, ...added].map((tag) => [tag.id, tag])).values(),
    ];
}

/**
 * The load for `query`, or null when it is not a query or names a tag in none
 * of `tags` (deleted since, say). `prefer` is a preference: a query Simple
 * cannot hold goes to Advanced. Suggested tags the query names join the
 * drafts' suggested tags, so the builder can draw them and keeps Include
 * suggested tags on while they are there.
 */
export function prepareQueryLoad(
    query: unknown,
    prefer: "simple" | "advanced",
    tags: LoadTags,
): QueryLoad | null {
    if (!isQueryJSON(query)) return null;
    if (unknownQueryTagIds(query, tags).length > 0) return null;

    const ownIds = new Set(
        [...tags.own, ...tags.activity].map((tag) => tag.id),
    );
    const named = new Set(queryTagIds(query));
    // a tag the user owns wins over a suggested one with the same id
    const suggestedUsed = (tags.suggested ?? []).filter(
        (tag) => named.has(tag.id) && !ownIds.has(tag.id),
    );
    const lookup = {
        tags: new Map(
            [...tags.own, ...tags.activity].map((tag) => [tag.id, tag]),
        ),
        suggested: new Map(suggestedUsed.map((tag) => [tag.id, tag])),
    };

    const conditions =
        prefer === "simple" ? queryToSimple(query, lookup) : null;
    if (conditions) {
        const connector = conditions[0]?.rememberedNextConnector ?? "and";
        return {
            query,
            mode: "simple",
            load: (current) => ({
                ...current,
                mode: "simple",
                conditions,
                connector,
                suggestedTags: withTags(current.suggestedTags, suggestedUsed),
            }),
        };
    }
    const advancedRoot = queryToAdvanced(query);
    return {
        query,
        mode: "advanced",
        load: (current) => ({
            ...current,
            mode: "advanced",
            advancedInitialized: true,
            advancedRoot,
            suggestedTags: withTags(current.suggestedTags, suggestedUsed),
        }),
    };
}

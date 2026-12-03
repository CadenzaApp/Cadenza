/**
 * Where a play started, when that was somewhere worth ranking.
 *
 * A playlist or a query is not a property of a song, so nothing on the track
 * says it. The screen that starts the queue knows, hands it to `playQueue`, and
 * the play recorder writes it onto `play_counted` as `source_kind`, `source_id`
 * and `source_name`. The backend's playlist and query rankings group on those.
 *
 * Pure apart from a type import, so `play-source.test.ts` runs it under
 * `node --test`.
 */

import type { QueryJSON } from "./query-json";

const AGO_UNITS = [
    [31_536_000, "year"],
    [2_592_000, "month"],
    [604_800, "week"],
    [86_400, "day"],
    [3600, "hour"],
    [60, "min"],
] as const;

export function formatPlaybackAgo(playedAt: number, now: number) {
    if (!Number.isFinite(playedAt) || !Number.isFinite(now)) return undefined;
    const elapsed = Math.max(60, Math.floor((now - playedAt) / 1000));
    for (const [size, unit] of AGO_UNITS) {
        if (elapsed < size) continue;
        const count = Math.floor(elapsed / size);
        return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
    }
}

/**
 * `playlist` is an Apple Music library playlist, `shared_playlist` a Cadenza
 * one (its id is the backend's playlist id), and `live_session` a live
 * session (its id is the session's uuid). They are kept apart so ids from one
 * never rank as the other.
 */
export type PlaySourceKind =
    | "playlist"
    | "query"
    | "shared_playlist"
    | "live_session";

export type PlaySource = {
    kind: PlaySourceKind;
    /**
     * What opens it again. A playlist's library id, or for a query the query
     * itself, from `encodeQuerySource`.
     */
    id: string;
    /** What the ranking shows. The newest name wins on the backend. */
    name: string;
};

/** What reruns a query, with a saved id when playback started from one. */
export type QuerySource = {
    query: QueryJSON;
    suggested: boolean;
    libraryOrTagged?: boolean;
    savedId?: number;
};

/**
 * The query source keeps enough data to reopen it even if a save is deleted.
 */
export function encodeQuerySource(source: QuerySource): string {
    return JSON.stringify({
        query: source.query,
        suggested: source.suggested,
        libraryOrTagged: source.libraryOrTagged,
        savedId: source.savedId,
    });
}

/** Compare playback sources across JSONB round trips that reorder object keys. */
export function querySourceKey(
    source: QuerySource,
    legacyName?: string,
): string {
    if (source.savedId !== undefined) return `saved:${source.savedId}`;
    const { query, suggested, libraryOrTagged } = source;
    return JSON.stringify(
        {
            query,
            suggested,
            libraryOrTagged,
            legacyName: libraryOrTagged === undefined ? legacyName : undefined,
        },
        (_key, value) =>
            value && typeof value === "object" && !Array.isArray(value)
                ? Object.fromEntries(
                      Object.keys(value)
                          .sort()
                          .map((key) => [key, value[key]]),
                  )
                : value,
    );
}

/** The query back out of a source id, or null when it is not one. */
export function decodeQuerySource(id: string): QuerySource | null {
    try {
        const value: unknown = JSON.parse(id);
        if (typeof value !== "object" || value === null) return null;
        const { query, suggested, libraryOrTagged, savedId } = value as Record<
            string,
            unknown
        >;
        if (typeof query !== "object" || query === null) return null;
        if (!("where" in query)) return null;
        return {
            query: query as QueryJSON,
            suggested: suggested === true,
            ...(typeof libraryOrTagged === "boolean"
                ? { libraryOrTagged }
                : {}),
            ...(typeof savedId === "number" &&
            Number.isSafeInteger(savedId) &&
            savedId > 0
                ? { savedId }
                : {}),
        };
    } catch {
        return null;
    }
}

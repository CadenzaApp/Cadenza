import assert from "node:assert/strict";
import test from "node:test";

import {
    decodeQuerySource,
    encodeQuerySource,
    formatPlaybackAgo,
    querySourceKey,
} from "./play-source.ts";
import type { QueryJSON } from "./query-json.ts";

test("playback recency starts at a minute and uses larger units", () => {
    const now = Date.parse("2026-12-03T00:00:00Z");
    assert.equal(formatPlaybackAgo(now - 10_000, now), "1 min ago");
    assert.equal(formatPlaybackAgo(now - 120_000, now), "2 mins ago");
    assert.equal(formatPlaybackAgo(now - 3_600_000, now), "1 hour ago");
    assert.equal(formatPlaybackAgo(now - 14 * 86_400_000, now), "2 weeks ago");
});

test("saved queries retain their identity and scope across playback", () => {
    const source = {
        query: QUERY,
        suggested: true,
        libraryOrTagged: true,
        savedId: 42,
    };
    assert.deepEqual(decodeQuerySource(encodeQuerySource(source)), source);
    assert.notEqual(
        querySourceKey(source),
        querySourceKey({ ...source, savedId: 43 }),
    );
});

const QUERY: QueryJSON = {
    where: {
        and: [
            { filter: { field: "tag", tag_id: 1, op: "is_applied" } },
            { filter: { field: "tag", tag_id: 2, op: "is_not_applied" } },
        ],
    },
};

test("a query source round trips", () => {
    for (const suggested of [true, false]) {
        const id = encodeQuerySource({ query: QUERY, suggested });
        assert.deepEqual(decodeQuerySource(id), { query: QUERY, suggested });
    }
});

test("the same query encodes the same way, so it ranks as one row", () => {
    assert.equal(
        encodeQuerySource({ query: QUERY, suggested: false }),
        encodeQuerySource({
            query: JSON.parse(JSON.stringify(QUERY)),
            suggested: false,
        }),
    );
});

test("anything that is not a query source decodes to null", () => {
    for (const id of ["", "p.abc", "null", "{}", '{"query":1}', "[1]"]) {
        assert.equal(decodeQuerySource(id), null, id);
    }
});

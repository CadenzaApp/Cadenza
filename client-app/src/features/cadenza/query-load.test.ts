import assert from "node:assert/strict";
import test from "node:test";

import type { QueryJSON, QueryJSONNode } from "../../lib/query-json.ts";
import type { Tag } from "../../lib/types.ts";
import { buildAdvancedQuery } from "../advanced-query-builder/AdvancedQueryUtils.ts";
import { queryToJSON } from "../query-builder/QueryUtils.ts";
import { prepareQueryLoad, unknownQueryTagIds } from "./query-load.ts";
import { initialWorkspaceHistory } from "./query-workspace.ts";

const tag = (id: number, name: string): Tag => ({
    id,
    name,
    color: "#123456",
    type: "basic",
});
const chill = tag(1, "chill");
const gym = tag(2, "gym");
const focus = tag(3, "focus");
const sad = tag(90, "sad");
const tags = { own: [chill, gym, focus], activity: [] };
const tagTypes = new Map(
    [chill, gym, focus, sad].map((item) => [item.id, item.type]),
);
const applied = (id: number): QueryJSONNode => ({
    filter: { field: "tag", tag_id: id, op: "is_applied" },
});
const blank = initialWorkspaceHistory().present;

const chillOrGym: QueryJSON = { where: { or: [applied(1), applied(2)] } };
// an "and" inside an "or" inside an "and": deeper than Simple's groups go
const nested: QueryJSON = {
    where: {
        and: [
            applied(1),
            { or: [applied(2), { and: [applied(3), applied(1)] }] },
        ],
    },
};

test("a query Simple can hold loads into Simple as the same query", () => {
    const loaded = prepareQueryLoad(chillOrGym, "simple", tags);
    assert.ok(loaded);
    assert.equal(loaded.mode, "simple");
    const workspace = loaded.load(blank);
    assert.equal(workspace.mode, "simple");
    assert.deepEqual(queryToJSON(workspace.conditions), chillOrGym);
    // the other draft and the suggested tags are left alone
    assert.equal(workspace.advancedRoot, blank.advancedRoot);
    assert.equal(workspace.suggestedTags, blank.suggestedTags);
});

test("a query Simple cannot hold loads into Advanced", () => {
    const loaded = prepareQueryLoad(nested, "simple", tags);
    assert.ok(loaded);
    assert.equal(loaded.mode, "advanced");
    const workspace = loaded.load(blank);
    assert.equal(workspace.mode, "advanced");
    assert.equal(workspace.advancedInitialized, true);
    // the simple draft is left alone
    assert.equal(workspace.conditions, blank.conditions);
    assert.deepEqual(buildAdvancedQuery(workspace.advancedRoot, tagTypes), {
        ok: true,
        query: nested,
    });
});

test("asking for Advanced loads Advanced even when Simple fits", () => {
    const loaded = prepareQueryLoad(chillOrGym, "advanced", tags);
    assert.equal(loaded?.mode, "advanced");
});

test("a query naming a tag the user does not have does not load", () => {
    const query: QueryJSON = { where: { and: [applied(1), applied(77)] } };
    assert.deepEqual(unknownQueryTagIds(query, tags), [77]);
    assert.equal(prepareQueryLoad(query, "simple", tags), null);
});

test("something that is not a query does not load", () => {
    assert.equal(prepareQueryLoad({ nope: true }, "simple", tags), null);
    assert.equal(prepareQueryLoad(null, "simple", tags), null);
});

test("a suggested tag loads as suggested and joins the drafts' suggested tags", () => {
    const query: QueryJSON = { where: { and: [applied(1), applied(90)] } };
    const loaded = prepareQueryLoad(query, "simple", {
        ...tags,
        suggested: [sad, tag(91, "unused")],
    });
    assert.ok(loaded);
    assert.equal(loaded.mode, "simple");
    const workspace = loaded.load(blank);
    assert.deepEqual(
        workspace.suggestedTags.map((item) => item.id),
        [90],
    );
    const pill = workspace.conditions.find(
        (condition) => condition.kind === "tag" && condition.tag.id === 90,
    );
    assert.ok(pill && pill.kind === "tag" && pill.suggested);
});

test("a suggested tag in an advanced query joins the suggested tags too", () => {
    const query: QueryJSON = {
        where: {
            and: [
                applied(1),
                { or: [applied(90), { and: [applied(2), applied(3)] }] },
            ],
        },
    };
    const loaded = prepareQueryLoad(query, "simple", {
        ...tags,
        suggested: [sad],
    });
    assert.equal(loaded?.mode, "advanced");
    assert.deepEqual(
        loaded?.load(blank).suggestedTags.map((item) => item.id),
        [90],
    );
});

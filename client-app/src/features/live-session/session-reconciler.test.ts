import assert from "node:assert/strict";
import test from "node:test";

import {
    applyOps,
    echoesOwnReport,
    hostQueueIds,
    hostTarget,
    reconcile,
    shouldCorrectDrift,
    type LocalQueue,
} from "./session-reconciler.ts";

/** Reconciles, applies, and checks the upcoming songs now match. */
function check(local: LocalQueue, target: string[]) {
    const ops = reconcile(local, target);
    assert.ok(!ops.some((op) => op.kind === "replace"), "should not replace");
    const after = applyOps(local, ops);
    assert.deepEqual(after.slice(local.index), target);
    return ops;
}

test("a different current song replaces the queue", () => {
    assert.deepEqual(reconcile({ songIds: ["a", "b"], index: 0 }, ["b", "c"]), [
        { kind: "replace" },
    ]);
    assert.deepEqual(reconcile({ songIds: [], index: -1 }, ["a"]), [
        { kind: "replace" },
    ]);
});

test("an in sync queue needs nothing", () => {
    assert.deepEqual(
        reconcile({ songIds: ["a", "b", "c"], index: 0 }, ["a", "b", "c"]),
        [],
    );
    assert.deepEqual(reconcile({ songIds: ["a"], index: 0 }, []), []);
});

test("songs added, moved, and removed upstream are mirrored", () => {
    check({ songIds: ["a", "b"], index: 0 }, ["a", "b", "c"]);
    check({ songIds: ["a", "b", "c", "d"], index: 0 }, ["a", "d", "b", "c"]);
    check({ songIds: ["a", "b", "c", "d"], index: 0 }, ["a", "c"]);
    check({ songIds: ["a", "b", "c"], index: 0 }, ["a", "x", "c", "y"]);
});

test("a big change is one batch, not a call per song", () => {
    const many = Array.from({ length: 100 }, (_, i) => `s${i}`);
    // a playlist added at the end
    assert.deepEqual(
        check({ songIds: ["a", "b"], index: 0 }, ["a", "b", ...many]),
        [{ kind: "insert", where: "end", songIds: many }],
    );
    // a playlist played next
    assert.deepEqual(
        check({ songIds: ["a", "b"], index: 0 }, ["a", ...many, "b"]),
        [{ kind: "insert", where: "next", songIds: many }],
    );
    // into the middle: the two songs after it come out and go back in
    const ops = check({ songIds: ["a", "b", "c", "d"], index: 0 }, [
        "a",
        "b",
        ...many,
        "c",
        "d",
    ]);
    assert.equal(ops.length, 3);
});

test("one song into the middle moves down instead", () => {
    const ops = check({ songIds: ["a", "b", "c", "d", "e"], index: 0 }, [
        "a",
        "b",
        "x",
        "c",
        "d",
        "e",
    ]);
    assert.deepEqual(ops, [
        { kind: "insert", where: "next", songIds: ["x"] },
        { kind: "move", from: 1, to: 2 },
    ]);
});

test("songs already played before the current one are left alone", () => {
    const ops = check({ songIds: ["old", "a", "b"], index: 1 }, [
        "a",
        "c",
        "b",
    ]);
    assert.ok(ops.every((op) => op.kind !== "remove" || op.index > 1));
});

test("drift is corrected past 2 s, at most every 5 s", () => {
    assert.equal(shouldCorrectDrift(10_000, 11_500, 60_000), false);
    assert.equal(shouldCorrectDrift(10_000, 12_500, 60_000), true);
    assert.equal(shouldCorrectDrift(10_000, 12_500, 1_000), false);
});

test("the host's queue starts on the song its phone plays", () => {
    const entries = [{ song_id: "a" }, { song_id: "b" }, { song_id: "c" }];
    // the phone moved on before its report landed
    assert.deepEqual(hostTarget(entries, "b"), [
        { song_id: "b" },
        { song_id: "c" },
    ]);
    assert.deepEqual(hostTarget(entries, "x"), []);
    assert.deepEqual(hostTarget(entries, null), []);
});

test("the host's phone holds the session's songs after one it does not have", () => {
    const entries = [{ song_id: "a" }, { song_id: "b" }, { song_id: "c" }];
    // on a session song: that song and what follows
    assert.deepEqual(hostQueueIds(entries, entries, "b"), ["b", "c"]);
    // on a song the session left out: it, then the whole session
    assert.deepEqual(hostQueueIds(entries, entries, "i.lib"), [
        "i.lib",
        "a",
        "b",
        "c",
    ]);
    assert.deepEqual(hostQueueIds(entries, entries, null), []);
    // and reconcile only adds after it, never replacing what plays
    const local = { songIds: ["i.lib"], index: 0 };
    const ops = reconcile(local, hostQueueIds(entries, entries, "i.lib"));
    assert.deepEqual(applyOps(local, ops), ["i.lib", "a", "b", "c"]);
});

test("only the very next version from our own report is skipped", () => {
    assert.equal(echoesOwnReport(5, 4, [5]), true);
    // a report that moved on, like onto the last song on repeat all, is not
    // kept as our own, so the songs put back reach the phone
    assert.equal(echoesOwnReport(5, 4, []), false);
    // a version in between holds something else too
    assert.equal(echoesOwnReport(5, 3, [5]), false);
    assert.equal(echoesOwnReport(5, null, [5]), false);
});

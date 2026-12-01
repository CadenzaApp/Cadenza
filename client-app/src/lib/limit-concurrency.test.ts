import assert from "node:assert/strict";
import test from "node:test";

import { limitConcurrency } from "./limit-concurrency.ts";

/** A call that stays running until `finish` is called. */
function gate() {
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
        finish = resolve;
    });
    return { done, finish };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("runs at most max calls at once, the rest in order", async () => {
    const run = limitConcurrency(2);
    const gates = [gate(), gate(), gate(), gate()];
    const started: number[] = [];
    const calls = gates.map((g, index) =>
        run(async () => {
            started.push(index);
            await g.done;
            return index;
        }),
    );

    await tick();
    assert.deepEqual(started, [0, 1]);

    gates[1].finish();
    await tick();
    assert.deepEqual(started, [0, 1, 2]);

    gates[0].finish();
    gates[2].finish();
    gates[3].finish();
    assert.deepEqual(await Promise.all(calls), [0, 1, 2, 3]);
    assert.deepEqual(started, [0, 1, 2, 3]);
});

test("a call that throws frees its place", async () => {
    const run = limitConcurrency(1);
    await assert.rejects(
        run(async () => {
            throw new Error("boom");
        }),
        /boom/,
    );
    assert.equal(await run(async () => "next"), "next");
});

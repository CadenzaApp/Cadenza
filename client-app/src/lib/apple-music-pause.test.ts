import assert from "node:assert/strict";
import test from "node:test";

import { createReadPause } from "./apple-music-pause.ts";

const POLICY = { initialMs: 30_000, maxMs: 300_000 };

function clock() {
    let time = 1_000_000;
    return {
        now: () => time,
        advance: (ms: number) => {
            time += ms;
        },
    };
}

test("reads may go out before any 429", () => {
    const pause = createReadPause(POLICY, clock().now);
    assert.equal(pause.remainingMs(), 0);
});

test("a 429 pauses reads for the first pause", () => {
    const time = clock();
    const pause = createReadPause(POLICY, time.now);
    pause.reportRateLimited();
    assert.equal(pause.remainingMs(), 30_000);
    time.advance(10_000);
    assert.equal(pause.remainingMs(), 20_000);
    time.advance(20_000);
    assert.equal(pause.remainingMs(), 0);
});

test("a 429 during a pause neither restarts nor lengthens it", () => {
    const time = clock();
    const pause = createReadPause(POLICY, time.now);
    pause.reportRateLimited();
    time.advance(5_000);
    pause.reportRateLimited();
    assert.equal(pause.remainingMs(), 25_000);
});

test("each 429 after a pause doubles the next one, up to the cap", () => {
    const time = clock();
    const pause = createReadPause(POLICY, time.now);
    const pauses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
        pause.reportRateLimited();
        const remaining = pause.remainingMs();
        pauses.push(remaining);
        time.advance(remaining);
    }
    assert.deepEqual(
        pauses,
        [30_000, 60_000, 120_000, 240_000, 300_000, 300_000],
    );
});

test("a read that goes through after a pause sets it back to the first pause", () => {
    const time = clock();
    const pause = createReadPause(POLICY, time.now);
    pause.reportRateLimited();
    time.advance(30_000);
    pause.reportRateLimited();
    time.advance(60_000);
    pause.reportSuccess();
    pause.reportRateLimited();
    assert.equal(pause.remainingMs(), 30_000);
});

test("a read that lands during a pause does not reset the next one", () => {
    const time = clock();
    const pause = createReadPause(POLICY, time.now);
    pause.reportRateLimited();
    time.advance(1_000);
    pause.reportSuccess();
    time.advance(29_000);
    pause.reportRateLimited();
    assert.equal(pause.remainingMs(), 60_000);
});

test("Apple's own wait wins when it is longer", () => {
    const time = clock();
    const pause = createReadPause(POLICY, time.now);
    pause.reportRateLimited(600_000);
    assert.equal(pause.remainingMs(), 600_000);
});

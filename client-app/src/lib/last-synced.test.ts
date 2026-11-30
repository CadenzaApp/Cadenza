import assert from "node:assert/strict";
import test from "node:test";

import {
    AUTO_SYNC_INTERVAL_MS,
    FAILED_SYNC_RETRY_MS,
    formatSyncedAgo,
    shouldAutoSync,
} from "./last-synced.ts";

const MINUTE = 60_000;
const NOW = 1_000_000_000_000;

test("under a minute, or a clock that ran backwards, is just now", () => {
    assert.equal(formatSyncedAgo(NOW - 59_000, NOW), "just now");
    assert.equal(formatSyncedAgo(NOW + MINUTE, NOW), "just now");
});

test("counts minutes, then hours, then days", () => {
    assert.equal(formatSyncedAgo(NOW - 2 * MINUTE, NOW), "2 min ago");
    assert.equal(formatSyncedAgo(NOW - 60 * MINUTE, NOW), "1 hour ago");
    assert.equal(formatSyncedAgo(NOW - 5 * 60 * MINUTE, NOW), "5 hours ago");
    assert.equal(formatSyncedAgo(NOW - 24 * 60 * MINUTE, NOW), "yesterday");
    assert.equal(formatSyncedAgo(NOW - 72 * 60 * MINUTE, NOW), "3 days ago");
});

const HOUR = 60 * MINUTE;
const NEVER = { lastSyncedAt: null, lastFailedAt: null, freshSignIn: false };

test("syncs on its own when this device has never synced", () => {
    assert.equal(shouldAutoSync({ now: NOW, ...NEVER }), true);
});

test("skips the automatic sync within six hours of a complete one", () => {
    const at = (ago: number) =>
        shouldAutoSync({ now: NOW, ...NEVER, lastSyncedAt: NOW - ago });
    assert.equal(AUTO_SYNC_INTERVAL_MS, 6 * HOUR);
    assert.equal(at(MINUTE), false);
    assert.equal(at(6 * HOUR - MINUTE), false);
    assert.equal(at(6 * HOUR), true);
    assert.equal(at(2 * 24 * HOUR), true);
});

test("waits fifteen minutes after a failed sync before trying again", () => {
    const at = (ago: number) =>
        shouldAutoSync({ now: NOW, ...NEVER, lastFailedAt: NOW - ago });
    assert.equal(FAILED_SYNC_RETRY_MS, 15 * MINUTE);
    assert.equal(at(MINUTE), false);
    assert.equal(at(15 * MINUTE), true);
});

test("a failure after an old sync still waits, a recent sync still skips", () => {
    assert.equal(
        shouldAutoSync({
            now: NOW,
            lastSyncedAt: NOW - 7 * HOUR,
            lastFailedAt: NOW - 5 * MINUTE,
            freshSignIn: false,
        }),
        false,
    );
    assert.equal(
        shouldAutoSync({
            now: NOW,
            lastSyncedAt: NOW - HOUR,
            lastFailedAt: NOW - 2 * HOUR,
            freshSignIn: false,
        }),
        false,
    );
});

test("a fresh sign-in always syncs", () => {
    assert.equal(
        shouldAutoSync({
            now: NOW,
            lastSyncedAt: NOW - MINUTE,
            lastFailedAt: NOW - MINUTE,
            freshSignIn: true,
        }),
        true,
    );
});

test("a stamp from the future counts as long ago", () => {
    assert.equal(
        shouldAutoSync({ now: NOW, ...NEVER, lastSyncedAt: NOW + HOUR }),
        true,
    );
    assert.equal(
        shouldAutoSync({ now: NOW, ...NEVER, lastFailedAt: NOW + MINUTE }),
        true,
    );
});

import assert from "node:assert/strict";
import test from "node:test";

import {
    APPLE_MUSIC_PAUSED,
    classifyError,
    isAppleMusicAuthError,
    isAppleMusicRateLimitError,
    isTransientAppleMusicError,
} from "./app-error.ts";

/** What a chained native rejection actually looks like by the time it hits JS. */
function nativeError(name: string) {
    return Object.assign(
        new Error(
            `Calling the 'getRecentlyAdded' function has failed (at ExpoModulesCore/ConcurrentFunctionDefinition.swift:88)\n` +
                `→ Caused by: ${name}: Apple Music rejected the credentials (403): {"errors":[...]}`,
        ),
        { code: name },
    );
}

test("a 403 from Apple Music asks for reconnection, not a stack trace", () => {
    const appError = classifyError(nativeError("ERR_APPLE_MUSIC_AUTH"));

    assert.equal(appError.kind, "apple-music-auth");
    assert.equal(appError.title, "Apple Music connection needs attention");
    assert.equal(appError.action?.href, "/reconnect-apple-music");
    assert.equal(appError.retryable, false);
    // the raw text is kept for logging but is not what the UI shows
    assert.ok(!appError.detail.includes("403"));
});

test("the native name is recovered from the message when there is no code", () => {
    const withoutCode = new Error(
        "→ Caused by: ERR_APPLE_MUSIC_AUTH: Apple Music rejected the credentials (403): {}",
    );

    assert.equal(classifyError(withoutCode).kind, "apple-music-auth");
});

test("a transient apple music failure stays retryable", () => {
    const appError = classifyError(nativeError("ERR_APPLE_MUSIC_API"));

    assert.equal(appError.kind, "apple-music-api");
    assert.equal(appError.retryable, true);
    assert.equal(appError.action, undefined);
});

test("a missing user token is the same story as a rejected one", () => {
    assert.ok(isAppleMusicAuthError(nativeError("ERR_MISSING_USER_TOKEN")));
    // a missing developer token is a build problem, not something a user fixes
    assert.ok(!isAppleMusicAuthError(nativeError("ERR_MISSING_TOKEN")));
});

test("the backend's plain-text 401 routes to sign in", () => {
    const appError = classifyError({
        error_type: "Unauthorized",
        status: 401,
        message: "Expired signature",
    });

    assert.equal(appError.kind, "session-expired");
    assert.equal(appError.action?.href, "/auth?initialMode=signin");
});

test("a dropped request reads as offline", () => {
    const appError = classifyError(new TypeError("Network request failed"));

    assert.equal(appError.kind, "offline");
    assert.equal(appError.retryable, true);
});

test("anything unrecognized still gets a usable message", () => {
    for (const value of [null, undefined, "boom", 42, new Error("kaboom")]) {
        const appError = classifyError(value);
        assert.equal(appError.kind, "unknown");
        assert.ok(appError.title.length > 0);
        assert.ok(appError.detail.length > 0);
    }
});

test("a rejected developer token is not a reconnect", () => {
    const error = nativeError("ERR_APPLE_MUSIC_DEVELOPER_TOKEN");
    assert.equal(isAppleMusicAuthError(error), false);
    const appError = classifyError(error);
    assert.equal(appError.kind, "apple-music-unavailable");
    assert.equal(appError.action, undefined);
});

function apiError(status: number) {
    return Object.assign(
        new Error(
            `Calling the 'getRecentlyAdded' function has failed\n→ Caused by: ERR_APPLE_MUSIC_API: Apple Music API error (${status}): {}`,
        ),
        { code: "ERR_APPLE_MUSIC_API" },
    );
}

test("apple failing on its side is worth a retry", () => {
    assert.equal(isTransientAppleMusicError(apiError(500)), true);
    assert.equal(isTransientAppleMusicError(apiError(503)), true);
});

test("a 429 is a rate limit, not something to retry soon", () => {
    assert.equal(isTransientAppleMusicError(apiError(429)), false);
    assert.equal(isAppleMusicRateLimitError(apiError(429)), true);
    assert.equal(isAppleMusicRateLimitError(apiError(500)), false);
    assert.equal(isAppleMusicRateLimitError(apiError(403)), false);
});

test("a read held back by the pause counts as a rate limit", () => {
    const paused = Object.assign(
        new Error(`${APPLE_MUSIC_PAUSED}: Apple Music reads are paused`),
        { code: APPLE_MUSIC_PAUSED },
    );
    assert.equal(isAppleMusicRateLimitError(paused), true);
    assert.equal(isTransientAppleMusicError(paused), false);
});

test("a rate limit tells the user Apple Music is busy", () => {
    const appError = classifyError(apiError(429));
    assert.equal(appError.kind, "apple-music-api");
    assert.equal(appError.title, "Apple Music is busy");
    assert.equal(appError.retryable, true);
});

test("a dropped connection is worth a retry", () => {
    assert.equal(
        isTransientAppleMusicError(
            new Error("The network connection was lost."),
        ),
        true,
    );
});

test("a missing resource or a dead token is not", () => {
    assert.equal(isTransientAppleMusicError(apiError(404)), false);
    assert.equal(
        isTransientAppleMusicError(nativeError("ERR_APPLE_MUSIC_AUTH")),
        false,
    );
});

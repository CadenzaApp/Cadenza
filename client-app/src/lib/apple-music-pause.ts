/**
 * One pause for every Apple Music read on this phone, started when Apple
 * answers 429 (too many requests). Import-free so it can be unit tested.
 *
 * Apple counts requests against Cadenza's developer token, which every phone
 * and the backend share. Retrying a 429 straight away only adds to the count,
 * so a 429 pauses every read instead: 15 seconds the first time, doubling
 * while Apple keeps refusing, up to 5 minutes. The first read that goes
 * through after a pause sets it back to 15 seconds.
 */

export type PausePolicy = {
    /** The first pause. */
    initialMs: number;
    /** No pause is longer than this, unless Apple asks for longer itself. */
    maxMs: number;
};

export const APPLE_MUSIC_PAUSE: PausePolicy = {
    initialMs: 15_000,
    maxMs: 5 * 60_000,
};

export type ReadPause = {
    /** Milliseconds left in the current pause, or 0 when reads may go out. */
    remainingMs: () => number;
    /**
     * Starts a pause after a 429. A 429 that lands while a pause is already
     * running, from a read sent before it started, neither restarts nor
     * lengthens it. `retryAfterMs` is Apple's own wait, when it sends one.
     */
    reportRateLimited: (retryAfterMs?: number) => void;
    /** A read went through, so the next pause starts short again. */
    reportSuccess: () => void;
};

export function createReadPause(
    policy: PausePolicy,
    now: () => number = Date.now,
): ReadPause {
    let pausedUntil = 0;
    let nextPauseMs = policy.initialMs;

    return {
        remainingMs: () => Math.max(0, pausedUntil - now()),
        reportRateLimited: (retryAfterMs) => {
            if (pausedUntil > now()) return;
            pausedUntil = now() + Math.max(nextPauseMs, retryAfterMs ?? 0);
            nextPauseMs = Math.min(policy.maxMs, nextPauseMs * 2);
        },
        reportSuccess: () => {
            // a read sent before the pause can still land during it, and
            // says nothing about whether Apple has stopped refusing
            if (pausedUntil > now()) return;
            nextPauseMs = policy.initialMs;
        },
    };
}

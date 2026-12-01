import {
    APPLE_MUSIC_PAUSED,
    isAppleMusicAuthError,
    isAppleMusicRateLimitError,
    isTransientAppleMusicError,
} from "./app-error";
import {
    getAppleMusicAuthGeneration,
    reportAppleMusicAuthFailure,
} from "./apple-music-auth";
import { APPLE_MUSIC_PAUSE, createReadPause } from "./apple-music-pause";
import { withRetry, type RetryPolicy } from "./retry";

/**
 * Up to three retries, about 0.4s, 0.8s, then 1.6s apart. Enough to ride out
 * Apple failing for a moment without leaving a screen loading for long.
 */
const READ_RETRY: RetryPolicy = {
    retries: 3,
    baseDelayMs: 400,
    maxDelayMs: 2_000,
};

/** The pause every read on this phone shares. See `apple-music-pause.ts`. */
const pause = createReadPause(APPLE_MUSIC_PAUSE);

/**
 * Pauses a `wait` read sits through before it gives up and throws. Five
 * pauses, 15 seconds doubling, is just under 8 minutes in all.
 */
const MAX_PAUSES_WAITED = 5;

/** How often a `wait` read checks `isCancelled` while it sits out a pause. */
const PAUSE_CHECK_MS = 1_000;

/**
 * Milliseconds left in the pause after a 429, or 0 when reads may go out. For
 * a caller that retries on its own, so it waits the pause out first.
 */
export function appleMusicPauseRemainingMs(): number {
    return pause.remainingMs();
}

export type ReadAppleMusicOptions = {
    /**
     * What the read does while reads are paused after a 429.
     *
     * - `fail`, the default: throws at once without asking Apple, so a screen
     *   says Apple Music is busy rather than adding to the count.
     * - `wait`: sits out the pause and then asks, for background work like the
     *   library sync that should carry on rather than start over. It gives up
     *   and throws after `MAX_PAUSES_WAITED` pauses.
     */
    whenPaused?: "fail" | "wait";
    /** For `wait`: stops sitting out a pause once this returns true. */
    isCancelled?: () => boolean;
};

/**
 * Runs one Apple Music read, retrying what could work a second time.
 *
 * - Apple failing on its side (5xx) or a dropped connection: retried with
 *   backoff. These used to surface on the first try, like the 500 Recently
 *   Added sometimes gets on opening Library.
 * - Apple refusing for too many requests (429): not retried. It pauses every
 *   read on this phone instead, 15 seconds at first and longer while Apple
 *   keeps refusing (`apple-music-pause.ts`). What happens to this read is
 *   `whenPaused`.
 * - Apple rejecting the credentials: retried once. That covers the races a
 *   plain failure cannot tell apart from a dead token, like a read that fired
 *   before the stored token reached the native module. Failing twice reports
 *   it, which tries a silent token refresh and then offers a reconnect.
 * - Anything else, like a 404, throws at once.
 *
 * Every Apple Music read goes through here. A read that skips it gets no
 * retry, ignores the pause, and hangs on a dead token instead of prompting a
 * reconnect. Only for reads: a write sent twice could happen twice.
 */
export async function readAppleMusic<T>(
    fetchOnce: () => Promise<T>,
    { whenPaused = "fail", isCancelled }: ReadAppleMusicOptions = {},
): Promise<T> {
    for (let pausesWaited = 0; ; ) {
        const remaining = pause.remainingMs();
        if (remaining > 0) {
            if (whenPaused === "fail" || pausesWaited >= MAX_PAUSES_WAITED) {
                throw pausedError(remaining);
            }
            await sitOutPause(isCancelled);
            pausesWaited += 1;
            continue;
        }

        try {
            const result = await readWithRetry(fetchOnce);
            pause.reportSuccess();
            return result;
        } catch (error) {
            if (!isAppleMusicRateLimitError(error)) throw error;
            pause.reportRateLimited();
            if (whenPaused === "fail") throw error;
            // round again, which sits out the pause this just started
        }
    }
}

async function readWithRetry<T>(fetchOnce: () => Promise<T>): Promise<T> {
    const readGeneration = getAppleMusicAuthGeneration();
    try {
        return await withRetry(fetchOnce, {
            policy: READ_RETRY,
            shouldRetry: (error, retry) =>
                // a pause another read started holds back this retry too
                pause.remainingMs() === 0 &&
                (isTransientAppleMusicError(error) ||
                    (isAppleMusicAuthError(error) && retry === 0)),
        });
    } catch (error) {
        if (isAppleMusicAuthError(error)) {
            reportAppleMusicAuthFailure(readGeneration);
        }
        throw error;
    }
}

/** Sleeps until the pause ends, or until `isCancelled` says to stop. */
async function sitOutPause(isCancelled?: () => boolean) {
    while (pause.remainingMs() > 0) {
        if (isCancelled?.()) throw pausedError(pause.remainingMs());
        await new Promise((resolve) =>
            setTimeout(resolve, Math.min(PAUSE_CHECK_MS, pause.remainingMs())),
        );
    }
}

/** What a read throws when the pause holds it back. */
function pausedError(remainingMs: number) {
    const seconds = Math.ceil(remainingMs / 1000);
    return Object.assign(
        new Error(
            `${APPLE_MUSIC_PAUSED}: Apple Music reads are paused for ${seconds}s after Apple answered 429`,
        ),
        { code: APPLE_MUSIC_PAUSED },
    );
}

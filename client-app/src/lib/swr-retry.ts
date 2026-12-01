import { SWRConfig, type SWRConfiguration } from "swr";

import { isAppleMusicRateLimitError } from "./app-error";
import { appleMusicPauseRemainingMs } from "./apple-music-read";

/** Times a read that hit the Apple Music pause is tried again before it stays failed. */
const PAUSED_READ_RETRIES = 3;

/**
 * Spread over a few seconds, so the reads a pause held back do not all go
 * out the moment it ends and run straight into another 429.
 */
const PAUSED_READ_SPREAD_MS = 5_000;

/**
 * SWR's retry for a failed read, set once in the root layout.
 *
 * A read Apple refused for too many requests, or one the pause held back, is
 * tried again only once the pause is over, and at most a few times. SWR's own
 * retry, about 5 seconds and doubling, would land inside the pause and keep
 * failing. Every other error gets SWR's own retry, unchanged.
 */
export const onErrorRetry: NonNullable<SWRConfiguration["onErrorRetry"]> = (
    error,
    key,
    config,
    revalidate,
    revalidateOpts,
) => {
    if (!isAppleMusicRateLimitError(error)) {
        SWRConfig.defaultValue.onErrorRetry(
            error,
            key,
            config,
            revalidate,
            revalidateOpts,
        );
        return;
    }

    const { retryCount } = revalidateOpts;
    const maxRetries = config.errorRetryCount ?? PAUSED_READ_RETRIES;
    if (retryCount > Math.min(maxRetries, PAUSED_READ_RETRIES)) return;

    const wait =
        appleMusicPauseRemainingMs() +
        1_000 +
        Math.random() * PAUSED_READ_SPREAD_MS;
    setTimeout(() => {
        void revalidate(revalidateOpts);
    }, wait);
};

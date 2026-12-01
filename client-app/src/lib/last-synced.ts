/**
 * How long ago a sync finished, for a "Last synced" label. Kept free of
 * imports so it can be unit tested without React Native.
 */
export function formatSyncedAgo(syncedAt: number, now: number): string {
    const minutes = Math.floor(Math.max(0, now - syncedAt) / 60_000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;

    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;

    const days = Math.floor(hours / 24);
    return days === 1 ? "yesterday" : `${days} days ago`;
}

/** How long after a complete sync the app skips the automatic one on open. */
export const AUTO_SYNC_INTERVAL_MS = 6 * 60 * 60_000;

/**
 * How long after a failed or partial sync the app waits before trying again
 * on its own, so a sync that keeps failing does not run on every open.
 */
export const FAILED_SYNC_RETRY_MS = 15 * 60_000;

export type AutoSyncInput = {
    now: number;
    /** Epoch milliseconds of the last complete sync, or null for none. */
    lastSyncedAt: number | null;
    /** Epoch milliseconds of the last failed or partial sync, or null for none. */
    lastFailedAt: number | null;
    /**
     * The Apple Music session is a sign-in made while the app was open, which
     * may be a different Apple account from the one last synced.
     */
    freshSignIn: boolean;
};

/**
 * Whether the library sync should run on its own for a session. It always
 * does after a fresh sign-in, and when this device has never finished one.
 * Otherwise it waits `AUTO_SYNC_INTERVAL_MS` after the last complete sync and
 * `FAILED_SYNC_RETRY_MS` after the last failed one. A stamp from the future,
 * a clock that ran backwards, counts as long ago, so it cannot hold syncs
 * back forever. Syncing by hand ignores all of this.
 */
export function shouldAutoSync({
    now,
    lastSyncedAt,
    lastFailedAt,
    freshSignIn,
}: AutoSyncInput): boolean {
    if (freshSignIn) return true;
    const within = (stamp: number | null, windowMs: number) =>
        stamp !== null && now >= stamp && now - stamp < windowMs;
    if (within(lastSyncedAt, AUTO_SYNC_INTERVAL_MS)) return false;
    if (within(lastFailedAt, FAILED_SYNC_RETRY_MS)) return false;
    return true;
}

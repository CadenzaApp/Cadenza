/**
 * When this device last finished a complete library sync, and when a sync
 * last failed or came back partial, per account. On the device because the
 * sync itself runs per device. Failures are swallowed: a missing stamp only
 * means the label says "Not synced yet", or the sync runs on its own sooner.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";

const SYNCED_PREFIX = "cadenza.last-synced-at";
const FAILED_PREFIX = "cadenza.last-sync-failed-at";
const COPY_PREFIX = "cadenza.library-copy-at";

async function loadStamp(key: string): Promise<number | null> {
    try {
        const raw = await AsyncStorage.getItem(key);
        const value = raw === null ? NaN : Number(raw);
        return Number.isFinite(value) ? value : null;
    } catch {
        return null;
    }
}

async function saveStamp(key: string, at: number): Promise<void> {
    try {
        await AsyncStorage.setItem(key, String(at));
    } catch {
        // a stamp that fails to save only shows an older time
    }
}

/** Epoch milliseconds of the last complete sync, or null for none. */
export function loadLastSyncedAt(accountId: string): Promise<number | null> {
    return loadStamp(`${SYNCED_PREFIX}:${accountId}`);
}

export function saveLastSyncedAt(
    accountId: string,
    syncedAt: number,
): Promise<void> {
    return saveStamp(`${SYNCED_PREFIX}:${accountId}`, syncedAt);
}

/** Epoch milliseconds of the last failed or partial sync, or null for none. */
export function loadLastFailedSyncAt(
    accountId: string,
): Promise<number | null> {
    return loadStamp(`${FAILED_PREFIX}:${accountId}`);
}

export function saveLastFailedSyncAt(
    accountId: string,
    failedAt: number,
): Promise<void> {
    return saveStamp(`${FAILED_PREFIX}:${accountId}`, failedAt);
}

/**
 * Epoch milliseconds of the last complete sync that also saved the library on
 * the device, or null for none. A device that synced before the saved library
 * existed has a sync stamp but not this one, and syncs again to fill it.
 */
export function loadLibraryCopyAt(accountId: string): Promise<number | null> {
    return loadStamp(`${COPY_PREFIX}:${accountId}`);
}

export function saveLibraryCopyAt(
    accountId: string,
    savedAt: number,
): Promise<void> {
    return saveStamp(`${COPY_PREFIX}:${accountId}`, savedAt);
}

import { useEffect, useSyncExternalStore } from "react";

/**
 * Something other than the main player has this phone's audio for a moment,
 * like a preview clip from a social card. While a detour is open, whatever
 * keeps the main player in line with something outside the phone (a live
 * session) leaves it alone, and when the last detour ends it puts the player
 * back where it should be now, rather than where it was paused.
 *
 * A detour's owner pauses the main player itself. On end it resumes it only
 * when nothing follows detours; a follower resyncs instead.
 */

let open = 0;
let followers = 0;
const listeners = new Set<() => void>();

function emit() {
    for (const listener of listeners) listener();
}

/**
 * Opens a detour. The returned `end` closes it, call it once, and says
 * whether a follower restores the main player, so the owner does not resume.
 */
export function beginAudioDetour(): () => boolean {
    open += 1;
    if (open === 1) emit();
    return () => {
        open -= 1;
        if (open === 0) emit();
        return followers > 0;
    };
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** Whether a detour is open now, as reactive state. */
export function useAudioDetour(): boolean {
    return useSyncExternalStore(
        subscribe,
        () => open > 0,
        () => open > 0,
    );
}

/**
 * Marks the caller as restoring the main player after a detour, while
 * `enabled`. A live session playing on this phone does, by resyncing.
 */
export function useFollowAudioDetours(enabled: boolean) {
    useEffect(() => {
        if (!enabled) return;
        followers += 1;
        return () => {
            followers -= 1;
        };
    }, [enabled]);
}

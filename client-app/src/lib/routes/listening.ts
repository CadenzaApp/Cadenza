import { useMemo } from "react";
import { mutate } from "swr";

import { useAccount } from "../account";
import { useAPIData, useAPIMutation } from "../api-actions";
import { matchesEndpoint } from "../api-endpoints";
import {
    useBatchedRefetch,
    useRealtimeConnected,
    useRealtimeTopics,
    useSharedRealtimeTopic,
} from "../realtime";
import type { RealtimeTopic } from "../realtime-protocol";
import { useFriendships } from "./social";
import type { UpNextSong } from "../now-playing-change";

export type { UpNextSong };

/**
 * How often a listening read refetches while the realtime socket is down. While
 * it is up, these reads poll not at all and refetch on pushed events instead, so
 * this interval only runs as an offline fallback.
 */
const LISTENING_REFRESH_MS = 10_000;

/**
 * A live now playing row. `position_ms` was the position at `as_of`, the
 * server's clock when it answered.
 */
export type NowPlaying = {
    /** Apple Music catalog id. */
    song_id: string;
    title: string;
    artist: string | null;
    album: string | null;
    artwork_url: string | null;
    duration_ms: number | null;
    /** False for a friend listed only for their live session, paused. */
    is_playing: boolean;
    position_ms: number;
    as_of: string;
    /** Set only when the session shows as live. */
    live_session_id: string | null;
    /** The next songs in their queue, at most two. Empty while shuffling. */
    up_next: UpNextSong[];
};

export type FriendListening = {
    user_id: string;
    username: string;
    /** `live_session_id` is set when they host or play along in a session. */
    now_playing: NowPlaying;
    /**
     * The viewer may join without a code: that session, or with none, one
     * made for them by joining.
     */
    can_join: boolean;
    /** Everyone in their live session, them included. 1 with no session. */
    listener_count: number;
};

/** One counted play. The title comes from Apple Music by `song_id`. */
export type RecentPlay = {
    song_id: string;
    played_at: string;
    artist_name: string | null;
    album_name: string | null;
};

/** `now_playing` is null when nothing plays or it is hidden. */
export type UserListening = {
    user_id: string;
    now_playing: NowPlaying | null;
    /** Null when the user hides their history from the viewer. */
    recent_plays: RecentPlay[] | null;
};

/** `PUT /listening/now-playing` body. */
export type NowPlayingUpdate = {
    song_id: string;
    title: string;
    artist: string | null;
    album: string | null;
    artwork_url: string | null;
    duration_ms: number | null;
    is_playing: boolean;
    position_ms: number;
    up_next: UpNextSong[];
};

/**
 * Friends playing something now. Refetches the moment any friend's now
 * playing changes, through the realtime socket, and every 10 s only while the
 * socket is down. Every friend is watched, not only the ones playing, so one
 * who starts shows up at once. Mount it once, through `ListeningProvider`.
 */
export function useFriendsListening() {
    const connected = useRealtimeConnected();
    const x = useAPIData<{ listening: FriendListening[] }>(
        "/listening/friends",
        undefined,
        { refreshInterval: connected ? 0 : LISTENING_REFRESH_MS },
    );
    const { friends } = useFriendships();
    const topics = useMemo<RealtimeTopic[]>(
        () => friends.map((friend) => ({ kind: "user", id: friend.user_id })),
        [friends],
    );
    // a burst, like every friend resyncing when the app comes back, is one fetch
    const refetch = useBatchedRefetch(x.mutate);
    useRealtimeTopics(topics, refetch);
    return {
        friendsListening: x.data?.listening,
        friendsListeningLoading: x.isLoading,
        friendsListeningErr: x.error,
    };
}

/**
 * One user's now playing and recent plays, each as their settings allow.
 * Refetches on their changes through the realtime socket, and every 10 s only
 * while the socket is down. The signed-in user's own row skips the echo of
 * each of this phone's own now playing writes, which `useNowPlayingWrites`
 * patches in from what it sent, and still refetches on one from another
 * device. It skips `presence` too: while this phone is up the user is online,
 * so another device coming or going changes nothing in the row.
 */
export function useUserListening(userId: string | null) {
    const { account } = useAccount();
    const own = userId !== null && userId === account?.id;
    const connected = useRealtimeConnected();
    const x = useAPIData<UserListening>(
        `/listening/users/${userId}`,
        undefined,
        {
            enabled: userId !== null,
            refreshInterval: connected ? 0 : LISTENING_REFRESH_MS,
        },
    );
    useSharedRealtimeTopic(
        `/listening/users/${userId}`,
        userId ? { kind: "user", id: userId } : null,
        (event) => {
            if (own) {
                if (event.kind === "presence") return;
                if (event.kind === "now_playing" && pendingEchoes > 0) {
                    pendingEchoes -= 1;
                    return;
                }
                // a resync refetches, so a count left by a lost echo goes
                if (event.kind === "resync") pendingEchoes = 0;
            }
            void x.mutate();
        },
    );
    return {
        userListening: x.data,
        userListeningLoading: x.isLoading,
        userListeningErr: x.error,
    };
}

/**
 * This phone's now playing writes whose `now_playing` event has not come back
 * yet. Each write publishes exactly one, so an event while this is 0 came from
 * another device.
 */
let pendingEchoes = 0;

/**
 * Writes and clears the signed-in user's now playing state. Neither refetches:
 * the user's own cached row is patched from what was sent, the way the backend
 * would answer it (a paused song shows as nothing playing), and its echo on
 * the user's topic is skipped.
 */
export function useNowPlayingWrites() {
    const { account } = useAccount();
    const accountId = account?.id;
    const put = useAPIMutation<NowPlayingUpdate, null>(
        "PUT",
        "/listening/now-playing",
        [],
        { invalidation: "none" },
    );
    const clear = useAPIMutation<void, null>(
        "DELETE",
        "/listening/now-playing",
        [],
        { invalidation: "none" },
    );
    return useMemo(() => {
        /**
         * Sends a write, expecting its echo, then patches the own row. Counted
         * before it is sent, since the event can land before the response; a
         * failed write publishes nothing, so its count is dropped.
         */
        async function send(
            write: () => Promise<null>,
            next: (current: NowPlaying | null) => NowPlaying | null,
        ) {
            pendingEchoes += 1;
            try {
                await write();
            } catch (error) {
                pendingEchoes = Math.max(0, pendingEchoes - 1);
                throw error;
            }
            if (!accountId) return null;
            await mutate(
                (key) =>
                    matchesEndpoint(key, {
                        path: `/listening/users/${accountId}`,
                    }),
                (row?: UserListening) =>
                    row ? { ...row, now_playing: next(row.now_playing) } : row,
                { revalidate: false },
            );
            return null;
        }
        return {
            putNowPlaying: (update: NowPlayingUpdate) =>
                send(
                    () => put.trigger(update),
                    (current) =>
                        update.is_playing
                            ? {
                                  ...update,
                                  as_of: new Date().toISOString(),
                                  live_session_id:
                                      current?.live_session_id ?? null,
                              }
                            : null,
                ),
            clearNowPlaying: () =>
                send(
                    () => clear.trigger(),
                    () => null,
                ),
        };
        // the triggers are stable; the hooks' other fields are not
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [accountId, put.trigger, clear.trigger]);
}

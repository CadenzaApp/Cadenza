# lib

The data layer and the app-wide providers. Anything that fetches, caches, or holds global state
lives here. Screens and components should import from here rather than calling `fetch` or the
native module directly.

## Files

`session-chat.ts` also tracks the visible chat to suppress duplicate push toasts.

| file                            | role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend.ts`                    | `BACKEND_URL`. One constant, currently hardcoded.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `api-actions.ts`                | The generic SWR wrappers: `useAPIData`, `useAPIPostData`, `useAPIPostDataBatched`, `useAPIFetch`, `useAPIMutation`. Plus `useAPIPostSnapshot`, a POST read held per mounted caller and never revalidated, and `postToAPI`, a one-off POST the caller can cancel with an abort signal (the assistant's Stop).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `api-endpoints.ts`              | `matchesEndpoint`, the cache-key matcher behind invalidation. Import-free so it can be unit tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `swr-utils.ts`                  | `clearCache` and `useSimpleMutation`, for things that are not plain backend calls.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `routes/tags.ts`                | Hooks for `/tags`: `useUserTags`, `useTag`, `useCreateTag`, `useUpdateTag`, `useDeleteTag`, `useDefaultTags`, `useActivityTags`, `useActivityTagIdsInQuery`, `useSuggestTags`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `routes/songs.ts`               | Hooks for local, default, and activity tag reads (one song and batched), local tag writes, removing a suggested tag, recording a play, reporting an opened song, missing-default checks, generation, and editing the user's library.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `routes/queries.ts`             | `useQueryResults`, the live cached hook for `/queries/results` behind the Cadenza tab's count. Carries the suggested-tag flag and the song scope (`QuerySongScope`: everything, library or tagged, or library), and `hide_explicit` from settings, and waits for settings before the first request. Sends no song ids: the backend queries every song it knows, or only the user's own.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `routes/assistant-actions.ts`   | The assistant's activity log: `useAssistantActions`, `useUndoAssistantAction`, and `refreshAfterAssistantChanges` / `assistantChangeReads`, the reads a change from the assistant can move (tags, song tags, query results, saved queries, shared playlists, analytics).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `routes/saved-queries.ts`       | Hooks for `/saved-queries`: the list, one query, its stored songs, save, update (name, favorite, cover, shared on the profile), `useProfileQueries(userId)`, rerun, delete. A saved query holds songs, not a live result.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `routes/arrange.ts`             | `useArrangedSongs`, a song list the backend sorts and groups, held while a screen is open: a query through `/queries/results`, or a list of ids through `/queries/arrange`. Answers `missing_metadata` by sending what MusicKit knows to `/songs/metadata/library`, then fetches once more. A sorted or grouped query's songs carry their stored rows, returned as `rowTracks`.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `release-date.ts`               | Formats Apple release dates as UTC calendar months and years.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `song-arrangement.ts`           | Pure: the Sort by, Group by and Show top model, where every field is a tag, each field's starting direction, the song limit (`parseSongLimit`), what the backend takes, group labels, and `sectionsOf`. Tested in `song-arrangement.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `arranged-track-list.ts`        | `useArrangedTrackList`, the arranged ids made into what `MusicList` draws: a flat list, or collapsible groups. A sorted or grouped query draws every row from the backend's stored rows (`stored-tracks.ts`) as soon as the list comes back, without asking Apple. `useGroupedTrackLoader` still walks every song once in the background, top down and the group opened last first, to warm each chunk's tags (never suggested tags, which can cost an LLM call) and to look up the few songs with no stored row or artwork from the library or Apple. It writes a few times a second rather than once a chunk, and groups that did not change keep their objects, so a list filling in does not redraw for groups that are closed. An unsorted query pages 50 at a time from Apple. Shared by the four sortable screens. |
| `stored-tracks.ts`              | Pure: `storedTrack`, a `MusicItem` made from a song's row as the backend stores it (title, artist, album, length, artwork, and the ids to play it by). Tested in `stored-tracks.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `sort-lead-tag.ts`              | Pure: `sortLeadTag`, the tag a sorted list leads every row's tags with, so its sort value is always in view. A metadata tag leads with its Metadata Tags pill and the value the backend stores, never reworded. Tested in `sort-lead-tag.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `routes/profile.ts`             | Hooks for `/profile`: `useProfile`, `useUserData`, `useCreateProfile`, `useUpdateProfile`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `routes/social.ts`              | `useFeed` (fresh pages with `latest_view_order` on the first, then `GET /social/feed/history` from that number downward, and a MusicKit spotlight refill when `not_enough_spotlights` is set), `useMarkPostsViewed`, `useCreatePost`, `useUpdatePost`, `useDeletePost`, `usePost`, likes, comments, `useUpdateComment`, `useDeleteComment`, interests, `useTopicPosts`, `useUserPosts`, `useUserReplies`, `useUserSearch`, `useRequestFriend`, `useCancelFriendRequest`, `useAcceptFriendRequest`, `useFriendships`, `useFriendshipsWithPresence` (refetches on a friend's `presence` event), `useFavoriteFriend`, `useBlockUser`, `useNotifications` (with `dismissNotifications`), and `useMarkNotificationsRead`, for `/social`.                                                                                       |
| `post-comment.ts`               | Pure cache helpers for comments: sort by likes, pin comments just added, like, insert, remove, edit, and comment-count deltas, including an infinite list of pages. Tested in `post-comment.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `musickit-hooks.ts`             | SWR over the native module: song info, catalog search, paged and complete-library songs, albums, artists, playlists, collection metadata, favorites, artist search, playlist writes, and turning backend song ids into tracks, all at once or a page at a time.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `paged-tracks.ts`               | The rules `usePagedTracksForSongIds` pages by, and `queryQueueIds`, which songs of a query result Play and Shuffle queue. Import-free, tested in `paged-tracks.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `music-access.ts`               | Pure: the music tiers (`preview`, `connected`, `full`), `musicTier`, and `canUse(tier, feature)`, the one table every gate reads. Tested in `music-access.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `use-music-access.ts`           | `useMusicAccess()`: the tier now and `can(feature)`. Reads the subscription with `Auth.getSubscription` once per Apple Music session.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `preview-player.ts`             | `createPreviewPlayer`, a `PlaybackEngine` that plays each song's ~30 second clip with `expo-audio`. `PlaybackProvider` swaps it in with `setPlaybackEngine` without full playback. One clip plays at a time; it stops when the clip ends. `preview-queue.ts` is its pure skip rule, tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `song-init.tsx`                 | `SongInitProvider`, which runs the library sync job after account and Apple Music authorization, and `useAppleMusicSync` (`syncNow`, `isSyncing`, `lastSyncedAt`) for running it by hand.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `last-synced.ts`                | `formatSyncedAgo`, the "2 min ago" label. Import-free, tested in `last-synced.test.ts`. `last-synced-store.ts` keeps the stamp in AsyncStorage per account.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `routes/settings.tsx`           | `UserSettingsProvider` reads `GET /settings` once for the app; `useUserSettings` reads it. Defaults stand in until `settingsLoaded`. `settingsReady` gates first paints (splash, queries). Saved on the device; `PATCH` is optimistic and rolls back.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `routes/privacy.ts`             | `usePrivacySettings`, `GET` / `PATCH /settings/privacy`. `PATCH` is optimistic and rolls back.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `routes/listening.ts`           | `useFriendsListening` and `useUserListening(userId)`, refetched on realtime events and, only while the socket is down, every 10 s, and `useNowPlayingWrites`, which patches the user's own cached row from what it sent and counts the `now_playing` echo it expects, so the own row skips this phone's echoes but still refetches for another device. A counted play refetches the own row for its recent plays. The strip watches every friend's topic. Mount the shared reads through `listening-provider.tsx`.                                                                                                                                                                                                                                                                                                        |
| `routes/listening-provider.tsx` | `ListeningProvider`, the one mount of the friends and own-user listening reads, read with `useFriendsListeningShared` and `useMyListening`. The several social surfaces that show who is listening share one poll instead of each mounting their own. `ProfileListening` still reads an arbitrary user with `useUserListening` directly.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `routes/invites.ts`             | `useRedeemInvite`, and the code cleaning from `invite-code.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `routes/shared-playlists.ts`    | `useSharedPlaylists`, `useProfilePlaylists(userId)`, `useSharedPlaylist(id)` (refetches on realtime events), `useCreateSharedPlaylist`, `useAddToSharedPlaylist`, `useSharedPlaylistWrites(id)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `routes/live-sessions.ts`       | `useMyLiveSession`, `useLiveSession(id)` (refetches on realtime events, or applies a `playback` event's data in place), start, join, seed, and `useLiveSessionWrites(id)`. What the caller may do comes from the snapshot's `can`, never a local copy of the role table.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `session-optimistic.ts`         | Pure. Every live session write applied to the cached snapshot before the server answers, mirroring the backend. Tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `routes/live-session-chat.ts`   | `useSessionChat(id)` (pages, newest first), `useSessionChatFeed(id)` (mounted once by the live session runner: applies a `chat` event's message in place, refetches on resync, sets where unread starts), `useSessionChatUnread`, `useMarkChatSeen`, `useSendSessionChat(id)` (shows a message at once, keeps a failed one to send again).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `session-chat.ts`               | Pure. The chat message shape, folding a pushed message into the cached pages without duplicates, the unread count, and the last message seen per session. Tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `use-keyboard-overlap.ts`       | How far the keyboard covers a view, for a composer at the bottom of a sheet that the system does not move. Used by the assistant and the live session chat.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `session-modes.ts`              | Pure. The shuffle and repeat a caller just set in a live session, shown over the snapshot by `useLiveSession` until the server answers. Tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `session-playback.ts`           | Pure. `playbackPositionMs`, where a live session's playback is by now. The one copy of that math. Tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `explicit-filter.ts`            | `withoutExplicit`, import-free and tested. `use-visible-items.ts` wires it to the Hide explicit content setting as `useVisibleItems` / `useHideExplicit`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `color-math.ts`                 | `hsvToHex`, `hexToHsv`, `normalizeHex` for the color picker. Import-free, tested. `swatch-slots.ts` holds the slot rules (add, remove, what stays selected). `swatch-sets.ts` lists every saved grid and `use-swatch-set.ts` wires one to `/settings`. Both rule files are tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `song-init-job.ts`              | Import-free, tested library sync job: walks Apple Music, diffs it against the local record, and sends the difference to `PATCH /songs`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `saved-songs.ts`                | Import-free, tested lookup by id through the songs saved on the device (`readThroughSaved`), with the 7 day expiry and the 10,000 song cap. The SQLite side is in `initialized-songs-db.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `limit-concurrency.ts`          | Import-free, tested `limitConcurrency(max)`: runs at most `max` async calls at once, the rest in order. Caps the Apple lookups by id.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `initialized-songs-db.ts`       | The expo-sqlite library database: `initialized_songs`, the device's record of what `user_songs` holds; `library_songs`, the library's songs in full, which the sync saves and screens read; and `looked_up_songs`, songs saved from lookups by id. Opens the database and hands out the stores for each.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `interest-play-tracker.tsx`     | `InterestPlayTracker`, which gives 1 interest point to a song's artist and each genre once that song has played for 5 seconds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `interest-score-deltas.ts`      | The `PATCH /social/interests/update` deltas one play of a song is worth, from its artist and genres. Only type imports, tested in `interest-score-deltas.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `interest-decay.tsx`            | `InterestDecay`, which sends one `PATCH /social/interests/decay` per app launch once someone is signed in.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `account.tsx`                   | `AccountProvider` / `useAccount`. Who is signed in (id, email, created at), and sign in / sign up / sign out. Sign up calls `create-profile.ts` so a missing auth trigger still gets a row.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `play-all.ts`                   | `usePlayAll`, Play and Shuffle for a whole list over an async queue. Ignores a second tap while one resolves.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `play-from-list.ts`             | `usePlayFromList`, a song tapped in a list queues the whole list from it, so back plays the one above. Used by `MusicList` and the screens that override its row press.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `create-profile.ts`             | `createProfile(token)`, the post-signup `POST /profile`. Kept out of `routes/profile.ts` so account, the profile hooks, and the API wrappers do not import each other in a cycle.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `apple-music-auth.tsx`          | `AppleMusicProvider` / `useAppleMusic`. Apple Music tokens, persisted in secure store.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `playback.tsx`                  | `PlaybackProvider`, broad `usePlayback`, lightweight `usePlaybackTrackState`, and stable `usePlaybackCommands`. Queue, native playback snapshot, and compact-player collapse state. `usePlaybackSink` lets something else take over the commands, a live session today; `useLocalPlaybackCommands` is the local player past it, and `controlsLocked` greys out transport the sink refuses. `usePlaybackView` shows something else's song, progress, and queue in every player surface (a session on another phone); `useLocalPlaybackState` is the phone's real player past it. Play logging and now playing always read the real one.                                                                                                                                                                                    |
| `topic-preview.ts`              | One Apple Music preview clip for social topic cards. Playing UI is keyed per card, so two posts with the same song only light up the one you tapped. Pauses the shared player while the clip plays and resumes it after, unless a queue command takes over or a live session on this phone resyncs instead (the clip is an audio detour, `audio-detour.ts`). The feed stops the clip when you leave that screen.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `play-tracker.ts`               | Pure: folds playback snapshots into listening events. What counts as a play (15 seconds, or the whole of a shorter song, once per listen), and the `play_start` / `play_counted` / `play_complete` / `skip` / `seek` each listen emits. Tested in `play-tracker.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `play-recorder.ts`              | `usePlayRecorder`, called by `PlaybackProvider`. Feeds each snapshot to `play-tracker.ts` and hands the events to `listening-events.tsx`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `keyboard-scroll.ts`            | `useKeyboardScroll(ref)`: scrolls a list to a spot in step with the keyboard rising, on its own duration and curve, on the UI thread. The feed's inline composer uses it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `now-playing-reporter.ts`       | `useNowPlayingReporter`, called by `PlaybackProvider` next to `usePlayRecorder`. Sends the playing song to `PUT /listening/now-playing` a second after a change. Full playback only, catalog ids only. Holds the realtime socket open in the background while a shared song plays, since friends only see a user whose socket is up.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `now-playing-change.ts`         | Pure. Decides when a sample is worth sending: new song, play or pause, a queue change, a seek over 3 s, or a 60 s heartbeat while playing. The first sample of a launch with nothing playing clears, so a row an app closed mid song left behind comes down. `upNextSongs` picks the next two, none while shuffled. Tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `realtime.ts`                   | The one realtime socket. `useRealtimeTopic`, `useRealtimeTopics`, `useSharedRealtimeTopic(s)` (for a read mounted in many places: one subscription and one handler per event however many mount it, so one event is one refetch), `useBatchedRefetch` (one refetch for a burst of events), `useRealtimeConnected` (reactive connected flag, so a read can poll only while the socket is down), `serverNow`, `resetRealtime` (called on account change). Opens while something is subscribed and the app is in the foreground, or held open in the background by `useRealtimeInBackground` (a live session playing on this phone); sends `resync` to subscribers after a reconnect. Not SWR: events refetch SWR keys.                                                                                                      |
| `realtime-protocol.ts`          | Pure: topics, frames, reconnect backoff, clock offset median. Tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `push-notifications.tsx`        | `PushNotifications`, mounted at the root. A push that arrives in the foreground shows as a toast, not a system notification. Makes the Android `default` channel (FCM messages should name it), asks for permission once signed in, and registers the Expo push token with `POST /push-tokens` (needs `extra.eas.projectId`). Logs the token in dev builds.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `push-token.ts`                 | `registerPushToken` and `unregisterPushToken`. `signOut` calls the second before ending the session, so the phone stops getting the old account's pushes. A failure there does not block sign out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `invite-code.ts`                | Pure: cleans a typed or pasted code (or `cadenza://join/CODE` link). Tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `song-opened.ts`                | `useReportOpenedSongs`, called by `PlaybackProvider`. Sends `POST /songs/metadata/opened` once per song the player opens, so the backend stores its metadata for the query builder's Metadata fields. Fire and forget; a failure is only logged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `song-metadata-tags.ts`         | Pure: turns `GET /songs/metadata-tags` into read-only pills for the Metadata Tags card, named like the query builder's fields. Tested in `song-metadata-tags.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `listening-events.tsx`          | `ListeningEventProvider` and `useListeningEvents`. Owns the event queue, the session id, the flush and the retry. The one thing that sends events, so more than one screen can record them without racing on storage.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `track-metadata.ts`             | Pure: the artist and album off a track, plus the play source, which is what the backend ranks by. Tested in `track-metadata.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `play-source.ts`                | Pure: `PlaySource`, the playlist or query a queue started from, and `encodeQuerySource` / `decodeQuerySource`. Tested in `play-source.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `event-queue.ts`                | Pure: the listening event queue and the wire shape it sends. Enqueue with an oldest-first cap, batch, and drop only what the backend confirmed. Tested in `event-queue.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `event-queue-store.ts`          | The AsyncStorage half of that queue. Keyed by user: a queue is sent under whoever's token is current, so one shared key could flush one user's plays into another's history.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `saved-reads.ts`                | Pure: which saved reads to keep, newest first under a cap.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `saved-reads-store.ts`          | The AsyncStorage half: the last good response of each read that opts in with `useAPIData`'s `save`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `listening-session.ts`          | Pure: when a listening session ends, and what to do with a batch the backend refused. The two decisions that can lose a play, so they live where they can be tested. Tested in `listening-session.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `queue-order.ts`                | Pure index math for the queue mirror. Tested in `queue-order.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `transport.ts`                  | What back and forward do: back restarts past 4s or with nothing before, forward always moves, and at the queue end replays, wraps, or rewinds paused by repeat mode.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `color-queue.ts`                | `tradeColor`: hands a color to the back of a line and takes the first different one from the front. The nebula backdrop trades blob colors through it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `supabase.ts`                   | The Supabase client, backed by AsyncStorage, plus `getAccessToken()`, the fresh access token every backend request uses.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `theme/`                        | `tokens.ts` holds every app color (`PALETTE`), accent and glass options. `theme-provider.tsx` is `AppThemeProvider` / `useAppTheme`. `index.ts` adds `sheetScreenOptions`. `tokens.test.ts` fails if `global.css` drifts from `tokens.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `error-utils.ts`                | `getErrorDetails` / `getErrorMessage`, for unwrapping native and backend errors.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `artwork-color.ts`              | `useArtworkTint`, the color a surface paints itself with, and `useArtworkNebulaColors`, a nebula's colors from random spots on artwork, plus alpha, darkening, and multi-artwork averaging helpers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `artwork-color-utils.ts`        | Native-free Oklab averaging, nebula color clamping, distinct color picking, and the seeded random image regions the nebula samples.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `tag-color-palette.ts`          | Curated RGB tag palette sorted by hue, followed by brown and gray. Every swatch has tested contrast against black and white.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `music-routes.ts`               | `collectionRoute` / `albumRouteForTrack`. Hrefs into the resource screens, params and all.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `album-route.ts`                | `useAlbumRouteForTrack`: the full catalog album for a song, not the library copy, with the song highlighted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `open-screen.ts`                | `useOpenScreen`, what opens a detail screen in place of `router.push`. Opens it in the current tab and goes back to one already open instead of stacking a copy. `closing` closes a root sheet on the way.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `open-profile.ts`               | Pure: the action that closes screens covering the tabs and opens `/social/user/:userId`. Tested in `open-profile.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `use-open-social-profile.ts`    | `useOpenSocialProfile`, what Discuss and account details call to close covering screens and open a user's Social tab page.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `use-rail-actions.tsx`          | `useRailActions(items)`: a screen body's buttons in the top rail as one `GlassIconGroup`, cleared when the body unmounts, so a view switch swaps them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `detail-stack.ts`               | Pure: a tab stack's routes after opening a detail screen, with the identity and depth cap rules, and `DETAIL_ROUTE_NAMES` for `TabStack`. Tested in `detail-stack.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `music-list-preferences.tsx`    | `useMusicListPreferences`, the suggested tag pill setting read from `/settings`. `MusicListPreferencesProvider` moves the old device-local value onto the account once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `share-track.ts`                | `shareTrack` / `shareCollection`. Builds and fires the native share sheet for a song, album, or playlist's canonical Apple Music link.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `screen-overlay.ts`             | `useScreenOverlayInsets`, native tab/accessory visibility, extra overlay clearance, focused-screen and keyboard suppression, and pushed-screen detection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `screen-overlay-geometry.ts`    | Pure, tested bottom-inset arithmetic shared by tab-hosted and pushed-screen compact players.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `playable-item.ts`              | Pure identity and collection-membership helpers for library/catalog forms of a playable item.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `screen-scroll.ts`              | `useScreenScroll`, the props a screen's top-level scroller spreads to get tab-press-scrolls-to-top and the floating top rail.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `screen-scroll-marker.*`        | iOS registration wrapper for native-tab inset and scroll-to-top integration with nested and virtualized scrollers; a fragment elsewhere.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `types.ts`                      | Shared wire types: `TagType`, `Tag`, `AppliedTag`, `TagMetadata`, `SocialPost`, `SocialComment`, and `PostTopic`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `query-json.ts`                 | The tag query wire format: `QueryJSON`, `QueryJSONNode`, `FilterJSON`, `FilterOp`, plus the pure `positiveQueryTagNames`, `queryTagIds` and `describeQuery`. Import-free apart from types, so it stays testable under `node --test`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `tag-values.ts`                 | Per-type tag helpers: `TAG_TYPES`, labels, descriptions, `TAG_TYPE_ICONS`, value validation, canonicalization, formatting, the date-only helpers, `unownedDefaultTags`, and the activity tag helper `activityTagDisplayValue`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `app-error.ts`                  | `classifyError`, turning any thrown value into an `AppError` with a title, a sentence, and an optional way out. Tested in `app-error.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `apple-music-pause.ts`          | Import-free, tested pause every Apple Music read on the phone shares after a 429. See the Apple Music notes below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `swr-retry.ts`                  | `onErrorRetry`, SWR's retry set on the root `SWRConfig`. A rate limited Apple Music read waits for the pause to end; every other error keeps SWR's own retry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `utils.ts`                      | `cn()`, the clsx + tailwind-merge helper.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## The SWR wrappers

Six, in `api-actions.ts`, and picking the right one is most of the work:

| wrapper                                                     | for                                                                    | key                                                      |
| ----------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------- |
| `useAPIData<Output>(path, params?)`                         | idempotent reads, fetch on mount                                       | `{ keyType: "api-data", path, params, accountId }`       |
| `useAPIPostData<Body, Output>(path, body)`                  | one cached idempotent read with a large body                           | `{ keyType: "api-data", method, path, body, accountId }` |
| `useAPIPostDataBatched<Item, Body, Out>(path, items, opts)` | an idempotent read whose payload is a list too long for a query string | `{ keyType: "api-data", path, items, accountId }`        |
| `useAPIPostSnapshot<Body, Output>(path, body)`              | a POST read held while the caller is mounted, never revalidated        | none: not SWR, one answer per mounted caller             |
| `useAPIFetch<In, Out>(path)`                                | a one-shot GET fired by a user action, never on render                 | `path` string                                            |
| `useAPIMutation<Body, Res>(method, path, invalidates?)`     | user-triggered writes                                                  | `[method, path, accountId]`                              |

All six go through one `apiRequest` helper. It calls `getAccessToken()` per request, so the
token is always fresh, and sends `Authorization: Bearer <token>`. It tolerates an empty response
body, and throws the parsed error body on a non-2xx, so a caught error is the backend's
`{ error_type, message }` object, not an `Error`. A body that is not JSON at all (a 401 from the
auth layer is plain text, so is anything a proxy injects) is thrown as
`APIRequestError`: `{ error_type: "Unauthorized" | "HttpError" | "MalformedResponse", status, message }`.

The `accountId` in every key means a cached read can never be served to a different user, on
top of the `clearCache()` that already runs on every account change. `clearCache()` skips keys built with
`deviceKey()`, which hold data about the phone's Apple Music session (its subscription), since
that does not change with the Cadenza account.

`useAPIData` disables itself (passes a `null` key) if there is no account, or if **any** param
value is null or undefined. That is how `useTag(undefined)` and `useTagsOnSong(undefined)` stay
dormant until an id arrives. An empty string is a real value, so a blank search still fetches.

`useAPIData` takes an optional third argument passed straight to SWR. `keepPreviousData` is the
one that matters for a search-as-you-type read, where each keystroke is a new key and `data` would
otherwise drop to undefined between responses. `useDefaultTags` is the caller.

`save: true` keeps the last good response of a read on the device (`saved-reads-store.ts`, newest
40, cleared on sign out) and serves it while the request fails or is in flight, even after a cold
start. The order is this key's live data, then its saved copy, then whatever `keepPreviousData`
held from the last key. The analytics reads use it so the tab works offline.
`useAPIData` reads the SWR cache during render for this, so it opts out of the React Compiler
with `"use no memo"`. Without that the compiler caches the read and a saved key never shows a
`mutate` or a refetch until the component remounts.

`revalidateIfStale: false` stops a new mount from refetching a cached read. The live session reads
use it, since the realtime socket keeps them fresh and they mount in many components at once; each
refetches its cached value when its subscription starts fresh instead. `paused: true` holds every
refetch, an invalidation included, and runs one held invalidation when it turns false. The analytics
reads pause while their screen is not focused, so a hidden Analytics tab does not refetch on every
play.

`useAPIPostDataBatched` exists for reads whose request is a list too long for a query string. It
splits the list into parallel requests and merges the responses, but stays **one** `api-data`
key so invalidation works like every other read. Transport chunks also have a small bounded
read-through cache, and any chunk already holding an id answers for it, so only ids no chunk holds
reach the network. A list that pages in more, or a grouped list that opens a group in the middle,
re-asks for nothing it already had. The responses must be per-item maps, because a reused chunk can
carry ids the current list does not. Invalidation clears matching chunks before SWR revalidates the
merged read. A chunk that fails is left out rather than failing the read, and is asked for again
after the response's `Retry-After` (else 5 s, doubling while it keeps failing); the read is an
error only when every new chunk failed. `useTagsOnSongs` and `useDefaultTagsOnSongs` are the main
callers.

Do not reach for `useSWRInfinite` here. `mutate(filterFn)` skips `$inf$` keys outright, and the
per-page keys it does visit have no subscribed revalidator, so a filtered `mutate` silently
does nothing and the data goes stale forever. That is why this wrapper batches inside a single
`useSWR` instead of paging.

Invalidation is the part to get right, and it is entirely manual. `useAPIMutation` takes a list
of `{ path, params? }` endpoints, or a function from the request body to that list when the key
depends on what was just written. After a successful request it matches every `api-data` key
whose `path` is equal and whose `params` are a **superset** of the listed ones. So a bare
`{ path: "/songs/local-tags" }` invalidates the local tags of every song, while
`{ path: "/songs/local-tags", params: { song_id } }` invalidates just the one that changed.
Set `exactParams: true` when an endpoint uses the same path for a collection and one item and the
mutation must distinguish them.
For a batched key, `item` narrows invalidation to merged reads and transport chunks containing
that song id. Use it for single-song writes so changing one row does not discard every list chunk.

```ts
// invalidate only this song's tag list, plus the tag counts
useAPIMutation<ApplyTagPayload, void>(
    "POST",
    "/songs/local-tags",
    ({ song_id }) => [
        { path: "/songs/local-tags", params: { song_id } },
        { path: "/tags" },
    ],
);
```

`invalidatedEndpoints` defaults to `[]`. A mutation that lists nothing leaves every cached
`useAPIData` entry alone and the UI showing stale data, including caches in other route files.

User-triggered writes should normally use background invalidation. Do not make a tag tap await
every mounted list, tag detail, and query result that happens to share an endpoint. The initiating
surface owns an optimistic state with rollback, while SWR refreshes other surfaces after the write.
That optimistic state must remain authoritative until a refreshed read agrees with the newest
user choice, or an older cache snapshot will cause a visible solid-outline-solid flicker.

`useSongInfo` resolves ids as cached 25-song pages, fetched in parallel (`parallel: true`).
`useSWRInfinite` publishes data only once every page of a pass is back, so serial pages made a
100-song list wait on four round trips; parallel ones take about one. Do not collapse it back into
one `getSongInfo` key: each page is its own cache entry, shared with any other list holding it.
Likewise, query-result resolution starts missing-id pages during a cold library scan. It may do
some duplicate Apple reads, but waiting for the complete library walk makes deep links appear
stuck and is not an acceptable tradeoff.

## `routes/` mirrors `backend-api/src/routes/`

One file per backend router, and every backend endpoint has at least one hook.

| backend                      | endpoint                              | hook                                                                                                                                                          |
| ---------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes/tags.rs`             | `GET /tags`                           | `tags.ts` -> `useUserTags()`, `useTag(tagId)`                                                                                                                 |
|                              | `POST /tags`                          | `tags.ts` -> `useCreateTag()`                                                                                                                                 |
|                              | `DELETE /tags`                        | `tags.ts` -> `useDeleteTag()`                                                                                                                                 |
|                              | `GET /tags/default-tags`              | `tags.ts` -> `useDefaultTags(search)`                                                                                                                         |
|                              | `GET /tags/activity`                  | `tags.ts` -> `useActivityTags()`                                                                                                                              |
|                              | `GET /tags/suggest`                   | `tags.ts` -> `useSuggestTags()`                                                                                                                               |
| `routes/songs.rs`            | `GET /songs/local-tags`               | `songs.ts` -> `useTagsOnSong(songId)`                                                                                                                         |
|                              | `POST /songs/local-tags/batch`        | `songs.ts` -> `useTagsOnSongs(songIds)`                                                                                                                       |
|                              | `GET /songs/default-tags`             | `songs.ts` -> `useDefaultTagsOnSong(songId)`                                                                                                                  |
|                              | `POST /songs/default-tags/batch`      | `songs.ts` -> `useDefaultTagsOnSongs(songIds)`                                                                                                                |
|                              | `DELETE /songs/default-tags`          | `songs.ts` -> `useRemoveDefaultTag()`                                                                                                                         |
|                              | `POST /songs/local-tags`              | `songs.ts` -> `useApplyTag()`                                                                                                                                 |
|                              | `PATCH /songs/local-tags`             | `songs.ts` -> `useSetTagValue()`                                                                                                                              |
|                              | `DELETE /songs/local-tags`            | `songs.ts` -> `useUnapplyTag()`                                                                                                                               |
|                              | `PATCH /songs`                        | `songs.ts` -> `useEditUserSongs()`                                                                                                                            |
|                              | `GET /songs/activity-tags`            | `songs.ts` -> `useActivityTagsOnSong(songId)`                                                                                                                 |
|                              | `POST /songs/activity-tags/batch`     | `songs.ts` -> `useActivityTagsOnSongs(songIds)`                                                                                                               |
|                              | `POST /songs/metadata/opened`         | `songs.ts` -> `useReportSongOpened()`                                                                                                                         |
|                              | `GET /songs/metadata-tags`            | `songs.ts` -> `useMetadataTagsOnSong(songId)`                                                                                                                 |
|                              | `POST /songs/metadata/library`        | `arrange.ts`, inside `useArrangedSongs()`                                                                                                                     |
| `routes/settings.rs`         | `GET /settings/privacy`               | `privacy.ts` -> `usePrivacySettings()`                                                                                                                        |
|                              | `PATCH /settings/privacy`             | `privacy.ts` -> `usePrivacySettings().updatePrivacy`                                                                                                          |
| `routes/listening.rs`        | `PUT /listening/now-playing`          | `listening.ts` -> `useNowPlayingWrites()`                                                                                                                     |
|                              | `DELETE /listening/now-playing`       | `listening.ts` -> `useNowPlayingWrites()`                                                                                                                     |
|                              | `GET /listening/friends`              | `listening.ts` -> `useFriendsListening()`                                                                                                                     |
|                              | `GET /listening/users/{id}`           | `listening.ts` -> `useUserListening(userId)`                                                                                                                  |
| `routes/social.rs`           | `GET /social/feed/friends`            | `social.ts` -> `useFriendsFeed(enabled)`                                                                                                                      |
| `routes/invites.rs`          | `POST /invites/{code}/redeem`         | `invites.ts` -> `useRedeemInvite()`                                                                                                                           |
| `routes/shared_playlists.rs` | `GET /shared-playlists`, `POST`       | `shared-playlists.ts` -> `useSharedPlaylists()`, `useCreateSharedPlaylist()`                                                                                  |
|                              | `GET /shared-playlists/users/{id}`    | `shared-playlists.ts` -> `useProfilePlaylists(userId)`, your own from `useSharedPlaylists()`                                                                  |
|                              | `/shared-playlists/{id}` and below    | `shared-playlists.ts` -> `useSharedPlaylist(id)`, `useSharedPlaylistWrites(id)`, `useAddToSharedPlaylist()`                                                   |
| `routes/live_sessions.rs`    | `POST /live-sessions`, `GET /current` | `live-sessions.ts` -> `useStartLiveSession()`, `useMyLiveSession()`                                                                                           |
|                              | `/live-sessions/{id}` and below       | `live-sessions.ts` -> `useLiveSession(id)`, `useJoinListening()`, `useSeedSessionQueue()`, `useLiveSessionWrites(id)`; `live-session-chat.ts` for `/messages` |
| `routes/realtime.rs`         | `GET /realtime/ws`                    | `realtime.ts` -> `useRealtimeTopic()`, `useRealtimeTopics()`                                                                                                  |
| `routes/events.rs`           | `POST /events`                        | `events.ts` -> `useRecordEvents()`                                                                                                                            |
| `routes/analytics.rs`        | `GET /analytics/summary`              | `analytics.ts` -> `useAnalyticsSummary()`                                                                                                                     |
|                              | `GET /analytics/top`                  | `analytics.ts` -> `useAnalyticsTop()`                                                                                                                         |
|                              | `GET /analytics/top-tags`             | `analytics.ts` -> `useAnalyticsTopTags()`                                                                                                                     |
|                              | `GET /analytics/heatmap`              | `analytics.ts` -> `useAnalyticsHeatmap()`                                                                                                                     |
|                              | `GET /analytics/tag-shares`           | `analytics.ts` -> `useAnalyticsTagShares()`                                                                                                                   |
| `routes/queries.rs`          | `POST /queries/results`               | `queries.ts` -> `useQueryResults()`, `arrange.ts` -> `useArrangedSongs()`                                                                                     |
|                              | `POST /queries/arrange`               | `arrange.ts` -> `useArrangedSongs()`                                                                                                                          |
| `routes/saved_queries.rs`    | `GET /saved-queries`                  | `saved-queries.ts` -> `useSavedQueries()`                                                                                                                     |
|                              | `POST /saved-queries`                 | `saved-queries.ts` -> `useSaveQuery()`                                                                                                                        |
|                              | `PATCH /saved-queries/{id}`           | `saved-queries.ts` -> `useUpdateSavedQuery()`                                                                                                                 |
|                              | `DELETE /saved-queries/{id}`          | `saved-queries.ts` -> `useDeleteSavedQuery()`                                                                                                                 |
|                              | `GET /saved-queries/users/{id}`       | `saved-queries.ts` -> `useProfileQueries(userId)`, your own off `useSavedQueries()`                                                                           |
|                              | `GET /saved-queries/{id}/songs`       | `saved-queries.ts` -> `useSavedQuerySongs(id)`, `fetchSavedQuerySongs(id)`                                                                                    |
|                              | `POST /saved-queries/{id}/rerun`      | `saved-queries.ts` -> `useRerunSavedQuery()`                                                                                                                  |
| `routes/social.rs`           | `GET /social/feed`                    | `social.ts` -> `useFeed()`                                                                                                                                    |
|                              | `GET /social/feed/history`            | `social.ts` -> `useFeed()`, after the fresh pages run out                                                                                                     |
|                              | `POST /social/spotlights`             | `social.ts` -> `useFeed()`, when a fresh page sets `not_enough_spotlights`                                                                                    |
|                              | `PATCH /social/interests/decay`       | `social.ts` -> `useDecayInterests()`                                                                                                                          |
|                              | `PATCH /social/interests/update`      | `social.ts` -> `useEditInterestScores()`                                                                                                                      |
|                              | `POST /social/posts`                  | `social.ts` -> `useCreatePost()`                                                                                                                              |
|                              | `DELETE /social/posts/{id}`           | `social.ts` -> `useDeletePost()`                                                                                                                              |
|                              | `PATCH /social/posts/{id}`            | `social.ts` -> `useUpdatePost()`                                                                                                                              |
|                              | `GET /social/posts/{id}`              | `social.ts` -> `usePost(postId)`                                                                                                                              |
|                              | `POST /social/posts/{id}/likes`       | `social.ts` -> `useLikePost()`                                                                                                                                |
|                              | `DELETE /social/posts/{id}/likes`     | `social.ts` -> `useUnlikePost()`                                                                                                                              |
|                              | `POST /social/posts/views`            | `social.ts` -> `useMarkPostsViewed()`                                                                                                                         |
|                              | `GET /social/posts/topic`             | `social.ts` -> `useTopicPosts(topicMkId)`                                                                                                                     |
|                              | `GET /social/posts/user/:id`          | `social.ts` -> `useUserPosts(authorId)`                                                                                                                       |
|                              | `GET /social/comments/user/:id`       | `social.ts` -> `useUserReplies(authorId)`                                                                                                                     |
|                              | `POST /social/friends/{id}`           | `social.ts` -> `useRequestFriend()`                                                                                                                           |
|                              | `DELETE /social/friends/{id}`         | `social.ts` -> `useCancelFriendRequest()`                                                                                                                     |
|                              | `POST /social/friends/{id}/accept`    | `social.ts` -> `useAcceptFriendRequest()`                                                                                                                     |
|                              | `GET /social/users`                   | `social.ts` -> `useUserSearch(search)`                                                                                                                        |
|                              | `GET /social/notifications`           | `social.ts` -> `useNotifications()`                                                                                                                           |
|                              | `POST /social/notifications/read`     | `social.ts` -> `useMarkNotificationsRead()`                                                                                                                   |
|                              | `POST /social/notifications/dismiss`  | `social.ts` -> `useNotifications().dismissNotifications(ids)`                                                                                                 |
|                              | `DELETE /social/notifications`        | `social.ts` -> `useNotifications().dismissNotifications()`                                                                                                    |
|                              | `GET /social/posts/{id}/comments`     | `social.ts` -> `usePostComments(postId)`                                                                                                                      |
|                              | `POST /social/posts/{id}/comments`    | `social.ts` -> `useCreateComment()`                                                                                                                           |
|                              | `DELETE /social/comments/{id}`        | `social.ts` -> `useDeleteComment()`                                                                                                                           |
|                              | `PATCH /social/comments/{id}`         | `social.ts` -> `useUpdateComment()`                                                                                                                           |
|                              | `POST /social/comments/{id}/likes`    | `social.ts` -> `useLikeComment()`                                                                                                                             |
|                              | `DELETE /social/comments/{id}/likes`  | `social.ts` -> `useUnlikeComment()`                                                                                                                           |

`routes/social.rs` implements the paths above. The user id comes from the JWT.

`GET /tags` has two hooks because the handler returns a tagged union: without `tag_id` it
responds with `All { tags, metadata }`, with one it responds with `One { tag, song_ids }`.
`useUserTags` and `useTag` each unwrap one variant.

Adding an endpoint: add the route in `backend-api/src/routes/*.rs`, then add a hook in the
matching `routes/*.ts` built on the shared wrappers. For writes, list the endpoints the
change invalidates. Rename the returned fields to something readable (`tagsOnSong`,
`tagsOnSongLoading`, `tagsOnSongErr`) rather than re-exporting SWR's `data` / `error` /
`isLoading`.

A song's default tags are read separately from its user tags, by `useDefaultTagsOnSong` for one
song and `useDefaultTagsOnSongs` for a list. Both surfaces draw them as unfilled pills next to
the user's own tags. `tag-values.ts::unownedDefaultTags` drops the defaults whose name the user
already has on the song, since a name applied by enough users is promoted to a default tag and
would otherwise show twice. Applying a user tag can trigger that promotion, so `useApplyTag`
invalidates both default-tag reads.

`useRemoveDefaultTag` is the other side: it drops one suggestion from one song for this user
only, so it invalidates both default-tag reads plus `/queries/results`, which counts suggested
tags when the caller asks it to. It leaves `/tags` and the local tag reads alone, since the
user's own tags do not change.

Activity tags (My Plays, First Played, Last Played, In My Library, Favorited, Tagged) are shared
tags whose values the backend sets. `useUserTags` never returns them, so they stay off the Tags pages;
`useActivityTags` lists them for the advanced query builder, and `useActivityTagsOnSong` /
`useActivityTagsOnSongs` read their values, with every tag present for every song.
`useActivityTagIdsInQuery` picks the activity tags a query filters on, which the query result
rows show. Nothing writes them directly any more: `play-recorder.ts` posts a `play_counted`
event to `POST /events`, and the backend moves the three play tags in the same transaction that
stores the event. `useSongFavoriteStatus` records `song_favorited` / `song_unfavorited` the same
way once Apple Music accepts a change, which is all Favorited knows: a favorite changed outside
Cadenza never reaches it. In My Library and Tagged are computed by the backend on read, so library
sync and the tag writes (`useApplyTag`, `useUnapplyTag`, the batch tag writes, `useDeleteTag`)
invalidate the activity reads too. `routes/activity-tag-reads.ts` holds that list.
`useRecordEvents` always invalidates the analytics reads, and invalidates the activity reads and
`/queries/results` only when the batch held a `play_counted` or a favorite change, since nothing
else in a batch moves those values.

`musickit-hooks.ts` does the same job for the native module, using plain `useSWR` with tuple
keys like `["MusicKit.getSongInfo", ids]`. `useSongFavoriteStatus` and `useCollectionFavoriteStatus`
are the optimistic updates in the codebase, both with `rollbackOnError`. `useCollectionInfo`
fetches an album/playlist's own metadata (title, artwork, `shareUrl`). `useCollectionSongs`
pages a detail screen, while `useAllTracksFromLibrary` holds the whole library as one cached
read. It reads the copy the library sync saves on the device (`library_songs`), never Apple
Music: walking Apple for it cost a request per 100 songs plus one each to fill them in, the
first time each launch a screen needed it. It is as fresh as the last sync, and empty until a
sync has saved one. It never revalidates on mount, focus, or reconnect; the sync reloads it in
place after it saves (`refreshSavedLibrary`). `useTracksForSongIds` is what turns backend song
ids into tracks: it resolves what that saved library holds and sends the rest to `getSongInfo`.
Lookups by id go to Apple in chunks of 300 ids, Apple's cap for catalog songs, and one size
everywhere so a chunk already answered is asked for the same way again and reused from SWR's
cache. At most three go to Apple at once, app wide (`limit-concurrency.ts`), however many
chunks a long list asks for. Every lookup by id in this file (`readSongsById`) checks
`looked_up_songs` first: songs Apple
returned for a lookup in the last 7 days, at most 10,000 per account, newest kept. Only the ids
not there are asked of Apple, and what comes back is saved (`saved-songs.ts`). A saved copy that
fails to read or write is logged and the lookup asks Apple as before.
Library readers share one ID index per cached library snapshot. Old snapshots and their indexes
can be collected after refresh. Query totals reuse complete stored duration metadata before
asking Apple; visible rows retain independent paging. Small music-list artwork uses a 200x200
Apple CDN variant while player artwork uses 1200x1200.

`usePagedTracksForSongIds` does the same for a list too long to resolve at once, like a query
result: one page of 50 ids at a time, only ever appending rows, and a `resolveTracks` for ids the
list has not reached yet. `usePlaylistMutations` is the exception to the wrapper
rule: playlist writes are not backend calls, so they are plain async functions that invalidate
every cached playlist key by predicate afterwards.

Every paged library read goes through one internal hook, `usePagedLibraryResult`. It owns the
offset loop (request a page, read `nextOffset`, stop when the native side says there is no next
page), so `useTracksFromLibrary`, `useLibraryAlbums`, `useUserPlaylists`, `useLibraryArtists`,
`useLibrarySongSearch` and `useCollectionSongs` are each only a key
builder and a fetch. Adding
another paged library read means writing those two things and nothing else. It is generic over
the item type, so it pages `ArtistItem`s as happily as `MusicItem`s; both results have the same
`items` / `hasNextPage` / `nextOffset` shape. It sets `revalidateFirstPage: false`: SWR's default refetches page one, and
waits for it, before every next page. The first page is 25 items so rows show up fast, and every
page after it is 100, Apple's cap, so a long list pages in two or three steps.

`usePrefetchCollectionSongs` starts a collection's first page as a finger lands on it, in the
Library lists. It writes the page into the cache under the key
`useCollectionSongs` reads, and a screen that mounts while the request is in flight joins it rather
than sending its own. The album and playlist screen then loads each next page as soon as the last one lands, not when
the list nears its end, since it shows every song and a count of them (`TrackCollectionView`'s
`loadAllPages`). That waits for the open to finish, so no page lands mid animation.

`useCatalogSongSearch` and `useLibrarySongSearch` are the two search scopes and present the
same surface: each holds its own term and takes a submitted one, so a screen switching between
Apple Music and the user's library does not change shape.

`useCatalogArtistSearch` and `useLibraryArtistSearch` are the artist half of those two scopes.
They break the pattern on purpose: the term is an argument, not internal state. The caller
already owns the submitted term, and a third and fourth copy in here would be two more things
to keep in sync. They fetch one page, because the results render as a rail rather than a
scrolling list.

`useCollectionSongs(kind, id)` takes `"album" | "playlist"` rather than splitting into two
hooks, so a screen that renders either does not branch. Pass the collection's `libraryId`.

## Native tab and overlay geometry

Expo Router's `NativeTabs` owns the tab bar and the expanded iOS 26+ player accessory. Other
player states use an app-owned floating surface. `screen-overlay.ts` reserves the bar and compact player's height for scroll content
and floating controls, including while the player is collapsed.

On Android a tab's screen usually ends at the tab bar, which `floatingActionBottom` assumes, but a
screen pushed inside a tab's stack, like Library Songs, can run on under the bar.
`useMeasuredFloatingActionBottom` measures where a floating control's container really ends and,
when it reaches the bottom of the window, clears the tab bar and the player itself.
`ScreenFloatingBubble` uses it.
`useMeasuredContentBottomInset` does the same for a scroller's bottom padding: on Android it pads
for the tab bar, system inset, and player, less however far above the window's bottom the screen
already ends. The Analytics overview and detail scrollers use it; their last rows sat behind the
bar without it. iOS gets `contentBottomInset` unchanged.

Expo does not expose the native tab bar's measured height because the bar can move to another
edge on other device classes. The absolute-control clearance uses the standard platform bar
height and the player's compact height. It keeps that footprint while the player collapses.

Detail screens are pushed inside the tabs, so the tab-level player and its insets cover them like
any tab screen. Sheets reserve nothing because they cover every player surface.

`DetailScreen` puts `InsideSheetContext` around sheet bodies, where only the device safe area is
relevant. Native sheets cover the primary bar and player without unmounting or hiding them, so
they are ready on the first dismissal frame. `useBottomBarsHidden` handles temporary suppression;
focused Search is the current token caller. Suppression uses a token set, so overlapping callers
cannot reveal the native bar or accessory until all of them release their token.

A raised keyboard suppresses the bars too, but it is not a token. `BottomBarVisibilityProvider`
watches it directly, because it applies to every screen at once rather than to one caller's
condition, and bars left over a keyboard either cover it or shove the focused field around. iOS
subscribes to the `Will` events so the bars start leaving on the frame the keyboard starts
arriving; Android only fires the `Did` pair.

## Artwork color

`artwork-color.ts::useArtworkTint` gives a surface the color it paints itself with, from its own
artwork. Two sources, in order:

1. `artworkColor` off the item, which is Apple's own and is what Music tints with. Free, and
   synchronous.
2. Failing that, the average of the image, through `@image-color`. A download and a decode, so
   it goes through immutable SWR keyed on the artwork URL.

Library artwork usually has no color of its own, which is the only reason the second path
exists. Expo Go has no native module for it and returns null, and a null tint renders untinted.

`artwork-color.ts::useArtworkNebulaColors` colors a nebula from artwork: it averages random spots
on each image (`randomImageRegions`, seeded by the URL, so the same cover always glows the same) and
keeps up to five that differ (`distinctColors`). A fallback color stands in until they land.
`TrackCollectionView` and `DetailScreen` use it for their full-screen nebula. Query results use the
shared collection-artwork hook to rank one four-cell sample and average it into that fallback.

`musickit-hooks.ts::useArtistPreview` warms artist details, portrait tint, and native image caches.
It shares immutable SWR keys with the destination, avoiding repeat reads on mount/focus/reconnect.
Artist keys include the Apple Music session revision; image/color keys use artwork URLs.

Hand `useArtworkTint` the **small** artwork. Averaging only needs a thumbnail, and a hero-sized
one costs a megabyte to reach the same answer. `ArtworkSource.artworkUrlSmall` wins over
`artworkUrl` for that reason, and `music-routes.ts` passes the small URL as `artworkUrl` and the
hero-sized one separately as `artworkUrlLarge`, which the collection screen draws its cover from.

`bottom-selection-overlay.tsx` registers the focused list's multiselect panel separately from
bar visibility and sort actions. Player hosts render it above expanded playback or below the
collapsed circle with fixed bottom anchors. `screen-overlay-geometry.ts` uses one progress value for the slide and lift, based
on the panel's measured height. Container bounds stay fixed during animation. Keeping selection writes in a separate provider prevents
selection props from feeding back through list layout subscriptions. Route availability is
separate from temporary keyboard suppression so native modal state stays mounted.

## Screen scrolling and the floating player

`useScreenScroll(active)` defaults to active. Offscreen pager pages pass false so their
scroll events and tab-press handlers cannot move the visible page's rail or scroll position.
Activating a page restores the rail for that page's saved scroll offset.
`ScreenPagerPageContext` also supplies this ownership implicitly for a `SlidingTabPager`.
Its fixed selector pays the top inset once and keeps the rail visible. `useRailActions`
ignores inactive pages, so mounted offscreen panels cannot replace the visible controls.

`player-presentation.tsx` owns one shared motion controller. Only foreground hosts register
bounds or send gestures; stale host and gesture tokens cannot affect the active player.
`screen-overlay.ts` coordinates native accessory eligibility, visibility, and right-side action
registration. Selection content keeps a separate context to avoid list-layout feedback.

Expanded iOS 26+ playback uses UIKit scroll minimization. Floating expansion must finish before
native insertion. Native drag handoff keeps its gesture target mounted while the floating view
tracks the finger; the versioned screens patch requires pod installation and an iOS rebuild.
`screen-overlay-geometry.ts` contains the tested spacing, spring, capture, and release math.

See [media-player](../components/custom/media-player/README.md) for gestures, stacking, and native handoff
invariants. Route availability and temporary suppression remain separate:
keyboard/search hiding must not create a local action fallback or unmount an open tag modal.

Expo documents limited `FlatList` integration with native tabs. On iOS, every primary scroller is
therefore placed directly inside `ScreenScrollMarker` from the underlying `react-native-screens`
package. That marker registers the real native scroll view through the nested tab stack for native
insets, scroll-to-top, and tab-bar minimization. The wrapper is a fragment elsewhere.

`useScreenScroll()` is what a screen's top-level scroller spreads:

```tsx
const scroll = useScreenScroll();
<ScreenScrollMarker>
    <Animated.FlatList
        {...scroll}
        contentContainerStyle={[
            { paddingBottom },
            scroll.contentContainerStyle,
        ]}
    />
</ScreenScrollMarker>;
```

A scroller with its own content style lists `scroll.contentContainerStyle` last in it. Under a
floating top rail that is the shared top padding (see the top rail in `src/app/README.md`), and it
has to win over the page's own.

It has to be an `Animated.FlatList` / `Animated.ScrollView`, or a list Reanimated wraps with
`createAnimatedComponent` like `MusicList`'s `FlashList`, because the rail's scroll handler is a
UI thread worklet. `useScreenScroll` takes either a component instance or a component type for its ref,
so a wrapped list needs no casts. `ScreenScrollMarker` must have the scroll view itself as its
single direct child; otherwise the native registration cannot resolve the underlying
`UIScrollView`, and in a dev build it asserts. A list that wraps its scroll view in another view
(`FlashList` does) has to put the marker inside, through its own scroll component. The explicit
react-navigation `useScrollToTop` subscription remains as a cross-platform fallback.

## The providers

- Music tiers. Without Apple Music, the app runs on the catalog, which needs only Cadenza's
  developer token: search, artists, catalog albums, tagging, and previews. `canReadCatalog` on
  `useAppleMusic()` gates those reads; library reads still gate on `isConnected`, and
  `musickit-hooks.ts` drops library ids (`i.`, `l.`, `p.`) until there is a connection. A
  connection without a subscription (`Auth.getSubscription`) keeps the library but still plays
  previews. `PlaybackProvider` swaps the preview player in and out with the tier, clears its
  queue on the swap, exposes `isPreview` and the clip's `duration`, and does not record preview
  plays. Screens gate with `GatedFeature` (`@/features/account/gated-feature`).

- `AppleMusicProvider` exposes `sessionExpired`, set when Apple rejects a request with the
  current credentials. It does not prove the music-user token itself expired. Every Apple
  Music read goes through `readAppleMusic()` (`apple-music-read.ts`). It retries Apple failing
  on its side (5xx) and dropped connections up to three times with backoff and jitter
  (`retry.ts`), retries `ERR_APPLE_MUSIC_AUTH` once, and if that fails too calls
  `reportAppleMusicAuthFailure()`. Writes do not go through it: sent twice, they could happen
  twice. For a session that was connected, that first asks for a new
  token with `Auth.refreshUserToken`, which on iOS needs no prompt; success swaps it in and bumps
  `sessionRevision` so the failed reads run again. At most one silent refresh a minute, so a
  token rejected again right away does not loop. If the refresh cannot work (Android, access
  revoked, cooldown), it clears the rejected credentials and flips `sessionExpired`, which
  `AppleMusicSessionGuard` turns into the reconnect page. Reads capture
  an auth generation, so a failure from before reconnect cannot clear a newer session;
  reconnect waits for any pending credential reset. A new Apple Music read that skips
  `readAppleMusic()` gets no retry, ignores the rate limit pause, and keeps replaying rejected
  credentials instead of prompting a reconnect.
- A 429 (too many requests) is never retried straight away. Apple counts requests against the
  developer token that every phone and the backend share, so retrying only adds to the count.
  Instead a 429 pauses every Apple Music read on the phone (`apple-music-pause.ts`): 15 seconds,
  doubling while Apple keeps refusing, up to 5 minutes, and back to 15 seconds once a read goes
  through. During a pause `readAppleMusic()` throws `ERR_APPLE_MUSIC_PAUSED` without asking
  Apple, which `classifyError` shows as "Apple Music is busy". The library sync passes
  `whenPaused: "wait"` and sits the pause out instead, giving up after five. SWR retries a rate
  limited read only after the pause ends, at most three times, spread over a few seconds
  (`swr-retry.ts`). The grouped list loader waits the pause out too, without spending a chunk's
  tries. On iOS, MusicKit's own catalog requests report a 429 the same way as the REST ones; see
  the native module's README. The extra request the iOS library read makes per page to fill in
  each song still swallows its own 429 natively, so it does not start the pause.
- Handled errors log through `logHandledError` (`log.ts`), which uses `console.log`. A dev build
  turns every `console.error` into a red overlay, so `console.error` is for bugs, not for a
  failure the screen already shows cleanly.
- `AccountProvider` owns who is signed in, id and email only. `signIn`, `signUp`, `signOut`, and
  `tryRestoreSession`. `signUp` resolves `needsEmailConfirmation` and signs no one in when
  Supabase has no session yet. Every account change calls `clearCache()`, so switching users cannot leak
  cached data. It does not log session tokens or account details. It has no loading state on
  purpose: the splash screen calls `tryRestoreSession` before anything else renders. It also
  subscribes to `supabase.auth.onAuthStateChange`, so a session supabase ends on its own (a
  failed refresh, a revoked token) drops the account instead of leaving a signed in user whose
  every request 401s. Tokens are not held here, `getAccessToken()` in `supabase.ts` hands out a
  fresh one per request.
- `AppleMusicProvider` owns the Apple Music developer and user tokens, restores them from
  `expo-secure-store` on mount, and pushes them into the native module. Stored user tokens are
  associated with the exact developer JWT that acquired them; changing that JWT or finding a
  legacy unscoped entry discards the stored user token before it can be restored. This matters
  on iOS because Keychain entries may survive deleting and reinstalling the app. `isConnected`
  means authorized **and** holding a user token. `ensureConnected()` before any playback call.
- `SongInitProvider` runs after account and Apple Music authorization. It walks the library songs
  and syncs them into the backend's `user_songs`, which is what queries run over. One run at a time, tied to its account and Apple Music session: `syncNow`
  joins a matching run, and a run for an old account or session is cancelled. It decides once per
  account and session whether to run on its own (`last-synced.ts::shouldAutoSync`): not within 6
  hours of a complete sync on this device, nor within 15 minutes of a failed or partial one, since
  every sync reads the whole library from Apple and Apple rate limits the token all of Cadenza
  shares. Both stamps are per account on the device (`last-synced-store.ts`). A session the user
  signed into while the app was open (`sessionOrigin` `"signed-in"` on `useAppleMusic()`) always
  syncs, since it may be a different Apple account; one restored at launch or renewed silently
  waits like any other. `syncNow` runs whenever it is asked, and afterwards calls `refreshLibrary()`, which reloads the
  library lists that are open (the pages they have loaded) and the saved library. The automatic
  sync does not, since nothing has loaded yet at launch. It no longer
  generates default tags: the backend does that lazily, the first time something reads a song's
  default tags.
- `PlaybackProvider` hands the queue to the native player (`playSongQueue`, `appendSongQueue`)
  and mirrors it, since the snapshot reports the current track but not its position in the
  queue. It finds the index by matching the snapshot track against the mirrored list, searching
  outward from the index it already believes in, and falls back to the last index it set.
  With Hide explicit content on, every queue drops explicit songs. Only a start song passed with
  `chosenStart` (a tapped row) still plays.
  Searching outward is what makes a queue holding the same song twice work. It polls
  `refreshPlaybackSnapshot()` every 750ms while the app is foregrounded. On Android the module
  also reads a snapshot whenever the player's state, buffering, or track changes, so a start or
  a pause shows without waiting for the poll. This is deliberately not SWR: it is a
  subscription to continuously changing native state, not a cached read.
- Queue edits (`moveQueueItem`, `removeQueueItem`, `playQueueItem`, `playNext`) go through one
  internal `mutateQueue`, which moves the mirror first so the list does not lag the drag, then
  applies the native command and rolls the mirror back if it throws. A mirror that disagrees
  with native would send every later index-addressed command to the wrong song, so it must never
  be allowed to drift. The math itself is in `queue-order.ts`.
- Positions in `usePlayback()` address the whole queue, counting the song that is playing. That
  is the index space the native module takes. `upcoming` is a convenience slice, and a caller
  working in its positions owes itself the conversion.
- The provider exposes two contexts on purpose. `usePlayback()` is the state, and re-renders
  every 750ms as progress ticks. `usePlaybackCommands()` is the actions, and its identity never
  changes, so a list row can hold a play handler without re-rendering on every tick. Reach for
  `usePlaybackCommands` unless you actually need to read playback state.

## The library sync job

The backend runs queries over `user_songs`, its own copy of the user's library, so that copy has
to follow Apple Music. `song-init-job.ts::syncLibrary` is what moves it, and
`initialized-songs-db.ts` is the device's record of what it has already told the backend.

One run:

1. Take the current timestamp. Everything below is stamped with it.
2. Page through library songs, keyed by `catalogId ?? id`, the same id tags and queries use.
   Playlists are not walked: a song only in a playlist is not in the library, and In My
   Library and the Library tab's sorted list both read `user_songs` as the library. A song already in
   `initialized_songs` has its `initialized_at` moved up to the run's timestamp. A song that is
   not in there has never been sent, so it is an add.
3. Anything still stamped older than the run is a song Apple Music no longer has, so it is a
   remove.
4. Send both through `PATCH /songs`, at most 200 songs a request, removes first. After each
   request the adds are written into `initialized_songs` and the removes are deleted from it.
5. Invalidate `/queries/results` once, at the end, if anything actually changed.

`initialized_songs` is `(user_id, song_id, initialized_at)`, keyed on `(user_id, song_id)`, with
an index on `song_id` and one on `(user_id, initialized_at)` for the stale scan.

The same walk also saves every song it reads, in full, into `library_songs`
`(user_id, song_id, item, saved_at)` in the same database (`createLibraryCopyStore`), keyed by
the same song id and stamped with the run. Every song, not only new ones, so details stay
current. A complete walk then drops rows stamped older than the run, the songs that left the
library. Saving is never allowed to fail the sync. This copy is what `useAllTracksFromLibrary`
reads, so screens never walk Apple Music for the library themselves. A device that synced
before the copy existed has no `cadenza.library-copy-at` stamp, so it syncs once more on its own,
whatever the 6 hour wait says, to fill it. `looked_up_songs`, with the same columns, is the
cache of songs looked up by id described under the SWR wrappers. Both are per account; the
account lookups save for is set by `SongInitProvider` (`setSavedSongsAccount`).

`song-init.tsx::SongInitProvider` wires the job to MusicKit, `useEditUserSongs`, the SQLite
store, cancellation, and the "Syncing with Apple Music" task. The job is imperative rather than
SWR because its reads only decide what to write.

Every Apple Music page it reads and every `PATCH /songs` it sends logs a line tagged
`[library-sync]`, which is also on its failures, so one run greps out of the console whole. A
page line carries its source, offset, item count, and how many of those songs the backend had
never been told about; a send line carries the direction, the batch size, and the batch's place
in the pass. Sends are logged before the request, so a batch that hangs still shows up.

Default tags are not part of this. The backend generates them lazily, the first time a default
tag read touches a song it has never generated for.

## Scoring interests on playback

The social feed ranks posts by the user's interest in artists and genres.
`interest-play-tracker.tsx::InterestPlayTracker` is mounted at the root, watches
`usePlaybackTrackState()`, and sends one `PATCH /social/interests/update` per play that lasts
`PLAY_SCORE_DELAY_MS` (5 seconds) of uninterrupted playing. The body is
`interest-score-deltas.ts::playInterestScoreDeltas`: 1 point for the track's `artistName`
(`ARTIST_PLAY_INTEREST_DELTA`) and 1 for each of its `genres` (`GENRE_PLAY_INTEREST_DELTA`),
straight off the active track's Apple Music metadata. Apple's catch-all "Music" genre is dropped,
since it is on nearly every song. It waits for an account. The Android playback snapshot carries
no genres, so a track that is not also in the app's queue mirror scores its artist only.

There is no native playback event, so plays are read off the polled snapshot. A play starts when
the active track becomes a different song, and scores at most once. Resuming after a pause is not
a new play, and neither is the same song repeating. A snapshot with no track in it is ignored, so
losing the track for a poll and finding the same one again does not start a second play. A timer
runs while the track is playing and is cleared by a pause or a track change, so pausing starts the
count over and skipping before it runs out drops the play.

## Connects to

- `backend-api`, through `BACKEND_URL`.
- Supabase auth, through `supabase.ts`.
- `@apple-musickit`, from `musickit-hooks.ts`, `apple-music-auth.tsx`, and `playback.tsx`.
- `@image-color`, from `artwork-color.ts` and nowhere else.
- Consumed by everything in `src/app`, `src/features`, and `src/components/custom`.

## Listening events

Everything the analytics page shows comes from `POST /events`. `play-recorder.ts` is the only
writer, mounted once by `PlaybackProvider`, so listening is recorded in one place rather than from
whatever screen happens to be up.

`play-tracker.ts` folds the polled snapshot into events. One listen runs from a song becoming
active until a different one does, or until the same one jumps back to its start, which is what
repeat-one and skipping back look like. Each listen emits `play_start`, then `play_counted` once it
passes the 15 second threshold, then exactly one of `play_complete` or `skip` when it ends. Only those last two carry `listened_ms`, which is why the backend can sum listening
time without double counting a single play.

Listened time is accumulated per sample and only credits ordinary forward playback: a pause adds
nothing, and a jump of more than two seconds is treated as a seek or a background gap and adds
nothing either. So listened time under-reports rather than inventing time the app did not watch.

Only backward jumps are reported as a `seek`. A forward jump is ambiguous, because the provider
stops polling in the background and coming back looks exactly like a jump forward.

Exactly one terminal event per listen is what the backend's skip rate and listening time rest on,
so nothing synthesizes one early. Leaving the foreground does not end the listen or reset the
tracker: iOS reports `inactive` for things as small as notification centre, and ending the listen
there would make the next sample look like a new one and count the same play twice. A listen
spanning a background gap is one listen; if the app is killed mid-listen, that listen keeps its
`play_counted` and loses only its terminal event.

Events are written to AsyncStorage before they are sent and dropped only once the backend confirms
each `client_event_id`. A failed request keeps them queued, a timer retries every 15 seconds, and a
restart picks the queue back up. The backend dedupes on `client_event_id`, so a retry after a
response the client never saw costs nothing. The queue holds 2000 events and drops its oldest past
that.

A play credits a playlist or a query through `PlaybackQueue.source`. The screen starting the queue
passes it; `PlaybackProvider` keeps it with the tracks that queue started with, and the recorder
writes it on `play_counted` only while one of those tracks is active. A song added with play next
or add to queue is not credited, and any new queue without a source clears it.

A batch the backend _refuses_ is dropped rather than kept. Flushing always sends from the front
and the backend validates a batch as a unit, so keeping a batch it will never accept would wedge
the queue and every play behind it. `isPermanentRejection` is that line: an `InvalidRequestBody`,
or a 4xx that is not a 401. Anything else, including a timeout or a 5xx, says nothing about the
batch and is kept.

`session_id` is a uuid that resets after 30 minutes of nothing, which is what makes "played it six
times in one sitting" answerable. Going to the background ends the listen in flight with
`flushListen` rather than losing it.

Note that there are now two separate things watching playback: this, and
`interest-play-tracker.tsx::InterestPlayTracker`, which scores interests off its own 5 second
rule. They do not share a definition of a play. Worth unifying.

## Gotchas

- Post topic reads use `useMusicTopic` and `spotlight-data.ts`: a missing
  song (empty result or 404) or an opaque `MusicKit.MusicDataRequest.Error`
  falls through to an artist lookup. Explicit authentication, network, and
  server failures remain errors. Reads time out after 20 seconds and log failed
  topic ids. The feed hides unresolved spotlights until its next refresh.
- `useHiddenSpotlights` in `routes/social.ts` stores manually dismissed spotlight ids in AsyncStorage
  per account and shares them through SWR. They remain hidden after a feed refresh
  or app restart on this device; no shared post is deleted.
- **`BACKEND_URL` comes from `EXPO_PUBLIC_BACKEND_API_URL`**, falling back to
  `http://localhost:3000`. On a physical device localhost is the phone, so that fallback only
  works in a simulator. Metro inlines `EXPO_PUBLIC_*` at bundle time, so editing `.env` needs a
  metro restart with `--clear`, not just a refresh.
- `useAPIFetch` uses the bare `path` as its SWR key, so two `useAPIFetch` hooks on the same path
  share a mutation key. `useAPIMutation` keys on `[method, path, accountId]`, so it does not.
- `useAPIFetch` does not populate the cache, so it repeats a request it has already made. A live
  search field belongs on `useAPIData` with the search text in the params and `keepPreviousData`,
  which caches per search. `useAPIFetch` is for a one-shot the user asks for, like `useSuggestTags`
  spending an OpenAI call.
- Tags key on `catalogId ?? id`, not the library id, everywhere a song id crosses into the
  backend. Library ids differ per user for the same song; catalog ids do not.
- That key is not stable, though. Apple attaches a `catalogId` to a library song only when it
  resolves one, so the same song can reach the backend under its catalog id from one read and
  under its library id from another, and `user_songs` ends up holding a mix. Never match a
  backend song id against a track by one id alone. `useTracksForSongIds` indexes a track under
  `id`, `catalogId`, and `libraryId`, and falls back to `getSongInfo`, which does the same.
- The delete half of the library sync only runs when the Apple Music walk read every source. A
  source that throws is logged and skipped, and skipping it makes the walk incomplete, because
  "not stamped this run" would otherwise read the unread songs as deleted and strip them from
  `user_songs`.
- `initialized_songs` rows carry a `user_id`. The database file is per device and the library is
  per account, so without it a second account on the same device would read the first account's
  library as its own and sync the difference.
- `initialized_songs` tracks what the backend has been told, not what Apple Music holds. That is
  why it is written after each `PATCH /songs` succeeds and not before: a run that dies halfway
  leaves the rest for the next run rather than marking it done.
- `expo-sqlite` is a native module. Adding or upgrading it needs a dev client rebuild, not just
  a metro restart.
- The first sync on an existing install sends the whole library, one `PATCH /songs` per 200
  songs. It is cheap per request, since the backend no longer generates tags there, but a large
  library still makes a long first run.
- An access token lives about an hour. `api-actions.ts` fetches one per request through
  `getAccessToken()`, which refreshes an expired one, so nothing holds a token. A component
  rendered before the session is restored sends no `Authorization` header at all.
- Plays are only counted while `PlaybackProvider` is polling, which is only in the foreground. A
  song that plays start to finish with the app in the background is never counted, and the gap
  shows up across the analytics as well as in the play count.
- `InterestPlayTracker` counts a play at 5 seconds and `play-tracker.ts` at 15, so interest
  scores and the analytics play count will not agree. Both are deliberate for their own purpose;
  neither is the other's definition.
- Opening the app while Apple Music is already playing scores that song. The first snapshot looks
  exactly like a song that just started, and nothing in it says when playback began. A reload in
  development does the same.
- Nothing is scored while the app is backgrounded, because the snapshot poll only runs while it is
  foregrounded. A queue that advances in the background scores one song, whatever is playing when
  the app comes back.
- Skipping a song before its tags arrive drops that song's point. The tag read is keyed by song, so
  the answer for the song that already left is never looked at.
- Opening a query's full results twice scores its tags twice. Each open is one use.
- A song scores the tags it had when it started. Tagging it while it plays counts from the next
  play on.

---

Touching files in this directory? Update this README in the same change.
See [../../../AGENT_GUIDE.md](../../../AGENT_GUIDE.md).

### Listening calendar reads

`routes/analytics-listening.ts` reads `/analytics/listening` and `/analytics/session-songs`
(without a session key, so every song in the window). Every key includes window, timezone, optional
tag, and limit. `useListening` does not retain another key's previous data. Listening totals and
filtered totals come from one response. The song list grows its limit by 25 instead of paging. Existing analytics endpoints
remain available for the other analytics sections.

`routes/analytics-reads.ts` lists all analytics cache paths shared by event recording and tag
mutations, so the calendar, tag picker, sessions and song details refresh together.

Player hosts use the root stack during dismissal, including the frame before focus returns.

Sheet base routes come from the current root stack, even while route segments lag during a swipe dismissal.

The floating expanded player defaults to the same 52-point height as its row bubbles.

The duration tag type carries integer milliseconds, displayed as hours, minutes, and seconds by tag-values. Metadata duration uses this same type.

Metadata duration pills normalize older number-typed API responses to duration display. Tag creation orders types as Basic, Number, Date, Duration, Date & time, Checkbox, Text.

## Admin reads

`routes/admin.ts` defines dashboard response types, capability reads, target-role
reads, and confirmed role mutations. Reads are account-scoped SWR keys and never
saved to device storage. Revocation clears cached admin data; successful mutations
revalidate both capability and target-role reads.

# services

Business logic that is not data access. Right now that means turning a song description into
tags with an LLM, normalizing tag names, validating/canonicalizing tag values, reading catalog
song metadata from Apple Music, the one step that puts those together (generating a song's
default tags the first time anything asks for them), keeping a copy of that metadata for queries
and metadata tags
and crawling albums to fill it, the client for the social feed embedding service, writing an
in-app notification for a user, and the definitions the listening analytics are computed from.

## Files

| file                                     | role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mod.rs`                                 | Declares `analytics`, `assistant`, `default_tags`, `invite_codes`, `live_sessions`, `metadata_tags`, `notification`, `openai`, `rate_limit`, `realtime`, `saved_queries`, `social_feed`, `song_metadata`, `spotlights`, `tag_generation`, `tag_normalizer`, and `tag_values`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `analytics/dimension.rs`                 | `Dimension`, what a ranking can be grouped by (song, artist, album, playlist, query, shared_playlist, live_session) and the SQL that pulls each one's key, label and id out of a play. Unit tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `analytics/mod.rs`                       | `TimeWindow`, the future-clock guard, and `sanitize_timezone`. Unit tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `analytics/event_type.rs`                | `EventType`, the eleven listening event types, and the payload validation each one requires. Unit tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `analytics/metrics.rs`                   | `Metric`, the registry pairing a metric name with one SQL aggregate and a `MetricUnit`, and `Bucket` (hour, day, week, month, year) with its `date_trunc` unit, series step, label format, size caps, and `fit`, which is what `bucket=auto` resolves to. `fit` never picks hours. Unit tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `tag_normalizer.rs`                      | `normalize_tag_name`: trim, collapse whitespace, truncate to 50 bytes on a character boundary, lowercase. Unit tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `tag_generation/mod.rs`                  | The `TagGenerator` trait, its `TagGenerationError`, and the `TagGenerationService` wrapper.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `tag_generation/openai_tag_generator.rs` | The OpenAI implementation of `TagGenerator`. Unit tested, plus ignored integration tests.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `openai.rs` | The Responses API url and timeout, and `rate_limit_wait`, which reads a 429's headers for the wait. Shared by tag generation and the assistant. Unit tested. |
| `push.rs` | `PushService`: sends an Expo push to every token a user registered (`db::push_tokens`), off the request, and deletes tokens Expo reports as `DeviceNotRegistered`. `spawn_receipt_check` reads push receipts. See Notifications. |
| `push_triggers.rs` | One `PushService` method per event that pushes: a comment, a like, a friend's post. Each does its lookups and the send on a background task. See Notifications. |
| `rate_limit.rs` | `RateLimiter`, an in-memory sliding window limiter per key. The assistant uses it per user. Unit tested. |
| `assistant/mod.rs`                       | `AssistantService` (the model plus the per-user request limit), `answer`, and `run_loop` with its `LoopState`: the in-app assistant's tool loop, which stops at a phone tool and picks up again from a `resume`. Unit tested with a scripted model. |
| `assistant/builder.rs` | `fits_simple` and `builder_for`: which query builder on the phone can hold a query, the simple one when it can and the advanced one otherwise. Tested against `assistant/builder_fixtures.json`, which the phone's `QueryImport.test.ts` reads too, so both agree. |
| `assistant/card_edit.rs` | `edit_card`: adds and removes songs on the latest card (or this answer's) instead of replacing it, from ids tools returned. Run by the loop. Unit tested. |
| `assistant/find_guard.rs` | Memory first, then browsing to fill: three searches an answer at most (`find_songs` and `browse_apple_music` together). A `find_songs` retry keeps only found songs, names corrected from `apple_music_has`, and failed lookups; names that missed and new guesses are left out, and a retry with nothing to search is refused. Caps a card made only of searched songs at 25 however it was built (`cap_card`, run on `edit_card`), and adds the reason to a reply whose card of searched songs is short of what the user asked for. A reply the model left empty gets a line from the loop (`empty_reply`). Reads it all from the answer's own calls and outputs. Unit tested. |
| `assistant/writes.rs` | The write tools (`apply_tag`, `remove_tag`, `create_tag`, `update_tag`, `save_query`, `rename_saved_query`, `undo_action`): their schemas, `Writer::preview` (the confirm card) and `Writer::execute` (the change and its activity log row), both from one `plan`, and `undo`. Unit tested. |
| `assistant/playlist_writes.rs` | The playlist write tools: `edit_shared_playlist` (add, remove, or move songs in a shared playlist the user edits) and `update_shared_playlist` (rename or redescribe one they own), their plans, confirm cards, logged changes, and undos with conflict checks, each published to the playlist's members. Also `record_apple_music`, which logs the phone's Apple Music playlist adds as not undoable. Unit tested. |
| `assistant/phone_tools.rs`               | The tools only the phone runs (`now_playing`, `play`, `playback`, `queue_songs`, `set_shuffle`, `set_repeat`, `search_apple_music`, `apple_music_playlists`, `apple_music_playlist_songs`, `apple_music_library`, `favorite_song`, `favorite_collection`, `create_apple_music_playlist`, `add_to_apple_music_playlist`, `open_screen`): their schemas and labels, `songs: "card"` swapped for the card's ids, and a `card` in the phone's output taken out for the answer. The phone side is `client-app/src/features/assistant/phone-tools.ts`. Unit tested. |
| `assistant/model.rs`                     | The `AssistantModel` trait and `OpenAiAssistantModel` on the Responses API with function calling. Unit tested. |
| `assistant/tools.rs`                     | The read-only tools (`list_tags`, `run_query`, `get_song_metadata`, `top_items`, `listening_summary`, `list_saved_queries`, `get_saved_query_songs`, `get_song_tags`, `list_playlists`, `get_playlist_songs`, `find_songs`, `find_artist`, `find_album`, `get_album_songs`), their JSON schemas, and the `ToolRunner` trait. `find_songs` looks up songs the model names itself in the Apple Music catalog, one search each, and keeps only a result whose title and artist match. `run_query` runs with the phone's query builder settings (`DbTools::builder_settings`) unless the model sets a scope, takes `sort`, `group` and `limit` as one `Arrangement`, and puts its query on the card (`CardQuery`) with the builder it fits, so tapping the card loads it into the query builder. Unit tested. |
| `assistant/prompt.rs`                    | Builds the system prompt: fills `prompt.txt`'s `{{name}}` markers with the user's time, their tags, and the activity tag examples. Unit tested. |
| `assistant/prompt.txt`                   | The system prompt's text (rules and the query format with examples), embedded with `include_str!`. Edit the wording here. |
| `tag_values.rs`                          | `canonicalize_tag_value`: validates a tag value string against the tag's `TagType` and returns its canonical stored form (or `CadenzaError::InvalidTagValue`). Unit tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `song_metadata.rs`                       | `SongMetadataService`: song ids to Apple Music catalog metadata, album ids to every song on them, artist ids to genre names, and `search_songs` / `search_artists` / `search_albums` (catalog search), developer token only. Unit tested, plus ignored integration tests.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `metadata_tags.rs`                       | Keeps the copy of song metadata for queries and metadata tags in `metadata_song_tags_applied` filled: stores listed and opened songs, queues opened songs' albums, and the background crawl that walks libraries and crawls queued albums. Unit tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `notification.rs`                        | `push_notification`: writes one unread row on `notifications`. `type` is `friend_req_received`, `friend_req_accepted`, or `comment`. `metadata` is `{}`, or `{"sender_id", "resolution"}` for a friend request. Returns the new `notif_id`. The insert is `db::notification::insert_notification`. `spawn_notification_cleanup` deletes rows older than 30 days, once a day. |
| `saved_queries.rs`                       | Storing a saved query's songs: `store_saved_songs` runs it as saved and replaces them, `saved_songs` reads them (storing them first for an old query), `add_retagged_songs` / `spawn_add_retagged_songs` add retagged songs to the queries they now match when `auto_update_queries` is on. Only queries `db::queries::query_reads_tags` says the change can affect are run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `default_tags.rs`                        | `ensure_default_tags_generated`: generates a song's default tags the first time they are read, claiming the song in `default_tags_generation` first so it happens once. Also `backfill_default_tags` and the background job that runs it, which does the same for songs nothing has read yet.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `social_feed.rs`                         | `SocialFeedService`: calls `POST /embedding` and `POST /posts/similarities`, and runs the feed, likes, comments, interest updates, topic posts, and post deletion on top of `db::social`. The feed pools similar and hot posts, then rescores. Topic posts are one catalog id, most liked first, and a post with no author is left out. Comments on a post are most liked first. Deleting a post or a comment is author-only. Deleting a comment also drops `posts.comments`. Editing a post or comment is author-only. The client's timestamp is compared with `edited_at`, an older one is ignored, and a kept edit stamps `edited_at` with `now()`. A post edit re-embeds the stored text with the same topic-name prefix as create when the post has a `topic_mk_id` and the request sends the names, and keeps the original age on `embedding_w_bday`. `spawn_ml_service` starts the python process. A new post with a topic prefixes the embed text with the song or artist names from the request; stored content is unchanged. Creating a post marks it `viewed` for the author with the next `view_order`. Marking posts viewed gives each id the next number, in request order, replacing one that was already there. Loading a page does not set `view_order`. A user's latest `view_order` is cached for 10 minutes and dropped when another server already stored that number. Unit tested for the like clock, the user-vector cache, the view-order cache, and that prefix. |
| `spotlights.rs` | `spawn_spotlight_tagging`: after `POST /social/spotlights` queues posts it could not tag, generates missing song default tags and reads Apple genres for the artists, both at once, then tags the posts. Runs on its own task, so the request does not wait on it. Failures are logged. |
| `realtime/` | The realtime hub. `EventBus` trait, `InMemoryBus`, `Topic`, `Event` and its `EventKind`, `access::can_subscribe`, and the `Presence` trait with `InMemoryPresence`. Unit tested. |
| `invite_codes.rs` | Code generation (8 chars, no `0 O 1 I L`), `RedeemLimiter` (10 a minute per user), and `accept_invite`, which redeems and joins. Unit tested. |
| `live_sessions.rs` | The session role table `allowed`, and `project`, the pure playback projection. Unit tested. |

## Listening analytics

`analytics/` is definitions only. No SQL runs here and it touches no connection; `db::events` and
`db::analytics` are what execute against the database. That split is the point: the event types
and the metric list can change without touching a query, and a query can change without touching
them.

Adding a metric is one entry in `Metric::ALL`. Both `/analytics/summary` and `/analytics/trends`
read that list, so neither needs a code change to pick it up. The `aggregate` string is
interpolated into SQL rather than bound, so it has to stay a literal written in that file, and it
has to come back as `bigint` (postgres sums a bigint into numeric, so a `sum` needs `::bigint`). A
unit test checks no aggregate contains a statement break.

Adding a dimension is one entry in `Dimension::ALL`. `db::analytics::get_top_entities` serves every
ranking from one query, so a new dimension needs no handler. Tags are deliberately not a
dimension: they group through a join to `user_tags_applied` rather than a payload key, so they
keep their own query, the same split replays already have.

Adding an event type is one variant in `EventType`. The database stores `event_type` as plain text
and constrains nothing, so this is a deploy and not a schema change, which is the whole reason it
is not a postgres enum.

`sanitize_timezone` falls back to UTC rather than erroring on an unrecognized zone. Postgres
raises on an unknown zone name, which would turn one misconfigured client into a 500; losing the
right bucket is better than losing the event.

## How it works

The generation stage is behind a trait so the provider can be swapped without touching any
caller:

```rust
#[async_trait]
pub trait TagGenerator: Send + Sync {
    async fn generate_tags(&self, song_descs: &[String], requested_tag_count: usize)
        -> Result<Vec<Vec<TagSpecs>>, TagGenerationError>;
}
```

`TagGenerationError` has two variants. `RateLimited { retry_after: Option<Duration> }` is the
provider turning the request away, with whatever its headers said about the wait.
`Other(String)` is everything else, as free text. It converts `From<String>` and `From<&str>`,
so a generator can still write `Err("...".into())`, and `From<TagGenerationError>` turns it into
a `CadenzaError`: `RateLimited` becomes `CadenzaError::TagGenerationRateLimited` (429) carrying
the same `retry_after`, `Other` becomes `CadenzaError::TagGenerationErr` (500).

Rate limiting is its own variant rather than more free text because a caller acts on it. The
default tag backfill job stands down for five minutes when it sees one, which it cannot do off a
string.

`TagGenerationService` is a newtype over `Arc<Box<dyn TagGenerator>>`, so it is `Clone` and lives
in `AppState`. It does two things on top of the trait: clamps `requested_tag_count` to
`DEFAULT_REQUESTED_TAG_COUNT` (7) when `None` and `MAX_REQUESTED_TAG_COUNT` (21) as a ceiling,
and converts the generator's error into a `CadenzaError`.

Input is a list of song descriptions, output is a list of tag lists in the same order. It is
batch-shaped even though the only caller today (`GET /tags/suggest`) passes exactly one song and
takes `result[0]`.

`OpenAiTagGenerator` posts to the OpenAI Responses API (`gpt-6-luna` with reasoning effort
`none` and a 60-second HTTP timeout) with a
schema-constrained system prompt, then parses a
`{"tags": [{"song": "...", "tags": [{"name": "...", "color": "#rrggbb"}]}]}` payload. Each entry
echoes its song's description back, which is how tags are matched to songs rather than by
position. It short circuits on an empty input list or a zero tag count, rejects combined
descriptions over `MAX_COMBINED_SONG_DESC_LENGTH` (2000 bytes), truncates any over-long tag list
from the model, keeping the most relevant tags first as requested by the prompt, and runs every
tag through `normalize_tag_name` before returning. It ignores the
model's color and randomly chooses an accessible RGB palette color instead. The curated palette is
sorted by hue, followed by brown and gray, and every color has at least 4.5:1 contrast against its
preferred black or white foreground. Repeated names in one response share their first generated
color.

It checks the response status before the body, because a 429 body has no `output` and would
otherwise come back as a parse failure rather than as the rate limit it is. A 429 returns
`TagGenerationError::RateLimited`, with the wait read off the headers by `rate_limit_wait` in `openai.rs`:
`retry-after` in plain seconds when it is there, otherwise the longer of
`x-ratelimit-reset-requests` and `x-ratelimit-reset-tokens`, since both buckets have to refill
before the next call works. Those two are written in OpenAI's own `1s` / `88ms` / `1h2m3s`
format, which `parse_reset_duration` reads. Headers that say nothing readable still give a
`RateLimited` with no wait; the caller decides how long to stand down.

`SongMetadataService::get_songs_metadata` takes a slice of song ids. It hits
`GET /v1/catalog/{storefront}/songs?ids=...&include=albums`, which authenticates with the
developer token alone: no Apple Music account, no `Music-User-Token`. `SongMetadata` carries
title, artist, album name and id, duration, artwork url, genres, release date, ISRC, and content
rating, plus a `description()` helper that formats `"<title> by <artist>"`, the shape
`TagGenerator::generate_tags` takes. `include=albums` is only there to get the album id.

`get_albums_tracks` takes up to 100 album ids, Apple's cap, and returns every song on each one
from `GET /v1/catalog/{storefront}/albums?ids=...`. Apple puts the first 300 tracks inline and
the rest behind a `next` path, which it follows. Music videos are left out. A 429 from either
call is `CadenzaError::SongMetadataRateLimited`.

A 429 also starts one pause that every clone of the service shares (`RateLimitPause`). Apple counts
requests against the developer token that this server and every phone share, so while the pause
runs every lookup, a request handler's or a background job's, returns `SongMetadataRateLimited` at
once without asking Apple. It lasts 60 seconds the first time and doubles while Apple keeps
refusing, up to 5 minutes, or Apple's `Retry-After` in seconds when that is longer. The first
request that goes through afterward sets it back to 60 seconds. The metadata crawl and the default
tag backfill still stand down for longer on their own after a rate limit.

Every caller that needs a title still asks Apple fresh. The only copy kept is the one below,
which queries (to filter, to find songs beyond the user's own, and to sort) and a song's Metadata
Tags read and nothing else does.

It returns a `HashMap<String, SongMetadata>` keyed by the id each song was found under, never
a positional list, so an id Apple knows nothing about is simply absent rather than shifting
every later id onto the wrong song. The caller looks each id up and decides what a miss means.

It is one request, so it **panics** on more than 300 ids, which is Apple's cap on the `ids`
filter. Chunking the input is the caller's job.

`ensure_default_tags_generated` is the one place that composes the two services with the db. It
takes a slice of song ids and does nothing for the ones that already have a
`default_tags_generation` row, which is the common case and costs one indexed read. For the rest
it first charges `payer`, the user the read is for, one tag request against the admission quota
(`None` for the backfill and spotlights), then reads titles through `SongMetadataService` and
formats them with `SongMetadata::description()`.

Then it claims every one of those songs with `db::tags::start_default_tag_generation`, which
writes an `in_flight` row, and only then calls the generator. Anything else reading the same song
while the call runs sees the row and skips it, so a second reader does not pay OpenAI for
generation that is already happening.

The claim is settled after the attempt, in `generate_and_store_default_tags`, which is split out
so the generator call and `db::tags::set_default_tags_on_songs` settle the same way. Both
succeeded means `finish_default_tag_generation` moves the rows to `done`. Either failed means
`clear_default_tag_generation` deletes them, so the next read retries rather than leaving the
song permanently tagless behind an `in_flight` row. A failure to clear is logged, not returned,
so the caller still sees what actually broke.

The Apple Music read happens before the claim, so a metadata failure writes no rows at all and
is simply retried. A song Apple Music has no catalog entry for is claimed and marked `done` with
no tags, because it has no title to generate from and leaving it unclaimed would call Apple again
on every later read. When no song in the batch is describable there is no generator call, and the
rows go straight to `done`.

## Metadata tags

`metadata_tags.rs` keeps `metadata_song_tags_applied` filled so queries can filter on a song's
title, artist, album, genre, release date, duration, and explicit rating (see the query compiler
in [../db/README.md](../db/README.md)), and so a song's Metadata Tags on the now-playing Tags page
show exactly what those queries match on (`get_song_metadata_for_display`, behind
`GET /songs/metadata-tags`, which stores a song with no row before reading it). Apple Music still
owns the metadata, so a stale or missing row only makes a query miss a song, a pill lag behind
Apple, or a sorted list's row show an old title.

How much is stored depends on what happened to the song:

| what happened                                                         | stored                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| shown in any song list, or read by the tag editor                     | the song (`spawn_store_song_metadata`, from both default tag reads, on its own task so the read does not wait)                                                                                                                                                  |
| opened in the player                                                  | the song, and its album is queued (`record_song_opened`, from `POST /songs/metadata/opened`)                                                                                                                                                                    |
| in someone's library                                                  | the song, and its album is queued (the crawl's library walk)                                                                                                                                                                                                    |
| on a queued album                                                     | every song on the album (the crawl)                                                                                                                                                                                                                             |
| added to someone's library                                            | the song, on its own task (`PATCH /songs`)                                                                                                                                                                                                                      |
| in a list being sorted or grouped                                     | every song in it with no row (`store_metadata_before_sorting`, from `POST /queries/results` with a sort or group, which stores all the user's own songs, and `POST /queries/arrange`), waited for when one Apple request covers them, on its own task otherwise |
| returned by a sorted or grouped query, stored before artwork was kept | the song again, for its artwork, on its own task (`song_rows_for_list`)                                                                                                                                                                                         |
| in a sorted list, with no catalog entry                               | what the phone's library says about it, as a `source` 'library' row (`POST /songs/metadata/library`, `db::metadata_tags::store_library_song_metadata`)                                                                                                          |

A sorted list reads every song's row, so the request stores the songs with no row first, so they
sort by their values rather than last. It only waits when that is one Apple request (300 songs),
which is quick; a large library sorted for the first time stores the rest on its own task and
sorts now, and those songs come back in `missing_metadata` this once. Most songs are stored well
before that, when the library syncs and by the crawl. A failure (Apple down, or a rate limit) is
logged and the list sorts anyway; the next sorted read tries again.

A sorted or grouped query also sends each song's row, title, artist, album, length and artwork,
so the phone draws the list from these rows instead of asking Apple for every song
(`song_rows_for_list`). A catalog row stored before `artwork_url` existed is asked of Apple again
on its own task, and marked as having none when Apple sends none back, so it is asked once. Apple's catalog cannot describe a
song with only a library id, or one it never matched, so the phone sends what MusicKit knows about
those, and only those ever get a library row.

`ensure_default_tags_generated` also stores what it read from Apple while it has it, so a new
song is not read twice. That store is logged on failure, never returned, because default tags do
not depend on it.

Albums are the unit of crawling, queued in `metadata_albums`. An album is crawled once and marked
`done`, and only goes back in the queue when one of its songs is opened and has no row, which
means the album changed since it was crawled. Artists are never crawled: a full discography costs
far more rows than the free database tier can hold.

The crawl (`spawn_metadata_crawl`) is behind `METADATA_CRAWL_ENABLED`, a constant in
`metadata_tags.rs` that is `true`. A pass crawls up to `METADATA_CRAWL_ALBUM_BATCH_SIZE` queued
albums in one Apple request. A pass runs at startup, every `METADATA_CRAWL_INTERVAL_SECS`, and
whenever `MetadataCrawler::wake` is called, which `record_song_opened` does after queueing an
album, so an opened song's album is stored within seconds. After a pass that did anything the
crawl goes again a second later, until the queue is empty.

The library walk stores up to `METADATA_CRAWL_LIBRARY_BATCH_SIZE` library songs with no row,
newest additions first, and queues their albums. It runs only on the first pass after an
interval tick, never on a wake or a draining pass, because its query scans `user_songs` and a
wake comes with every song opened. So a large library backfills a batch a minute rather than
all at once. A walk that fails is logged and the pass crawls albums anyway, so library songs
Apple keeps refusing cannot hold up the albums of opened songs; only a rate limit skips them.

The crawl can hand `store_song_metadata` the same song twice, when it is on two albums in one
pass, like a standard and a deluxe edition. That function keeps one copy of each song, since
postgres refuses an insert that would update the same row twice.

A claim counts an attempt. A failed album goes back to `pending` until its fifth try and is then
marked `failed` for good. A rate limit hands every claimed album back without counting the
attempt and stands the crawl down for 300 seconds.

Recovering from the server or the database going down:

- The queue is rows in `metadata_albums`, so nothing queued is lost when the server stops.
- An album is only `in_flight` while a pass is running. Before the first pass, and before any
  pass after a failure, a panic, or a rate limit, the crawl hands every `in_flight` album back
  to `pending`. That covers a server killed mid pass and a pass whose own release failed
  because the database was down. A handback that fails is retried before the next pass.
- Each pass runs on its own task, so a panic ends that pass and not the crawl.
- A failed pass waits 10 seconds before the crawl tries again, so an outage is not retried in a
  tight loop.
- Songs being stored for a list or an open are not queued anywhere. If the server stops first,
  they are stored the next time they are listed or opened.

It is called by the default tag read handlers in `src/routes/songs.rs` and by the backfill job
below, not by any write. Nothing generates default tags when a song is added to a library.

`spawn_default_tag_backfill` runs one pass on a `tokio` task every
`DEFAULT_TAG_BACKFILL_INTERVAL_SECS`, for as long as the server lives, so a song can have its
default tags before anyone reads it rather than paying for generation inside that first read. A
pass takes the newest songs with no `default_tags_generation` row, through
`db::user_songs::get_recent_songs_without_generated_default_tags`, and hands them straight to
`ensure_default_tags_generated`.

It asks `default_tags_generation` rather than `default_tags_applied` for the same reason the read
path does. A song Apple Music has no catalog entry for ends up with no applied tags but is still
marked `done`, so selecting on applied rows would hand the same unsatisfiable songs back every
pass and never reach the ones that need generating. Any row counts, `in_flight` included, so a
pass skips songs a live read is generating for right now.

A pass that comes back `CadenzaError::TagGenerationRateLimited` stops there and the job waits
`RATE_LIMIT_BACKOFF` (300 seconds) before the next one, through `Interval::reset_after`, so the
wait is exactly five minutes however short `DEFAULT_TAG_BACKFILL_INTERVAL_SECS` is. Nothing is
lost by stopping: `ensure_default_tags_generated` already dropped the claim on every song the
pass took, so the next pass picks the same songs up. Any other error is logged and the job
carries on at its usual interval.

`BackfillConfig::from_env` reads the three `DEFAULT_TAG_BACKFILL_*` vars and returns `None` when
the job is off, which is what it is unless `DEFAULT_TAG_BACKFILL_ENABLED` is `true`. `main.rs`
logs which way it went and only spawns the task when it got a config. Ticks are delayed rather
than burst, so a pass that outruns its interval is followed by a full interval of quiet instead
of another pass immediately.

`canonicalize_tag_value` validates a tag value against the tag's `TagType` and returns the
canonical string to store. `None` and blank strings are always accepted (an attribute tag can be
applied with no value yet) and become `None`. `Basic` tags reject any non-blank value. `Text` is
trimmed and stored as-is. `Number` parses as `f64`, rejects non-finite values (`NaN`, `inf`), and
stores `to_string()`. `Datetime` requires strict RFC 3339 and is normalized to UTC. `Date` requires a
`YYYY-MM-DD` calendar day, with no time or zone, and is stored as that. `Checkbox`
accepts `"true"`/`"false"` case-insensitively and stores lowercase. Anything else returns
`CadenzaError::InvalidTagValue` (422).

## Connects to

- Constructed in `src/main.rs` as `TagGenerationService::new(OpenAiTagGenerator::new())` and
  stored in `AppState`.
- Consumed by `src/routes/tags.rs::suggest_tags_handler`.
- `normalize_tag_name` is called from the OpenAI generator and from `src/db/tags.rs` (duplicate
  name checks on create and rename). Note that it is **not** applied to user-created tag names
  coming through `POST /tags` before store; those stay as written and are compared normalized.
- `MAX_TAG_LENGTH` is 50 **bytes**, not characters, and the cut lands on a character boundary at or
  below it, so a name of multi-byte characters comes back shorter than 50 bytes rather than cut in
  the middle of one. It used to slice by byte index, which panicked on a name whose character
  straddled byte 50.
- Lowercasing happens after the cut, and a few characters get longer when lowercased, so a
  normalized name can come back a byte or two over `MAX_TAG_LENGTH`. Nothing stores tag names in a
  bounded column, so this is harmless.
- `canonicalize_tag_value` is called from `src/db/tags.rs::apply_user_tag` and
  `set_user_tag_value`, which both look up the tag's type through `get_owned_tag` first.
- `SongMetadataService` is built in `src/main.rs` and lives in `AppState`. Its callers are
  `default_tags::ensure_default_tags_generated` and `metadata_tags`.
- `metadata_tags` is called by `src/routes/songs.rs`: both default tag reads spawn
  `spawn_store_song_metadata` after they finish, and `POST /songs/metadata/opened` runs
  `record_song_opened`. It reads and writes the tables through `db::metadata_tags`, and its crawl
  is spawned from `src/main.rs` when `MetadataCrawlConfig::from_env` says it is on.
- `ensure_default_tags_generated` is called by `src/routes/songs.rs::get_default_tags_on_song_handler`,
  `get_default_tags_on_songs_handler`, and `backfill_default_tags`. It owns the whole
  `default_tags_generation` lifecycle through `db::tags`: `start_`, `finish_`, and
  `clear_default_tag_generation`. Nothing else writes that table.
- The backfill job is spawned from `src/main.rs`, which is also where `BackfillConfig::from_env`
  decides whether it runs at all.
- `SocialFeedService` is built in `src/main.rs` from `SOCIAL_FEED_URL` and lives in `AppState`.
  `main.rs` also calls `spawn_ml_service` and holds the child until the server exits. Its only
  caller is `src/routes/social.rs`. Database work is `db::social`.
- `push_notification` writes through `db::notification::insert_notification`.
  `db::social` calls it for a comment on someone else's post, a new friend
  request, and an accepted friend request. It takes a connection or a transaction.
- The notification cleanup is spawned from `src/main.rs` and deletes through
  `db::notification::delete_notifications_before`.

### The social feed model client

`social_feed.rs` calls the python process (`backend-api/ml-service/`) when a post or an
interest needs a vector, and when the feed rescores a page. The python process has no auth
and no database. The user id stays in the Rust handlers, from the verified JWT.

`POST /embedding` takes a post's text and/or interest names. `POST /posts/similarities`
takes the user vector (the normalized weighted sum of the user's stored
interest embeddings, computed here) plus each candidate post's stored
embedding, and returns a cosine similarity per post. That vector is cached in
memory per user for 10 minutes. A model that cannot be reached is
`CadenzaError::SocialFeedErr` (502).

## Notifications

`push_notification` is what other backend code calls to show a user a notification.
Pass the database connection, or a transaction when the notice has to land with
the change that caused it. `NewNotification` is the recipient, the two lines
(`title`, then `content`), a `NotificationType` (`FriendReqReceived`,
`FriendReqAccepted`, or `Comment`), and `metadata`.

`db::social` calls it in the same transaction as the change. A comment on
someone else's post is `comment`. The title is `<username> commented on your
post`, the content is the comment, and metadata is `{"post_id"}`. A new friend
request is `friend_req_received`, content "sent you a friend request". Accepting
one, including by sending a request back to someone who already asked, is
`friend_req_accepted`, content "accepted your friend request". Both friend
requests store `{"sender_id", "resolution": null}`. Their title is the other
person's username, or `unknown` when they have no profile. A comment on your
own post, and a friend request that was already pending, send nothing.
Accepting or ignoring the request sets `metadata.resolution` to `accepted` or
`ignored` on the `friend_req_received` row.

A kept call inserts one unread row and returns its `notif_id`. `created_at` is
the database clock. The row waits until the app next reads the list.

Phone pushes are separate, in `push.rs` and `push_triggers.rs`. A route calls
`notify_session_chat` after saving chat messages, sending a preview to current
session members except the sender. Payloads include `session_id` and `message_id`.
A route calls
one `PushService::notify_*` method after its write, and the method looks up
names and recipients and sends on a background task, so the request does not
wait on Expo. `send_to_users` sends one message to every token those users
have, in one batch.

| event | sent to | title | body | data `type` |
| --- | --- | --- | --- | --- |
| comment | the post's author, also on their own post for now (testing) | `<username> commented on your post` | the comment | `comment`, with `post_id` |
| like | the post's author, not for their own like | `<username> liked your post` | the post's first 100 characters | `post_like`, with `post_id` |
| new post | every completed friend of the author | `new post from <username>` | the post's first 100 characters | `friend_post`, with `post_id` |

A like pushes only when the like row is new, and `first_in` keeps a like,
unlike, like inside an hour from pushing twice.

A send ticket that says `DeviceNotRegistered` deletes its token at once. Every
other token's receipt waits in memory, and `spawn_receipt_check` reads receipts
at least 15 minutes old every 5 minutes, deleting tokens whose receipt says
`DeviceNotRegistered`. A receipt Expo has not written yet is retried for a day.
The queue and the like memory are lost on restart, and the queue is capped at
10,000, so a dead token can outlive one push, but the next push to it catches
it.

`spawn_notification_cleanup` runs for the life of the server, spawned from
`main.rs`. The first pass runs at startup, then once a day. It deletes every
row with `created_at` more than 30 days before this process's clock, through
`db::notification::delete_notifications_before`. A pass that fails is logged
and the next day tries again. A pass that deletes nothing logs nothing. Ticks
are delayed, so a slow pass is followed by a full day of quiet.

## Assistant

`POST /assistant/messages` answers the last message of a conversation the phone sends in full.
`assistant::answer` reads the user's tags and Hide explicit setting, builds the prompt, and runs
`run_loop`: send the conversation and the tool schemas, run every tool call the model asks for,
append each call and its output, and repeat until the model answers with text. It stops after
`MAX_STEPS` (8) model calls with a short apology.

- Writes wait for the user. A write tool's call stops the loop with a `pending_action` and its
  preview (`ToolRunner::preview_write`). The confirmed resume runs it first
  (`run_confirmed_change`, `ToolRunner::execute_write`) and hands the model the result in place
  of the phone's `{confirmed}`; a no tells the model nothing changed. Both work the change out
  again from the model's arguments with `Writer::plan`, so what runs is what the card said, and
  ids in them (tags, songs, saved queries, actions) must be sourced like a phone tool's.
- Every change writes one `assistant_actions` row (`db::assistant_actions`) with exactly what
  it did: the songs that got a tag (not the ones that had it), the values it overwrote or
  removed, old names. Tag writes and their row commit in one transaction. `undo` reverses only
  that, row by row where the row still looks the way the change left it, and reports what it
  skipped. A tag made by the change is deleted on undo only while no song has it.
- Shared playlist changes log the songs added, the songs removed with their old positions and
  who added them, or the move's from and to. Undo takes out only the added songs still there,
  puts back only the removed songs still missing, and moves a song back only if it is still
  where the move left it; a rename goes back only while nobody renamed it since. It needs the
  user to still be able to make the change, and publishes the new version like the app's edits.
- Apple Music playlist adds run on the phone, which can only add, so `run_confirmed_change` logs
  a successful one as not undoable (`ToolRunner::record_phone_change`).
- Not offered, and the prompt says so when asked: deleting tags, saved queries, or playlists,
  leaving a shared playlist, removing or reordering Apple Music playlist songs,
  settings and privacy, the profile, social actions, members and invites, live sessions,
  activity and suggested tags, rerunning a saved query.
- Every server tool only reads and runs as the JWT's user. The model never supplies a user id.
- A phone tool (`phone_tools.rs`) stops the loop. The response is a `client_tool_call` with a
  `Continuation`: this answer's calls and outputs so far, its steps and card, and how many model
  calls it has used. The phone runs the tool and posts the same conversation with
  `resume: {continuation, output}`, and `run_loop` carries on from there, so the server still
  keeps nothing between requests. `validate_resume` refuses a continuation that is not the
  server's shape (only tool calls and outputs, ending with the call it answers, within the step
  budget), so the phone cannot slip a message with another role in. The request is
  `parallel_tool_calls: false`; a second call in the same turn as a phone tool is answered with
  an error so the model asks again.
- No id from memory reaches the phone. Before a phone tool runs, every id it names
  (`phone_tools::ids_named`: a screen's id, an album, artist, or playlist id, song ids) must be
  one this answer's tool outputs returned, a card's, or one of the user's tag ids from the
  prompt (`LoopState::sourced_ids`). An album or artist id must also have come under an
  `album_id` / `artist_id` field (`phone_tools::typed_ids_named`), so a song id passed as an
  album is caught. `play` and `queue_songs` keep one thing to play (`keep_one_source`): empty
  ids are dropped and `songs` wins over the rest. Any other id is answered with an error that sends the
  model to look it up (`find_album`, `find_artist`, `apple_music_playlists`, ...), so a page
  is never opened on a remembered or made-up id. The phone checks too: an artist, an album
  (and that it has songs), and an Apple Music playlist are confirmed with Apple before
  opening.
- `songs: "card"` on `play`, `queue_songs`, and the Apple Music playlist tools becomes the ids on
  this answer's card, or else the last card shown, so the model does not have to copy 250 ids. A
  `card` in a phone tool's output (search, an Apple Music playlist) becomes the answer's card
  and is taken out of what the model reads.
- The model sees up to 250 songs (`MAX_SONGS_TO_MODEL`), as many as a card holds: in a tool's
  output, and in the developer note about the latest card in the conversation. Older cards are
  noted with their first 25, to keep long chats small.
- `edit_card` (`card_edit.rs`) changes a card rather than replacing it: it starts from the
  latest card shown (or this answer's), takes ids off, and adds ids any tool returned in this
  answer, at the end or a position. The loop runs it itself, since it needs the cards and
  `sourced_ids`; an added id from nowhere is left out and reported. The result has no `query`,
  so it opens as a song list, not in the query builder. Unit tested, and in the loop tests.
- `find_songs` is for lists no query can express ("iconic video game songs", "songs like
  Redbone"): the model names the songs, and each is a `SongMetadataService::search_songs` call,
  four at a time, retrying once after a rate limit. A result counts only when its title
  (brackets and " - Remastered" suffixes aside, or a whole-word prefix) and artist both match,
  so a song Apple lacks comes back in `not_found` rather than as a lookalike, with
  `apple_music_has` (Apple's results under that title) so the model can correct an artist
  credit and retry once. With no title and artist match, it also searches the title alone,
  and takes a result with exactly that title (at least 8 characters, and not a remix, piano,
  lofi, or other novelty version) whoever Apple credits, flagged `you_named_artist`: often the
  only version Apple has, as with Nintendo's music. These extra searches are Apple calls on the
  developer token, not model calls. With `from` (the game, film, show, or artist every song
  comes from), a title-only match must name it in its album or artist, so an unrelated song
  that shares a title stays off the card. A failed search is `lookup_failed`, not
  `not_found`. With
  `count` (how many the user asked for) the model names about two and a half times as many (up to 64), best first;
  the search stops once it has `count` usable songs and keeps the first `count`, and
  `short_by` says how many it could not find. `count` is what the user asked for, even past
  25; a card keeps at most 25, and `outcome` (`all`, `card_limit`, `short`) tells the reply to
  say either that 25 is the most one list holds or that it is the most Apple Music had. The
  output carries that sentence as `tell_the_user`, and `find_guard::explain_shortfall` adds it
  to the reply when the model left it out (`find_guard`).
- `browse_apple_music` fills a `find_songs` card that came up short: up to 4 catalog searches
  (25 results each, run at once), novelty versions and, under Hide explicit, explicit songs
  left out, the same recording deduped, songs from `from` listed first, at most 60. It makes
  no card: the model picks what fits and shows it with `edit_card` (`from: "empty"`, the
  found songs first). Logged as `[assistant] browse_apple_music "<term>"`.
- Titles of song lists the model picked (`find_songs`, `edit_card`) leave out a song count
  (`song_list_title`): "100 Pokémon Songs" is "Pokémon Songs". Years and decades stay, and
  album titles keep their real names. The card note states exactly how many songs the
  card holds, so the reply's count matches it. Every lookup is
  logged as `[assistant] find_songs "<term>"` with what it matched or what Apple returned. The found songs' metadata is stored in the background
  (`spawn_store_song_metadata`) so follow-up questions and queries know them.
- The card shows its songs, so a reply should not list them again. A tool output that makes a
  card carries `shown_as_card`, a note saying so next to the songs. As a backstop,
  `strip_card_listing` takes out of the reply any sentence naming three or more of them, and
  any lines (two or more) that only name songs this answer's tools returned, like `1. "Megalovania" by Toby Fox`; a line that says more about a song
  stays, and a lead-in left ending in a colon gets a period.
- The two Apple Music library writes are confirmed by the user on the phone, which Cadenza
  cannot undo; the backend does not know the difference. The prompt lists what the assistant
  cannot do (tags, account, settings, social, live sessions, single queue edits) and has it say
  so plainly.
- A tool never fails the request. Bad JSON, a query the compiler rejects, or a failed read comes
  back to the model as `{"error": ...}` so it can fix the call.
- `run_query` searches every song Cadenza knows (`QuerySongs::Everything`), the user's own first,
  unless the model passes `scope: "mine"` (library and tagged songs only). The prompt tells it to
  use `mine` only when the user asks for their own songs. The app's "Show songs only in library
  or tagged" setting lives on the phone and does not reach the assistant. Each song comes back
  with a `yours` flag and the result counts `yours` and `elsewhere`; only the songs from
  elsewhere are capped (at 1,000). The song card gets the first 100 ids.
- The prompt lists the activity tags (`db::activity_tags::get_activity_tags`) with their ids
  and what each holds, so "everything in my library" (In My Library is true), "my most played"
  (My Plays), and "never played" (First Played is empty) can be queried. A query needs at least
  one filter, so "all my songs" has to go through In My Library.
- The prompt receives the phone's current timestamp and time zone. It uses these to turn
  rolling windows into Last Played filters with an RFC 3339 cutoff.
- `run_query` returns `card_shows`, how many the song card lists, and the prompt has the model
  say when `total` is more than that, or "at least" when `capped`.
- `run_query` takes an optional `sort`, a `QuerySort` (a metadata key or a tag, activity tags
  included, and a direction), run through the same arrangement code as the app's sort button.
  The prompt maps "newest first", "most played", "recently played" and the like onto it. Sorted,
  every song counts toward the 1,000 cap, and songs with no stored metadata sort last: unlike
  `POST /queries/results`, the tool does not store missing metadata before sorting.
- `run_query` takes an optional `limit` (1 to 100) for "10 songs" or "my top 5": the first
  `limit` songs in order, after any sort, are the answer. The card holds exactly those (its
  `total` is their count, so it shows no "more"), and the tool still reports `total` matched so
  the model can say "10 of 84".
- Every tool call is printed as `[assistant] <tool> <arguments> -> <output>`, each cut to 300
  characters, so a wrong answer can be traced to what the model asked for.
- The tags in the prompt are JSON, and the prompt says tool output is data, so a song title or
  tag name cannot pass as an instruction.
- The assistant uses `gpt-6-luna` at `low` reasoning effort. Its tool loop carries encrypted
  reasoning alongside tool calls and results while an answer is in progress.
- Only the last 30 messages are sent, each cut to 4000 characters.

## Realtime

`GET /realtime/ws` is push only. Writes stay on HTTP; after commit a handler publishes
`{topic, version, kind, data}` and subscribers refetch over HTTP. Playback events carry
playback state, and chat events the new message. Access is checked at subscription and again before delivery, including
queued events. Revoked access closes the socket so the client reconnects and refetches.

- First frame `auth {token}` within 5 s (the Supabase JWT, never in the URL), answered by
  `ready`. Then `subscribe` / `unsubscribe {topic}`, `ping {id}` for `pong {id,
  server_time_ms}`. Server sends `event` and `lagged {topic}` (fell behind, refetch). The
  socket closes when the token expires or shutdown starts. Socket work and the session
  sweep use the shared shutdown tracker; restart bookkeeping finishes before HTTP opens.
- Limits: 128 sockets per process (including pending authentication), four per user,
  200 subscriptions per socket, 300 incoming frames per minute, 16 KiB frames/messages,
  and 64 queued outgoing events. Slow consumers have five seconds per send. Subscription
  tasks are cancelled on disconnect; a full outgoing queue applies backpressure.
- Topics: `user` (now playing, needs the `now_playing` audience), `live_session` (members),
  `shared_playlist` (members), `inbox` (the user themself). An `inbox` event's kind is
  `notification`, with `data: {type, content, metadata}`, published after the write commits.
  Only a new comment publishes one so far. A `user` event's kind is `now_playing`, `presence` (came
  online or went offline), or `live_session` (started, joined, left, or ended a session).
  A `live_session` event's kind is `session` (refetch), `ended` (from the session sweep with `data: {reason: host_gone | paused}`), or `playback`, which carries
  `data`: the new playback, sent only for a write that moved nothing else (play, pause, seek,
  shuffle off, a repeat change that put no songs back, a host report that kept the song).
  Members apply it without a refetch. `chat` carries `data`: the new chat message, with
  `version` set to its `message_id`, not the session's version, which chat never bumps.
- Presence: a user is online while one of their sockets is open. The client closes its
  socket in the background unless a live session or a shared song plays there, so this is
  "has the app open, or is playing in it". The listening reads only show online users' now
  playing, since an app closed mid song cannot clear its row. `GET /social/friends` reads it.
  A socket that sends nothing for 60 s is dropped (the client pings every 25 s). A user's last
  socket ending sets `host_away_since` on sessions they host, and `host_closed_app` when the phone
  closed it rather than it going quiet, and the same `away_since` / `closed_app` on sessions they
  are in as a member; connecting clears them. That is how a swiped away app ends its session a
  minute later, even though closing it paused the music first, and how a member who swiped it
  away leaves theirs.
- `InMemoryBus` and `InMemoryPresence` work for one backend instance. A second instance
  needs a `PgNotifyBus` and a shared presence store behind the same `EventBus` and
  `Presence` traits. The deployment supports one backend instance.

## Gotchas

- `OpenAiTagGenerator::new()` optionally loads `.env`, then requires `OPENAI_API_KEY`.
  A missing key panics during startup. Containers can supply the key directly in
  the environment without creating a `.env` file.
- `MAX_COMBINED_SONG_DESC_LENGTH` is 2000 bytes across the whole batch, not per song.
  `TagGenerationService::generate_tags` splits the batch into as many generator calls as it
  takes to stay under it, and truncates any single description longer than that on its own.
- `SocialFeedService::new()` does not panic on a missing `SOCIAL_FEED_URL`, unlike the other
  services. It falls back to `http://localhost:3001`. The python process is started from
  `main.rs` and loads the model after spawn, so embedding or similarity can 502 until the
  port is open. `spawn_ml_service` panics if `ml-service/.venv` is missing. Each child line
  is copied onto this process's stdout or stderr with a `[ml-service]` prefix.
- The embedding service has no auth of its own. If it is reachable from outside, anyone can
  ask it to embed text. Keep `SOCIAL_FEED_URL` on a private address.
- The integration tests in `openai_tag_generator.rs` are `#[ignore]`d because they spend real
  tokens. Comment header says last run Jul 26.
- Only rate limiting is structured. Everything else is `TagGenerationError::Other`, so that
  error detail is still free text with no shape to match on.
- Rate limiting is read off the status code and headers, not the error body, so a provider that
  reports a limit some other way would need its own check. Nothing retries inside the generator;
  the 429 goes straight back to the caller.
- Adding a provider means one new file next to `openai_tag_generator.rs`, an `impl TagGenerator`,
  and a one-line change in `main.rs`. Nothing else should need to know.
- `TagType::Text` has no length cap, unlike tag names (`normalize_tag_name` truncates to 50
  bytes). A client can store an arbitrarily long string as a text attribute value.
- `SongMetadataService` is catalog only. A library-only song id has no catalog entry and is
  absent from the map, indistinguishable from a bad id. `metadata_tags` stores those with
  `found` false, so they are never asked about again, even if Apple later adds them.
- The crawl's in-flight handback at startup assumes one server runs the crawl. A second server
  starting up hands back the first one's live claims, which costs a duplicate crawl of those
  albums and nothing worse.
- The storefront comes from `APPLE_MUSIC_STOREFRONT` and defaults to `us`. The backend has no
  user token, so it cannot ask Apple for the user's real storefront (`/v1/me/storefront` needs
  one). A song not released in the configured storefront is absent from the map.
- `SongMetadataService::new()` `expect`s `APPLE_MUSIC_DEVELOPER_TOKEN`, and `main.rs` constructs
  it at startup, so a missing token panics the server on boot the same way `OPENAI_API_KEY` does.
- The developer token is a JWT that Apple caps at 6 months. It is read from the environment
  already signed; nothing here mints or refreshes it, so an expired token shows up as a 401
  inside `SongMetadataErr`.
- More than 300 ids panics rather than returning an error. Nothing catches panics in this
  process, so a handler that passes a caller-controlled list straight through would drop the
  connection. `ensure_default_tags_generated` passes its input straight down, and is safe only
  because both callers run `check_batch_size` first, which caps at 200. A new caller has to do
  the same.
- A default tag read is now a write path. The first read of a song makes an Apple Music call and
  an LLM call before it answers, so it is slow, and it fails the whole read if either fails.
- The `in_flight` claim narrows the race but does not close it. It is written after the Apple
  Music read, so two reads that both pass `get_songs_without_generated_default_tags` before
  either claims still both generate. The insert upserts so nothing breaks, but the song costs two
  LLM calls. The backfill job is one more racer here.
- Nothing recovers a stuck `in_flight` row. A crash between the claim and the settle leaves the
  row behind, and because any row is skipped, that song never gets default tags again. There is
  no sweeper and no timeout; clearing the row by hand is the only way out.

---

Touching files in this directory? Update this README in the same change.
See [../../../AGENT_GUIDE.md](../../../AGENT_GUIDE.md).

## Trace boundaries

OpenAI, Apple Music, Expo push, and model spans record dependency outcomes.
Model requests carry W3C context to Python. Assistant tools, analytics, admin,
and live sessions have named operation spans. Detached work links to its
request when present. Periodic jobs trace individual passes and count pass
outcomes. WebSocket delivery is traced per event or resync frame.

## Work lifecycle

The services share `lifecycle::BackgroundTasks` injected by `main.rs`. It tracks
periodic passes and detached default-tag, metadata/artwork, and saved-query updates
even if the requesting client disconnects. On shutdown idle waits stop immediately
and periodic jobs stop starting passes. Accepted requests can still enqueue their
follow-up work; all of it shares the HTTP 120-second deadline. After that deadline
unfinished futures are cancelled. The deployment intentionally runs one backend;
startup claim resets and process-local social state retain that assumption.

Tag generation is limited to 40 seconds for the entire generator batch, including
sequential chunks. Timeout returns `OperationTimeout`; the default-tag service
handles it through its existing failed-attempt cleanup. This does not
bound every database phase of an enrichment attempt. Cross-instance claim
ownership is outside the single-instance deployment scope.

Catalog-backed tag generation includes the song's Apple Music genres and release date when available.

Duration tag values are validated as nonnegative integer milliseconds, at most JavaScript's safe integer limit, and canonicalized as decimal strings.

## Platform administration

`admin.rs` validates dashboard windows, filters and limits, then caches bounded
aggregate responses for 60 seconds. Routes check current role before calling it,
including cache hits. Explicit complete UTC calendar bounds take precedence over
week/month offsets. SQL and immutable scalar snapshots live in `db/admin_metrics.rs`.
See `routes/README.md` for the `/admin` contract.

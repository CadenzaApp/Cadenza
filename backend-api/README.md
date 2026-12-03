# backend-api

Rust HTTP api for Cadenza. Owns tags, tag application, the boolean query engine, and LLM tag
suggestion. axum 0.8 for routing, SeaORM 2.0 over Supabase postgres, auth
by verifying Supabase JWTs against Supabase's JWKS.

It does not store song metadata. A song is just an id string that came from Apple Music. It can
read a song's catalog metadata from Apple Music on demand (`src/services/song_metadata.rs`), but
nothing that comes back is persisted.

## Files

| file | role |
| --- | --- |
| `src/main.rs` | Builds `AppState`, starts the python model process, spawns the background jobs, nests the routers, binds the listener. |
| `src/operation_budget.rs` | HTTP response deadlines and shared async time-limit helper. |
| `src/lifecycle.rs` | Local health probes, tracked background work, and bounded shutdown. |
| `src/metrics.rs` | Private Prometheus listener, bounded operation labels, timings and admission metrics. |
| `src/auth.rs` | `SupabaseClaims` and `new_jwt_decoder()`, which fetches Supabase's JWKS once at startup. |
| `src/err.rs` | `CadenzaError` and its status code / JSON body mapping. |
| `src/routes/` | HTTP handlers. See [src/routes/README.md](src/routes/README.md). |
| `src/db/` | Query layer and generated entities. See [src/db/README.md](src/db/README.md). |
| `src/services/` | Tag generation, normalization, Apple Music song metadata, default tag generation, the social feed model client, in-app notifications, and the listening analytics definitions. See [src/services/README.md](src/services/README.md). |
| `src/test_utils.rs` | Test helpers. Currently just `string_of_length`. |
| `sql/` | The DDL for tables added by hand, so a fresh database can be stood up. Not a migration runner; see Schema changes. |
| `certs/readme.md` | Leftover self-signed cert steps. No longer needed, the server is plain HTTP. |

## Public-access limits

`admission.rs` bounds API work to 64 active requests before JWT verification.
WebSocket upgrades use separate bounded admission and first-message JWT authentication;
see the Realtime section in the services README. Health probes bypass admission. Authenticated users get 600 requests per minute;
tag suggestions, and default-tag reads that actually generate tags for a song, also consume a
paid-request allowance (`charge_tag_request`). A default-tag read of songs already tagged is free.
Fixed windows start with the first request, not midnight. All counters reset on
restart/replacement. The user map expires inactive IDs after 24 hours and caps
at 10,000 entries; it rejects new IDs rather than evicting active quotas.

| Environment setting | Default |
| --- | ---: |
| `API_REQUESTS_PER_USER_MINUTE` | 600 |
| `TAG_REQUESTS_PER_USER_MINUTE` | 30 |
| `TAG_REQUESTS_PER_USER_DAY` | 1000 |
| `TAG_PROVIDER_CALLS_PER_DAY` | 7000 |
| `TAG_PROVIDER_CONCURRENCY` | 2 |

Values must be positive integers no larger than 1,000,000. Change deployment
values in `deploy/release.env.example` and restart through normal release tooling.
The per-user paid allowance counts attempted endpoint requests, even on cache
hits or validation failure. The global allowance counts actual attempted OpenAI
calls, including chunks, failed calls and background jobs. Calls have a 4096
output-token cap. These controls are not a durable dollar budget. Cancellation
can release local HTTP concurrency before a remote provider finishes processing.
Admission failures return 429 (quota) or 503 (capacity). Client error bodies and
request-log reasons omit raw database/upstream messages. Invite paths are redacted.

Interest updates allow at most 100 entries with nonblank names up to 200
characters and finite deltas. Deserialized query trees allow 256 nodes and 16
levels, including saved queries. Existing body, post and song-batch limits remain.
See the ML README for inference admission. Signup remains unchanged; public
exposure still requires account-isolation and Supabase permission review.

## Operational metrics

Set `METRICS_BIND_ADDR=127.0.0.1:9091` to serve Prometheus text at `/metrics`
on a separate listener. It also serves the Python scrape at `/ml-metrics` and
the release trace probe at `POST /telemetry/verify`. The listener is disabled
when unset. Deployment binds it to `0.0.0.0:9091` inside Docker and leaves the
port unpublished.

HTTP counters and histograms use method, route template and status labels.
Unknown paths share `unmatched`; unknown methods share `OTHER`. No IDs, IPs,
query strings, credentials or bodies enter labels. Timings include auth,
admission, queueing and handler work until response headers, not client network
latency or streaming-body completion. Dropped request futures use status
`cancelled` and release the in-flight gauge. Histograms can be aggregated across
instances before calculating p50/p95/p99; do not average instance percentiles.
The duration histogram has a constant `histogram_schema="3"` label so the current
bucket layout is never combined with incompatible historical bucket sets.
Dashboard latency queries select that schema; duration history begins at its
rollout, while HTTP call counts retain their earlier history.

Admission metrics report refusals, provider-call attempts (including background
work/failures), held provider permits, current provider-window usage and effective
limits. Scrapes do not consume or extend quotas. Provider windows start on first
use, expire after 24 hours and reset on process restart. They are not calendar-day
or dollar-spending counters. Operational metrics also count upstream 429s,
Apple Music cooldown activity, job outcomes, and WebSocket delivery outcomes.
The Python scrape reports model queue depth, wait time, refusals, and timeouts.

Portable scrape and dashboard configuration is in
[../deploy/monitoring/](../deploy/monitoring/README.md).

## Request tracing

`telemetry.rs` exports allowlisted OpenTelemetry spans over OTLP/HTTP when
`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` is set (include `/v1/traces`). Deployment
uses the private Tempo listener. `OTEL_TRACES_SAMPLER_ARG` selects a trace ratio
from 0 to 1, default 1. Category metrics always cover all requests, regardless
of sampling or exporter availability. SDK warnings/errors have a private counter.
Business responses and their request logs carry the same trace ID. Sampled
requests can be opened in Grafana.
Health probes are excluded from traces. Incoming public trace context is ignored.

Categories are `compute`, `database`, `openai`, `ml-service`, and `apple-music`.
Compute covers named query compilation/result and feed/vector stages, not all
CPU activity. Database spans include acquisition/preparation; child round-trip
spans exclude pool acquisition but include network, pooler and server time.
No SQL text, bindings, credentials, bodies, prompts or vectors are exported.
The Python child receives W3C context without baggage. Detached work has linked
roots and does not contribute to the requesting operation's category totals.

Category histograms record per-request cumulative span time and covered interval
time, including zero for unused categories. Covered time merges overlaps within
one category; different categories may still overlap. Do not sum category
percentiles or present them as an additive share of HTTP duration. Each category
keeps at most 4096 intervals per request; a truncated trace is marked, and covered
time becomes a lower bound. HTTP timing ends at response headers. WebSocket
delivery timing uses separate spans and counters. Export queues are bounded
and may drop traces under overload. See the monitoring README for retention
and drill-downs.

## How it works

`main.rs` loads `.env`, opens the db connection, builds the JWKS decoder, starts the python
model process, constructs the tag generation service, and packs the request-facing pieces into
`AppState`. It also spawns the background jobs, none of which is in `AppState` because
nothing serving a request talks to them directly. A shared background-task tracker is in
`AppState`. The model child stays alive through request draining and is then reaped.
`AppState` derives `FromRef`, so a handler can extract just the piece it needs:

```rust
State(db): State<DatabaseConnection>
State(tag_gen_service): State<TagGenerationService>
```

Resource routers get nested alongside health routes:

```
/tags       get_tags_router()
/songs      get_songs_router()
/queries    get_queries_router()
/profile    get_profile_router()
/social     get_social_router()
/events     get_events_router()
/analytics  get_analytics_router()
/saved-queries get_saved_queries_router()
/settings   get_settings_router()

/listening  get_listening_router()
/invites    get_invites_router()
/shared-playlists  get_shared_playlists_router()
/live-sessions     get_live_sessions_router()
/realtime   get_realtime_router()    the WebSocket, see services/README.md
/test       returns "server is reachable"
/health/live  returns {"status":"alive"}
/health/ready returns {"status":"ready"} or 503
```

`AppState` also holds `event_bus` (the realtime hub, an `InMemoryBus`, one backend instance
only) and `redeem_limiter` (the per user invite code rate limit).

`/social` is the feed, posts, likes, and interests. It calls the python service
only when it needs a sentence-transformer vector or a similarity score. See
[ml-service/README.md](ml-service/README.md).

Auth is per handler, not middleware. A handler that needs a user adds
`Claims { claims, .. }: Claims<SupabaseClaims>` to its arguments, and `axum-jwt-auth` rejects
the request with a 401 before the body runs. The user id is `claims.user_id`, taken from the
JWT `sub`. Never read a user id off the request.

Three `tokio` tasks run for the life of the process, all spawned from `main.rs` before the
listener binds:

- **default tag backfill**, off unless `DEFAULT_TAG_BACKFILL_ENABLED` is `true`, because every
  pass can spend Apple Music and OpenAI calls.
- **metadata crawl**, behind the `METADATA_CRAWL_ENABLED` constant in
  `src/services/metadata_tags.rs`, which is `true`. Stores Apple Music metadata for library
  songs and for every song on a queued album, so queries can filter on it. Woken straight away
  when a request queues an album, and hands back albums a stopped server left claimed when it
  starts.
- **notification cleanup**, always on. Deletes notifications older than 30 days, once a day,
  starting at startup. The delete walks `notifications_created_at_idx`.
- **session sweep**, always on. Every 30 s ends live sessions that timed out (paused 10
  minutes, the host's app closed while playing, a host alone and quiet) and tells their
  members. At startup it marks every host away, since no socket survives a restart.

They are in `src/services/`. See [src/services/README.md](src/services/README.md).

Errors: every handler returns `Result<_, CadenzaError>`. `CadenzaError` implements
`IntoResponse` and maps each variant to a status plus a JSON body of
`{ "error_type": ..., "message": ... }`. 401 and 422 are the exceptions and come back without
that shape.

## Environment

`backend-api/.env`, gitignored:

| var | required | notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | The Supabase **session-mode** pooler: `postgresql://postgres.PROJECT:PASSWORD@REGION.pooler.supabase.com:5432/postgres`. Panics at startup if missing. Use port 5432, not 6543; see Database connections below. |
| `OPENAI_API_KEY` | yes | Read by `OpenAiTagGenerator::new()` and `OpenAiAssistantModel::new()`, which panic at startup if missing, even if you never call tag suggestion or the assistant. |
| `APPLE_MUSIC_DEVELOPER_TOKEN` | yes | A signed MusicKit developer token, used by `SongMetadataService` to read the song titles default tag generation runs on, and the metadata queries filter on. Read by `SongMetadataService::new()`, which panics at startup if missing. Apple caps the token at 6 months and nothing here refreshes it. |
| `APPLE_MUSIC_STOREFRONT` | no | Two letter storefront for catalog lookups, e.g. `gb`. Defaults to `us`. A song not released in that storefront reads as missing. |
| `METRICS_BIND_ADDR` | no | Separate private metrics listener, e.g. `127.0.0.1:9091`. Disabled when unset. Never publish it to the internet. |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | no | Private OTLP/HTTP URL ending in `/v1/traces`. Export is disabled when unset. |
| `OTEL_TRACES_SAMPLER_ARG` | no | Rust root trace sampling ratio between 0 and 1. Defaults to 1. |
| `BIND_ADDR` | no | Defaults to `127.0.0.1:3000`, which is loopback only. Set `0.0.0.0:3000` to accept connections from a phone or another machine on the LAN. Panics if it does not parse as `host:port`. |
| `DB_MAX_CONNECTIONS` | no | Connections this process may open. Defaults to 5, so three backends fit in the pooler's 15. Zero and unparseable values fall back to the default. |
| `DB_QUEUE_TIMEOUT_SECS` | no | Longest a request waits for a free connection before a 503 `DatabaseBusy`. Defaults to 10. Zero and unparseable values fall back to the default. |
| `DB_STATEMENT_TIMEOUT_SECS` | no | Longest one statement runs, and longest a transaction sits idle, before postgres cancels it. Defaults to 30. |
| `DEFAULT_TAG_BACKFILL_ENABLED` | no | `true` turns on the background job that generates default tags for songs nothing has read yet. Off for any other value, and off when unset, because every pass can spend Apple Music and OpenAI calls. |
| `DEFAULT_TAG_BACKFILL_BATCH_SIZE` | no | Songs one pass covers. Defaults to 50, clamped to 1..=200 so a pass can never reach the 300 id cap `SongMetadataService` panics past. An unparseable value falls back to the default. |
| `DEFAULT_TAG_BACKFILL_INTERVAL_SECS` | no | Seconds between passes. Defaults to 300. Zero and unparseable values fall back to the default, since a zero interval would spin the loop. A pass OpenAI rate limited waits a fixed 300 seconds instead, however short this is. |
| `METADATA_CRAWL_ALBUM_BATCH_SIZE` | no | Albums one pass crawls, in one Apple request. Defaults to 20, clamped to 1..=100, Apple's cap on album ids per request. |
| `METADATA_CRAWL_LIBRARY_BATCH_SIZE` | no | Library songs without metadata the library walk stores each interval, newest additions first. Defaults to 300, capped at 1500. `0` turns the library walk off and leaves only the album queue. |
| `METADATA_CRAWL_INTERVAL_SECS` | no | Seconds between passes when nothing wakes the crawl. Defaults to 60. A queued album does not wait for it: opening a song wakes the crawl. Zero and unparseable values fall back to the default. A pass Apple rate limited waits a fixed 300 seconds instead. |
| `EXPO_ACCESS_TOKEN` | no | Expo access token sent with every push, only needed once enhanced push security is on for the Expo project. Pushes go out without one otherwise. |
| `SOCIAL_FEED_URL` | no | Base url of the python embedding service (`POST /embedding`, `POST /posts/similarities`). Defaults to `http://localhost:3001`. A trailing slash is trimmed. `main.rs` starts that process on `127.0.0.1:3001`. The service has no auth, so this must stay on a private address. |

The Python child also requires `HF_TOKEN` and `MODEL_REVISION`. For local use,
set them in `ml-service/.env`; see [ml-service/README.md](ml-service/README.md).
`MODEL_REVISION` is the model's full Hugging Face commit SHA, not this repo's Git SHA.
The backend's `.env` file is optional when credentials are already present in
the process environment, as they are in the deployment container.

### Deployment

[../deploy/README.md](../deploy/README.md) contains the local build commands and
verification status. The ARM64 image keeps Rust and its Python child together.
Rust is compiled at `/app/backend-api`, and Python's venv is installed at
`/app/backend-api/ml-service/.venv`, matching the launcher's compiled path.
CloudFront provides HTTPS through a private internal ALB origin. The ALB targets
one ASG-managed backend and checks local Rust/model readiness every 10 seconds.
Docker maps host port 80 to Axum port 3000; EC2 ingress permits only the ALB.
The combined health check uses `/health/ready`: Rust must respond and the local
Python service must acknowledge its loaded model within two seconds. It excludes
ongoing Supabase, OpenAI, and Apple availability. `/health/live` only checks Rust
HTTP responsiveness; `/test` remains a reachability check. Verify real inference
and database operations separately. A failed model child requires a
whole-backend restart; health checks alone do not restart an unhealthy container.

### Request budgets

Business handlers have a 50-second response deadline, leaving margin below the
current 60-second CloudFront origin timeout. Timeout returns generic JSON 504
`OperationTimeout`. Health routes have their own short checks and bypass this
business-request deadline. Tag generation has a separate 40-second limit across
all sequential chunks, rather than 60 seconds per chunk accumulating indefinitely.

A timeout does not undo completed writes or cancel work already sent to a provider.
Tracked detached follow-up work can outlive the requesting HTTP response, as with
a disconnected client. Do not automatically retry a timed-out mutation without
checking its outcome. The single-instance deployment retains existing claim
recovery; no claim-ownership schema change is planned.

### Shutdown

SIGTERM or Ctrl-C marks the application draining and stops periodic jobs from
starting another pass. New operations on existing connections receive 503; accepted
HTTP requests and tracked follow-up work share a 120-second deadline. Unfinished
work is cancelled at that deadline. The model child gets up to six seconds to
flush traces and exit on Unix before it is force-killed. Model shutdown and
database-pool closure share a 15-second cleanup window. Docker allows 150 seconds
before SIGKILL.
Forced cancellation can leave claims for startup recovery. Run exactly one backend
against this database; replacement must stop the old process before starting the new.

Targeted lifecycle tests need no database or real model:

```sh
cargo test --locked lifecycle_
```

### Database connections

`db::pool` opens one pool per backend process, capped at `DB_MAX_CONNECTIONS` (5). Sea-ORM
defaults to 100, and the pooler serves 15, so an uncapped backend fails every later connect with
`(EMAXCONNSESSION) max clients reached`.

A request that finds every connection busy waits in the pool's queue, first come first served,
for at most `DB_QUEUE_TIMEOUT_SECS`, then fails fast with 503 `DatabaseBusy` for the client to
retry. Once a query runs, each connection's `SET statement_timeout` and `SET
idle_in_transaction_session_timeout` let postgres cancel a slow statement or a stalled
transaction, which frees the connection for the next request. The `SET` is per connection
because the pooler drops startup options, and it only sticks because session mode keeps the
session.

Use the **session-mode** port (5432). Transaction mode (6543) multiplexes clients across fewer
server connections and would survive a crash better, but it breaks sqlx's named prepared
statements: two client connections land on one server connection and the second gets
`prepared statement "sqlx_s_1" already exists`. Setting `statement-cache-capacity=0` does not
save it, because the name collides across clients rather than within one. The queries in
`src/db/` are prepared statements, so the app needs session mode.

The cost of session mode is that each client pins a server connection for its whole life. A
backend killed with SIGKILL leaves its connections pinned until the pooler reaps them, which
takes minutes, and until then a restart cannot get a slot. `idle_timeout` and `max_lifetime`
keep a **running** backend from hoarding them; neither helps a process that never got to clean
up. If a restart fails with `EMAXCONNSESSION`, either wait for the reap or look at what is
holding them:

```sh
psql "$(grep ^DATABASE_URL .env | cut -d= -f2- | sed 's/:5432\//:6543\//')" \
  -c "select state, count(*) from pg_stat_activity where usename = current_user group by state;"
```

That inspection query goes through 6543 on purpose. It is a single simple query with no prepared
statement, so transaction mode is fine for it, and it still connects when 5432 is full.

The Supabase project ref and publishable key are hardcoded in `src/auth.rs`. They are public
values, not secrets.

## Running

```sh
cargo run --release
cargo test
```

Rebuilding db entities after a schema change:

```sh
cargo install sea-orm-cli@2.0.4 --locked
sea-orm-cli generate entity -o ./src/db/entity --entity-format compact \
  --enum-extra-derives 'Copy,Hash,serde::Serialize,serde::Deserialize' \
  --enum-extra-attributes 'serde(rename_all = "snake_case")'
```

The enum flags are not optional: routes and json types use the generated enums directly, so a
regen without them does not compile. Raw SQL still reads an enum as `col::text` and binds one
with a `$n::type` cast. Keep the CLI version equal to the `sea-orm` version in `Cargo.lock`. The stable 2.0.0 CLI writes
code this crate cannot compile: `rs_type = "Enum"` on Postgres enums, and `BelongsTo` relation
fields in the dense format.

## Schema changes

There is no migration runner. SeaORM entities are generated **from** the live database, so the
schema has to change first and the entities are regenerated after. Startup does not create or
alter tables. Indexes, defaults, and the partial activity-tag index come from `sql/`.

The schema was built by applying SQL to Supabase by hand. Keep doing that, but leave the SQL in
`sql/` so it is reviewable and a fresh database can be stood up:

```sh
psql "$(grep ^DATABASE_URL .env | cut -d= -f2-)" -v ON_ERROR_STOP=1 -f sql/your_change.sql
sea-orm-cli generate entity -o ./src/db/entity --entity-format compact \
  --enum-extra-derives 'Copy,Hash,serde::Serialize,serde::Deserialize' \
  --enum-extra-attributes 'serde(rename_all = "snake_case")'
```

Generate into a scratch folder first and diff it against `src/db/entity/`, so a hand edit or
schema drift does not land unnoticed. Enums come out as `rs_type = "Enum"`, so `to_value()` on
one is a `sea_query::Enum`, not a `String`; read the text with `.to_value().value`.

Write the DDL so it can be run twice (`create table if not exists`, `create index if not exists`),
and keep it additive. Supabase turns row level security **on** for every new table, and nothing
else in this schema has it on, so a new table needs
`alter table x disable row level security` or any role that is not the owner silently reads
nothing. `sql/listening_events.sql` is the worked example.

Not everything in the database is in `sql/` yet: tables and columns added before this directory
existed, `tags.is_activity` among them, live only in Supabase.

## Admin deployment

Apply `sql/platform_roles.sql` and `sql/admin_metric_snapshots.sql` before deploying
this API. Apply each statement in `sql/admin_analytics_indexes.sql` separately,
outside a transaction: they use `CREATE INDEX CONCURRENTLY`. Check existing indexes
first. The new tables deny access to Supabase client roles; the API database role
must own them or have appropriate grants and an RLS bypass, as in the existing setup.

Bootstrap an Owner manually, using a registered Supabase Auth user id:

```sql
insert into public.platform_roles (user_id, role)
values ('REPLACE-WITH-USER-UUID'::uuid, 'owner');
```

Ownership changes remain manual. Moderators have no additional powers yet. Role
changes in the app lock both identities and write an audit record in one transaction.
Every dashboard request checks current membership before consulting its 60-second cache.
Audit rows retain actor/target UUIDs after account deletion, without profile copies.

Snapshots are scalar rows keyed by UTC date and metric. DAU, Monday-start WAU, and
calendar MAU count distinct playback users independently. Plays and Playtime (ms)
are daily only. Historical reads create immutable snapshots four hours after a
period ends; later events and account deletions do not rewrite those aggregates.
The source cutoff and computation time are stored. There is no scheduled warmer.

A development database with the earlier JSON snapshot schema must explicitly drop
that cache before applying the scalar schema. This erases its snapshots. The normal
schema files never reset data. No SeaORM regeneration is needed for these raw aggregate
queries. Verify against temporary tables with:

```sh
cargo test admin_metrics_charts_and_snapshots -- --ignored
cargo test platform_role_changes_are_authorized_and_audited -- --ignored
```

The role test needs two existing Auth identities. It only locks those identities;
role/audit writes use temporary tables and the outer transaction rolls back.

## Connects to

- `client-app/src/lib/api-actions.ts` is the client's only path in here. It attaches
  `Authorization: Bearer <supabase jwt>` to every call, and `client-app/src/lib/routes/` mirrors
  this crate's `src/routes/` one to one.
- OpenAI's responses api, from `src/services/tag_generation/openai_tag_generator.rs` and
  `src/services/assistant/model.rs`. Both share the endpoint and 429 parsing in `src/services/openai.rs`.

## Gotchas

- The server is plain HTTP. The cert instructions in `README` history and `certs/readme.md` are
  dead; ignore them.
- `OpenAiTagGenerator::new()` panics on a missing `OPENAI_API_KEY` during startup, so you cannot
  boot the api without one even for pure tag CRUD work.
- Startup does a network call to Supabase for the JWKS. Offline, the server will not boot.
- `SupabaseClaims.expiration` is a raw `usize`, not a `DateTime`. Nothing parses it yet.

---
Touching files in this directory? Update this README in the same change.
See [../AGENT_GUIDE.md](../AGENT_GUIDE.md).

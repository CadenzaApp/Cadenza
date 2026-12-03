# Private backend monitoring

Prometheus, Grafana, and Tempo run beside the backend. Normal releases start them after
API readiness; monitoring failure does not roll back a healthy API. The release
manifest records a separate monitoring verification result. Fresh hosts pull
the pinned monitoring images in `images.json`; existing hosts reuse them. Dashboard/scrape configuration travels inside
the immutable backend image and is extracted during host preparation. No manual
setup is needed after replacement. Monitoring containers are recreated when the
release image changes so file bind mounts pick up the new configuration, while
named data volumes are retained. Dashboard file polling runs every 15 seconds.

## View the dashboard

From the repo, with the AWS CLI and Session Manager plugin installed:

```sh
aws login --profile cadenza-project --region us-east-2
python3 scripts/open-metrics.py
```

On Windows use `py -3 scripts/open-metrics.py` from PowerShell. On macOS use the command above. Both use the
same Python code. See [workstation setup](../GETTING_STARTED.md).

The script opens your default browser once Grafana responds. Leave the command
running; Ctrl-C closes the tunnel. Use `--no-browser` for manual opening. `--port 3301` selects another local port. AWS authenticates access; Grafana
allows read-only anonymous viewing inside the tunnel. Admin endpoints and editing
still require authentication. A random admin secret is generated privately on
each new host, not baked into its AMI. Dashboards are provisioned from Git.

Grafana binds only to host loopback port 3300. Prometheus has no published host
port. `/metrics` listens on backend port 9091 inside Docker; the public API port
3000 does not mount it. ALB/CloudFront and EC2 security groups stay unchanged.

## History and resource limits

Prometheus retains up to 14 days, or 2 GB of stored blocks, whichever is reached
first. WAL/head data needs additional space; the block cap is not a filesystem
quota. The current 16 GiB disk had 8.6 GiB free before installation, so it was not
enlarged. Prometheus has a 384 MiB memory cap. Grafana has a 768 MiB hard limit and
a 512 MiB Go memory target; its initial 384 MiB limit caused OOM restarts during
dashboard use. Each service has a 0.5 CPU limit.

Named volumes retain history/settings across container updates on the same EC2
host. Replacement or termination destroys this local history; that tradeoff is
intentional. Dashboard configuration is recreated automatically. There is no
external metrics store, managed-service subscription or database schema change.

## Metrics and dashboard

`prometheus.yml` scrapes the Rust and Python metrics and Tempo every 15 seconds.
Rust forwards the Python scrape from the loopback worker on `/ml-metrics`. Provisioned
JSON files live in `dashboards/`. The dashboard menu links these views and carries
the selected time range across them:

- Backend overview: overall calls, p50/p95/p99, in-flight work, scrape health,
  latency trends, traffic bars, failed responses, job outcomes, and provider throttling.
- Social: feed, posts, interests, friends, notifications, realtime delivery,
  and model queue pressure.
- Analytics: analytics reads and listening-event ingestion.
- Tagging: tag reads/writes and song tag application, plus shared server-wide
  provider attempts, budget usage, concurrency, refusals and configured limits.
  These provider counters include assistant calls and are labeled as shared.
- Assistant: assistant messages, with separate HTTP traffic, errors, latency
  percentiles and per-operation runtime histograms.
- Library & Queries: query execution/saved queries, song metadata and play writes.
- Account & Admin: profile, settings, push registration, and platform administration.

Feature views show summary percentiles, stacked call-volume bars, failed-response
bars and per-operation percentile trends/tables. Each feature also repeats a
runtime-distribution histogram for every observed method/route, busiest first.
Use Histogram operations to narrow these charts. They cover the selected range
and convert cumulative Prometheus buckets into disjoint counts, including the
15+ second overflow. Extra boundaries at 20/35 ms and 400/600/800 ms concentrate
detail in the fast and subsecond ranges. Boundaries at 7.5, 12.5 and 15 seconds
add detail for slower operations. Bucket widths vary;
bar heights are counts, not density. Longer internal buckets remain available
for tail percentiles but are combined in these distribution charts. Histogram
schema 3 starts fresh duration history at rollout so incompatible old buckets
are not mixed; existing call-count history remains available. Operation combines
method and route; compact Calls/runtime columns keep the tables readable. The route selector
and tables rank by calls over the selected range. Calls cards use neutral text,
not severity colors. Provider/limit panels are server-wide, regardless of route.

Counts and summary percentiles cover the selected range; latency trends use
rolling intervals. Volume bars use non-overlapping buckets with a minimum of one
minute and coarser buckets for longer ranges. Counts are estimates from scraped,
extrapolated counters, not audit totals or unique users. Health and `/test` are
excluded from operation panels. Buckets are aggregated across instances before
percentile calculation. Sparse traffic can produce empty/noisy estimates; timing
ends at response headers, not at the phone. Trace/span detail is available through the tracing dashboard.

The Grafana data source is `cadenza-prometheus`, at `http://prometheus:9090`.
`datasources.yml` and `dashboards.yml` provision it and the dashboards. Each JSON is
also importable elsewhere by selecting a Prometheus data source. No per-user,
IP, query-string, credential or body labels are emitted. Counters and quotas
reset on app restart.

Deployed checks are recorded in `../recovery/verification.release.json`. This
includes live histogram queries, anonymous admin denial, port isolation, secret
file metadata and resource headroom. No secret values are recorded.

The Social dashboard also covers listening, live sessions, shared playlists, invites
and realtime handshakes. It shows open socket counts and realtime admission refusals.
HTTP runtime histograms measure the WebSocket handshake, not message delivery latency.

## Request traces and category trends

Waterfall bars and category charts use the same five colors. The release build
patches the pinned Grafana trace renderer to color spans by `cadenza.category`.
Spans without a recognized category use Grafana's service colors. Existing
browser tabs may need a hard refresh after rollout. When upgrading Grafana,
revalidate the renderer patch and its bundle path before releasing.

Each feature dashboard includes a Request traces and category timing section
scoped to its own endpoints. Overview, traffic/errors, endpoint latency, provider
limits and realtime panels are grouped into collapsible rows where applicable.
The standalone Request traces & categories dashboard remains available for global
investigation. Choose an operation route to see p50/p95/p99 category trends, combining HTTP methods,
operation/error rates, trace-pipeline warnings and matching requests. Select a
trace ID to open its waterfall below the table. Request rows show the endpoint
route template, trace ID, start time, service and duration; generic span names
are hidden. Business responses and private
request logs include the trace ID. Searches return up to 100 matches; narrow the
time range to investigate a specific call. The selected Trace ID can also be
pasted directly. Category filters apply to metrics; trace search matches the route.

Per-request category histograms come directly from Rust before trace sampling.
Unused categories contribute zero. Cumulative duration sums operations; covered
duration merges overlaps within a category. Categories can overlap each other,
so these are not additive portions of request time. Compute means instrumented
local stages, not CPU profiling. Database operation spans include acquisition;
expand their round-trip children to distinguish request/response time. Raw SQL,
prompts, payloads, credentials and identifiers are excluded from span attributes.

Tempo 2.10.0 is pinned by digest and runs on the same ARM64 EC2 host, with a
512 MiB memory limit and 0.5 CPU limit. Its ingestion/query ports are internal
Docker ports only. Grafana remains accessible through the existing SSM tunnel.
No external tracing subscription or new instance is needed. Traces use a local
named volume with 72-hour retention and are lost on instance replacement.
Retention is time-based, not a disk quota. The 4096-byte/s ingestion rate and
64 KiB burst limit constrain growth; excessive ingestion can discard traces.
Prometheus scrapes Tempo and the tracing dashboard reports discards. Allow room
for the WAL, compaction and metrics data; monitor EC2 disk space. Current trace
sampling is 100%; reduce `OTEL_TRACES_SAMPLER_ARG` in Compose if volume grows.

Release verification generates an unauthenticated admin request and a private
Rust-to-Python probe. It checks scrape samples, representative Grafana queries,
the trace table and waterfall, Python worker span parentage, and private port
bindings. Monitoring failure is reported separately from API readiness.
The verifier gives spans time to export and generates fresh probes when needed.
Category metrics use Prometheus and are independent of trace sampling.

Category histograms combine buckets across selected routes and HTTP methods before
calculating percentiles. Legends show only timing categories. Charts are stacked;
the stack height sums independently calculated category percentiles and is not an
overall request percentile. Feature trace searches have an explicit route scope
in addition to the selected routes. Expanding a row does not change its scope.

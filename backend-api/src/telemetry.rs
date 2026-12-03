//! Trace export with an attribute allowlist. Third-party SQL/debug fields never leave here.
use opentelemetry::{
    Context, KeyValue,
    trace::{Span, SpanKind, Status, TraceContextExt, Tracer, TracerProvider},
};
use opentelemetry_sdk::{
    Resource,
    trace::{Sampler, SdkTracer, SdkTracerProvider},
};
use std::{
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant, SystemTime},
};
use tracing::{
    Subscriber,
    field::{Field, Visit},
    span::{Attributes, Id, Record},
};
use tracing_subscriber::{
    Layer,
    layer::{Context as LayerContext, SubscriberExt},
    registry::{LookupSpan, Registry},
};

static TRACER: OnceLock<SdkTracer> = OnceLock::new();
const CATEGORIES: [&str; 5] = ["compute", "database", "openai", "ml-service", "apple-music"];
#[derive(Default)]
struct CategoryTiming {
    cumulative: f64,
    calls: u64,
    errors: u64,
    intervals: Vec<(f64, f64)>,
}
struct RequestTiming {
    method: String,
    route: String,
    started: Instant,
    values: Mutex<[CategoryTiming; 5]>,
}
struct Active {
    context: Context,
    started: SystemTime,
    clock: Instant,
    ended: AtomicBool,
    failed: AtomicBool,
    request: Option<Arc<RequestTiming>>,
    category: Option<usize>,
    root: bool,
}
fn covered(intervals: &mut [(f64, f64)]) -> f64 {
    intervals.sort_by(|a, b| a.0.total_cmp(&b.0));
    let (mut end, mut total) = (0.0_f64, 0.0);
    for &(start, stop) in intervals.iter() {
        total += (stop - start.max(end)).max(0.0);
        end = end.max(stop);
    }
    total
}
impl Active {
    fn end(&self) {
        if self.ended.swap(true, Ordering::Relaxed) {
            return;
        }
        if self.root {
            self.context
                .span()
                .set_attribute(KeyValue::new("cadenza.request_end", "headers_or_cancel"));
        }
        if let Some(request) = &self.request {
            let mut values = request.values.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(index) = self.category {
                let elapsed = self.clock.elapsed().as_secs_f64();
                let stop = request.started.elapsed().as_secs_f64();
                let value = &mut values[index];
                value.cumulative += elapsed;
                value.calls += 1;
                value.errors += u64::from(self.failed.load(Ordering::Relaxed));
                // Request work is bounded, but cap memory even if instrumentation changes.
                if value.intervals.len() < 4096 {
                    value.intervals.push(((stop - elapsed).max(0.0), stop));
                } else {
                    self.context
                        .span()
                        .set_attribute(KeyValue::new("cadenza.timing_truncated", true));
                }
            }
            if self.root {
                for (category, value) in CATEGORIES.iter().zip(values.iter_mut()) {
                    crate::metrics::global().observe_categories(
                        &request.method,
                        &request.route,
                        category,
                        value.cumulative,
                        covered(&mut value.intervals),
                        value.calls,
                        value.errors,
                    );
                }
            }
        }
        self.context.span().end();
    }
}
struct ExportLayer(SdkTracer);

// Only application-owned fields are accepted. In particular, SeaORM's self,
// statement and parameter debug fields and all events are intentionally ignored.
#[derive(Default)]
struct SafeFields(Vec<KeyValue>);
impl Visit for SafeFields {
    fn record_debug(&mut self, _: &Field, _: &dyn std::fmt::Debug) {}
    fn record_str(&mut self, field: &Field, value: &str) {
        if matches!(
            field.name(),
            "cadenza.category"
                | "cadenza.operation"
                | "cadenza.phase"
                | "http.route"
                | "http.request.method"
                | "cadenza.outcome"
        ) {
            self.0.push(KeyValue::new(field.name(), value.to_owned()));
        }
    }
    fn record_u64(&mut self, field: &Field, value: u64) {
        if field.name() == "http.response.status_code" {
            self.0.push(KeyValue::new(field.name(), value as i64));
        }
    }
}
fn selected(meta: &tracing::Metadata<'_>) -> bool {
    meta.target() == "cadenza_trace"
        || ((meta.target() == "sea_orm::driver::sqlx_postgres"
            || meta.target() == "sea_orm::database::transaction")
            && matches!(
                meta.name(),
                "execute"
                    | "execute_unprepared"
                    | "query_one"
                    | "query_all"
                    | "begin"
                    | "commit"
                    | "rollback"
            ))
}
impl<S: Subscriber + for<'a> LookupSpan<'a>> Layer<S> for ExportLayer {
    fn enabled(&self, meta: &tracing::Metadata<'_>, _: LayerContext<'_, S>) -> bool {
        (meta.is_span() && selected(meta))
            || (meta.is_event()
                && meta.target().starts_with("opentelemetry")
                && *meta.level() <= tracing::Level::WARN)
    }
    fn on_event(&self, _: &tracing::Event<'_>, _: LayerContext<'_, S>) {
        // Count SDK failures without forwarding raw messages or exporter URLs.
        crate::metrics::global().trace_pipeline_events.inc();
    }
    fn on_new_span(&self, attrs: &Attributes<'_>, id: &Id, ctx: LayerContext<'_, S>) {
        let tracer = &self.0;
        let parent = attrs.parent().and_then(|id| ctx.span(id)).or_else(|| {
            if attrs.is_contextual() {
                ctx.lookup_current()
            } else {
                None
            }
        });
        let request = parent.as_ref().and_then(|span| {
            span.extensions()
                .get::<Active>()
                .and_then(|active| active.request.clone())
        });
        let parent_context = parent
            .and_then(|span| {
                span.extensions()
                    .get::<Active>()
                    .map(|active| active.context.clone())
            })
            .unwrap_or_default();
        let mut fields = SafeFields::default();
        // Never even visit third-party debug fields.
        if attrs.metadata().target() == "cadenza_trace" {
            attrs.record(&mut fields);
        } else {
            fields.0.push(KeyValue::new("cadenza.category", "database"));
            fields.0.push(KeyValue::new(
                "cadenza.phase",
                "operation_including_acquire",
            ));
        }
        let started = SystemTime::now();
        let field = |name: &str| {
            fields
                .0
                .iter()
                .find(|kv| kv.key.as_str() == name)
                .map(|kv| kv.value.as_str().into_owned())
        };
        let category =
            field("cadenza.category").and_then(|value| CATEGORIES.iter().position(|&c| c == value));
        let root = attrs.metadata().name() == "http.request";
        if root
            && field("http.route")
                .is_some_and(|route| route.starts_with("/health/") || route == "/test")
        {
            return;
        }
        let request = if root {
            let route = field("http.route").unwrap_or_else(|| "unmatched".to_owned());
            if route.starts_with("/health/") || route == "/test" {
                None
            } else {
                Some(Arc::new(RequestTiming {
                    method: field("http.request.method").unwrap_or_default(),
                    route,
                    started: Instant::now(),
                    values: Mutex::new(Default::default()),
                }))
            }
        } else {
            request
        };
        let name = if attrs.metadata().target().starts_with("sea_orm::") {
            format!("database.{}", attrs.metadata().name())
        } else {
            attrs.metadata().name().to_owned()
        };
        let mut builder = tracer
            .span_builder(name)
            .with_start_time(started)
            .with_attributes(fields.0);
        if attrs.metadata().name() == "http.request" {
            builder = builder.with_kind(SpanKind::Server);
        } else if attrs.metadata().name() == "dependency.request"
            || category.is_some_and(|index| index > 1)
        {
            builder = builder.with_kind(SpanKind::Client);
        }
        let span = tracer.build_with_context(builder, &parent_context);
        if let Some(entry) = ctx.span(id) {
            entry.extensions_mut().insert(Active {
                context: parent_context.with_span(span),
                started,
                clock: Instant::now(),
                request,
                category,
                root,
                ended: AtomicBool::new(false),
                failed: AtomicBool::new(false),
            });
        }
    }
    fn on_record(&self, id: &Id, record: &Record<'_>, ctx: LayerContext<'_, S>) {
        if let Some(entry) = ctx.span(id) {
            if entry.metadata().target() != "cadenza_trace" {
                return;
            }
            if let Some(active) = entry.extensions().get::<Active>() {
                let mut fields = SafeFields::default();
                record.record(&mut fields);
                active.context.span().set_attributes(fields.0);
            }
        }
    }
    fn on_follows_from(&self, id: &Id, follows: &Id, ctx: LayerContext<'_, S>) {
        if let (Some(entry), Some(parent)) = (ctx.span(id), ctx.span(follows)) {
            if let (Some(active), Some(link)) = (
                entry.extensions().get::<Active>(),
                parent.extensions().get::<Active>(),
            ) {
                active
                    .context
                    .span()
                    .add_link(link.context.span().span_context().clone(), vec![]);
            }
        }
    }
    fn on_close(&self, id: Id, ctx: LayerContext<'_, S>) {
        if let Some(entry) = ctx.span(&id) {
            if let Some(active) = entry.extensions().get::<Active>() {
                if !active.ended.load(Ordering::Relaxed)
                    && (active.root
                        || entry.metadata().name() == "background.run"
                        || entry.metadata().name() == "dependency.request"
                        || (entry.metadata().target() == "cadenza_trace"
                            && active.category.is_some_and(|index| index != 0)))
                {
                    active.failed.store(true, Ordering::Relaxed);
                    active
                        .context
                        .span()
                        .set_attribute(KeyValue::new("cadenza.outcome", "cancelled"));
                    active
                        .context
                        .span()
                        .set_status(Status::error("operation cancelled"));
                }
                active.end();
            }
        }
    }
}

pub fn init() -> Result<SdkTracerProvider, Box<dyn std::error::Error>> {
    let enabled = std::env::var("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT").is_ok();
    use opentelemetry_otlp::WithExportConfig;
    let exporter = if enabled {
        match opentelemetry_otlp::SpanExporter::builder()
            .with_http()
            .with_timeout(Duration::from_secs(3))
            .build()
        {
            Ok(exporter) => Some(exporter),
            Err(_) => {
                crate::metrics::global().trace_pipeline_events.inc();
                eprintln!("tracing: could not configure OTLP export");
                None
            }
        }
    } else {
        None
    };
    let ratio = std::env::var("OTEL_TRACES_SAMPLER_ARG")
        .ok()
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|n| n.is_finite() && (0.0..=1.0).contains(n))
        .unwrap_or(1.0);
    let builder = SdkTracerProvider::builder()
        .with_resource(
            Resource::builder_empty()
                .with_service_name("cadenza-backend")
                .with_attribute(KeyValue::new(
                    "service.version",
                    option_env!("CADENZA_SOURCE_COMMIT").unwrap_or("development"),
                ))
                .build(),
        )
        .with_sampler(Sampler::ParentBased(Box::new(Sampler::TraceIdRatioBased(
            ratio,
        ))));
    let provider = if let Some(exporter) = exporter {
        builder.with_batch_exporter(exporter).build()
    } else {
        builder.build()
    };
    TRACER
        .set(provider.tracer("cadenza"))
        .map_err(|_| "tracing already initialized")?;
    tracing::subscriber::set_global_default(
        Registry::default().with(ExportLayer(TRACER.get().unwrap().clone())),
    )?;
    Ok(provider)
}
fn with_active(f: impl FnOnce(&Active)) {
    tracing::Span::current().with_subscriber(|(id, dispatch)| {
        if let Some(registry) = dispatch.downcast_ref::<Registry>() {
            if let Some(entry) = registry.span(id) {
                if let Some(active) = entry.extensions().get::<Active>() {
                    f(active);
                }
            }
        }
    });
}
pub fn trace_id() -> Option<String> {
    let mut id = None;
    with_active(|active| {
        let context = active.context.span().span_context().clone();
        if context.is_valid() {
            id = Some(context.trace_id().to_string());
        }
    });
    id
}
/// End at headers/body receipt even when detached child work retains a span handle.
pub fn finish(failed: bool) {
    with_active(|active| {
        if failed {
            active.failed.store(true, Ordering::Relaxed);
            active
                .context
                .span()
                .set_status(Status::error("operation failed"));
        }
        active.context.span().set_attribute(KeyValue::new(
            "cadenza.outcome",
            if failed { "error" } else { "ok" },
        ));
        active.end();
    });
}
/// Query callback timing excludes pool acquisition. Never reads the SQL statement.
pub fn database_query(info: &sea_orm::metric::Info<'_>) {
    let Some(tracer) = TRACER.get() else {
        return;
    };
    with_active(|active| {
        let end = SystemTime::now();
        let start = end.checked_sub(info.elapsed).unwrap_or(end);
        let mut span = tracer.build_with_context(
            tracer
                .span_builder("database.round_trip")
                .with_start_time(start)
                .with_kind(SpanKind::Client)
                .with_attributes([
                    KeyValue::new("cadenza.category", "database"),
                    KeyValue::new("cadenza.phase", "round_trip"),
                ]),
            &active.context,
        );
        if info.failed {
            active.failed.store(true, Ordering::Relaxed);
            active
                .context
                .span()
                .set_status(Status::error("database operation failed"));
            span.set_status(Status::error("database operation failed"));
        }
        span.end_with_timestamp(end);
        // The pre-query interval also contains preparation/transaction-lock overhead.
        // Do not label it pure pool queue time.
        if start > active.started {
            let mut wait = tracer.build_with_context(
                tracer
                    .span_builder("database.acquire_and_prepare")
                    .with_start_time(active.started)
                    .with_attributes([
                        KeyValue::new("cadenza.category", "database"),
                        KeyValue::new("cadenza.phase", "acquire_and_prepare"),
                    ]),
                &active.context,
            );
            wait.end_with_timestamp(start);
        }
    });
}

/// W3C context for the private Python child only; never sends baggage.
pub fn traceparent() -> Option<String> {
    let mut header = None;
    with_active(|active| {
        let span = active.context.span();
        let sc = span.span_context();
        if sc.is_valid() {
            header = Some(format!(
                "00-{}-{}-{:02x}",
                sc.trace_id(),
                sc.span_id(),
                sc.trace_flags().to_u8()
            ));
        }
    });
    header
}

#[cfg(test)]
mod tests {
    use super::*;
    use tracing::{Instrument, instrument::WithSubscriber};
    #[test]
    fn overlap_uses_interval_union() {
        assert_eq!(covered(&mut [(0.0, 1.0), (0.5, 2.0), (3.0, 4.0)]), 3.0);
    }
    #[tokio::test]
    async fn telemetry_preserves_parentage_redacts_fields_and_measures_unsampled_work() {
        use opentelemetry_sdk::trace::InMemorySpanExporter;
        let exporter = InMemorySpanExporter::default();
        let provider = SdkTracerProvider::builder()
            .with_simple_exporter(exporter.clone())
            .build();
        TRACER.set(provider.tracer("test")).unwrap();
        let subscriber = Registry::default().with(ExportLayer(provider.tracer("test")));
        async {
            let root = tracing::info_span!(target: "cadenza_trace", "http.request", http.route="/trace-test", http.request.method="GET");
            async {
                let id = trace_id().unwrap(); assert_eq!(id.len(), 32);
                let parent = traceparent().unwrap(); assert!(parent.contains(&id));
                async {
                    tracing::info!("SECRET_EVENT");
                    finish(true);
                }.instrument(tracing::info_span!(target: "cadenza_trace", "test.provider", cadenza.category="openai", token="SECRET_TOKEN")).await;
                let db = tracing::trace_span!(target: "sea_orm::driver::sqlx_postgres", "query_one", self_debug="SECRET_DATABASE_URL", stmt="SECRET_SQL");
                async {
                    database_query(&sea_orm::metric::Info { elapsed: Duration::from_millis(1), statement: &sea_orm::Statement::from_string(sea_orm::DbBackend::Postgres, "SECRET_SQL"), failed: false });
                }.instrument(db).await;
                finish(false);
            }.instrument(root).await;
        }.with_subscriber(subscriber).await;
        let spans = exporter.get_finished_spans().unwrap();
        let root = spans.iter().find(|s| s.name == "http.request").unwrap();
        let child = spans.iter().find(|s| s.name == "test.provider").unwrap();
        assert_eq!(child.parent_span_id, root.span_context.span_id());
        assert_eq!(child.status, Status::error("operation failed"));
        assert!(spans.iter().any(|s| s.name == "database.round_trip"));
        assert!(!format!("{spans:?}").contains("SECRET"));
        let metrics = String::from_utf8(crate::metrics::global().render()).unwrap();
        assert!(metrics.lines().any(|s| {
            s.starts_with("cadenza_request_category_duration_seconds_count{")
                && s.contains("route=\"/trace-test\"")
                && s.ends_with(" 1")
        }));
        let unsampled = SdkTracerProvider::builder()
            .with_sampler(Sampler::AlwaysOff)
            .build();
        async {
            async {
                async { finish(false); }.instrument(tracing::info_span!(target: "cadenza_trace", "test.unsampled", cadenza.category="openai")).await;
                finish(false);
            }.instrument(tracing::info_span!(target: "cadenza_trace", "http.request", http.route="/unsampled-test", http.request.method="GET")).await;
        }.with_subscriber(Registry::default().with(ExportLayer(unsampled.tracer("test")))).await;
        let metrics = String::from_utf8(crate::metrics::global().render()).unwrap();
        assert!(
            metrics
                .lines()
                .any(|s| s.starts_with("cadenza_category_operations_total{")
                    && s.contains("route=\"/unsampled-test\"")
                    && s.contains("category=\"openai\"")
                    && s.ends_with(" 1"))
        );
        provider.shutdown().unwrap();
    }
}

#[cfg(test)]
mod exporter_smoke {
    use super::*;
    /// Serve an unauthenticated probe and the real private routes for a local
    /// Grafana/Tempo check with a loopback Python worker and no production data.
    #[tokio::test]
    #[ignore]
    async fn telemetry_exports_otlp_to_local_tempo() {
        use axum::{Router, http::StatusCode, middleware::from_fn_with_state, routing::get};

        let provider = init().unwrap();
        let metrics = crate::metrics::start(crate::services::social_feed::SocialFeedService::new())
            .await
            .unwrap()
            .expect("set METRICS_BIND_ADDR for the smoke test");
        let app = Router::new()
            .route(
                "/admin/users/{user}/role",
                get(|| async { StatusCode::UNAUTHORIZED }),
            )
            .layer(from_fn_with_state(
                crate::metrics::global().clone(),
                crate::metrics::track,
            ));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:3000")
            .await
            .unwrap();
        println!("Local telemetry fixture ready on port 3000");
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        // Allow several Prometheus scrape intervals while the verifier runs.
        tokio::time::sleep(Duration::from_secs(180)).await;
        server.abort();
        metrics.abort();
        tokio::task::spawn_blocking(move || provider.shutdown())
            .await
            .unwrap()
            .unwrap();
    }
}

/// Times an actual upstream attempt after local validation and admission.
pub async fn dependency<T, E>(
    category: &'static str,
    operation: &'static str,
    future: impl std::future::Future<Output = Result<T, E>>,
) -> Result<T, E> {
    use tracing::Instrument;
    async {
        let result = future.await;
        finish(result.is_err());
        result
    }.instrument(tracing::info_span!(target: "cadenza_trace", "dependency.request", cadenza.category=category, cadenza.operation=operation, http.response.status_code=tracing::field::Empty)).await
}

/// Counts one bounded job iteration, including work dropped during shutdown.
pub async fn background<T, E>(
    job: &'static str,
    future: impl std::future::Future<Output = Result<T, E>>,
) -> Result<T, E> {
    use tracing::Instrument;

    struct Run {
        job: &'static str,
        outcome: &'static str,
    }
    impl Drop for Run {
        fn drop(&mut self) {
            crate::metrics::global().background_run(self.job, self.outcome);
        }
    }

    async {
        let mut run = Run {
            job,
            outcome: "cancelled",
        };
        let result = future.await;
        run.outcome = if result.is_ok() { "ok" } else { "error" };
        finish(result.is_err());
        result
    }
    .instrument(
        tracing::info_span!(target: "cadenza_trace", "background.run", cadenza.operation = job),
    )
    .await
}

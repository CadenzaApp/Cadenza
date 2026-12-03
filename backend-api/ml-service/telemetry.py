"""Private OTLP spans. No bodies, vectors, URLs or exception text are recorded."""
import os
from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.sdk.trace.sampling import ParentBased, TraceIdRatioBased
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator


def configure(app) -> TracerProvider | None:
    if not os.environ.get("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"):
        return
    # Only our Rust client can reach this private listener. Respect its decision.
    provider = TracerProvider(
        resource=Resource({"service.name": "cadenza-ml"}),
        sampler=ParentBased(TraceIdRatioBased(1.0)),
        shutdown_on_exit=False,
    )
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(timeout=3), max_queue_size=2048))
    trace.set_tracer_provider(provider)
    tracer = trace.get_tracer("cadenza.ml")

    @app.middleware("http")
    async def trace_request(request, call_next):
        if request.url.path not in ("/embedding", "/posts/similarities"):
            return await call_next(request)
        parent = TraceContextTextMapPropagator().extract(request.headers)
        with tracer.start_as_current_span("ml.request", context=parent, kind=trace.SpanKind.SERVER,
                attributes={"cadenza.category": "ml-service", "http.route": request.url.path},
                record_exception=False, set_status_on_exception=False) as span:
            try:
                response = await call_next(request)
                span.set_attribute("http.response.status_code", response.status_code)
                if response.status_code >= 500:
                    span.set_status(trace.Status(trace.StatusCode.ERROR, "model request failed"))
                return response
            except BaseException:
                span.set_status(trace.Status(trace.StatusCode.ERROR, "model request cancelled or failed"))
                raise

    return provider

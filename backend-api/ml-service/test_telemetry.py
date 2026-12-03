"""ML spans preserve request parentage across the executor boundary."""
import unittest
from unittest.mock import patch
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from model_queue import ModelQueue


class TelemetryTests(unittest.IsolatedAsyncioTestCase):
    async def test_queue_and_inference_are_request_children_without_payloads(self):
        exporter = InMemorySpanExporter()
        provider = TracerProvider()
        provider.add_span_processor(SimpleSpanProcessor(exporter))
        tracer = provider.get_tracer("test")
        queue = ModelQueue()
        try:
            with patch("model_queue.trace.get_tracer", return_value=tracer):
                with tracer.start_as_current_span("request") as request:
                    parent = request.get_span_context().span_id
                    self.assertEqual(await queue.run(lambda body: body, "SECRET_PAYLOAD"), "SECRET_PAYLOAD")
            spans = exporter.get_finished_spans()
            children = [s for s in spans if s.name.startswith("ml.")]
            self.assertEqual({s.name for s in children}, {"ml.queue_wait", "ml.inference"})
            self.assertTrue(all(s.parent.span_id == parent for s in children))
            self.assertNotIn("SECRET", str([dict(s.attributes) for s in spans]))
        finally:
            queue.executor.shutdown(wait=True)
            provider.shutdown()

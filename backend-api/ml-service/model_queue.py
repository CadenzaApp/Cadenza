"""One inference worker with bounded admission, including disconnected callers."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from threading import BoundedSemaphore, Lock
from time import monotonic

from opentelemetry import trace


class ModelBusy(Exception):
    pass


class ModelQueue:
    def __init__(self, capacity=9):
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="model")
        self.slots = BoundedSemaphore(capacity)
        self.lock = Lock()
        self.waiting = 0
        self.wait_count = 0
        self.wait_seconds = 0.0
        self.busy = 0
        self.timeouts = 0

    def prometheus_text(self):
        with self.lock:
            return (
                "# TYPE cadenza_ml_queue_depth gauge\n"
                f"cadenza_ml_queue_depth {self.waiting}\n"
                "# TYPE cadenza_ml_queue_wait_seconds summary\n"
                f"cadenza_ml_queue_wait_seconds_count {self.wait_count}\n"
                f"cadenza_ml_queue_wait_seconds_sum {self.wait_seconds}\n"
                "# TYPE cadenza_ml_queue_refusals_total counter\n"
                f"cadenza_ml_queue_refusals_total {self.busy}\n"
                "# TYPE cadenza_ml_request_timeouts_total counter\n"
                f"cadenza_ml_request_timeouts_total {self.timeouts}\n"
            )

    async def run(self, fn, body):
        if not self.slots.acquire(blocking=False):
            with self.lock:
                self.busy += 1
            raise ModelBusy()
        try:
            tracer = trace.get_tracer("cadenza.ml")
            context = copy_context()
            waiting = tracer.start_span("ml.queue_wait", attributes={"cadenza.category": "ml-service"})
            queued_at = monotonic()
            with self.lock:
                self.waiting += 1

            def work():
                with self.lock:
                    self.waiting -= 1
                    self.wait_count += 1
                    self.wait_seconds += monotonic() - queued_at
                waiting.end()
                with tracer.start_as_current_span("ml.inference", attributes={"cadenza.category": "ml-service"},
                        record_exception=False, set_status_on_exception=False) as span:
                    try:
                        return fn(body)
                    except BaseException:
                        span.set_status(trace.Status(trace.StatusCode.ERROR, "inference failed"))
                        raise
            try:
                future = self.executor.submit(context.run, work)
            except BaseException:
                with self.lock:
                    self.waiting -= 1
                waiting.end()
                raise
        except BaseException:
            self.slots.release()
            raise
        # Keep submitted jobs admitted until the executor actually completes them.
        # Cancelling a queued Future leaves its work item inside the executor queue;
        # releasing its slot early would allow that queue to grow without a bound.
        future.add_done_callback(lambda _: self.slots.release())
        try:
            return await asyncio.wait_for(asyncio.shield(asyncio.wrap_future(future)), timeout=40)
        except asyncio.TimeoutError:
            with self.lock:
                self.timeouts += 1
            raise

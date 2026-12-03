"""Test the release verifier's handling of dropped trace probes."""

import contextlib
import io
from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, patch


class TraceVerificationTests(unittest.TestCase):
    def test_regenerates_dropped_request_without_discarding_complete_model_trace(self):
        verify = runpy.run_path(str(Path(__file__).parent / "monitoring" / "verify.py"))
        main = verify["main"]
        now = 0

        def sleep(seconds):
            nonlocal now
            now += seconds

        def check_request(trace_id):
            if trace_id == "dropped-request":
                raise verify["TracePending"]()

        traffic = Mock(side_effect=[
            ("baseline-request", "baseline-model"),
            ("dropped-request", "complete-model"),
            ("complete-request", "another-model"),
        ])
        check_model = Mock()
        panels = Mock()
        with (
            patch.dict(main.__globals__, {
                "grafana": Mock(return_value={"database": "ok", "status": "OK"}),
                "load_dashboards": Mock(return_value={}),
                "verify_private_ports": Mock(),
                "generate_traffic": traffic,
                "verify_metric_samples": Mock(),
                "verify_request_trace": check_request,
                "verify_model_trace": check_model,
                "verify_panels": panels,
                "time": Mock(monotonic=lambda: now, sleep=sleep),
            }),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            main()
        self.assertEqual(traffic.call_count, 3)
        self.assertGreaterEqual(now, verify["TRACE_EXPORT_WAIT"])
        check_model.assert_called_once_with("complete-model")
        panels.assert_called_once_with({}, "complete-request", "complete-model")

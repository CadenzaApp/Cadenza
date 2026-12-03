"""Verify the private Grafana, Prometheus, and Tempo pipeline on the release host."""

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request

GRAFANA = "http://127.0.0.1:3300"
DASHBOARDS = Path(__file__).parent / "dashboards"
TEMPO = "/api/datasources/proxy/uid/cadenza-tempo"
PROMETHEUS = "/api/datasources/proxy/uid/cadenza-prometheus"
SENSITIVE_MARKER = "telemetry-probe-private-marker"
ACCOUNT_ROUTE = "/admin/users/{user}/role"
TRACE_EXPORT_WAIT = 12


class TracePending(Exception):
    """A probe is still exporting or was dropped."""


def grafana(path, body=None):
    request = urllib.request.Request(
        GRAFANA + path,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)


def backend_python(code):
    return subprocess.check_output(
        ["docker", "exec", "cadenza-backend-1", "python", "-c", code],
        stderr=subprocess.PIPE, timeout=12, text=True,
    )


def generate_traffic():
    # Auth rejects the synthetic request before any database or provider work.
    probe = f"""
import json, urllib.error, urllib.request
try:
    urllib.request.urlopen(
        "http://127.0.0.1:3000/admin/users/{SENSITIVE_MARKER}/role?probe={SENSITIVE_MARKER}",
        timeout=3,
    )
except urllib.error.HTTPError as error:
    assert error.code in (401, 403), error.code
    request_id = error.headers["x-trace-id"]
for path in ("/metrics", "/ml-metrics", "/telemetry/verify"):
    try:
        urllib.request.urlopen("http://127.0.0.1:3000" + path, timeout=3)
    except urllib.error.HTTPError as error:
        assert error.code == 404, error.code
    else:
        raise AssertionError(path + " unexpectedly public")
request = urllib.request.Request("http://127.0.0.1:9091/telemetry/verify", method="POST")
with urllib.request.urlopen(request, timeout=6) as response:
    model_id = response.read().decode().strip()
print(json.dumps([request_id, model_id]))
"""
    ids = json.loads(backend_python(probe))
    assert all(re.fullmatch("[0-9a-f]{32}", trace_id) for trace_id in ids)
    return ids


def verify_private_ports():
    for service in ("prometheus", "tempo", "grafana", "backend"):
        bindings = json.loads(subprocess.check_output(
            ["docker", "inspect", "--format", "{{json .HostConfig.PortBindings}}", f"cadenza-{service}-1"],
            timeout=8, text=True,
        )) or {}
        if service == "grafana":
            assert bindings == {"3000/tcp": [{"HostIp": "127.0.0.1", "HostPort": "3300"}]}
        elif service == "backend":
            assert not ({"3001/tcp", "9091/tcp"} & bindings.keys())
        else:
            assert not bindings, service
    try:
        grafana("/api/admin/settings")
    except urllib.error.HTTPError as error:
        assert error.code in (401, 403)
    else:
        raise AssertionError("Anonymous Grafana admin access")


def walk_panels(panels):
    for panel in panels:
        yield panel
        yield from walk_panels(panel.get("panels", []))


def load_dashboards():
    assets = list(Path(__file__).with_name("assets").glob("*.js"))
    assert len(assets) == 1, "Missing Grafana waterfall renderer"
    asset = assets[0]
    with urllib.request.urlopen(GRAFANA + "/public/build/" + asset.name, timeout=15) as response:
        assert response.read() == asset.read_bytes(), "Grafana is serving a different waterfall renderer"
    dashboards = {}
    for path in sorted(DASHBOARDS.glob("*.json")):
        expected = json.loads(path.read_text())
        result = grafana("/api/dashboards/uid/" + expected["uid"])
        dashboard = result["dashboard"]
        assert not result["meta"]["canSave"]
        assert dashboard["title"] == expected["title"]
        panels = list(walk_panels(dashboard["panels"]))
        assert {p["id"] for p in panels} == {p["id"] for p in walk_panels(expected["panels"])}
        waterfall = target(dashboard, "Selected request waterfall")
        # The browser resolves the variable and recognizes the resulting bare trace ID.
        assert (waterfall["queryType"], waterfall["query"]) == ("traceql", "${traceId}")
        dashboards[path.stem] = dashboard
    return dashboards


def target(dashboard, title):
    panel = next(p for p in walk_panels(dashboard["panels"]) if p["title"] == title)
    return panel["targets"][0].copy()


def verify_metric_samples(require_increase=False):
    queries = [
        'up{job="cadenza-backend"} == 1',
        'up{job="cadenza-ml"} == 1',
        'up{job="cadenza-tempo"} == 1',
        f'cadenza_http_requests_total{{method="GET",route="{ACCOUNT_ROUTE}",status=~"401|403"}} > 0',
        f'cadenza_request_category_duration_seconds_count{{method="GET",route="{ACCOUNT_ROUTE}",measurement="covered"}} > 0',
        'cadenza_ml_queue_wait_seconds_count{job="cadenza-ml"} > 0',
    ]
    if require_increase:
        queries.extend([
            f'increase(cadenza_http_requests_total{{route="{ACCOUNT_ROUTE}",status=~"401|403"}}[2m]) > 0',
            'increase(cadenza_ml_queue_wait_seconds_count{job="cadenza-ml"}[2m]) > 0',
        ])
    for query in queries:
        response = grafana(PROMETHEUS + "/api/v1/query?" + urllib.parse.urlencode({"query": query}))
        assert response["status"] == "success" and response["data"]["result"], query


def query_grafana(queries):
    now = datetime.now(timezone.utc)
    results = grafana("/api/ds/query", {
        "from": str(int((now - timedelta(minutes=15)).timestamp() * 1000)),
        "to": str(int(now.timestamp() * 1000)),
        "queries": queries,
    })["results"]
    for query in queries:
        result = results[query["refId"]]
        assert not result.get("error") and result.get("status", 200) == 200, result.get("error")
    return results


def verify_panels(dashboards, request_id, model_id):
    queries = []
    for name, title, route in (
        ("account", "Calls (range)", ACCOUNT_ROUTE),
        ("account", "Per-request category p95", ACCOUNT_ROUTE),
        ("social", "Queued model jobs", ".*"),
        ("social", "Average model queue wait", ".*"),
        ("social", "Realtime event delivery / second", ".*"),
        ("backend", "Background job outcomes (range)", ".*"),
        ("tagging", "Provider throttling / second", ".*"),
    ):
        query = target(dashboards[name], title)
        regex = route if route == ".*" else json.dumps(re.escape(route))[1:-1]
        expr = query["expr"].replace("$__rate_interval", "1m").replace("$__range", "15m")
        expr = expr.replace("$route", regex).replace("$category", ".*").replace("$measurement", "covered")
        assert "$" not in expr, "Unresolved PromQL variable"
        queries.append({
            "refId": str(len(queries)), "expr": expr, "instant": True,
            "datasource": {"type": "prometheus", "uid": "cadenza-prometheus"},
        })

    tempo = {"type": "tempo", "uid": "cadenza-tempo"}
    search = target(dashboards["account"], "Requests - endpoint and trace ID")
    # The selected route has braces, as it does in the live dashboard.
    search.update(refId="Search", datasource=tempo, query=search["query"].replace("${route:pipe}", ACCOUNT_ROUTE))
    waterfall = target(dashboards["account"], "Selected request waterfall")
    # The browser resolves the variable and changes a bare ID to a traceId query.
    waterfall.update(
        refId="Waterfall", datasource=tempo, queryType="traceId",
        query=waterfall["query"].replace("${traceId}", model_id),
    )

    results = query_grafana([*queries, search, waterfall])
    assert any(
        value > 0 for frame in results["0"]["frames"]
        for value in frame["data"]["values"][-1] if isinstance(value, (int, float))
    ), "HTTP call count panel missed generated traffic"
    frames = results["Search"]["frames"]
    assert request_id in json.dumps(frames), "HTTP probe missing from trace table"
    assert ACCOUNT_ROUTE in json.dumps(frames), "Endpoint value missing from trace table"
    assert any(frame.get("data", {}).get("values") for frame in results["Waterfall"]["frames"]), "Empty waterfall"


def trace_spans(trace):
    return {
        span["name"]: span
        for batch in trace.get("batches", trace.get("resourceSpans", []))
        for scope in batch["scopeSpans"]
        for span in scope["spans"]
    }


def fetch_trace(trace_id):
    try:
        return grafana(TEMPO + "/api/traces/" + trace_id)
    except urllib.error.HTTPError as error:
        if error.code == 404:
            raise TracePending("Probe trace unavailable") from error
        raise


def verify_request_trace(request_id):
    request = fetch_trace(request_id)
    assert SENSITIVE_MARKER not in json.dumps(request), "Raw request data in trace"
    assert "http.request" in trace_spans(request)


def verify_model_trace(model_id):
    model = fetch_trace(model_id)
    spans = trace_spans(model)
    chain = ("monitoring.probe", "post_json", "ml.request", "ml.inference")
    if any(name not in spans for name in (*chain, "ml.queue_wait")):
        raise TracePending("Rust or Python spans missing")
    for parent, child in zip(chain, chain[1:]):
        assert spans[child]["parentSpanId"] == spans[parent]["spanId"], f"Unlinked span: {child}"
    assert spans["ml.queue_wait"]["parentSpanId"] == spans["ml.request"]["spanId"]


def main():
    deadline = time.monotonic() + 120
    last = "not started"
    ids = None
    baseline = False
    probe_at = 0
    verified_ids = [None, None]
    trace_checks = (verify_request_trace, verify_model_trace)
    while time.monotonic() < deadline:
        try:
            stage = "service readiness"
            assert grafana("/api/health")["database"] == "ok"
            for source in ("cadenza-prometheus", "cadenza-tempo"):
                assert grafana(f"/api/datasources/uid/{source}/health")["status"] == "OK"
            stage = "dashboard provisioning and port isolation"
            dashboards = load_dashboards()
            verify_private_ports()
            stage = "synthetic traffic and scrapes"
            if ids is None:
                ids = generate_traffic()
            if not baseline:
                verify_metric_samples()
                ids = generate_traffic()
                probe_at = time.monotonic() + TRACE_EXPORT_WAIT
                baseline = True
            verify_metric_samples(require_increase=True)
            stage = "trace export and parentage"
            for index, check in enumerate(trace_checks):
                if verified_ids[index] is not None:
                    continue
                try:
                    check(ids[index])
                except TracePending:
                    continue
                verified_ids[index] = ids[index]
            if None in verified_ids:
                if time.monotonic() >= probe_at:
                    ids = generate_traffic()
                    probe_at = time.monotonic() + TRACE_EXPORT_WAIT
                raise TracePending("Waiting for both probes")
            stage = "Grafana queries and waterfall"
            verify_panels(dashboards, *verified_ids)
            print(json.dumps({
                "verified": True, "grafana": "private read-only", "prometheus_scrape_up": True,
                "tempo_application_trace_verified": True, "rust_python_parentage_verified": True,
                "dashboards": {d["uid"]: len(list(walk_panels(d["panels"]))) for d in dashboards.values()},
            }))
            return
        except (AssertionError, KeyError, OSError, TracePending, ValueError, subprocess.SubprocessError) as error:
            # Never print a response or exporter payload to deployment output.
            last = f"{stage} ({type(error).__name__})"
            time.sleep(2)
    raise SystemExit("Monitoring verification failed: " + last + ". Inspect private host logs.")


if __name__ == "__main__":
    main()

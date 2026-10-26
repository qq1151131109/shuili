"""轻量运行指标与访问日志。

不引入 Prometheus 客户端依赖：进程内计数 + 直方图，暴露标准文本格式。
多进程部署时每个 worker 各自计数，生产建议由反向代理汇总或改用
prometheus_client + multiprocess 模式。
"""

from __future__ import annotations

import json
import logging
import threading
import time
from collections import defaultdict

BUCKETS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0)

_lock = threading.Lock()
_started = time.time()
_counters: dict[tuple[str, tuple[tuple[str, str], ...]], float] = defaultdict(float)
_gauges: dict[tuple[str, tuple[tuple[str, str], ...]], float] = {}
_histograms: dict[tuple[str, tuple[tuple[str, str], ...]], dict] = {}

access_logger = logging.getLogger("app.access")


def configure_access_log(enabled: bool) -> None:
    if not enabled:
        return
    access_logger.setLevel(logging.INFO)
    access_logger.propagate = False
    if not access_logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(message)s"))
        access_logger.addHandler(handler)


def _labels(labels: dict[str, str] | None) -> tuple[tuple[str, str], ...]:
    if not labels:
        return ()
    return tuple(sorted((str(key), str(value)) for key, value in labels.items()))


def inc(name: str, labels: dict[str, str] | None = None, value: float = 1.0) -> None:
    key = (name, _labels(labels))
    with _lock:
        _counters[key] += value


def set_gauge(name: str, value: float, labels: dict[str, str] | None = None) -> None:
    key = (name, _labels(labels))
    with _lock:
        _gauges[key] = value


def observe_http(method: str, route: str, status: int, seconds: float) -> None:
    inc(
        "ros_http_requests_total",
        {"method": method, "route": route, "status": str(status)},
    )
    key = ("ros_http_request_duration_seconds", _labels({"method": method, "route": route}))
    with _lock:
        hist = _histograms.setdefault(
            key,
            {"buckets": [0 for _ in BUCKETS], "sum": 0.0, "count": 0},
        )
        hist["sum"] += seconds
        hist["count"] += 1
        for index, boundary in enumerate(BUCKETS):
            if seconds <= boundary:
                hist["buckets"][index] += 1


def _escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace("\n", "\\n").replace('"', '\\"')


def _series(name: str, labels: tuple[tuple[str, str], ...], value: float) -> str:
    if not labels:
        return f"{name} {value:g}"
    body = ",".join(f'{key}="{_escape(val)}"' for key, val in labels)
    return f"{name}{{{body}}} {value:g}"


def render_prometheus() -> str:
    with _lock:
        counters = dict(_counters)
        gauges = dict(_gauges)
        histograms = {key: {**value, "buckets": list(value["buckets"])} for key, value in _histograms.items()}

    lines: list[str] = []
    lines.append("# HELP ros_uptime_seconds Process uptime in seconds.")
    lines.append("# TYPE ros_uptime_seconds gauge")
    lines.append(f"ros_uptime_seconds {time.time() - _started:g}")

    by_name: dict[str, list[tuple[tuple[tuple[str, str], ...], float]]] = defaultdict(list)
    for (name, labels), value in counters.items():
        by_name[name].append((labels, value))
    for name in sorted(by_name):
        lines.append(f"# TYPE {name} counter")
        for labels, value in sorted(by_name[name]):
            lines.append(_series(name, labels, value))

    gauges_by_name: dict[str, list[tuple[tuple[tuple[str, str], ...], float]]] = defaultdict(list)
    for (name, labels), value in gauges.items():
        gauges_by_name[name].append((labels, value))
    for name in sorted(gauges_by_name):
        lines.append(f"# TYPE {name} gauge")
        for labels, value in sorted(gauges_by_name[name]):
            lines.append(_series(name, labels, value))

    hist_by_name: dict[str, list[tuple[tuple[tuple[str, str], ...], dict]]] = defaultdict(list)
    for (name, labels), value in histograms.items():
        hist_by_name[name].append((labels, value))
    for name in sorted(hist_by_name):
        lines.append(f"# TYPE {name} histogram")
        for labels, hist in sorted(hist_by_name[name]):
            for boundary, count in zip(BUCKETS, hist["buckets"]):
                lines.append(
                    _series(f"{name}_bucket", labels + (("le", str(boundary)),), count)
                )
            lines.append(_series(f"{name}_bucket", labels + (("le", "+Inf"),), hist["count"]))
            lines.append(_series(f"{name}_sum", labels, hist["sum"]))
            lines.append(_series(f"{name}_count", labels, hist["count"]))

    return "\n".join(lines) + "\n"


def access_log(entry: dict) -> None:
    access_logger.info(json.dumps(entry, ensure_ascii=False, separators=(",", ":")))

from __future__ import annotations


def test_twin_context_exposes_marked_video_sources(client, admin_headers, site_id):
    data = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()
    sources = data["video_sources"]
    assert sources, "演示库应至少有视频通道台账"
    simulated = [item for item in sources if item["simulated"]]
    assert simulated, "演示库的坝顶球机应带同源回放"
    for item in simulated:
        assert item["url"].startswith("/video-gauge/")
        assert item["url_kind"] == "demo-replay"
        assert "非现场实时" in item["label"]
    for item in sources:
        if not item["simulated"]:
            # 没有回放文件的通道不能拼出可播地址，也不能冒充在线
            assert item["url"] == ""
            assert item["label"] == "未接入实时流"


def test_twin_flood_propagation_uses_release_and_marks_simulation(client, admin_headers, site_id):
    res = client.get(f"/api/twin/flood?site_id={site_id}&release_m3s=180&sections=10", headers=admin_headers)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["available"] is True
    assert body["simulated"] is True
    assert body["model"] == "simplified-kinematic-v1"
    assert "不得作为调度依据" in body["decision_note"] or "不用于" in body["decision_note"]

    sections = body["sections"]
    assert len(sections) == 10
    assert sections[0]["distance_m"] == 0
    assert sections[0]["arrival_min"] == 0
    arrivals = [item["arrival_min"] for item in sections]
    assert arrivals == sorted(arrivals), "洪峰到达时间必须沿程递增"
    depths = [item["peak_depth_m"] for item in sections]
    assert depths[0] > 0
    assert depths[-1] <= depths[0], "沿程衰减后水深不应变大"
    assert body["summary"]["front_speed_kmh"] > 0


def test_twin_flood_without_curve_or_release_is_explicit(client, admin_headers, site_id):
    # 演示库有泄流曲线，所以这里用 0 流量模拟“没有可推进的泄流”
    body = client.get(f"/api/twin/flood?site_id={site_id}&release_m3s=0", headers=admin_headers).json()
    assert body["simulated"] is True
    if body["available"]:
        # 0 流量被当成“未指定”，回退到当前泄流能力；口径必须写清楚
        assert body["release_m3s"] > 0
        assert body["release_source"] == "rating-curve"
    else:
        assert body["reason"]


def test_twin_control_sandbox_closes_loop_without_dispatch(client, admin_headers, site_id):
    orders_before = len(client.get(f"/api/dispatch/orders?site_id={site_id}", headers=admin_headers).json())
    fixed = client.get(
        f"/api/twin/control/rehearse?site_id={site_id}&target_level=183&duration_min=10&mode=fixed&opening_pct=50",
        headers=admin_headers,
    ).json()
    initial = fixed["scenario"]["initial_level_m"]

    body = client.get(
        f"/api/twin/control/rehearse?site_id={site_id}&target_level={initial + 0.30}&duration_min=30&mode=closed",
        headers=admin_headers,
    )
    assert body.status_code == 200, body.text
    data = body.json()
    assert data["configured"] is True, data.get("reason")
    assert data["simulated"] is True
    assert data["dispatched"] is False
    assert data["command_id"] is None
    steps = data["steps"]
    assert len(steps) >= 5
    assert steps[0]["t_min"] == 1
    assert all(0 <= step["opening_pct"] <= 100 for step in steps)
    # 目标高于当前水位 → 控制器应关小闸门；目标低于当前水位 → 应开大。
    high_target = client.get(
        f"/api/twin/control/rehearse?site_id={site_id}&target_level={initial + 0.3}&duration_min=30&mode=closed",
        headers=admin_headers,
    ).json()
    low_target = client.get(
        f"/api/twin/control/rehearse?site_id={site_id}&target_level={initial - 0.3}&duration_min=30&mode=closed",
        headers=admin_headers,
    ).json()
    high_mean = sum(step["opening_pct"] for step in high_target["steps"]) / len(high_target["steps"])
    low_mean = sum(step["opening_pct"] for step in low_target["steps"]) / len(low_target["steps"])
    assert low_mean > high_mean + 1, "水位高于目标时应开大闸门"
    assert "不生成调度指令" in data["decision_note"]

    orders_after = len(client.get(f"/api/dispatch/orders?site_id={site_id}", headers=admin_headers).json())
    assert orders_after == orders_before, "沙盘不能生成调度指令"


def test_twin_control_sandbox_fixed_mode_holds_opening(client, admin_headers, site_id):
    data = client.get(
        f"/api/twin/control/rehearse?site_id={site_id}&target_level=183&duration_min=20&mode=fixed&opening_pct=60",
        headers=admin_headers,
    ).json()
    assert data["configured"] is True, data.get("reason")
    assert data["scenario"]["mode"] == "fixed"
    assert all(abs(step["opening_pct"] - 60) < 0.01 for step in data["steps"])


def test_twin_control_sandbox_rejects_bad_mode(client, admin_headers, site_id):
    res = client.get(
        f"/api/twin/control/rehearse?site_id={site_id}&target_level=183&mode=feedback",
        headers=admin_headers,
    )
    assert res.status_code == 422


def test_sandbox_zero_inflow_is_not_reported_as_zero(monkeypatch):
    """反推不出正入库时不能补零：面板上的「入库 0 m³/s」会被当成真值。"""
    import math

    from app.services import balance, control_sandbox

    monkeypatch.setattr(
        balance,
        "reverse_inflow",
        lambda db, site, hours=6: {
            "available": True,
            "points": [{"inflow_m3s": 0.0}, {"inflow_m3s": 0.0}, {"inflow_m3s": 1.2}],
            "summary": {"mean_inflow_m3s": 0.4},
            "suspect_intervals": [],
        },
    )
    inflow, source, warnings = control_sandbox._inflow(None, None, None)
    assert math.isnan(inflow), "零入库应退回平稳假设，而不是当成 0 推演"
    assert source == "steady-assumption-zero"
    assert any("入库" in warning for warning in warnings)


def test_sandbox_manual_inflow_wins(monkeypatch):
    from app.services import control_sandbox

    inflow, source, warnings = control_sandbox._inflow(None, None, 12.5)
    assert (inflow, source, warnings) == (12.5, "manual", [])

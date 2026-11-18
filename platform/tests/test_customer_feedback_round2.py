"""客户第二轮反馈：特征水位分层库容、测压管几何、闸门几何与量水堰。"""

from __future__ import annotations

from app.models import Weir
from app.services.weir import flow_m3s


def test_reference_levels_and_capacity_layers(client, admin_headers, site_id):
    derived = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()["derived"]
    levels = {row["key"] for row in derived["reference_levels"]}
    # 演示库登记了防洪高水位，六级特征水位都要出现
    assert {"dead_level", "flood_limit_level", "normal_level", "flood_high_level", "design_flood_level", "check_flood_level"} <= levels
    layers = {row["key"]: row for row in derived["capacity_layers"]}
    assert set(layers) == {"dead", "utilization", "flood", "regulation"}
    assert layers["dead"]["configured"] is True
    assert layers["utilization"]["volume_wan_m3"] > 0
    # 汛限=正常蓄水位时，兴利库容截止到正常蓄水位，不能为负
    assert layers["utilization"]["volume_wan_m3"] > 0
    assert isinstance(derived["current_vs_normal_storage_wan_m3"], (int, float))


def test_phreatic_points_carry_pipe_geometry_and_warn_elevation(client, admin_headers, site_id):
    safety = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()["safety"]
    sections = safety["sections"]
    assert len(sections) >= 2, "演示库应带两个断面，用于多面浸润线"
    for section in sections:
        assert len(section["points"]) >= 3, f"{section['section']['name']} 测点不足"
    points = sections[0]["points"]
    for point in points:
        assert point["pipe_top_elevation"] is not None
        assert point["pipe_bottom_elevation"] is not None
        assert point["water_depth_m"] is not None
        assert point["pipe_top_elevation"] > point["pipe_bottom_elevation"]
        # 预警高程 = 测点高程 + 阈值/γw；每根管都要有绝对阈值规则
        assert point["warn_elevation"] is not None
        assert point["warn_elevation"] > point["elevation"]
        assert point["warn_pressure_kpa"] == 120.0


def test_gate_stations_have_geometry(client, admin_headers, site_id):
    stations = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()["stations"]
    gates = [item for item in stations if item["metric"] == "gate"]
    assert len(gates) >= 4, "四孔闸门都要有开度测站"
    assert {item["gate_no"] for item in gates} >= {"1", "2", "3", "4"}
    for gate in gates:
        assert gate["sill_elevation"] is not None
        assert gate["opening_max_m"] is not None
        assert gate["sill_elevation"] + gate["opening_max_m"] <= gate["sill_elevation"] + gate["gate_height_m"]


def test_weir_snapshot_computes_flow(client, admin_headers, site_id):
    body = client.get(f"/api/twin/weir?site_id={site_id}", headers=admin_headers).json()
    assert body["configured"] is True
    assert body["available"] is True
    assert body["weir"]["weir_type"] == "v90"
    assert body["weir"]["calibrated"] is False
    assert body["head_m"] > 0
    assert body["flow_ls"] > 0
    assert body["threshold"]["flow_ls"] > 0


def test_weir_flow_formula_and_unconfigured_branches():
    v90 = Weir(weir_type="v90", crest_elevation=166.0, coefficient=1.4)
    assert abs(flow_m3s(v90, 0.1) - 1.4 * 0.1 ** 2.5) < 1e-9
    assert flow_m3s(v90, 0) == 0.0
    assert flow_m3s(v90, None) == 0.0

    rect = Weir(weir_type="rect", crest_elevation=166.0, notch_width_m=1.2, coefficient=1.84)
    assert abs(flow_m3s(rect, 0.1) - 1.84 * 1.2 * 0.1 ** 1.5) < 1e-9

    # 梯形堰暂不支持：返回 None，页面按未配置展示
    assert flow_m3s(Weir(weir_type="trapezoid"), 0.1) is None
    # 矩形堰缺堰宽同样不能算
    assert flow_m3s(Weir(weir_type="rect"), 0.1) is None


def test_gnss_network_has_bases_monitors_and_components(client, admin_headers, site_id):
    body = client.get(f"/api/safety/deformation?site_id={site_id}", headers=admin_headers).json()
    assert body["available"] is True
    assert body["base_count"] == 2
    assert body["monitor_count"] >= 3
    points = {item["role"]: [] for item in body["points"]}
    for item in body["points"]:
        points.setdefault(item["role"], []).append(item)
    for base in points.get("base", []):
        assert base["status"] == "base"
        assert base["resultant_mm"] is None
    for monitor in points.get("monitor", []):
        assert monitor["east_mm"] is not None
        assert monitor["north_mm"] is not None
        assert monitor["up_mm"] is not None
        assert monitor["resultant_mm"] is not None
        expected = (monitor["east_mm"] ** 2 + monitor["north_mm"] ** 2 + monitor["up_mm"] ** 2) ** 0.5
        assert abs(monitor["resultant_mm"] - expected) < 0.05, "合位移必须与三分量自洽"
        assert monitor["base_code"]
        assert monitor["threshold_mm"] == 10.0


def test_twin_station_payload_exposes_gnss_components(client, admin_headers, site_id):
    stations = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()["stations"]
    gnss = [item for item in stations if item["metric"] == "displacement"]
    assert len(gnss) >= 5
    monitors = [item for item in gnss if item["gnss_role"] == "monitor"]
    assert monitors
    for item in monitors:
        assert set(item["components"]) == {"e", "n", "u"}
        assert item["gnss_base_code"]


def _docx_text(content: bytes) -> str:
    import io

    from docx import Document

    document = Document(io.BytesIO(content))
    parts = [paragraph.text for paragraph in document.paragraphs]
    for table in document.tables:
        for row in table.rows:
            for cell in row.cells:
                parts.append(cell.text)
    return "\n".join(parts)


def test_single_object_and_combined_reports(client, admin_headers, site_id):
    from datetime import timedelta

    from app.config import platform_now

    stations = client.get(f"/api/twin/context?site_id={site_id}", headers=admin_headers).json()["stations"]
    water = next(item for item in stations if item["metric"] == "water_level")
    pore = next(item for item in stations if item["metric"] == "pore_pressure")
    end = platform_now()
    start = end - timedelta(days=2)
    params = f"site_id={site_id}&station_id={water['id']}&start={start.isoformat()}&end={end.isoformat()}"
    single = client.get(f"/api/reports/object.docx?{params}", headers=admin_headers)
    assert single.status_code == 200, single.text
    assert single.content[:2] == b"PK"
    assert "wordprocessingml" in single.headers["content-type"]

    combined = client.get(
        f"/api/reports/combined.docx?site_id={site_id}&station_ids={water['id']},{pore['id']}&start={start.isoformat()}&end={end.isoformat()}",
        headers=admin_headers,
    )
    assert combined.status_code == 200, combined.text
    assert combined.content[:2] == b"PK"
    assert len(combined.content) > 10000, "组合报告应包含表格与过程线图"
    single_text = _docx_text(single.content)
    assert water["name"] in single_text
    assert "测站基本信息" in single_text
    assert "蓄量与特征库容" in single_text, "水位站报告应引用派生量快照"
    assert "剩余调蓄" in single_text
    combined_text = _docx_text(combined.content)
    assert "统一时间轴" in combined_text
    assert pore["name"] in combined_text


def test_combined_report_rejects_foreign_station(client, admin_headers, site_id):
    from datetime import timedelta

    from app.config import platform_now

    end = platform_now()
    start = end - timedelta(days=1)
    res = client.get(
        f"/api/reports/combined.docx?site_id={site_id}&station_ids=999999&start={start.isoformat()}&end={end.isoformat()}",
        headers=admin_headers,
    )
    assert res.status_code == 404


def test_derived_snapshots_are_stored_and_queryable(client, admin_headers, site_id):
    from datetime import timedelta

    from app.config import platform_now

    now = platform_now()
    start = (now - timedelta(days=1)).isoformat()
    end = (now + timedelta(hours=1)).isoformat()
    body = client.get(f"/api/derived/history?site_id={site_id}&start={start}&end={end}", headers=admin_headers).json()
    assert body["available"] is True
    snapshot = body["snapshots"][-1]
    assert snapshot["level"] is not None
    assert snapshot["storage_wan_m3"] is not None
    keys = {row["key"] for row in snapshot["capacity_layers"]}
    assert {"dead", "utilization", "flood", "regulation"} <= keys
    assert {row["key"] for row in snapshot["reference_levels"]} >= {"dead_level", "normal_level"}

    at = client.get(f"/api/derived/at?site_id={site_id}&at={now.isoformat()}", headers=admin_headers).json()
    assert at["available"] is True
    assert at["snapshot"]["level"] == snapshot["level"]


def test_snapshot_capture_is_idempotent_per_hour(client, admin_headers, site_id):
    from app.db import SessionLocal
    from app.models import Site
    from app.services import snapshot

    with SessionLocal() as db:
        site = db.get(Site, site_id)
        first = snapshot.capture(db, site)
        second = snapshot.capture(db, site)
        db.commit()
        assert first is not None and second is not None
        assert first.id == second.id


def test_gate_single_hole_flow(client, admin_headers, site_id):
    from app.services.gate_flow import orifice_flow

    # Q = μ·b·a·√(2gH)
    expected = 0.62 * 10.5 * 1.2 * (2 * 9.80665 * 1.1) ** 0.5
    assert abs(orifice_flow(10.5, 1.2, 1.1, 0.62) - expected) < 1e-9
    assert orifice_flow(None, 1.2, 1.1, 0.62) is None
    assert orifice_flow(10.5, 1.2, 1.1, None) is None
    assert orifice_flow(10.5, 0, 1.1, 0.62) is None

    body = client.get(f"/api/twin/gate?site_id={site_id}", headers=admin_headers).json()
    assert body["available"] is True
    assert body["upstream_level_m"] is not None
    gates = body["gates"]
    assert len(gates) >= 4
    for gate in gates:
        assert gate["opening_pct"] is not None
        assert gate["open_height_m"] is not None
        assert gate["flow_m3s"] is not None, f"{gate['gate_no']} 孔有完整孔口参数时应计算流量"
        assert gate["open_elevation"] == round(gate["sill_elevation"] + gate["open_height_m"], 3)
    assert body["computed_total_m3s"] > 0


def test_deformation_report_docx(client, admin_headers, site_id):
    from datetime import timedelta

    from app.config import platform_now

    end = platform_now()
    start = end - timedelta(days=7)
    res = client.get(
        f"/api/reports/deformation.docx?site_id={site_id}&start={start.isoformat()}&end={end.isoformat()}",
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    assert res.content[:2] == b"PK"
    text = _docx_text(res.content)
    assert "GNSS 变形监测报告" in text
    assert "监测网概况" in text
    assert "东向位移" in text and "垂向位移" in text
    assert "QS-GNSS-01" in text

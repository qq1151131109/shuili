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
    assert sections, "演示库应带主坝断面"
    points = sections[0]["points"]
    assert len(points) >= 3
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

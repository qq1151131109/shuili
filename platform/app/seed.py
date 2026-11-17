"""演示种子数据：一个水库、七类测站、五条预警规则、六个巡检点、七天观测。"""

from __future__ import annotations

import json
import math
import random
from datetime import date, datetime, timedelta
from pathlib import Path

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from .config import settings, platform_now
from .models import (
    Alarm,
    AlarmRule,
    Asset,
    CalloutRecord,
    DamSection,
    DikeSegment,
    DischargeCurve,
    DispatchOrder,
    ForecastParameter,
    DispatchPlan,
    DutyShift,
    EcologicalFlowSetting,
    EmergencyEvent,
    GateOperation,
    GaugeCalibration,
    GaugeReading,
    DisposalRecord,
    EmergencyResource,
    InspectionPoint,
    InspectionRecord,
    InspectionRoute,
    InspectionTask,
    KnowledgeDoc,
    MaintenanceOrder,
    ManagementRecord,
    Measurement,
    PlatformCheckPlan,
    PlatformCheckRun,
    ReleaseRecord,
    RiskSource,
    SafetyAppraisal,
    ServiceContract,
    Site,
    SparePart,
    Station,
    StationInstrument,
    SupplyPlan,
    User,
    VideoChannel,
    Weir,
)
from .security import hash_password
from .services.capacity import seed_demo_capacity_curve
from .services.ingest import ingest_one
from .services.rainfall_forecast import seed_demo_forecast
from .services.snapshot import capture as capture_snapshot

random.seed(20261026)

# 演示站址使用真实青山湖库区（临安）坐标，离线底图 qingshan-basemap.geojson 与此对应。
DEMO_SITE_LON = 119.798611
DEMO_SITE_LAT = 30.2475
DEMO_SITE_OLD = (119.95, 30.25)
DEMO_STATION_OFFSETS = {
    "QS-WL-UP": (-0.0036, 0.0025),
    "QS-WL-DOWN": (0.0044, -0.0035),
    "QS-RG": (0.0004, 0.0008),
    "QS-RG-02": (-0.0022, -0.0013),
    "QS-RG-03": (0.0037, -0.0024),
    "QS-PZ-01": (0.0006, -0.0007),
    "QS-PZ-02": (0.0010, -0.0011),
    "QS-PZ-03": (0.0012, -0.0016),
    "QS-GNSS-01": (0.0012, 0.0015),
    "QS-VIDEO-01": (-0.0001, 0.0011),
    "QS-GATE-01": (0.0014, -0.0001),
    "QS-GATE-02": (0.0016, -0.0003),
    "QS-GATE-03": (0.0018, -0.0005),
    "QS-GATE-01-L": (0.0015, -0.0002),
    "QS-Q-OUT": (0.0048, -0.0028),
}
# 多站雨量与出库流量测站：新库直接种入，旧演示库由 _seed_hydrology_stations 补齐。
HYDROLOGY_STATION_DEFS = [
    ("QS-RG-02", "3120010009", "库区雨量站", "rainfall", "rainfall", "mm", "翻斗式雨量计", 0.0, 300.0, "±4%"),
    ("QS-RG-03", "3120010010", "下游雨量站", "rainfall", "rainfall", "mm", "翻斗式雨量计", 0.0, 300.0, "±4%"),
    ("QS-Q-OUT", "3120010011", "出库流量站", "flow", "flow", "m³/s", "雷达流速仪", 0.0, 300.0, "±5%"),
]
# 溢洪道三孔闸门：孔号用于启闭顺序与操作票归属；荷重是启闭机唯一另有传感器的量。
# 启闭状态、限位、备用电源暂无现场传感器，平台按开度变化推算状态并在页面标注来源。
DEMO_GATE_STATIONS = [
    ("QS-GATE-01", "3120010008", "1 号孔闸门", "gate", "%", "闸门开度仪", 0.0, 100.0, "±1%FS", "1"),
    ("QS-GATE-02", "3120010013", "2 号孔闸门", "gate", "%", "闸门开度仪", 0.0, 100.0, "±1%FS", "2"),
    ("QS-GATE-03", "3120010014", "3 号孔闸门", "gate", "%", "闸门开度仪", 0.0, 100.0, "±1%FS", "3"),
    ("QS-GATE-04", "3120010016", "4 号孔闸门", "gate", "%", "闸门开度仪", 0.0, 100.0, "±1%FS", "4"),
    ("QS-GATE-01-L", "3120010015", "1 号孔启闭机荷重", "gate_load", "kN", "荷重传感器", 0.0, 300.0, "±1%FS", "1"),
]
# 闸门几何：坎高程与三维场景 gateSillY(22.4)=182.0 m 同源；最大开高按演示场景提升量取 3.2 m。
DEMO_GATE_GEOMETRY = {
    "sill_elevation": 182.0,
    "gate_height_m": 5.3,
    "gate_width_m": 10.5,
    "opening_max_m": 3.2,
    # 平板闸孔常用流量系数，演示取 0.62；现场应标注定值
    "gate_coefficient": 0.62,
}
DEMO_INSPECTION_OFFSETS = [
    (0.0002, 0.0010),
    (-0.0006, 0.0004),
    (0.0008, -0.0010),
    (0.0016, 0.0006),
    (0.0012, -0.0004),
    (0.0009, -0.0016),
    (0.0040, -0.0020),
    (0.0060, -0.0025),
]
DEMO_DIKE_OFFSETS = [(0.0012, -0.0018), (0.0020, -0.0016), (0.0028, -0.0012)]
DEMO_RISK_OFFSETS = [
    (0.0008, -0.0010),
    (0.0005, -0.0008),
    (0.0022, -0.0016),
    (0.0015, 0.0008),
    (0.0002, 0.0012),
    (0.0018, -0.0012),
]


def seed_if_empty(db: Session) -> bool:
    if db.scalars(select(User)).first() is not None:
        if not settings.seed_demo:
            return False
        site = db.scalars(select(Site).order_by(Site.id)).first()
        if site is not None:
            _backfill_demo_last_seen(db, site)
            _repair_demo_geometry(db, site)
            _seed_hydrology_stations(db, site)
            _seed_dam_section(db, site)
            _seed_forecast_parameters(db, site)
            _seed_operations(db, site)
            _seed_video_gauge(db, site)
            _seed_gate_operations(db, site)
            _seed_gate_alarm_rules(db, site)
            _seed_gate_maintenance(db, site)
            _backfill_demo_gate_records(db, site)
            _seed_dispatch(db, site)
            _seed_duty(db, site)
            _seed_emergency(db, site)
            _seed_supply(db, site)
            seed_demo_capacity_curve(db, site)
            seed_demo_forecast(db, site)
            capture_snapshot(db, site)
            db.commit()
        return False
    if not settings.seed_demo:
        _bootstrap_production(db)
        return True
    _seed(db)
    site = db.scalars(select(Site).order_by(Site.id)).first()
    if site is not None:
        _seed_dam_section(db, site)
        _seed_forecast_parameters(db, site)
        seed_demo_capacity_curve(db, site)
        seed_demo_forecast(db, site)
        capture_snapshot(db, site)
        db.commit()
    return True


def _seed_forecast_parameters(db: Session, site: Site) -> None:
    """演示库给一套未率定的 SCS-CN 参数，页面明确标注未率定。"""
    exists = db.scalars(
        select(ForecastParameter.id).where(ForecastParameter.site_id == site.id)
    ).first()
    if exists is not None:
        return
    # 兄弟水库用略有差异的参数，避免多库对比时三座水库曲线完全重合
    profile = {
        "DEMO-LF": {"runoff_coeff": 0.62, "curve_number": 78, "baseflow_m3s": 0.8},
        "DEMO-ST": {"runoff_coeff": 0.48, "curve_number": 85, "baseflow_m3s": 1.6},
    }.get(site.code, {"runoff_coeff": 0.55, "curve_number": 82, "baseflow_m3s": 1.2})
    db.add(
        ForecastParameter(
            site_id=site.id,
            model="scs_cn",
            runoff_coeff=profile["runoff_coeff"],
            curve_number=profile["curve_number"],
            initial_abstraction_ratio=0.2,
            pa_max_mm=60.0,
            pa_decay_k=0.9,
            baseflow_m3s=profile["baseflow_m3s"],
            calibrated=False,
            note="演示参数，未用实测场次率定；页面按未率定提示。",
        )
    )
    db.flush()


DEMO_DAM_SECTIONS = [
    {
        "code": "DM-0+120",
        "name": "主坝 0+120 断面",
        "chainage_m": 120.0,
        "crest_elevation": 188.0,
        # 演示设计浸润线：只作对比基准，不是设计图纸成果。
        "design_phreatic": [
            {"offset_m": 0.0, "elevation": 184.4},
            {"offset_m": 8.0, "elevation": 182.6},
            {"offset_m": 16.0, "elevation": 180.9},
            {"offset_m": 24.0, "elevation": 178.6},
            {"offset_m": 32.0, "elevation": 175.2},
        ],
        "note": "演示断面：高程、沿断面位置与设计浸润线均为演示值，不是测绘或设计成果。",
        "stations": [
            ("QS-PZ-01", "3120010004", "渗压计1", 173.0, 8.0, 188.5, 168.0, 0.0),
            ("QS-PZ-02", "3120010005", "渗压计2", 172.0, 16.0, 188.5, 168.0, 1.3),
            ("QS-PZ-03", "3120010012", "渗压计3", 171.0, 24.0, 188.5, 168.0, 2.4),
        ],
    },
    {
        "code": "DM-0+240",
        "name": "主坝 0+240 断面",
        "chainage_m": 240.0,
        "crest_elevation": 188.0,
        "design_phreatic": [
            {"offset_m": 0.0, "elevation": 184.0},
            {"offset_m": 8.0, "elevation": 182.2},
            {"offset_m": 16.0, "elevation": 180.4},
            {"offset_m": 24.0, "elevation": 178.0},
            {"offset_m": 32.0, "elevation": 174.6},
        ],
        "note": "演示断面：用于验证多断面浸润线切换，不是测绘或设计成果。",
        "stations": [
            ("QS-PZ-04", "3120010024", "渗压计4", 174.0, 8.0, 188.5, 168.0, 2.9),
            ("QS-PZ-05", "3120010025", "渗压计5", 173.0, 16.0, 188.5, 168.0, 3.7),
            ("QS-PZ-06", "3120010026", "渗压计6", 172.0, 24.0, 188.5, 168.0, 4.5),
        ],
    },
]

# 兼容旧引用：默认断面/测点仍指第一个断面
DEMO_DAM_SECTION = DEMO_DAM_SECTIONS[0]
DEMO_SECTION_STATIONS = [
    (code, elevation, offset, top, bottom)
    for code, _telemetry, _name, elevation, offset, top, bottom, _shift in DEMO_DAM_SECTION["stations"]
]


def _ensure_demo_piezometer(
    db: Session,
    site: Site,
    existing: dict[str, Station],
    definition: tuple[str, str, str, float, float, float, float, float],
    now,
) -> Station:
    """按断面定义补齐渗压测站；新建时回填 7 天观测。"""
    code, telemetry, name, _elevation, _offset, _top, _bottom, shift = definition
    station = existing.get(code)
    if station is not None:
        return station
    offset_lon, offset_lat = DEMO_STATION_OFFSETS.get(code, (0.0012, -0.0016))
    station = Station(
        site_id=site.id,
        code=code,
        telemetry_code=telemetry,
        name=name,
        type="piezometer",
        metric="pore_pressure",
        unit="kPa",
        model="振弦式渗压计",
        manufacturer="演示厂商",
        range_min=0.0,
        range_max=350.0,
        accuracy="±0.5%FS",
        status="online",
        last_seen_at=now,
        install_date=date(2024, 3, 1),
        lon=round((site.lon or DEMO_SITE_LON) + offset_lon, 6),
        lat=round((site.lat or DEMO_SITE_LAT) + offset_lat, 6),
    )
    db.add(station)
    db.flush()
    existing[code] = station
    for hour_offset in range(7 * 24, 0, -1):
        ts = (now - timedelta(hours=hour_offset)).replace(minute=0, second=0, microsecond=0)
        phase = 2 * math.pi * (ts.hour / 24)
        value = round(max(0.0, 96.0 + 5.0 * math.sin(phase / 3 + shift) + random.uniform(-0.6, 0.6)), 3)
        db.add(
            Measurement(
                site_id=site.id,
                station_id=station.id,
                metric="pore_pressure",
                ts=ts,
                value=value,
                quality="ok",
                source="seed",
            )
        )
    return station


def _seed_dam_section(db: Session, site: Site) -> None:
    """补齐演示断面与渗压测点（每个断面 3 根测压管），支持多断面浸润线。"""
    now = platform_now()
    if site.code == "QS001" and site.flood_high_level is None:
        # 旧演示库补防洪高水位；新库在 _seed 里已写入。
        site.flood_high_level = 186.0
    existing = {
        station.code: station for station in db.scalars(select(Station).where(Station.site_id == site.id)).all()
    }
    for section_def in DEMO_DAM_SECTIONS:
        section = db.scalars(
            select(DamSection).where(DamSection.site_id == site.id, DamSection.code == section_def["code"])
        ).first()
        if section is None:
            section = DamSection(
                site_id=site.id,
                code=section_def["code"],
                name=section_def["name"],
                chainage_m=section_def["chainage_m"],
                crest_elevation=section_def["crest_elevation"],
                design_phreatic=section_def["design_phreatic"],
                note=section_def["note"],
            )
            db.add(section)
            db.flush()
        for definition in section_def["stations"]:
            code, _telemetry, _name, elevation, offset_m, pipe_top, pipe_bottom, _shift = definition
            station = _ensure_demo_piezometer(db, site, existing, definition, now)
            # 只在未配置时写入，避免覆盖现场调整过的断面归属。
            if station.section_id is None:
                station.section_id = section.id
            if station.section_offset_m is None:
                station.section_offset_m = offset_m
            if station.elevation is None:
                station.elevation = elevation
            if station.pipe_top_elevation is None:
                station.pipe_top_elevation = pipe_top
            if station.pipe_bottom_elevation is None:
                station.pipe_bottom_elevation = pipe_bottom
            # 每根测压管都要有绝对阈值规则，详情卡才能给出“预警高程”。
            has_rule = db.scalars(
                select(AlarmRule.id).where(
                    AlarmRule.site_id == site.id,
                    AlarmRule.station_id == station.id,
                    AlarmRule.metric == "pore_pressure",
                    AlarmRule.rule_type == "threshold",
                ).limit(1)
            ).first()
            if has_rule:
                continue
            db.add(
                AlarmRule(
                    site_id=site.id,
                    station_id=station.id,
                    metric="pore_pressure",
                    operator="ge",
                    threshold_a=120.0,
                    level=2,
                    name=f"{station.name}渗压超限",
                    message_template="{station} 渗压 {value}kPa 超过 {threshold}kPa，请核查",
                    cooldown_minutes=60,
                    rule_type="threshold",
                )
            )
    db.flush()


def _seed_hydrology_stations(db: Session, site: Site) -> None:
    """旧演示库补齐多站雨量与出库流量测站，并回填 7 天观测。"""
    existing = {
        station.code: station
        for station in db.scalars(select(Station).where(Station.site_id == site.id)).all()
    }
    now = platform_now()
    created: list[Station] = []
    for code, telemetry, name, stype, metric, unit, model, rmin, rmax, acc in HYDROLOGY_STATION_DEFS:
        if code in existing:
            continue
        offset_lon, offset_lat = DEMO_STATION_OFFSETS.get(code, (0.0, 0.0))
        station = Station(
            site_id=site.id,
            code=code,
            telemetry_code=telemetry,
            name=name,
            type=stype,
            metric=metric,
            unit=unit,
            model=model,
            manufacturer="演示厂商",
            range_min=rmin,
            range_max=rmax,
            accuracy=acc,
            status="online",
            last_seen_at=now,
            install_date=date(2024, 3, 1),
            lon=round((site.lon or DEMO_SITE_LON) + offset_lon, 6),
            lat=round((site.lat or DEMO_SITE_LAT) + offset_lat, 6),
        )
        db.add(station)
        db.flush()
        existing[code] = station
        created.append(station)
    for station in created:
        has_rows = db.scalars(
            select(Measurement.id).where(Measurement.station_id == station.id).limit(1)
        ).first()
        if has_rows:
            continue
        for hour_offset in range(7 * 24, 0, -1):
            ts = (now - timedelta(hours=hour_offset)).replace(minute=0, second=0, microsecond=0)
            phase = 2 * math.pi * (ts.hour / 24)
            if station.metric == "rainfall":
                factor = 1.15 if station.code == "QS-RG-02" else 0.85
                value = 0.0 if random.random() < 0.82 else round(random.uniform(0.4, 8.0) * factor, 1)
            else:
                value = round(max(0.0, 2.2 + 1.1 * math.sin(phase / 3 + 0.4) + random.uniform(-0.15, 0.15)), 3)
            db.add(
                Measurement(
                    site_id=site.id,
                    station_id=station.id,
                    metric=station.metric,
                    ts=ts,
                    value=value,
                    quality="ok",
                    source="seed",
                )
            )
    if created:
        db.flush()
    _ensure_gate_stations(db, site)
    _ensure_weir(db, site)
    _ensure_gnss_network(db, site)


DEMO_GNSS_STATIONS = [
    # 行业做法：至少 2 个稳定基点 + 3 个监测点；基准点选两岸稳定基岩，监测点布在坝顶与马道。
    ("QS-GNSS-B1", "3120010020", "GNSS 基点1（左岸）", "base", "", 25.5, (-0.0042, 0.0016)),
    ("QS-GNSS-B2", "3120010021", "GNSS 基点2（右岸）", "base", "", 12.0, (0.0048, -0.0018)),
    ("QS-GNSS-01", "3120010006", "坝顶 GNSS 监测点1", "monitor", "QS-GNSS-B1", 3.2, (0.0012, 0.0015)),
    ("QS-GNSS-02", "3120010022", "坝顶 GNSS 监测点2", "monitor", "QS-GNSS-B1", 3.2, (-0.0012, -0.0014)),
    ("QS-GNSS-03", "3120010023", "马道 GNSS 监测点", "monitor", "QS-GNSS-B2", 2.6, (0.0026, -0.0020)),
]


def _ensure_gnss_network(db: Session, site: Site) -> None:
    """补齐 GNSS 变形监测网（2 基点 + 3 监测点）与三分量观测。

    分量口径按行业习惯用东/北/垂（E/N/U，mm，正值向东/北/向上），
    合位移仍写 displacement，分量写 displacement_e/n/u。
    """
    if site.code != "QS001":
        return
    now = platform_now()
    existing = {
        station.code: station
        for station in db.scalars(select(Station).where(Station.site_id == site.id)).all()
    }
    created: list[Station] = []
    for code, telemetry, name, role, base_code, antenna, (offset_lon, offset_lat) in DEMO_GNSS_STATIONS:
        station = existing.get(code)
        if station is None:
            station = Station(
                site_id=site.id,
                code=code,
                telemetry_code=telemetry,
                name=name,
                type="gnss",
                metric="displacement",
                unit="mm",
                model="GNSS 接收机",
                manufacturer="演示厂商",
                range_min=-50.0,
                range_max=50.0,
                accuracy="±3mm",
                status="online",
                last_seen_at=now,
                install_date=date(2024, 5, 1),
                elevation=188.2 if role == "monitor" else None,
                gnss_role=role,
                gnss_base_code=base_code,
                antenna_height_m=antenna,
                lon=round((site.lon or DEMO_SITE_LON) + offset_lon, 6),
                lat=round((site.lat or DEMO_SITE_LAT) + offset_lat, 6),
            )
            db.add(station)
            db.flush()
            existing[code] = station
            created.append(station)
        else:
            if not (station.gnss_role or "").strip():
                station.gnss_role = role
            if not (station.gnss_base_code or "").strip():
                station.gnss_base_code = base_code
            if station.antenna_height_m is None:
                station.antenna_height_m = antenna
    for station in existing.values():
        if station.metric != "displacement" or (station.gnss_role or "") != "monitor":
            continue
        has_component = db.scalars(
            select(Measurement.id).where(
                Measurement.station_id == station.id,
                Measurement.metric == "displacement_e",
            ).limit(1)
        ).first()
        if has_component:
            continue
        # 演示库原有的单标量位移序列会与三分量冲突：只在来源仍是 seed 时重建，
        # 现场数据不删，改为只补分量（合位移以现场值为准）。
        existing_resultant = db.scalars(
            select(Measurement)
            .where(Measurement.station_id == station.id, Measurement.metric == "displacement")
            .order_by(Measurement.id)
            .limit(1)
        ).first()
        rebuild_resultant = existing_resultant is None or (existing_resultant.source or "seed") == "seed"
        if rebuild_resultant:
            db.execute(
                delete(Measurement).where(
                    Measurement.station_id == station.id,
                    Measurement.metric == "displacement",
                )
            )
        seed = station.code[-1]
        for hour_offset in range(7 * 24, 0, -1):
            ts = (now - timedelta(hours=hour_offset)).replace(minute=0, second=0, microsecond=0)
            phase = 2 * math.pi * (ts.hour / 24)
            shift = {"1": 0.0, "2": 1.1, "3": 2.0}.get(seed, 0.4)
            east = round(1.6 + 0.8 * math.sin(phase / 3 + shift) + random.uniform(-0.15, 0.15), 3)
            north = round(-0.9 + 0.5 * math.sin(phase / 4 + shift + 0.6) + random.uniform(-0.12, 0.12), 3)
            up = round(-1.2 + 0.6 * math.sin(phase / 5 + shift + 1.2) + random.uniform(-0.12, 0.12), 3)
            resultant = round(math.sqrt(east ** 2 + north ** 2 + up ** 2), 3)
            series_rows = [
                ("displacement_e", east),
                ("displacement_n", north),
                ("displacement_u", up),
            ]
            if rebuild_resultant:
                series_rows.insert(0, ("displacement", resultant))
            for metric, value in series_rows:
                db.add(
                    Measurement(
                        site_id=site.id,
                        station_id=station.id,
                        metric=metric,
                        ts=ts,
                        value=value,
                        quality="ok",
                        source="seed",
                    )
                )
    # 每个监测点一条绝对位移阈值规则（合位移 10 mm）；基点不设阈值。
    for station in existing.values():
        if station.metric != "displacement" or (station.gnss_role or "") != "monitor":
            continue
        has_rule = db.scalars(
            select(AlarmRule.id).where(
                AlarmRule.site_id == site.id,
                AlarmRule.station_id == station.id,
                AlarmRule.metric == "displacement",
                AlarmRule.rule_type == "threshold",
            ).limit(1)
        ).first()
        if has_rule:
            continue
        db.add(
            AlarmRule(
                site_id=site.id,
                station_id=station.id,
                metric="displacement",
                operator="ge",
                threshold_a=10.0,
                level=2,
                name=f"{station.name}位移超限",
                message_template="{station} 合位移 {value}mm 超过 {threshold}mm，请核查",
                cooldown_minutes=120,
                rule_type="threshold",
            )
        )
    db.flush()


def _ensure_weir(db: Session, site: Site) -> None:
    """补齐坝后量水堰：堰上水位站、渗流量站、堰体参数与 7 天观测。

    只对演示库 QS001 生效；堰型为 90° 三角堰，系数未现场率定。
    """
    if site.code != "QS001":
        return
    now = platform_now()
    existing = {
        station.code: station
        for station in db.scalars(select(Station).where(Station.site_id == site.id)).all()
    }
    created: list[Station] = []
    definitions = [
        ("QS-SP-WL-01", "3120010017", "量水堰水位", "water_level", "weir_head", "m", "量水堰水位计", 165.8, 167.0, "±5mm", (0.0010, -0.0014)),
        ("QS-SP-01", "3120010018", "坝后渗流量", "flow", "seepage_flow", "L/s", "量水堰流量计", 0.0, 50.0, "±5%FS", (0.0011, -0.0015)),
    ]
    for code, telemetry, name, station_type, metric, unit, model, rmin, rmax, acc, (offset_lon, offset_lat) in definitions:
        station = existing.get(code)
        if station is None:
            station = Station(
                site_id=site.id,
                code=code,
                telemetry_code=telemetry,
                name=name,
                type=station_type,
                metric=metric,
                unit=unit,
                model=model,
                manufacturer="演示厂商",
                range_min=rmin,
                range_max=rmax,
                accuracy=acc,
                status="online",
                last_seen_at=now,
                install_date=date(2024, 6, 1),
                lon=round((site.lon or DEMO_SITE_LON) + offset_lon, 6),
                lat=round((site.lat or DEMO_SITE_LAT) + offset_lat, 6),
            )
            db.add(station)
            db.flush()
            existing[code] = station
            created.append(station)
    weir = db.scalars(select(Weir).where(Weir.site_id == site.id)).first()
    if weir is None:
        weir = Weir(
            site_id=site.id,
            station_id=existing["QS-SP-WL-01"].id,
            name="坝后量水堰",
            weir_type="v90",
            crest_elevation=166.0,
            notch_angle_deg=90.0,
            coefficient=1.4,
            calibrated=False,
            note="90° 三角堰，系数取标准值，未现场率定。",
        )
        db.add(weir)
    elif weir.station_id is None:
        weir.station_id = existing["QS-SP-WL-01"].id
    for station in created:
        has_rows = db.scalars(
            select(Measurement.id).where(Measurement.station_id == station.id).limit(1)
        ).first()
        if has_rows:
            continue
        for hour_offset in range(7 * 24, 0, -1):
            ts = (now - timedelta(hours=hour_offset)).replace(minute=0, second=0, microsecond=0)
            phase = 2 * math.pi * (ts.hour / 24)
            head = round(max(0.03, 0.068 + 0.018 * math.sin(phase / 3 + 0.6) + random.uniform(-0.004, 0.004)), 4)
            value = round(166.0 + head, 3) if station.metric == "weir_head" else round(1.4 * head ** 2.5 * 1000, 2)
            db.add(
                Measurement(
                    site_id=site.id,
                    station_id=station.id,
                    metric=station.metric,
                    ts=ts,
                    value=value,
                    quality="ok",
                    source="seed",
                )
            )
    flow_station = existing.get("QS-SP-01")
    if flow_station is not None:
        has_rule = db.scalars(
            select(AlarmRule.id).where(
                AlarmRule.site_id == site.id,
                AlarmRule.station_id == flow_station.id,
                AlarmRule.metric == "seepage_flow",
            ).limit(1)
        ).first()
        if not has_rule:
            db.add(
                AlarmRule(
                    site_id=site.id,
                    station_id=flow_station.id,
                    metric="seepage_flow",
                    operator="ge",
                    threshold_a=4.0,
                    level=2,
                    name="坝后渗流量异常",
                    message_template="{station} 渗流量 {value} L/s，超过 4 L/s，请核查",
                    cooldown_minutes=120,
                )
            )
    db.flush()


def _gate_demo_value(code: str, phase: float, last: bool) -> float | None:
    if code in {"QS-GATE-01", "QS-GATE-02", "QS-GATE-03", "QS-GATE-04"}:
        shift = {"QS-GATE-01": 0.0, "QS-GATE-02": 0.35, "QS-GATE-03": -0.25, "QS-GATE-04": 0.15}[code]
        return round(32.0 + 8.0 * math.sin(phase / 4 + shift) + random.uniform(-1.0, 1.0), 3)
    if code == "QS-GATE-01-L":
        return round(46.0 + 7.0 * math.sin(phase / 4) + random.uniform(-2.0, 2.0), 3)
    return None


def _ensure_gate_stations(db: Session, site: Site) -> None:
    """补齐演示库的多孔闸门与启闭机荷重测点，并为新建测点回填 7 天观测。

    gate_no 是启闭顺序与操作票归属的依据；旧库只有一孔时补成 1 号孔。
    """
    if site.code != "QS001":
        return
    now = platform_now()
    existing = {
        station.code: station
        for station in db.scalars(select(Station).where(Station.site_id == site.id)).all()
    }
    created: list[Station] = []
    for code, telemetry, name, metric, unit, model, rmin, rmax, acc, gate_no in DEMO_GATE_STATIONS:
        station = existing.get(code)
        if station is None:
            offset_lon, offset_lat = DEMO_STATION_OFFSETS.get(code, (0.0, 0.0))
            station = Station(
                site_id=site.id,
                code=code,
                telemetry_code=telemetry,
                name=name,
                type="gate" if metric == "gate" else "gate_load",
                metric=metric,
                unit=unit,
                model=model,
                manufacturer="演示厂商",
                range_min=rmin,
                range_max=rmax,
                accuracy=acc,
                status="online",
                last_seen_at=now,
                install_date=date(2024, 3, 1),
                gate_no=gate_no,
                lon=round((site.lon or DEMO_SITE_LON) + offset_lon, 6),
                lat=round((site.lat or DEMO_SITE_LAT) + offset_lat, 6),
            )
            db.add(station)
            db.flush()
            existing[code] = station
            created.append(station)
        elif not (station.gate_no or "").strip():
            station.gate_no = gate_no
        # 闸门几何只在未配置时补齐，现场改过的尺寸不被覆盖。
        if station.metric == "gate":
            for field, value in DEMO_GATE_GEOMETRY.items():
                if getattr(station, field) is None:
                    setattr(station, field, value)
    for station in created:
        has_rows = db.scalars(
            select(Measurement.id).where(Measurement.station_id == station.id).limit(1)
        ).first()
        if has_rows:
            continue
        for hour_offset in range(7 * 24, 0, -1):
            ts = (now - timedelta(hours=hour_offset)).replace(minute=0, second=0, microsecond=0)
            value = _gate_demo_value(station.code, 2 * math.pi * (ts.hour / 24), hour_offset == 1)
            if value is None:
                continue
            db.add(
                Measurement(
                    site_id=site.id,
                    station_id=station.id,
                    metric=station.metric,
                    ts=ts,
                    value=value,
                    quality="ok",
                    source="seed",
                )
            )
    if created:
        db.flush()


def _backfill_demo_last_seen(db: Session, site: Site) -> None:
    """旧演示库补 last_seen，避免把有历史数据的演示测站误判为从未上报。"""
    now = platform_now()
    changed = False
    for station in db.scalars(select(Station).where(Station.site_id == site.id)).all():
        if station.last_seen_at is None:
            station.last_seen_at = now
            changed = True
    if changed:
        db.flush()


def _repair_demo_geometry(db: Session, site: Site) -> None:
    """把旧演示库从富阳示意点迁到真实青山湖库区，和离线底图对齐。

    只处理仍是旧演示坐标的 QS001，避免覆盖现场调整过的坐标。
    """
    if site.code != "QS001":
        return
    if abs((site.lon or 0) - DEMO_SITE_OLD[0]) > 1e-6 or abs((site.lat or 0) - DEMO_SITE_OLD[1]) > 1e-6:
        return
    site.lon, site.lat = DEMO_SITE_LON, DEMO_SITE_LAT
    site.river = "南苕溪"
    for station in db.scalars(select(Station).where(Station.site_id == site.id)).all():
        offset = DEMO_STATION_OFFSETS.get(station.code)
        if offset:
            station.lon = round(site.lon + offset[0], 6)
            station.lat = round(site.lat + offset[1], 6)
    point_offsets = {f"P-{index + 1:02d}": offset for index, offset in enumerate(DEMO_INSPECTION_OFFSETS)}
    for point in db.scalars(select(InspectionPoint).where(InspectionPoint.site_id == site.id)).all():
        offset = point_offsets.get(point.code)
        if offset:
            point.lon = round(site.lon + offset[0], 6)
            point.lat = round(site.lat + offset[1], 6)
    dike_offsets = {
        "QS-DK-01": DEMO_DIKE_OFFSETS[0],
        "QS-DK-02": DEMO_DIKE_OFFSETS[1],
        "QS-DK-03": DEMO_DIKE_OFFSETS[2],
    }
    for dike in db.scalars(select(DikeSegment).where(DikeSegment.site_id == site.id)).all():
        offset = dike_offsets.get(dike.code)
        if offset:
            dike.lon = round(site.lon + offset[0], 6)
            dike.lat = round(site.lat + offset[1], 6)
    risk_offsets = dict(zip((f"FX-{index + 1:02d}" for index in range(len(DEMO_RISK_OFFSETS))), DEMO_RISK_OFFSETS))
    for risk in db.scalars(select(RiskSource).where(RiskSource.site_id == site.id)).all():
        offset = risk_offsets.get(risk.code)
        if offset:
            risk.lon = round(site.lon + offset[0], 6)
            risk.lat = round(site.lat + offset[1], 6)
    db.flush()


def _bootstrap_production(db: Session) -> None:
    """生产空库初始化：创建管理员，按需创建首个水库；不写入演示业务数据。"""
    admin = User(
        username=settings.bootstrap_admin_username,
        password_hash=hash_password(settings.admin_password),
        full_name="系统管理员",
        role="admin",
        active=True,
    )
    db.add(admin)
    if settings.bootstrap_site_code:
        db.add(
            Site(
                code=settings.bootstrap_site_code,
                name=settings.bootstrap_site_name or settings.bootstrap_site_code,
                region="",
                reservoir_type="small2",
                manager="",
                responsibility={},
            )
        )
    db.commit()


def _seed(db: Session) -> None:
    now = platform_now()

    users = [
        User(username="admin", password_hash=hash_password(settings.admin_password), full_name="系统管理员", role="admin"),
        User(username="manager", password_hash=hash_password(settings.manager_password), full_name="水库管理员", role="manager"),
        User(username="inspector", password_hash=hash_password(settings.inspector_password), full_name="巡查员", role="inspector"),
        User(username="viewer", password_hash=hash_password("viewer123"), full_name="查看用户", role="viewer"),
    ]
    db.add_all(users)

    site = Site(
        code="QS001",
        name="青山水库",
        region="浙江 杭州",
        river="南苕溪",
        reservoir_type="medium",
        total_capacity=1200.0,
        normal_level=185.0,
        flood_limit_level=185.0,
        flood_high_level=186.0,
        design_flood_level=187.0,
        check_flood_level=188.0,
        dam_type="粘土心墙土石坝",
        dam_height=35.0,
        crest_elevation=188.0,
        dead_level=175.0,
        catchment_area_km2=18.5,
        surface_area_km2=0.42,
        built_year=1998,
        safety_category="一类坝",
        manager="青山水库管理所",
        responsibility={
            "government": {"name": "张建国", "title": "副区长", "phone": "13800000001"},
            "department": {"name": "李文", "title": "水利局局长", "phone": "13800000002"},
            "management": {"name": "王强", "title": "水库管理所主任", "phone": "13800000003"},
            "patrol": {"name": "赵敏", "title": "巡查员", "phone": "13800000004"},
        },
        lon=DEMO_SITE_LON,
        lat=DEMO_SITE_LAT,
    )
    db.add(site)
    db.flush()
    for user in users:
        if user.role != "admin":
            user.site_ids = [site.id]

    station_defs = [
        *HYDROLOGY_STATION_DEFS,
        ("QS-WL-UP", "3120010001", "上游水位站", "water_level", "water_level", "m", "雷达水位计", 180.0, 189.0, "±1cm"),
        ("QS-WL-DOWN", "3120010002", "下游水位站", "water_level", "water_level_down", "m", "压力式水位计", 165.0, 170.0, "±2cm"),
        ("QS-RG", "3120010003", "坝上雨量站", "rainfall", "rainfall", "mm", "翻斗式雨量计", 0.0, 300.0, "±4%"),
        ("QS-PZ-01", "3120010004", "渗压计1", "piezometer", "pore_pressure", "kPa", "振弦式渗压计", 0.0, 350.0, "±0.5%FS"),
        ("QS-PZ-02", "3120010005", "渗压计2", "piezometer", "pore_pressure", "kPa", "振弦式渗压计", 0.0, 350.0, "±0.5%FS"),
        ("QS-GNSS-01", "3120010006", "GNSS变形监测", "gnss", "displacement", "mm", "GNSS接收机", -50.0, 50.0, "±3mm"),
        ("QS-VIDEO-01", "3120010007", "坝顶视频监控", "video", "video", "-", "球机", None, None, ""),
        ("QS-GATE-01", "3120010008", "溢洪道闸门", "gate", "gate", "%", "闸门开度仪", 0.0, 100.0, "±1%FS"),
    ]
    station_offsets = DEMO_STATION_OFFSETS
    stations: dict[str, Station] = {}
    for code, telemetry, name, stype, metric, unit, model, rmin, rmax, acc in station_defs:
        offset_lon, offset_lat = station_offsets.get(code, (0.0, 0.0))
        station = Station(
            site_id=site.id,
            code=code,
            telemetry_code=telemetry,
            name=name,
            type=stype,
            metric=metric,
            unit=unit,
            model=model,
            manufacturer="演示厂商",
            range_min=rmin,
            range_max=rmax,
            accuracy=acc,
            status="online",
            last_seen_at=now,
            install_date=date(2024, 3, 1),
            lon=(site.lon or DEMO_SITE_LON) + offset_lon,
            lat=(site.lat or DEMO_SITE_LAT) + offset_lat,
        )
        db.add(station)
        stations[code] = station
    db.flush()

    rules = [
        AlarmRule(site_id=site.id, station_id=stations["QS-WL-UP"].id, metric="water_level", operator="ge", threshold_a=185.0, level=2, name="水位超汛限", message_template="{station} 水位 {value}m，已超汛限水位 {threshold}m", cooldown_minutes=30),
        AlarmRule(site_id=site.id, station_id=stations["QS-WL-UP"].id, metric="water_level", operator="ge", threshold_a=185.6, level=1, name="水位超汛限较多", message_template="{station} 水位 {value}m，已超警戒值 {threshold}m，请立即处置", cooldown_minutes=30),
        AlarmRule(site_id=site.id, station_id=stations["QS-RG"].id, metric="rainfall", operator="ge", threshold_a=50.0, level=2, name="短时强降雨", message_template="{station} 雨量 {value}mm 超过 50mm 阈值", cooldown_minutes=60),
        AlarmRule(site_id=site.id, station_id=stations["QS-PZ-01"].id, metric="pore_pressure", operator="ge", threshold_a=120.0, level=2, name="渗压异常", message_template="{station} 渗压 {value}kPa 超过 120kPa", cooldown_minutes=60),
        AlarmRule(site_id=site.id, station_id=stations["QS-GNSS-01"].id, metric="displacement", operator="ge", threshold_a=10.0, level=2, name="坝体位移异常", message_template="{station} 位移 {value}mm 超过 10mm", cooldown_minutes=120),
        # 工情阈值：按站点级规则覆盖所有闸孔，孔号由 message 里的测站名体现
        AlarmRule(site_id=site.id, station_id=None, metric="gate", operator="ge", threshold_a=95.0, level=3, name="闸门接近全开", message_template="{station} 开度 {value}% 已接近全开，请核对限位与荷重", cooldown_minutes=60),
        AlarmRule(site_id=site.id, station_id=None, metric="gate_load", operator="ge", threshold_a=120.0, level=2, name="启闭机荷重超限", message_template="{station} 荷重 {value}kN 超过 {threshold}kN，请立即停机检查", cooldown_minutes=30),
        AlarmRule(
            site_id=site.id,
            station_id=stations["QS-WL-UP"].id,
            metric="water_level",
            operator="ge",
            threshold_a=0.12,
            level=2,
            name="水位快速上涨",
            message_template="{station} 水位 {value}m，近 {window} 分钟涨幅 {rate}m/h，触发快速上涨预警",
            cooldown_minutes=60,
            rule_type="rate",
            window_minutes=120,
        ),
        AlarmRule(
            site_id=site.id,
            station_id=stations["QS-PZ-01"].id,
            metric="pore_pressure",
            operator="ge",
            threshold_a=0.8,
            level=3,
            name="渗压持续上升",
            message_template="{station} 渗压 {value}kPa，趋势斜率 {slope}kPa/h，请核查渗流",
            cooldown_minutes=120,
            rule_type="trend",
            trend_points=6,
        ),
        AlarmRule(
            site_id=site.id,
            station_id=stations["QS-WL-UP"].id,
            metric="water_level",
            operator="ge",
            threshold_a=185.6,
            level=2,
            name="水位外推超警戒",
            message_template="{station} 水位 {value}m，按当前趋势预计 {projected_at} 达到 {projected}m",
            cooldown_minutes=120,
            rule_type="forecast",
            window_minutes=120,
            lead_minutes=180,
        ),
        AlarmRule(
            site_id=site.id,
            station_id=stations["QS-RG"].id,
            metric="rainfall",
            operator="ge",
            threshold_a=30.0,
            level=2,
            name="强降雨且快速累积",
            message_template="{station} 雨量 {value}mm，且近 {window} 分钟增速 {rate}mm/h",
            cooldown_minutes=60,
            rule_type="compound",
            window_minutes=60,
            rate_operator="ge",
            rate_threshold=5.0,
        ),
    ]
    db.add_all(rules)
    db.flush()

    # 七天历史观测（直接入库，避免种子阶段刷出大量预警）
    for hour_offset in range(7 * 24, -1, -1):
        ts = (now - timedelta(hours=hour_offset)).replace(minute=0, second=0, microsecond=0)
        phase = 2 * math.pi * (ts.hour / 24)
        level = 184.2 + 0.55 * math.sin(phase) + 0.35 * math.sin(phase / 3) + random.uniform(-0.02, 0.02)
        down = 167.3 + 0.15 * math.sin(phase + 0.6) + random.uniform(-0.01, 0.01)
        rain = 0.0 if random.random() < 0.82 else round(random.uniform(0.5, 9.0), 1)
        # 多站雨量按空间差异缩放；出库流量按闸门运用给出一条平稳的实测序列。
        rain_upper = round(rain * random.uniform(1.05, 1.25), 1) if rain > 0 else 0.0
        rain_lower = round(rain * random.uniform(0.75, 0.95), 1) if rain > 0 else 0.0
        flow = round(max(0.0, 2.2 + 1.1 * math.sin(phase / 3 + 0.4) + random.uniform(-0.15, 0.15)), 3)
        pz1 = 98 + 8 * math.sin(phase / 5) + random.uniform(-1.2, 1.2)
        pz2 = 94 + 6 * math.sin(phase / 6) + random.uniform(-1.0, 1.0)
        disp = 3.5 + 1.2 * math.sin(phase / 8) + random.uniform(-0.3, 0.3)
        gate = 32 + 9 * math.sin(phase / 4) + random.uniform(-1.5, 1.5)
        for code, metric, value in [
            ("QS-WL-UP", "water_level", level),
            ("QS-WL-DOWN", "water_level_down", down),
            ("QS-RG", "rainfall", rain),
            ("QS-RG-02", "rainfall", rain_upper),
            ("QS-RG-03", "rainfall", rain_lower),
            ("QS-Q-OUT", "flow", flow),
            ("QS-PZ-01", "pore_pressure", pz1),
            ("QS-PZ-02", "pore_pressure", pz2),
            ("QS-GNSS-01", "displacement", disp),
            ("QS-GATE-01", "gate", gate),
        ]:
            db.add(
                Measurement(
                    site_id=site.id,
                    station_id=stations[code].id,
                    metric=metric,
                    ts=ts,
                    value=round(value, 3),
                    quality="ok",
                    source="seed",
                )
            )
    db.flush()

    # 用最新一条水位触发真实预警链路
    ingest_one(
        db,
        stations["QS-WL-UP"],
        value=185.12,
        metric="water_level",
        ts=now - timedelta(minutes=8),
        source="seed",
    )
    db.flush()

    points = [
        ("P-01", "坝顶", "dam", ["坝顶裂缝", "防浪墙破损", "照明缺失"]),
        ("P-02", "上游坝坡", "upstream_slope", ["护坡塌陷", "浪坎", "杂草丛生"]),
        ("P-03", "下游坝坡", "downstream_slope", ["渗水", "滑坡", "雨淋沟"]),
        ("P-04", "溢洪道", "spillway", ["堵塞", "裂缝", "闸门卡阻"]),
        ("P-05", "放水涵管", "outlet", ["渗漏", "阀门锈蚀", "启闭异常"]),
        ("P-06", "坝脚", "toe", ["渗流", "管涌", "积水"]),
        ("P-07", "堤防 0+600", "dike", ["堤身渗水", "滑坡", "雨淋沟"]),
        ("P-08", "堤防 1+100", "dike", ["堤脚冲刷", "白蚁害", "违规堆载"]),
    ]
    point_objs = []
    for idx, (code, name, category, hazard_types) in enumerate(points):
        offset_lon, offset_lat = DEMO_INSPECTION_OFFSETS[idx]
        point = InspectionPoint(
            site_id=site.id,
            code=code,
            name=name,
            category=category,
            lon=round(site.lon + offset_lon, 6),
            lat=round(site.lat + offset_lat, 6),
            qr_token=f"QS001-{code}",
            hazard_types=hazard_types,
        )
        db.add(point)
        point_objs.append(point)
    db.flush()

    route = InspectionRoute(
        site_id=site.id,
        name="日常巡查路线",
        point_ids=[p.id for p in point_objs],
    )
    db.add(route)
    db.flush()

    task = InspectionTask(
        site_id=site.id,
        route_id=route.id,
        type="daily",
        assignee="inspector",
        start_at=now - timedelta(hours=1),
        due_at=now + timedelta(hours=12),
        status="pending",
        notes="汛期日常巡查",
    )
    db.add(task)
    db.flush()

    # 一条已完成的汛前巡查，带定位记录，供一张图还原真实巡查轨迹。
    history_task = InspectionTask(
        site_id=site.id,
        route_id=route.id,
        type="daily",
        assignee="inspector",
        start_at=now - timedelta(days=2, hours=1),
        due_at=now - timedelta(days=2) + timedelta(hours=2),
        status="done",
        completed_at=now - timedelta(days=2) + timedelta(hours=1),
        notes="汛前巡查（演示轨迹）",
    )
    db.add(history_task)
    db.flush()
    for index, point in enumerate(point_objs[:6]):
        db.add(
            InspectionRecord(
                task_id=history_task.id,
                point_id=point.id,
                status="abnormal" if index == 3 else "normal",
                note="演示记录：坝坡巡查" if index == 3 else "演示记录：巡查正常",
                lon=point.lon,
                lat=point.lat,
                recorded_at=now - timedelta(days=2) + timedelta(minutes=8 * index),
                recorded_by="inspector",
                client_uuid=f"{site.code}-demo-track-{index}",
            )
        )
    db.flush()

    # 一条已确认预警，便于演示不同状态
    db.add(
        Alarm(
            rule_id=rules[3].id,
            site_id=site.id,
            station_id=stations["QS-PZ-01"].id,
            metric="pore_pressure",
            level=3,
            value=118.6,
            message="渗压计1 渗压 118.6kPa 接近预警阈值",
            status="acked",
            triggered_at=now - timedelta(hours=5),
            acked_at=now - timedelta(hours=4),
            acked_by="manager",
        )
    )
    _seed_operations(db, site, point_objs, route, stations)
    db.commit()


def _ensure_dike_points(db: Session, site: Site) -> list[InspectionPoint]:
    points = db.scalars(
        select(InspectionPoint).where(InspectionPoint.site_id == site.id).order_by(InspectionPoint.id)
    ).all()
    by_code = {point.code: point for point in points}
    for code, name, hazard_types in [
        ("P-07", "堤防 0+600", ["堤身渗水", "滑坡", "雨淋沟"]),
        ("P-08", "堤防 1+100", ["堤脚冲刷", "白蚁害", "违规堆载"]),
    ]:
        if code not in by_code:
            point = InspectionPoint(
                site_id=site.id,
                code=code,
                name=name,
                category="dike",
                lon=round(site.lon + DEMO_INSPECTION_OFFSETS[6 if code == "P-07" else 7][0], 6),
                lat=round(site.lat + DEMO_INSPECTION_OFFSETS[6 if code == "P-07" else 7][1], 6),
                qr_token=f"{site.code}-{code}",
                hazard_types=hazard_types,
            )
            db.add(point)
            db.flush()
            by_code[code] = point
    route = db.scalars(
        select(InspectionRoute).where(InspectionRoute.site_id == site.id).order_by(InspectionRoute.id)
    ).first()
    if route is not None:
        point_ids = list(route.point_ids or [])
        for code in ("P-07", "P-08"):
            if by_code[code].id not in point_ids:
                point_ids.append(by_code[code].id)
        route.point_ids = point_ids
    return [by_code["P-07"], by_code["P-08"]]


def _seed_operations(
    db: Session,
    site: Site,
    point_objs: list[InspectionPoint] | None = None,
    route: InspectionRoute | None = None,
    stations: dict[str, Station] | None = None,
) -> None:
    """补齐堤防/风险/资源/资产/管护/档案/知识库演示数据；已存在则跳过。"""
    if db.scalars(select(DikeSegment).where(DikeSegment.site_id == site.id)).first() is not None:
        return
    now = platform_now()
    if point_objs is None:
        point_objs = db.scalars(
            select(InspectionPoint).where(InspectionPoint.site_id == site.id).order_by(InspectionPoint.id)
        ).all()
    if route is None:
        route = db.scalars(
            select(InspectionRoute).where(InspectionRoute.site_id == site.id).order_by(InspectionRoute.id)
        ).first()
    if stations is None:
        stations = {
            station.code: station
            for station in db.scalars(select(Station).where(Station.site_id == site.id)).all()
        }
    if "QS-GATE-01" not in stations:
        gate_station = Station(
            site_id=site.id,
            code="QS-GATE-01",
            telemetry_code="3120010008",
            name="溢洪道闸门",
            type="gate",
            metric="gate",
            unit="%",
            model="闸门开度仪",
            manufacturer="演示厂商",
            range_min=0,
            range_max=100,
            accuracy="±1%FS",
            status="online",
            last_seen_at=now,
            install_date=date(2024, 3, 1),
            lon=site.lon,
            lat=site.lat,
        )
        db.add(gate_station)
        db.flush()
        stations["QS-GATE-01"] = gate_station
        for hour_offset in range(24, -1, -1):
            ts = (now - timedelta(hours=hour_offset)).replace(minute=0, second=0, microsecond=0)
            db.add(
                Measurement(
                    site_id=site.id,
                    station_id=gate_station.id,
                    metric="gate",
                    ts=ts,
                    value=round(32 + 8 * math.sin(hour_offset / 5), 2),
                    quality="ok",
                    source="seed",
                )
            )
    dike_points = _ensure_dike_points(db, site)
    by_code = {point.code: point for point in point_objs}
    by_code.setdefault("P-07", dike_points[0])
    by_code.setdefault("P-08", dike_points[1])

    segments = [
        DikeSegment(
            site_id=site.id, code="QS-DK-01", name="左岸堤防 0+000~0+800",
            start_station="0+000", end_station="0+800", length_km=0.8,
            dike_type="土堤", grade="4", crest_elevation=172.5, design_level=171.2,
            risk_level="medium", status="watch", responsible="赵敏", phone="13800000004",
            inspection_point_id=by_code["P-07"].id, last_inspection_at=now - timedelta(days=3),
            next_inspection_at=now - timedelta(days=1), lon=round(site.lon + 0.0012, 6),
            lat=round(site.lat - 0.0018, 6), notes="堤身局部渗水，已列入观察。",
        ),
        DikeSegment(
            site_id=site.id, code="QS-DK-02", name="右岸堤防 0+800~1+600",
            start_station="0+800", end_station="1+600", length_km=0.8,
            dike_type="土堤", grade="4", crest_elevation=172.3, design_level=171.0,
            risk_level="high", status="abnormal", responsible="王强", phone="13800000003",
            inspection_point_id=by_code["P-08"].id, last_inspection_at=now - timedelta(hours=20),
            next_inspection_at=now + timedelta(days=2), lon=round(site.lon + 0.0020, 6),
            lat=round(site.lat - 0.0016, 6), notes="堤脚冲刷，已抛石护脚，汛期加密巡查。",
        ),
        DikeSegment(
            site_id=site.id, code="QS-DK-03", name="下游护岸 1+600~2+200",
            start_station="1+600", end_station="2+200", length_km=0.6,
            dike_type="护岸", grade="5", crest_elevation=170.8, design_level=169.9,
            risk_level="low", status="normal", responsible="赵敏", phone="13800000004",
            last_inspection_at=now - timedelta(days=2), next_inspection_at=now + timedelta(days=10),
            lon=round(site.lon + 0.0028, 6), lat=round(site.lat - 0.0012, 6), notes="",
        ),
    ]
    db.add_all(segments)

    risks = [
        RiskSource(
            site_id=site.id, code="FX-01", name="极端降雨工况下坝坡失稳", category="dam",
            location="大坝下游坝坡 0+120", hazard_type="滑坡", likelihood=4, consequence=4,
            risk_level="major", control_measures="控制汛限水位；加密渗流与位移观测；储备反滤料。",
            monitor_measures="GNSS 位移、渗压计、人工巡查", responsible="王强", phone="13800000003",
            status="open", identified_at=now - timedelta(days=30),
            review_due_at=now + timedelta(days=30),
        ),
        RiskSource(
            site_id=site.id, code="FX-02", name="坝体渗流异常", category="dam",
            location="坝体 0+080 渗压计附近", hazard_type="渗流", likelihood=3, consequence=4,
            risk_level="high", control_measures="导渗沟检查；控制蓄水位；必要时降低水位。",
            monitor_measures="渗压计 2 支、坝脚渗流量", responsible="王强", phone="13800000003",
            status="open", identified_at=now - timedelta(days=25),
            review_due_at=now + timedelta(days=15),
        ),
        RiskSource(
            site_id=site.id, code="FX-03", name="堤防 1+100 堤脚冲刷", category="dike",
            location="右岸堤防 1+100", hazard_type="冲刷", likelihood=3, consequence=4,
            risk_level="high", control_measures="抛石护脚、设置防冲槽；汛期加密巡查。",
            monitor_measures="堤脚巡查、水位流速观测", responsible="赵敏", phone="13800000004",
            status="open", identified_at=now - timedelta(days=18),
            review_due_at=now + timedelta(days=7),
        ),
        RiskSource(
            site_id=site.id, code="FX-04", name="溢洪道进口堵塞", category="spillway",
            location="溢洪道进口", hazard_type="堵塞", likelihood=2, consequence=4,
            risk_level="medium", control_measures="汛前清障；拦污栅检查；启闭机试运行。",
            monitor_measures="视频巡查、人工检查", responsible="王强", phone="13800000003",
            status="open", identified_at=now - timedelta(days=20),
            review_due_at=now + timedelta(days=20),
        ),
        RiskSource(
            site_id=site.id, code="FX-05", name="备用电源失效", category="power",
            location="管理房配电室", hazard_type="供电中断", likelihood=2, consequence=5,
            risk_level="high", control_measures="每月空载试机；储备燃油；双回路改造。",
            monitor_measures="电源状态监测、人工试机", responsible="李文", phone="13800000002",
            status="open", identified_at=now - timedelta(days=40),
            review_due_at=now - timedelta(days=2),
        ),
        RiskSource(
            site_id=site.id, code="FX-06", name="白蚁危害", category="termite",
            location="左岸堤防 0+300~0+600", hazard_type="生物洞穴", likelihood=3, consequence=3,
            risk_level="medium", control_measures="饵站监测、诱杀；汛前专项检查。",
            monitor_measures="白蚁监测桩 20 个", responsible="赵敏", phone="13800000004",
            status="controlled", identified_at=now - timedelta(days=60),
            review_due_at=now + timedelta(days=45),
        ),
    ]
    db.add_all(risks)
    db.flush()
    for risk, (dlon, dlat) in zip(
        risks,
        DEMO_RISK_OFFSETS,
    ):
        risk.lon = round(site.lon + dlon, 6)
        risk.lat = round(site.lat + dlat, 6)

    resources = [
        EmergencyResource(
            site_id=site.id, category="team", name="水库应急抢险队", quantity=30, unit="人",
            location="青山水库管理所", contact="王强", phone="13800000003",
        ),
        EmergencyResource(
            site_id=site.id, category="team", name="区级防汛机动队", quantity=50, unit="人",
            location="区水利局", contact="李文", phone="13800000002",
        ),
        EmergencyResource(site_id=site.id, category="material", name="编织袋", quantity=5000, unit="只", location="防汛仓库"),
        EmergencyResource(site_id=site.id, category="material", name="砂石料", quantity=300, unit="m³", location="坝下堆场"),
        EmergencyResource(site_id=site.id, category="material", name="土工布", quantity=2000, unit="m²", location="防汛仓库"),
        EmergencyResource(site_id=site.id, category="material", name="抽水泵", quantity=4, unit="台", location="泵房"),
        EmergencyResource(site_id=site.id, category="material", name="柴油发电机", quantity=2, unit="台", location="管理房"),
        EmergencyResource(
            site_id=site.id, category="material", name="移动泵车", quantity=0, unit="台",
            location="区级调拨", status="shortage", note="依赖区级支援，本地无储备",
        ),
    ]
    db.add_all(resources)
    db.add_all(
        [
            DisposalRecord(
                site_id=site.id, source_type="risk", source_id=risks[2].id,
                title="堤防 1+100 堤脚冲刷处置", action="抛石护脚 120 m³，设置防冲槽",
                team="水库应急抢险队", started_at=now - timedelta(days=5),
                ended_at=now - timedelta(days=4), result="resolved", note="巡查未见新的冲刷",
                created_by="manager",
            ),
            DisposalRecord(
                site_id=site.id, source_type="risk", source_id=risks[1].id,
                title="坝体渗流加密观测", action="渗压计比测，坝脚导渗沟清理",
                team="巡查队", started_at=now - timedelta(hours=12), result="ongoing",
                note="持续观测中", created_by="inspector",
            ),
        ]
    )
    risks[2].status = "controlled"

    db.add_all(
        [
            Asset(site_id=site.id, code="ZM-01", name="溢洪道工作闸门", category="gate",
                  model="QPK-2×250", manufacturer="演示厂商", install_date=date(2019, 5, 1),
                  location="溢洪道", status="normal", last_check_at=now - timedelta(days=10),
                  next_check_at=now + timedelta(days=20), responsible="王强", phone="13800000003"),
            Asset(site_id=site.id, code="DY-01", name="柴油发电机 120kW", category="power",
                  model="120GF", install_date=date(2020, 3, 1), location="管理房",
                  status="normal", last_check_at=now - timedelta(days=40),
                  next_check_at=now - timedelta(days=5), responsible="李文", phone="13800000002"),
            Asset(site_id=site.id, code="TX-01", name="4G/北斗通信终端", category="communication",
                  model="BD-4G-01", install_date=date(2022, 6, 1), location="管理房",
                  status="fault", last_check_at=now - timedelta(days=3),
                  next_check_at=now + timedelta(days=1), responsible="李文", phone="13800000002",
                  notes="4G 主通道中断，北斗备用链路正常，待更换模块。"),
            Asset(site_id=site.id, code="FL-01", name="避雷针与接地网", category="lightning",
                  location="坝顶/管理房", status="normal", last_check_at=now - timedelta(days=30),
                  next_check_at=now + timedelta(days=150), responsible="王强", phone="13800000003"),
            Asset(site_id=site.id, code="SP-01", name="坝顶视频球机", category="video",
                  model="DS-2DE", install_date=date(2021, 8, 1), location="坝顶",
                  status="normal", last_check_at=now - timedelta(days=5),
                  next_check_at=now + timedelta(days=25), responsible="李文", phone="13800000002",
                  notes="视频通道尚未接入 GB28181 平台，仅登记资产。"),
            Asset(site_id=site.id, code="BY-01", name="白蚁监测桩", category="termite",
                  location="左岸堤防", status="normal", last_check_at=now - timedelta(days=15),
                  next_check_at=now + timedelta(days=15), responsible="赵敏", phone="13800000004"),
            Asset(site_id=site.id, code="TJ-01", name="坝顶道路与防浪墙", category="civil",
                  location="坝顶", status="normal", last_check_at=now - timedelta(days=20),
                  next_check_at=now + timedelta(days=70), responsible="王强", phone="13800000003"),
        ]
    )

    db.add_all(
        [
            MaintenanceOrder(site_id=site.id, code="WX-2026-001", category="mow", title="坝顶及下游坝坡除草",
                             description="清除高草，保持巡查通道畅通", assignee="养护班组",
                             created_at=now - timedelta(days=12),
                             planned_at=now - timedelta(days=12), responded_at=now - timedelta(days=12) + timedelta(minutes=30),
                             completed_at=now - timedelta(days=10),
                             status="done", score=92, cost=3500, acceptance_note="验收合格"),
            MaintenanceOrder(site_id=site.id, code="WX-2026-002", category="repair", title="溢洪道闸门启闭机保养",
                             description="加注润滑脂、检查限位与备用电源切换", assignee="机电班组",
                             planned_at=now + timedelta(days=3), status="pending"),
            MaintenanceOrder(site_id=site.id, code="WX-2026-003", category="clean", title="坝脚排水沟清淤",
                             description="清理淤积，保证渗水排出", assignee="养护班组",
                             planned_at=now - timedelta(days=2), status="pending"),
            MaintenanceOrder(site_id=site.id, code="WX-2026-004", category="termite", title="白蚁饵站检查与补设",
                             description="检查 20 个监测桩，补充饵剂", assignee="白蚁防治单位",
                             created_at=now - timedelta(days=5),
                             planned_at=now + timedelta(days=5), responded_at=now - timedelta(days=5) + timedelta(minutes=20),
                             status="in_progress"),
        ]
    )

    db.add_all(
        [
            SafetyAppraisal(site_id=site.id, category="registration", title="小型水库注册登记",
                            organization="区水利局", appraisal_date=date(2021, 6, 1),
                            valid_until=date(2026, 12, 31), conclusion="已注册登记",
                            issues="", file_url=""),
            SafetyAppraisal(site_id=site.id, category="appraisal", title="大坝安全鉴定",
                            organization="省水利水电勘测设计院", appraisal_date=date(2023, 11, 15),
                            valid_until=date(2028, 11, 14), conclusion="一类坝",
                            issues="下游坝坡局部渗水，建议加强观测。", file_url=""),
            SafetyAppraisal(site_id=site.id, category="reinforcement", title="除险加固竣工验收",
                            organization="市水利局", appraisal_date=date(2024, 9, 20),
                            conclusion="通过竣工验收", issues="", file_url=""),
        ]
    )

    db.add_all(
        [
            SparePart(site_id=site.id, name="渗压计", model="VW-350", quantity=2, min_quantity=1, unit="支", location="备件柜 A", status="ok"),
            SparePart(site_id=site.id, name="遥测终端电池", model="12V 24Ah", quantity=1, min_quantity=2, unit="块", location="备件柜 B", status="low", note="低于最低库存，需采购"),
            SparePart(site_id=site.id, name="闸门启闭机接触器", model="CJX2-2510", quantity=3, min_quantity=1, unit="个", location="机电库", status="ok"),
            SparePart(site_id=site.id, name="雨量计翻斗", model="JD-05", quantity=2, min_quantity=1, unit="套", location="备件柜 A", status="ok"),
        ]
    )
    db.add_all(
        [
            ServiceContract(
                site_id=site.id, provider="市水利自动化运维中心",
                scope="雨水情/安全监测平台远程巡检、故障响应、季度保养",
                contact="陈工", phone="13800000005", start_date=(now - timedelta(days=300)).date(),
                end_date=(now + timedelta(days=20)).date(), response_hours=4, status="expiring",
                note="SLA：一般故障 4 小时响应，24 小时恢复；汛期 2 小时响应。",
            ),
            ServiceContract(
                site_id=site.id, provider="白蚁防治服务单位",
                scope="白蚁监测桩检查、饵剂补充、汛前专项检查",
                contact="周工", phone="13800000006", start_date=(now - timedelta(days=60)).date(),
                end_date=(now + timedelta(days=300)).date(), response_hours=24, status="active",
            ),
        ]
    )

    db.add_all(
        [
            PlatformCheckPlan(
                site_id=site.id, name="平台日巡检",
                frequency="daily",
                checklist=["登录与权限", "测站在线率", "最新数据时间", "未闭环预警", "磁盘与备份"],
                assignee="系统管理员", next_run_at=now - timedelta(days=1),
                last_run_at=now - timedelta(days=2), status="active",
                note="每日检查平台可用性与数据连续性。",
            ),
            PlatformCheckPlan(
                site_id=site.id, name="数据备份周检",
                frequency="weekly",
                checklist=["数据库备份文件", "uploads 备份", "恢复演练记录", "证书到期"],
                assignee="运维单位", next_run_at=now + timedelta(days=3),
                last_run_at=now - timedelta(days=4), status="active",
            ),
        ]
    )
    db.flush()
    plans = db.scalars(
        select(PlatformCheckPlan).where(PlatformCheckPlan.site_id == site.id).order_by(PlatformCheckPlan.id)
    ).all()
    db.add_all(
        [
            PlatformCheckRun(
                plan_id=plans[0].id, site_id=site.id, run_at=now - timedelta(days=2),
                result="ok", findings="测站在线 8/8，报警 3 条已确认，备份正常。",
                duration_minutes=18, created_by="admin",
            ),
            PlatformCheckRun(
                plan_id=plans[1].id, site_id=site.id, run_at=now - timedelta(days=4),
                result="issue", findings="备份文件存在，但上次恢复演练超过 90 天，已安排补做。",
                duration_minutes=35, created_by="admin",
            ),
        ]
    )

    db.add_all(
        [
            StationInstrument(
                site_id=site.id, station_id=stations["QS-WL-UP"].id, name="雷达水位计",
                model="RD-800", serial_no="SN-WL-001", manufacturer="演示厂商",
                install_date=date(2024, 3, 1), last_calibrated_on=date(2026, 3, 10),
                calibration_valid_until=date(2027, 3, 9), certificate_no="JL-2026-0310",
                status="active", note="每半年与人工水尺比测一次。",
            ),
            StationInstrument(
                site_id=site.id, station_id=stations["QS-PZ-01"].id, name="振弦式渗压计",
                model="VW-350", serial_no="SN-PZ-001", manufacturer="演示厂商",
                install_date=date(2024, 3, 1), last_calibrated_on=date(2025, 11, 20),
                calibration_valid_until=date(2026, 11, 19), certificate_no="JL-2025-1120",
                status="active",
            ),
            StationInstrument(
                site_id=site.id, station_id=stations["QS-RG"].id, name="翻斗式雨量计",
                model="JD-05", serial_no="SN-RG-001", manufacturer="演示厂商",
                install_date=date(2024, 3, 1), last_calibrated_on=date(2024, 5, 1),
                calibration_valid_until=date(2026, 4, 30), certificate_no="JL-2024-0501",
                status="expired", note="检定已过期，需重新送检。",
            ),
        ]
    )

    db.add(
        DischargeCurve(
            # a=15 让 Q(188 m)≈120 m³/s，与年度调度计划的“最大下泄 120 m³/s”同量级；
            # 仍是演示取值、未经实测流量率定，只用于展示曲线与预演链路。
            site_id=site.id, station_id=stations["QS-WL-UP"].id, name="坝前水位-出库流量关系",
            h0=184.0, a=15.0, b=1.5, min_level=184.0, max_level=188.0, calibrated=False,
            note="坝前水位-出库流量曲线，未经实测流量率定。",
        )
    )

    db.add_all(
        [
            KnowledgeDoc(
                site_id=site.id, category="system", title="青山水库调度规程（演示）",
                content=(
                    "汛限水位为 185.0 m，正常蓄水位 185.0 m，设计洪水位 187.0 m，校核洪水位 188.0 m。"
                    "水库调度应坚持兴利服从防洪、局部服从整体的原则。水位接近汛限水位时，应提前通过发电、"
                    "供水或放水设施预泄，严禁擅自超汛限水位蓄水。遇强降雨预报，应结合气象预报和入库流量"
                    "滚动会商，按调度权限报批后实施。超标准洪水时，应优先保障大坝安全，及时启动应急预案"
                    "并向下游预警。任何调度指令均应记录、复核并留痕，不得仅凭系统推算结果直接调度。"
                ),
                tags=["调度", "汛限水位", "预泄", "调度权限"],
                source="平台演示文档",
            ),
            KnowledgeDoc(
                site_id=site.id, category="plan", title="青山水库防汛应急预案（演示）",
                content=(
                    "预警分为四级：红色、橙色、黄色、蓝色。红色预警由区防指启动Ⅰ级响应，水库管理所全员"
                    "到岗，24 小时值守，加密观测并每 1 小时报告；橙色预警启动Ⅱ级响应，抢险队伍集结，"
                    "物资出库；黄色预警启动Ⅲ级响应，加强巡查；蓝色预警启动Ⅳ级响应，关注天气变化。"
                    "预警发布后应通过电话、短信、微信等方式叫应到责任人，并记录叫应时间和反馈。"
                    "需要转移下游人员时，由属地政府组织实施，水库管理单位提供水情信息和险情研判意见。"
                ),
                tags=["防汛", "应急预案", "响应", "叫应", "人员转移"],
                source="平台演示文档",
            ),
            KnowledgeDoc(
                site_id=site.id, category="regulation", title="大坝安全巡视检查制度（演示）",
                content=(
                    "日常巡查每日不少于 1 次，汛期、高水位或恶劣天气时加密至每日 2 次以上；年度检查每年"
                    "不少于 1 次；汛前、汛后各开展 1 次专项检查。重点检查坝顶、上下游坝坡、坝脚、溢洪道、"
                    "放水涵管、启闭机和观测设施。发现渗水、裂缝、滑坡、管涌、白蚁害等异常，应立即拍照、"
                    "记录位置和范围，能处理的及时处理，不能处理的按程序报告并设置警示。巡查记录应包含"
                    "时间、人员、路线、点位、结果和照片，发现异常应转入隐患台账闭环管理。"
                ),
                tags=["巡视检查", "日常巡查", "年度检查", "隐患", "闭环"],
                source="平台演示文档",
            ),
            KnowledgeDoc(
                site_id=site.id, category="regulation", title="雨水情测报设施运行维护规范（演示）",
                content=(
                    "雨量计每月检查一次承水器、翻斗和漏斗是否堵塞，每季度做一次人工比测；水位计每月"
                    "检查零点漂移和供电电压，每半年与人工水尺比测一次。遥测终端应每日检查在线状态、"
                    "上报间隔和电池电压，发现离线或数据中断应在 24 小时内响应。数据缺测时应及时补传，"
                    "补传数据需标记来源并避免与实时数据重复。传感器故障、通信中断、供电异常应记录"
                    "故障时间、原因、处理人和恢复时间，形成运维闭环。"
                ),
                tags=["雨水情", "测报", "运维", "比测", "补传", "在线率"],
                source="平台演示文档",
            ),
            KnowledgeDoc(
                site_id=None, category="regulation", title="水利安全生产风险管控六项机制（演示摘录）",
                content=(
                    "六项机制包括风险查找、研判、预警、防范、处置和责任机制。风险查找应覆盖大坝、溢洪道、"
                    "放水设施、堤防、供电、通信、消防和人员活动等，建立危险源清单并动态更新。研判可采用"
                    "风险矩阵法，按可能性与后果确定重大、较大、一般、低风险等级。预警应明确阈值、发布"
                    "对象和叫应方式。防范应落实工程措施、管理措施和监测措施。处置应明确队伍、物资、"
                    "流程和时限。责任机制应落实到岗到人，并纳入考核。"
                ),
                tags=["六项机制", "危险源", "风险分级", "预警", "处置", "责任"],
                source="平台演示文档（非正式规范文本）",
            ),
        ]
    )

    db.add(
        ManagementRecord(
            site_id=site.id, category="review", title="2026 年汛前风险研判会商",
            status="registered", occurred_on=(now - timedelta(days=30)).date(),
            note="识别重大危险源 1 项、较大 3 项；明确管控责任人和监测措施。",
        )
    )
    db.flush()
    _seed_video_gauge(db, site)
    _ensure_gate_stations(db, site)
    _ensure_weir(db, site)
    _ensure_gnss_network(db, site)
    _seed_gate_operations(db, site)
    _seed_gate_maintenance(db, site)
    _seed_dispatch(db, site)
    _seed_duty(db, site)
    _seed_emergency(db, site)
    _seed_supply(db, site)


def _seed_video_gauge(db: Session, site: Site) -> None:
    """登记视频水尺点位、通道、标定与演示识别记录（幂等）。

    通道状态固定为未接入；读数来自离线样图、模拟图或上传，页面按来源展示，
    现场接入 GB28181 并完成水尺标定与比测后，才把读数当作实时水位。
    """
    static_dir = Path(__file__).parent / "static" / "video-gauge"
    upstream = db.scalars(
        select(Station).where(Station.site_id == site.id, Station.code == "QS-WL-UP")
    ).first()
    downstream = db.scalars(
        select(Station).where(Station.site_id == site.id, Station.code == "QS-WL-DOWN")
    ).first()
    if upstream is None or downstream is None:
        return
    video_station = db.scalars(
        select(Station).where(Station.site_id == site.id, Station.code == "QS-VIDEO-01")
    ).first()
    asset = db.scalars(
        select(Asset).where(Asset.site_id == site.id, Asset.code == "SP-01")
    ).first()

    def station(code: str, name: str, telemetry: str, lon_offset: float, lat_offset: float) -> Station:
        existing = db.scalars(
            select(Station).where(Station.site_id == site.id, Station.code == code)
        ).first()
        if existing is not None:
            if existing.type == "video" and existing.metric == "video":
                existing.metric = "water_level"
            return existing
        created = Station(
            site_id=site.id, code=code, telemetry_code=telemetry, name=name,
            type="video", metric="water_level", unit="m", model="视频水尺",
            manufacturer="演示厂商", status="offline", last_seen_at=None,
            install_date=date(2024, 3, 1),
            lon=(site.lon or DEMO_SITE_LON) + lon_offset,
            lat=(site.lat or DEMO_SITE_LAT) + lat_offset,
        )
        db.add(created)
        db.flush()
        return created

    def channel(code: str, name: str, station_id: int | None, preview: str = "", asset_id: int | None = None) -> VideoChannel:
        existing = db.scalars(
            select(VideoChannel).where(VideoChannel.site_id == site.id, VideoChannel.code == code)
        ).first()
        if existing is not None:
            if preview and not existing.preview_video_path:
                existing.preview_video_path = preview
            return existing
        created = VideoChannel(
            site_id=site.id, station_id=station_id, asset_id=asset_id,
            code=code, name=name, source_type="gb28181", channel_ref="",
            vendor="演示厂商", model="DS-2DE", ptz_supported=True, presets=[],
            status="not_configured", preview_video_path=preview,
            note="尚未接入 GB28181/WVP 实时视频；接入后在此登记通道编号、预置位和画面质量状态。",
        )
        db.add(created)
        db.flush()
        return created

    def calibration(point: Station, video: VideoChannel, scene: str, note: str) -> GaugeCalibration:
        existing = db.scalars(
            select(GaugeCalibration).where(
                GaugeCalibration.site_id == site.id,
                GaugeCalibration.station_id == point.id,
                GaugeCalibration.channel_id == video.id,
            )
        ).first()
        if existing is not None:
            return existing
        created = GaugeCalibration(
            site_id=site.id, station_id=point.id, channel_id=video.id,
            gauge_type="decimal_e", unit="m", base_value_m=None, correction_m=0.0,
            sensitivity=None, roi=[], scene_name=scene, status="sample", note=note,
        )
        db.add(created)
        db.flush()
        return created

    def reading(
        point: Station, video: VideoChannel, gauge: GaugeCalibration,
        payload_name: str, *, source: str, minutes_ago: int,
        image: str = "", annotated: str = "",
    ) -> None:
        image = image or f"/video-gauge/{payload_name}-original.jpg"
        annotated = annotated or f"/video-gauge/{payload_name}-annotated.jpg"
        if db.scalars(
            select(GaugeReading.id).where(
                GaugeReading.station_id == point.id, GaugeReading.image_path == image
            )
        ).first() is not None:
            return
        payload_path = static_dir / f"{payload_name}.json"
        if not payload_path.exists():
            return
        payload = json.loads(payload_path.read_text(encoding="utf-8"))
        level = payload.get("level_m")
        db.add(
            GaugeReading(
                site_id=site.id, station_id=point.id, channel_id=video.id,
                calibration_id=gauge.id,
                captured_at=platform_now() - timedelta(minutes=minutes_ago),
                level_m=float(level) if isinstance(level, (int, float)) else None,
                status=str(payload.get("status") or "unreadable"),
                source=source,
                method=str(payload.get("method") or "")[:128],
                elapsed_ms=int(round(float(payload.get("elapsed_s") or 0) * 1000)) or None,
                anchors_count=int(payload.get("anchors_count") or 0),
                residual_m=payload.get("scale_fit_error_m"),
                waterline_y=payload.get("waterline_y"),
                reason=str(payload.get("reason") or ""),
                image_path=image, annotated_path=annotated,
                review_status="pending" if payload.get("status") == "estimated" else "not_required",
            )
        )

    spillway = station("QS-VIDEO-SPILL", "溢洪道水尺", "3120010009", 0.0018, 0.0009)
    outlet = station("QS-VIDEO-OUTLET", "放水涵洞水尺", "3120010010", -0.0012, -0.0006)

    top = channel(
        "SP-01", "坝顶视频球机", video_station.id if video_station else None,
        preview="/video-gauge/demo-camera.mp4", asset_id=asset.id if asset else None,
    )
    lower = channel("SP-02", "下游视频球机", downstream.id)
    spill = channel("SP-03", "溢洪道视频球机", spillway.id)
    culvert = channel("SP-04", "放水涵洞视频球机", outlet.id)

    top_cal = calibration(
        upstream, top, "坝前水尺（样例）",
        "样图来自曹家河水位站 2021-05-07，仅用于演示识别、诊断与复核流程；"
        "现场需重新框定水尺、填写水位基值与修正值，并完成人工比测后才能与雷达水位比较。",
    )
    lower_cal = calibration(
        downstream, lower, "下游水尺（样例）",
        "多柱整数尺缺少 m/cm/dm/ft 单位标识，算法拒绝臆测读数；用于演示异常诊断与人工复核。",
    )
    spill_cal = calibration(
        spillway, spill, "溢洪道水尺（模拟）",
        "模拟演示图，由 gauge 脚本生成并由真实算法识别；不是现场画面，未做现场标定。",
    )
    calibration(
        outlet, culvert, "放水涵洞水尺（待接入）",
        "尚未运行识别；接入视频后按预置位登记标定并抓拍。",
    )
    if site.code == "QS001" and spill_cal.status == "sample" and spill_cal.base_value_m is None:
        spill_cal.base_value_m = 184.0
        spill_cal.status = "configured"
        spill_cal.calibrated_by = "演示标定"
        spill_cal.calibrated_at = platform_now()
        spill_cal.note = (
            "演示标定：按坝前水位基准概化为 184.00 m，不是现场比测成果；"
            "现场需重新测量水尺零点并完成人工比测。"
        )
    video_rule = db.scalars(
        select(AlarmRule).where(
            AlarmRule.site_id == site.id,
            AlarmRule.station_id == spillway.id,
            AlarmRule.name == "视频水位超汛限",
        )
    ).first()
    if video_rule is None:
        db.add(
            AlarmRule(
                site_id=site.id,
                station_id=spillway.id,
                metric="water_level",
                operator="ge",
                threshold_a=site.flood_limit_level or 185.0,
                level=2,
                name="视频水位超汛限",
                message_template="{station} 视频水位 {value}m，已超汛限水位 {threshold}m",
                cooldown_minutes=30,
            )
        )

    reading(upstream, top, top_cal, "camera", source="sample", minutes_ago=10)
    reading(downstream, lower, lower_cal, "pillars", source="sample", minutes_ago=12)
    reading(
        spillway, spill, spill_cal, "simulated", source="simulated", minutes_ago=8,
        image="/video-gauge/simulated-gauge.jpg",
        annotated="/video-gauge/simulated-annotated.jpg",
    )
    db.flush()


def _seed_gate_alarm_rules(db: Session, site: Site) -> None:
    """旧演示库补齐工情阈值规则（闸门开度越限、启闭机荷重超限）。"""
    if site.code != "QS001":
        return
    existing = {
        rule.name for rule in db.scalars(select(AlarmRule).where(AlarmRule.site_id == site.id)).all()
    }
    presets = [
        ("闸门接近全开", "gate", 95.0, 3, "{station} 开度 {value}% 已接近全开，请核对限位与荷重", 60),
        ("启闭机荷重超限", "gate_load", 120.0, 2, "{station} 荷重 {value}kN 超过 {threshold}kN，请立即停机检查", 30),
    ]
    for name, metric, threshold, level, template, cooldown in presets:
        if name in existing:
            continue
        db.add(
            AlarmRule(
                site_id=site.id,
                station_id=None,
                metric=metric,
                operator="ge",
                threshold_a=threshold,
                level=level,
                name=name,
                message_template=template,
                cooldown_minutes=cooldown,
            )
        )


def _backfill_demo_gate_records(db: Session, site: Site) -> None:
    """旧演示库补齐已执行票的运行记录字段，便于演示台账与打印。"""
    if site.code != "QS001":
        return
    # 旧票没有闸孔号：按测站回填，保证台账与启闭顺序可用
    for record in db.scalars(
        select(GateOperation).where(GateOperation.site_id == site.id)
    ).all():
        if (record.gate_no or "").strip():
            continue
        station = db.get(Station, record.station_id)
        record.gate_no = (station.gate_no if station else "") or "1"
    records = db.scalars(
        select(GateOperation).where(
            GateOperation.site_id == site.id,
            GateOperation.status == "executed",
            GateOperation.signature == "",
        )
    ).all()
    for record in records:
        finished = record.executed_at or record.applied_at
        record.monitor = record.monitor or "李文"
        record.exec_started_at = record.exec_started_at or finished - timedelta(minutes=25)
        record.exec_finished_at = record.exec_finished_at or finished
        record.level_up_before = record.level_up_before if record.level_up_before is not None else 184.36
        record.level_down_before = record.level_down_before if record.level_down_before is not None else 167.28
        record.level_up_after = record.level_up_after if record.level_up_after is not None else 184.31
        record.level_down_after = record.level_down_after if record.level_down_after is not None else 167.33
        record.flow_regime = record.flow_regime or "steady"
        record.device_before = record.device_before or "normal"
        record.device_after = record.device_after or "normal"
        record.checklist = record.checklist or ["power", "standby", "path", "limit"]
        record.signature = record.signature or record.executor or "王强"
        record.signed_at = record.signed_at or finished
        if record.measured_opening_pct is None and record.after_opening_pct is not None:
            record.measured_opening_pct = round(record.after_opening_pct - 0.3, 1)
            record.measured_at = finished - timedelta(minutes=5)


def _seed_gate_maintenance(db: Session, site: Site) -> None:
    """演示一张已完成的闸门启闭机汛前试运行工单，用于工情体检展示。"""
    if site.code != "QS001":
        return
    title = f"{platform_now().year} 年汛前闸门启闭机试运行"
    exists = db.scalars(
        select(MaintenanceOrder).where(
            MaintenanceOrder.site_id == site.id, MaintenanceOrder.title == title
        )
    ).first()
    if exists is not None:
        return
    now = platform_now()
    completed = datetime(now.year, 4, 20, 10, 0, 0)
    db.add(
        MaintenanceOrder(
            site_id=site.id,
            code=f"WX-{now.year}-SF-01",
            category="inspection",
            title=title,
            description="对 3 孔溢洪道闸门与启闭机做汛前试运行：全行程启闭、限位与开度指示核对、备用电源切换。",
            assignee="王强",
            planned_at=completed - timedelta(days=3),
            completed_at=completed,
            status="done",
            score=95,
            cost=0,
            acceptance_note="启闭正常，限位与开度指示一致；备用电源切换正常。",
            created_at=completed - timedelta(days=10),
        )
    )


def _seed_gate_operations(db: Session, site: Site) -> None:
    """演示闸门操作票：已执行、待批准、已批准待执行各一条，分别落在不同闸孔。

    执行票带完整运行操作记录（监护人、历时、上下游水位、流态、检查清单、签字），
    用于演示按月台账与单票打印；遥测开度为演示值，与登记值差 0.3% 以内。
    """
    if site.code != "QS001":
        return
    if db.scalars(select(GateOperation.id).where(GateOperation.site_id == site.id)).first() is not None:
        return
    gates = {
        (station.gate_no or ""): station
        for station in db.scalars(
            select(Station)
            .where(Station.site_id == site.id, Station.metric == "gate")
            .order_by(Station.id)
        ).all()
    }
    if not gates:
        return
    gate1 = gates.get("1") or next(iter(gates.values()))
    gate2 = gates.get("2") or gate1
    gate3 = gates.get("3") or gate1
    now = platform_now()
    executed_applied = now - timedelta(days=2, hours=3)
    finished = now - timedelta(days=2, hours=1)
    db.add_all(
        [
            GateOperation(
                site_id=site.id, station_id=gate1.id, gate_name=gate1.name, gate_no=gate1.gate_no or "",
                op_no=f"ZM-{executed_applied:%Y%m%d}-001",
                operation_type="adjust", before_opening_pct=35.0, before_opening_at=now - timedelta(days=2, hours=4),
                target_opening_pct=40.0, after_opening_pct=40.5, planned_at=now - timedelta(days=2),
                reason="按调度指令调整溢洪道闸门开度，控制库水位涨幅。",
                status="executed", applicant="王强", approver="李文", approval_note="同意，注意下游河道安全。",
                applied_at=executed_applied, approved_at=now - timedelta(days=2, hours=2),
                executor="王强", monitor="李文",
                exec_started_at=finished - timedelta(minutes=25), exec_finished_at=finished,
                executed_at=finished,
                level_up_before=184.36, level_down_before=167.28,
                level_up_after=184.31, level_down_after=167.33,
                flow_regime="steady", device_before="normal", device_after="normal",
                checklist=["power", "standby", "path", "limit"],
                signature="王强", signed_at=finished,
                measured_opening_pct=40.2, measured_at=finished - timedelta(minutes=5),
                note="演示记录",
            ),
            GateOperation(
                site_id=site.id, station_id=gate2.id, gate_name=gate2.name, gate_no=gate2.gate_no or "",
                op_no=f"ZM-{now:%Y%m%d}-002",
                operation_type="open", before_opening_pct=40.5, target_opening_pct=45.0,
                planned_at=now + timedelta(days=1),
                reason="降雨前预泄，按汛限水位控制要求降低库水位。",
                status="pending", applicant="王强", monitor="张建国",
                applied_at=now - timedelta(hours=2), note="演示记录",
            ),
            GateOperation(
                site_id=site.id, station_id=gate3.id, gate_name=gate3.name, gate_no=gate3.gate_no or "",
                op_no=f"ZM-{now:%Y%m%d}-003",
                operation_type="close", before_opening_pct=40.5, target_opening_pct=35.0,
                planned_at=now + timedelta(days=3),
                reason="闸门检修前关闭，检修完成后再恢复。",
                status="approved", applicant="李文", approver="张建国", approval_note="同意，检修期间加强巡查。",
                monitor="王强",
                applied_at=now - timedelta(hours=20), approved_at=now - timedelta(hours=18), note="演示记录",
            ),
        ]
    )
    db.flush()


def _seed_dispatch(db: Session, site: Site) -> None:
    """演示调度计划与指令：一条生效计划、一条已关闭指令、一条待回令、一条拟令。"""
    if site.code != "QS001":
        return
    if db.scalars(select(DispatchPlan.id).where(DispatchPlan.site_id == site.id)).first() is not None:
        return
    now = platform_now()
    plan = DispatchPlan(
        site_id=site.id,
        plan_year=now.year,
        plan_type="annual",
        title=f"{now.year} 年度调度运用计划",
        flood_limit_level=site.flood_limit_level or 185.0,
        normal_level=site.normal_level or 186.5,
        dead_level=site.dead_level or 178.0,
        crest_level=site.crest_elevation or 189.0,
        max_discharge=120.0,
        approved_by="临安区水利局",
        approved_on=(now - timedelta(days=60)).date(),
        status="active",
        note="演示登记：按已批准年度计划展示关键控制水位与最大下泄流量；平台不自动执行调度。",
    )
    db.add(plan)
    db.flush()

    executed = db.scalars(
        select(GateOperation)
        .where(GateOperation.site_id == site.id, GateOperation.status == "executed")
        .order_by(GateOperation.executed_at.desc())
    ).first()
    closed = DispatchOrder(
        site_id=site.id,
        order_no=f"DD-{now.year}-001",
        title="降雨前预泄调度指令",
        instruction="将溢洪道闸门开度由 35% 调整至 40%，控制库水位不高于 184.80 m。",
        basis="年度调度运用计划；气象预报未来 24 小时面雨量 38 mm。",
        target_level=184.8,
        target_opening_pct=40.0,
        status="closed",
        drafted_by="李文",
        issued_by="李文",
        issued_at=now - timedelta(days=2, hours=4),
        acknowledged_by="王强",
        acknowledged_at=now - timedelta(days=2, hours=3, minutes=40),
        closed_by="李文",
        closed_at=now - timedelta(days=2),
        feedback="已按指令执行，实际开度 40.5%，库水位回落至 184.62 m；下游河道无异常。",
    )
    db.add(closed)
    db.flush()
    if executed is not None:
        executed.dispatch_order_id = closed.id

    db.add_all(
        [
            DispatchOrder(
                site_id=site.id,
                order_no=f"DD-{now.year}-002",
                title="强降雨过程预泄指令",
                instruction="视降雨落区将闸门开度调整至 45%，库水位控制在汛限 185.00 m 以下。",
                basis="监测预报预警；当前水位低于汛限 0.6 m。",
                target_level=185.0,
                target_opening_pct=45.0,
                status="issued",
                drafted_by="王强",
                issued_by="李文",
                issued_at=now - timedelta(hours=2),
            ),
            DispatchOrder(
                site_id=site.id,
                order_no=f"DD-{now.year}-003",
                title="周末低水位运行安排（拟令）",
                instruction="周末维持当前开度，不安排新的泄流；加强坝下巡查。",
                basis="未来 48 小时无明显降雨过程。",
                target_level=184.5,
                status="draft",
                drafted_by="王强",
            ),
        ]
    )
    db.flush()


def _seed_duty(db: Session, site: Site) -> None:
    """演示值班交接与叫应台账：今日在岗、昨日已交接、三条叫应记录。"""
    if site.code != "QS001":
        return
    now = platform_now()
    today = now.date()
    morning = now.replace(hour=8, minute=0, second=0, microsecond=0)
    # 历史遗留修复：前一天的班次未交接就留在“在岗”，会出现同时多个在岗班次。
    stale = db.scalars(
        select(DutyShift).where(
            DutyShift.site_id == site.id,
            DutyShift.status == "on_duty",
            DutyShift.shift_date < today,
        )
    ).all()
    for shift in stale:
        shift.status = "handed_over"
        shift.ended_at = shift.ended_at or now
        shift.handover_note = shift.handover_note or "演示刷新：该班次未登记交接，按日期补记结束，交接事项未填写。"
    if stale:
        db.flush()
    latest = db.scalars(
        select(DutyShift)
        .where(DutyShift.site_id == site.id)
        .order_by(DutyShift.shift_date.desc(), DutyShift.id.desc())
    ).first()
    if latest is not None:
        # 演示库隔天启动时自动补一条今日在岗记录，避免简报出现“今日未安排值班”
        today_shift = db.scalars(
            select(DutyShift.id).where(DutyShift.site_id == site.id, DutyShift.shift_date == today)
        ).first()
        on_duty = db.scalars(
            select(DutyShift.id).where(DutyShift.site_id == site.id, DutyShift.status == "on_duty")
        ).first()
        if today_shift is None and on_duty is None:
            db.add(
                DutyShift(
                    site_id=site.id,
                    shift_date=today,
                    shift_type=latest.shift_type or "full",
                    leader=latest.leader,
                    leader_phone=latest.leader_phone,
                    members=latest.members,
                    status="on_duty",
                    started_at=morning,
                    created_by="演示刷新",
                )
            )
            db.flush()
        return
    db.add_all(
        [
            DutyShift(
                site_id=site.id,
                shift_date=today,
                shift_type="full",
                leader="李文",
                leader_phone="13800000002",
                members="王强（带班）、赵敏（巡查）",
                status="on_duty",
                started_at=morning,
                created_by="李文",
            ),
            DutyShift(
                site_id=site.id,
                shift_date=today - timedelta(days=1),
                shift_type="day",
                leader="王强",
                leader_phone="13800000003",
                members="赵敏（巡查）",
                status="handed_over",
                handover_note="坝顶及下游坝坡巡查正常；溢洪道闸门开度 40.5%；19:00 后雨量 8.4 mm。",
                incoming_note="关注夜间降雨，明早复核库水位与闸门开度；渗压计 1 号数值略升，已安排复测。",
                started_at=morning - timedelta(days=1),
                ended_at=now.replace(hour=20, minute=0, second=0, microsecond=0) - timedelta(days=1),
                created_by="王强",
            ),
        ]
    )
    db.flush()
    alarm = db.scalars(
        select(Alarm).where(Alarm.site_id == site.id).order_by(Alarm.triggered_at.desc())
    ).first()
    notified = now - timedelta(hours=3)
    db.add_all(
        [
            CalloutRecord(
                site_id=site.id,
                alarm_id=alarm.id if alarm is not None else None,
                person_name="李文",
                person_role="带班领导",
                phone="13800000002",
                channel="phone",
                notified_at=notified,
                answered=True,
                answered_at=notified + timedelta(minutes=4),
                note="已确认预警，安排加密巡查。",
                recorded_by="王强",
            ),
            CalloutRecord(
                site_id=site.id,
                alarm_id=alarm.id if alarm is not None else None,
                person_name="赵敏",
                person_role="巡查员",
                phone="13800000004",
                channel="sms",
                notified_at=notified,
                answered=True,
                answered_at=notified + timedelta(minutes=11),
                note="短信回复收到，已到坝上。",
                recorded_by="王强",
            ),
            CalloutRecord(
                site_id=site.id,
                alarm_id=alarm.id if alarm is not None else None,
                person_name="张建国",
                person_role="技术负责人",
                phone="13800000005",
                channel="phone",
                notified_at=now - timedelta(hours=2),
                answered=False,
                note="未接通，已安排重拨。",
                recorded_by="王强",
            ),
        ]
    )
    db.flush()


def _seed_emergency(db: Session, site: Site) -> None:
    """演示应急响应：一次已结束的Ⅲ级响应、一次进行中的Ⅳ级响应。"""
    if site.code != "QS001":
        return
    now = platform_now()
    if db.scalars(
        select(ManagementRecord.id).where(
            ManagementRecord.site_id == site.id, ManagementRecord.category == "drill"
        )
    ).first() is None:
        db.add(
            ManagementRecord(
                site_id=site.id,
                category="drill",
                title="2026 年防汛应急演练（演示）",
                status="registered",
                occurred_on=(now - timedelta(days=120)).date(),
                note="演练科目：暴雨洪水预警叫应、闸门操作票执行、下游人员转移通知；参加 18 人。发现问题：离线巡检队列未演练，已列入整改。",
            )
        )
        db.flush()
    if db.scalars(select(EmergencyEvent.id).where(EmergencyEvent.site_id == site.id)).first() is not None:
        return
    alarm = db.scalars(
        select(Alarm).where(Alarm.site_id == site.id).order_by(Alarm.triggered_at.desc())
    ).first()
    db.add_all(
        [
            EmergencyEvent(
                site_id=site.id,
                title="强降雨过程Ⅲ级应急响应（演示）",
                event_type="flood",
                level="III",
                status="closed",
                source="manual",
                command_lead="李文",
                measures="启动Ⅲ级响应，24 小时值班；加密坝顶、坝坡和溢洪道巡查；按调度指令预泄，控制库水位不超汛限。",
                started_at=now - timedelta(days=45),
                started_by="李文",
                closed_at=now - timedelta(days=43),
                closed_by="李文",
                review="过程降雨 86 mm，最高库水位 184.92 m，未超汛限；响应期间未发现险情。复盘问题：巡查照片上传不及时，下一次响应前完成离线队列演练。",
            ),
            EmergencyEvent(
                site_id=site.id,
                title="持续降雨防范应急响应（演示）",
                event_type="flood",
                level="IV",
                status="active",
                source="alarm" if alarm is not None else "manual",
                alarm_id=alarm.id if alarm is not None else None,
                command_lead="王强",
                measures="加强值班和坝坡巡查，关注上游水位与渗压变化；暂不调整闸门开度，发现异常立即报告。",
                started_at=now - timedelta(hours=6),
                started_by="王强",
            ),
        ]
    )
    db.flush()


def _seed_supply(db: Session, site: Site) -> None:
    """演示兴利调度：年度供水计划、放水记录与生态流量核定值。"""
    if site.code != "QS001":
        return
    now = platform_now()
    year = now.year
    demo_plan_targets = {"domestic": 200.0, "irrigation": 360.0, "industry": 60.0, "ecological": 100.0}
    if db.scalars(select(SupplyPlan.id).where(SupplyPlan.site_id == site.id)).first() is not None:
        # 旧演示库回填：年度计划量改为与总库容相称的口径（原 1100 万 m³ 接近总库容 1200 万 m³，不合常理）
        existing_plans = db.scalars(select(SupplyPlan).where(SupplyPlan.site_id == site.id)).all()
        if existing_plans and all((plan.note or "").startswith("演示计划") for plan in existing_plans):
            for plan in existing_plans:
                if plan.category in demo_plan_targets:
                    plan.planned_volume_wan_m3 = demo_plan_targets[plan.category]
        # 旧演示库回填：生态流量批复文号与已计量记录的计量方式
        setting = db.scalars(
            select(EcologicalFlowSetting).where(EcologicalFlowSetting.site_id == site.id)
        ).first()
        if setting is not None and not setting.approval_no:
            setting.approval_no = "临水〔2026〕12号（演示）"
            setting.approved_on = (now - timedelta(days=90)).date()
            setting.updated_at = now
        measured_records = db.scalars(
            select(ReleaseRecord).where(
                ReleaseRecord.site_id == site.id,
                ReleaseRecord.measured.is_(True),
                ReleaseRecord.measure_method == "estimate",
            )
        ).all()
        for record in measured_records:
            if record.purpose == "ecological":
                record.measure_method = "velocity"
            elif record.purpose == "domestic":
                record.measure_method = "meter"
            elif record.purpose == "irrigation":
                record.measure_method = "weir"
            else:
                record.measure_method = "other"
        db.flush()
        return
    db.add_all(
        [
            SupplyPlan(
                site_id=site.id, plan_year=year, category="domestic",
                planned_volume_wan_m3=200.0, note="演示计划：生活供水年度计划，按水厂需求分解。",
            ),
            SupplyPlan(
                site_id=site.id, plan_year=year, category="irrigation",
                planned_volume_wan_m3=360.0, note="演示计划：南、北干渠灌区年度灌溉计划。",
            ),
            SupplyPlan(
                site_id=site.id, plan_year=year, category="industry",
                planned_volume_wan_m3=60.0, note="演示计划：工业供水年度计划。",
            ),
            SupplyPlan(
                site_id=site.id, plan_year=year, category="ecological",
                planned_volume_wan_m3=100.0, note="演示计划：下游河道生态流量年度计划。",
            ),
        ]
    )
    db.flush()
    db.add_all(
        [
            ReleaseRecord(
                site_id=site.id, released_at=now - timedelta(days=150), purpose="irrigation",
                target="南干渠灌区", volume_wan_m3=120.0, duration_hours=72, gate_opening_pct=42,
                measured=True, measure_method="weir", note="演示记录：春灌第一轮放水，按渠道量水堰计量。", recorded_by="王强",
            ),
            ReleaseRecord(
                site_id=site.id, released_at=now - timedelta(days=120), purpose="domestic",
                target="青山水厂", volume_wan_m3=60.0, duration_hours=48, gate_opening_pct=35,
                measured=True, measure_method="meter", note="演示记录：生活供水，按水厂取水计量。", recorded_by="王强",
            ),
            ReleaseRecord(
                site_id=site.id, released_at=now - timedelta(days=90), purpose="irrigation",
                target="北干渠灌区", volume_wan_m3=180.0, duration_hours=96, gate_opening_pct=48,
                measured=False, measure_method="estimate", note="演示记录：按开度和时长估算，未计量。", recorded_by="赵敏",
            ),
            ReleaseRecord(
                site_id=site.id, released_at=now - timedelta(days=60), purpose="ecological",
                target="下游河道", volume_wan_m3=45.0, duration_hours=168, gate_opening_pct=20,
                measured=True, measure_method="velocity", note="演示记录：生态流量下泄，按出库流量站统计。", recorded_by="王强",
            ),
            ReleaseRecord(
                site_id=site.id, released_at=now - timedelta(days=30), purpose="domestic",
                target="青山水厂", volume_wan_m3=80.0, duration_hours=60, gate_opening_pct=38,
                measured=True, measure_method="meter", note="演示记录：生活供水，按水厂取水计量。", recorded_by="王强",
            ),
            ReleaseRecord(
                site_id=site.id, released_at=now - timedelta(days=10), purpose="ecological",
                target="下游河道", volume_wan_m3=50.0, duration_hours=168, gate_opening_pct=22,
                measured=True, measure_method="velocity", note="演示记录：生态流量下泄，按出库流量站统计。", recorded_by="王强",
            ),
        ]
    )
    db.add(
        EcologicalFlowSetting(
            site_id=site.id,
            min_flow_m3s=0.35,
            approval_no="临水〔2026〕12号（演示）",
            approved_on=(now - timedelta(days=90)).date(),
            note="演示核定值：按批复的最小下泄流量 0.35 m³/s 登记；实际达标率按出库流量测站统计。",
            updated_at=now,
        )
    )
    db.flush()

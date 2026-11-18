"""领域模型：水库、测站、监测数据、预警、巡检、用户、审计。

设计原则：
- 观测与业务分离：Measurement 只追加不改写，保证追溯。
- 预警规则与预警实例分离，规则可版本化。
- 巡检按点-线-任务-记录-隐患五层，覆盖水利部标准化管理要求。
- 所有业务表带 site_id，便于单县部署与市级多租户演进。
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .config import platform_now
from .db import Base


class Site(Base):
    """水库/工程对象。"""

    __tablename__ = "sites"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    code: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(128), index=True)
    region: Mapped[str] = mapped_column(String(128), default="")
    river: Mapped[str] = mapped_column(String(128), default="")
    reservoir_type: Mapped[str] = mapped_column(String(32), default="small2")
    total_capacity: Mapped[float | None] = mapped_column(Float)
    normal_level: Mapped[float | None] = mapped_column(Float)
    flood_limit_level: Mapped[float | None] = mapped_column(Float)
    # 防洪高水位：防洪库容上边界；未登记时不估算防洪库容
    flood_high_level: Mapped[float | None] = mapped_column(Float)
    design_flood_level: Mapped[float | None] = mapped_column(Float)
    check_flood_level: Mapped[float | None] = mapped_column(Float)
    dam_type: Mapped[str] = mapped_column(String(64), default="")
    dam_height: Mapped[float | None] = mapped_column(Float)
    crest_elevation: Mapped[float | None] = mapped_column(Float)
    dead_level: Mapped[float | None] = mapped_column(Float)
    catchment_area_km2: Mapped[float | None] = mapped_column(Float)
    surface_area_km2: Mapped[float | None] = mapped_column(Float)
    built_year: Mapped[int | None] = mapped_column(Integer)
    safety_category: Mapped[str] = mapped_column(String(32), default="")
    manager: Mapped[str] = mapped_column(String(128), default="")
    responsibility: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    lon: Mapped[float | None] = mapped_column(Float)
    lat: Mapped[float | None] = mapped_column(Float)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)

    stations: Mapped[list["Station"]] = relationship(back_populates="site", cascade="all, delete-orphan")


class Station(Base):
    """测站/测点。metric 决定数据含义，type 决定业务分类。"""

    __tablename__ = "stations"
    __table_args__ = (UniqueConstraint("site_id", "code", name="uq_station_site_code"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    code: Mapped[str] = mapped_column(String(64), index=True)
    telemetry_code: Mapped[str] = mapped_column(String(32), default="", index=True)
    name: Mapped[str] = mapped_column(String(128))
    type: Mapped[str] = mapped_column(String(32), default="water_level")
    metric: Mapped[str] = mapped_column(String(32), default="water_level")
    unit: Mapped[str] = mapped_column(String(16), default="m")
    lon: Mapped[float | None] = mapped_column(Float)
    lat: Mapped[float | None] = mapped_column(Float)
    elevation: Mapped[float | None] = mapped_column(Float)
    # 安全监测断面归属：浸润线需要同一断面不同位置的测点，沿断面位置用于横剖面横坐标
    section_id: Mapped[int | None] = mapped_column(ForeignKey("dam_sections.id"), index=True)
    section_offset_m: Mapped[float | None] = mapped_column(Float)
    # 闸孔编号（同一座泄水建筑物多孔时用于启闭顺序与操作票归属）
    gate_no: Mapped[str] = mapped_column(String(16), default="")
    # 测压管几何：管口/管底高程，用于把渗压换算成管内水位并画测压管剖面
    pipe_top_elevation: Mapped[float | None] = mapped_column(Float)
    pipe_bottom_elevation: Mapped[float | None] = mapped_column(Float)
    # 闸门几何：坎高程、门高、单孔净宽、最大开高（100% 开度对应的提升高度）
    sill_elevation: Mapped[float | None] = mapped_column(Float)
    gate_height_m: Mapped[float | None] = mapped_column(Float)
    gate_width_m: Mapped[float | None] = mapped_column(Float)
    opening_max_m: Mapped[float | None] = mapped_column(Float)
    # 孔口流量系数：有宽度与系数时才计算单孔出流，不按开度硬拆总流量
    gate_coefficient: Mapped[float | None] = mapped_column(Float)
    # GNSS 变形监测网：基点（base）/监测点（monitor），监测点记录所属基点站码与天线高
    gnss_role: Mapped[str] = mapped_column(String(16), default="")
    gnss_base_code: Mapped[str] = mapped_column(String(64), default="")
    antenna_height_m: Mapped[float | None] = mapped_column(Float)
    install_date: Mapped[date | None] = mapped_column(Date)
    manufacturer: Mapped[str] = mapped_column(String(128), default="")
    model: Mapped[str] = mapped_column(String(128), default="")
    range_min: Mapped[float | None] = mapped_column(Float)
    range_max: Mapped[float | None] = mapped_column(Float)
    accuracy: Mapped[str] = mapped_column(String(64), default="")
    expected_interval_minutes: Mapped[int] = mapped_column(Integer, default=60)
    status: Mapped[str] = mapped_column(String(16), default="offline")
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime)
    # 测站考证表：现场属性、高程基面、管理单位与考证记录
    address: Mapped[str] = mapped_column(String(255), default="")
    established_on: Mapped[date | None] = mapped_column(Date)
    datum: Mapped[str] = mapped_column(String(64), default="")
    management_unit: Mapped[str] = mapped_column(String(128), default="")

    @property
    def online(self) -> bool:
        """统一在线口径：状态 + 最近上报时间；接口和页面都读这个字段。"""
        from .services.station_status import station_is_online

        return station_is_online(self)
    observer: Mapped[str] = mapped_column(String(64), default="")
    ledger_note: Mapped[str] = mapped_column(Text, default="")
    ledger_updated_at: Mapped[datetime | None] = mapped_column(DateTime)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)

    site: Mapped[Site] = relationship(back_populates="stations")


class StationInstrument(Base):
    """测点仪器履历与检定证书：支撑考证表、比测与到期提醒。"""

    __tablename__ = "station_instruments"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    station_id: Mapped[int] = mapped_column(ForeignKey("stations.id"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    model: Mapped[str] = mapped_column(String(128), default="")
    serial_no: Mapped[str] = mapped_column(String(128), default="")
    manufacturer: Mapped[str] = mapped_column(String(128), default="")
    install_date: Mapped[date | None] = mapped_column(Date)
    last_calibrated_on: Mapped[date | None] = mapped_column(Date)
    calibration_valid_until: Mapped[date | None] = mapped_column(Date, index=True)
    certificate_no: Mapped[str] = mapped_column(String(128), default="")
    certificate_url: Mapped[str] = mapped_column(String(255), default="")
    status: Mapped[str] = mapped_column(String(16), default="active", index=True)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


# 人工观测来源标记：与遥测同写 measurements 主链，但不代表设备到报，
# 不计入到报率、不刷新测站在线状态。
MANUAL_SOURCE = "manual"


class Measurement(Base):
    """监测数据，只追加。quality: ok/suspect/bad。"""

    __tablename__ = "measurements"
    __table_args__ = (
        # 同一测站、指标、时刻只允许一条，既保证幂等，也避免并发重传写入重复数据
        Index("uq_measurement_station_metric_ts", "station_id", "metric", "ts", unique=True),
        Index("ix_measurement_site_ts", "site_id", "ts"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    station_id: Mapped[int] = mapped_column(ForeignKey("stations.id"), index=True)
    metric: Mapped[str] = mapped_column(String(32), index=True)
    ts: Mapped[datetime] = mapped_column(DateTime, index=True)
    value: Mapped[float] = mapped_column(Float)
    quality: Mapped[str] = mapped_column(String(16), default="ok")
    quality_note: Mapped[str] = mapped_column(String(255), default="")
    quality_updated_by: Mapped[str] = mapped_column(String(64), default="")
    quality_updated_at: Mapped[datetime | None] = mapped_column(DateTime)
    source: Mapped[str] = mapped_column(String(32), default="api")
    raw: Mapped[dict[str, Any] | None] = mapped_column(JSON)


class IngestBatch(Base):
    """补传批次：用于断网续传的幂等控制与运行审计。"""

    __tablename__ = "ingest_batches"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    batch_id: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    station_id: Mapped[int] = mapped_column(ForeignKey("stations.id"), index=True)
    source: Mapped[str] = mapped_column(String(32), default="backfill")
    accepted: Mapped[int] = mapped_column(Integer, default=0)
    duplicates: Mapped[int] = mapped_column(Integer, default=0)
    rejected: Mapped[int] = mapped_column(Integer, default=0)
    first_ts: Mapped[datetime | None] = mapped_column(DateTime)
    last_ts: Mapped[datetime | None] = mapped_column(DateTime)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)


class AlarmRule(Base):
    """预警规则。

    rule_type:
      threshold  阈值比较（operator/threshold_a/threshold_b）
      rate       窗口内变化率（单位/小时），operator 作用于变化率
      trend      最近 trend_points 点的线性斜率（单位/小时）
      forecast   按当前变化率外推 lead_minutes，预测越限时提前预警
      compound   阈值条件与变化率条件同时满足
    level 1 最高。
    """

    __tablename__ = "alarm_rules"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    station_id: Mapped[int | None] = mapped_column(ForeignKey("stations.id"), index=True)
    metric: Mapped[str] = mapped_column(String(32), index=True)
    operator: Mapped[str] = mapped_column(String(16), default="ge")
    threshold_a: Mapped[float] = mapped_column(Float)
    threshold_b: Mapped[float | None] = mapped_column(Float)
    level: Mapped[int] = mapped_column(Integer, default=3)
    name: Mapped[str] = mapped_column(String(128))
    message_template: Mapped[str] = mapped_column(String(255), default="{station} {metric} 触发预警：{value}")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    cooldown_minutes: Mapped[int] = mapped_column(Integer, default=30)
    rule_type: Mapped[str] = mapped_column(String(16), default="threshold")
    window_minutes: Mapped[int] = mapped_column(Integer, default=60)
    trend_points: Mapped[int] = mapped_column(Integer, default=6)
    lead_minutes: Mapped[int] = mapped_column(Integer, default=60)
    rate_operator: Mapped[str] = mapped_column(String(16), default="ge")
    rate_threshold: Mapped[float | None] = mapped_column(Float)
    suppress_lower: Mapped[bool] = mapped_column(Boolean, default=True)
    escalate_minutes: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class Alarm(Base):
    """预警实例。status: open/acked/closed。"""

    __tablename__ = "alarms"
    __table_args__ = (Index("ix_alarm_status_level", "status", "level", "triggered_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    rule_id: Mapped[int | None] = mapped_column(ForeignKey("alarm_rules.id"), index=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    station_id: Mapped[int] = mapped_column(ForeignKey("stations.id"), index=True)
    metric: Mapped[str] = mapped_column(String(32))
    level: Mapped[int] = mapped_column(Integer, default=3)
    value: Mapped[float] = mapped_column(Float)
    message: Mapped[str] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(16), default="open", index=True)
    triggered_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)
    acked_at: Mapped[datetime | None] = mapped_column(DateTime)
    acked_by: Mapped[str] = mapped_column(String(64), default="")
    closed_at: Mapped[datetime | None] = mapped_column(DateTime)
    closed_by: Mapped[str] = mapped_column(String(64), default="")
    close_note: Mapped[str] = mapped_column(String(255), default="")
    trigger_kind: Mapped[str] = mapped_column(String(16), default="threshold")
    baseline_value: Mapped[float | None] = mapped_column(Float)
    trend_slope: Mapped[float | None] = mapped_column(Float)
    projected_value: Mapped[float | None] = mapped_column(Float)
    projected_at: Mapped[datetime | None] = mapped_column(DateTime)
    escalated_at: Mapped[datetime | None] = mapped_column(DateTime)
    escalation_count: Mapped[int] = mapped_column(Integer, default=0)


class InspectionPoint(Base):
    __tablename__ = "inspection_points"
    __table_args__ = (UniqueConstraint("site_id", "code", name="uq_inspection_point_code"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    code: Mapped[str] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(String(128))
    category: Mapped[str] = mapped_column(String(32), default="dam")
    lon: Mapped[float | None] = mapped_column(Float)
    lat: Mapped[float | None] = mapped_column(Float)
    qr_token: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    hazard_types: Mapped[list[str]] = mapped_column(JSON, default=list)
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class InspectionRoute(Base):
    __tablename__ = "inspection_routes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    point_ids: Mapped[list[int]] = mapped_column(JSON, default=list)
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class InspectionTask(Base):
    """type: daily/annual/flood；status: pending/in_progress/done/overdue。"""

    __tablename__ = "inspection_tasks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    route_id: Mapped[int] = mapped_column(ForeignKey("inspection_routes.id"))
    type: Mapped[str] = mapped_column(String(16), default="daily")
    assignee: Mapped[str] = mapped_column(String(64), default="")
    start_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    due_at: Mapped[datetime | None] = mapped_column(DateTime)
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime)
    notes: Mapped[str] = mapped_column(Text, default="")


class InspectionRecord(Base):
    __tablename__ = "inspection_records"
    __table_args__ = (Index("ix_inspection_record_task", "task_id", "recorded_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    task_id: Mapped[int] = mapped_column(ForeignKey("inspection_tasks.id"), index=True)
    point_id: Mapped[int] = mapped_column(ForeignKey("inspection_points.id"), index=True)
    status: Mapped[str] = mapped_column(String(16), default="normal")
    note: Mapped[str] = mapped_column(Text, default="")
    photo_url: Mapped[str] = mapped_column(String(255), default="")
    lon: Mapped[float | None] = mapped_column(Float)
    lat: Mapped[float | None] = mapped_column(Float)
    recorded_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    recorded_by: Mapped[str] = mapped_column(String(64), default="")
    # 记录发生时间由客户端回填（离线补录），提交时间是服务端写入、不可改：
    # 两者相差过大即判为补录，考核与督查要能区分「实时巡的」和「事后补的」。
    submitted_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)
    is_backfill: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    # 防伪标记（只提示不拦截）：照片拍摄时间偏离、定位距点位过远、相邻点推算速度异常
    flags: Mapped[list[str]] = mapped_column(JSON, default=list)
    # 移动端离线队列幂等键：断网重试/多端同步时不重复写入
    client_uuid: Mapped[str | None] = mapped_column(String(64), unique=True, index=True)


class Hazard(Base):
    """隐患闭环：open → rectifying → closed。"""

    __tablename__ = "hazards"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    task_id: Mapped[int | None] = mapped_column(ForeignKey("inspection_tasks.id"))
    point_id: Mapped[int | None] = mapped_column(ForeignKey("inspection_points.id"))
    title: Mapped[str] = mapped_column(String(128))
    severity: Mapped[str] = mapped_column(String(16), default="medium")
    description: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(16), default="open", index=True)  # open/rectifying/closed
    responsible: Mapped[str] = mapped_column(String(64), default="")
    due_at: Mapped[datetime | None] = mapped_column(DateTime)
    rectification: Mapped[str] = mapped_column(Text, default="")
    maintenance_order_id: Mapped[int | None] = mapped_column(ForeignKey("maintenance_orders.id"))
    evidence_url: Mapped[str] = mapped_column(String(255), default="")
    evidence_name: Mapped[str] = mapped_column(String(128), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime)
    closed_by: Mapped[str] = mapped_column(String(64), default="")
    close_note: Mapped[str] = mapped_column(Text, default="")


class User(Base):
    """role: admin/manager/inspector/viewer；site_ids 为空表示全部。"""

    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    full_name: Mapped[str] = mapped_column(String(64), default="")
    role: Mapped[str] = mapped_column(String(16), default="viewer")
    site_ids: Mapped[list[int]] = mapped_column(JSON, default=list)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    failed_attempts: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime)
    password_changed_at: Mapped[datetime | None] = mapped_column(DateTime)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class ManagementRecord(Base):
    """管理台账：制度/培训/资金/预案/演练等四制四管资料的统一登记。

    category: system/training/funding/plan/drill
    status: registered/expired/missing
    """

    __tablename__ = "management_records"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    category: Mapped[str] = mapped_column(String(32), index=True)
    title: Mapped[str] = mapped_column(String(128))
    status: Mapped[str] = mapped_column(String(16), default="registered")
    occurred_on: Mapped[date | None] = mapped_column(Date)
    note: Mapped[str] = mapped_column(Text, default="")
    file_url: Mapped[str] = mapped_column(String(255), default="")
    file_name: Mapped[str] = mapped_column(String(255), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)


class NotificationLog(Base):
    """预警叫应记录：webhook/短信通道的发送结果，未配置也留痕。"""

    __tablename__ = "notification_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    alarm_id: Mapped[int | None] = mapped_column(ForeignKey("alarms.id"), index=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    station_id: Mapped[int | None] = mapped_column(ForeignKey("stations.id"), index=True)
    level: Mapped[int] = mapped_column(Integer, default=3)
    channel: Mapped[str] = mapped_column(String(32), default="webhook")
    target: Mapped[str] = mapped_column(String(255), default="")
    status: Mapped[str] = mapped_column(String(16), default="skipped", index=True)
    response_code: Mapped[int | None] = mapped_column(Integer)
    error: Mapped[str] = mapped_column(String(255), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)


class AuditLog(Base):
    __tablename__ = "audit_logs"
    __table_args__ = (Index("ix_audit_created", "created_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    username: Mapped[str] = mapped_column(String(64), default="", index=True)
    action: Mapped[str] = mapped_column(String(16), default="")
    method: Mapped[str] = mapped_column(String(8), default="")
    path: Mapped[str] = mapped_column(String(255), default="")
    status_code: Mapped[int] = mapped_column(Integer, default=0)
    object_type: Mapped[str] = mapped_column(String(64), default="")
    object_id: Mapped[str] = mapped_column(String(64), default="")
    detail: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    ip: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)


class DikeSegment(Base):
    """堤防分段台账：桩号、长度、级别、风险与巡查责任人。

    risk_level: low/medium/high/major；status: normal/watch/abnormal。
    """

    __tablename__ = "dike_segments"
    __table_args__ = (UniqueConstraint("site_id", "code", name="uq_dike_site_code"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    code: Mapped[str] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(String(128))
    start_station: Mapped[str] = mapped_column(String(32), default="")
    end_station: Mapped[str] = mapped_column(String(32), default="")
    length_km: Mapped[float] = mapped_column(Float, default=0.0)
    dike_type: Mapped[str] = mapped_column(String(32), default="土堤")
    grade: Mapped[str] = mapped_column(String(16), default="5")
    crest_elevation: Mapped[float | None] = mapped_column(Float)
    design_level: Mapped[float | None] = mapped_column(Float)
    risk_level: Mapped[str] = mapped_column(String(16), default="low", index=True)
    status: Mapped[str] = mapped_column(String(16), default="normal", index=True)
    responsible: Mapped[str] = mapped_column(String(64), default="")
    phone: Mapped[str] = mapped_column(String(32), default="")
    inspection_point_id: Mapped[int | None] = mapped_column(ForeignKey("inspection_points.id"))
    last_inspection_at: Mapped[datetime | None] = mapped_column(DateTime)
    next_inspection_at: Mapped[datetime | None] = mapped_column(DateTime)
    lon: Mapped[float | None] = mapped_column(Float)
    lat: Mapped[float | None] = mapped_column(Float)
    notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class RiskSource(Base):
    """危险源清单与风险分级：L×C 计算风险等级，支持季度复核。"""

    __tablename__ = "risk_sources"
    __table_args__ = (UniqueConstraint("site_id", "code", name="uq_risk_site_code"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    code: Mapped[str] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(String(128))
    category: Mapped[str] = mapped_column(String(32), default="dam", index=True)
    location: Mapped[str] = mapped_column(String(128), default="")
    hazard_type: Mapped[str] = mapped_column(String(64), default="")
    likelihood: Mapped[int] = mapped_column(Integer, default=2)
    consequence: Mapped[int] = mapped_column(Integer, default=2)
    risk_level: Mapped[str] = mapped_column(String(16), default="low", index=True)
    control_measures: Mapped[str] = mapped_column(Text, default="")
    monitor_measures: Mapped[str] = mapped_column(Text, default="")
    responsible: Mapped[str] = mapped_column(String(64), default="")
    phone: Mapped[str] = mapped_column(String(32), default="")
    lon: Mapped[float | None] = mapped_column(Float)
    lat: Mapped[float | None] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(16), default="open", index=True)
    identified_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    review_due_at: Mapped[datetime | None] = mapped_column(DateTime)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, onupdate=platform_now)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class EmergencyResource(Base):
    """应急队伍与物资：处置机制的基础台账。category: team/material。"""

    __tablename__ = "emergency_resources"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    category: Mapped[str] = mapped_column(String(16), default="material", index=True)
    name: Mapped[str] = mapped_column(String(128))
    quantity: Mapped[float] = mapped_column(Float, default=0.0)
    unit: Mapped[str] = mapped_column(String(16), default="件")
    location: Mapped[str] = mapped_column(String(128), default="")
    contact: Mapped[str] = mapped_column(String(64), default="")
    phone: Mapped[str] = mapped_column(String(32), default="")
    status: Mapped[str] = mapped_column(String(16), default="ready")
    note: Mapped[str] = mapped_column(Text, default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, onupdate=platform_now)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class DisposalRecord(Base):
    """处置记录：危险源/隐患/预警的联动处置闭环。"""

    __tablename__ = "disposal_records"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    source_type: Mapped[str] = mapped_column(String(16), default="risk", index=True)
    source_id: Mapped[int | None] = mapped_column(Integer)
    title: Mapped[str] = mapped_column(String(128))
    action: Mapped[str] = mapped_column(Text, default="")
    team: Mapped[str] = mapped_column(String(128), default="")
    started_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime)
    result: Mapped[str] = mapped_column(String(32), default="ongoing")
    note: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)


class Asset(Base):
    """工程资产：闸门/启闭机、供电、通信、防雷、视频、白蚁防治设施等。

    category: gate/power/communication/lightning/video/termite/civil
    status: normal/fault/maintenance/retired
    """

    __tablename__ = "assets"
    __table_args__ = (UniqueConstraint("site_id", "code", name="uq_asset_site_code"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    code: Mapped[str] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(String(128))
    category: Mapped[str] = mapped_column(String(32), default="civil", index=True)
    model: Mapped[str] = mapped_column(String(128), default="")
    manufacturer: Mapped[str] = mapped_column(String(128), default="")
    install_date: Mapped[date | None] = mapped_column(Date)
    location: Mapped[str] = mapped_column(String(128), default="")
    status: Mapped[str] = mapped_column(String(16), default="normal", index=True)
    last_check_at: Mapped[datetime | None] = mapped_column(DateTime)
    next_check_at: Mapped[datetime | None] = mapped_column(DateTime)
    responsible: Mapped[str] = mapped_column(String(64), default="")
    phone: Mapped[str] = mapped_column(String(32), default="")
    stream_url: Mapped[str] = mapped_column(String(255), default="")
    # 通信费与设备资料库
    monthly_fee: Mapped[float | None] = mapped_column(Float)
    sim_number: Mapped[str] = mapped_column(String(64), default="")
    fee_expires_on: Mapped[date | None] = mapped_column(Date)
    doc_name: Mapped[str] = mapped_column(String(128), default="")
    doc_url: Mapped[str] = mapped_column(String(255), default="")
    manual_url: Mapped[str] = mapped_column(String(255), default="")
    notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class AssetEvent(Base):
    """设备全生命周期申请：入库/出库/回收/送修/报废，审批后变更资产状态。"""

    __tablename__ = "asset_events"
    __table_args__ = (Index("ix_asset_event_asset_created", "asset_id", "created_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    asset_id: Mapped[int] = mapped_column(ForeignKey("assets.id"), index=True)
    event_type: Mapped[str] = mapped_column(String(24), index=True)
    from_status: Mapped[str] = mapped_column(String(16), default="")
    to_status: Mapped[str] = mapped_column(String(16), default="")
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    applicant: Mapped[str] = mapped_column(String(64), default="")
    approver: Mapped[str] = mapped_column(String(64), default="")
    note: Mapped[str] = mapped_column(Text, default="")
    approval_note: Mapped[str] = mapped_column(Text, default="")
    applied_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    approved_at: Mapped[datetime | None] = mapped_column(DateTime)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)


class MaintenanceOrder(Base):
    """物业化管护工单：维修/保洁/割草/值守/白蚁防治，含验收评分。"""

    __tablename__ = "maintenance_orders"
    __table_args__ = (
        # 周期养护计划同一周期只生成一张工单，重复调度不会重复派单
        Index("uq_maintenance_order_plan_period", "plan_id", "period_key", unique=True),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    code: Mapped[str] = mapped_column(String(64), default="", index=True)
    category: Mapped[str] = mapped_column(String(32), default="repair", index=True)
    title: Mapped[str] = mapped_column(String(128))
    description: Mapped[str] = mapped_column(Text, default="")
    assignee: Mapped[str] = mapped_column(String(64), default="")
    planned_at: Mapped[datetime | None] = mapped_column(DateTime)
    responded_at: Mapped[datetime | None] = mapped_column(DateTime)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime)
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    score: Mapped[int | None] = mapped_column(Integer)
    cost: Mapped[float | None] = mapped_column(Float)
    acceptance_note: Mapped[str] = mapped_column(Text, default="")
    # 由周期计划自动生成时留痕：哪条计划、哪个周期，便于核对「该做的是否做了」
    plan_id: Mapped[int | None] = mapped_column(ForeignKey("maintenance_plans.id"), index=True)
    period_key: Mapped[str] = mapped_column(String(32), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)


class MaintenancePlan(Base):
    """周期性养护计划：按规程重复的割草、清淤、闸门保养、汛前试运行等。

    计划到期由后台生成养护工单；工单仍需响应、完成与验收，平台不代替现场作业。
    """

    __tablename__ = "maintenance_plans"
    __table_args__ = (Index("ix_maintenance_plan_site_due", "site_id", "next_due_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    title: Mapped[str] = mapped_column(String(128))
    category: Mapped[str] = mapped_column(String(32), default="other", index=True)
    cycle: Mapped[str] = mapped_column(String(16), default="monthly")  # daily/weekly/monthly/quarterly/yearly
    standard: Mapped[str] = mapped_column(Text, default="")
    assignee: Mapped[str] = mapped_column(String(64), default="")
    next_due_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    last_generated_at: Mapped[datetime | None] = mapped_column(DateTime)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class PlatformCheckPlan(Base):
    """平台巡检计划：按日/周/月检查平台、通信、数据与备份。"""

    __tablename__ = "platform_check_plans"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    frequency: Mapped[str] = mapped_column(String(16), default="weekly")
    checklist: Mapped[list[str]] = mapped_column(JSON, default=list)
    assignee: Mapped[str] = mapped_column(String(64), default="")
    next_run_at: Mapped[datetime | None] = mapped_column(DateTime, index=True)
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime)
    status: Mapped[str] = mapped_column(String(16), default="active", index=True)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class PlatformCheckRun(Base):
    """平台巡检记录：结果、发现问题与耗时。"""

    __tablename__ = "platform_check_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    plan_id: Mapped[int] = mapped_column(ForeignKey("platform_check_plans.id"), index=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    run_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)
    result: Mapped[str] = mapped_column(String(16), default="ok")
    findings: Mapped[str] = mapped_column(Text, default="")
    duration_minutes: Mapped[int] = mapped_column(Integer, default=0)
    created_by: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class SparePart(Base):
    """备件库存：低于 min_quantity 时在运维体检中告警。"""

    __tablename__ = "spare_parts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    model: Mapped[str] = mapped_column(String(128), default="")
    quantity: Mapped[float] = mapped_column(Float, default=0.0)
    min_quantity: Mapped[float] = mapped_column(Float, default=0.0)
    unit: Mapped[str] = mapped_column(String(16), default="件")
    location: Mapped[str] = mapped_column(String(128), default="")
    status: Mapped[str] = mapped_column(String(16), default="ok")
    note: Mapped[str] = mapped_column(Text, default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, onupdate=platform_now)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class ServiceContract(Base):
    """运维/SLA 合同：服务范围、响应时限、到期提醒。"""

    __tablename__ = "service_contracts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    provider: Mapped[str] = mapped_column(String(128))
    scope: Mapped[str] = mapped_column(Text, default="")
    contact: Mapped[str] = mapped_column(String(64), default="")
    phone: Mapped[str] = mapped_column(String(32), default="")
    start_date: Mapped[date | None] = mapped_column(Date)
    end_date: Mapped[date | None] = mapped_column(Date)
    response_hours: Mapped[int] = mapped_column(Integer, default=24)
    status: Mapped[str] = mapped_column(String(16), default="active", index=True)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class DamSection(Base):
    """大坝安全监测断面：浸润线按断面组织，测点用 section_offset_m 表示沿断面位置。

    design_phreatic 存设计（或校核工况）浸润线折点，格式 [{offset_m, elevation}]，
    只作对比基准，来源和是否演示在 note 中说明。
    """

    __tablename__ = "dam_sections"
    __table_args__ = (UniqueConstraint("site_id", "code", name="uq_dam_section_site_code"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    code: Mapped[str] = mapped_column(String(64), default="")
    name: Mapped[str] = mapped_column(String(128))
    chainage_m: Mapped[float | None] = mapped_column(Float)
    crest_elevation: Mapped[float | None] = mapped_column(Float)
    design_phreatic: Mapped[list[dict] | None] = mapped_column(JSON)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class Weir(Base):
    """量水堰：坝后渗流量的量水建筑物几何与率定参数。

    堰上水位单独建测站（metric=weir_head），流量按堰型公式由水头计算；
    calibrated=False 表示系数未现场率定，页面上要能看出这一点。
    """

    __tablename__ = "weirs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    station_id: Mapped[int | None] = mapped_column(ForeignKey("stations.id"), index=True)
    name: Mapped[str] = mapped_column(String(128), default="坝后量水堰")
    # v90=90°三角堰；rect=矩形堰；trapezoid=梯形堰（暂不计算，返回未配置）
    weir_type: Mapped[str] = mapped_column(String(16), default="v90")
    crest_elevation: Mapped[float | None] = mapped_column(Float)
    notch_width_m: Mapped[float | None] = mapped_column(Float)
    notch_angle_deg: Mapped[float | None] = mapped_column(Float)
    # 流量系数：三角堰 m³/s 口径（Q = C·h^2.5），矩形堰 Q = C·b·h^1.5
    coefficient: Mapped[float | None] = mapped_column(Float)
    calibrated: Mapped[bool] = mapped_column(Boolean, default=False)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class DerivedSnapshot(Base):
    """派生量小时快照：蓄量、特征水位库容与区间库容。

    派生量在请求时按当前库容曲线计算，曲线或参数一改，历史数字就会漂移；
    小时快照把当时的计算结果固化下来，报表和历史回放优先用快照。
    """

    __tablename__ = "derived_snapshots"
    __table_args__ = (UniqueConstraint("site_id", "ts", name="uq_derived_snapshot_site_ts"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    ts: Mapped[datetime] = mapped_column(DateTime, index=True)
    level: Mapped[float | None] = mapped_column(Float)
    storage_wan_m3: Mapped[float | None] = mapped_column(Float)
    total_capacity_wan_m3: Mapped[float | None] = mapped_column(Float)
    storage_ratio: Mapped[float | None] = mapped_column(Float)
    flood_limit_margin_m: Mapped[float | None] = mapped_column(Float)
    remaining_storage_wan_m3: Mapped[float | None] = mapped_column(Float)
    rain_capacity_mm: Mapped[float | None] = mapped_column(Float)
    rain_capacity_pa_mm: Mapped[float | None] = mapped_column(Float)
    reference_levels: Mapped[list | None] = mapped_column(JSON)
    capacity_layers: Mapped[list | None] = mapped_column(JSON)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class SafetyAppraisal(Base):
    """注册登记、安全鉴定、除险加固等工程档案。"""

    __tablename__ = "safety_appraisals"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    category: Mapped[str] = mapped_column(String(32), default="appraisal", index=True)
    title: Mapped[str] = mapped_column(String(128))
    organization: Mapped[str] = mapped_column(String(128), default="")
    appraisal_date: Mapped[date | None] = mapped_column(Date)
    valid_until: Mapped[date | None] = mapped_column(Date)
    conclusion: Mapped[str] = mapped_column(String(128), default="")
    issues: Mapped[str] = mapped_column(Text, default="")
    file_url: Mapped[str] = mapped_column(String(255), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)


class KnowledgeDoc(Base):
    """知识库文档：用于 RAG 检索；site_id 为空表示全局规范/制度。"""

    __tablename__ = "knowledge_docs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int | None] = mapped_column(ForeignKey("sites.id"), index=True)
    category: Mapped[str] = mapped_column(String(32), default="regulation", index=True)
    title: Mapped[str] = mapped_column(String(200), index=True)
    content: Mapped[str] = mapped_column(Text, default="")
    tags: Mapped[list[str]] = mapped_column(JSON, default=list)
    source: Mapped[str] = mapped_column(String(255), default="")
    # 迎检用的原始附件（制度、预案、鉴定报告扫描件），正文只作检索摘要
    file_url: Mapped[str] = mapped_column(String(255), default="")
    file_name: Mapped[str] = mapped_column(String(255), default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, onupdate=platform_now)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class ProvincePushLog(Base):
    """省市平台上报批次：签名、重试与对账依据。"""

    __tablename__ = "province_push_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    batch_id: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    target: Mapped[str] = mapped_column(String(255), default="")
    item_count: Mapped[int] = mapped_column(Integer, default=0)
    payload_hash: Mapped[str] = mapped_column(String(64), default="")
    payload: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    response_code: Mapped[int | None] = mapped_column(Integer)
    error: Mapped[str] = mapped_column(String(255), default="")
    retry_count: Mapped[int] = mapped_column(Integer, default=0)
    last_attempt_at: Mapped[datetime | None] = mapped_column(DateTime)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)


class DischargeCurve(Base):
    """水位-流量关系曲线：Q = a × (H - h0)^b，用于流量推算并标注率定状态。"""

    __tablename__ = "discharge_curves"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    station_id: Mapped[int] = mapped_column(ForeignKey("stations.id"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    h0: Mapped[float] = mapped_column(Float, default=0.0)
    a: Mapped[float] = mapped_column(Float, default=1.0)
    b: Mapped[float] = mapped_column(Float, default=1.5)
    min_level: Mapped[float | None] = mapped_column(Float)
    max_level: Mapped[float | None] = mapped_column(Float)
    calibrated: Mapped[bool] = mapped_column(Boolean, default=False)
    note: Mapped[str] = mapped_column(String(255), default="")
    # 多闸孔/多泄流设施：每孔一条曲线，按闸门开度折算；为空表示总出库曲线。
    gate_station_id: Mapped[int | None] = mapped_column(Integer)
    opening_reference_pct: Mapped[float] = mapped_column(Float, default=100.0)
    # 率定实测点 [{level, flow}] 与拟合优度，便于复核和重算。
    points: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    r2: Mapped[float | None] = mapped_column(Float)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class RainfallForecast(Base):
    """预报面雨量：一次发布、逐时段雨量。

    station_id 为空表示库区/流域面雨量，非空表示单站预报。source 记录来源
    （demo/import/manual/provider），is_demo 让页面和告警明确标注演示预报，
    避免把演示数据当成气象部门预报产品。
    """

    __tablename__ = "rainfall_forecasts"
    __table_args__ = (Index("ix_rainfall_forecast_site_valid", "site_id", "valid_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    station_id: Mapped[int | None] = mapped_column(ForeignKey("stations.id"), index=True)
    issued_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    valid_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    interval_minutes: Mapped[int] = mapped_column(Integer, default=60)
    mm: Mapped[float] = mapped_column(Float, default=0.0)
    source: Mapped[str] = mapped_column(String(32), default="import", index=True)
    method: Mapped[str] = mapped_column(String(32), default="areal")
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)
    note: Mapped[str] = mapped_column(String(255), default="")
    created_by: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class CapacityCurve(Base):
    """水位—库容曲线。

    points 按水位升序：[{"level": 175.0, "storage_wan_m3": 0.0}, ...]。
    平台只用它做水量平衡、入库反推和纳雨能力，不改写原始测量；
    曲线未录入时回退到库面面积估算。
    """

    __tablename__ = "capacity_curves"
    __table_args__ = (UniqueConstraint("site_id", name="uq_capacity_curve_site"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    name: Mapped[str] = mapped_column(String(128), default="水位—库容曲线")
    points: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    calibrated: Mapped[bool] = mapped_column(Boolean, default=False)
    source: Mapped[str] = mapped_column(String(64), default="")
    note: Mapped[str] = mapped_column(String(255), default="")
    updated_by: Mapped[str] = mapped_column(String(64), default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class ForecastRun(Base):
    """一次预报留痕：用于和实况对比，统计不同预见期的误差。"""

    __tablename__ = "forecast_runs"
    __table_args__ = (Index("ix_forecast_run_site_issued", "site_id", "issued_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    issued_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    hours: Mapped[int] = mapped_column(Integer, default=24)
    current_level: Mapped[float] = mapped_column(Float)
    rain_source: Mapped[str] = mapped_column(String(32), default="")
    rain_is_demo: Mapped[bool] = mapped_column(Boolean, default=False)
    total_rain_mm: Mapped[float] = mapped_column(Float, default=0.0)
    predicted: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # 人工修正：只改展示与研判依据，不改原始模型输出，修正人和时间必须留痕。
    adjustments: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    adjust_note: Mapped[str] = mapped_column(Text, default="")
    adjusted_by: Mapped[str] = mapped_column(String(64), default="")
    adjusted_at: Mapped[datetime | None] = mapped_column(DateTime)
    model: Mapped[str] = mapped_column(String(64), default="")
    created_by: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class WeatherFetchStatus(Base):
    """气象预报拉取状态：最后成功/失败时间、连续失败次数，用于判断预报时效。"""

    __tablename__ = "weather_fetch_status"
    __table_args__ = (UniqueConstraint("site_id", name="uq_weather_fetch_status_site"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    provider: Mapped[str] = mapped_column(String(32), default="")
    last_attempt_at: Mapped[datetime | None] = mapped_column(DateTime)
    last_success_at: Mapped[datetime | None] = mapped_column(DateTime)
    last_error: Mapped[str] = mapped_column(String(255), default="")
    last_error_at: Mapped[datetime | None] = mapped_column(DateTime)
    consecutive_failures: Mapped[int] = mapped_column(Integer, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class ForecastParameter(Base):
    """产汇流参数：线性径流系数或 SCS-CN，含前期影响雨量和率定状态。

    没有记录时按线性模型、径流系数 0.55 处理；率定结果写入本表并留痕，
    预报接口和页面明确显示是否已率定。
    """

    __tablename__ = "forecast_parameters"
    __table_args__ = (UniqueConstraint("site_id", name="uq_forecast_parameter_site"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    model: Mapped[str] = mapped_column(String(16), default="linear")  # linear / scs_cn
    runoff_coeff: Mapped[float] = mapped_column(Float, default=0.55)
    curve_number: Mapped[int] = mapped_column(Integer, default=75)
    initial_abstraction_ratio: Mapped[float] = mapped_column(Float, default=0.2)
    pa_max_mm: Mapped[float] = mapped_column(Float, default=60.0)
    pa_decay_k: Mapped[float] = mapped_column(Float, default=0.9)
    baseflow_m3s: Mapped[float] = mapped_column(Float, default=0.0)
    calibrated: Mapped[bool] = mapped_column(Boolean, default=False)
    calibrated_at: Mapped[datetime | None] = mapped_column(DateTime)
    calibrated_by: Mapped[str] = mapped_column(String(64), default="")
    calibration_note: Mapped[str] = mapped_column(String(255), default="")
    note: Mapped[str] = mapped_column(String(255), default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class ServiceLease(Base):
    """后台任务租约：多实例部署时保证升级叫应/省报只有一个实例执行。"""

    __tablename__ = "service_leases"

    name: Mapped[str] = mapped_column(String(64), primary_key=True)
    owner: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(DateTime, index=True)


class AgentConversation(Base):
    """AI 助手会话：按用户与水库隔离，消息留痕支持回放与免责审计。"""

    __tablename__ = "agent_conversations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    title: Mapped[str] = mapped_column(String(200), default="")
    history_json: Mapped[str] = mapped_column(Text, default="")  # pydantic-ai 消息序列化，多轮续接
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, onupdate=platform_now, index=True)


class AgentMessage(Base):
    """会话内的单条消息：user/assistant，content 为 parts 数组（文本、工具调用、工具结果与来源）。"""

    __tablename__ = "agent_messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    conversation_id: Mapped[int] = mapped_column(ForeignKey("agent_conversations.id"), index=True)
    role: Mapped[str] = mapped_column(String(16))  # user / assistant
    content: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    model_name: Mapped[str] = mapped_column(String(64), default="")  # assistant 消息记录模型；local 表示本地规则
    error: Mapped[str] = mapped_column(String(255), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)


class AgentSkill(Base):
    """Agent 技能包登记：SKILL.md 按需加载，来源分内置（随代码交付）与上传。"""

    __tablename__ = "agent_skills"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    title: Mapped[str] = mapped_column(String(200), default="")
    description: Mapped[str] = mapped_column(String(500), default="")
    directory: Mapped[str] = mapped_column(String(255))  # 技能根目录（含 SKILL.md）的绝对或仓库相对路径
    source: Mapped[str] = mapped_column(String(16), default="builtin")  # builtin / uploaded
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    site_id: Mapped[int | None] = mapped_column(ForeignKey("sites.id"), index=True)  # 空=全站可用
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class AgentMcpServer(Base):
    """Agent 可挂载的外部 MCP 服务：仅服务端调用，浏览器不直连。"""

    __tablename__ = "agent_mcp_servers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    url: Mapped[str] = mapped_column(String(500))
    headers: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)  # 仅存键名与值，日志脱敏由调用方负责
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)  # 默认关闭，连通性测试通过后再启用
    site_id: Mapped[int | None] = mapped_column(ForeignKey("sites.id"), index=True)  # 空=全站可用
    remark: Mapped[str] = mapped_column(String(255), default="")
    last_check_at: Mapped[datetime | None] = mapped_column(DateTime)
    last_status: Mapped[str] = mapped_column(String(16), default="")  # ok / error / ""
    last_error: Mapped[str] = mapped_column(String(255), default="")
    last_tools: Mapped[list[str]] = mapped_column(JSON, default=list)
    created_by: Mapped[int] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class VideoChannel(Base):
    """视频通道台账：一台摄像机/一路视频通道，不代表已经接入实时流。

    source_type: gb28181/onvif/rtsp/sample/not_configured
    status: not_configured/online/offline/frozen
    通道不保存账号、密码或带凭据的流地址，只保存通道编号等引用。
    """

    __tablename__ = "video_channels"
    __table_args__ = (UniqueConstraint("site_id", "code", name="uq_video_channel_site_code"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    station_id: Mapped[int | None] = mapped_column(ForeignKey("stations.id"), index=True)
    asset_id: Mapped[int | None] = mapped_column(ForeignKey("assets.id"), index=True)
    code: Mapped[str] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(String(128))
    source_type: Mapped[str] = mapped_column(String(16), default="not_configured")
    channel_ref: Mapped[str] = mapped_column(String(128), default="")
    vendor: Mapped[str] = mapped_column(String(64), default="")
    model: Mapped[str] = mapped_column(String(64), default="")
    ptz_supported: Mapped[bool] = mapped_column(Boolean, default=False)
    presets: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    status: Mapped[str] = mapped_column(String(16), default="not_configured", index=True)
    last_frame_at: Mapped[datetime | None] = mapped_column(DateTime)
    last_error: Mapped[str] = mapped_column(String(255), default="")
    # 演示/回放视频（同源静态文件）；不是实时流，接入 GB28181 后改用播放地址
    preview_video_path: Mapped[str] = mapped_column(String(255), default="")
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class GaugeCalibration(Base):
    """水尺标定：把画面里的尺面读数换算为水位。

    gauge_type: decimal_e/short/long/segmented/concrete/oblique/block/virtual
    status: sample（离线样例）/uncalibrated（未标定）/configured（已配置）/validated（现场比测通过）
    """

    __tablename__ = "gauge_calibrations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    station_id: Mapped[int] = mapped_column(ForeignKey("stations.id"), index=True)
    channel_id: Mapped[int] = mapped_column(ForeignKey("video_channels.id"), index=True)
    gauge_type: Mapped[str] = mapped_column(String(24), default="decimal_e")
    unit: Mapped[str] = mapped_column(String(8), default="m")
    base_value_m: Mapped[float | None] = mapped_column(Float)
    correction_m: Mapped[float] = mapped_column(Float, default=0.0)
    sensitivity: Mapped[float | None] = mapped_column(Float)
    roi: Mapped[list[float]] = mapped_column(JSON, default=list)
    scene_name: Mapped[str] = mapped_column(String(64), default="")
    preset_index: Mapped[int | None] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16), default="uncalibrated", index=True)
    calibrated_at: Mapped[datetime | None] = mapped_column(DateTime)
    calibrated_by: Mapped[str] = mapped_column(String(64), default="")
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class GaugeReading(Base):
    """单次水尺识别记录：保留原图/标注图、诊断字段和人工复核留痕。"""

    __tablename__ = "gauge_readings"
    __table_args__ = (Index("ix_gauge_reading_station_captured", "station_id", "captured_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    station_id: Mapped[int] = mapped_column(ForeignKey("stations.id"), index=True)
    channel_id: Mapped[int | None] = mapped_column(ForeignKey("video_channels.id"), index=True)
    calibration_id: Mapped[int | None] = mapped_column(ForeignKey("gauge_calibrations.id"), index=True)
    captured_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)
    level_m: Mapped[float | None] = mapped_column(Float)  # 尺面读数；未标定时不换算为海拔
    status: Mapped[str] = mapped_column(String(16), default="unreadable", index=True)  # estimated/unreadable/failed
    source: Mapped[str] = mapped_column(String(16), default="algorithm")  # algorithm/sample/manual/ingested
    method: Mapped[str] = mapped_column(String(128), default="")
    elapsed_ms: Mapped[int | None] = mapped_column(Integer)
    anchors_count: Mapped[int] = mapped_column(Integer, default=0)
    residual_m: Mapped[float | None] = mapped_column(Float)
    waterline_y: Mapped[float | None] = mapped_column(Float)
    reason: Mapped[str] = mapped_column(Text, default="")
    image_path: Mapped[str] = mapped_column(String(255), default="")
    annotated_path: Mapped[str] = mapped_column(String(255), default="")
    review_status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    review_value_m: Mapped[float | None] = mapped_column(Float)
    review_note: Mapped[str] = mapped_column(Text, default="")
    reviewed_by: Mapped[str] = mapped_column(String(64), default="")
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime)
    # 复核确认后写入监测主链的观测；样例/模拟演示或未标定时为空
    measurement_id: Mapped[int | None] = mapped_column(Integer, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)


class GateOperation(Base):
    """闸门启闭操作票：申请、批准、执行与取消全程留痕。

    after_opening_pct 由执行人填写，平台不根据遥测自动补造执行结果；
    measured_opening_pct 是执行结束时刻附近的遥测开度，只用于对账展示。
    记录字段按 SL/T 722—2020 与物业化考核口径齐备，可直接打印成运行操作记录。
    """

    __tablename__ = "gate_operations"
    __table_args__ = (
        Index("ix_gate_operation_site_applied", "site_id", "applied_at"),
        UniqueConstraint("site_id", "op_no", name="uq_gate_operation_site_no"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    station_id: Mapped[int] = mapped_column(ForeignKey("stations.id"), index=True)
    # 票号：ZM-YYYYMMDD-NNN，按月分册归档与打印用
    op_no: Mapped[str] = mapped_column(String(32), default="", index=True)
    gate_name: Mapped[str] = mapped_column(String(128), default="")
    gate_no: Mapped[str] = mapped_column(String(16), default="")
    # 由调度指令发起的操作票保留指令来源，便于"指令-操作-执行"对账
    dispatch_order_id: Mapped[int | None] = mapped_column(ForeignKey("dispatch_orders.id"), index=True)
    operation_type: Mapped[str] = mapped_column(String(16), default="adjust")  # open/close/adjust
    before_opening_pct: Mapped[float | None] = mapped_column(Float)
    before_opening_at: Mapped[datetime | None] = mapped_column(DateTime)
    target_opening_pct: Mapped[float] = mapped_column(Float)
    after_opening_pct: Mapped[float | None] = mapped_column(Float)
    planned_at: Mapped[datetime | None] = mapped_column(DateTime)
    reason: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)  # pending/approved/executed/cancelled
    applicant: Mapped[str] = mapped_column(String(64), default="")
    approver: Mapped[str] = mapped_column(String(64), default="")
    approval_note: Mapped[str] = mapped_column(Text, default="")
    applied_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)
    approved_at: Mapped[datetime | None] = mapped_column(DateTime)
    executor: Mapped[str] = mapped_column(String(64), default="")
    monitor: Mapped[str] = mapped_column(String(64), default="")
    exec_started_at: Mapped[datetime | None] = mapped_column(DateTime)
    exec_finished_at: Mapped[datetime | None] = mapped_column(DateTime)
    executed_at: Mapped[datetime | None] = mapped_column(DateTime)
    # 执行前后上下游水位与流态快照；来源为实测，允许操作人按现场记录修正
    level_up_before: Mapped[float | None] = mapped_column(Float)
    level_down_before: Mapped[float | None] = mapped_column(Float)
    level_up_after: Mapped[float | None] = mapped_column(Float)
    level_down_after: Mapped[float | None] = mapped_column(Float)
    flow_regime: Mapped[str] = mapped_column(String(16), default="")  # steady/unsteady/mixed/unknown
    device_before: Mapped[str] = mapped_column(String(16), default="")  # normal/abnormal
    device_after: Mapped[str] = mapped_column(String(16), default="")
    abnormal: Mapped[str] = mapped_column(Text, default="")
    measures: Mapped[str] = mapped_column(Text, default="")
    # 操作前检查清单（电源/备用启闭方式/路径卡阻/限位）
    checklist: Mapped[list[str]] = mapped_column(JSON, default=list)
    signature: Mapped[str] = mapped_column(String(64), default="")
    signed_at: Mapped[datetime | None] = mapped_column(DateTime)
    # 执行结束时刻附近的遥测开度，仅用于与登记值对账
    measured_opening_pct: Mapped[float | None] = mapped_column(Float)
    measured_at: Mapped[datetime | None] = mapped_column(DateTime)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class DispatchPlan(Base):
    """调度计划：登记管理单位编制、主管部门批准的关键控制参数。

    平台只登记与展示，不自动生成调度指令，也不替代有调度权限单位的决定。
    """

    __tablename__ = "dispatch_plans"
    __table_args__ = (Index("ix_dispatch_plan_site_year", "site_id", "plan_year"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    plan_year: Mapped[int] = mapped_column(Integer, default=2026)
    plan_type: Mapped[str] = mapped_column(String(16), default="annual")  # annual/flood/benefit/emergency
    title: Mapped[str] = mapped_column(String(200), default="")
    flood_limit_level: Mapped[float | None] = mapped_column(Float)
    normal_level: Mapped[float | None] = mapped_column(Float)
    dead_level: Mapped[float | None] = mapped_column(Float)
    crest_level: Mapped[float | None] = mapped_column(Float)
    max_discharge: Mapped[float | None] = mapped_column(Float)
    approved_by: Mapped[str] = mapped_column(String(128), default="")
    approved_on: Mapped[date | None] = mapped_column(Date)
    status: Mapped[str] = mapped_column(String(16), default="draft", index=True)  # draft/active/archived
    note: Mapped[str] = mapped_column(Text, default="")
    file_url: Mapped[str] = mapped_column(String(255), default="")
    file_name: Mapped[str] = mapped_column(String(128), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class DispatchOrder(Base):
    """调度指令：拟令、下达、回令、执行关闭全程留痕。

    指令由有权限的人员下达和关闭；平台不根据预报结果自动生成或自动执行指令。
    """

    __tablename__ = "dispatch_orders"
    __table_args__ = (Index("ix_dispatch_order_site_issued", "site_id", "issued_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    order_no: Mapped[str] = mapped_column(String(32), index=True)
    title: Mapped[str] = mapped_column(String(200), default="")
    instruction: Mapped[str] = mapped_column(Text, default="")
    basis: Mapped[str] = mapped_column(Text, default="")
    target_level: Mapped[float | None] = mapped_column(Float)
    target_opening_pct: Mapped[float | None] = mapped_column(Float)
    # 需通知下游：开闸前必须通知沿河对象并留痕，否则不允许建操作票
    downstream_notice_required: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String(16), default="draft", index=True)  # draft/issued/acknowledged/closed/cancelled
    drafted_by: Mapped[str] = mapped_column(String(64), default="")
    issued_by: Mapped[str] = mapped_column(String(64), default="")
    issued_at: Mapped[datetime | None] = mapped_column(DateTime)
    acknowledged_by: Mapped[str] = mapped_column(String(64), default="")
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime)
    closed_by: Mapped[str] = mapped_column(String(64), default="")
    closed_at: Mapped[datetime | None] = mapped_column(DateTime)
    feedback: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class DispatchNotice(Base):
    """调度指令的下游通知留痕。

    开闸前通知下游是属地责任事项：平台只登记谁在什么时间、用什么方式通知了
    哪个对象、对方是否确认，不代替属地政府组织转移，也不自动发送通知。
    """

    __tablename__ = "dispatch_notices"
    __table_args__ = (Index("ix_dispatch_notice_order", "order_id", "notified_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("dispatch_orders.id"), index=True)
    # 关联下游对象台账时留痕；对象不在台账时可只填名称
    target_id: Mapped[int | None] = mapped_column(ForeignKey("dam_break_targets.id"), index=True)
    target_name: Mapped[str] = mapped_column(String(128))
    channel: Mapped[str] = mapped_column(String(16), default="phone")  # phone/sms/voice/wecom/broadcast/other
    contact: Mapped[str] = mapped_column(String(64), default="")
    notified_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    notified_by: Mapped[str] = mapped_column(String(64), default="")
    acknowledged: Mapped[bool] = mapped_column(Boolean, default=False)
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class DutyShift(Base):
    """值班安排与交接班记录：谁在岗、交接了什么、下一班需要注意什么。"""

    __tablename__ = "duty_shifts"
    __table_args__ = (Index("ix_duty_shift_site_date", "site_id", "shift_date"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    shift_date: Mapped[date] = mapped_column(Date, index=True)
    shift_type: Mapped[str] = mapped_column(String(16), default="day")  # day/night/full
    leader: Mapped[str] = mapped_column(String(64), default="")
    leader_phone: Mapped[str] = mapped_column(String(32), default="")
    members: Mapped[str] = mapped_column(String(255), default="")
    status: Mapped[str] = mapped_column(String(16), default="planned", index=True)  # planned/on_duty/handed_over
    handover_note: Mapped[str] = mapped_column(Text, default="")
    incoming_note: Mapped[str] = mapped_column(Text, default="")
    started_at: Mapped[datetime | None] = mapped_column(DateTime)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime)
    created_by: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class CalloutRecord(Base):
    """叫应台账：通知了谁、是否应答、何时应答。

    通知发送成功不等于对方应答，必须由值班人员补登应答结果。
    """

    __tablename__ = "callout_records"
    __table_args__ = (Index("ix_callout_site_notified", "site_id", "notified_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    alarm_id: Mapped[int | None] = mapped_column(ForeignKey("alarms.id"), index=True)
    person_name: Mapped[str] = mapped_column(String(64), default="")
    person_role: Mapped[str] = mapped_column(String(64), default="")
    phone: Mapped[str] = mapped_column(String(32), default="")
    channel: Mapped[str] = mapped_column(String(16), default="phone")  # phone/sms/voice/wecom
    notified_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)
    answered: Mapped[bool] = mapped_column(Boolean, default=False)
    answered_at: Mapped[datetime | None] = mapped_column(DateTime)
    answer_method: Mapped[str] = mapped_column(String(32), default="")  # 电话回拨/短信回复/当面确认等
    note: Mapped[str] = mapped_column(Text, default="")
    recorded_by: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class EmergencyEvent(Base):
    """应急响应事件：启动、处置、结束与复盘全程留痕。

    平台只记录响应过程，不替代属地政府或防汛指挥机构的决策；
    响应级别、指挥人员和处置措施由有权限人员填写。
    """

    __tablename__ = "emergency_events"
    __table_args__ = (Index("ix_emergency_event_site_started", "site_id", "started_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    title: Mapped[str] = mapped_column(String(200), default="")
    event_type: Mapped[str] = mapped_column(String(16), default="flood", index=True)  # flood/landslide/seepage/damage/power/other
    level: Mapped[str] = mapped_column(String(8), default="IV", index=True)  # I/II/III/IV
    status: Mapped[str] = mapped_column(String(16), default="active", index=True)  # active/closed
    source: Mapped[str] = mapped_column(String(16), default="manual")  # manual/alarm/inspection
    alarm_id: Mapped[int | None] = mapped_column(ForeignKey("alarms.id"), index=True)
    command_lead: Mapped[str] = mapped_column(String(64), default="")
    measures: Mapped[str] = mapped_column(Text, default="")
    started_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)
    started_by: Mapped[str] = mapped_column(String(64), default="")
    closed_at: Mapped[datetime | None] = mapped_column(DateTime)
    closed_by: Mapped[str] = mapped_column(String(64), default="")
    review: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class SupplyPlan(Base):
    """年度兴利供水计划：按用途登记计划供水量，实际放水以放水记录为准。"""

    __tablename__ = "supply_plans"
    __table_args__ = (
        UniqueConstraint("site_id", "plan_year", "category", name="uq_supply_plan_site_year_category"),
        Index("ix_supply_plan_site_year", "site_id", "plan_year"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    plan_year: Mapped[int] = mapped_column(Integer, default=2026)
    category: Mapped[str] = mapped_column(String(16), default="irrigation")  # domestic/irrigation/industry/ecological/other
    planned_volume_wan_m3: Mapped[float] = mapped_column(Float, default=0.0)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class ReleaseRecord(Base):
    """放水记录：人工登记的供水、灌溉、生态或防洪放水，不自动由遥测推算。"""

    __tablename__ = "release_records"
    __table_args__ = (Index("ix_release_site_time", "site_id", "released_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    released_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)
    purpose: Mapped[str] = mapped_column(String(16), default="irrigation", index=True)  # domestic/irrigation/industry/ecological/flood/other
    target: Mapped[str] = mapped_column(String(128), default="")
    volume_wan_m3: Mapped[float] = mapped_column(Float, default=0.0)
    duration_hours: Mapped[float | None] = mapped_column(Float)
    gate_opening_pct: Mapped[float | None] = mapped_column(Float)
    measured: Mapped[bool] = mapped_column(Boolean, default=False)
    measure_method: Mapped[str] = mapped_column(String(16), default="estimate")  # weir/meter/electric/velocity/estimate/other
    evidence_url: Mapped[str] = mapped_column(String(255), default="")
    evidence_name: Mapped[str] = mapped_column(String(255), default="")
    note: Mapped[str] = mapped_column(Text, default="")
    recorded_by: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class EcologicalFlowSetting(Base):
    """生态流量核定值：按批复文件登记最小下泄流量，达标率按实测出库流量统计。"""

    __tablename__ = "ecological_flow_settings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), unique=True, index=True)
    min_flow_m3s: Mapped[float] = mapped_column(Float, default=0.0)
    approval_no: Mapped[str] = mapped_column(String(128), default="")
    approved_on: Mapped[date | None] = mapped_column(Date)
    file_url: Mapped[str] = mapped_column(String(255), default="")
    file_name: Mapped[str] = mapped_column(String(255), default="")
    note: Mapped[str] = mapped_column(Text, default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class AssessmentIndicator(Base):
    """考核指标与权重：每座水库首次进入考核页时按平台默认模板生成一份，可各自调整。

    method=auto 的指标只能使用 services/assessment.py 里已实现的取数口径（source_key），
    method=manual 的指标由人工评分并填写依据，平台不代替判断。
    """

    __tablename__ = "assessment_indicators"
    __table_args__ = (UniqueConstraint("site_id", "code", name="uq_assessment_indicator_site_code"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    code: Mapped[str] = mapped_column(String(48))
    name: Mapped[str] = mapped_column(String(64))
    category: Mapped[str] = mapped_column(String(16), default="监测预警")
    weight: Mapped[float] = mapped_column(Float, default=0.0)
    method: Mapped[str] = mapped_column(String(8), default="auto")  # auto/manual
    source_key: Mapped[str] = mapped_column(String(32), default="")
    description: Mapped[str] = mapped_column(Text, default="")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class AssessmentManualScore(Base):
    """人工评分：同一水库、同一指标、同一期间只保留一条，改分留痕在 updated_by/updated_at。"""

    __tablename__ = "assessment_manual_scores"
    __table_args__ = (
        UniqueConstraint("site_id", "code", "period_start", "period_end", name="uq_assessment_manual_period"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    code: Mapped[str] = mapped_column(String(48), index=True)
    period_start: Mapped[date] = mapped_column(Date, index=True)
    period_end: Mapped[date] = mapped_column(Date, index=True)
    score: Mapped[float] = mapped_column(Float, default=0.0)
    weight: Mapped[float] = mapped_column(Float, default=0.0)
    note: Mapped[str] = mapped_column(Text, default="")
    scored_by: Mapped[str] = mapped_column(String(64), default="")
    scored_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class AssessmentRun(Base):
    """考核结果快照：保存当时的指标明细，后续数据变化不改写已归档结果。"""

    __tablename__ = "assessment_runs"
    __table_args__ = (Index("ix_assessment_run_site_period", "site_id", "period_end"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    period_start: Mapped[date] = mapped_column(Date)
    period_end: Mapped[date] = mapped_column(Date)
    total_score: Mapped[float] = mapped_column(Float, default=0.0)
    grade: Mapped[str] = mapped_column(String(16), default="")
    included_weight: Mapped[float] = mapped_column(Float, default=0.0)
    item_count: Mapped[int] = mapped_column(Integer, default=0)
    detail: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    note: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class SupervisionTask(Base):
    """运行管理督查任务：上级检查、专项督查或自查，一次任务下挂问题清单。"""

    __tablename__ = "supervision_tasks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    kind: Mapped[str] = mapped_column(String(16), default="self")  # superior/special/self/flood
    source: Mapped[str] = mapped_column(String(64), default="")  # 组织督查的单位
    leader: Mapped[str] = mapped_column(String(64), default="")
    members: Mapped[str] = mapped_column(String(255), default="")
    planned_on: Mapped[date | None] = mapped_column(Date)
    started_on: Mapped[date | None] = mapped_column(Date)
    ended_on: Mapped[date | None] = mapped_column(Date, index=True)
    status: Mapped[str] = mapped_column(String(16), default="planned", index=True)  # planned/in_progress/closed
    summary: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class SupervisionIssue(Base):
    """督查发现问题：登记→整改→复核销号，未闭环与逾期进入考核与一页纸。"""

    __tablename__ = "supervision_issues"
    __table_args__ = (Index("ix_supervision_issue_site_status", "site_id", "status"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    task_id: Mapped[int | None] = mapped_column(ForeignKey("supervision_tasks.id"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    category: Mapped[str] = mapped_column(String(16), default="engineering")  # engineering/equipment/management/archive/safety
    severity: Mapped[str] = mapped_column(String(16), default="medium")  # major/medium/minor
    description: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(16), default="open", index=True)  # open/rectifying/closed
    responsible: Mapped[str] = mapped_column(String(64), default="")
    due_on: Mapped[date | None] = mapped_column(Date)
    rectification: Mapped[str] = mapped_column(Text, default="")
    evidence_url: Mapped[str] = mapped_column(String(255), default="")
    evidence_name: Mapped[str] = mapped_column(String(255), default="")
    closed_by: Mapped[str] = mapped_column(String(64), default="")
    closed_at: Mapped[datetime | None] = mapped_column(DateTime)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class DamDefectRecord(Base):
    """病险水库认定与整改：认定结论、限制运用措施、整改与销号。

    平台只登记主管部门认定结果，不自行判定病险等级。
    """

    __tablename__ = "dam_defect_records"
    __table_args__ = (Index("ix_dam_defect_site_status", "site_id", "status"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    level: Mapped[str] = mapped_column(String(16), default="class3")  # class1/class2/class3
    identified_on: Mapped[date | None] = mapped_column(Date, index=True)
    defect_types: Mapped[list[str]] = mapped_column(JSON, default=list)  # flood/structure/seepage/metal/other
    conclusion: Mapped[str] = mapped_column(Text, default="")
    authority: Mapped[str] = mapped_column(String(128), default="")  # 认定单位
    document_no: Mapped[str] = mapped_column(String(128), default="")
    restriction: Mapped[str] = mapped_column(Text, default="")  # 限制运用措施
    status: Mapped[str] = mapped_column(String(16), default="identified", index=True)  # identified/rectifying/closed
    plan: Mapped[str] = mapped_column(Text, default="")
    closed_on: Mapped[date | None] = mapped_column(Date)
    note: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class DecommissionRequest(Base):
    """降等报废：申请、技术认定、主管部门批复与生效。平台不自动改水库名录。"""

    __tablename__ = "decommission_requests"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    kind: Mapped[str] = mapped_column(String(16), default="downgrade")  # downgrade/scrap
    reason: Mapped[str] = mapped_column(Text, default="")
    technical_conclusion: Mapped[str] = mapped_column(Text, default="")
    authority: Mapped[str] = mapped_column(String(128), default="")
    approval_no: Mapped[str] = mapped_column(String(128), default="")
    approved_on: Mapped[date | None] = mapped_column(Date)
    status: Mapped[str] = mapped_column(String(16), default="draft", index=True)  # draft/submitted/approved/rejected/effective
    effective_on: Mapped[date | None] = mapped_column(Date)
    file_url: Mapped[str] = mapped_column(String(255), default="")
    file_name: Mapped[str] = mapped_column(String(255), default="")
    note: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class TermitePoint(Base):
    """白蚁监测桩/诱杀装置台账：设备数据未接入时，检查记录由人工登记。"""

    __tablename__ = "termite_points"
    __table_args__ = (UniqueConstraint("site_id", "code", name="uq_termite_point_site_code"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    code: Mapped[str] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(String(128))
    kind: Mapped[str] = mapped_column(String(16), default="pile")  # pile/bait
    location: Mapped[str] = mapped_column(String(255), default="")
    lon: Mapped[float | None] = mapped_column(Float)
    lat: Mapped[float | None] = mapped_column(Float)
    installed_on: Mapped[date | None] = mapped_column(Date)
    # 装置状态与危害状态分开存：device_status 表达监测桩/诱饵装置本身（在位/离线/损坏），
    # hazard_level 表达检查结论；“需关注”由 hazard_level != none 派生，不再单独存一个混合状态。
    device_status: Mapped[str] = mapped_column(String(16), default="normal", index=True)  # normal/offline/damaged
    hazard_level: Mapped[str] = mapped_column(String(16), default="none")  # none/light/moderate/severe
    last_checked_on: Mapped[date | None] = mapped_column(Date)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class TermiteCheck(Base):
    """白蚁检查记录：发现危害后可转管护工单进行防治。"""

    __tablename__ = "termite_checks"
    __table_args__ = (Index("ix_termite_check_site_time", "site_id", "checked_on"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    point_id: Mapped[int] = mapped_column(ForeignKey("termite_points.id"), index=True)
    checked_on: Mapped[date] = mapped_column(Date, index=True)
    result: Mapped[str] = mapped_column(String(16), default="normal")  # normal/termite/damaged
    severity: Mapped[str] = mapped_column(String(16), default="none")  # none/light/moderate/severe
    action: Mapped[str] = mapped_column(Text, default="")
    note: Mapped[str] = mapped_column(Text, default="")
    photo_url: Mapped[str] = mapped_column(String(255), default="")
    recorded_by: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class IntrusionEvent(Base):
    """入侵检测告警：视频智能分析结果接入，或现场人工上报。

    source=vms 表示由视频平台推送；未接入视频智能分析时页面只显示未接入，
    人工上报的记录标 source=manual，不冒充设备告警。
    """

    __tablename__ = "intrusion_events"
    __table_args__ = (Index("ix_intrusion_site_time", "site_id", "occurred_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    channel_id: Mapped[int | None] = mapped_column(ForeignKey("video_channels.id"), index=True)
    event_type: Mapped[str] = mapped_column(String(16), default="intrusion")  # intrusion/cross_line/loiter/other
    occurred_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now, index=True)
    confidence: Mapped[float | None] = mapped_column(Float)
    snapshot_url: Mapped[str] = mapped_column(String(255), default="")
    status: Mapped[str] = mapped_column(String(16), default="open", index=True)  # open/acked/closed
    source: Mapped[str] = mapped_column(String(16), default="vms")  # vms/manual
    handled_by: Mapped[str] = mapped_column(String(64), default="")
    handled_at: Mapped[datetime | None] = mapped_column(DateTime)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)


class DamBreakTarget(Base):
    """溃坝下游影响对象台账：只登记对象位置、高程与人口，不做洪水演进计算。"""

    __tablename__ = "dam_break_targets"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    site_id: Mapped[int] = mapped_column(ForeignKey("sites.id"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    kind: Mapped[str] = mapped_column(String(16), default="village")  # village/school/hospital/factory/road/bridge/farmland
    lon: Mapped[float | None] = mapped_column(Float)
    lat: Mapped[float | None] = mapped_column(Float)
    population: Mapped[int | None] = mapped_column(Integer)
    distance_km: Mapped[float | None] = mapped_column(Float)
    ground_elevation: Mapped[float | None] = mapped_column(Float)
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=platform_now)

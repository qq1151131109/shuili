"""API 输入输出模型。"""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, StringConstraints, field_validator


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---------- auth ----------
class LoginRequest(BaseModel):
    username: str
    password: str


class UserOut(ORMModel):
    id: int
    username: str
    full_name: str
    role: str
    site_ids: list[int] = Field(default_factory=list)
    active: bool = True


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut


# ---------- site / station ----------
class SiteCreate(BaseModel):
    code: str
    name: str
    region: str = ""
    river: str = ""
    reservoir_type: str = "small2"
    total_capacity: float | None = None
    normal_level: float | None = None
    flood_limit_level: float | None = None
    flood_high_level: float | None = None
    design_flood_level: float | None = None
    check_flood_level: float | None = None
    dam_type: str = ""
    dam_height: float | None = None
    crest_elevation: float | None = None
    dead_level: float | None = None
    catchment_area_km2: float | None = None
    surface_area_km2: float | None = None
    built_year: int | None = None
    safety_category: str = ""
    manager: str = ""
    responsibility: dict[str, Any] = Field(default_factory=dict)
    lon: float | None = None
    lat: float | None = None


class SiteOut(ORMModel):
    id: int
    code: str
    name: str
    region: str
    river: str
    reservoir_type: str
    total_capacity: float | None
    normal_level: float | None
    flood_limit_level: float | None
    flood_high_level: float | None
    design_flood_level: float | None
    check_flood_level: float | None
    dam_type: str
    dam_height: float | None
    crest_elevation: float | None
    dead_level: float | None
    catchment_area_km2: float | None
    surface_area_km2: float | None
    built_year: int | None
    safety_category: str
    manager: str
    responsibility: dict[str, Any]
    lon: float | None
    lat: float | None


class StationCreate(BaseModel):
    site_id: int
    code: str
    telemetry_code: str = ""
    name: str
    type: str = "water_level"
    metric: str = "water_level"
    unit: str = "m"
    lon: float | None = None
    lat: float | None = None
    elevation: float | None = None
    gate_no: str = ""
    install_date: date | None = None
    manufacturer: str = ""
    model: str = ""
    range_min: float | None = None
    range_max: float | None = None
    accuracy: str = ""
    expected_interval_minutes: int = 60
    status: str = "online"
    address: str = ""
    established_on: date | None = None
    datum: str = ""
    management_unit: str = ""
    observer: str = ""
    ledger_note: str = ""


class StationOut(ORMModel):
    id: int
    site_id: int
    code: str
    telemetry_code: str
    name: str
    type: str
    metric: str
    unit: str
    lon: float | None
    lat: float | None
    elevation: float | None
    gate_no: str = ""
    manufacturer: str
    model: str
    range_min: float | None
    range_max: float | None
    accuracy: str
    expected_interval_minutes: int
    status: str
    online: bool = False
    last_seen_at: datetime | None
    install_date: date | None = None
    address: str = ""
    established_on: date | None = None
    datum: str = ""
    management_unit: str = ""
    observer: str = ""
    ledger_note: str = ""
    ledger_updated_at: datetime | None = None


class StationInstrumentCreate(BaseModel):
    site_id: int
    station_id: int
    name: str
    model: str = ""
    serial_no: str = ""
    manufacturer: str = ""
    install_date: date | None = None
    last_calibrated_on: date | None = None
    calibration_valid_until: date | None = None
    certificate_no: str = ""
    status: str = "active"
    note: str = ""


class StationInstrumentOut(ORMModel):
    id: int
    site_id: int
    station_id: int
    name: str
    model: str
    serial_no: str
    manufacturer: str
    install_date: date | None
    last_calibrated_on: date | None
    calibration_valid_until: date | None
    certificate_no: str
    certificate_url: str
    status: str
    note: str
    created_at: datetime


class MeasurementQualityUpdate(BaseModel):
    quality: str
    note: str = ""


# ---------- measurement / ingest ----------
class MeasurementIn(BaseModel):
    station_code: str
    ts: datetime | None = None
    value: float = Field(allow_inf_nan=False)
    metric: str | None = None
    quality: str = "ok"
    source: str = "api"


class MeasurementBatchIn(BaseModel):
    items: list[MeasurementIn] = Field(min_length=1, max_length=5000)


class MeasurementOut(ORMModel):
    id: int
    site_id: int
    station_id: int
    metric: str
    ts: datetime
    value: float
    quality: str
    source: str


class ManualObservationIn(BaseModel):
    """人工观测录入：补自动化设备覆盖不到的观测项。"""

    site_id: int
    station_id: int
    metric: str
    value: float = Field(allow_inf_nan=False)
    ts: datetime | None = None
    weather: str = Field(default="", max_length=64)
    note: str = Field(default="", max_length=500)
    photo_url: str = Field(default="", max_length=255)


class ManualObservationOut(BaseModel):
    id: int
    site_id: int
    station_id: int
    station_name: str
    metric: str
    metric_label: str
    unit: str
    ts: datetime
    value: float
    quality: str
    source: str
    observer: str
    weather: str = ""
    note: str = ""
    photo_url: str = ""


class ManualObservationAlarm(BaseModel):
    id: int
    level: int
    message: str


class ManualObservationCreatedOut(ManualObservationOut):
    """录入结果：同时返回该次观测触发的新预警，便于页面即时提示。"""

    alarms: list[ManualObservationAlarm] = []


class Sl651In(BaseModel):
    hex: str
    source: str = "sl651"


class BackfillItem(BaseModel):
    ts: datetime
    value: float = Field(allow_inf_nan=False)
    metric: str | None = None
    quality: str = "ok"


class BackfillIn(BaseModel):
    station_code: str
    batch_id: str
    items: list[BackfillItem] = Field(min_length=1, max_length=5000)
    source: str = "backfill"


class IngestBatchOut(ORMModel):
    id: int
    batch_id: str
    site_id: int
    station_id: int
    source: str
    accepted: int
    duplicates: int
    rejected: int
    first_ts: datetime | None
    last_ts: datetime | None
    created_at: datetime


# ---------- alarm ----------
AlarmRuleText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class AlarmRuleCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    site_id: int = Field(ge=1)
    station_id: int | None = Field(default=None, ge=1)
    metric: AlarmRuleText = Field(max_length=32)
    operator: str = "ge"
    threshold_a: float = Field(allow_inf_nan=False)
    threshold_b: float | None = Field(default=None, allow_inf_nan=False)
    level: int = Field(default=3, ge=1, le=4)
    name: AlarmRuleText = Field(max_length=128)
    message_template: str = Field(default="{station} {metric} 触发预警：{value}", max_length=255)
    enabled: bool = True
    cooldown_minutes: int = Field(default=30, ge=0, le=10080)
    rule_type: str = "threshold"
    window_minutes: int = Field(default=60, ge=1, le=10080)
    trend_points: int = Field(default=6, ge=3, le=100)
    lead_minutes: int = Field(default=60, ge=1, le=1440)
    rate_operator: str = "ge"
    rate_threshold: float | None = Field(default=None, allow_inf_nan=False)
    suppress_lower: bool = True
    escalate_minutes: int = Field(default=0, ge=0, le=1440)


class AlarmRuleOut(ORMModel):
    id: int
    site_id: int
    station_id: int | None
    metric: str
    operator: str
    threshold_a: float
    threshold_b: float | None
    level: int
    name: str
    message_template: str
    enabled: bool
    cooldown_minutes: int
    rule_type: str
    window_minutes: int
    trend_points: int
    lead_minutes: int
    rate_operator: str
    rate_threshold: float | None
    suppress_lower: bool
    escalate_minutes: int


class AlarmOut(ORMModel):
    id: int
    rule_id: int | None
    site_id: int
    station_id: int
    metric: str
    level: int
    value: float
    message: str
    status: str
    triggered_at: datetime
    acked_at: datetime | None
    acked_by: str
    closed_at: datetime | None
    closed_by: str
    close_note: str
    trigger_kind: str = "threshold"
    baseline_value: float | None = None
    trend_slope: float | None = None
    projected_value: float | None = None
    projected_at: datetime | None = None
    escalated_at: datetime | None = None
    escalation_count: int = 0


class AlarmClose(BaseModel):
    note: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]


# ---------- inspection ----------
class InspectionPointCreate(BaseModel):
    site_id: int
    code: str
    name: str
    category: str = "dam"
    lon: float | None = None
    lat: float | None = None
    hazard_types: list[str] = Field(default_factory=list)


class InspectionPointOut(ORMModel):
    id: int
    site_id: int
    code: str
    name: str
    category: str
    lon: float | None
    lat: float | None
    qr_token: str
    hazard_types: list[str]
    active: bool


class InspectionRouteCreate(BaseModel):
    site_id: int
    name: str
    point_ids: list[int]


class InspectionRouteOut(ORMModel):
    id: int
    site_id: int
    name: str
    point_ids: list[int]
    active: bool


class InspectionTaskCreate(BaseModel):
    site_id: int
    route_id: int
    type: str = "daily"
    assignee: str = ""
    due_at: datetime | None = None
    notes: str = ""


class InspectionTaskOut(ORMModel):
    id: int
    site_id: int
    route_id: int
    type: str
    assignee: str
    start_at: datetime
    due_at: datetime | None
    status: str
    completed_at: datetime | None
    notes: str


class InspectionRecordIn(BaseModel):
    point_id: int
    status: str = "normal"
    note: str = ""
    photo_url: str = ""
    lon: float | None = None
    lat: float | None = None
    recorded_at: datetime | None = None
    client_uuid: str | None = None
    create_hazard: bool = False


class InspectionRecordOut(ORMModel):
    id: int
    task_id: int
    point_id: int
    status: str
    note: str
    photo_url: str
    lon: float | None
    lat: float | None
    recorded_at: datetime
    recorded_by: str
    # 旧库补列后历史记录这些列为 NULL：提交时间回落到记录时间，其余按默认值处理
    submitted_at: datetime | None = None
    is_backfill: bool = False
    flags: list[str] = []
    client_uuid: str | None

    @field_validator("is_backfill", mode="before")
    @classmethod
    def _backfill_flag(cls, value):
        return False if value is None else bool(value)

    @field_validator("flags", mode="before")
    @classmethod
    def _flag_list(cls, value):
        return value or []


class InspectionTrackPointOut(BaseModel):
    id: int
    task_id: int
    point_id: int
    point_code: str
    point_name: str
    status: str
    lon: float
    lat: float
    recorded_at: datetime
    recorded_by: str


class HazardCreate(BaseModel):
    site_id: int
    task_id: int | None = None
    point_id: int | None = None
    title: str
    severity: str = "medium"
    description: str = ""
    responsible: str = Field(default="", max_length=64)
    due_at: datetime | None = None
    rectification: str = Field(default="", max_length=2000)


class HazardUpdate(BaseModel):
    title: str | None = Field(default=None, max_length=128)
    severity: str | None = Field(default=None, pattern="^(low|medium|high|critical)$")
    description: str | None = Field(default=None, max_length=2000)
    responsible: str | None = Field(default=None, max_length=64)
    due_at: datetime | None = None
    rectification: str | None = Field(default=None, max_length=2000)


class HazardOut(ORMModel):
    id: int
    site_id: int
    task_id: int | None
    point_id: int | None
    title: str
    severity: str
    description: str
    status: str
    responsible: str
    due_at: datetime | None
    rectification: str
    maintenance_order_id: int | None
    evidence_url: str
    evidence_name: str
    created_at: datetime
    closed_at: datetime | None
    closed_by: str
    close_note: str


class HazardClose(BaseModel):
    note: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    evidence_url: str = Field(default="", max_length=255)
    evidence_name: str = Field(default="", max_length=128)


# ---------- management records ----------
class ManagementRecordCreate(BaseModel):
    site_id: int
    category: str
    title: str
    status: str = "registered"
    occurred_on: date | None = None
    note: str = ""
    file_url: str = ""


class ManagementRecordOut(ORMModel):
    id: int
    site_id: int
    category: str
    title: str
    status: str
    occurred_on: date | None
    note: str
    file_url: str
    file_name: str = ""
    created_at: datetime


# ---------- dashboard ----------
class Rainfall24hOut(BaseModel):
    rainfall_24h: float | None = Field(default=None, description="单库近24小时面雨量（mm）；无有效观测或未选定单库时为空")
    rainfall_24h_method: str = Field(default="arithmetic", description="有效雨量站累计值的算术平均，与面雨量接口一致")
    rainfall_24h_active_stations: int = Field(default=0, ge=0, description="参与计算的有效雨量站数，真实零雨量站计入")
    rainfall_24h_site_id: int | None = Field(default=None, description="本次面雨量所属水库，不跨库汇总")
    rainfall_24h_reason: str | None = None


class OverviewOut(Rainfall24hOut):
    site_count: int
    station_count: int
    online_station_count: int
    online_rate: float
    open_alarms: int
    alarms_by_level: dict[str, int]
    measurements_today: int
    inspection_open_tasks: int
    inspection_overdue_tasks: int
    hazards_open: int
    emergency_active: int = 0
    latest_water_level: dict[str, Any] | None
    latest_rainfall: dict[str, Any] | None


class TimeseriesPoint(BaseModel):
    ts: datetime
    value: float
    source: str = ""


class TimeseriesOut(BaseModel):
    station_id: int
    station_name: str
    metric: str
    unit: str
    points: list[TimeseriesPoint]
    sample_count: int = Field(ge=0, description="选定时间窗口内质量为ok的全量样本数")
    truncated: bool = Field(description="图表取点未覆盖全部有效样本")
    window_total: float | None = Field(default=None, description="仅rainfall返回全窗口有效累计；无有效观测为空，真实零雨量为0")
    window_start: datetime
    window_end: datetime


class AssistantAsk(BaseModel):
    site_id: int
    question: str


class AssistantAnswer(BaseModel):
    mode: str
    answer: str
    local_answer: str = ""
    error: str = ""
    sources: list[dict[str, Any]] = Field(default_factory=list)


# ---------- agent ----------
class AgentChatRequest(BaseModel):
    site_id: int
    question: str
    conversation_id: int | None = None
    # 三维大屏把当前场景（选中测点、时间帧、水情）压缩成一段文字带入，只作为本轮上下文。
    context: str | None = None


class AgentConversationOut(ORMModel):
    id: int
    site_id: int
    title: str
    updated_at: datetime


class AgentMessageOut(ORMModel):
    id: int
    role: str
    content: list[dict[str, Any]]
    model_name: str
    error: str
    created_at: datetime


class AgentSkillOut(ORMModel):
    id: int
    name: str
    title: str
    description: str
    directory: str
    source: str
    enabled: bool
    site_id: int | None


class AgentSkillUpdate(BaseModel):
    enabled: bool


class AgentMcpServerOut(ORMModel):
    id: int
    name: str
    url: str
    enabled: bool
    site_id: int | None
    remark: str
    last_check_at: datetime | None
    last_status: str
    last_error: str
    last_tools: list[str]


class AgentMcpServerCreate(BaseModel):
    name: str = Field(min_length=2, max_length=64, pattern=r"^[a-z0-9][a-z0-9-]*$")
    url: HttpUrl
    remark: str = ""
    site_id: int | None = None
    headers: dict[str, str] = Field(default_factory=dict)


class AgentMcpServerUpdate(BaseModel):
    url: HttpUrl | None = None
    remark: str | None = None
    enabled: bool | None = None
    site_id: int | None = None
    headers: dict[str, str] | None = None


# ---------- dike ----------
class DikeSegmentCreate(BaseModel):
    site_id: int
    code: str
    name: str
    start_station: str = ""
    end_station: str = ""
    length_km: float = 0.0
    dike_type: str = "土堤"
    grade: str = "5"
    crest_elevation: float | None = None
    design_level: float | None = None
    risk_level: str = "low"
    status: str = "normal"
    responsible: str = ""
    phone: str = ""
    inspection_point_id: int | None = None
    last_inspection_at: datetime | None = None
    next_inspection_at: datetime | None = None
    lon: float | None = None
    lat: float | None = None
    notes: str = ""


class DikeSegmentOut(ORMModel):
    id: int
    site_id: int
    code: str
    name: str
    start_station: str
    end_station: str
    length_km: float
    dike_type: str
    grade: str
    crest_elevation: float | None
    design_level: float | None
    risk_level: str
    status: str
    responsible: str
    phone: str
    inspection_point_id: int | None
    last_inspection_at: datetime | None
    next_inspection_at: datetime | None
    lon: float | None
    lat: float | None
    notes: str


# ---------- risk / emergency ----------
class RiskSourceCreate(BaseModel):
    site_id: int
    code: str
    name: str
    category: str = "dam"
    location: str = ""
    hazard_type: str = ""
    likelihood: int = Field(default=2, ge=1, le=5)
    consequence: int = Field(default=2, ge=1, le=5)
    control_measures: str = ""
    monitor_measures: str = ""
    responsible: str = ""
    phone: str = ""
    lon: float | None = None
    lat: float | None = None
    status: str = "open"
    review_due_at: datetime | None = None


class RiskSourceOut(ORMModel):
    id: int
    site_id: int
    code: str
    name: str
    category: str
    location: str
    hazard_type: str
    likelihood: int
    consequence: int
    risk_level: str
    control_measures: str
    monitor_measures: str
    responsible: str
    phone: str
    lon: float | None
    lat: float | None
    status: str
    identified_at: datetime
    review_due_at: datetime | None
    updated_at: datetime


class EmergencyResourceCreate(BaseModel):
    site_id: int
    category: str = "material"
    name: str
    quantity: float = 0.0
    unit: str = "件"
    location: str = ""
    contact: str = ""
    phone: str = ""
    status: str = "ready"
    note: str = ""


class EmergencyResourceOut(ORMModel):
    id: int
    site_id: int
    category: str
    name: str
    quantity: float
    unit: str
    location: str
    contact: str
    phone: str
    status: str
    note: str
    updated_at: datetime


class DisposalRecordCreate(BaseModel):
    site_id: int
    source_type: str = "risk"
    source_id: int | None = None
    title: str
    action: str = ""
    team: str = ""
    started_at: datetime | None = None
    ended_at: datetime | None = None
    result: str = "ongoing"
    note: str = ""


class DisposalRecordOut(ORMModel):
    id: int
    site_id: int
    source_type: str
    source_id: int | None
    title: str
    action: str
    team: str
    started_at: datetime
    ended_at: datetime | None
    result: str
    note: str
    created_by: str
    created_at: datetime


# ---------- assets / maintenance / appraisal ----------
class AssetCreate(BaseModel):
    site_id: int
    code: str
    name: str
    category: str = "civil"
    model: str = ""
    manufacturer: str = ""
    install_date: date | None = None
    location: str = ""
    status: str = "normal"
    last_check_at: datetime | None = None
    next_check_at: datetime | None = None
    responsible: str = ""
    phone: str = ""
    stream_url: str = ""
    monthly_fee: float | None = None
    sim_number: str = ""
    fee_expires_on: date | None = None
    doc_name: str = ""
    doc_url: str = ""
    manual_url: str = ""
    notes: str = ""


class AssetOut(ORMModel):
    id: int
    site_id: int
    code: str
    name: str
    category: str
    model: str
    manufacturer: str
    install_date: date | None
    location: str
    status: str
    last_check_at: datetime | None
    next_check_at: datetime | None
    responsible: str
    phone: str
    stream_url: str
    monthly_fee: float | None = None
    sim_number: str = ""
    fee_expires_on: date | None = None
    doc_name: str = ""
    doc_url: str = ""
    manual_url: str = ""
    notes: str


class AssetEventCreate(BaseModel):
    site_id: int
    asset_id: int
    event_type: str
    note: str = ""


class AssetEventDecision(BaseModel):
    note: str = ""


class AssetEventOut(ORMModel):
    id: int
    site_id: int
    asset_id: int
    event_type: str
    from_status: str
    to_status: str
    status: str
    applicant: str
    approver: str
    note: str
    approval_note: str
    applied_at: datetime
    approved_at: datetime | None
    asset_code: str = ""
    asset_name: str = ""


class MaintenanceOrderCreate(BaseModel):
    site_id: int
    category: str = "repair"
    title: str
    description: str = ""
    assignee: str = ""
    planned_at: datetime | None = None
    cost: float | None = None


class MaintenanceOrderOut(ORMModel):
    id: int
    site_id: int
    code: str
    category: str
    title: str
    description: str
    assignee: str
    planned_at: datetime | None
    completed_at: datetime | None
    status: str
    score: int | None
    cost: float | None
    acceptance_note: str
    # 自动生成的工单要能追溯到是哪条计划、哪个周期生成的。
    plan_id: int | None = None
    period_key: str | None = None
    created_at: datetime


class MaintenanceOrderUpdate(BaseModel):
    category: str | None = Field(default=None, pattern="^(repair|clean|mow|duty|termite|inspection|other)$")
    title: str | None = Field(default=None, max_length=128)
    description: str | None = Field(default=None, max_length=2000)
    assignee: str | None = Field(default=None, max_length=64)
    planned_at: datetime | None = None
    cost: float | None = None


class MaintenanceComplete(BaseModel):
    score: int | None = Field(default=None, ge=0, le=100)
    cost: float | None = None
    acceptance_note: str = ""


class PlatformCheckPlanCreate(BaseModel):
    site_id: int
    name: str
    frequency: str = "weekly"
    checklist: list[str] = Field(default_factory=list)
    assignee: str = ""
    next_run_at: datetime | None = None
    status: str = "active"
    note: str = ""


class MaintenancePlanIn(BaseModel):
    site_id: int
    title: str = Field(min_length=1, max_length=128)
    category: str = Field(default="other", max_length=32)
    cycle: str = Field(default="monthly", pattern="^(daily|weekly|monthly|quarterly|yearly)$")
    standard: str = Field(default="", max_length=2000)
    assignee: str = Field(default="", max_length=64)
    next_due_at: datetime | None = None
    enabled: bool = True
    note: str = Field(default="", max_length=1000)


class MaintenancePlanUpdate(BaseModel):
    title: str | None = Field(default=None, max_length=128)
    category: str | None = Field(default=None, max_length=32)
    cycle: str | None = Field(default=None, pattern="^(daily|weekly|monthly|quarterly|yearly)$")
    standard: str | None = Field(default=None, max_length=2000)
    assignee: str | None = Field(default=None, max_length=64)
    next_due_at: datetime | None = None
    enabled: bool | None = None
    note: str | None = Field(default=None, max_length=1000)


class MaintenancePlanOut(BaseModel):
    id: int
    site_id: int
    title: str
    category: str
    cycle: str
    standard: str
    assignee: str
    next_due_at: datetime
    last_generated_at: datetime | None
    enabled: bool
    note: str
    created_at: datetime
    overdue_days: int = 0
    due_now: bool = False
    generated_count: int = 0


class PlatformCheckPlanOut(ORMModel):
    id: int
    site_id: int
    name: str
    frequency: str
    checklist: list[str]
    assignee: str
    next_run_at: datetime | None
    last_run_at: datetime | None
    status: str
    note: str


class PlatformCheckRunIn(BaseModel):
    result: str = "ok"
    findings: str = ""
    duration_minutes: int = Field(default=0, ge=0, le=1440)


class PlatformCheckRunOut(ORMModel):
    id: int
    plan_id: int
    site_id: int
    run_at: datetime
    result: str
    findings: str
    duration_minutes: int
    created_by: str


class SparePartCreate(BaseModel):
    site_id: int
    name: str
    model: str = ""
    quantity: float = 0.0
    min_quantity: float = 0.0
    unit: str = "件"
    location: str = ""
    note: str = ""


class SparePartOut(ORMModel):
    id: int
    site_id: int
    name: str
    model: str
    quantity: float
    min_quantity: float
    unit: str
    location: str
    status: str
    note: str
    updated_at: datetime


class ServiceContractCreate(BaseModel):
    site_id: int
    provider: str
    scope: str = ""
    contact: str = ""
    phone: str = ""
    start_date: date | None = None
    end_date: date | None = None
    response_hours: int = Field(default=24, ge=1, le=720)
    note: str = ""


class ServiceContractOut(ORMModel):
    id: int
    site_id: int
    provider: str
    scope: str
    contact: str
    phone: str
    start_date: date | None
    end_date: date | None
    response_hours: int
    status: str
    note: str
    created_at: datetime


class SafetyAppraisalCreate(BaseModel):
    site_id: int
    category: str = "appraisal"
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)]
    organization: Annotated[str, StringConstraints(strip_whitespace=True, max_length=128)] = ""
    appraisal_date: date | None = None
    valid_until: date | None = None
    conclusion: Annotated[str, StringConstraints(strip_whitespace=True, max_length=128)] = ""
    issues: Annotated[str, StringConstraints(max_length=2000)] = ""
    file_url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=255)] = ""


class SafetyAppraisalPatch(BaseModel):
    category: str | None = None
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)] | None = None
    organization: Annotated[str, StringConstraints(strip_whitespace=True, max_length=128)] | None = None
    appraisal_date: date | None = None
    valid_until: date | None = None
    conclusion: Annotated[str, StringConstraints(strip_whitespace=True, max_length=128)] | None = None
    issues: Annotated[str, StringConstraints(max_length=2000)] | None = None
    file_url: Annotated[str, StringConstraints(strip_whitespace=True, max_length=255)] | None = None


class SafetyAppraisalOut(ORMModel):
    id: int
    site_id: int
    category: str
    title: str
    organization: str
    appraisal_date: date | None
    valid_until: date | None
    conclusion: str
    issues: str
    file_url: str
    created_at: datetime


class DischargeCurveCreate(BaseModel):
    site_id: int
    station_id: int
    name: str
    h0: float = 0.0
    a: float = 1.0
    b: float = 1.5
    min_level: float | None = None
    max_level: float | None = None
    calibrated: bool = False
    note: str = ""


class DischargeCurveOut(ORMModel):
    id: int
    site_id: int
    station_id: int
    name: str
    h0: float
    a: float
    b: float
    min_level: float | None
    max_level: float | None
    calibrated: bool
    note: str


# ---------- knowledge ----------
class KnowledgeDocCreate(BaseModel):
    site_id: int | None = None
    category: str = "regulation"
    title: str
    content: str = ""
    tags: list[str] = Field(default_factory=list)
    source: str = ""


class KnowledgeDocOut(ORMModel):
    id: int
    site_id: int | None
    category: str
    title: str
    content: str
    tags: list[str]
    source: str
    file_url: str = ""
    file_name: str = ""
    updated_at: datetime
    created_at: datetime


# ---------- auth ----------
class PasswordChange(BaseModel):
    old_password: str
    new_password: str


class SmsTest(BaseModel):
    site_id: int
    content: str = "【测试】水库管理平台短信通道测试，收到即表示配置可用。"


# ---------- 视频水尺 ----------
class VideoChannelOut(ORMModel):
    id: int
    site_id: int
    station_id: int | None
    asset_id: int | None
    code: str
    name: str
    source_type: str
    channel_ref: str
    vendor: str
    model: str
    ptz_supported: bool
    presets: list[dict[str, Any]]
    status: str
    last_frame_at: datetime | None
    last_error: str
    preview_video_path: str
    note: str


class VideoChannelCreate(BaseModel):
    site_id: int
    code: str
    name: str
    station_id: int | None = None
    asset_id: int | None = None
    source_type: str = "not_configured"
    channel_ref: str = ""
    vendor: str = ""
    model: str = ""
    ptz_supported: bool = False
    presets: list[dict[str, Any]] = Field(default_factory=list)
    status: str = "not_configured"
    preview_video_path: str = ""
    note: str = ""


class VideoChannelUpdate(BaseModel):
    name: str | None = None
    station_id: int | None = None
    source_type: str | None = None
    channel_ref: str | None = None
    vendor: str | None = None
    model: str | None = None
    ptz_supported: bool | None = None
    presets: list[dict[str, Any]] | None = None
    status: str | None = None
    preview_video_path: str | None = None
    note: str | None = None


class GaugeCalibrationOut(ORMModel):
    id: int
    site_id: int
    station_id: int
    channel_id: int
    gauge_type: str
    unit: str
    base_value_m: float | None
    correction_m: float
    sensitivity: float | None
    roi: list[float]
    scene_name: str
    preset_index: int | None
    status: str
    calibrated_at: datetime | None
    calibrated_by: str
    note: str
    updated_at: datetime


class GaugeCalibrationCreate(BaseModel):
    site_id: int
    station_id: int
    channel_id: int
    gauge_type: str = "decimal_e"
    unit: str = "m"
    base_value_m: float | None = None
    correction_m: float = 0.0
    roi: list[float] = Field(default_factory=list)
    scene_name: str = ""
    preset_index: int | None = None
    status: str = "uncalibrated"
    note: str = ""


class GaugeCalibrationUpdate(BaseModel):
    gauge_type: str | None = None
    base_value_m: float | None = None
    correction_m: float | None = None
    sensitivity: float | None = None
    roi: list[float] | None = None
    scene_name: str | None = None
    preset_index: int | None = None
    status: str | None = None
    note: str | None = None


class GaugeReadingOut(ORMModel):
    id: int
    site_id: int
    station_id: int
    channel_id: int | None
    calibration_id: int | None
    captured_at: datetime
    level_m: float | None
    status: str
    source: str
    method: str
    elapsed_ms: int | None
    anchors_count: int
    residual_m: float | None
    waterline_y: float | None
    reason: str
    image_path: str
    annotated_path: str
    review_status: str
    review_value_m: float | None
    review_note: str
    reviewed_by: str
    reviewed_at: datetime | None
    measurement_id: int | None = None
    created_at: datetime


class GaugeReviewIn(BaseModel):
    decision: str
    value_m: float | None = None
    note: str = ""


class GaugeRecognizeIn(BaseModel):
    site_id: int
    station_id: int
    sample_id: str
    threshold: float = 0.5


class GaugePointOut(BaseModel):
    station_id: int
    station_name: str
    station_code: str
    channel_id: int | None
    channel_name: str
    channel_status: str
    source_type: str
    calibration_id: int | None
    calibration_status: str
    gauge_type: str
    base_value_m: float | None
    comparable: bool
    latest: GaugeReadingOut | None
    readings_24h: int
    failed_24h: int
    pending_reviews: int


class GaugeDiagnosticOut(BaseModel):
    level: str  # error/warn/info
    code: str
    title: str
    detail: str
    station_id: int | None = None
    reading_id: int | None = None


class GaugePointDetailOut(BaseModel):
    point: GaugePointOut
    channel: VideoChannelOut | None
    calibration: GaugeCalibrationOut | None
    calibrations: list[GaugeCalibrationOut] = Field(default_factory=list)
    readings: list[GaugeReadingOut]
    compare: dict[str, Any] | None = None
    diagnostics: list[GaugeDiagnosticOut] = Field(default_factory=list)


# ---------- rainfall forecast ----------
class RainfallForecastPointIn(BaseModel):
    valid_at: datetime
    mm: float = Field(ge=0, le=500)
    interval_minutes: int = Field(default=60, ge=5, le=1440)


class RainfallForecastIn(BaseModel):
    site_id: int
    issued_at: datetime | None = None
    source: str = Field(default="import", min_length=1, max_length=32)
    method: str = Field(default="areal", max_length=32)
    station_id: int | None = None
    note: str = Field(default="", max_length=255)
    points: list[RainfallForecastPointIn] = Field(min_length=1, max_length=2000)


# ---------- capacity & discharge curves ----------
class CapacityPointIn(BaseModel):
    level: float
    storage_wan_m3: float = Field(ge=0)


class CapacityCurveIn(BaseModel):
    site_id: int
    name: str = Field(default="水位—库容曲线", max_length=128)
    points: list[CapacityPointIn] = Field(min_length=2, max_length=500)
    calibrated: bool = False
    source: str = Field(default="", max_length=64)
    note: str = Field(default="", max_length=255)


class DischargeCurveIn(BaseModel):
    site_id: int
    station_id: int | None = None
    gate_station_id: int | None = None
    opening_reference_pct: float = Field(default=100, gt=0, le=100)
    name: str = Field(default="坝前水位—出库流量关系", max_length=128)
    h0: float
    a: float = Field(gt=0)
    b: float = Field(gt=0, le=5)
    min_level: float | None = None
    max_level: float | None = None
    calibrated: bool = False
    note: str = Field(default="", max_length=255)


class DamSectionStationIn(BaseModel):
    station_id: int
    section_offset_m: float | None = Field(default=None, ge=0, le=1000)
    elevation: float | None = Field(default=None, ge=0, le=5000)


class DamSectionPointIn(BaseModel):
    offset_m: float = Field(ge=0, le=1000)
    elevation: float = Field(ge=0, le=5000)


class DamSectionIn(BaseModel):
    site_id: int
    code: str = Field(default="", max_length=64)
    name: str = Field(min_length=1, max_length=128)
    chainage_m: float | None = Field(default=None, ge=0, le=100000)
    crest_elevation: float | None = Field(default=None, ge=0, le=5000)
    design_phreatic: list[DamSectionPointIn] = Field(default_factory=list, max_length=50)
    note: str = Field(default="", max_length=500)
    stations: list[DamSectionStationIn] = Field(default_factory=list, max_length=200)


class DischargePointIn(BaseModel):
    level: float
    flow: float = Field(gt=0)


class DischargeCalibrationIn(BaseModel):
    site_id: int
    station_id: int | None = None
    gate_station_id: int | None = None
    name: str = Field(default="实测率定水位—流量曲线", max_length=128)
    h0_hint: float | None = None
    points: list[DischargePointIn] = Field(min_length=4, max_length=200)
    apply: bool = True


class CapacityCalibrationIn(BaseModel):
    site_id: int
    points: list[CapacityPointIn] = Field(min_length=2, max_length=500)
    source: str = Field(default="实测断面", max_length=64)
    note: str = Field(default="", max_length=255)
    apply: bool = True


class ForecastParameterIn(BaseModel):
    site_id: int
    model: str = Field(default="linear", pattern="^(linear|scs_cn)$")
    runoff_coeff: float = Field(default=0.55, ge=0, le=1)
    curve_number: int = Field(default=75, ge=30, le=98)
    initial_abstraction_ratio: float = Field(default=0.2, ge=0, le=0.5)
    pa_max_mm: float = Field(default=60, ge=5, le=300)
    pa_decay_k: float = Field(default=0.9, ge=0.3, le=1)
    baseflow_m3s: float = Field(default=0, ge=0, le=100)
    note: str = Field(default="", max_length=255)


# ---------- 工情闸门 ----------
CHECKLIST_ITEMS = ("power", "standby", "path", "limit")


class GateOperationCreate(BaseModel):
    site_id: int
    station_id: int | None = None
    dispatch_order_id: int | None = None
    operation_type: str = Field(default="adjust", pattern="^(open|close|adjust)$")
    target_opening_pct: float = Field(ge=0, le=100)
    planned_at: datetime | None = None
    monitor: str = Field(default="", max_length=64)
    reason: str = Field(default="", max_length=500)
    note: str = Field(default="", max_length=500)


class GateOperationApprove(BaseModel):
    note: str = Field(default="", max_length=500)


class GateOperationExecute(BaseModel):
    """执行记录：按 SL/T 722 与物业化考核口径记录，登记值不按遥测自动改写。"""

    after_opening_pct: float = Field(ge=0, le=100)
    monitor: str = Field(default="", max_length=64)
    exec_started_at: datetime | None = None
    exec_finished_at: datetime | None = None
    level_up_before: float | None = None
    level_down_before: float | None = None
    level_up_after: float | None = None
    level_down_after: float | None = None
    flow_regime: str = Field(default="unknown", pattern="^(steady|unsteady|mixed|unknown)$")
    device_before: str = Field(default="normal", pattern="^(normal|abnormal)$")
    device_after: str = Field(default="normal", pattern="^(normal|abnormal)$")
    abnormal: str = Field(default="", max_length=500)
    measures: str = Field(default="", max_length=500)
    checklist: list[str] = Field(default_factory=list)
    signature: str = Field(min_length=1, max_length=64)
    note: str = Field(default="", max_length=500)


class GateOperationCancel(BaseModel):
    note: str = Field(default="", max_length=500)


class GateOperationOut(ORMModel):
    id: int
    site_id: int
    station_id: int
    op_no: str
    gate_name: str
    gate_no: str
    dispatch_order_id: int | None = None
    operation_type: str
    before_opening_pct: float | None
    before_opening_at: datetime | None
    target_opening_pct: float
    after_opening_pct: float | None
    planned_at: datetime | None
    reason: str
    status: str
    applicant: str
    approver: str
    approval_note: str
    applied_at: datetime
    approved_at: datetime | None
    executor: str
    monitor: str
    exec_started_at: datetime | None
    exec_finished_at: datetime | None
    executed_at: datetime | None
    level_up_before: float | None
    level_down_before: float | None
    level_up_after: float | None
    level_down_after: float | None
    flow_regime: str
    device_before: str
    device_after: str
    abnormal: str
    measures: str
    checklist: list[str] = Field(default_factory=list)
    signature: str
    signed_at: datetime | None
    measured_opening_pct: float | None
    measured_at: datetime | None
    note: str
    created_at: datetime
    updated_at: datetime

    @field_validator("checklist", mode="before")
    @classmethod
    def _checklist_default(cls, value: object) -> list[str]:
        return list(value) if isinstance(value, list) else []


# ---------- 调度运用 ----------
class DispatchPlanCreate(BaseModel):
    site_id: int
    plan_year: int = Field(default=2026, ge=2000, le=2100)
    plan_type: str = Field(default="annual", pattern="^(annual|flood|benefit|emergency)$")
    title: str = Field(default="", max_length=200)
    flood_limit_level: float | None = None
    normal_level: float | None = None
    dead_level: float | None = None
    crest_level: float | None = None
    max_discharge: float | None = Field(default=None, ge=0)
    approved_by: str = Field(default="", max_length=128)
    approved_on: date | None = None
    status: str = Field(default="draft", pattern="^(draft|active|archived)$")
    note: str = Field(default="", max_length=2000)


class DispatchPlanUpdate(BaseModel):
    plan_year: int | None = Field(default=None, ge=2000, le=2100)
    plan_type: str | None = Field(default=None, pattern="^(annual|flood|benefit|emergency)$")
    title: str | None = Field(default=None, max_length=200)
    flood_limit_level: float | None = None
    normal_level: float | None = None
    dead_level: float | None = None
    crest_level: float | None = None
    max_discharge: float | None = Field(default=None, ge=0)
    approved_by: str | None = Field(default=None, max_length=128)
    approved_on: date | None = None
    status: str | None = Field(default=None, pattern="^(draft|active|archived)$")
    note: str | None = Field(default=None, max_length=2000)
    file_url: str | None = Field(default=None, max_length=255)
    file_name: str | None = Field(default=None, max_length=128)


class DispatchPlanOut(ORMModel):
    id: int
    site_id: int
    plan_year: int
    plan_type: str
    title: str
    flood_limit_level: float | None
    normal_level: float | None
    dead_level: float | None
    crest_level: float | None
    max_discharge: float | None
    approved_by: str
    approved_on: date | None
    status: str
    note: str
    file_url: str
    file_name: str = ""
    created_at: datetime
    updated_at: datetime


class DispatchOrderCreate(BaseModel):
    site_id: int
    title: str = Field(default="", max_length=200)
    instruction: str = Field(default="", max_length=2000)
    basis: str = Field(default="", max_length=1000)
    target_level: float | None = None
    target_opening_pct: float | None = Field(default=None, ge=0, le=100)
    downstream_notice_required: bool = False


class DispatchOrderAction(BaseModel):
    note: str = Field(default="", max_length=1000)


class DispatchOrderClose(BaseModel):
    feedback: str = Field(min_length=1, max_length=2000)


class DispatchOrderOut(ORMModel):
    id: int
    site_id: int
    order_no: str
    title: str
    instruction: str
    basis: str
    target_level: float | None
    target_opening_pct: float | None
    downstream_notice_required: bool = False
    status: str
    drafted_by: str
    issued_by: str
    issued_at: datetime | None
    acknowledged_by: str
    acknowledged_at: datetime | None
    closed_by: str
    closed_at: datetime | None
    feedback: str
    created_at: datetime
    updated_at: datetime

    @field_validator("downstream_notice_required", mode="before")
    @classmethod
    def _notice_flag(cls, value):
        # 旧库补列后历史记录该列为 NULL：按「未标记需通知下游」处理，不能 500
        return False if value is None else bool(value)


class DispatchNoticeIn(BaseModel):
    """下游通知登记：不自动发送，只登记管理单位实际完成的叫应。"""

    target_id: int | None = None
    target_name: str = Field(default="", max_length=128)
    channel: str = Field(default="phone", pattern="^(phone|sms|voice|wecom|broadcast|other)$")
    contact: str = Field(default="", max_length=64)
    notified_at: datetime | None = None
    acknowledged: bool = False
    note: str = Field(default="", max_length=1000)


class DispatchNoticeOut(ORMModel):
    id: int
    site_id: int
    order_id: int
    target_id: int | None
    target_name: str
    channel: str
    contact: str
    notified_at: datetime
    notified_by: str
    acknowledged: bool
    acknowledged_at: datetime | None
    note: str
    created_at: datetime


class ReassignWorkIn(BaseModel):
    """离职/岗位变动时把在办工作批量移交给接手人。"""

    to_username: str = Field(min_length=1, max_length=64)
    note: str = Field(default="", max_length=500)


class ReassignWorkOut(BaseModel):
    from_username: str
    to_name: str
    inspection_tasks: int = 0
    hazards: int = 0
    maintenance_orders: int = 0
    supervision_issues: int = 0
    total: int = 0


class PendingWorkOut(BaseModel):
    user_id: int
    username: str
    full_name: str
    items: list[dict] = []
    inspection_tasks: int = 0
    hazards: int = 0
    maintenance_orders: int = 0
    supervision_issues: int = 0
    total: int = 0


# ---------- 值班交接与叫应 ----------
class DutyShiftCreate(BaseModel):
    site_id: int
    shift_date: date
    shift_type: str = Field(default="day", pattern="^(day|night|full)$")
    leader: str = Field(default="", max_length=64)
    leader_phone: str = Field(default="", max_length=32)
    members: str = Field(default="", max_length=255)
    status: str = Field(default="planned", pattern="^(planned|on_duty|handed_over)$")
    handover_note: str = Field(default="", max_length=2000)
    incoming_note: str = Field(default="", max_length=2000)


class DutyShiftHandover(BaseModel):
    handover_note: str = Field(default="", max_length=2000)
    incoming_note: str = Field(default="", max_length=2000)


class DutyShiftOut(ORMModel):
    id: int
    site_id: int
    shift_date: date
    shift_type: str
    leader: str
    leader_phone: str
    members: str
    status: str
    handover_note: str
    incoming_note: str
    started_at: datetime | None
    ended_at: datetime | None
    created_by: str
    created_at: datetime
    updated_at: datetime


class CalloutCreate(BaseModel):
    site_id: int
    alarm_id: int | None = None
    person_name: str = Field(min_length=1, max_length=64)
    person_role: str = Field(default="", max_length=64)
    phone: str = Field(default="", max_length=32)
    channel: str = Field(default="phone", pattern="^(phone|sms|voice|wecom)$")
    notified_at: datetime | None = None
    note: str = Field(default="", max_length=500)


class CalloutAnswer(BaseModel):
    note: str = Field(default="", max_length=500)
    answered_at: datetime | None = None
    answer_method: str = Field(default="", max_length=32)


class CalloutOut(ORMModel):
    id: int
    site_id: int
    alarm_id: int | None
    person_name: str
    person_role: str
    phone: str
    channel: str
    notified_at: datetime
    answered: bool
    answered_at: datetime | None
    answer_method: str
    note: str
    recorded_by: str
    created_at: datetime


# ---------- 应急响应 ----------
class EmergencyEventCreate(BaseModel):
    site_id: int
    title: str = Field(min_length=1, max_length=200)
    event_type: str = Field(default="flood", pattern="^(flood|landslide|seepage|damage|power|other)$")
    level: str = Field(default="IV", pattern="^(I|II|III|IV)$")
    source: str = Field(default="manual", pattern="^(manual|alarm|inspection)$")
    alarm_id: int | None = None
    command_lead: str = Field(default="", max_length=64)
    measures: str = Field(default="", max_length=2000)
    started_at: datetime | None = None


class EmergencyEventUpdate(BaseModel):
    command_lead: str | None = Field(default=None, max_length=64)
    measures: str | None = Field(default=None, max_length=2000)


class EmergencyEventClose(BaseModel):
    review: str = Field(min_length=1, max_length=2000)


class EmergencyEventOut(ORMModel):
    id: int
    site_id: int
    title: str
    event_type: str
    level: str
    status: str
    source: str
    alarm_id: int | None
    alarm_message: str | None = None
    command_lead: str
    measures: str
    started_at: datetime
    started_by: str
    closed_at: datetime | None
    closed_by: str
    review: str
    created_at: datetime
    updated_at: datetime


class ForecastAdjustPoint(BaseModel):
    hour: int = Field(ge=1, le=72)
    level: float


class ForecastAdjustIn(BaseModel):
    adjustments: list[ForecastAdjustPoint] = Field(default_factory=list, max_length=72)
    note: str = Field(default="", max_length=500)


class ForecastScenarioIn(BaseModel):
    site_id: int
    hours: int = Field(default=24, ge=1, le=72)
    rain_mm: float | None = Field(default=None, ge=0, le=2000)


# ---------- 兴利调度与生态流量 ----------
class SupplyPlanCreate(BaseModel):
    site_id: int
    plan_year: int = Field(default=2026, ge=2000, le=2100)
    category: str = Field(default="irrigation", pattern="^(domestic|irrigation|industry|ecological|other)$")
    planned_volume_wan_m3: float = Field(default=0.0, ge=0)
    note: str = Field(default="", max_length=500)


class SupplyPlanUpdate(BaseModel):
    planned_volume_wan_m3: float | None = Field(default=None, ge=0)
    note: str | None = Field(default=None, max_length=500)


class SupplyPlanOut(ORMModel):
    id: int
    site_id: int
    plan_year: int
    category: str
    planned_volume_wan_m3: float
    note: str
    created_at: datetime
    updated_at: datetime


class ReleaseRecordCreate(BaseModel):
    site_id: int
    released_at: datetime | None = None
    purpose: str = Field(default="irrigation", pattern="^(domestic|irrigation|industry|ecological|flood|other)$")
    target: str = Field(default="", max_length=128)
    volume_wan_m3: float = Field(default=0.0, ge=0)
    duration_hours: float | None = Field(default=None, ge=0)
    gate_opening_pct: float | None = Field(default=None, ge=0, le=100)
    measured: bool = False
    measure_method: str = Field(default="estimate", pattern="^(weir|meter|electric|velocity|estimate|other)$")
    note: str = Field(default="", max_length=500)


class ReleaseRecordOut(ORMModel):
    id: int
    site_id: int
    released_at: datetime
    purpose: str
    target: str
    volume_wan_m3: float
    duration_hours: float | None
    gate_opening_pct: float | None
    measured: bool
    measure_method: str = "estimate"
    evidence_url: str = ""
    evidence_name: str = ""
    note: str
    recorded_by: str
    created_at: datetime


class EcologicalFlowSettingIn(BaseModel):
    min_flow_m3s: float = Field(ge=0)
    approval_no: str = Field(default="", max_length=128)
    approved_on: date | None = None
    note: str = Field(default="", max_length=500)


# ---------- assessment ----------
class AssessmentIndicatorCreate(BaseModel):
    site_id: int
    code: str = Field(min_length=2, max_length=48, pattern=r"^[a-z][a-z0-9_]*$")
    name: str = Field(min_length=1, max_length=64)
    category: str = Field(default="档案制度", max_length=16)
    weight: float = Field(default=5.0, ge=0, le=100)
    method: str = Field(default="manual", pattern="^(auto|manual)$")
    source_key: str = Field(default="manual", max_length=32)
    description: str = Field(default="", max_length=2000)
    enabled: bool = True
    sort_order: int = Field(default=100, ge=0, le=999)


class AssessmentIndicatorUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=64)
    category: str | None = Field(default=None, max_length=16)
    weight: float | None = Field(default=None, ge=0, le=100)
    description: str | None = Field(default=None, max_length=2000)
    enabled: bool | None = None
    sort_order: int | None = Field(default=None, ge=0, le=999)


class AssessmentIndicatorOut(ORMModel):
    id: int
    site_id: int
    code: str
    name: str
    category: str
    weight: float
    method: str
    source_key: str
    description: str
    enabled: bool
    sort_order: int


class AssessmentManualScoreIn(BaseModel):
    site_id: int
    code: str = Field(min_length=2, max_length=48)
    period_start: date
    period_end: date
    score: float = Field(ge=0, le=100)
    note: str = Field(default="", max_length=2000)


class AssessmentManualScoreOut(ORMModel):
    id: int
    site_id: int
    code: str
    period_start: date
    period_end: date
    score: float
    weight: float
    note: str
    scored_by: str
    scored_at: datetime


class AssessmentRunIn(BaseModel):
    site_id: int
    period_start: date
    period_end: date
    note: str = Field(default="", max_length=2000)


class AssessmentRunOut(ORMModel):
    id: int
    site_id: int
    period_start: date
    period_end: date
    total_score: float
    grade: str
    included_weight: float
    item_count: int
    detail: list[Any]
    note: str
    created_by: str
    created_at: datetime


# ---------- supervision ----------
class SupervisionTaskCreate(BaseModel):
    site_id: int
    title: str = Field(min_length=1, max_length=200)
    kind: str = Field(default="self", pattern="^(superior|special|self|flood)$")
    source: str = Field(default="", max_length=64)
    leader: str = Field(default="", max_length=64)
    members: str = Field(default="", max_length=255)
    planned_on: date | None = None
    started_on: date | None = None
    ended_on: date | None = None
    status: str = Field(default="planned", pattern="^(planned|in_progress|closed)$")
    summary: str = Field(default="", max_length=4000)


class SupervisionTaskUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    kind: str | None = Field(default=None, pattern="^(superior|special|self|flood)$")
    source: str | None = Field(default=None, max_length=64)
    leader: str | None = Field(default=None, max_length=64)
    members: str | None = Field(default=None, max_length=255)
    planned_on: date | None = None
    started_on: date | None = None
    ended_on: date | None = None
    status: str | None = Field(default=None, pattern="^(planned|in_progress|closed)$")
    summary: str | None = Field(default=None, max_length=4000)


class SupervisionTaskOut(ORMModel):
    id: int
    site_id: int
    title: str
    kind: str
    source: str
    leader: str
    members: str
    planned_on: date | None
    started_on: date | None
    ended_on: date | None
    status: str
    summary: str
    created_by: str
    created_at: datetime


class SupervisionIssueCreate(BaseModel):
    site_id: int
    task_id: int | None = None
    title: str = Field(min_length=1, max_length=200)
    category: str = Field(default="engineering", pattern="^(engineering|equipment|management|archive|safety)$")
    severity: str = Field(default="medium", pattern="^(major|medium|minor)$")
    description: str = Field(default="", max_length=4000)
    responsible: str = Field(default="", max_length=64)
    due_on: date | None = None
    rectification: str = Field(default="", max_length=4000)


class SupervisionIssueUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    category: str | None = Field(default=None, pattern="^(engineering|equipment|management|archive|safety)$")
    severity: str | None = Field(default=None, pattern="^(major|medium|minor)$")
    description: str | None = Field(default=None, max_length=4000)
    responsible: str | None = Field(default=None, max_length=64)
    due_on: date | None = None
    status: str | None = Field(default=None, pattern="^(open|rectifying|closed)$")
    rectification: str | None = Field(default=None, max_length=4000)


class SupervisionIssueClose(BaseModel):
    rectification: str = Field(default="", max_length=4000)
    evidence_url: str = Field(default="", max_length=255)
    evidence_name: str = Field(default="", max_length=255)


class SupervisionIssueOut(ORMModel):
    id: int
    site_id: int
    task_id: int | None
    title: str
    category: str
    severity: str
    description: str
    status: str
    responsible: str
    due_on: date | None
    rectification: str
    evidence_url: str
    evidence_name: str
    closed_by: str
    closed_at: datetime | None
    created_at: datetime


# ---------- dam defect / decommission ----------
class DamDefectCreate(BaseModel):
    site_id: int
    level: str = Field(default="class3", pattern="^(class1|class2|class3)$")
    identified_on: date | None = None
    defect_types: list[str] = Field(default_factory=list)
    conclusion: str = Field(default="", max_length=4000)
    authority: str = Field(default="", max_length=128)
    document_no: str = Field(default="", max_length=128)
    restriction: str = Field(default="", max_length=4000)
    status: str = Field(default="identified", pattern="^(identified|rectifying|closed)$")
    plan: str = Field(default="", max_length=4000)
    closed_on: date | None = None
    note: str = Field(default="", max_length=4000)


class DamDefectUpdate(BaseModel):
    level: str | None = Field(default=None, pattern="^(class1|class2|class3)$")
    identified_on: date | None = None
    defect_types: list[str] | None = None
    conclusion: str | None = Field(default=None, max_length=4000)
    authority: str | None = Field(default=None, max_length=128)
    document_no: str | None = Field(default=None, max_length=128)
    restriction: str | None = Field(default=None, max_length=4000)
    status: str | None = Field(default=None, pattern="^(identified|rectifying|closed)$")
    plan: str | None = Field(default=None, max_length=4000)
    closed_on: date | None = None
    note: str | None = Field(default=None, max_length=4000)


class DamDefectOut(ORMModel):
    id: int
    site_id: int
    level: str
    identified_on: date | None
    defect_types: list[str]
    conclusion: str
    authority: str
    document_no: str
    restriction: str
    status: str
    plan: str
    closed_on: date | None
    note: str
    created_by: str
    created_at: datetime


class DecommissionCreate(BaseModel):
    site_id: int
    kind: str = Field(default="downgrade", pattern="^(downgrade|scrap)$")
    reason: str = Field(default="", max_length=4000)
    technical_conclusion: str = Field(default="", max_length=4000)
    authority: str = Field(default="", max_length=128)
    approval_no: str = Field(default="", max_length=128)
    approved_on: date | None = None
    status: str = Field(default="draft", pattern="^(draft|submitted|approved|rejected|effective)$")
    effective_on: date | None = None
    file_url: str = Field(default="", max_length=255)
    file_name: str = Field(default="", max_length=255)
    note: str = Field(default="", max_length=4000)


class DecommissionUpdate(BaseModel):
    kind: str | None = Field(default=None, pattern="^(downgrade|scrap)$")
    reason: str | None = Field(default=None, max_length=4000)
    technical_conclusion: str | None = Field(default=None, max_length=4000)
    authority: str | None = Field(default=None, max_length=128)
    approval_no: str | None = Field(default=None, max_length=128)
    approved_on: date | None = None
    status: str | None = Field(default=None, pattern="^(draft|submitted|approved|rejected|effective)$")
    effective_on: date | None = None
    file_url: str | None = Field(default=None, max_length=255)
    file_name: str | None = Field(default=None, max_length=255)
    note: str | None = Field(default=None, max_length=4000)


class DecommissionOut(ORMModel):
    id: int
    site_id: int
    kind: str
    reason: str
    technical_conclusion: str
    authority: str
    approval_no: str
    approved_on: date | None
    status: str
    effective_on: date | None
    file_url: str
    file_name: str
    note: str
    created_by: str
    created_at: datetime
    updated_at: datetime


# ---------- termite ----------
class TermitePointCreate(BaseModel):
    site_id: int
    code: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=128)
    kind: str = Field(default="pile", pattern="^(pile|bait)$")
    location: str = Field(default="", max_length=255)
    lon: float | None = Field(default=None, ge=-180, le=180)
    lat: float | None = Field(default=None, ge=-90, le=90)
    installed_on: date | None = None
    device_status: str = Field(default="normal", pattern="^(normal|offline|damaged)$")
    hazard_level: str = Field(default="none", pattern="^(none|light|moderate|severe)$")
    note: str = Field(default="", max_length=4000)


class TermitePointUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    kind: str | None = Field(default=None, pattern="^(pile|bait)$")
    location: str | None = Field(default=None, max_length=255)
    lon: float | None = Field(default=None, ge=-180, le=180)
    lat: float | None = Field(default=None, ge=-90, le=90)
    installed_on: date | None = None
    device_status: str | None = Field(default=None, pattern="^(normal|offline|damaged)$")
    hazard_level: str | None = Field(default=None, pattern="^(none|light|moderate|severe)$")
    note: str | None = Field(default=None, max_length=4000)


class TermitePointOut(ORMModel):
    id: int
    site_id: int
    code: str
    name: str
    kind: str
    location: str
    lon: float | None
    lat: float | None
    installed_on: date | None
    device_status: str
    hazard_level: str
    last_checked_on: date | None
    note: str
    created_at: datetime


class TermiteCheckCreate(BaseModel):
    site_id: int
    point_id: int
    checked_on: date
    result: str = Field(default="normal", pattern="^(normal|termite|damaged)$")
    severity: str = Field(default="none", pattern="^(none|light|moderate|severe)$")
    action: str = Field(default="", max_length=4000)
    note: str = Field(default="", max_length=4000)
    photo_url: str = Field(default="", max_length=255)
    create_order: bool = False


class TermiteCheckOut(ORMModel):
    id: int
    site_id: int
    point_id: int
    checked_on: date
    result: str
    severity: str
    action: str
    note: str
    photo_url: str
    recorded_by: str
    created_at: datetime


# ---------- intrusion ----------
class IntrusionEventCreate(BaseModel):
    site_id: int
    channel_id: int | None = None
    event_type: str = Field(default="intrusion", pattern="^(intrusion|cross_line|loiter|other)$")
    occurred_at: datetime | None = None
    confidence: float | None = Field(default=None, ge=0, le=1)
    snapshot_url: str = Field(default="", max_length=255)
    note: str = Field(default="", max_length=4000)


class IntrusionEventAction(BaseModel):
    status: str = Field(pattern="^(acked|closed)$")
    note: str = Field(default="", max_length=4000)


class IntrusionEventOut(ORMModel):
    id: int
    site_id: int
    channel_id: int | None
    event_type: str
    occurred_at: datetime
    confidence: float | None
    snapshot_url: str
    status: str
    source: str
    handled_by: str
    handled_at: datetime | None
    note: str
    created_at: datetime


# ---------- dam break targets ----------
class DamBreakTargetCreate(BaseModel):
    site_id: int
    name: str = Field(min_length=1, max_length=128)
    kind: str = Field(default="village", pattern="^(village|school|hospital|factory|road|bridge|farmland)$")
    lon: float | None = Field(default=None, ge=-180, le=180)
    lat: float | None = Field(default=None, ge=-90, le=90)
    population: int | None = Field(default=None, ge=0, le=1_000_000)
    distance_km: float | None = Field(default=None, ge=0, le=500)
    ground_elevation: float | None = Field(default=None, ge=-500, le=9000)
    note: str = Field(default="", max_length=4000)


class DamBreakTargetUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    kind: str | None = Field(default=None, pattern="^(village|school|hospital|factory|road|bridge|farmland)$")
    lon: float | None = Field(default=None, ge=-180, le=180)
    lat: float | None = Field(default=None, ge=-90, le=90)
    population: int | None = Field(default=None, ge=0, le=1_000_000)
    distance_km: float | None = Field(default=None, ge=0, le=500)
    ground_elevation: float | None = Field(default=None, ge=-500, le=9000)
    note: str | None = Field(default=None, max_length=4000)


class DamBreakTargetOut(ORMModel):
    id: int
    site_id: int
    name: str
    kind: str
    lon: float | None
    lat: float | None
    population: int | None
    distance_km: float | None
    ground_elevation: float | None
    note: str
    created_at: datetime

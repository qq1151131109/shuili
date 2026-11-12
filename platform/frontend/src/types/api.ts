export type Role = 'admin' | 'manager' | 'inspector' | 'viewer';

export interface User {
  id: number;
  username: string;
  full_name: string;
  role: Role;
  site_ids: number[] | null;
  active?: boolean;
}

export interface Site {
  id: number;
  code: string;
  name: string;
  region?: string | null;
  lat?: number | null;
  lon?: number | null;
  normal_level?: number | null;
  flood_limit_level?: number | null;
  flood_high_level?: number | null;
  design_flood_level?: number | null;
  check_flood_level?: number | null;
  crest_elevation?: number | null;
  dead_level?: number | null;
  dam_type?: string;
  dam_height?: number | null;
  total_capacity?: number | null;
  catchment_area_km2?: number | null;
  surface_area_km2?: number | null;
  built_year?: number | null;
  safety_category?: string;
  manager?: string;
  reservoir_type?: string;
  river?: string;
  responsibility?: Record<string, { name?: string; title?: string; phone?: string }>;
}

export interface Station {
  id: number;
  site_id: number;
  code: string;
  name: string;
  metric: string;
  metric_label?: string | null;
  unit: string;
  decimals?: number;
  lat?: number | null;
  lon?: number | null;
  status?: string;
  online?: boolean;
  last_seen_at?: string | null;
  expected_interval_minutes?: number;
  range_min?: number | null;
  range_max?: number | null;
  elevation?: number | null;
  telemetry_code?: string;
  manufacturer?: string;
  model?: string;
  accuracy?: string;
  type?: string;
  install_date?: string | null;
  address?: string;
  established_on?: string | null;
  datum?: string;
  management_unit?: string;
  observer?: string;
  ledger_note?: string;
  ledger_updated_at?: string | null;
}

export interface MeasurementValue {
  value: number;
  unit: string;
  station_name: string;
  ts: string;
}

/** 单库有效站算术平均面雨量；多库未选定单库或无有效观测时为 null。 */
export interface Rainfall24h {
  rainfall_24h: number | null;
  rainfall_24h_method: 'arithmetic';
  rainfall_24h_active_stations: number;
  rainfall_24h_site_id: number | null;
  rainfall_24h_reason: string | null;
}

export interface Overview extends Rainfall24h {
  site: Site;
  station_count: number;
  online_station_count: number;
  online_rate: number;
  measurements_today: number;
  open_alarms: number;
  alarms_by_level: Record<string, number>;
  inspection_open_tasks: number;
  inspection_overdue_tasks: number;
  hazards_open: number;
  emergency_active?: number;
  latest_water_level: MeasurementValue | null;
  latest_rainfall: MeasurementValue | null;
}

export type AlarmStatus = 'open' | 'acked' | 'closed';
export type AlarmLevel = 1 | 2 | 3 | 4;

export interface Alarm {
  id: number;
  site_id: number;
  station_id: number;
  rule_id: number | null;
  metric: string;
  level: AlarmLevel;
  status: AlarmStatus;
  message: string;
  value: number;
  triggered_at: string;
  trigger_kind?: string;
  projected_value?: number | null;
  projected_at?: string | null;
  escalated_at?: string | null;
  escalation_count?: number;
  acked_at?: string | null;
  acked_by?: string;
  closed_at?: string | null;
  closed_by?: string;
  close_note?: string;
}

export interface AlarmRule {
  id: number;
  site_id?: number;
  station_id?: number | null;
  name: string;
  rule_type: string;
  metric: string;
  operator: string;
  threshold_a: number;
  threshold_b?: number | null;
  level: AlarmLevel;
  cooldown_minutes: number;
  escalate_minutes?: number;
  enabled: boolean;
  window_minutes?: number;
  trend_points?: number;
  lead_minutes?: number;
  rate_operator?: string;
  rate_threshold?: number | null;
  message_template?: string;
  suppress_lower?: boolean;
}

export interface NotificationChannel {
  configured: boolean;
  type?: string;
  provider?: string;
  min_level?: number;
  receivers?: number;
}

export interface NotificationChannels {
  webhook: NotificationChannel;
  sms: NotificationChannel;
  voice?: NotificationChannel & { reason?: string };
}

export interface NotificationLog {
  id: number;
  site_id?: number;
  alarm_id: number | null;
  target: string;
  response_code?: number | null;
  created_at: string;
  level: AlarmLevel;
  channel: string;
  status: string;
  error?: string | null;
}

export interface MetricPoint {
  ts: string;
  value: number;
  source?: string;
}

export interface TimeSeries {
  station_id: number;
  station_name: string;
  metric: string;
  unit: string;
  points: MetricPoint[];
  /** 选定窗口内全量 quality=ok 样本数，不受图表 limit 影响。 */
  sample_count: number;
  truncated: boolean;
  /** 仅 rainfall 为全窗口有效累计；无有效观测或其他指标为 null。 */
  window_total: number | null;
  window_start: string;
  window_end: string;
}

export interface KnowledgeDocument {
  id: number;
  site_id: number | null;
  category: string;
  title: string;
  content: string;
  tags: string[];
  source?: string | null;
  file_url?: string;
  file_name?: string;
  created_at?: string;
  updated_at?: string;
}

export interface InspectionPoint {
  id: number;
  site_id: number;
  code: string;
  name: string;
  category: string;
  lon?: number | null;
  lat?: number | null;
  qr_token: string;
  hazard_types: string[];
  active: boolean;
}

export interface InspectionRoute {
  id: number;
  site_id: number;
  name: string;
  point_ids: number[];
  active: boolean;
}

export interface InspectionTask {
  id: number;
  site_id: number;
  route_id: number;
  type: string;
  assignee: string;
  start_at: string;
  due_at?: string | null;
  status: string;
  completed_at?: string | null;
  notes: string;
}

export interface InspectionRecord {
  id: number;
  task_id: number;
  point_id: number;
  status: 'normal' | 'abnormal';
  note: string;
  photo_url: string;
  lon?: number | null;
  lat?: number | null;
  recorded_at: string;
  recorded_by: string;
  submitted_at?: string;
  is_backfill?: boolean;
  flags?: string[];
  client_uuid?: string | null;
}

export interface InspectionTrackPoint {
  id: number;
  task_id: number;
  point_id: number;
  point_code: string;
  point_name: string;
  status: string;
  lon: number;
  lat: number;
  recorded_at: string;
  recorded_by: string;
}

export interface Hazard {
  id: number;
  site_id: number;
  task_id?: number | null;
  point_id?: number | null;
  title: string;
  severity: string;
  description: string;
  status: string;
  responsible: string;
  due_at?: string | null;
  rectification: string;
  maintenance_order_id?: number | null;
  evidence_url: string;
  evidence_name: string;
  created_at: string;
  closed_at?: string | null;
  closed_by: string;
  close_note: string;
}

export interface Asset {
  id: number;
  site_id: number;
  code: string;
  name: string;
  category: string;
  model: string;
  manufacturer: string;
  install_date?: string | null;
  location: string;
  status: string;
  last_check_at?: string | null;
  next_check_at?: string | null;
  responsible: string;
  phone: string;
  stream_url: string;
  monthly_fee?: number | null;
  sim_number?: string;
  fee_expires_on?: string | null;
  doc_name?: string;
  doc_url?: string;
  manual_url?: string;
  notes: string;
}

export interface AssetEvent {
  id: number;
  site_id: number;
  asset_id: number;
  event_type: string;
  from_status: string;
  to_status: string;
  status: string;
  applicant: string;
  approver: string;
  note: string;
  approval_note: string;
  applied_at: string;
  approved_at: string | null;
  asset_code: string;
  asset_name: string;
}

export interface SafetyAppraisal {
  id: number;
  site_id: number;
  category: string;
  title: string;
  organization: string;
  appraisal_date?: string | null;
  valid_until?: string | null;
  conclusion: string;
  issues: string;
  file_url: string;
  created_at: string;
}

export interface RainCapacity {
  available: boolean;
  status?: string;
  reason?: string;
  current_level?: number;
  flood_limit_level?: number;
  delta_level_m?: number;
  remaining_storage_wan_m3?: number;
  capacity_mm?: number;
  runoff_coeff?: number;
  assumptions?: string[];
  note: string;
}

export interface AlarmStats {
  total_alarms: number;
  open_only: number;
  acked_alarms: number;
  closed_alarms: number;
  escalated_alarms: number;
  call_rate: number;
  acknowledged_rate: number;
  acknowledged_alarms: number;
  unclosed: number;
  scope?: { site_id: number | null; site_ids: number[] | null; record_range: string; description: string; acknowledged_basis: string; unclosed_statuses: string[] };
  open_alarms: number;
  alarms_by_level: Record<string, number>;
  alarms_by_kind: Record<string, number>;
}

export interface RawMeasurement {
  measurement_id: number;
  station_id: number;
  station_name: string;
  station_code: string;
  metric: string;
  ts: string;
  value: number;
  unit: string;
  quality: string;
  source: string;
  raw: unknown;
}

export interface DikeSegment {
  id: number;
  site_id: number;
  code: string;
  name: string;
  start_station: string;
  end_station: string;
  length_km: number;
  dike_type: string;
  grade: string;
  risk_level: string;
  status: string;
  responsible: string;
  phone: string;
  last_inspection_at?: string | null;
  next_inspection_at?: string | null;
  lon?: number | null;
  lat?: number | null;
  notes?: string;
}

export interface RiskSource {
  id: number;
  site_id: number;
  code: string;
  name: string;
  category: string;
  location: string;
  hazard_type: string;
  risk_level: string;
  responsible: string;
  phone: string;
  status: string;
  lon?: number | null;
  lat?: number | null;
  identified_at: string;
  review_due_at?: string | null;
}

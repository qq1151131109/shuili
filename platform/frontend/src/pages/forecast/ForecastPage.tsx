import { Alert, Button, Card, Col, Collapse, Descriptions, Empty, Form, Input, InputNumber, Modal, Row, Segmented, Select, Space, Spin, Statistic, Switch, Table, Tag, Typography, message } from 'antd';
import type { TableProps } from 'antd';
import ReactECharts from 'echarts-for-react';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import { useAuth } from '../../auth/AuthProvider';
import { fieldLabel, formatBusinessTime, formatSummaryValue } from '../../utils/display';

type ForecastParams = {
  hours: number;
  rain_mm?: number;
  runoff_coeff: number;
  outflow_m3s?: number;
  gate_pct: number;
  rehearsal_hours: number;
};
type ForecastPoint = { hour: number; ts: string; level: number; lower?: number; upper?: number; rain_mm?: number; inflow_m3s?: number; outflow_m3s?: number };
type ForecastRunRow = { id: number; issued_at: string; hours: number; rain_source: string; total_rain_mm: number; current_level: number; predicted: ForecastPoint[]; adjustments: { hour: number; level: number }[]; adjust_note: string; adjusted_by: string; adjusted_at: string | null; created_by: string };
type ScenarioRow = { key: string; label: string; available: boolean; warning?: string; rain_multiplier?: number; rain_total_mm?: number; peak_level?: number; peak_hour?: number; final_level?: number; time_to_flood_limit_h?: number | null; time_to_crest_h?: number | null; warnings?: string[] };
type ScenarioResult = { available: boolean; reason?: string; hours: number; base_rain_mm: number; rain_source: string; rain_is_demo: boolean; thresholds: { flood_limit_level: number | null; crest_elevation: number | null }; scenarios: ScenarioRow[]; note: string };
type ForecastResult = {
  configured: boolean;
  warning?: string;
  warnings?: string[];
  current?: Record<string, unknown>;
  assumptions?: Record<string, unknown>;
  thresholds?: Record<string, unknown>;
  series?: ForecastPoint[];
  summary?: Record<string, unknown>;
  model?: string;
};
type RehearsalResult = {
  configured: boolean;
  warning?: string;
  warnings?: string[];
  scenario?: Record<string, unknown>;
  series?: ForecastPoint[];
  summary?: Record<string, unknown>;
};
type RainfallPoint = { ts: string; mm: number; cumulative_mm: number; interval_minutes: number };
type RainfallForecastResult = {
  available: boolean;
  source?: string;
  source_label?: string;
  source_short?: string;
  is_demo?: boolean;
  method?: string;
  method_label?: string;
  issued_at?: string;
  stale?: boolean;
  stale_hours?: number;
  valid_from?: string;
  valid_to?: string;
  points: RainfallPoint[];
  totals?: Record<string, number>;
  total_mm?: number;
  note?: string;
  reason?: string;
  source_status?: string;
  provider?: { provider: string; label: string; configured: boolean; cache_minutes: number; note: string };
  weather_status?: {
    available: boolean;
    provider?: string | null;
    last_attempt_at?: string | null;
    last_success_at?: string | null;
    age_minutes?: number | null;
    stale: boolean;
    consecutive_failures: number;
    last_error: string;
    last_error_at?: string | null;
  };
};
type ForecastWarningResult = {
  created: boolean;
  updated?: boolean;
  closed?: boolean;
  alarm_id?: number;
  level?: number;
  projected_value?: number;
  projected_at?: string;
  reason?: string;
  message?: string;
};
type CapacityPoint = { level: number; storage_wan_m3: number };
type CapacityResult = {
  available: boolean;
  current_level?: number | null;
  curve?: {
    id: number;
    name: string;
    points: CapacityPoint[];
    calibrated: boolean;
    source: string;
    note: string;
    updated_at?: string | null;
  } | null;
  rain_capacity?: {
    available: boolean;
    current_storage_wan_m3?: number;
    flood_storage_wan_m3?: number;
    remaining_storage_wan_m3?: number;
    capacity_mm?: number | null;
    method?: string;
    reason?: string;
  } | null;
};
type InflowPoint = { ts: string; level: number; storage_wan_m3?: number | null; inflow_m3s: number; outflow_m3s: number; suspect?: boolean };
type InflowResult = {
  available: boolean;
  hours: number;
  storage_model?: string;
  outflow_source?: string;
  outflow_station?: string | null;
  outflow_measured_intervals?: number;
  outflow_compare?: {
    measured_mean_m3s: number;
    curve_mean_m3s: number;
    difference_pct: number | null;
    samples: number;
  } | null;
  points: InflowPoint[];
  summary?: {
    latest_inflow_m3s: number;
    max_inflow_m3s: number;
    mean_inflow_m3s: number;
    total_inflow_wan_m3: number;
    samples: number;
    suspect_intervals?: number;
  };
  note?: string;
  reason?: string;
};
type AccuracyRun = {
  id: number;
  issued_at: string;
  hours: number;
  rain_source: string;
  rain_is_demo: boolean;
  total_rain_mm: number;
  matched: number;
  predicted: number;
  complete: boolean;
  mae_m: number | null;
  rmse_m: number | null;
  bias_m: number | null;
  nse: number | null;
  qualified_rate: number | null;
  predicted_peak_level: number | null;
  observed_peak_level: number | null;
  peak_error_m: number | null;
  peak_time_error_h: number | null;
  runoff_depth_error_mm: number | null;
};
type AccuracySummary = {
  runs: number;
  evaluated_runs: number;
  completed_runs: number;
  matched: number;
  threshold_m: number;
  mae_m: number;
  rmse_m: number;
  bias_m: number;
  qualified_rate: number;
  nse: number | null;
  peak_samples?: number;
  mean_abs_peak_error_m?: number;
  mean_abs_peak_time_error_h?: number;
  mean_abs_runoff_depth_error_mm?: number;
};
type AccuracyResult = {
  available: boolean;
  runs: AccuracyRun[];
  by_hour: Array<{ hour: number; samples: number; mae_m: number; bias_m: number }>;
  summary?: AccuracySummary | null;
  threshold_m?: number;
  reason?: string;
  note?: string;
};
type ForecastParameterResult = {
  site_id: number;
  model: 'linear' | 'scs_cn';
  runoff_coeff: number;
  curve_number: number;
  initial_abstraction_ratio: number;
  pa_max_mm: number;
  pa_decay_k: number;
  baseflow_m3s: number;
  calibrated: boolean;
  calibrated_at?: string | null;
  calibration_note?: string;
  source: string;
  note?: string;
  updated_at?: string | null;
};
type ParameterCalibrationResult = {
  available: boolean;
  reason?: string;
  days?: number;
  samples?: number;
  daily_samples?: number;
  rain_total_mm?: number;
  observed_runoff_mm?: number;
  predicted_runoff_mm?: number;
  baseflow_m3s?: number;
  candidate?: Record<string, number | string>;
  metrics?: { rmse_mm: number; mae_mm: number; bias_mm: number; nse: number | null; r2: number };
  applied?: boolean;
  note?: string;
};
type DischargeCalibrationResult = {
  available: boolean;
  reason?: string;
  samples?: number;
  h0?: number;
  a?: number;
  b?: number;
  r2?: number;
  rmse_m3s?: number;
  applied?: boolean;
};
type CapacityCalibrationResult = {
  available: boolean;
  reason?: string;
  comparison?: Array<{ level: number; old_storage_wan_m3: number; new_storage_wan_m3: number; difference_wan_m3: number }>;
  top_difference_wan_m3?: number | null;
  siltation_wan_m3?: number | null;
  applied?: boolean;
};
type DischargeResult = {
  available: boolean;
  station?: string;
  curve?: {
    h0: number;
    a: number;
    b: number;
    min_level?: number | null;
    max_level?: number | null;
    calibrated: boolean;
    note?: string;
  } | null;
};
type AnalogRow = { start: string; end: string; total_rain_mm: number; start_level: number; end_level: number; change_m: number; diff_mm: number };
type AnalogResult = { available: boolean; rain_mm: number; hours: number; analogs?: AnalogRow[]; reason?: string; note?: string };
type ReverseResult = {
  available: boolean;
  current_level?: number;
  target_level?: number;
  hours?: number;
  rain_mm?: number;
  inflow_volume_wan_m3?: number;
  storage_change_wan_m3?: number;
  required_outflow_wan_m3?: number;
  average_outflow_m3s?: number;
  feasible?: boolean;
  reason?: string;
  note?: string;
};

const initialParams: ForecastParams = { hours: 24, runoff_coeff: 0.55, gate_pct: 50, rehearsal_hours: 12 };
const fieldLabels: Record<string, string> = {
  level: '水位 (m)', ts: '观测时间', station: '测站', trend_m_per_h: '水位趋势 (m/h)', observed_rain_3h_mm: '近 3 小时雨量 (mm)',
  hours: '时长 (小时)', surface_area_km2: '库面面积 (km²)', catchment_area_km2: '集水面积 (km²)', runoff_coeff: '径流系数',
  rain_total_mm: '情景总雨量 (mm)', rain_source: '雨量来源', rain_issued_at: '预报发布时间', rain_is_demo: '演示预报', rain_cover_hours: '预报覆盖时长 (小时)',
  base_inflow_m3s: '基础入库流量 (m³/s)', base_outflow_m3s: '出库流量 (m³/s)',
  outflow_source: '出库流量来源', curve_id: '流量曲线编号', curve_calibrated: '流量曲线率定', dead_level: '死水位 (m)',
  flood_limit_level: '汛限水位 (m)', crest_elevation: '坝顶高程 (m)', max_level: '最高水位 (m)', min_level: '最低水位 (m)',
  final_level: '期末水位 (m)', change: '水位变化 (m)', volume_change_wan_m3: '库容变化 (万 m³)', time_to_flood_limit_h: '预计触及汛限 (小时)',
  time_to_crest_h: '预计触及坝顶 (小时)', gate_pct: '闸门开度 (%)', initial_level: '起始水位 (m)', max_outflow_m3s: '最大出库流量 (m³/s)',
  drop: '水位降幅 (m)', released_wan_m3: '下泄水量 (万 m³)',
};

function formatValue(value: unknown): string {
  if (typeof value === 'boolean') return value ? '是' : '否';
  return formatSummaryValue(value);
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function thresholdText(value: unknown): string {
  const hours = asNumber(value);
  return hours === undefined ? '未触及' : `${hours} 小时后`;
}

const TIME_KEYS = new Set(['ts', 'generated_at', 'issued_at', 'rain_issued_at', 'projected_at', 'acked_at', 'closed_at']);

function StructuredDetails({ title, values }: { title: string; values?: Record<string, unknown> }) {
  const entries = Object.entries(values || {});
  return <Card title={title} size="small">
    {entries.length ? <Descriptions size="small" column={1} bordered>
      {entries.map(([key, value]) => <Descriptions.Item key={key} label={fieldLabels[key] || fieldLabel(key)}>{TIME_KEYS.has(key) ? formatBusinessTime(value) : formatValue(value)}</Descriptions.Item>)}
    </Descriptions> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />}
  </Card>;
}

function RainfallChart({ points }: { points: RainfallPoint[] }) {
  const labels = points.map((point) => formatBusinessTime(point.ts).slice(5, 16));
  const option = {
    animation: false,
    tooltip: { trigger: 'axis', valueFormatter: (value: unknown) => `${value} mm` },
    legend: { data: ['逐时段雨量', '累计雨量'], top: 0 },
    grid: { left: 8, right: 8, top: 34, bottom: 24, containLabel: true },
    xAxis: { type: 'category', data: labels, axisLabel: { hideOverlap: true } },
    yAxis: [
      { type: 'value', name: 'mm', axisLabel: { formatter: (value: number) => value.toFixed(1) } },
      { type: 'value', name: '累计 mm', splitLine: { show: false } },
    ],
    series: [
      { name: '逐时段雨量', type: 'bar', data: points.map((point) => point.mm), itemStyle: { color: '#2f7fa8' } },
      { name: '累计雨量', type: 'line', yAxisIndex: 1, data: points.map((point) => point.cumulative_mm), smooth: false, showSymbol: false, lineStyle: { width: 2, color: '#d97706' } },
    ],
  };
  return <ReactECharts option={option} style={{ height: 220, width: '100%' }} notMerge lazyUpdate opts={{ renderer: 'canvas' }} />;
}

function InflowChart({ points }: { points: InflowPoint[] }) {
  const labels = points.map((point) => formatBusinessTime(point.ts).slice(5, 16));
  const validValues = points
    .filter((point) => !point.suspect)
    .flatMap((point) => [point.inflow_m3s, point.outflow_m3s])
    .filter((value) => Number.isFinite(value));
  const maxValue = validValues.length ? Math.max(...validValues) : 1;
  const option = {
    animation: false,
    tooltip: { trigger: 'axis', valueFormatter: (value: unknown) => `${value} m³/s` },
    legend: { data: ['入库流量', '出库流量'], top: 0 },
    grid: { left: 8, right: 8, top: 34, bottom: 24, containLabel: true },
    xAxis: { type: 'category', data: labels, axisLabel: { hideOverlap: true } },
    // 跳变点不进入纵轴范围，避免一个坏点把正常入库压成一条直线。
    yAxis: { type: 'value', name: 'm³/s', min: 0, max: Math.max(1, Math.ceil(maxValue * 1.2)) },
    series: [
      { name: '入库流量', type: 'line', showSymbol: false, connectNulls: false, data: points.map((point) => point.suspect ? null : point.inflow_m3s), lineStyle: { width: 2, color: '#1677a6' } },
      { name: '出库流量', type: 'line', showSymbol: false, data: points.map((point) => point.outflow_m3s), lineStyle: { width: 1.5, color: '#d97706' } },
    ],
  };
  return <ReactECharts option={option} style={{ height: 220, width: '100%' }} notMerge lazyUpdate opts={{ renderer: 'canvas' }} />;
}

function parseCapacityText(text: string): CapacityPoint[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const [level, storage] = line.split(/[,，\s]+/).map(Number);
      return { level, storage_wan_m3: storage };
    })
    .filter((point) => Number.isFinite(point.level) && Number.isFinite(point.storage_wan_m3));
}

function ForecastChart({ data, loading, warning, thresholds }: { data?: ForecastPoint[]; loading: boolean; warning?: string; thresholds?: Record<string, unknown> }) {
  const points = data || [];
  if (loading && points.length === 0) return <Spin tip="正在获取预报数据…" />;
  if (points.length === 0) return <Empty description={warning || '暂无可绘制的水位预报数据'} />;
  const flood = asNumber(thresholds?.flood_limit_level);
  const crest = asNumber(thresholds?.crest_elevation);
  const levels = points.map((point) => point.level).filter((value) => Number.isFinite(value));
  const dataMin = levels.length ? Math.min(...levels) : 0;
  const dataMax = levels.length ? Math.max(...levels) : 1;
  // 阈值离预报范围太远时不强行拉长纵轴，否则过程线会被压成一条直线；阈值仍在上方“控制阈值”卡中展示。
  const showFlood = flood !== undefined && flood <= dataMax + 2;
  const showCrest = crest !== undefined && crest <= dataMax + 2;
  const lowest = Math.min(dataMin, showFlood ? flood : dataMin);
  const highest = Math.max(dataMax, showFlood ? flood : dataMax, showCrest ? crest : dataMax);
  const rawSpan = Math.max(0.1, highest - lowest + 0.15);
  const magnitude = 10 ** Math.floor(Math.log10(rawSpan / 5));
  const ratio = rawSpan / 5 / magnitude;
  const step = (ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 5 ? 5 : 10) * magnitude;
  const axisMin = Math.floor((lowest - 0.05) / step) * step;
  const axisMax = Math.ceil((highest + 0.05) / step) * step;
  const markLines = [
    ...(showFlood ? [{ yAxis: flood, label: { position: 'insideStartTop', formatter: `汛限 ${flood.toFixed(2)}` }, lineStyle: { color: '#d4380d', type: 'dashed' } }] : []),
    ...(showCrest ? [{ yAxis: crest, label: { position: 'insideStartTop', formatter: `坝顶 ${crest.toFixed(2)}` }, lineStyle: { color: '#8c1d18', type: 'dashed' } }] : []),
  ];
  const option = {
    color: ['#1677a6', '#e58b32', '#38a57a'],
    tooltip: { trigger: 'axis', valueFormatter: (value: unknown) => `${value} m` },
    legend: { data: ['预报水位', '下界', '上界'] },
    grid: { left: 70, right: 24, top: 42, bottom: 56 },
    xAxis: { type: 'category', boundaryGap: false, data: points.map((point) => point.hour), axisLabel: { formatter: (value: string) => `${value} h` } },
    yAxis: {
      type: 'value',
      name: '水位 (m)',
      min: axisMin,
      max: axisMax,
      interval: step,
      axisLabel: { formatter: (value: number) => value.toFixed(step < 0.1 ? 2 : 1) },
    },
    series: [
      { name: '预报水位', type: 'line', smooth: false, connectNulls: false, showSymbol: true, symbolSize: 6, data: points.map((point) => point.level), lineStyle: { width: 2 }, markLine: { symbol: 'none', silent: true, data: markLines } },
      { name: '下界', type: 'line', smooth: false, connectNulls: false, showSymbol: false, data: points.map((point) => point.lower ?? null), lineStyle: { type: 'dashed', width: 1.5 } },
      { name: '上界', type: 'line', smooth: false, connectNulls: false, showSymbol: false, data: points.map((point) => point.upper ?? null), lineStyle: { type: 'dashed', width: 1.5 } },
    ],
  };
  return <ReactECharts option={option} style={{ height: 360, width: '100%' }} notMerge lazyUpdate opts={{ renderer: 'canvas' }} />;
}

const forecastColumns: TableProps<ForecastPoint>['columns'] = [
  { title: '小时', dataIndex: 'hour', width: 72, render: (value) => `${value} h` },
  { title: '时间', dataIndex: 'ts', width: 180, render: (value: string) => formatBusinessTime(value) },
  { title: '水位 (m)', dataIndex: 'level' },
  { title: '下界 (m)', dataIndex: 'lower', render: (value) => value ?? '—' },
  { title: '上界 (m)', dataIndex: 'upper', render: (value) => value ?? '—' },
  { title: '雨量 (mm)', dataIndex: 'rain_mm', render: (value) => value ?? '—' },
  { title: '入库 (m³/s)', dataIndex: 'inflow_m3s', render: (value) => value ?? '—' },
  { title: '出库 (m³/s)', dataIndex: 'outflow_m3s', render: (value) => value ?? '—' },
];
const rehearsalColumns: TableProps<ForecastPoint>['columns'] = [
  { title: '小时', dataIndex: 'hour', width: 72, render: (value) => `${value} h` },
  { title: '时间', dataIndex: 'ts', width: 180, render: (value: string) => formatBusinessTime(value) },
  { title: '水位 (m)', dataIndex: 'level' },
  { title: '出库流量 (m³/s)', dataIndex: 'outflow_m3s' },
];

export function ForecastPage() {
  const { siteId, site } = useSite();
  const { user } = useAuth();
  const canOperate = user?.role === 'admin' || user?.role === 'manager';
  const client = useQueryClient();
  const [form] = Form.useForm<ForecastParams>();
  const [params, setParams] = useState<ForecastParams>(initialParams);
  const [rainMode, setRainMode] = useState<'forecast' | 'scenario'>('forecast');
  const [warningLoading, setWarningLoading] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustRows, setAdjustRows] = useState<{ hour: number; ts: string; model: number; level: number }[]>([]);
  const [adjustNote, setAdjustNote] = useState('');
  const [adjustSaving, setAdjustSaving] = useState(false);
  const [warningResult, setWarningResult] = useState<ForecastWarningResult | null>(null);
  const [warningError, setWarningError] = useState('');
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [capacityOpen, setCapacityOpen] = useState(false);
  const [capacityText, setCapacityText] = useState('');
  const [capacitySaving, setCapacitySaving] = useState(false);
  const capacityFileRef = useRef<HTMLInputElement>(null);
  const [dischargeOpen, setDischargeOpen] = useState(false);
  const [dischargeForm] = Form.useForm();
  const [parameterOpen, setParameterOpen] = useState(false);
  const [parameterForm] = Form.useForm();
  const [parameterSaving, setParameterSaving] = useState(false);
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const [calibrationDays, setCalibrationDays] = useState(90);
  const [calibrationLoading, setCalibrationLoading] = useState(false);
  const [calibrationResult, setCalibrationResult] = useState<ParameterCalibrationResult | null>(null);
  const [dischargeCalibrationText, setDischargeCalibrationText] = useState('');
  const [dischargeCalibrationResult, setDischargeCalibrationResult] = useState<DischargeCalibrationResult | null>(null);
  const [dischargeCalibrating, setDischargeCalibrating] = useState(false);
  const [capacityCalibrationResult, setCapacityCalibrationResult] = useState<CapacityCalibrationResult | null>(null);
  const [capacityCalibrating, setCapacityCalibrating] = useState(false);
  const [runLoading, setRunLoading] = useState(false);
  const [reverseForm] = Form.useForm();
  const [reverseLoading, setReverseLoading] = useState(false);
  const [reverseResult, setReverseResult] = useState<ReverseResult | null>(null);
  const [analogRain, setAnalogRain] = useState(50);
  const [analogLoading, setAnalogLoading] = useState(false);
  const [analogResult, setAnalogResult] = useState<AnalogResult | null>(null);

  const rainfall = useQuery({
    queryKey: ['forecast-rainfall', siteId, 48],
    enabled: Boolean(siteId),
    queryFn: () => api<RainfallForecastResult>(`/api/forecast/rainfall?site_id=${siteId}&hours=48`),
  });
  const rainfallData = rainfall.data;
  const forecastAvailable = Boolean(rainfallData?.available);
  const useForecastRain = rainMode === 'forecast' && forecastAvailable;

  const forecast = useQuery({
    queryKey: ['forecast-reservoir', siteId, params, useForecastRain],
    // 预报雨量还在加载时先不计算，避免先闪出一版“无预报”情景结果。
    enabled: Boolean(siteId) && (rainMode === 'scenario' || !rainfall.isLoading),
    queryFn: () => {
      const query = new URLSearchParams({ site_id: String(siteId), hours: String(params.hours), runoff_coeff: String(params.runoff_coeff) });
      if (useForecastRain) query.set('use_forecast_rain', 'true');
      else if (params.rain_mm !== undefined) query.set('rain_mm', String(params.rain_mm));
      if (params.outflow_m3s !== undefined) query.set('outflow_m3s', String(params.outflow_m3s));
      return api<ForecastResult>(`/api/forecast/reservoir?${query.toString()}`);
    },
  });
  const rehearsal = useQuery({
    queryKey: ['forecast-rehearsal', siteId, params.gate_pct, params.rehearsal_hours],
    enabled: Boolean(siteId),
    queryFn: () => api<RehearsalResult>(`/api/forecast/rehearsal?site_id=${siteId}&gate_pct=${params.gate_pct}&hours=${params.rehearsal_hours}`),
  });
  const capacityQuery = useQuery({
    queryKey: ['forecast-capacity', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<CapacityResult>(`/api/forecast/capacity-curve?site_id=${siteId}`),
  });
  const dischargeQuery = useQuery({
    queryKey: ['forecast-discharge', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<DischargeResult>(`/api/forecast/discharge-curve?site_id=${siteId}`),
  });
  const inflowQuery = useQuery({
    queryKey: ['forecast-inflow', siteId, 24],
    enabled: Boolean(siteId),
    queryFn: () => api<InflowResult>(`/api/forecast/inflow?site_id=${siteId}&hours=24`),
  });
  const accuracyQuery = useQuery({
    queryKey: ['forecast-accuracy', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<AccuracyResult>(`/api/forecast/accuracy?site_id=${siteId}&threshold_m=0.1`),
  });
  const runsQuery = useQuery({
    queryKey: ['forecast-runs', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<{ runs: ForecastRunRow[] }>(`/api/forecast/runs?site_id=${siteId}&limit=1`),
  });
  const latestRun = runsQuery.data?.runs?.[0];
  const scenariosQuery = useQuery({
    queryKey: ['forecast-scenarios', siteId, params.hours, params.rain_mm],
    enabled: Boolean(siteId),
    queryFn: () => api<ScenarioResult>('/api/forecast/scenarios', {
      method: 'POST',
      body: JSON.stringify({ site_id: siteId, hours: params.hours, rain_mm: params.rain_mm ?? null }),
    }),
  });
  const parametersQuery = useQuery({
    queryKey: ['forecast-parameters', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<ForecastParameterResult>(`/api/forecast/parameters?site_id=${siteId}`),
  });
  const parametersData = parametersQuery.data;
  useEffect(() => {
    if (!parametersData) return;
    setParams((previous) => ({ ...previous, runoff_coeff: parametersData.runoff_coeff }));
    form.setFieldsValue({ runoff_coeff: parametersData.runoff_coeff });
  }, [parametersData?.updated_at, parametersData?.runoff_coeff, form]);
  const forecastData = forecast.data;
  const rehearsalData = rehearsal.data;
  const capacityData = capacityQuery.data;
  const inflowData = inflowQuery.data;
  const accuracyData = accuracyQuery.data;

  function openAdjust() {
    if (!latestRun) { message.warning('暂无可修正的预报留痕'); return; }
    const adjusted = new Map((latestRun.adjustments || []).map((item) => [item.hour, item.level]));
    setAdjustRows((latestRun.predicted || []).map((point) => ({
      hour: point.hour,
      ts: point.ts,
      model: point.level,
      level: adjusted.get(point.hour) ?? point.level,
    })));
    setAdjustNote(latestRun.adjust_note || '');
    setAdjustOpen(true);
  }

  async function saveAdjust() {
    if (!latestRun) return;
    const changed = adjustRows.filter((row) => Math.abs(row.level - row.model) > 0.0005);
    const outOfRange = changed.some((row) => Math.abs(row.level - row.model) > 3);
    if (outOfRange) { message.error('单个时段修正幅度不能超过 3 m'); return; }
    setAdjustSaving(true);
    try {
      await api(`/api/forecast/runs/${latestRun.id}/adjust`, {
        method: 'POST',
        body: JSON.stringify({ adjustments: changed.map((row) => ({ hour: row.hour, level: row.level })), note: adjustNote }),
      });
      message.success(changed.length ? '人工修正已留痕' : '已清除人工修正');
      setAdjustOpen(false);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['forecast-runs', siteId] }),
        client.invalidateQueries({ queryKey: ['forecast-accuracy', siteId] }),
      ]);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '修正保存失败');
    } finally {
      setAdjustSaving(false);
    }
  }

  function submit(values: ForecastParams) {
    setParams({
      hours: values.hours ?? initialParams.hours,
      runoff_coeff: values.runoff_coeff ?? initialParams.runoff_coeff,
      rain_mm: values.rain_mm === undefined || values.rain_mm === null ? undefined : Number(values.rain_mm),
      outflow_m3s: values.outflow_m3s === undefined || values.outflow_m3s === null ? undefined : Number(values.outflow_m3s),
      gate_pct: values.gate_pct ?? initialParams.gate_pct,
      rehearsal_hours: values.rehearsal_hours ?? initialParams.rehearsal_hours,
    });
    setWarningResult(null);
    setWarningError('');
  }

  async function createWarning() {
    if (!siteId) return;
    setWarningLoading(true);
    setWarningError('');
    setWarningResult(null);
    try {
      const query = new URLSearchParams({ site_id: String(siteId), hours: String(params.hours), runoff_coeff: String(params.runoff_coeff) });
      if (params.outflow_m3s !== undefined) query.set('outflow_m3s', String(params.outflow_m3s));
      const result = await api<ForecastWarningResult>(`/api/forecast/warning?${query.toString()}`, { method: 'POST' });
      setWarningResult(result);
      await Promise.all(['alarms', 'alarm-stats', 'alarm-critical', 'overview-alarms'].map((key) => client.invalidateQueries({ queryKey: [key, siteId] })));
    } catch (error) {
      setWarningError(error instanceof Error ? error.message : '生成预报预警失败');
    } finally {
      setWarningLoading(false);
    }
  }

  function openCapacity() {
    const points = capacityData?.curve?.points || [];
    setCapacityText(points.map((point) => `${point.level},${point.storage_wan_m3}`).join('\n'));
    setCapacityOpen(true);
  }

  async function handleCapacityFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setCapacityText(text);
      message.success(`已读取 ${file.name}，确认后点保存`);
    } catch {
      message.error('读取 CSV 失败，请检查文件编码');
    }
  }

  async function saveCapacity() {
    if (!siteId) return;
    const points = parseCapacityText(capacityText);
    if (points.length < 2) {
      message.error('至少需要两行“水位,库容(万m³)”');
      return;
    }
    setCapacitySaving(true);
    try {
      await api('/api/forecast/capacity-curve', {
        method: 'PUT',
        body: JSON.stringify({
          site_id: siteId,
          name: '水位—库容曲线',
          points,
          calibrated: false,
          source: 'manual',
          note: '人工录入，未完成率定',
        }),
      });
      message.success('库容曲线已保存');
      setCapacityOpen(false);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['forecast-capacity', siteId] }),
        client.invalidateQueries({ queryKey: ['forecast-inflow', siteId] }),
        client.invalidateQueries({ queryKey: ['forecast-reservoir', siteId] }),
      ]);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存库容曲线失败');
    } finally {
      setCapacitySaving(false);
    }
  }

  function openDischarge() {
    const curve = dischargeQuery.data?.curve;
    dischargeForm.setFieldsValue(curve
      ? { h0: curve.h0, a: curve.a, b: curve.b, min_level: curve.min_level, max_level: curve.max_level, calibrated: curve.calibrated, note: curve.note }
      : { h0: 184, a: 2.5, b: 1.5, calibrated: false, note: '' });
    setDischargeOpen(true);
  }

  async function saveDischarge(values: { h0: number; a: number; b: number; min_level?: number | null; max_level?: number | null; calibrated?: boolean; note?: string }) {
    if (!siteId) return;
    try {
      await api('/api/forecast/discharge-curve', {
        method: 'PUT',
        body: JSON.stringify({ site_id: siteId, ...values, note: values.note || '人工录入，未完成率定' }),
      });
      message.success('泄流曲线已保存');
      setDischargeOpen(false);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['forecast-discharge', siteId] }),
        client.invalidateQueries({ queryKey: ['forecast-reservoir', siteId] }),
        client.invalidateQueries({ queryKey: ['forecast-inflow', siteId] }),
      ]);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存泄流曲线失败');
    }
  }

  async function recordRun() {
    if (!siteId) return;
    setRunLoading(true);
    try {
      const query = new URLSearchParams({ site_id: String(siteId), hours: String(params.hours), runoff_coeff: String(params.runoff_coeff) });
      if (params.outflow_m3s !== undefined) query.set('outflow_m3s', String(params.outflow_m3s));
      await api(`/api/forecast/run?${query.toString()}`, { method: 'POST' });
      message.success('已记录本次预报，后续可用实测统计误差');
      await client.invalidateQueries({ queryKey: ['forecast-accuracy', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '记录预报失败');
    } finally {
      setRunLoading(false);
    }
  }

  async function fetchWeather() {
    if (!siteId) return;
    setWeatherLoading(true);
    try {
      const result = await api<{ fetched: boolean; cached: boolean; total_mm?: number }>(`/api/forecast/rainfall/fetch?site_id=${siteId}`, { method: 'POST' });
      message.success(result.cached
        ? '已使用最近拉取的预报缓存'
        : `已拉取气象预报${result.total_mm !== undefined ? `，未来 72 小时 ${result.total_mm} mm` : ''}`);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['forecast-rainfall', siteId] }),
        client.invalidateQueries({ queryKey: ['forecast-reservoir', siteId] }),
      ]);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '拉取气象预报失败');
      await client.invalidateQueries({ queryKey: ['forecast-rainfall', siteId] });
    } finally {
      setWeatherLoading(false);
    }
  }

  async function runAnalog() {
    if (!siteId) return;
    setAnalogLoading(true);
    try {
      const query = new URLSearchParams({ site_id: String(siteId), rain_mm: String(analogRain), hours: String(params.hours) });
      setAnalogResult(await api<AnalogResult>(`/api/forecast/analog?${query.toString()}`));
    } catch (error) {
      message.error(error instanceof Error ? error.message : '历史相似过程匹配失败');
    } finally {
      setAnalogLoading(false);
    }
  }

  async function runReverse(values: { target_level: number; hours: number; rain_mm: number }) {
    if (!siteId) return;
    setReverseLoading(true);
    try {
      const query = new URLSearchParams({
        site_id: String(siteId),
        target_level: String(values.target_level),
        hours: String(values.hours),
        rain_mm: String(values.rain_mm),
      });
      setReverseResult(await api<ReverseResult>(`/api/forecast/reverse?${query.toString()}`, { method: 'POST' }));
    } catch (error) {
      message.error(error instanceof Error ? error.message : '反向推演失败');
    } finally {
      setReverseLoading(false);
    }
  }

  function openParameters() {
    if (!parametersData) return;
    parameterForm.setFieldsValue(parametersData);
    setParameterOpen(true);
  }

  async function saveParameters(values: Partial<ForecastParameterResult>) {
    if (!siteId) return;
    setParameterSaving(true);
    try {
      await api('/api/forecast/parameters', {
        method: 'PUT',
        body: JSON.stringify({ ...values, site_id: siteId }),
      });
      message.success('产汇流参数已保存；手工修改后需重新率定');
      setParameterOpen(false);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['forecast-parameters', siteId] }),
        client.invalidateQueries({ queryKey: ['forecast-reservoir', siteId] }),
        client.invalidateQueries({ queryKey: ['forecast-accuracy', siteId] }),
      ]);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '参数保存失败');
    } finally {
      setParameterSaving(false);
    }
  }

  async function runParameterCalibration(apply = false) {
    if (!siteId) return;
    setCalibrationLoading(true);
    try {
      const query = new URLSearchParams({
        site_id: String(siteId),
        days: String(calibrationDays),
        apply: String(apply),
      });
      const result = await api<ParameterCalibrationResult>(
        `/api/forecast/parameters/calibrate?${query.toString()}`,
        { method: 'POST' },
      );
      setCalibrationResult(result);
      if (apply && result.available) {
        message.success('率定参数已应用');
        setCalibrationOpen(false);
        await Promise.all([
          client.invalidateQueries({ queryKey: ['forecast-parameters', siteId] }),
          client.invalidateQueries({ queryKey: ['forecast-reservoir', siteId] }),
          client.invalidateQueries({ queryKey: ['forecast-accuracy', siteId] }),
        ]);
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '参数率定失败');
    } finally {
      setCalibrationLoading(false);
    }
  }

  function parseDischargeText(text: string) {
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => {
        const [level, flow] = line.split(/[,，\s]+/).map(Number);
        return { level, flow };
      })
      .filter((point) => Number.isFinite(point.level) && Number.isFinite(point.flow) && point.flow > 0);
  }

  async function runDischargeCalibration(apply = false) {
    if (!siteId) return;
    const points = parseDischargeText(dischargeCalibrationText);
    if (points.length < 4) {
      message.error('至少需要 4 行“水位,流量(m³/s)”，且流量大于 0');
      return;
    }
    setDischargeCalibrating(true);
    try {
      const result = await api<DischargeCalibrationResult>('/api/forecast/discharge-curve/calibrate', {
        method: 'POST',
        body: JSON.stringify({ site_id: siteId, points, apply }),
      });
      setDischargeCalibrationResult(result);
      if (apply) {
        message.success('泄流曲线率定结果已应用');
        await Promise.all([
          client.invalidateQueries({ queryKey: ['forecast-discharge', siteId] }),
          client.invalidateQueries({ queryKey: ['forecast-reservoir', siteId] }),
          client.invalidateQueries({ queryKey: ['forecast-inflow', siteId] }),
        ]);
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '泄流曲线率定失败');
    } finally {
      setDischargeCalibrating(false);
    }
  }

  async function runCapacityCalibration(apply = false) {
    if (!siteId) return;
    const points = parseCapacityText(capacityText);
    if (points.length < 2) {
      message.error('至少需要两行“水位,库容(万m³)”');
      return;
    }
    setCapacityCalibrating(true);
    try {
      const result = await api<CapacityCalibrationResult>('/api/forecast/capacity-curve/calibrate', {
        method: 'POST',
        body: JSON.stringify({ site_id: siteId, points, source: '实测复核', apply }),
      });
      setCapacityCalibrationResult(result);
      if (apply) {
        message.success('库容曲线复核结果已应用');
        await Promise.all([
          client.invalidateQueries({ queryKey: ['forecast-capacity', siteId] }),
          client.invalidateQueries({ queryKey: ['forecast-reservoir', siteId] }),
        ]);
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '库容曲线复核失败');
    } finally {
      setCapacityCalibrating(false);
    }
  }

  return <div className="page-wrap">
    <PageHeader title="水情预报" description="预报面雨量、水位涨势与闸门预演" />
    <Alert className="section-row" type="warning" showIcon message="非专业洪水预报，结果不得作为调度依据；预报成果仅平台内部参考，不对外发布" />

    <Card
      className="section-row"
      title="预报结论"
      extra={<Space wrap>{forecast.isFetching && <Spin size="small" />}{canOperate && useForecastRain && forecastData?.configured && <><Button loading={runLoading} onClick={() => void recordRun()}>记录本次预报</Button><Button type="primary" loading={warningLoading} onClick={() => void createWarning()}>生成预报预警</Button></>}</Space>}
    >
      {forecast.isError ? <Alert type="error" showIcon message="水位预报加载失败" description={forecast.error instanceof Error ? forecast.error.message : '请求失败，请稍后重试'} /> : forecast.isLoading ? <Spin tip="正在计算水位涨势…" /> : !forecastData?.configured ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={forecastData?.warning || '暂无可用的水位预报'} />
      ) : (
        <>
          <Row gutter={[16, 16]}>
            <Col xs={12} xl={6}><Statistic title="预计最高水位" value={asNumber(forecastData.summary?.max_level) ?? 0} precision={2} suffix="m" /></Col>
            <Col xs={12} xl={6}><Statistic title="预计超汛限" value={thresholdText(forecastData.summary?.time_to_flood_limit_h)} /></Col>
            <Col xs={12} xl={6}><Statistic title="预计超坝顶" value={thresholdText(forecastData.summary?.time_to_crest_h)} /></Col>
            <Col xs={12} xl={6}><Statistic title="较当前最大变幅" value={(asNumber(forecastData.summary?.max_level) ?? 0) - (asNumber(forecastData.current?.level) ?? 0)} precision={2} suffix="m" /></Col>
          </Row>
          <Typography.Paragraph type="secondary" className="boundary-note">
            当前水位 {formatValue(forecastData.current?.level)} m。{useForecastRain
              ? `按最新预报面雨量${rainfallData?.source_short ? `（${rainfallData.source_short}）` : ''}计算。预报预警只进入平台预警列表并留痕，不对外发布；对外发布须由水文机构或防汛指挥机构按权限发布。`
              : '当前按情景雨量或近期实测延续计算；接入预报后可切换为预报雨量。'}
          </Typography.Paragraph>
          {warningError && <Alert className="section-row" type="error" showIcon message="生成预报预警失败" description={warningError} />}
          {warningResult && <Alert
            className="section-row"
            type={warningResult.created || warningResult.updated || warningResult.closed ? 'success' : 'info'}
            showIcon
            message={warningResult.created ? `已生成预报预警 #${warningResult.alarm_id}` : warningResult.updated ? `已更新预报预警 #${warningResult.alarm_id}` : warningResult.closed ? `已关闭原预报预警 #${warningResult.alarm_id}` : '未生成预报预警'}
            description={warningResult.message || warningResult.reason}
          />}
        </>
      )}
    </Card>

    <Card
      className="section-row"
      title="库容曲线与纳雨能力"
      extra={<Space wrap>{canOperate && <Button onClick={openCapacity}>录入库容曲线</Button>}{canOperate && <Button onClick={openDischarge}>编辑泄流曲线</Button>}</Space>}
    >
      {capacityQuery.isError ? <Alert type="error" showIcon message="库容曲线加载失败" description={capacityQuery.error instanceof Error ? capacityQuery.error.message : '请求失败'} /> : capacityQuery.isLoading ? <Spin tip="正在读取库容曲线…" /> : !capacityData?.available ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未录入库容曲线，蓄水量按库面面积概化；录入后纳雨能力和水位预估会更准" />
      ) : (
        <>
          <Space wrap className="section-row">
            <Tag color={capacityData.curve?.calibrated ? 'success' : 'warning'}>{capacityData.curve?.calibrated ? '库容曲线已率定' : '库容曲线未率定'}</Tag>
            <Tag>{capacityData.curve?.name || '水位—库容曲线'}</Tag>
            <Tag color={dischargeQuery.data?.curve?.calibrated ? 'success' : 'default'}>泄流曲线 {dischargeQuery.data?.curve ? (dischargeQuery.data.curve.calibrated ? '已率定' : '未率定') : '未配置'}</Tag>
            {capacityData.curve?.updated_at && <Typography.Text type="secondary">更新 {formatBusinessTime(capacityData.curve.updated_at)}</Typography.Text>}
          </Space>
          <Row gutter={[16, 16]} className="section-row">
            <Col xs={12} xl={6}><Statistic title="当前蓄水量" value={capacityData.rain_capacity?.current_storage_wan_m3 ?? '—'} precision={1} suffix="万m³" /></Col>
            <Col xs={12} xl={6}><Statistic title="汛限对应库容" value={capacityData.rain_capacity?.flood_storage_wan_m3 ?? '—'} precision={1} suffix="万m³" /></Col>
            <Col xs={12} xl={6}><Statistic title="剩余调蓄" value={capacityData.rain_capacity?.remaining_storage_wan_m3 ?? '—'} precision={1} suffix="万m³" /></Col>
            <Col xs={12} xl={6}><Statistic title="纳雨能力" value={capacityData.rain_capacity?.capacity_mm ?? '—'} precision={1} suffix="mm" /></Col>
          </Row>
          <Typography.Paragraph type="secondary" className="boundary-note">
            {capacityData.curve?.note || '库容曲线来自人工录入或业主资料；未率定时只作参考。'}
            {capacityData.rain_capacity?.reason ? ` ${capacityData.rain_capacity.reason}。` : ''}
          </Typography.Paragraph>
        </>
      )}
    </Card>

    <Card
      className="section-row"
      title="预报面雨量 · 未来 48 小时"
      extra={<Space wrap><Segmented
        size="small"
        value={useForecastRain ? 'forecast' : 'scenario'}
        onChange={(value) => { setRainMode(value as 'forecast' | 'scenario'); setWarningResult(null); setWarningError(''); }}
        options={[{ label: '预报雨量', value: 'forecast', disabled: !forecastAvailable }, { label: '情景雨量', value: 'scenario' }]}
      />{canOperate && rainfallData?.provider?.configured && <Button size="small" loading={weatherLoading} onClick={() => void fetchWeather()}>拉取气象预报</Button>}</Space>}
    >
      {rainfall.isError ? <Alert type="error" showIcon message="预报面雨量加载失败" description={rainfall.error instanceof Error ? rainfall.error.message : '请求失败，请稍后重试'} /> : rainfall.isLoading ? <Spin tip="正在读取预报面雨量…" /> : !rainfallData?.available ? (
        <>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={rainfallData?.reason || '暂无预报面雨量'} />
          <Typography.Paragraph type="secondary" className="boundary-note">{rainfallData?.note || '接入气象预报或上级平台预报后自动启用；当前可用下方情景雨量试算。'}</Typography.Paragraph>
        </>
      ) : (
        <>
          <Space wrap className="section-row">
            <Tag color={rainfallData.is_demo ? 'orange' : 'blue'}>{rainfallData.source_label}</Tag>
            <Tag>{rainfallData.method_label || '面雨量'}</Tag>
            <Typography.Text type="secondary">发布 {formatBusinessTime(rainfallData.issued_at)}</Typography.Text>
            {rainfallData.stale && <Tag color="warning">预报已发布 {rainfallData.stale_hours} 小时，注意时效</Tag>}
            {rainfallData.provider?.configured && rainfallData.weather_status && (
              rainfallData.weather_status.last_success_at
                ? <Tag color={rainfallData.weather_status.stale ? 'warning' : 'success'}>气象源 {rainfallData.weather_status.age_minutes ?? '—'} 分钟前成功</Tag>
                : <Tag>气象源尚未成功拉取</Tag>
            )}
            {!!rainfallData.weather_status?.consecutive_failures && <Tag color="error">连续失败 {rainfallData.weather_status.consecutive_failures} 次</Tag>}
          </Space>
          {rainfallData.weather_status?.stale && rainfallData.provider?.configured && <Alert
            className="section-row"
            type="warning"
            showIcon
            message="气象预报可能已过期"
            description={`最后成功拉取 ${rainfallData.weather_status.age_minutes ?? '—'} 分钟前${rainfallData.weather_status.last_error ? `；最近错误：${rainfallData.weather_status.last_error}` : ''}。`}
          />}
          {rainfallData.source === 'open-meteo' && <Alert
            className="section-row"
            type="warning"
            showIcon
            message="Open-Meteo 境外免费源，仅用于联调/演示"
            description="商用需替换为气象部门或授权预报服务；预报成果只作平台内部参考，不对外发布，也不作为调度依据。"
          />}
          {rainfallData.is_demo && <Alert
            className="section-row"
            type="warning"
            showIcon
            message="演示预报数据，不是气象部门预报产品"
            description="仅用于演示“预报雨量 → 水位涨势 → 预报预警”的流程，不能当作真实天气预报或调度依据。"
          />}
          <Row gutter={[16, 16]} className="section-row">
            {[['1h', '1 小时'], ['3h', '3 小时'], ['6h', '6 小时'], ['24h', '24 小时']].map(([key, label]) => (
              <Col xs={12} xl={6} key={key}>
                <Statistic title={`未来 ${label}面雨量`} value={rainfallData.totals?.[key] ?? 0} precision={1} suffix="mm" />
              </Col>
            ))}
          </Row>
          <RainfallChart points={rainfallData.points} />
          <Typography.Paragraph type="secondary" className="boundary-note">{rainfallData.note}</Typography.Paragraph>
        </>
      )}
    </Card>

    <Card
      className="section-row"
      title="产汇流参数"
      extra={<Space wrap>{canOperate && <Button onClick={openParameters}>编辑参数</Button>}{canOperate && <Button type="primary" ghost onClick={() => { setCalibrationResult(null); setCalibrationOpen(true); }}>参数率定</Button>}</Space>}
    >
      {parametersQuery.isError ? <Alert type="error" showIcon message="产汇流参数加载失败" description={parametersQuery.error instanceof Error ? parametersQuery.error.message : '请求失败'} /> : parametersQuery.isLoading ? <Spin tip="正在读取产汇流参数…" /> : !parametersData ? <Empty description="暂无产汇流参数" /> : (
        <>
          <Space wrap className="section-row">
            <Tag color="blue">{parametersData.model === 'scs_cn' ? 'SCS-CN 产流' : '线性径流'}</Tag>
            <Tag color={parametersData.calibrated ? 'success' : 'warning'}>{parametersData.calibrated ? '已率定' : '未率定'}</Tag>
            {parametersData.calibrated_at && <Typography.Text type="secondary">率定于 {formatBusinessTime(parametersData.calibrated_at)}</Typography.Text>}
          </Space>
          <Row gutter={[16, 16]}>
            <Col xs={12} xl={4}><Statistic title="径流系数" value={parametersData.runoff_coeff} precision={2} /></Col>
            {parametersData.model === 'scs_cn' && <Col xs={12} xl={4}><Statistic title="综合 CN" value={parametersData.curve_number} /></Col>}
            {parametersData.model === 'scs_cn' && <Col xs={12} xl={4}><Statistic title="初损率 λ" value={parametersData.initial_abstraction_ratio} precision={2} /></Col>}
            {parametersData.model === 'scs_cn' && <Col xs={12} xl={4}><Statistic title="前期影响雨量 Pa" value={asNumber(forecastData?.assumptions?.pa_mm) ?? '—'} precision={1} suffix="mm" /></Col>}
            <Col xs={12} xl={4}><Statistic title="基流" value={parametersData.baseflow_m3s} precision={2} suffix="m³/s" /></Col>
            <Col xs={12} xl={4}><Statistic title="近 30 天雨量" value={asNumber(forecastData?.assumptions?.pa_rain_30d_mm) ?? '—'} precision={1} suffix="mm" /></Col>
          </Row>
          <Typography.Paragraph type="secondary" className="boundary-note">
            {parametersData.calibration_note || parametersData.note || '参数由历史日水量平衡率定；未率定时只作趋势参考。'}
          </Typography.Paragraph>
        </>
      )}
    </Card>

    <Card className="section-row" title="计算参数">
      <Form form={form} layout="vertical" initialValues={initialParams} onFinish={submit}>
        <Row gutter={[16, 0]}>
          <Col xs={24} sm={12} xl={4}><Form.Item name="hours" label="预见期 (小时)" rules={[{ required: true }]}><Select options={[6, 12, 24, 48, 72].map((hours) => ({ value: hours, label: `${hours} 小时` }))} /></Form.Item></Col>
          <Col xs={24} sm={12} xl={4}><Form.Item name="rain_mm" label="情景面雨量 (mm)" extra={useForecastRain ? '当前使用预报面雨量，此项不参与计算' : '留空时采用近期实测延续'}><InputNumber disabled={useForecastRain} min={0} max={1000} step={1} style={{ width: '100%' }} placeholder="实测延续" /></Form.Item></Col>
          <Col xs={24} sm={12} xl={4}><Form.Item name="runoff_coeff" label="径流系数" rules={[{ required: true }]}><InputNumber min={0} max={1} step={0.05} style={{ width: '100%' }} /></Form.Item></Col>
          <Col xs={24} sm={12} xl={4}><Form.Item name="outflow_m3s" label="出库流量 (m³/s)" extra="留空时按曲线估算"><InputNumber min={0} max={10000} step={0.1} style={{ width: '100%' }} placeholder="按曲线估算" /></Form.Item></Col>
          <Col xs={24} sm={12} xl={4}><Form.Item name="gate_pct" label="闸门开度 (%)" rules={[{ required: true }]}><InputNumber min={0} max={100} step={5} style={{ width: '100%' }} /></Form.Item></Col>
          <Col xs={24} sm={12} xl={4}><Form.Item name="rehearsal_hours" label="预演时长 (小时)" rules={[{ required: true }]}><Select options={[6, 12, 24, 48].map((hours) => ({ value: hours, label: `${hours} 小时` }))} /></Form.Item></Col>
        </Row>
        <Form.Item style={{ marginBottom: 0 }}><Button type="primary" htmlType="submit" loading={forecast.isFetching}>计算情景</Button></Form.Item>
      </Form>
    </Card>

    <Row gutter={[16, 16]} className="section-row">
      <Col xs={24} xl={12}><StructuredDetails title="当前观测" values={forecastData?.configured ? forecastData.current : undefined} /></Col>
      <Col xs={24} xl={12}><StructuredDetails title="模型假设" values={forecastData?.configured ? forecastData.assumptions : undefined} /></Col>
    </Row>
    <div className="section-row"><StructuredDetails title="控制阈值" values={forecastData?.configured ? forecastData.thresholds : undefined} /></div>
    <Card className="section-row" title={`水位过程线 · ${params.hours} 小时`} extra={forecast.isFetching && <Spin size="small" />}>
      {forecast.isError ? <Empty description="水位预报加载失败，请查看上方错误详情" /> : <ForecastChart data={forecastData?.configured ? forecastData.series : undefined} loading={forecast.isLoading} warning={forecastData?.warning} thresholds={forecastData?.thresholds} />}
    </Card>
    <Card className="section-row" title="入库流量反推 · 近 24 小时" extra={<Space wrap><Tag>{inflowData?.storage_model || '未计算'}</Tag><Tag color={inflowData?.outflow_station ? 'blue' : undefined}>出库：{inflowData?.outflow_source || '未计算'}</Tag>{!!inflowData?.summary?.suspect_intervals && <Tag color="warning">剔除 {inflowData.summary.suspect_intervals} 个跳变</Tag>}</Space>}>
      {inflowQuery.isError ? <Alert type="error" showIcon message="入库流量反推失败" description={inflowQuery.error instanceof Error ? inflowQuery.error.message : '请求失败'} /> : inflowQuery.isLoading ? <Spin tip="正在反推入库流量…" /> : !inflowData?.available ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={inflowData?.reason || '暂无可反推的水位序列'} />
      ) : (
        <>
          <Row gutter={[16, 16]} className="section-row">
            <Col xs={12} xl={6}><Statistic title="最新入库" value={inflowData.summary?.latest_inflow_m3s ?? '—'} precision={2} suffix="m³/s" /></Col>
            <Col xs={12} xl={6}><Statistic title="最大入库" value={inflowData.summary?.max_inflow_m3s ?? '—'} precision={2} suffix="m³/s" /></Col>
            <Col xs={12} xl={6}><Statistic title="平均入库" value={inflowData.summary?.mean_inflow_m3s ?? '—'} precision={2} suffix="m³/s" /></Col>
            <Col xs={12} xl={6}><Statistic title="24h 入库水量" value={inflowData.summary?.total_inflow_wan_m3 ?? '—'} precision={1} suffix="万m³" /></Col>
          </Row>
          {inflowData.outflow_compare && (
            <Row gutter={[16, 16]} className="section-row">
              <Col xs={12} xl={8}><Statistic title="实测出库均值" value={inflowData.outflow_compare.measured_mean_m3s} precision={2} suffix="m³/s" /></Col>
              <Col xs={12} xl={8}><Statistic title="曲线推算出库均值" value={inflowData.outflow_compare.curve_mean_m3s} precision={2} suffix="m³/s" /></Col>
              <Col xs={12} xl={8}>
                <Statistic
                  title="实测与曲线差异"
                  value={inflowData.outflow_compare.difference_pct ?? '—'}
                  precision={1}
                  suffix="%"
                  valueStyle={{ color: Math.abs(inflowData.outflow_compare.difference_pct ?? 0) > 30 ? '#cf1322' : undefined }}
                />
              </Col>
            </Row>
          )}
          <InflowChart points={inflowData.points} />
          <Typography.Paragraph type="secondary" className="boundary-note">{inflowData.note}</Typography.Paragraph>
        </>
      )}
    </Card>

    <Card
      className="section-row"
      title="预报误差"
      extra={canOperate && useForecastRain && forecastData?.configured ? <Button loading={runLoading} onClick={() => void recordRun()}>记录本次预报</Button> : undefined}
    >
      {accuracyQuery.isError ? <Alert type="error" showIcon message="预报误差加载失败" description={accuracyQuery.error instanceof Error ? accuracyQuery.error.message : '请求失败'} /> : accuracyQuery.isLoading ? <Spin tip="正在统计预报误差…" /> : !accuracyData?.runs?.length ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={accuracyData?.reason || '还没有可用的预报误差统计'} />
      ) : (
        <>
          {!accuracyData.available && <Alert type="info" showIcon message="暂无可对比的误差" description={accuracyData.reason} />}
          {accuracyData.summary && (
            <Row gutter={[16, 16]} className="section-row">
              <Col xs={12} xl={4}><Statistic title={`合格率（±${accuracyData.summary.threshold_m} m）`} value={(accuracyData.summary.qualified_rate * 100).toFixed(1)} suffix="%" /></Col>
              <Col xs={12} xl={4}><Statistic title="确定性系数 NSE" value={accuracyData.summary.nse ?? '—'} precision={3} /></Col>
              <Col xs={12} xl={4}><Statistic title="平均绝对误差" value={accuracyData.summary.mae_m} precision={3} suffix="m" /></Col>
              <Col xs={12} xl={4}><Statistic title="洪峰水位误差" value={accuracyData.summary.mean_abs_peak_error_m ?? '—'} precision={3} suffix="m" /></Col>
              <Col xs={12} xl={4}><Statistic title="峰现时间误差" value={accuracyData.summary.mean_abs_peak_time_error_h ?? '—'} precision={2} suffix="h" /></Col>
              <Col xs={12} xl={4}><Statistic title="径流深误差" value={accuracyData.summary.mean_abs_runoff_depth_error_mm ?? '—'} precision={2} suffix="mm" /></Col>
            </Row>
          )}
          {accuracyData.available && <Table
            rowKey="hour"
            size="small"
            pagination={false}
            dataSource={accuracyData.by_hour}
            columns={[
              { title: '预见期', dataIndex: 'hour', width: 90, render: (value: number) => `${value} h` },
              { title: '对比样本', dataIndex: 'samples', width: 100 },
              { title: '平均绝对误差', dataIndex: 'mae_m', width: 130, render: (value: number) => `${value} m` },
              { title: '平均偏差', dataIndex: 'bias_m', width: 120, render: (value: number) => `${value} m` },
            ]}
          />}
          <Typography.Paragraph type="secondary" className="boundary-note">{accuracyData.note}超幅为预报洪峰与当前汛限水位之差；汛限调整后需重新对照，且预报成果不是专业洪水预报。</Typography.Paragraph>
          <Collapse items={[{
            key: 'forecast-runs',
            label: `查看预报留痕（${accuracyData.runs.length} 次）`,
            children: <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={accuracyData.runs}
              columns={[
                { title: '预报时间', dataIndex: 'issued_at', render: (value: string) => formatBusinessTime(value) },
                { title: '雨量来源', dataIndex: 'rain_source' },
                { title: '面雨量 (mm)', dataIndex: 'total_rain_mm', render: (value: number) => value.toFixed(1) },
                { title: '状态', dataIndex: 'complete', render: (value: boolean) => <Tag color={value ? 'success' : 'processing'}>{value ? '已完成' : '进行中'}</Tag> },
                { title: '对比点', render: (_value: unknown, row: AccuracyRun) => `${row.matched}/${row.predicted}` },
                { title: 'MAE (m)', dataIndex: 'mae_m', render: (value: number | null) => value ?? '—' },
                { title: 'NSE', dataIndex: 'nse', render: (value: number | null) => value ?? '—' },
                { title: '合格率', dataIndex: 'qualified_rate', render: (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(1)}%` },
                { title: '预报洪峰 (m)', dataIndex: 'predicted_peak_level', render: (value: number | null) => value ?? '—' },
                { title: '超幅 (m)', render: (_value: unknown, row: AccuracyRun) => {
                  const flood = site?.flood_limit_level;
                  if (row.predicted_peak_level == null || flood == null) return '—';
                  const gap = row.predicted_peak_level - flood;
                  return gap >= 0 ? <Tag color="error">超 {gap.toFixed(2)}</Tag> : <Typography.Text type="secondary">未超 {Math.abs(gap).toFixed(2)}</Typography.Text>;
                } },
                { title: '洪峰误差 (m)', dataIndex: 'peak_error_m', render: (value: number | null) => value ?? '—' },
                { title: '峰现误差 (h)', dataIndex: 'peak_time_error_h', render: (value: number | null) => value ?? '—' },
                { title: '径流深误差 (mm)', dataIndex: 'runoff_depth_error_mm', render: (value: number | null) => value ?? '—' },
              ]}
            />,
          }]} />
        </>
      )}
    </Card>

    <Card className="section-row" title={`预报明细 · ${params.hours} 小时`}>
      <Collapse items={[{ key: 'forecast-details', label: '查看逐小时预报数据', children: forecastData?.configured && forecastData.series?.length ? <Table<ForecastPoint> rowKey="hour" size="small" scroll={{ x: 900 }} pagination={{ pageSize: 12 }} columns={forecastColumns} dataSource={forecastData.series} /> : <Empty description={forecastData?.warning || '暂无可展示的预报明细'} /> }]} />
    </Card>
    <Card
      className="section-row"
      title="多方案对比 · 雨量情景"
      extra={<Space wrap><Tag color={scenariosQuery.data?.rain_is_demo ? 'blue' : 'default'}>{scenariosQuery.data?.rain_source || '预报面雨量'}</Tag><Typography.Text type="secondary">基准面雨量 {scenariosQuery.data?.base_rain_mm ?? '—'} mm</Typography.Text></Space>}
    >
      {scenariosQuery.isError ? <Alert type="error" showIcon message="多方案对比加载失败" description={scenariosQuery.error instanceof Error ? scenariosQuery.error.message : '请求失败'} /> : scenariosQuery.isLoading ? <Spin tip="正在测算不同雨量情景…" /> : !scenariosQuery.data?.available ? (
        <Empty description={scenariosQuery.data?.reason || '暂无可对比的预报情景'} />
      ) : (
        <>
          <Table<ScenarioRow>
            rowKey="key"
            size="small"
            pagination={false}
            dataSource={scenariosQuery.data.scenarios}
            columns={[
              { title: '方案', dataIndex: 'label', width: 150 },
              { title: '面雨量 (mm)', dataIndex: 'rain_total_mm', width: 120, render: (value) => value ?? '—' },
              { title: '最高水位 (m)', dataIndex: 'peak_level', width: 130, render: (value) => value ?? '—' },
              { title: '峰现', dataIndex: 'peak_hour', width: 90, render: (value) => value ? `${value} h` : '—' },
              { title: '期末水位 (m)', dataIndex: 'final_level', width: 130, render: (value) => value ?? '—' },
              { title: '触及汛限', dataIndex: 'time_to_flood_limit_h', width: 110, render: (value) => value ? `${value} h` : '未触及' },
              { title: '触及坝顶', dataIndex: 'time_to_crest_h', width: 110, render: (value) => value ? `${value} h` : '未触及' },
              { title: '提示', dataIndex: 'warnings', render: (value: string[] | undefined, row) => row.available ? (value?.length ? value.join('；') : '—') : row.warning || '不可用' },
            ]}
          />
          <Typography.Paragraph type="secondary" className="boundary-note">{scenariosQuery.data.note}</Typography.Paragraph>
        </>
      )}
    </Card>

    <Card
      className="section-row"
      title="预报人工修正"
      extra={<Button onClick={openAdjust} disabled={!latestRun}>修正最近一次预报</Button>}
    >
      {!latestRun ? <Empty description="还没有预报留痕，先运行一次预报" /> : (
        <>
          <Typography.Paragraph type="secondary">
            最近一次预报：{formatBusinessTime(latestRun.issued_at)} · {latestRun.rain_source || '雨量来源未记录'} · {latestRun.total_rain_mm} mm
            {latestRun.adjusted_at ? ` · 已由 ${latestRun.adjusted_by || '未记录'} 于 ${formatBusinessTime(latestRun.adjusted_at)} 修正 ${latestRun.adjustments.length} 个时段` : ' · 未人工修正'}
          </Typography.Paragraph>
          {latestRun.adjust_note ? <Alert type="info" showIcon message={`修正说明：${latestRun.adjust_note}`} /> : null}
          <Alert type="warning" showIcon message="人工修正只改变研判使用的水位过程，原始模型输出保留；修正结果仍不是专业洪水预报，不得作为调度依据。" />
        </>
      )}
    </Card>

    {!!forecastData?.warnings?.length && <Alert className="section-row" type="warning" showIcon message="预报提示" description={<ul style={{ margin: 0, paddingLeft: 20 }}>{forecastData.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}</ul>} />}

    {rehearsal.isError && <Alert className="section-row" type="error" showIcon message="闸门预演加载失败" description={rehearsal.error instanceof Error ? rehearsal.error.message : '请求失败，请稍后重试'} />}
    <Card className="section-row" title="闸门情景预演" extra={rehearsal.isFetching && <Spin size="small" />}>
      {rehearsalData?.configured ? <>
        <Row gutter={[16, 16]}>
          <Col xs={24} xl={12}><StructuredDetails title="预演场景" values={rehearsalData.scenario} /></Col>
          <Col xs={24} xl={12}><StructuredDetails title="预演汇总" values={rehearsalData.summary} /></Col>
        </Row>
        <Collapse className="section-row" items={[{ key: 'rehearsal-details', label: '查看逐小时预演数据', children: <Table<ForecastPoint> rowKey="hour" size="small" scroll={{ x: 600 }} pagination={{ pageSize: 12 }} columns={rehearsalColumns} dataSource={rehearsalData.series || []} /> }]} />
        {!!rehearsalData.warnings?.length && <Alert type="warning" showIcon message="预演提示" description={<ul style={{ margin: 0, paddingLeft: 20 }}>{rehearsalData.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}</ul>} />}
      </> : <Empty description={rehearsalData?.warning || (rehearsal.isLoading ? '正在运行闸门预演…' : '暂无可用预演数据')} />}
    </Card>

    <Card className="section-row" title="反向推演 · 达到目标水位需要多少出库">
      <Form form={reverseForm} name="reverse" layout="inline" initialValues={{ target_level: 185, hours: 12, rain_mm: 0 }} onFinish={runReverse}>
        <Form.Item name="target_level" label="目标水位 (m)" rules={[{ required: true }]}><InputNumber min={0} max={1000} step={0.1} /></Form.Item>
        <Form.Item name="hours" label="时长 (小时)" rules={[{ required: true }]}><InputNumber min={1} max={72} /></Form.Item>
        <Form.Item name="rain_mm" label="期间雨量 (mm)"><InputNumber min={0} max={1000} /></Form.Item>
        <Form.Item><Button type="primary" htmlType="submit" loading={reverseLoading}>计算</Button></Form.Item>
      </Form>
      {reverseResult && (reverseResult.available ? (
        <Row gutter={[16, 16]} className="section-row">
          <Col xs={12} xl={6}><Statistic title="平均出库" value={reverseResult.average_outflow_m3s ?? '—'} precision={2} suffix="m³/s" /></Col>
          <Col xs={12} xl={6}><Statistic title="需下泄水量" value={reverseResult.required_outflow_wan_m3 ?? '—'} precision={1} suffix="万m³" /></Col>
          <Col xs={12} xl={6}><Statistic title="降雨入库" value={reverseResult.inflow_volume_wan_m3 ?? '—'} precision={1} suffix="万m³" /></Col>
          <Col xs={12} xl={6}><Statistic title="库容变化" value={reverseResult.storage_change_wan_m3 ?? '—'} precision={1} suffix="万m³" /></Col>
          <Col span={24}><Typography.Paragraph type="secondary" className="boundary-note">{reverseResult.note}</Typography.Paragraph></Col>
        </Row>
      ) : <Alert className="section-row" type="warning" showIcon message="无法完成反向推演" description={reverseResult.reason} />)}
    </Card>

    <Card
      className="section-row"
      title="历史相似过程"
      extra={<Space><InputNumber min={0} max={1000} step={5} value={analogRain} onChange={(value) => setAnalogRain(Number(value) || 0)} addonAfter="mm" /><Button loading={analogLoading} onClick={() => void runAnalog()}>匹配历史</Button></Space>}
    >
      {analogResult ? analogResult.available ? (
        <Table
          rowKey="start"
          size="small"
          pagination={false}
          dataSource={analogResult.analogs || []}
          columns={[
            { title: '历史窗口', render: (_value: unknown, row: AnalogRow) => `${formatBusinessTime(row.start)} 起 ${analogResult.hours} 小时` },
            { title: '累计雨量', dataIndex: 'total_rain_mm', render: (value: number) => `${value} mm` },
            { title: '水位变化', dataIndex: 'change_m', render: (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(2)} m` },
            { title: '起止水位', render: (_value: unknown, row: AnalogRow) => `${row.start_level.toFixed(2)} → ${row.end_level.toFixed(2)} m` },
          ]}
        />
      ) : <Empty description={analogResult.reason || '没有找到相似历史窗口'} /> : <Typography.Text type="secondary">输入目标累计雨量，按当前预见期匹配历史降雨—水位窗口；只作参考，不是预报。</Typography.Text>}
      {analogResult?.note && <Typography.Paragraph type="secondary" className="boundary-note">{analogResult.note}</Typography.Paragraph>}
    </Card>

    <Modal
      title="录入库容曲线"
      open={capacityOpen}
      onCancel={() => setCapacityOpen(false)}
      onOk={() => void saveCapacity()}
      confirmLoading={capacitySaving}
      okText="保存"
      cancelText="取消"
      width={560}
    >
      <Alert type="info" showIcon message="每行“水位,库容(万m³)”，水位严格递增；可导入 CSV，保存后用于蓄水量、纳雨能力和水位预估。" />
      <Space className="section-row">
        <Button size="small" onClick={() => capacityFileRef.current?.click()}>选择 CSV 文件</Button>
        <Typography.Text type="secondary">两列：水位,库容(万m³)</Typography.Text>
        <input ref={capacityFileRef} type="file" accept=".csv,text/csv" onChange={(event) => void handleCapacityFile(event)} style={{ display: 'none' }} />
      </Space>
      <Input.TextArea
        rows={12}
        value={capacityText}
        onChange={(event) => setCapacityText(event.target.value)}
        style={{ marginTop: 12, fontFamily: 'monospace' }}
        placeholder={'175,0\n180,300\n185,1200\n188,1500'}
      />
      <Space className="section-row" wrap>
        <Button loading={capacityCalibrating} onClick={() => void runCapacityCalibration(false)}>按实测点复核</Button>
        {capacityCalibrationResult?.available && <Button type="primary" loading={capacityCalibrating} onClick={() => void runCapacityCalibration(true)}>应用复核结果</Button>}
      </Space>
      {capacityCalibrationResult && (capacityCalibrationResult.available ? (
        <Alert
          className="section-row"
          type="info"
          showIcon
          message={`最高共用水位蓄量差 ${capacityCalibrationResult.top_difference_wan_m3 ?? '—'} 万m³，估算淤积 ${capacityCalibrationResult.siltation_wan_m3 ?? '—'} 万m³`}
          description="复核会把当前编辑区点位保存为已率定曲线；淤积量为最高共用水位处蓄量差的近似，不是断面法测量成果。"
        />
      ) : <Alert className="section-row" type="warning" showIcon message={capacityCalibrationResult.reason || '复核失败'} />)}
    </Modal>

    <Modal
      title="编辑泄流曲线"
      open={dischargeOpen}
      onCancel={() => setDischargeOpen(false)}
      onOk={() => dischargeForm.submit()}
      okText="保存"
      cancelText="取消"
    >
      <Form form={dischargeForm} layout="vertical" onFinish={saveDischarge}>
        <Row gutter={12}>
          <Col span={12}><Form.Item name="h0" label="起算水位 h0 (m)" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="calibrated" label="已率定" valuePropName="checked"><Switch /></Form.Item></Col>
          <Col span={12}><Form.Item name="a" label="系数 a" rules={[{ required: true }]}><InputNumber min={0.0001} step={0.1} style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="b" label="指数 b" rules={[{ required: true }]}><InputNumber min={0.1} max={5} step={0.1} style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="min_level" label="适用下限 (m)"><InputNumber style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="max_level" label="适用上限 (m)"><InputNumber style={{ width: '100%' }} /></Form.Item></Col>
        </Row>
        <Form.Item name="note" label="说明"><Input.TextArea rows={2} /></Form.Item>
      </Form>
      <Typography.Paragraph strong style={{ marginTop: 8 }}>实测率定（水位,流量）</Typography.Paragraph>
      <Typography.Paragraph type="secondary" className="boundary-note">每行“水位,流量(m³/s)”，至少 4 行且不少于 3 个不同水位；率定按幂函数拟合，h0 在最低实测水位以下搜索。</Typography.Paragraph>
      <Input.TextArea
        rows={5}
        value={dischargeCalibrationText}
        onChange={(event) => setDischargeCalibrationText(event.target.value)}
        style={{ fontFamily: 'monospace' }}
        placeholder={'184.2,2.5\n184.6,4.1\n185.0,6.8\n185.4,10.2'}
      />
      <Space className="section-row" wrap>
        <Button loading={dischargeCalibrating} onClick={() => void runDischargeCalibration(false)}>试算率定</Button>
        {dischargeCalibrationResult?.available && <Button type="primary" loading={dischargeCalibrating} onClick={() => void runDischargeCalibration(true)}>应用率定结果</Button>}
      </Space>
      {dischargeCalibrationResult && (dischargeCalibrationResult.available ? (
        <Alert
          className="section-row"
          type="info"
          showIcon
          message={`h0=${dischargeCalibrationResult.h0} m，a=${dischargeCalibrationResult.a}，b=${dischargeCalibrationResult.b}，R²=${dischargeCalibrationResult.r2}`}
          description={`样本 ${dischargeCalibrationResult.samples} 个，RMSE ${dischargeCalibrationResult.rmse_m3s} m³/s。率定结果仍受涨落、闸门组合与测流误差影响。`}
        />
      ) : <Alert className="section-row" type="warning" showIcon message={dischargeCalibrationResult.reason || '率定失败'} />)}
    </Modal>

    <Modal
      title="编辑产汇流参数"
      open={parameterOpen}
      onCancel={() => setParameterOpen(false)}
      onOk={() => parameterForm.submit()}
      confirmLoading={parameterSaving}
      okText="保存"
      cancelText="取消"
      width={640}
    >
      <Form form={parameterForm} layout="vertical" onFinish={saveParameters}>
        <Row gutter={12}>
          <Col span={12}><Form.Item name="model" label="产流模型"><Select options={[{ value: 'scs_cn', label: 'SCS-CN（含前期影响雨量）' }, { value: 'linear', label: '线性径流系数' }]} /></Form.Item></Col>
          <Col span={12}><Form.Item name="runoff_coeff" label="径流系数（线性模型）"><InputNumber min={0} max={1} step={0.05} style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="curve_number" label="综合 CN（SCS）"><InputNumber min={30} max={98} style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="initial_abstraction_ratio" label="初损率 λ（SCS）"><InputNumber min={0} max={0.5} step={0.05} style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="pa_max_mm" label="Pa 上限 (mm)"><InputNumber min={5} max={300} style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="pa_decay_k" label="Pa 消退系数 K"><InputNumber min={0.3} max={1} step={0.01} style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="baseflow_m3s" label="基流 (m³/s)"><InputNumber min={0} max={100} step={0.1} style={{ width: '100%' }} /></Form.Item></Col>
          <Col span={12}><Form.Item name="note" label="说明"><Input /></Form.Item></Col>
        </Row>
        <Alert type="warning" showIcon message="手工修改会把参数标记为未率定；保存后可用“参数率定”重新拟合。" />
      </Form>
    </Modal>

    <Modal
      title="产汇流参数率定"
      open={calibrationOpen}
      onCancel={() => setCalibrationOpen(false)}
      footer={[
        <Button key="run" loading={calibrationLoading} onClick={() => void runParameterCalibration(false)}>开始率定</Button>,
        <Button key="apply" type="primary" disabled={!calibrationResult?.available} loading={calibrationLoading} onClick={() => void runParameterCalibration(true)}>应用候选参数</Button>,
      ]}
      width={640}
    >
      <Alert type="info" showIcon message="用历史日水量平衡反推的径流深率定参数；反推误差会传入参数，样本少时只作参考。" />
      <Space className="section-row" wrap>
        <Typography.Text>率定天数</Typography.Text>
        <InputNumber min={14} max={365} value={calibrationDays} onChange={(value) => setCalibrationDays(Number(value) || 90)} addonAfter="天" />
      </Space>
      {calibrationResult ? (calibrationResult.available ? (
        <>
          <Descriptions className="section-row" size="small" column={2} bordered items={[
            { key: 'samples', label: '有效降雨日', children: `${calibrationResult.samples} 天` },
            { key: 'rain', label: '累计雨量', children: `${calibrationResult.rain_total_mm} mm` },
            { key: 'observed', label: '实测径流深', children: `${calibrationResult.observed_runoff_mm} mm` },
            { key: 'predicted', label: '率定径流深', children: `${calibrationResult.predicted_runoff_mm} mm` },
            { key: 'rmse', label: 'RMSE', children: `${calibrationResult.metrics?.rmse_mm} mm` },
            { key: 'mae', label: 'MAE', children: `${calibrationResult.metrics?.mae_mm} mm` },
            { key: 'nse', label: 'NSE', children: calibrationResult.metrics?.nse ?? '—' },
            { key: 'r2', label: 'R²', children: calibrationResult.metrics?.r2 ?? '—' },
          ]} />
          <Space wrap>
            {Object.entries(calibrationResult.candidate || {}).map(([key, value]) => <Tag key={key}>{key}={String(value)}</Tag>)}
          </Space>
          {((calibrationResult.metrics?.nse ?? 0) < 0 || (calibrationResult.metrics?.r2 ?? 0) < 0.3) && (
            <Alert className="section-row" type="warning" showIcon message="拟合效果差，不建议直接应用" description="NSE 为负或 R² 偏低，说明历史日水量平衡样本与模型不匹配；应补充场次洪水资料、核对库容与出库曲线后再率定。" />
          )}
          <Typography.Paragraph type="secondary" className="boundary-note">{calibrationResult.note}</Typography.Paragraph>
        </>
      ) : <Alert className="section-row" type="warning" showIcon message="暂不能率定" description={calibrationResult.reason} />) : <Empty description="选择率定天数后点击“开始率定”" />}
    </Modal>
      <Modal title={`人工修正 · 预报 #${latestRun?.id || ''}`} open={adjustOpen} onCancel={() => setAdjustOpen(false)} onOk={() => void saveAdjust()} okText="保存修正" cancelText="取消" confirmLoading={adjustSaving} width={720} destroyOnClose>
        <Alert type="info" showIcon className="section-row" message="只改需要调整的时段；单个时段修正幅度不得超过 3 m，保存后会记录修正人和时间。" />
        <Table
          rowKey="hour"
          size="small"
          pagination={false}
          scroll={{ y: 360 }}
          dataSource={adjustRows}
          columns={[
            { title: '小时', dataIndex: 'hour', width: 70, render: (value) => `${value} h` },
            { title: '时间', dataIndex: 'ts', width: 150, render: (value) => formatBusinessTime(value) },
            { title: '模型水位 (m)', dataIndex: 'model', width: 120, render: (value) => value.toFixed(3) },
            { title: '修正水位 (m)', width: 160, render: (_value, row, index) => <InputNumber size="small" step={0.01} value={row.level} onChange={(value) => { if (value == null) return; setAdjustRows((rows) => rows.map((item, itemIndex) => itemIndex === index ? { ...item, level: Number(value) } : item)); }} /> },
            { title: '偏差 (m)', width: 100, render: (_value, row) => { const delta = row.level - row.model; return <Tag color={Math.abs(delta) > 3 ? 'error' : Math.abs(delta) > 0.0005 ? 'warning' : 'default'}>{delta >= 0 ? '+' : ''}{delta.toFixed(3)}</Tag>; } },
          ]}
        />
        <Form.Item label="修正说明" style={{ marginTop: 12 }}><Input.TextArea rows={2} value={adjustNote} onChange={(event) => setAdjustNote(event.target.value)} placeholder="例如：上游实际来水偏小、闸门实际操作与设计不符" maxLength={500} /></Form.Item>
      </Modal>
  </div>;
}

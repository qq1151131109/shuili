import React from 'react';
import ReactECharts from 'echarts-for-react';
import { Alert, Button, Card, Col, Drawer, Empty, Row, Segmented, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DownloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, download, exportCsv } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import { useAuth } from '../../auth/AuthProvider';
import type { RawMeasurement, Station, TimeSeries } from '../../types/api';
import { RainfallGrid, type RainfallBbox, type RainfallGridPoint, type RainfallGridStation } from './RainfallGrid';
import { grade24h } from './rainfall-grade';
import { enumLabel, formatBusinessTime, formatValue } from '../../utils/display';
import { StationComparison } from './StationComparison';
import { ManualObservationModal } from './ManualObservationModal';
import { SafetyAnalysis } from './SafetyAnalysis';
import { businessTimestamp, monitoringStations, monitoringWindow, stationSummary } from './comparison';

const RANGES = [{ value: 6, label: '最近 6 小时' }, { value: 24, label: '最近 24 小时' }, { value: 72, label: '最近 3 天' }, { value: 168, label: '最近 7 天' }];

function rangeLabel(hours: number): string {
  if (hours < 24) return `最近 ${hours} 小时`;
  return hours === 24 ? '最近 24 小时' : `最近 ${hours / 24} 天`;
}

const QUALITY_LABELS: Record<string, string> = { ok: '正常', suspect: '可疑', bad: '已剔除' };

type QualityIssue = { measurement_id: number; station_id: number; ts: string; value: number; quality: string; note: string; reasons?: string[] };
type QualityScanResult = { issues: QualityIssue[]; scanned: number; applied?: number };
type QualityTaskResult = { task_id: number; created: boolean; counts: Record<string, number> };
type ArealRain = {
  available: boolean;
  hours: number;
  mean_mm: number | null;
  method: string;
  method_label?: string;
  reason?: string | null;
  note: string;
  fallback_reason?: string | null;
  window_empty?: boolean;
  window_totals?: Record<string, number | null>;
  bbox?: RainfallBbox | null;
  grid?: RainfallGridPoint[];
  stations: RainfallGridStation[];
};
type CompletenessRow = { station_id: number; name: string; metric: string; unit: string; interval_minutes: number; expected: number; actual: number; missing: number; rate: number; status: string; latest_value: number | null; latest_ts: string | null; last_seen_at: string | null };
type CompletenessResult = { site_id: number; hours: number; average_rate: number | null; stations: CompletenessRow[]; note: string };
type StorageStatus = {
  available: boolean;
  current_level: number | null;
  current_level_ts: string | null;
  current_level_station: string | null;
  flood_limit_level: number | null;
  total_capacity_wan_m3: number | null;
  curve_available: boolean;
  curve_calibrated: boolean | null;
  current_storage_wan_m3: number | null;
  flood_storage_wan_m3: number | null;
  remaining_storage_wan_m3: number | null;
  fill_ratio_pct: number | null;
  fill_ratio_reference: string | null;
  over_flood_limit_m: number | null;
  level_24h_ago: number | null;
  level_24h_ago_ts: string | null;
  level_change_24h_m: number | null;
  storage_change_24h_wan_m3: number | null;
  outflow_m3s: number | null;
  outflow_source: string | null;
  outflow_source_label: string | null;
  outflow_ts: string | null;
  reason: string | null;
  warning: string | null;
  note: string;
};

export function MonitoringPage({ kind }: { kind: 'rain' | 'safety' }) {
  const { stations, siteId, site } = useSite();
  const { user } = useAuth();
  const navigate = useNavigate();
  const canReview = user?.role === 'admin' || user?.role === 'manager';
  // 扫描是 POST 且只对管理角色开放；查看员进来不能每次都被 403，待复核数改用只读接口。
  const canScanQuality = canReview || user?.role === 'inspector';
  const candidates = monitoringStations(stations, siteId, kind);
  const [searchParams, setSearchParams] = useSearchParams();
  const stationId = Number(searchParams.get('station_id'));
  const requestedHours = Number(searchParams.get('hours'));
  const hours = RANGES.some((range) => range.value === requestedHours) ? requestedHours : 24;
  const view = searchParams.get('view') === 'all' ? 'all' : searchParams.get('view') === 'detail' || candidates.some((station) => station.id === stationId) ? 'detail' : 'all';
  const [clock, setClock] = React.useState(() => Date.now());
  React.useEffect(() => {
    const refresh = () => setClock(Date.now());
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, []);
  const observationWindow = monitoringWindow(hours, clock);
  function setView(value: string) { setSearchParams((previous) => { const next = new URLSearchParams(previous); next.set('view', value); return next; }); }
  function setStationId(value: number) {
    setSearchParams((previous) => { const next = new URLSearchParams(previous); next.set('station_id', String(value)); next.set('view', 'detail'); return next; });
  }
  function setHours(value: number) {
    setSearchParams((previous) => { const next = new URLSearchParams(previous); next.set('hours', String(value)); return next; });
  }
  const [rawOpen, setRawOpen] = React.useState(false);
  const [manualOpen, setManualOpen] = React.useState(false);
  // 人工观测由技术员/巡查员现场实测录入，查看员只能看。
  const canObserve = user?.role === 'admin' || user?.role === 'manager' || user?.role === 'inspector';
  const [rainMethod, setRainMethod] = React.useState<'arithmetic' | 'thiessen'>('arithmetic');
  const [sortByRisk, setSortByRisk] = React.useState(false);
  const [exporting, setExporting] = React.useState(false);
  const [qualityTaskLoading, setQualityTaskLoading] = React.useState(false);
  const queryClient = useQueryClient();
  const selected = candidates.find((item) => item.id === stationId) || candidates[0];
  const safetyCoverage = kind === 'safety' ? [
    { label: '渗流压力', metric: 'pore_pressure' },
    { label: '变形', metric: 'displacement' },
    { label: '渗流量（量水堰）', metric: 'seepage' },
    { label: '环境量（气温/库水温）', metric: 'temperature' },
  ].map((item) => ({ ...item, count: candidates.filter((station) => station.metric === item.metric).length })) : [];
  const rainCoverage = kind === 'rain' ? [
    { label: '水位', metrics: ['water_level', 'water_level_up', 'water_level_down'] },
    { label: '雨量', metrics: ['rainfall'] },
    { label: '流量（在线测流）', metrics: ['flow', 'outflow_total'] },
    { label: '闸门开度', metrics: ['gate'] },
    { label: '墒情', metrics: ['soil_moisture'] },
    { label: '蒸发', metrics: ['evaporation'] },
    { label: '地下水', metrics: ['groundwater'] },
  ].map((item) => ({ ...item, count: stations.filter((station) => station.site_id === siteId && item.metrics.includes(station.metric)).length })) : [];
  const series = useQuery({
    queryKey: ['series', siteId, selected?.id, selected?.metric, hours, observationWindow.end],
    enabled: Boolean(siteId && selected && view === 'detail'),
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ station_id: String(selected!.id), metric: selected!.metric, start: observationWindow.start, end: observationWindow.end, limit: '2000' });
      return api<TimeSeries>(`/api/dashboard/timeseries?${params}`, { signal });
    },
  });
  const points = series.data?.station_id === selected?.id && Array.isArray(series.data?.points) ? series.data.points.filter((point) => Number.isFinite(point.value)) : [];
  const quality = useQuery({ queryKey: ['monitoring-quality', siteId], enabled: Boolean(siteId), queryFn: ({ signal }) => api<QualityIssue[]>(`/api/quality/issues?site_id=${siteId}&limit=1000`, { signal }) });
  const qualityScan = useQuery({
    queryKey: ['monitoring-quality-scan', siteId],
    enabled: Boolean(siteId) && canScanQuality,
    queryFn: () => api<QualityScanResult>(`/api/quality/scan?site_id=${siteId}&hours=24`, { method: 'POST' }),
  });
  const raw = useQuery({
    queryKey: ['monitoring-raw', siteId, selected?.id, rawOpen],
    enabled: Boolean(rawOpen && siteId && selected),
    queryFn: () => api<RawMeasurement[]>(`/api/measurements/raw?site_id=${siteId}&station_id=${selected!.id}&limit=200`),
  });
  const areal = useQuery({
    queryKey: ['areal-rainfall', siteId, hours, rainMethod],
    enabled: Boolean(kind === 'rain' && siteId),
    queryFn: () => api<ArealRain>(`/api/dashboard/areal-rainfall?site_id=${siteId}&hours=${hours}&method=${rainMethod}`),
  });
  const completeness = useQuery({
    queryKey: ['monitoring-completeness', siteId, hours],
    enabled: Boolean(siteId),
    queryFn: () => api<CompletenessResult>(`/api/monitoring/completeness?site_id=${siteId}&hours=${hours}`),
  });
  const storage = useQuery({
    queryKey: ['dashboard-storage', siteId],
    enabled: Boolean(kind === 'rain' && siteId),
    queryFn: ({ signal }) => api<StorageStatus>(`/api/dashboard/storage?site_id=${siteId}`, { signal }),
  });
  const rain24hGrade = grade24h(areal.data?.window_totals?.['24h']);
  const abnormal = (quality.data || []).filter((item) => item.station_id === selected?.id && dayjs(item.ts).valueOf() >= dayjs().subtract(hours, 'hour').valueOf());
  const sourceLabels: Record<string, string> = { video: '视频水位', 'demo-refresh': '演示遥测', 'demo-heartbeat': '演示遥测', 'demo-full': '演示补数', seed: '演示遥测', sl651: 'SL651', 'sl651-tcp': 'SL651（TCP）', manual: '人工', api: '接口' };
  const sources = Array.from(new Set(points.map((point) => point.source).filter((value): value is string => Boolean(value))));
  const chartRef = React.useRef<ReactECharts>(null);
  const containerRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver(() => chartRef.current?.getEchartsInstance().resize());
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [selected?.id, points.length]);
  const expectedIntervalMinutes = selected?.expected_interval_minutes || 60;
  const expectedIntervalMs = expectedIntervalMinutes * 60000;
  const lastPoint = points.at(-1);
  const summary = selected ? stationSummary(series.data, selected) : null;
  const latestJump = summary?.possibleJump ?? false;
  const latestPoint = lastPoint;
  const trustedPoints = points;
  const values = trustedPoints.map((point) => point.value);
  const staleMinutes = summary?.ageMinutes ?? null;
  const stale = summary?.stale ?? false;
  const unit = series.data?.unit || selected?.unit || '';
  const decimals = selected?.decimals ?? (unit === 'mm' ? 1 : 2);
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 1;
  const span = Math.max(max - min, Math.pow(10, -decimals));
  const padding = Math.max(span * 0.12, Math.pow(10, -decimals));
  const chartData: [number, number | null][] = [];
  let gaps = 0;
  trustedPoints.forEach((point, index) => {
    const time = businessTimestamp(point.ts);
    const previous = index > 0 ? businessTimestamp(trustedPoints[index - 1].ts) : null;
    if (previous !== null && time - previous > expectedIntervalMs * 1.5) { chartData.push([previous + expectedIntervalMs, null]); gaps++; }
    chartData.push([time, point.value]);
  });
  const isRainfall = selected?.metric === 'rainfall';
  const flood = site?.flood_limit_level ?? null;
  const showFloodLine = flood !== null && Boolean(selected && ['water_level', 'water_level_up'].includes(selected.metric));
  // 汛限可能远在过程线之外：不为了画线强行拉伸纵轴，否则水位变化会被压平，改为显式说明。
  const floodOutOfRange = showFloodLine && values.length > 0 && (flood! > max + padding || flood! < min - padding);
  const measuredCount = points.length;
  const firstValue = measuredCount ? points[0].value : undefined;
  const levelDelta = !isRainfall && measuredCount >= 2 ? (lastPoint?.value ?? 0) - (firstValue ?? 0) : null;
  const levelRate = levelDelta !== null && hours > 0 ? levelDelta / hours : null;
  const option = {
    animation: false,
    tooltip: { trigger: 'axis', valueFormatter: (value: unknown) => formatValue(value, decimals, unit) },
    grid: { left: 8, right: 12, top: 28, bottom: 28, containLabel: true },
    xAxis: { type: 'time', boundaryGap: false, axisLabel: { hideOverlap: true, formatter: (value: number) => formatBusinessTime(new Date(value).toISOString()).slice(hours <= 24 ? 11 : 5) } },
    yAxis: { type: 'value', name: unit || undefined, min: isRainfall ? 0 : values.length ? min - padding : undefined, max: values.length ? max + padding : undefined, axisLabel: { formatter: (value: number) => value.toFixed(decimals) } },
    series: [{
      type: isRainfall ? 'bar' : 'line', smooth: false, showSymbol: trustedPoints.length < 80, data: chartData, connectNulls: false, areaStyle: { opacity: .12 }, lineStyle: { width: 2, color: '#0f6b87' }, itemStyle: { color: '#0f6b87' },
      ...(showFloodLine ? { markLine: { silent: true, symbol: 'none', label: { formatter: `汛限 ${flood!.toFixed(2)}`, position: 'insideEndTop' }, lineStyle: { color: '#d98b1f', type: 'dashed' }, data: [{ yAxis: flood! }] } } : {}),
    }],
  };
  const description = kind === 'rain' ? '全站水位、流量与雨量同屏对比，异常可追溯至单站分析' : '渗流、变形与环境量同屏对比，未接入项目不填充模拟值';
  // 单站统计按指标给出真正关心的量：水位看涨落与涨落率，雨量看时段累计。
  const detailStats: Array<{ label: string; value: string; suffix?: string }> = isRainfall
    ? [
        { label: '时段累计', value: formatValue(series.data?.window_total, 1), suffix: series.data?.window_total != null ? 'mm' : undefined },
        { label: '最新时段值', value: formatValue(latestPoint?.value, decimals), suffix: latestPoint ? unit : undefined },
        { label: '时段最小', value: formatValue(values.length ? min : undefined, decimals), suffix: values.length ? unit : undefined },
        { label: '时段最大', value: formatValue(values.length ? max : undefined, decimals), suffix: values.length ? unit : undefined },
        { label: '有效样本', value: String(values.length), suffix: '条' },
      ]
    : [
        { label: '最新值', value: formatValue(latestPoint?.value, decimals), suffix: latestPoint ? unit : undefined },
        { label: `涨落量（${rangeLabel(hours)}）`, value: levelDelta === null ? '暂无数据' : `${levelDelta >= 0 ? '+' : ''}${formatValue(levelDelta, decimals)}`, suffix: levelDelta === null ? undefined : unit },
        { label: '涨落率', value: levelRate === null ? '暂无数据' : `${levelRate >= 0 ? '+' : ''}${formatValue(levelRate, Math.max(decimals, 3))}`, suffix: levelRate === null ? undefined : `${unit}/h` },
        { label: '时段最小', value: formatValue(values.length ? min : undefined, decimals), suffix: values.length ? unit : undefined },
        { label: '时段最大', value: formatValue(values.length ? max : undefined, decimals), suffix: values.length ? unit : undefined },
        { label: '有效样本', value: String(values.length), suffix: '条' },
      ];
  const qualityIssues = qualityScan.data?.issues || [];
  const siteStations = stations.filter((station) => station.site_id === siteId);
  const offlineCount = siteStations.filter((station) => station.status !== 'online').length;
  const qualityCounts = {
    threshold: qualityIssues.filter((issue) => (issue.reasons || []).some((reason) => reason.includes('量程'))).length,
    jump: qualityIssues.filter((issue) => (issue.reasons || []).some((reason) => reason.includes('突跳'))).length,
    flat: qualityIssues.filter((issue) => (issue.reasons || []).some((reason) => reason.includes('不变'))).length,
    offline: offlineCount,
  };
  // 首屏结论条：只用已取到的真实响应拼句，缺哪段就如实写缺，不补零也不猜。
  const waterGap = storage.data?.over_flood_limit_m;
  const areal24h = areal.data?.window_totals?.['24h'];
  const conclusionItems: Array<{ text: React.ReactNode; tone?: 'danger' | 'warn' }> = [];
  if (kind === 'rain') {
    if (storage.data?.current_level == null) {
      conclusionItems.push({ text: <>当前水位 <b>暂无有效观测</b></> });
    } else if (waterGap != null && waterGap >= 0) {
      conclusionItems.push({ text: <>当前水位 <b>{formatValue(storage.data.current_level, 2, 'm')}</b>，已超汛限 <b>{formatValue(waterGap, 2, 'm')}</b></>, tone: 'danger' });
    } else if (waterGap != null) {
      conclusionItems.push({ text: <>当前水位 <b>{formatValue(storage.data.current_level, 2, 'm')}</b>，距汛限 <b>{formatValue(Math.abs(waterGap), 2, 'm')}</b></> });
    } else {
      conclusionItems.push({ text: <>当前水位 <b>{formatValue(storage.data.current_level, 2, 'm')}</b>，汛限未登记</> });
    }
    conclusionItems.push(areal24h != null
      ? { text: <>近 24 小时面雨量 <b>{formatValue(areal24h, 1, 'mm')}</b>{rain24hGrade ? `（${rain24hGrade.label}）` : ''}</> }
      : { text: <>近 24 小时面雨量 <b>暂无有效观测</b></> });
  }
  conclusionItems.push({ text: <>本页测站 <b>{candidates.length}</b> 个，离线 <b>{candidates.filter((station) => station.status !== 'online').length}</b> 个</>, tone: candidates.some((station) => station.status !== 'online') ? 'warn' : undefined });
  // 最新观测时间放在首屏：只看“截至当前时间”会把断报 10 小时的库显示成最新。
  const observationTimes = (completeness.data?.stations || [])
    .map((row) => row.latest_ts || row.last_seen_at)
    .filter((value): value is string => Boolean(value));
  const latestObservationAt = observationTimes.length ? observationTimes.reduce((a, b) => (businessTimestamp(a) >= businessTimestamp(b) ? a : b)) : null;
  const latestObservationAgeMin = latestObservationAt ? Math.max(0, Math.round((Date.now() - businessTimestamp(latestObservationAt)) / 60000)) : null;
  const observationStale = latestObservationAgeMin !== null && latestObservationAgeMin > 120;
  // 管理角色用扫描结果（含规则命中但尚未标记的），查看员退回只读的已标记异常数。
  const pendingCount = qualityScan.data?.issues.length ?? (quality.data ? quality.data.length : null);
  const pendingLabel = pendingCount !== null ? `${pendingCount} 条` : quality.isError ? '读取失败' : '读取中';
  conclusionItems.push({ text: <>近 24 小时待复核 <b>{pendingLabel}</b></>, tone: pendingCount ? 'warn' : undefined });
  async function exportWindow() {
    if (!siteId) return;
    // 单站分析下只导这一个站，口径与页面统计一致；全站视图才导整库。
    const scoped = view === 'detail' && selected ? selected.id : null;
    setExporting(true);
    try {
      const query = `/api/monitoring/export?site_id=${siteId}&hours=${hours}${scoped ? `&station_id=${scoped}` : ''}`;
      const suffix = rangeLabel(hours);
      await download(query, scoped ? `水情监测-${selected?.name || '本站'}-${suffix}.csv` : `水情监测-全库-${suffix}.csv`);
      message.success(scoped ? `已导出${selected?.name || '本站'}时段观测（含质量标记）` : '已导出全库时段观测（含质量标记）');
    } catch (error) {
      message.error(error instanceof Error ? error.message : '导出失败');
    } finally {
      setExporting(false);
    }
  }
  function exportCompleteness() {
    const rows = completeness.data?.stations || [];
    if (!rows.length) return;
    exportCsv(
      `到报率-${rangeLabel(hours)}.csv`,
      ['测站', '指标', '采样间隔(分钟)', '应有', '实际', '缺报', '完整率', '最新值', '单位', '最后到报'],
      rows.map((row) => [row.name, enumLabel(row.metric), row.interval_minutes, row.expected, row.actual, row.missing, `${(row.rate * 100).toFixed(1)}%`, row.latest_value, row.unit, row.last_seen_at]),
    );
  }
  async function createQualityTask() {
    if (!siteId) return;
    setQualityTaskLoading(true);
    try {
      const result = await api<QualityTaskResult>(`/api/quality/inspection-task?site_id=${siteId}&hours=24`, { method: 'POST' });
      message.success(result.created ? `已生成数据质量巡检任务 #${result.task_id}` : `本小时已有数据质量巡检任务 #${result.task_id}`);
      await queryClient.invalidateQueries({ queryKey: ['inspection-tasks', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '生成数据巡检任务失败');
    } finally {
      setQualityTaskLoading(false);
    }
  }

  async function markQuality(measurementId: number, nextQuality: string) {
    try {
      await api(`/api/measurements/${measurementId}/quality`, { method: 'PATCH', body: JSON.stringify({ quality: nextQuality, note: nextQuality === 'bad' ? '人工复核后剔除' : nextQuality === 'suspect' ? '人工复核标记可疑' : '人工复核恢复正常' }) });
      message.success('质量标记已更新');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['monitoring-quality', siteId] }),
        queryClient.invalidateQueries({ queryKey: ['series', siteId] }),
        queryClient.invalidateQueries({ queryKey: ['monitoring-quality-scan', siteId] }),
      ]);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '标记失败');
    }
  }

  async function applyScan() {
    if (!siteId) return;
    try {
      const result = await api<QualityScanResult>(`/api/quality/scan?site_id=${siteId}&hours=168&apply=true`, { method: 'POST' });
      message.success(`已扫描近 7 天，标记 ${result.applied ?? 0} 条可疑数据`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['monitoring-quality', siteId] }),
        queryClient.invalidateQueries({ queryKey: ['series', siteId] }),
        queryClient.invalidateQueries({ queryKey: ['monitoring-quality-scan', siteId] }),
      ]);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '扫描标记失败');
    }
  }
  return <div className="page-wrap"><PageHeader title={kind === 'rain' ? '水情监测' : '安全监测'} description={description} extra={<Space wrap>{view === 'detail' && <Select aria-label="选择监测测站" value={selected?.id} onChange={setStationId} options={candidates.map((item: Station) => ({ value: item.id, label: item.name }))} placeholder="选择测站" style={{ minWidth: 180 }} />}<Select aria-label="监测时间范围" value={hours} onChange={setHours} options={RANGES} style={{ minWidth: 140 }} />{view === 'detail' && <Button onClick={() => setRawOpen(true)} disabled={!selected}>原始报文</Button>}{canObserve && <Button onClick={() => setManualOpen(true)}>人工观测录入</Button>}</Space>} />
    <ManualObservationModal
      open={manualOpen}
      siteId={siteId}
      stations={candidates}
      defaultStationId={selected?.id}
      onClose={() => setManualOpen(false)}
    />
    <div className="monitor-view-controls"><Segmented aria-label="监测展示方式" value={view} onChange={(value) => setView(String(value))} options={[{ label: '全站同屏', value: 'all' }, { label: '单站分析', value: 'detail' }]} /><Space wrap>{view === 'all' && <Segmented size="small" aria-label="测站排序" value={sortByRisk ? 'risk' : 'default'} onChange={(value) => setSortByRisk(value === 'risk')} options={[{ label: '默认排序', value: 'default' }, { label: '按风险排序', value: 'risk' }]} />}<Typography.Text type={observationStale ? 'danger' : 'secondary'}>{candidates.length} 个测站 · 仅统计质量正常观测 · {latestObservationAt ? `最新观测 ${formatBusinessTime(latestObservationAt)}（${latestObservationAgeMin} 分钟前）` : '暂无到报记录'}</Typography.Text><Button size="small" loading={exporting} onClick={() => void exportWindow()}>导出时段 CSV</Button><Button size="small" onClick={() => { setClock(Date.now()); void queryClient.invalidateQueries({ queryKey: ['series', siteId] }); }}>刷新观测</Button></Space></div>
    <div className="monitor-conclusion" role="status" aria-label="水情结论">
      {conclusionItems.map((item, index) => (
        <React.Fragment key={index}>
          {index > 0 && <span className="monitor-summary-sep" aria-hidden />}
          <span className={`monitor-summary-item${item.tone ? ` is-${item.tone}` : ''}`}>{item.text}</span>
        </React.Fragment>
      ))}
    </div>
    {kind === 'rain' && (
      <Card
        className="section-row"
        size="small"
        title="当前水情 · 蓄量与调蓄"
        extra={<Space wrap>{storage.data && <Tag color={storage.data.curve_available ? (storage.data.curve_calibrated ? 'success' : 'warning') : 'default'}>{storage.data.curve_available ? (storage.data.curve_calibrated ? '库容曲线已率定' : '库容曲线未率定') : '未录入库容曲线'}</Tag>}{storage.data?.current_level_ts && <Typography.Text type="secondary">水位观测 {formatBusinessTime(storage.data.current_level_ts)}</Typography.Text>}<Button size="small" onClick={() => navigate('/forecast/capacity')}>纳雨能力</Button></Space>}
      >
        {storage.isError ? <Alert type="error" showIcon message="蓄量读取失败" description={storage.error instanceof Error ? storage.error.message : '请求失败，请稍后重试'} /> : (
          <>
            <Row gutter={[16, 16]}>
              <Col xs={12} xl={6}>
                <Statistic title="当前水位" value={storage.data?.current_level ?? '—'} precision={2} suffix={storage.data?.current_level != null ? 'm' : undefined} />
                <Typography.Text type="secondary">{storage.data?.current_level_station || '暂无有效水位观测'}</Typography.Text>
              </Col>
              <Col xs={12} xl={6}><Statistic title="当前蓄量" value={storage.data?.current_storage_wan_m3 ?? '—'} precision={1} suffix={storage.data?.current_storage_wan_m3 != null ? '万m³' : undefined} /></Col>
              <Col xs={12} xl={6}><Statistic title={storage.data?.fill_ratio_reference ? `蓄满率（对${storage.data.fill_ratio_reference}）` : '蓄满率'} value={storage.data?.fill_ratio_pct ?? '—'} precision={1} suffix={storage.data?.fill_ratio_pct != null ? '%' : undefined} /></Col>
              <Col xs={12} xl={6}>
                <Statistic title="剩余调蓄（至汛限）" value={storage.data?.remaining_storage_wan_m3 ?? '—'} precision={1} suffix={storage.data?.remaining_storage_wan_m3 != null ? '万m³' : undefined} />
                {storage.data?.over_flood_limit_m != null && (storage.data.over_flood_limit_m >= 0
                  ? <Tag color="error">已超汛限 {formatValue(storage.data.over_flood_limit_m, 2, 'm')}</Tag>
                  : <Typography.Text type="secondary">距汛限 {formatValue(Math.abs(storage.data.over_flood_limit_m), 2, 'm')}</Typography.Text>)}
              </Col>
            </Row>
            <Row gutter={[16, 16]} className="section-row">
              <Col xs={12} xl={6}>
                <Statistic title="24 小时水位变化" value={storage.data?.level_change_24h_m ?? '—'} precision={2} suffix={storage.data?.level_change_24h_m != null ? 'm' : undefined} valueStyle={{ color: (storage.data?.level_change_24h_m ?? 0) > 0 ? '#c9403a' : undefined }} />
                <Typography.Text type="secondary">{storage.data?.level_24h_ago_ts ? `对比 ${formatBusinessTime(storage.data.level_24h_ago_ts)}` : '无 24 小时前同站观测'}</Typography.Text>
              </Col>
              <Col xs={12} xl={6}>
                <Statistic title="24 小时蓄量变化" value={storage.data?.storage_change_24h_wan_m3 ?? '—'} precision={1} suffix={storage.data?.storage_change_24h_wan_m3 != null ? '万m³' : undefined} />
              </Col>
              <Col xs={12} xl={6}>
                <Statistic title="当前出库流量" value={storage.data?.outflow_m3s ?? '—'} precision={2} suffix={storage.data?.outflow_m3s != null ? 'm³/s' : undefined} />
                <Typography.Text type="secondary">{storage.data?.outflow_source_label || '无实测流量站，也未配置水位—流量曲线'}</Typography.Text>
              </Col>
              <Col xs={12} xl={6}>
                <Statistic title="汛限对应库容" value={storage.data?.flood_storage_wan_m3 ?? '—'} precision={1} suffix={storage.data?.flood_storage_wan_m3 != null ? '万m³' : undefined} />
                <Typography.Text type="secondary">{storage.data?.total_capacity_wan_m3 != null ? `总库容 ${formatValue(storage.data.total_capacity_wan_m3, 0, '万m³')}` : '总库容未登记'}</Typography.Text>
              </Col>
            </Row>
            {storage.data && !storage.data.available && <Space wrap className="section-row"><Typography.Text type="secondary">{storage.data.reason}</Typography.Text><Button size="small" onClick={() => navigate('/capacity')}>去录入库容曲线</Button></Space>}
            {storage.data?.warning && <Alert className="section-row" type="warning" showIcon message={storage.data.warning} />}
            <Typography.Paragraph className="boundary-note" type="secondary">{storage.data?.note || '蓄量按已录入库容曲线插值，未率定曲线只用于估算。'}</Typography.Paragraph>
          </>
        )}
      </Card>
    )}
    {view === 'all' && <StationComparison stations={candidates} siteId={siteId} hours={hours} windowStart={observationWindow.start} windowEnd={observationWindow.end} flood={site?.flood_limit_level ?? null} sortByRisk={sortByRisk} latestObservationAt={latestObservationAt} latestObservationAgeMin={latestObservationAgeMin} onWidenRange={hours !== 24 ? () => setHours(24) : undefined} onInspect={setStationId} />}
    {kind === 'safety' && <Card size="small" className="section-row" title="监测项目覆盖"><Space wrap>{safetyCoverage.map((item) => <Tag key={item.metric} color={item.count ? 'success' : 'default'}>{item.label}：{item.count ? `${item.count} 个测点` : '未接入'}</Tag>)}</Space><Typography.Paragraph type="secondary" className="boundary-note">渗流量和环境量未接入时只显示“未接入”，不用推算值代替实测；接入后按测点展示过程线。</Typography.Paragraph></Card>}
    {kind === 'safety' && <SafetyAnalysis siteId={siteId} stations={stations} canEdit={canReview} />}
    {view === 'detail' && (!selected ? <Card><Empty description="暂无对应测站" /></Card> : <><Card title={<Space wrap>{`${selected.name} · ${enumLabel(selected.metric_label || selected.metric)}`}{selected.type === 'video' && <Tag color="cyan">视频水位</Tag>}</Space>} extra={<Space wrap>{sources.map((source) => <Tag key={source} color={source === 'video' ? 'cyan' : undefined}>{sourceLabels[source] || enumLabel(source)}</Tag>)}<Tag color="blue">单位 {unit || '—'}</Tag>{floodOutOfRange && <Tag color="warning">汛限 {flood!.toFixed(2)} m 在纵轴范围外，未强制拉伸纵轴</Tag>}<Typography.Text type="secondary">{rangeLabel(hours)}</Typography.Text></Space>} loading={series.isLoading}>{stale && <Alert className="section-row" type="error" showIcon message={`数据已中断 ${staleMinutes} 分钟`} description={`最后一条有效观测 ${formatBusinessTime(lastPoint?.ts)}，请检查设备供电、通信或补传。`} />}<div className="chart-shell" ref={containerRef}>{series.isError ? <Alert type="error" showIcon message="监测数据加载失败" description="请检查测站权限或稍后重试。" /> : points.length === 0 ? <Empty description="当前时间范围暂无有效观测" /> : <ReactECharts ref={chartRef} option={option} style={{ height: 'clamp(280px, 44vh, 390px)', width: '100%' }} notMerge lazyUpdate opts={{ renderer: 'canvas' }} />}</div></Card><Space wrap className="boundary-note">{series.data?.truncated && <Tag color="warning">图示最近 {points.length}/{series.data.sample_count} 条有效观测，范围统计仅对应图示样本</Tag>}{kind !== 'rain' && <Tag color={gaps ? 'warning' : 'default'}>长采样间隔 {gaps} 处</Tag>}<Tag color={abnormal.length ? 'warning' : 'default'}>已标记异常 {quality.isError ? '读取失败' : `${abnormal.length} 条`}</Tag>{qualityIssues.length > 0 && <Tag color="warning">近 24 小时全库扫描发现 {qualityIssues.length} 条待复核（不限于当前测站）</Tag>}{abnormal.length > 0 && <Typography.Text type="secondary">异常观测未进入统计与过程线</Typography.Text>}{latestJump && <Tag color="warning">末点疑似跳变，保留原值待人工复核（{formatValue(lastPoint?.value, decimals)} {unit}）</Tag>}{stale && <Tag color="error">数据已中断 {staleMinutes} 分钟</Tag>}</Space><Row gutter={[16, 16]} className="section-row">{detailStats.map((item) => <Col xs={12} xl={4} key={item.label}><Card size="small"><Statistic title={item.label} value={item.value} suffix={item.suffix} /></Card></Col>)}</Row><Typography.Paragraph className="boundary-note" type="secondary">数据时间：{points.length ? `${formatBusinessTime(points[0].ts)} 至 ${formatBusinessTime(points.at(-1)?.ts)}` : '暂无数据'}{stale ? `（最后数据距现在 ${staleMinutes} 分钟）` : ''}</Typography.Paragraph></>)}
      {kind === 'rain' && (
        <Card
          className="section-row"
          title={`面雨量 · ${rangeLabel(hours)}`}
          extra={<Segmented size="small" value={rainMethod} onChange={(value) => setRainMethod(value as 'arithmetic' | 'thiessen')} options={[{ label: '算术平均', value: 'arithmetic' }, { label: '泰森多边形', value: 'thiessen' }]} />}
        >
          {areal.isError ? <Alert type="error" showIcon message="面雨量估算失败" /> : !areal.data?.available ? (
            <Empty description={areal.data?.reason || '暂无可用于估算的雨量站'} />
          ) : (
            <>
              {areal.data.fallback_reason && <Alert className="section-row" type="warning" showIcon message={areal.data.fallback_reason} />}
              {areal.data.window_empty && <Alert className="section-row" type="info" showIcon message="所选时段内没有有效雨量观测" description="面雨量为空不代表没有下雨，可能是设备未到报或时段选得太短；下方仍保留 1/3/24 小时窗口累计用于对照。" />}
              <Row gutter={[16, 16]} align="middle">
                <Col xs={24} md={7}>
                  <Statistic title={`面雨量（${areal.data.method_label || areal.data.method}）`} value={areal.data.mean_mm ?? '—'} suffix={areal.data.mean_mm != null ? 'mm' : undefined} />
                  <Space wrap size={12} className="section-row">
                    {[['1h', '近 1 小时'], ['3h', '近 3 小时'], ['24h', '近 24 小时']].map(([key, label]) => (
                      <Typography.Text key={key} type="secondary">{label} {areal.data?.window_totals?.[key] ?? '—'} mm</Typography.Text>
                    ))}
                    {areal.data?.window_totals?.['24h'] != null && (rain24hGrade ? <Tag color={rain24hGrade.color}>{rain24hGrade.label}</Tag> : <Tag>24h 微量</Tag>)}
                  </Space>
                </Col>
                <Col xs={24} md={17}>
                  <Table
                    rowKey="station_id"
                    size="small"
                    pagination={false}
                    dataSource={areal.data.stations}
                    columns={[
                      { title: '雨量站', dataIndex: 'station_name' },
                      { title: '累计雨量', dataIndex: 'total_mm', render: (value: number, row: RainfallGridStation) => row.no_data ? <Tag>无有效观测</Tag> : `${value.toFixed(1)} mm` },
                      { title: '权重', dataIndex: 'weight', render: (value: number, row: RainfallGridStation) => row.no_data ? '—' : `${(value * 100).toFixed(1)}%` },
                      { title: '有效样本', dataIndex: 'samples', render: (value: number) => `${value} 条` },
                    ]}
                  />
                </Col>
              </Row>
              <div className="section-row">
                <RainfallGrid grid={areal.data.grid || []} stations={areal.data.stations} bbox={areal.data.bbox || null} emptyText={areal.data.window_empty ? '所选时段没有有效观测站点，暂不能绘制降雨分布' : undefined} />
              </div>
            </>
          )}
          <Typography.Paragraph type="secondary" className="boundary-note">{areal.data?.note || '面雨量为估算值，不是专业洪水预报结果。'}降雨量级按 GB/T 28592—2012 的 24 小时降水量等级对照面雨量均值，仅作雨情描述，不是气象部门发布的等级。</Typography.Paragraph>
        </Card>
      )}
      {kind === 'rain' && (
        <Card size="small" className="section-row" title="监测项目覆盖">
          <Space wrap>{rainCoverage.map((item) => <Tag key={item.label} color={item.count ? 'success' : 'default'}>{item.label}：{item.count ? `${item.count} 个测点` : '未接入'}</Tag>)}</Space>
          <Typography.Paragraph type="secondary" className="boundary-note">墒情、蒸发、地下水未接入时只显示“未接入”，不用推算值代替实测；闸门开度在“闸门工情”按闸孔查看，原始报文与质量标记见下方“数据完整率、质量巡检与人工复核”。</Typography.Paragraph>
        </Card>
      )}
      <details className="monitor-advanced" key={view} open={view === 'detail' ? true : undefined}><summary>数据完整率、质量巡检与人工复核</summary>
      <Card
        className="section-row"
        title={`到报率 / 完整率 · ${rangeLabel(hours)}`}
        extra={<Space wrap>{completeness.data?.average_rate !== null && completeness.data?.average_rate !== undefined ? <Tag color={completeness.data.average_rate >= 0.95 ? 'success' : completeness.data.average_rate >= 0.8 ? 'warning' : 'error'}>平均 {(completeness.data.average_rate * 100).toFixed(0)}%</Tag> : null}<Button size="small" icon={<DownloadOutlined />} disabled={!completeness.data?.stations?.length} onClick={exportCompleteness}>导出 CSV</Button></Space>}
      >
        {completeness.isError ? <Alert type="error" showIcon message="到报率加载失败" /> : (
          <>
            <Table<CompletenessRow>
              rowKey="station_id"
              size="small"
              loading={completeness.isLoading}
              dataSource={completeness.data?.stations || []}
              pagination={false}
              scroll={{ x: 900 }}
              locale={{ emptyText: <Empty description="暂无测站" /> }}
              columns={[
                { title: '测站', dataIndex: 'name', width: 160 },
                { title: '指标', dataIndex: 'metric', width: 100, render: (value: string) => enumLabel(value) },
                { title: '采样间隔', dataIndex: 'interval_minutes', width: 100, render: (value: number) => `${value} 分钟` },
                { title: '应有', dataIndex: 'expected', width: 80 },
                { title: '实际', dataIndex: 'actual', width: 80 },
                { title: '缺报', dataIndex: 'missing', width: 80 },
                { title: '完整率', dataIndex: 'rate', width: 100, render: (value: number) => <Tag color={value >= 0.95 ? 'success' : value >= 0.8 ? 'warning' : 'error'}>{(value * 100).toFixed(0)}%</Tag> },
                { title: '最新值', dataIndex: 'latest_value', width: 130, render: (value: number | null, row: CompletenessRow) => value === null ? '—' : `${formatValue(value, row.unit === 'mm' ? 1 : 2)} ${row.unit}` },
                { title: '最后到报', dataIndex: 'last_seen_at', width: 150, render: (value: string | null) => value ? formatBusinessTime(value) : '—' },
              ]}
            />
            <Typography.Paragraph type="secondary" className="boundary-note">{completeness.data?.note}</Typography.Paragraph>
          </>
        )}
      </Card>
      <Card
        className="section-row"
        title="数据质量巡检"
        extra={<Space wrap><Button loading={qualityTaskLoading} onClick={() => void createQualityTask()}>生成数据巡检任务</Button>{user?.role !== 'viewer' && <Button onClick={() => void applyScan()}>扫描近 7 天并标记可疑</Button>}</Space>}
      >
        <Space wrap>
          <Tag color={qualityCounts.threshold ? 'error' : 'default'}>超阈值/量程 {qualityCounts.threshold}</Tag>
          <Tag color={qualityCounts.jump ? 'warning' : 'default'}>数据突变 {qualityCounts.jump}</Tag>
          <Tag color={qualityCounts.flat ? 'warning' : 'default'}>连续不变 {qualityCounts.flat}</Tag>
          <Tag color={qualityCounts.offline ? 'error' : 'default'}>设备离线（全库） {qualityCounts.offline}</Tag>
          <Tag>已扫描 {qualityScan.data?.scanned ?? 0} 条</Tag>
          {!canScanQuality && <Tag color="default">扫描需管理员/水库管理员/巡检员</Tag>}
        </Space>
        <Typography.Paragraph type="secondary" className="boundary-note">
          {canScanQuality ? '扫描最近 24 小时；' : '当前账号只能查看已标记异常，规则扫描需管理员、水库管理员或巡检员；'}生成任务时会计入数据缺报与设备离线。自动扫描只把异常值标为“可疑”，剔除必须人工确认；统计、过程线和报表只使用质量正常的观测。
        </Typography.Paragraph>
      </Card>
      <Card className="section-row" title={`质量复核 · ${selected?.name || ''}（最近 ${abnormal.length} 条异常）`}>
        <Table<QualityIssue>
          rowKey="measurement_id"
          size="small"
          dataSource={abnormal}
          pagination={{ pageSize: 8, hideOnSinglePage: true }}
          locale={{ emptyText: <Empty description="当前时间范围没有异常观测" /> }}
          columns={[
            { title: '时间', dataIndex: 'ts', width: 150, render: (value: string) => formatBusinessTime(value) },
            { title: '数值', dataIndex: 'value', width: 110, render: (value: number) => formatValue(value, decimals, unit) },
            { title: '当前标记', dataIndex: 'quality', width: 100, render: (value: string) => <Tag color={value === 'bad' ? 'error' : 'warning'}>{value === 'bad' ? '已剔除' : '可疑'}</Tag> },
            { title: '原因', dataIndex: 'note', render: (value: string) => value || '—' },
            ...(canReview ? [{ title: '复核', width: 210, render: (_value: unknown, row: QualityIssue) => <Space><Button size="small" onClick={() => void markQuality(row.measurement_id, 'suspect')} disabled={row.quality === 'suspect'}>标可疑</Button><Button size="small" danger onClick={() => void markQuality(row.measurement_id, 'bad')} disabled={row.quality === 'bad'}>剔除</Button><Button size="small" type="link" onClick={() => void markQuality(row.measurement_id, 'ok')}>恢复</Button></Space> }] : []),
          ]}
        />
      </Card>
      </details>
      <Drawer
        title={`原始报文 · ${selected?.name || '全部测站'}`}
        width={760}
        open={rawOpen}
        onClose={() => setRawOpen(false)}
        extra={<Button icon={<DownloadOutlined />} disabled={!raw.data?.length} onClick={() => exportRaw(raw.data || [])}>导出 CSV</Button>}
      >
        <Alert
          className="section-row"
          type="info"
          showIcon
          message="只展示平台实际保存的 raw 字段；演示数据会标注 demo-refresh，不补造现场报文。"
        />
        <Table
          rowKey="measurement_id"
          size="small"
          loading={raw.isLoading}
          dataSource={raw.data || []}
          pagination={{ pageSize: 12, hideOnSinglePage: true }}
          locale={{ emptyText: <Empty description="该测站暂无原始报文" /> }}
          columns={[
            { title: '时间', dataIndex: 'ts', width: 145, render: (value: string) => formatBusinessTime(value) },
            { title: '指标', dataIndex: 'metric', width: 80, render: (value: string) => enumLabel(value) },
            { title: '值', dataIndex: 'value', width: 90 },
            { title: '质量', dataIndex: 'quality', width: 75, render: (value: string) => <Tag color={value === 'ok' ? 'success' : value === 'bad' ? 'error' : 'warning'}>{QUALITY_LABELS[value] || value}</Tag> },
            { title: '来源', dataIndex: 'source', width: 105, render: (value: string) => sourceLabels[value] || enumLabel(value) },
            { title: '报文', dataIndex: 'raw', render: (value: unknown) => <Typography.Text code style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{JSON.stringify(value)}</Typography.Text> },
          ]}
        />
      </Drawer>
  </div>;
}


function csvCell(value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return `"${text.replaceAll('"', '""')}"`;
}

function exportRaw(rows: RawMeasurement[]) {
  const header = ['时间', '测站', '指标', '数值', '单位', '质量', '来源', '原始报文'];
  const body = rows.map((row) => [row.ts, row.station_name, row.metric, row.value, row.unit, row.quality, row.source, JSON.stringify(row.raw)]);
  const csv = [header, ...body].map((line) => line.map(csvCell).join(',')).join('\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = '原始报文.csv';
  anchor.click();
  URL.revokeObjectURL(url);
}

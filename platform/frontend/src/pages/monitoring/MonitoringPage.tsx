import React from 'react';
import ReactECharts from 'echarts-for-react';
import { Alert, Button, Card, Col, Drawer, Empty, Row, Segmented, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DownloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import { useAuth } from '../../auth/AuthProvider';
import type { RawMeasurement, Station, TimeSeries } from '../../types/api';
import { RainfallGrid, type RainfallBbox, type RainfallGridPoint, type RainfallGridStation } from './RainfallGrid';
import { grade24h } from './rainfall-grade';
import { enumLabel, formatBusinessTime, formatValue } from '../../utils/display';
import { StationComparison } from './StationComparison';
import { businessTimestamp, monitoringStations, monitoringWindow, stationSummary } from './comparison';

const RANGES = [{ value: 24, label: '最近 24 小时' }, { value: 72, label: '最近 3 天' }, { value: 168, label: '最近 7 天' }];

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
  window_totals?: Record<string, number>;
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
  reason: string | null;
  warning: string | null;
  note: string;
};

export function MonitoringPage({ kind }: { kind: 'rain' | 'safety' }) {
  const { stations, siteId, site } = useSite();
  const { user } = useAuth();
  const navigate = useNavigate();
  const canReview = user?.role === 'admin' || user?.role === 'manager';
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
  const [rainMethod, setRainMethod] = React.useState<'arithmetic' | 'thiessen'>('arithmetic');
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
    enabled: Boolean(siteId),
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
  const sourceLabels: Record<string, string> = { video: '视频水位', 'demo-refresh': '演示遥测', seed: '演示遥测', sl651: 'SL651', manual: '人工', api: '接口' };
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
  const option = {
    animation: false,
    tooltip: { trigger: 'axis', valueFormatter: (value: unknown) => formatValue(value, decimals, unit) },
    grid: { left: 8, right: 12, top: 28, bottom: 28, containLabel: true },
    xAxis: { type: 'time', boundaryGap: false, axisLabel: { hideOverlap: true, formatter: (value: number) => formatBusinessTime(new Date(value).toISOString()).slice(hours <= 24 ? 11 : 5) } },
    yAxis: { type: 'value', name: unit || undefined, min: isRainfall ? 0 : values.length ? min - padding : undefined, max: values.length ? max + padding : undefined, axisLabel: { formatter: (value: number) => value.toFixed(decimals) } },
    series: [{ type: isRainfall ? 'bar' : 'line', smooth: false, showSymbol: trustedPoints.length < 80, data: chartData, connectNulls: false, areaStyle: { opacity: .12 }, lineStyle: { width: 2, color: '#0f6b87' }, itemStyle: { color: '#0f6b87' } }],
  };
  const description = kind === 'rain' ? '全站水位、流量与雨量同屏对比，异常可追溯至单站分析' : '渗流、变形与环境量同屏对比，未接入项目不填充模拟值';
  const qualityIssues = qualityScan.data?.issues || [];
  const qualityCounts = {
    threshold: qualityIssues.filter((issue) => (issue.reasons || []).some((reason) => reason.includes('量程'))).length,
    jump: qualityIssues.filter((issue) => (issue.reasons || []).some((reason) => reason.includes('突跳'))).length,
    flat: qualityIssues.filter((issue) => (issue.reasons || []).some((reason) => reason.includes('不变'))).length,
    offline: stations.filter((station) => station.status !== 'online').length,
  };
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
  return <div className="page-wrap"><PageHeader title={kind === 'rain' ? '水情监测' : '安全监测'} description={description} extra={<Space wrap>{view === 'detail' && <Select aria-label="选择监测测站" value={selected?.id} onChange={setStationId} options={candidates.map((item: Station) => ({ value: item.id, label: item.name }))} placeholder="选择测站" style={{ minWidth: 180 }} />}<Select aria-label="监测时间范围" value={hours} onChange={setHours} options={RANGES} style={{ minWidth: 140 }} />{view === 'detail' && <Button onClick={() => setRawOpen(true)} disabled={!selected}>原始报文</Button>}</Space>} />
    <div className="monitor-view-controls"><Segmented aria-label="监测展示方式" value={view} onChange={(value) => setView(String(value))} options={[{ label: '全站同屏', value: 'all' }, { label: '单站分析', value: 'detail' }]} /><Space wrap><Typography.Text type="secondary">{candidates.length} 个测站 · 仅统计质量正常观测 · 截至 {formatBusinessTime(observationWindow.end)}</Typography.Text><Button size="small" onClick={() => { setClock(Date.now()); void queryClient.invalidateQueries({ queryKey: ['series', siteId] }); }}>刷新观测</Button></Space></div>
    {kind === 'rain' && (
      <Card
        className="section-row"
        size="small"
        title="当前水情 · 蓄量与调蓄"
        extra={<Space wrap>{storage.data && <Tag color={storage.data.curve_available ? (storage.data.curve_calibrated ? 'success' : 'warning') : 'default'}>{storage.data.curve_available ? (storage.data.curve_calibrated ? '库容曲线已率定' : '库容曲线未率定') : '未录入库容曲线'}</Tag>}{storage.data?.current_level_ts && <Typography.Text type="secondary">水位观测 {formatBusinessTime(storage.data.current_level_ts)}</Typography.Text>}</Space>}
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
            {storage.data && !storage.data.available && <Space wrap className="section-row"><Typography.Text type="secondary">{storage.data.reason}</Typography.Text><Button size="small" onClick={() => navigate('/capacity')}>去录入库容曲线</Button></Space>}
            {storage.data?.warning && <Alert className="section-row" type="warning" showIcon message={storage.data.warning} />}
            <Typography.Paragraph className="boundary-note" type="secondary">{storage.data?.note || '蓄量按已录入库容曲线插值，未率定曲线只用于估算。'}</Typography.Paragraph>
          </>
        )}
      </Card>
    )}
    {view === 'all' && <StationComparison stations={candidates} siteId={siteId} hours={hours} windowStart={observationWindow.start} windowEnd={observationWindow.end} flood={site?.flood_limit_level ?? null} onInspect={setStationId} />}
    {kind === 'safety' && <Card size="small" className="section-row" title="监测项目覆盖"><Space wrap>{safetyCoverage.map((item) => <Tag key={item.metric} color={item.count ? 'success' : 'default'}>{item.label}：{item.count ? `${item.count} 个测点` : '未接入'}</Tag>)}</Space><Typography.Paragraph type="secondary" className="boundary-note">渗流量和环境量未接入时只显示“未接入”，不用推算值代替实测；接入后按测点展示过程线。</Typography.Paragraph></Card>}
    {view === 'detail' && (!selected ? <Card><Empty description="暂无对应测站" /></Card> : <><Card title={<Space wrap>{`${selected.name} · ${enumLabel(selected.metric_label || selected.metric)}`}{selected.type === 'video' && <Tag color="cyan">视频水位</Tag>}</Space>} extra={<Space wrap>{sources.map((source) => <Tag key={source} color={source === 'video' ? 'cyan' : undefined}>{sourceLabels[source] || enumLabel(source)}</Tag>)}<Tag color="blue">单位 {unit || '—'}</Tag><Typography.Text type="secondary">{hours === 24 ? '最近 24 小时' : `最近 ${hours / 24} 天`}</Typography.Text></Space>} loading={series.isLoading}>{stale && <Alert className="section-row" type="error" showIcon message={`数据已中断 ${staleMinutes} 分钟`} description={`最后一条有效观测 ${formatBusinessTime(lastPoint?.ts)}，请检查设备供电、通信或补传。`} />}<div className="chart-shell" ref={containerRef}>{series.isError ? <Alert type="error" showIcon message="监测数据加载失败" description="请检查测站权限或稍后重试。" /> : points.length === 0 ? <Empty description="当前时间范围暂无有效观测" /> : <ReactECharts ref={chartRef} option={option} style={{ height: 'clamp(280px, 44vh, 390px)', width: '100%' }} notMerge lazyUpdate opts={{ renderer: 'canvas' }} />}</div></Card><Space wrap className="boundary-note">{series.data?.truncated && <Tag color="warning">图示最近 {points.length}/{series.data.sample_count} 条有效观测，范围统计仅对应图示样本</Tag>}{kind !== 'rain' && <Tag color={gaps ? 'warning' : 'default'}>长采样间隔 {gaps} 处</Tag>}<Tag color={abnormal.length ? 'warning' : 'default'}>已标记异常 {quality.isError ? '读取失败' : `${abnormal.length} 条`}</Tag>{qualityIssues.length > 0 && <Tag color="warning">近 24 小时全库扫描发现 {qualityIssues.length} 条待复核（不限于当前测站）</Tag>}{abnormal.length > 0 && <Typography.Text type="secondary">异常观测未进入统计与过程线</Typography.Text>}{latestJump && <Tag color="warning">末点疑似跳变，保留原值待人工复核（{formatValue(lastPoint?.value, decimals)} {unit}）</Tag>}{stale && <Tag color="error">数据已中断 {staleMinutes} 分钟</Tag>}</Space><Row gutter={[16, 16]} className="section-row">{[['最新值', latestPoint?.value], ['最小值', values.length ? min : undefined], ['最大值', values.length ? max : undefined], ['样本数', values.length]].map(([title, value]) => <Col xs={12} xl={6} key={String(title)}><Card><Statistic title={title as string} value={title === '样本数' ? (value ?? 0) : formatValue(value, decimals)} suffix={title === '样本数' ? '条' : typeof value === 'number' ? unit : undefined} /></Card></Col>)}</Row><Typography.Paragraph className="boundary-note" type="secondary">数据时间：{points.length ? `${formatBusinessTime(points[0].ts)} 至 ${formatBusinessTime(points.at(-1)?.ts)}` : '暂无数据'}{stale ? `（最后数据距现在 ${staleMinutes} 分钟）` : ''}</Typography.Paragraph></>)}
      {kind === 'rain' && (
        <Card
          className="section-row"
          title={`面雨量 · 近 ${hours} 小时`}
          extra={<Segmented size="small" value={rainMethod} onChange={(value) => setRainMethod(value as 'arithmetic' | 'thiessen')} options={[{ label: '算术平均', value: 'arithmetic' }, { label: '泰森多边形', value: 'thiessen' }]} />}
        >
          {areal.isError ? <Alert type="error" showIcon message="面雨量估算失败" /> : !areal.data?.available ? (
            <Empty description={areal.data?.reason || '暂无可用于估算的雨量站'} />
          ) : (
            <>
              {areal.data.fallback_reason && <Alert className="section-row" type="warning" showIcon message={areal.data.fallback_reason} />}
              <Row gutter={[16, 16]} align="middle">
                <Col xs={24} md={7}>
                  <Statistic title={`面雨量（${areal.data.method_label || areal.data.method}）`} value={areal.data.mean_mm ?? '—'} suffix="mm" />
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
                <RainfallGrid grid={areal.data.grid || []} stations={areal.data.stations} bbox={areal.data.bbox || null} />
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
        title={`到报率 / 完整率 · 近 ${hours} 小时`}
        extra={completeness.data?.average_rate !== null && completeness.data?.average_rate !== undefined ? <Tag color={completeness.data.average_rate >= 0.95 ? 'success' : completeness.data.average_rate >= 0.8 ? 'warning' : 'error'}>平均 {(completeness.data.average_rate * 100).toFixed(0)}%</Tag> : undefined}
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
          <Tag color={qualityCounts.offline ? 'error' : 'default'}>设备离线 {qualityCounts.offline}</Tag>
          <Tag>已扫描 {qualityScan.data?.scanned ?? 0} 条</Tag>
        </Space>
        <Typography.Paragraph type="secondary" className="boundary-note">
          扫描最近 24 小时；生成任务时会计入数据缺报与设备离线。自动扫描只把异常值标为“可疑”，剔除必须人工确认；统计、过程线和报表只使用质量正常的观测。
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
            { title: '来源', dataIndex: 'source', width: 105 },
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

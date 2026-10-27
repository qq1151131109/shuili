import React from 'react';
import ReactECharts from 'echarts-for-react';
import { Alert, Button, Card, Col, Drawer, Empty, Row, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DownloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import type { RawMeasurement, Station, TimeSeries } from '../../types/api';
import { enumLabel, formatBusinessTime, formatValue } from '../../utils/display';

const RANGES = [{ value: 24, label: '最近 24 小时' }, { value: 72, label: '最近 3 天' }, { value: 168, label: '最近 7 天' }];

type QualityIssue = { reasons: string[] };
type QualityTaskResult = { task_id: number; created: boolean; counts: Record<string, number> };

export function MonitoringPage({ kind }: { kind: 'rain' | 'safety' }) {
  const { stations, siteId } = useSite();
  const candidates = stations.filter((station) => kind === 'rain' ? ['water_level', 'water_level_down', 'rainfall'].includes(station.metric) : ['pore_pressure', 'displacement'].includes(station.metric));
  const [stationId, setStationId] = React.useState<number>();
  const [hours, setHours] = React.useState(24);
  const [rawOpen, setRawOpen] = React.useState(false);
  const [qualityTaskLoading, setQualityTaskLoading] = React.useState(false);
  const queryClient = useQueryClient();
  const selected = candidates.find((item) => item.id === stationId) || candidates[0];
  React.useEffect(() => {
    if (!selected) { setStationId(undefined); return; }
    if (stationId !== selected.id) setStationId(selected.id);
  }, [selected?.id, stationId]);
  const series = useQuery({
    queryKey: ['series', siteId, selected?.id, selected?.metric, hours],
    enabled: Boolean(siteId && selected),
    queryFn: ({ signal }) => {
      const end = dayjs();
      const start = end.subtract(hours, 'hour');
      const params = new URLSearchParams({ station_id: String(selected!.id), metric: selected!.metric, start: start.toISOString(), end: end.toISOString(), limit: '2000' });
      return api<TimeSeries>(`/api/dashboard/timeseries?${params}`, { signal });
    },
  });
  const points = series.data?.station_id === selected?.id ? series.data.points.filter((point) => Number.isFinite(point.value)) : [];
  const quality = useQuery({ queryKey: ['monitoring-quality', siteId], enabled: Boolean(siteId), queryFn: ({ signal }) => api<{ station_id: number; ts: string; quality: string; note: string }[]>(`/api/quality/issues?site_id=${siteId}&limit=1000`, { signal }) });
  const qualityScan = useQuery({
    queryKey: ['monitoring-quality-scan', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<{ issues: QualityIssue[]; scanned: number }>(`/api/quality/scan?site_id=${siteId}&hours=24`, { method: 'POST' }),
  });
  const raw = useQuery({
    queryKey: ['monitoring-raw', siteId, selected?.id, rawOpen],
    enabled: Boolean(rawOpen && siteId && selected),
    queryFn: () => api<RawMeasurement[]>(`/api/measurements/raw?site_id=${siteId}&station_id=${selected!.id}&limit=200`),
  });
  const abnormal = (quality.data || []).filter((item) => item.station_id === selected?.id && dayjs(item.ts).valueOf() >= dayjs().subtract(hours, 'hour').valueOf());
  const chartRef = React.useRef<ReactECharts>(null);
  const containerRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver(() => chartRef.current?.getEchartsInstance().resize());
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [selected?.id, points.length]);
  const values = points.map((point) => point.value).filter((value): value is number => Number.isFinite(value));
  const unit = series.data?.unit || selected?.unit || '';
  const decimals = selected?.decimals ?? (unit === 'mm' ? 1 : 2);
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 1;
  const span = Math.max(max - min, Math.pow(10, -decimals));
  const padding = Math.max(span * 0.12, Math.pow(10, -decimals));
  const chartData: [number, number | null][] = [];
  const expectedMs = (selected?.expected_interval_minutes || 60) * 60000;
  let gaps = 0;
  points.forEach((point, index) => {
    const time = dayjs(point.ts).valueOf();
    const previous = index > 0 ? dayjs(points[index - 1].ts).valueOf() : null;
    if (previous !== null && time - previous > expectedMs * 1.5) { chartData.push([previous + expectedMs, null]); gaps++; }
    chartData.push([time, point.value]);
  });
  const isRainfall = selected?.metric === 'rainfall';
  const option = {
    animation: false,
    tooltip: { trigger: 'axis', valueFormatter: (value: unknown) => formatValue(value, decimals, unit) },
    grid: { left: 8, right: 12, top: 28, bottom: 28, containLabel: true },
    xAxis: { type: 'time', boundaryGap: false, axisLabel: { hideOverlap: true, formatter: (value: number) => formatBusinessTime(new Date(value).toISOString()).slice(hours <= 24 ? 11 : 5) } },
    yAxis: { type: 'value', name: unit || undefined, min: isRainfall ? 0 : values.length ? min - padding : undefined, max: values.length ? max + padding : undefined, axisLabel: { formatter: (value: number) => value.toFixed(decimals) } },
    series: [{ type: isRainfall ? 'bar' : 'line', smooth: false, showSymbol: points.length < 80, data: chartData, connectNulls: false, areaStyle: { opacity: .12 }, lineStyle: { width: 2, color: '#0f6b87' }, itemStyle: { color: '#0f6b87' } }],
  };
  const description = kind === 'rain' ? '水位与雨量过程，支持按时间范围查看有效观测' : '渗流与变形过程，支持按时间范围查看有效观测';
  const qualityIssues = qualityScan.data?.issues || [];
  const qualityCounts = {
    threshold: qualityIssues.filter((issue) => issue.reasons.some((reason) => reason.includes('量程'))).length,
    jump: qualityIssues.filter((issue) => issue.reasons.some((reason) => reason.includes('突跳'))).length,
    flat: qualityIssues.filter((issue) => issue.reasons.some((reason) => reason.includes('不变'))).length,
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
  return <div className="page-wrap"><PageHeader title={kind === 'rain' ? '雨水情' : '安全监测'} description={description} extra={<Space wrap><Select aria-label="选择监测测站" value={selected?.id} onChange={setStationId} options={candidates.map((item: Station) => ({ value: item.id, label: item.name }))} placeholder="选择测站" style={{ minWidth: 180 }} /><Select aria-label="监测时间范围" value={hours} onChange={setHours} options={RANGES} style={{ minWidth: 140 }} /><Button onClick={() => setRawOpen(true)} disabled={!selected}>原始报文</Button></Space>} />
    {!selected ? <Card><Empty description="暂无对应测站" /></Card> : <><Card title={`${selected.name} · ${enumLabel(selected.metric_label || selected.metric)}`} extra={<Space><Tag color="blue">单位 {unit || '—'}</Tag><Typography.Text type="secondary">{hours === 24 ? '最近 24 小时' : `最近 ${hours / 24} 天`}</Typography.Text></Space>} loading={series.isLoading}><div className="chart-shell" ref={containerRef}>{series.isError ? <Alert type="error" showIcon message="监测数据加载失败" description="请检查测站权限或稍后重试。" /> : points.length === 0 ? <Empty description="当前时间范围暂无有效观测" /> : <ReactECharts ref={chartRef} option={option} style={{ height: 'clamp(280px, 44vh, 390px)', width: '100%' }} notMerge lazyUpdate opts={{ renderer: 'canvas' }} />}</div></Card><Space wrap className="boundary-note"><Tag color={gaps ? 'warning' : 'default'}>长采样间隔 {gaps} 处</Tag><Tag color={abnormal.length ? 'warning' : 'default'}>近期质量异常 {quality.isError ? '读取失败' : `${abnormal.length} 条`}</Tag>{abnormal.length > 0 && <Typography.Text type="secondary">异常观测未进入统计与过程线</Typography.Text>}</Space><Row gutter={[16, 16]} className="section-row">{[['最新值', values.at(-1)], ['最小值', values.length ? min : undefined], ['最大值', values.length ? max : undefined], ['样本数', values.length]].map(([title, value]) => <Col xs={12} xl={6} key={String(title)}><Card><Statistic title={title as string} value={title === '样本数' ? (value ?? 0) : formatValue(value, decimals)} suffix={title === '样本数' ? '条' : typeof value === 'number' ? unit : undefined} /></Card></Col>)}</Row><Typography.Paragraph className="boundary-note" type="secondary">数据时间：{points.length ? `${formatBusinessTime(points[0].ts)} 至 ${formatBusinessTime(points.at(-1)?.ts)}` : '暂无数据'}</Typography.Paragraph></>}
      <Card
        className="section-row"
        title="数据质量巡检"
        extra={<Button loading={qualityTaskLoading} onClick={() => void createQualityTask()}>生成数据巡检任务</Button>}
      >
        <Space wrap>
          <Tag color={qualityCounts.threshold ? 'error' : 'default'}>超阈值/量程 {qualityCounts.threshold}</Tag>
          <Tag color={qualityCounts.jump ? 'warning' : 'default'}>数据突变 {qualityCounts.jump}</Tag>
          <Tag color={qualityCounts.flat ? 'warning' : 'default'}>连续不变 {qualityCounts.flat}</Tag>
          <Tag color={qualityCounts.offline ? 'error' : 'default'}>设备离线 {qualityCounts.offline}</Tag>
          <Tag>已扫描 {qualityScan.data?.scanned ?? 0} 条</Tag>
        </Space>
        <Typography.Paragraph type="secondary" className="boundary-note">
          扫描最近 24 小时；生成任务时会计入数据缺报与设备离线，任务类型为“数据质量巡检”。扫描只读，不自动修改观测质量。
        </Typography.Paragraph>
      </Card>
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
            { title: '质量', dataIndex: 'quality', width: 75, render: (value: string) => <Tag color={value === 'ok' ? 'success' : 'warning'}>{enumLabel(value)}</Tag> },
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

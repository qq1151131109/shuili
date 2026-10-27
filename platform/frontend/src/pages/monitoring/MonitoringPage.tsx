import React from 'react';
import ReactECharts from 'echarts-for-react';
import { Alert, Card, Col, Empty, Row, Select, Space, Statistic, Tag, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import type { Station, TimeSeries } from '../../types/api';
import { enumLabel, formatBusinessTime, formatValue } from '../../utils/display';

const RANGES = [{ value: 24, label: '最近 24 小时' }, { value: 72, label: '最近 3 天' }, { value: 168, label: '最近 7 天' }];

export function MonitoringPage({ kind }: { kind: 'rain' | 'safety' }) {
  const { stations, siteId } = useSite();
  const candidates = stations.filter((station) => kind === 'rain' ? ['water_level', 'water_level_down', 'rainfall'].includes(station.metric) : ['pore_pressure', 'displacement'].includes(station.metric));
  const [stationId, setStationId] = React.useState<number>();
  const [hours, setHours] = React.useState(24);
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
  return <div className="page-wrap"><PageHeader title={kind === 'rain' ? '雨水情' : '安全监测'} description={description} extra={<Space wrap><Select aria-label="选择监测测站" value={selected?.id} onChange={setStationId} options={candidates.map((item: Station) => ({ value: item.id, label: item.name }))} placeholder="选择测站" style={{ minWidth: 180 }} /><Select aria-label="监测时间范围" value={hours} onChange={setHours} options={RANGES} style={{ minWidth: 140 }} /></Space>} />
    {!selected ? <Card><Empty description="暂无对应测站" /></Card> : <><Card title={`${selected.name} · ${enumLabel(selected.metric_label || selected.metric)}`} extra={<Space><Tag color="blue">单位 {unit || '—'}</Tag><Typography.Text type="secondary">{hours === 24 ? '最近 24 小时' : `最近 ${hours / 24} 天`}</Typography.Text></Space>} loading={series.isLoading}><div className="chart-shell" ref={containerRef}>{series.isError ? <Alert type="error" showIcon message="监测数据加载失败" description="请检查测站权限或稍后重试。" /> : points.length === 0 ? <Empty description="当前时间范围暂无有效观测" /> : <ReactECharts ref={chartRef} option={option} style={{ height: 'clamp(280px, 44vh, 390px)', width: '100%' }} notMerge lazyUpdate opts={{ renderer: 'canvas' }} />}</div></Card><Space wrap className="boundary-note"><Tag color={gaps ? 'warning' : 'default'}>长采样间隔 {gaps} 处</Tag><Tag color={abnormal.length ? 'warning' : 'default'}>近期质量异常 {quality.isError ? '读取失败' : `${abnormal.length} 条`}</Tag>{abnormal.length > 0 && <Typography.Text type="secondary">异常观测未进入统计与过程线</Typography.Text>}</Space><Row gutter={[16, 16]} className="section-row">{[['最新值', values.at(-1)], ['最小值', values.length ? min : undefined], ['最大值', values.length ? max : undefined], ['样本数', values.length]].map(([title, value]) => <Col xs={12} xl={6} key={String(title)}><Card><Statistic title={title as string} value={title === '样本数' ? (value ?? 0) : formatValue(value, decimals)} suffix={title === '样本数' ? '条' : typeof value === 'number' ? unit : undefined} /></Card></Col>)}</Row><Typography.Paragraph className="boundary-note" type="secondary">数据时间：{points.length ? `${formatBusinessTime(points[0].ts)} 至 ${formatBusinessTime(points.at(-1)?.ts)}` : '暂无数据'}；统计仅使用质量为正常的有效观测，超过预期采样间隔的空缺已断线。</Typography.Paragraph></>}
  </div>;
}

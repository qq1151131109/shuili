import React from 'react';
import ReactECharts from 'echarts-for-react';
import { Card, Col, Empty, Row, Select, Space, Statistic, Tag, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import type { Station, TimeSeries } from '../../types/api';

export function MonitoringPage({ kind }: { kind: 'rain' | 'safety' }) {
  const { stations, siteId } = useSite();
  const candidates = stations.filter((station) => kind === 'rain' ? ['water_level', 'water_level_down', 'rainfall'].includes(station.metric) : ['pore_pressure', 'displacement'].includes(station.metric));
  const [stationId, setStationId] = React.useState<number | undefined>(candidates[0]?.id);
  const selected = candidates.find((item) => item.id === stationId) || candidates[0];
  const series = useQuery({ queryKey: ['series', stationId], queryFn: () => api<TimeSeries>(`/api/dashboard/timeseries?station_id=${stationId}&metric=${selected?.metric}`), enabled: Boolean(stationId && selected) });
  const points = series.data?.points || [];
  const values = points.map((point) => point.value);
  const unit = series.data?.unit || selected?.unit || '';
  const option = { tooltip: { trigger: 'axis' }, grid: { left: 48, right: 24, top: 20, bottom: 36 }, xAxis: { type: 'category', data: points.map((point) => point.ts.slice(5, 16).replace('T', ' ')) }, yAxis: { type: 'value', name: unit }, series: [{ type: 'line', smooth: true, symbol: 'none', data: values, areaStyle: { opacity: .12 }, lineStyle: { width: 2, color: '#0f6b87' }, itemStyle: { color: '#0f6b87' } }] };
  return <div className="page-wrap"><PageHeader title={kind === 'rain' ? '雨水情' : '安全监测'} description={kind === 'rain' ? '水位与雨量过程' : '渗流与变形'} extra={<Select value={stationId} onChange={setStationId} options={candidates.map((item: Station) => ({ value: item.id, label: item.name }))} placeholder="选择测站" style={{ minWidth: 180 }} />} />
    {!selected ? <Card><Empty description="暂无对应测站" /></Card> : <><Card title={`${selected.name} · ${selected.metric_label || selected.metric}`} extra={<Tag color="blue">单位 {unit}</Tag>}><ReactECharts option={option} style={{ height: 360 }} notMerge /></Card><Row gutter={[16, 16]} className="section-row">{[['最新值', values.at(-1)], ['最小值', values.length ? Math.min(...values) : undefined], ['最大值', values.length ? Math.max(...values) : undefined], ['样本数', values.length]].map(([title, value]) => <Col xs={12} xl={6} key={String(title)}><Card><Statistic title={title as string} value={value ?? '—'} suffix={typeof value === 'number' && title !== '样本数' ? unit : undefined} /></Card></Col>)}</Row></>}
  </div>;
}

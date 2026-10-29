import { ArrowLeftOutlined } from '@ant-design/icons';
import { Button, Empty, Space, Tag, Typography } from 'antd';
import ReactECharts from 'echarts-for-react';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime, reservoirTypeLabel } from '../../utils/display';
import type { Alarm, Overview, TimeSeries } from '../../types/api';

const levelMeta: Record<number, { color: string; label: string }> = {
  1: { color: '#ff6b6b', label: 'Ⅰ级' },
  2: { color: '#ffa94d', label: 'Ⅱ级' },
  3: { color: '#ffd43b', label: 'Ⅲ级' },
  4: { color: '#74c0fc', label: 'Ⅳ级' },
};

function fmt(value: number | null | undefined, unit = '') {
  if (value === null || value === undefined || !Number.isFinite(value)) return '暂无数据';
  return `${value.toFixed(2)}${unit ? ` ${unit}` : ''}`;
}

export function MeetingPage() {
  const { siteId, site, stations, stationsError } = useSite();
  const navigate = useNavigate();
  const [now, setNow] = useState(dayjs());
  const overview = useQuery({
    queryKey: ['meeting-overview', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<Overview>(`/api/dashboard/overview?site_id=${siteId}`),
    refetchInterval: 30_000,
  });
  const alarms = useQuery({
    queryKey: ['meeting-alarms', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<Alarm[]>(`/api/alarms?site_id=${siteId}&status=open&limit=6`),
    refetchInterval: 30_000,
  });
  const waterStation = stations.find((station) => ['water_level', 'water_level_up'].includes(station.metric));
  const rainStation = stations.find((station) => station.metric === 'rainfall');
  const end = dayjs();
  const start = end.subtract(24, 'hour');
  const waterSeries = useQuery({
    queryKey: ['meeting-water', siteId, waterStation?.id],
    enabled: Boolean(siteId && waterStation),
    queryFn: () => api<TimeSeries>(`/api/dashboard/timeseries?station_id=${waterStation!.id}&metric=${encodeURIComponent(waterStation!.metric)}&start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}&limit=2000`),
    refetchInterval: 60_000,
  });
  const rainSeries = useQuery({
    queryKey: ['meeting-rain', siteId, rainStation?.id],
    enabled: Boolean(siteId && rainStation),
    queryFn: () => api<TimeSeries>(`/api/dashboard/timeseries?station_id=${rainStation!.id}&metric=rainfall&start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}&limit=2000`),
    refetchInterval: 60_000,
  });

  useEffect(() => {
    const timer = window.setInterval(() => setNow(dayjs()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  if (!siteId || !site) {
    return <div className="meeting-shell"><Empty description="请先选择有权限的水库" /></div>;
  }
  const data = overview.data;
  const water = data?.latest_water_level?.value ?? null;
  const rain = data?.latest_rainfall?.value ?? null;
  const flood = site.flood_limit_level ?? null;
  const crest = site.crest_elevation ?? null;
  const offline = stations.filter((station) => station.online === false || (station.online === undefined && station.status !== 'online'));
  const waterPoints = (waterSeries.data?.points || []).filter((point) => Number.isFinite(point.value));
  const rainPoints = (rainSeries.data?.points || []).filter((point) => Number.isFinite(point.value));
  const maxWater = Math.max(...waterPoints.map((point) => point.value), ...(flood !== null ? [flood] : []));
  const chartOption = {
    animation: false,
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis' },
    legend: { top: 0, right: 8, textStyle: { color: '#a9c8d6' }, data: ['水位', '雨量'] },
    grid: { left: 10, right: 14, top: 38, bottom: 26, containLabel: true },
    xAxis: { type: 'time', axisLabel: { color: '#8fb3c4', hideOverlap: true, formatter: (value: number) => dayjs(value).format('HH:mm') }, axisLine: { lineStyle: { color: '#255267' } } },
    yAxis: [
      { type: 'value', name: '水位 m', scale: true, max: Number.isFinite(maxWater) ? Number((maxWater + 0.15).toFixed(2)) : undefined, axisLabel: { color: '#8fb3c4', formatter: (value: number) => value.toFixed(2) }, splitLine: { lineStyle: { color: 'rgba(90,160,190,.16)' } } },
      { type: 'value', name: '雨量 mm', min: 0, axisLabel: { color: '#8fb3c4', formatter: (value: number) => value.toFixed(1) }, splitLine: { show: false } },
    ],
    series: [
      { name: '水位', type: 'line', yAxisIndex: 0, showSymbol: waterPoints.length < 80, data: waterPoints.map((point) => [point.ts, point.value]), lineStyle: { width: 2.4, color: '#63d3e8' }, itemStyle: { color: '#63d3e8' }, areaStyle: { opacity: 0.12 }, markLine: flood !== null ? { silent: true, symbol: 'none', data: [{ yAxis: flood, lineStyle: { color: '#ffa94d', type: 'dashed' }, label: { color: '#ffa94d', position: 'insideEndTop', formatter: `汛限 ${flood.toFixed(2)}` } }] } : undefined },
      { name: '雨量', type: 'bar', yAxisIndex: 1, barMaxWidth: 8, data: rainPoints.map((point) => [point.ts, point.value]), itemStyle: { color: '#4d8fa8' } },
    ],
  };

  return (
    <div className="meeting-shell">
      <div className="meeting-top">
        <Space size={12}>
          <Button type="text" className="meeting-exit" icon={<ArrowLeftOutlined />} onClick={() => navigate('/overview')}>退出会商</Button>
          <Typography.Title level={2} className="meeting-title">{site.name} · 会商视图</Typography.Title>
          <Tag color="blue">{reservoirTypeLabel(site.reservoir_type)}水库</Tag>
        </Space>
        <Space size={16}>
          <Typography.Text className="meeting-muted">数据更新 {data?.latest_water_level ? formatBusinessTime(data.latest_water_level.ts) : '暂无数据'}</Typography.Text>
          <Typography.Text className="meeting-clock">{now.format('YYYY-MM-DD HH:mm')}</Typography.Text>
        </Space>
      </div>

      <div className="meeting-kpis">
        <div className="meeting-kpi"><span>当前水位</span><strong className={water !== null && flood !== null && water >= flood ? 'meeting-danger' : ''}>{fmt(water, 'm')}</strong><small>{water !== null && flood !== null ? (water >= flood ? `超汛限 ${(water - flood).toFixed(2)} m` : `低于汛限 ${(flood - water).toFixed(2)} m`) : '汛限未登记'}</small></div>
        <div className="meeting-kpi"><span>距坝顶</span><strong>{water !== null && crest !== null ? fmt(crest - water, 'm') : '暂无数据'}</strong><small>坝顶 {fmt(crest, 'm')}</small></div>
        <div className="meeting-kpi"><span>最新雨量</span><strong>{fmt(rain, 'mm')}</strong><small>{data?.latest_rainfall?.station_name || '暂无雨量站'}</small></div>
        <div className="meeting-kpi"><span>未闭环预警</span><strong className={data?.open_alarms ? 'meeting-danger' : ''}>{data?.open_alarms ?? '—'}</strong><small>{stationsError ? '测站状态加载失败' : stations.length === 0 ? '尚未接入测站' : offline.length ? `${offline.length} 个测站离线` : '测站全部在线'}</small></div>
      </div>

      <div className="meeting-main">
        <div className="meeting-card">
          <div className="meeting-card-title">24 小时水位与雨量 <span>虚线为汛限水位</span></div>
          {waterPoints.length || rainPoints.length ? <ReactECharts option={chartOption} style={{ height: 360, width: '100%' }} notMerge lazyUpdate /> : <Empty description="暂无有效观测" />}
        </div>
        <div className="meeting-card">
          <div className="meeting-card-title">未闭环预警 <span>按触发时间</span></div>
          <div className="meeting-alarms">
            {(alarms.data || []).map((alarm) => (
              <div className="meeting-alarm" key={alarm.id}>
                <Tag color={levelMeta[alarm.level]?.color}>{levelMeta[alarm.level]?.label || `${alarm.level}级`}</Tag>
                <div><strong>{alarm.message}</strong><small>{formatBusinessTime(alarm.triggered_at)} · {enumLabel(alarm.status)}</small></div>
              </div>
            ))}
            {!alarms.data?.length && <Empty description="当前没有未处置预警" />}
          </div>
        </div>
      </div>

      <div className="meeting-bottom">
        <div className="meeting-card">
          <div className="meeting-card-title">测站状态 <span>{stations.filter((station) => station.status === 'online').length}/{stations.length} 在线</span></div>
          <div className="meeting-stations">
            {stations.map((station) => (
              <div key={station.id} className={station.status === 'online' ? 'online' : 'offline'}><i /><span>{station.name}</span><small>{enumLabel(station.status || 'offline')}</small></div>
            ))}
          </div>
        </div>
        <div className="meeting-footnote">数据来自平台接入测站；未接入设备不显示为 0。会商视图复用值班数据，不构成专业洪水预报或调度依据。</div>
      </div>
    </div>
  );
}

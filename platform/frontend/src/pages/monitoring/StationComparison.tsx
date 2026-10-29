import ReactECharts from 'echarts-for-react';
import { Alert, Button, Card, Empty, Space, Tag, Typography } from 'antd';
import { useQueries } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { Station, TimeSeries } from '../../types/api';
import { enumLabel, formatBusinessTime, formatValue } from '../../utils/display';
import { stationSummary } from './comparison';
import './monitoring.css';

function riskRank(station: Station, flood: number | null, latest: number | undefined) {
  // 水位站按“是否超汛限、距汛限多少”排前面，其余指标保持原有顺序跟在后面。
  if (!['water_level', 'water_level_up'].includes(station.metric) || flood === null || latest === undefined) return Number.MAX_SAFE_INTEGER;
  return latest - flood;
}

export function StationComparison({ stations, siteId, hours, windowStart, windowEnd, flood, sortByRisk, latestObservationAt, latestObservationAgeMin, onWidenRange, onInspect }: {
  stations: Station[];
  siteId: number | null;
  hours: number;
  windowStart: string;
  windowEnd: string;
  flood: number | null;
  sortByRisk: boolean;
  latestObservationAt?: string | null;
  latestObservationAgeMin?: number | null;
  onWidenRange?: () => void;
  onInspect: (stationId: number) => void;
}) {
  const results = useQueries({ queries: stations.map((station) => ({
    queryKey: ['series', siteId, station.id, station.metric, hours, windowEnd],
    enabled: Boolean(siteId),
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      const params = new URLSearchParams({ station_id: String(station.id), metric: station.metric, start: windowStart, end: windowEnd, limit: '2000' });
      return api<TimeSeries>(`/api/dashboard/timeseries?${params}`, { signal });
    },
  })) });
  const entries = stations.map((station, index) => ({
    station,
    query: results[index],
    summary: stationSummary(results[index]?.data, station),
  }));
  const unitRanges = new Map<string, { min: number; max: number }>();
  entries.forEach(({ station, summary }) => {
    if (summary.min === undefined || summary.max === undefined) return;
    const key = `${station.metric}:${station.unit}`;
    const current = unitRanges.get(key);
    unitRanges.set(key, { min: Math.min(current?.min ?? summary.min, summary.min), max: Math.max(current?.max ?? summary.max, summary.max) });
  });
  if (!stations.length) return <Card><Empty description="暂无对应测站，接入后将在此同屏展示" /></Card>;
  // 无有效观测的站不再各占一张空卡片：折叠成一行标签，点开仍可进单站分析。
  const empty = entries.filter(({ query, summary }) => !query.isLoading && !query.isError && summary.points.length === 0);
  const visible = entries.filter((entry) => !empty.includes(entry));
  const ordered = sortByRisk
    ? [...visible].sort((a, b) => riskRank(a.station, flood, a.summary.latest?.value) - riskRank(b.station, flood, b.summary.latest?.value))
    : visible;
  return <section aria-label="全部测站同屏过程线" className="monitor-comparison">
    <div className="monitor-comparison-heading">
      <Typography.Text strong>全部测站 · {stations.length} 个</Typography.Text>
      <Typography.Text type="secondary">{sortByRisk ? '按超汛限程度排序：超限在前、距汛限越近越靠前' : '统一时间范围，相同指标与单位共用纵轴；点击“单站分析”查看质量与报文'}</Typography.Text>
    </div>
    {empty.length > 0 && (
      <div className={`monitor-station-empty${ordered.length === 0 ? ' is-all-empty' : ''}`} role="note">
        <Typography.Text type={ordered.length === 0 ? 'danger' : 'secondary'}>
          {ordered.length === 0
            ? `当前时间范围内没有任何有效观测${latestObservationAgeMin != null ? `，最近一次观测在 ${latestObservationAgeMin} 分钟前（${formatBusinessTime(latestObservationAt)}）` : '，也没有历史上报记录'}`
            : `当前时间范围无有效观测（${empty.length} 个）：`}
        </Typography.Text>
        {ordered.length === 0 && onWidenRange && <Button size="small" type="primary" onClick={onWidenRange}>切回 24 小时查看</Button>}
        <Space wrap size={4}>
          {empty.map(({ station }) => (
            <Tag key={station.id} onClick={() => onInspect(station.id)} className="monitor-station-empty-tag">{station.name}</Tag>
          ))}
        </Space>
      </div>
    )}
    <div className="monitor-station-grid">
      {ordered.map(({ station, query, summary }) => {
        const rain = station.metric === 'rainfall';
        const range = unitRanges.get(`${station.metric}:${station.unit}`);
        const decimals = station.decimals ?? (station.unit === 'mm' ? 1 : 2);
        const padding = range ? Math.max((range.max - range.min) * .12, 10 ** -decimals) : 0;
        const status = query.isError ? ['error', '加载失败'] : query.isLoading ? ['default', '加载中'] : !summary.points.length ? ['default', '无有效数据'] : summary.stale ? ['error', '数据超时'] : station.status !== 'online' ? ['warning', '设备离线'] : summary.possibleJump ? ['warning', '跳变待复核'] : ['success', '有有效观测'];
        const floodGap = flood !== null && ['water_level', 'water_level_up'].includes(station.metric) && summary.latest ? summary.latest.value - flood : null;
        const option = {
          animation: false,
          tooltip: { trigger: 'axis', valueFormatter: (value: unknown) => formatValue(value, decimals, station.unit) },
          grid: { left: 8, right: 12, top: 18, bottom: 24, containLabel: true },
          xAxis: { type: 'time', min: Date.parse(windowStart), max: Date.parse(windowEnd), splitNumber: 3, axisLabel: { hideOverlap: true, fontSize: 11, formatter: (value: number) => formatBusinessTime(new Date(value).toISOString()).slice(hours <= 24 ? 11 : 5) } },
          yAxis: { type: 'value', min: rain ? 0 : range ? range.min - padding : undefined, max: range ? range.max + padding : undefined, splitNumber: 3, axisLabel: { fontSize: 11, formatter: (value: number) => value.toFixed(decimals) }, splitLine: { lineStyle: { color: '#edf2f5' } } },
          series: [{ type: rain ? 'bar' : 'line', data: summary.data, showSymbol: summary.points.length < 16, connectNulls: false, smooth: false, lineStyle: { color: rain ? '#55a7bd' : '#0f6b87', width: 2 }, itemStyle: { color: rain ? '#55a7bd' : '#0f6b87' }, areaStyle: rain ? undefined : { opacity: .06 }, ...(flood !== null && ['water_level', 'water_level_up'].includes(station.metric) ? { markLine: { silent: true, symbol: 'none', label: { formatter: '汛限', position: 'insideEndTop' }, lineStyle: { color: '#d98b1f', type: 'dashed' }, data: [{ yAxis: flood }] } } : {}) }],
        };
        return <Card key={station.id} size="small" className="monitor-station-card" title={<div className="monitor-station-title"><span>{station.name}</span><Tag color={status[0]}>{status[1]}</Tag>{floodGap !== null && (floodGap >= 0 ? <Tag color="error">超限 {floodGap.toFixed(2)} m</Tag> : <Tag color={floodGap > -0.5 ? 'warning' : 'default'}>距汛限 {Math.abs(floodGap).toFixed(2)} m</Tag>)}</div>} extra={<Button size="small" type="link" aria-label={`单站分析 · ${station.name}`} onClick={() => onInspect(station.id)}>单站分析</Button>}>
          <div className="monitor-station-reading"><strong>{query.isError ? '读取失败' : query.isLoading ? '加载中' : formatValue(rain ? summary.total : summary.latest?.value, rain ? 1 : decimals)}</strong>{summary.latest && <span>{station.unit}</span>}<small>{rain ? `近 ${hours} 小时有效累计` : `${enumLabel(station.metric_label || station.metric)} · 最新值`}</small></div>
          {query.isError ? <Alert type="error" message="观测加载失败" action={<Button size="small" onClick={() => void query.refetch()}>重试</Button>} /> : query.isLoading ? <div className="monitor-chart-placeholder">正在读取该站观测…</div> : !summary.points.length ? <div className="monitor-chart-placeholder"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前时间范围暂无有效观测" /></div> : <div role="img" aria-label={`${station.name} ${enumLabel(station.metric)}过程线`}><ReactECharts option={option} style={{ height: 118, width: '100%' }} notMerge lazyUpdate opts={{ renderer: 'canvas' }} /></div>}
          <div className="monitor-station-range">{rain ? <span>最新时段 <b>{formatValue(summary.latest?.value, 1, station.unit)}</b></span> : <span>范围 <b>{summary.min === undefined ? '无有效观测' : `${formatValue(summary.min, decimals)} ～ ${formatValue(summary.max, decimals)} ${station.unit}`}</b></span>}<span>{summary.truncated ? `图示 ${summary.points.length}/${summary.sampleCount} 个样本` : `${summary.sampleCount} 个有效样本`}</span></div>
          <div className="monitor-station-time">{summary.latest ? `最后数据 ${formatBusinessTime(summary.latest.ts)}` : '尚无有效观测时间'}{summary.gaps > 0 && ` · 缺测间隔 ${summary.gaps} 处`}</div>
          {summary.truncated && <Typography.Text className="monitor-quality-note" type="warning">图示为最近部分样本{rain ? '，累计量按完整所选时段计算' : '，范围仅对应图示样本'}</Typography.Text>}
          {summary.possibleJump && <Typography.Text className="monitor-quality-note" type="warning">末点疑似跳变，保留原值待人工复核</Typography.Text>}
          {station.type === 'video' && <Space size={4}><Tag>视频水位</Tag><Typography.Text type="secondary">仅展示已确认入链观测</Typography.Text></Space>}
        </Card>;
      })}
    </div>
    <Typography.Paragraph className="monitor-data-note">{stations.some((station) => station.metric === 'rainfall') ? '雨量累计覆盖完整所选时段的有效观测；' : ''}过程线每站最多展示最近 2000 条，裁剪时在卡片标明。缺测处断开，不以零值补齐。</Typography.Paragraph>
  </section>;
}

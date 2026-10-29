import type { Station, TimeSeries } from '../../types/api';

export function businessTimestamp(value: string): number {
  const normalized = value.replace(' ', 'T');
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(normalized) ? normalized : `${normalized}+08:00`);
}

export function monitoringWindow(hours: number, now = Date.now()) {
  const end = Math.floor(now / 60_000) * 60_000;
  return { start: new Date(end - hours * 3_600_000).toISOString(), end: new Date(end).toISOString() };
}

export function monitoringStations(stations: Station[], siteId: number | null, kind: 'rain' | 'safety') {
  const metrics = kind === 'rain'
    ? ['water_level', 'water_level_up', 'water_level_down', 'flow', 'outflow_total', 'rainfall']
    : ['pore_pressure', 'displacement', 'seepage', 'temperature'];
  return stations.filter((station) => station.site_id === siteId && metrics.includes(station.metric))
    .sort((a, b) => Number(a.type === 'video') - Number(b.type === 'video') || metrics.indexOf(a.metric) - metrics.indexOf(b.metric) || a.id - b.id);
}

export function stationSummary(series: TimeSeries | undefined, station: Station, now = Date.now()) {
  const points = series?.station_id === station.id
    ? series.points.filter((point) => Number.isFinite(point.value) && Number.isFinite(businessTimestamp(point.ts)))
    : [];
  const latest = points.at(-1);
  const previous = points.at(-2);
  const interval = (station.expected_interval_minutes || 60) * 60_000;
  const gap = latest && previous ? businessTimestamp(latest.ts) - businessTimestamp(previous.ts) : 0;
  // 跳变仅提示，不替代数据库质量标记，也不擅自回退最新值。
  const possibleJump = Boolean(latest && previous && ['water_level', 'water_level_up', 'water_level_down'].includes(station.metric) && gap > 0 && gap <= interval * 2 && Math.abs(latest.value - previous.value) > 0.5);
  let min: number | undefined;
  let max: number | undefined;
  let total = 0;
  let gaps = 0;
  const data: [number, number | null][] = [];
  points.forEach((point, index) => {
    const time = businessTimestamp(point.ts);
    const preceding = index ? businessTimestamp(points[index - 1].ts) : null;
    if (preceding !== null && time - preceding > interval * 1.5) {
      data.push([preceding + interval, null]);
      gaps++;
    }
    data.push([time, point.value]);
    min = min === undefined ? point.value : Math.min(min, point.value);
    max = max === undefined ? point.value : Math.max(max, point.value);
    total += point.value;
  });
  const ageMinutes = latest ? Math.max(0, Math.floor((now - businessTimestamp(latest.ts)) / 60_000)) : null;
  const matched = series?.station_id === station.id ? series : undefined;
  const truncated = matched?.truncated ?? false;
  const windowTotal = station.metric === 'rainfall' && matched?.window_total !== undefined ? matched.window_total : truncated ? null : points.length ? total : null;
  return { points, data, latest, min, max, total: windowTotal, sampleCount: matched?.sample_count ?? points.length, truncated, gaps, possibleJump, ageMinutes, stale: ageMinutes !== null && ageMinutes > Math.max(30, interval / 60_000 * 2) };
}
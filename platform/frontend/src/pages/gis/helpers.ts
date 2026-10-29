import type { FeatureCollection } from 'geojson';
import type { Site } from '../../types/api';

export type StationSeriesPoint = { ts: string; value: number };

export type SnapshotStation = {
  id: number;
  code?: string;
  name: string;
  type?: string | null;
  metric: string;
  metric_label?: string | null;
  unit?: string | null;
  decimals?: number;
  lat?: number | null;
  lon?: number | null;
  value?: number | null;
  ts?: string | null;
  data_age_minutes?: number | null;
  status?: string | null;
  last_seen_at?: string | null;
  expected_interval_minutes?: number | null;
  tone?: string | null;
  source?: string | null;
  quality?: string | null;
  latest_sample_ts?: string | null;
  latest_sample_value?: number | null;
  latest_sample_quality?: string | null;
  quality_note?: string | null;
  series?: StationSeriesPoint[];
  /** 时间轴回放：值来自历史时刻，不代表当前在线状态。 */
  replay?: boolean;
};

export type SnapshotAlarm = {
  id: number;
  station_id: number | null;
  level: number;
  value: number | null;
  message: string;
  status: string;
  triggered_at: string;
};

export type GisPoint = {
  id: number;
  type: 'station' | 'camera' | 'risk' | 'hazard' | 'dike' | 'inspection';
  name: string;
  lat: number;
  lon: number;
  detail?: string;
};

export type StationState = 'danger' | 'warn' | 'quality' | 'offline' | 'stale' | 'no_data' | 'normal';

export const STATE_META: Record<StationState, { label: string; color: string; order: number }> = {
  danger: { label: '预警', color: '#bd3d39', order: 0 },
  warn: { label: '关注', color: '#d98b16', order: 1 },
  quality: { label: '数据质量', color: '#7a5fa8', order: 2 },
  offline: { label: '离线', color: '#6d7f8d', order: 3 },
  stale: { label: '数据超时', color: '#7f8f6b', order: 4 },
  no_data: { label: '无数据', color: '#9aa8b2', order: 5 },
  normal: { label: '正常', color: '#16876b', order: 6 },
};

export type CameraState = 'offline' | 'not_integrated';

export const CAMERA_META: Record<CameraState, { label: string; color: string }> = {
  offline: { label: '视频离线', color: '#6d7f8d' },
  not_integrated: { label: '视频未接入', color: '#5f7b86' },
};

const BUSINESS_OFFSET = '+08:00';

export function businessTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const input = value.trim();
  const normalized = /(Z|[+-]\d{2}:\d{2})$/i.test(input) ? input : `${input}${BUSINESS_OFFSET}`;
  const parsed = new Date(normalized);
  return Number.isFinite(parsed.getTime()) ? parsed.getTime() : null;
}

export function isCameraStation(station: Pick<SnapshotStation, 'metric' | 'type'>): boolean {
  return station.metric === 'video' || station.type === 'video';
}

export function cameraState(station: Pick<SnapshotStation, 'status'>): CameraState {
  return station.status && station.status !== 'online' ? 'offline' : 'not_integrated';
}

export function qualityLabel(quality: string | null | undefined): string {
  return {
    ok: '正常',
    suspect: '可疑',
    bad: '已剔除',
  }[quality || ''] || quality || '未知';
}

export function isQualityFallback(
  station: Pick<SnapshotStation, 'quality_note' | 'latest_sample_quality'>,
): boolean {
  if (station.quality_note) return true;
  const quality = station.latest_sample_quality;
  return quality !== null && quality !== undefined && quality !== 'ok';
}

export function dataAgeMinutes(station: Pick<SnapshotStation, 'ts' | 'data_age_minutes'>, now = Date.now()): number | null {
  if (typeof station.data_age_minutes === 'number' && Number.isFinite(station.data_age_minutes)) {
    return Math.max(0, Math.round(station.data_age_minutes));
  }
  const ts = businessTime(station.ts);
  if (ts === null) return null;
  return Math.max(0, Math.floor((now - ts) / 60_000));
}

export function stationState(station: SnapshotStation, now = Date.now()): StationState {
  // 回放看的是历史读数，既不判断当前在线状态，也不套用“数据超时”。
  if (station.replay) return station.value === null || station.value === undefined ? 'no_data' : 'normal';
  if (station.tone === 'danger') return 'danger';
  if (station.tone === 'warn') return 'warn';
  if (station.status && station.status !== 'online') return 'offline';
  if (station.value === null || station.value === undefined || !station.ts) return 'no_data';
  if (isQualityFallback(station)) return 'quality';
  const age = dataAgeMinutes(station, now);
  const expected = Math.max(1, station.expected_interval_minutes ?? 60);
  if (age !== null && age > Math.max(60, expected)) return 'stale';
  return 'normal';
}

export function formatReading(station: SnapshotStation): string {
  if (station.value === null || station.value === undefined) return '暂无读数';
  const decimals = Math.min(6, Math.max(0, station.decimals ?? 2));
  const value = Number(station.value).toFixed(decimals);
  const unit = station.unit && station.unit !== '-' ? ` ${station.unit}` : '';
  return `${value}${unit}`;
}

export function formatAge(minutes: number | null): string {
  if (minutes === null) return '暂无数据';
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前`;
  return `${Math.floor(minutes / (24 * 60))} 天前`;
}

export function overLimitText(value: number | null | undefined, floodLimit: number | null | undefined): { text: string; danger: boolean } {
  if (value === null || value === undefined) return { text: '暂无最新水位', danger: false };
  if (floodLimit === null || floodLimit === undefined) return { text: '汛限水位未登记', danger: false };
  const diff = value - floodLimit;
  if (diff > 0) return { text: `超汛限 ${diff.toFixed(2)} m`, danger: true };
  return { text: `低于汛限 ${Math.abs(diff).toFixed(2)} m`, danger: false };
}

export function isReservoirLevel(station: Pick<SnapshotStation, 'metric'>): boolean {
  return station.metric === 'water_level';
}

/** 只有库水位能和水库汛限比较；下游水位单独表达，避免把两个断面混成一个结论。 */
export function levelLimitText(
  station: SnapshotStation | null,
  floodLimit: number | null | undefined,
): { text: string; danger: boolean } {
  if (!station) return { text: '未接入水位站', danger: false };
  if (!isReservoirLevel(station)) return { text: '下游水位，不套用汛限', danger: false };
  return overLimitText(station.value, floodLimit);
}

export function primaryLevelStation(stations: SnapshotStation[]): SnapshotStation | null {
  return stations.find((station) => station.metric === 'water_level')
    || stations.find((station) => station.metric === 'water_level_down')
    || null;
}

export function reservoirLevelStation(stations: SnapshotStation[]): SnapshotStation | null {
  return stations.find((station) => station.metric === 'water_level') || null;
}

export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const radius = 6371.0088;
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * radius * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function formatDistance(km: number): string {
  if (km < 1) return `${Math.max(1, Math.round(km * 1000))} m`;
  return `${km.toFixed(1)} km`;
}

export function pathLengthKm(points: Array<{ lat: number; lon: number }>): number {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) total += distanceKm(points[index - 1], points[index]);
  return total;
}

/** 球面多边形面积；用于示意测量，不替代测绘成果。 */
export function polygonAreaKm2(points: Array<{ lat: number; lon: number }>): number {
  if (points.length < 3) return 0;
  const radius = 6371.0088;
  const toRad = (value: number) => (value * Math.PI) / 180;
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    sum += toRad(next.lon - current.lon) * (2 + Math.sin(toRad(current.lat)) + Math.sin(toRad(next.lat)));
  }
  return Math.abs((sum * radius * radius) / 2);
}

export function formatArea(km2: number): string {
  if (!Number.isFinite(km2) || km2 <= 0) return '0 m²';
  const squareMeters = km2 * 1_000_000;
  if (squareMeters < 10_000) return `${Math.max(1, Math.round(squareMeters))} m²`;
  if (km2 < 1) return `${(squareMeters / 10_000).toFixed(2)} 公顷`;
  return `${km2.toFixed(2)} km²`;
}

export type GeoBounds = { south: number; west: number; north: number; east: number };

export function withinBounds(point: { lat?: number | null; lon?: number | null }, bounds: GeoBounds): boolean {
  if (typeof point.lat !== 'number' || typeof point.lon !== 'number') return false;
  return point.lat >= bounds.south && point.lat <= bounds.north && point.lon >= bounds.west && point.lon <= bounds.east;
}

export function filterByBounds<T extends { lat?: number | null; lon?: number | null }>(rows: T[], bounds: GeoBounds): T[] {
  return rows.filter((row) => withinBounds(row, bounds));
}

export function nearestPoint(target: { lat: number; lon: number }, points: GisPoint[]): { point: GisPoint; km: number } | null {
  let best: { point: GisPoint; km: number } | null = null;
  for (const point of points) {
    const km = distanceKm(target, point);
    if (!best || km < best.km) best = { point, km };
  }
  return best;
}

export function stationPoints(stations: SnapshotStation[]): GisPoint[] {
  return stations
    .filter((station) => typeof station.lat === 'number' && typeof station.lon === 'number')
    .map((station) => ({ id: station.id, type: 'station' as const, name: station.name, lat: station.lat as number, lon: station.lon as number }));
}

export function clusterPoints<T extends { lat: number; lon: number }>(
  points: T[],
  radiusKm: number,
): Array<{ key: string; lat: number; lon: number; items: T[] }> {
  if (radiusKm <= 0) {
    const groups = new Map<string, { key: string; lat: number; lon: number; items: T[] }>();
    for (const point of points) {
      const key = `${point.lat.toFixed(6)},${point.lon.toFixed(6)}`;
      const group = groups.get(key);
      if (group) group.items.push(point);
      else groups.set(key, { key, lat: point.lat, lon: point.lon, items: [point] });
    }
    return Array.from(groups.values());
  }
  const clusters: Array<{ key: string; lat: number; lon: number; items: T[] }> = [];
  for (const point of points) {
    const target = clusters.find((cluster) => distanceKm(cluster, point) <= radiusKm);
    if (!target) {
      clusters.push({ key: `cluster-${clusters.length}`, lat: point.lat, lon: point.lon, items: [point] });
      continue;
    }
    target.items.push(point);
    target.lat = target.items.reduce((sum, item) => sum + item.lat, 0) / target.items.length;
    target.lon = target.items.reduce((sum, item) => sum + item.lon, 0) / target.items.length;
  }
  return clusters;
}

/**
 * 坝区对象本来就在 1 km 内，低缩放用 3 km 聚合会把整座库压成一个点。
 * 单库 30 个以内对象直接展示；对象更多时再按缩放逐级放宽。
 */
export function clusterRadiusKm(zoom: number, objectCount: number): number {
  if (objectCount <= 30) return 0;
  if (zoom < 14) return 2;
  if (zoom < 15) return 0.6;
  if (zoom < 16) return 0.08;
  return 0;
}

export function searchStations(stations: SnapshotStation[], query: string): SnapshotStation[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return stations;
  return stations.filter((station) => [station.name, station.code, station.metric_label, station.metric]
    .some((value) => String(value ?? '').toLocaleLowerCase().includes(needle)));
}

export type GisObjectKind = 'station' | 'camera' | 'risk' | 'dike' | 'inspection' | 'hazard';

export const OBJECT_KIND_LABEL: Record<GisObjectKind, string> = {
  station: '测点',
  camera: '视频点',
  risk: '危险源',
  dike: '堤防',
  inspection: '巡查点',
  hazard: '隐患',
};

export type SearchObject = {
  key: string;
  kind: GisObjectKind;
  id: number;
  name: string;
  subtitle?: string;
  lat?: number | null;
  lon?: number | null;
};

export function searchObjects(objects: SearchObject[], query: string): SearchObject[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  return objects.filter((object) => [
    object.name,
    object.subtitle,
    OBJECT_KIND_LABEL[object.kind],
  ].some((value) => String(value ?? '').toLocaleLowerCase().includes(needle)));
}

export function riskStatusMeta(status: string): { label: string; color: string } {
  return {
    open: { label: '未闭环', color: 'red' },
    controlled: { label: '已管控', color: 'gold' },
    closed: { label: '已关闭', color: 'default' },
  }[status] || { label: status || '未分级', color: 'default' };
}

export function isActiveRisk(risk: { status: string }): boolean {
  return risk.status !== 'closed';
}

export function hazardSeverityMeta(severity: string): { label: string; color: string } {
  return {
    critical: { label: '重大', color: '#bd3d39' },
    high: { label: '较大', color: '#d98b16' },
    medium: { label: '一般', color: '#c9a227' },
    low: { label: '较低', color: '#16876b' },
  }[severity] || { label: severity || '未分级', color: '#6d7f8d' };
}

export type StationFilter = 'all' | 'attention' | 'data' | 'offline' | 'normal';

export const STATION_FILTERS: Array<{ value: StationFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'attention', label: '预警关注' },
  { value: 'data', label: '数据异常' },
  { value: 'offline', label: '离线' },
  { value: 'normal', label: '正常' },
];

export function stationMatchesFilter(station: SnapshotStation, filter: StationFilter): boolean {
  if (filter === 'all') return true;
  const state = stationState(station);
  if (filter === 'attention') return state === 'danger' || state === 'warn';
  if (filter === 'data') return state === 'offline' || state === 'quality' || state === 'stale' || state === 'no_data';
  if (filter === 'offline') return state === 'offline';
  return state === 'normal';
}

export function metricOptions(stations: SnapshotStation[]): Array<{ metric: string; label: string; count: number }> {
  const groups = new Map<string, { metric: string; label: string; count: number }>();
  for (const station of stations) {
    if (isCameraStation(station)) continue;
    const current = groups.get(station.metric);
    if (current) current.count += 1;
    else groups.set(station.metric, { metric: station.metric, label: station.metric_label || station.metric, count: 1 });
  }
  return Array.from(groups.values());
}

export function formatSeriesSpan(series: StationSeriesPoint[] | undefined): string {
  const times = (series || [])
    .map((point) => businessTime(point.ts))
    .filter((value): value is number => value !== null);
  if (times.length < 2) return '采样点不足';
  const hours = (Math.max(...times) - Math.min(...times)) / 3_600_000;
  if (hours < 1) return `近 ${Math.max(1, Math.round(hours * 60))} 分钟`;
  if (hours < 24) return `近 ${hours.toFixed(1)} 小时`;
  return `近 ${(hours / 24).toFixed(1)} 天`;
}

export type SparklineGeometry = {
  width: number;
  height: number;
  path: string;
  area: string;
  points: Array<{ x: number; y: number; value: number; time: number }>;
  min: number;
  max: number;
  thresholdY: number | null;
};

export function sparklineGeometry(
  series: StationSeriesPoint[] | undefined,
  options: { width?: number; height?: number; padding?: number; threshold?: number | null } = {},
): SparklineGeometry | null {
  const width = options.width ?? 260;
  const height = options.height ?? 64;
  const padding = options.padding ?? 6;
  const valid = (series || [])
    .map((point) => ({ value: Number(point.value), time: businessTime(point.ts) }))
    .filter((point): point is { value: number; time: number } => Number.isFinite(point.value) && point.time !== null)
    .sort((a, b) => a.time - b.time);
  if (valid.length < 2) return null;

  const values = valid.map((point) => point.value);
  const dataMin = Math.min(...values);
  const dataMax = Math.max(...values);
  const threshold = typeof options.threshold === 'number' && Number.isFinite(options.threshold) ? options.threshold : null;
  let low = threshold === null ? dataMin : Math.min(dataMin, threshold);
  let high = threshold === null ? dataMax : Math.max(dataMax, threshold);
  if (high - low < 1e-9) {
    low -= 1;
    high += 1;
  } else {
    const pad = (high - low) * 0.08;
    low -= pad;
    high += pad;
  }

  const firstTime = valid[0].time;
  const lastTime = valid[valid.length - 1].time;
  const span = lastTime - firstTime;
  const innerWidth = width - padding * 2;
  const innerHeight = height - padding * 2;
  const points = valid.map((point, index) => {
    const x = span > 0 ? padding + ((point.time - firstTime) / span) * innerWidth : padding + (index / (valid.length - 1)) * innerWidth;
    const y = padding + ((high - point.value) / (high - low)) * innerHeight;
    return { x, y, value: point.value, time: point.time };
  });
  const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ');
  const area = `${path} L${points[points.length - 1].x.toFixed(2)},${(height - padding).toFixed(2)} L${points[0].x.toFixed(2)},${(height - padding).toFixed(2)} Z`;
  const thresholdY = threshold === null ? null : padding + ((high - threshold) / (high - low)) * innerHeight;
  return { width, height, path, area, points, min: dataMin, max: dataMax, thresholdY };
}

export function alarmLevelMeta(level: number): { label: string; color: string } {
  return {
    1: { label: 'Ⅰ级', color: 'red' },
    2: { label: 'Ⅱ级', color: 'orange' },
    3: { label: 'Ⅲ级', color: 'gold' },
    4: { label: 'Ⅳ级', color: 'blue' },
  }[level] || { label: `${level} 级`, color: 'default' };
}

export function alarmsForStation(alarms: SnapshotAlarm[], stationId: number): SnapshotAlarm[] {
  return alarms.filter((alarm) => alarm.station_id === stationId);
}

export type BasemapEntry = {
  id: string;
  name: string;
  bbox: [number, number, number, number];
  file: string;
  attribution?: string;
};

export type BasemapManifest = { basemaps: BasemapEntry[] };

export function basemapForSite(manifest: BasemapManifest | undefined, site: Site | null): BasemapEntry | null {
  if (!manifest || !site || typeof site.lon !== 'number' || typeof site.lat !== 'number') return null;
  return manifest.basemaps.find((entry) => {
    const [west, south, east, north] = entry.bbox;
    return site.lon! >= west && site.lon! <= east && site.lat! >= south && site.lat! <= north;
  }) || null;
}

export type BasemapData = FeatureCollection & { attribution?: string; name?: string };

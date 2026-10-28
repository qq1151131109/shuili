import type { FeatureCollection } from 'geojson';
import type { Site } from '../../types/api';

export type SnapshotStation = {
  id: number;
  code?: string;
  name: string;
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
  type: 'station' | 'risk' | 'dike' | 'inspection';
  name: string;
  lat: number;
  lon: number;
  detail?: string;
};

export type StationState = 'danger' | 'warn' | 'offline' | 'stale' | 'no_data' | 'normal';

export const STATE_META: Record<StationState, { label: string; color: string; order: number }> = {
  danger: { label: '预警', color: '#bd3d39', order: 0 },
  warn: { label: '关注', color: '#d98b16', order: 1 },
  offline: { label: '离线', color: '#6d7f8d', order: 2 },
  stale: { label: '数据超时', color: '#7f8f6b', order: 3 },
  no_data: { label: '无数据', color: '#9aa8b2', order: 4 },
  normal: { label: '正常', color: '#16876b', order: 5 },
};

const BUSINESS_OFFSET = '+08:00';

export function businessTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const input = value.trim();
  const normalized = /(Z|[+-]\d{2}:\d{2})$/i.test(input) ? input : `${input}${BUSINESS_OFFSET}`;
  const parsed = new Date(normalized);
  return Number.isFinite(parsed.getTime()) ? parsed.getTime() : null;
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
  if (station.tone === 'danger') return 'danger';
  if (station.tone === 'warn') return 'warn';
  if (station.status && station.status !== 'online') return 'offline';
  if (station.value === null || station.value === undefined || !station.ts) return 'no_data';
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

export function primaryLevelStation(stations: SnapshotStation[]): SnapshotStation | null {
  return stations.find((station) => station.metric === 'water_level')
    || stations.find((station) => station.metric === 'water_level_down')
    || null;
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

export function searchStations(stations: SnapshotStation[], query: string): SnapshotStation[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return stations;
  return stations.filter((station) => [station.name, station.code, station.metric_label, station.metric]
    .some((value) => String(value ?? '').toLocaleLowerCase().includes(needle)));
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

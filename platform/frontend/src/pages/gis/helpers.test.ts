import { describe, expect, it } from 'vitest';
import type { Site } from '../../types/api';
import {
  alarmsForStation,
  basemapForSite,
  clusterPoints,
  dataAgeMinutes,
  distanceKm,
  formatDistance,
  formatReading,
  nearestPoint,
  overLimitText,
  primaryLevelStation,
  searchStations,
  stationPoints,
  stationState,
  type SnapshotAlarm,
  type SnapshotStation,
} from './helpers';

const station = (overrides: Partial<SnapshotStation> = {}): SnapshotStation => ({
  id: 1,
  code: 'QS-WL-UP',
  name: '上游水位站',
  metric: 'water_level',
  metric_label: '水位',
  unit: 'm',
  decimals: 2,
  lat: 30.25,
  lon: 119.795,
  value: 185.12,
  ts: '2026-10-28T15:00:00',
  data_age_minutes: 2,
  status: 'online',
  expected_interval_minutes: 60,
  tone: 'normal',
  ...overrides,
});

const site = (overrides: Partial<Site> = {}): Site => ({
  id: 1,
  code: 'QS001',
  name: '青山水库',
  lon: 119.798611,
  lat: 30.2475,
  flood_limit_level: 185,
  ...overrides,
});

describe('一张图空间语义', () => {
  it('告警优先于离线和数据超时', () => {
    expect(stationState(station({ tone: 'danger', status: 'offline', data_age_minutes: 600 }))).toBe('danger');
    expect(stationState(station({ tone: 'warn', data_age_minutes: 600 }))).toBe('warn');
  });

  it('离线、无读数、超时、正常分别表达', () => {
    expect(stationState(station({ status: 'offline' }))).toBe('offline');
    expect(stationState(station({ value: null }))).toBe('no_data');
    expect(stationState(station({ data_age_minutes: 90 }))).toBe('stale');
    expect(stationState(station({ data_age_minutes: 30 }))).toBe('normal');
  });

  it('缺少 data_age_minutes 时按上海业务时间计算', () => {
    const now = Date.parse('2026-10-28T15:10:00+08:00');
    expect(dataAgeMinutes({ ts: '2026-10-28T15:00:00' }, now)).toBe(10);
    expect(dataAgeMinutes({ ts: '2026-10-28T07:00:00Z' }, now)).toBe(10);
    expect(dataAgeMinutes({ ts: null }, now)).toBeNull();
  });

  it('超汛限文案带方向和数值', () => {
    expect(overLimitText(185.12, 185)).toEqual({ text: '超汛限 0.12 m', danger: true });
    expect(overLimitText(184.88, 185)).toEqual({ text: '低于汛限 0.12 m', danger: false });
    expect(overLimitText(185, null).text).toBe('汛限水位未登记');
    expect(overLimitText(null, 185).text).toBe('暂无最新水位');
  });

  it('优先取上游水位站作为当前水位', () => {
    const down = station({ id: 2, metric: 'water_level_down', name: '下游水位站' });
    expect(primaryLevelStation([down, station()])?.name).toBe('上游水位站');
    expect(primaryLevelStation([down])?.name).toBe('下游水位站');
    expect(primaryLevelStation([])).toBeNull();
  });

  it('读数按小数位和单位格式化，空值不写成 0', () => {
    expect(formatReading(station())).toBe('185.12 m');
    expect(formatReading(station({ value: null }))).toBe('暂无读数');
    expect(formatReading(station({ unit: '-', value: null }))).toBe('暂无读数');
    expect(formatReading(station({ value: 37.9, decimals: 0, unit: '%' }))).toBe('38 %');
  });

  it('距离与最近对象使用球面距离', () => {
    const base = { lat: 30.2475, lon: 119.798611 };
    const near = { lat: 30.2485, lon: 119.798611 };
    expect(distanceKm(base, near)).toBeCloseTo(0.111, 2);
    expect(formatDistance(0.35)).toBe('350 m');
    expect(formatDistance(2.34)).toBe('2.3 km');
    const points = stationPoints([
      station({ id: 10, lat: 30.2485, lon: 119.798611, name: '坝顶雨量站' }),
      station({ id: 11, lat: 30.26, lon: 119.81, name: '远处站' }),
    ]);
    expect(nearestPoint(base, points)?.point.name).toBe('坝顶雨量站');
    expect(nearestPoint(base, [])).toBeNull();
  });

  it('同坐标测点聚合成一个位置', () => {
    const groups = clusterPoints([
      { id: 1, lat: 30.25, lon: 119.8 },
      { id: 2, lat: 30.25, lon: 119.8 },
      { id: 3, lat: 30.26, lon: 119.81 },
    ], 0);
    expect(groups).toHaveLength(2);
    expect(groups[0].items).toHaveLength(2);
  });

  it('低缩放级别把坝区对象聚成一个气泡，放大后再拆开', () => {
    const rows = [
      { id: 1, lat: 30.248, lon: 119.799 },
      { id: 2, lat: 30.249, lon: 119.8 },
      { id: 3, lat: 30.244, lon: 119.803 },
    ];
    expect(clusterPoints(rows, 3)).toHaveLength(1);
    expect(clusterPoints(rows, 3)[0].items).toHaveLength(3);
    expect(clusterPoints(rows, 0)).toHaveLength(3);
  });

  it('搜索匹配名称、编码、指标中文名', () => {
    const rows = [station(), station({ id: 2, name: '渗压计1', code: 'QS-PZ-01', metric: 'pore_pressure', metric_label: '渗压' })];
    expect(searchStations(rows, '渗压')).toHaveLength(1);
    expect(searchStations(rows, 'QS-WL')).toHaveLength(1);
    expect(searchStations(rows, '不存在')).toHaveLength(0);
    expect(searchStations(rows, '  ')).toHaveLength(2);
  });

  it('告警按测站过滤', () => {
    const alarms: SnapshotAlarm[] = [
      { id: 1, station_id: 1, level: 2, value: 185.12, message: '超汛限', status: 'open', triggered_at: '' },
      { id: 2, station_id: 2, level: 3, value: 118, message: '渗压', status: 'acked', triggered_at: '' },
    ];
    expect(alarmsForStation(alarms, 1)).toHaveLength(1);
    expect(alarmsForStation(alarms, 9)).toHaveLength(0);
  });

  it('只有站点落在底图范围内才使用库区底图', () => {
    const manifest = { basemaps: [{ id: 'qingshan', name: '青山湖', bbox: [119.73, 30.2, 119.84, 30.29] as [number, number, number, number], file: '/geo/qingshan.geojson' }] };
    expect(basemapForSite(manifest, site())?.id).toBe('qingshan');
    expect(basemapForSite(manifest, site({ lon: 120.5, lat: 30.5 }))).toBeNull();
    expect(basemapForSite(undefined, site())).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import type { Site } from '../../types/api';
import {
  alarmsForStation,
  basemapForSite,
  cameraState,
  clusterPoints,
  clusterRadiusKm,
  dataAgeMinutes,
  distanceKm,
  filterByBounds,
  formatArea,
  formatDistance,
  formatReading,
  formatSeriesSpan,
  hazardSeverityMeta,
  isActiveRisk,
  isCameraStation,
  levelLimitText,
  metricOptions,
  nearestPoint,
  overLimitText,
  pathLengthKm,
  polygonAreaKm2,
  primaryLevelStation,
  riskStatusMeta,
  searchObjects,
  searchStations,
  sparklineGeometry,
  stationMatchesFilter,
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

  it('视频点单独表达未接入，不混入测点数据异常', () => {
    const camera = station({ id: 9, name: '坝顶视频监控', metric: 'video', type: 'video', value: null, ts: null, status: 'online' });
    expect(isCameraStation(camera)).toBe(true);
    expect(cameraState(camera)).toBe('not_integrated');
    expect(cameraState({ status: 'offline' })).toBe('offline');
    expect(isCameraStation(station())).toBe(false);
    expect(metricOptions([station(), camera])).toEqual([{ metric: 'water_level', label: '水位', count: 1 }]);
  });

  it('最新样本被剔除时显示数据质量，而不是正常绿点', () => {
    const rejected = station({ quality_note: '最新上报数据被标记为剔除，当前展示上一有效值', latest_sample_quality: 'bad' });
    expect(stationState(rejected)).toBe('quality');
    expect(stationState(station({ value: null, quality_note: '最新上报数据被标记为剔除' }))).toBe('no_data');
    expect(stationState(station({ latest_sample_quality: 'ok' }))).toBe('normal');
  });

  it('下游水位不套用水库汛限', () => {
    const down = station({ metric: 'water_level_down', name: '下游水位站', value: 68.2 });
    expect(levelLimitText(down, 185)).toEqual({ text: '下游水位，不套用汛限', danger: false });
    expect(levelLimitText(station(), 185).danger).toBe(true);
    expect(levelLimitText(null, 185).text).toBe('未接入水位站');
  });

  it('对象少时不聚合，对象多时按缩放逐级聚合', () => {
    expect(clusterRadiusKm(14, 8)).toBe(0);
    expect(clusterRadiusKm(14, 25)).toBe(0);
    expect(clusterRadiusKm(13, 31)).toBe(2);
    expect(clusterRadiusKm(14, 31)).toBe(0.6);
    expect(clusterRadiusKm(15, 31)).toBe(0.08);
    expect(clusterRadiusKm(16, 31)).toBe(0);
  });

  it('统一搜索覆盖测点、视频点、危险源、堤防、巡查点和隐患', () => {
    const objects = [
      { key: 'station-1', kind: 'station' as const, id: 1, name: '上游水位站', subtitle: 'QS-WL-UP · 水位' },
      { key: 'camera-9', kind: 'camera' as const, id: 9, name: '坝顶视频监控', subtitle: 'QS-VIDEO-01' },
      { key: 'risk-2', kind: 'risk' as const, id: 2, name: '下游坝坡滑坡', subtitle: '重大 · 大坝下游' },
      { key: 'dike-3', kind: 'dike' as const, id: 3, name: '左岸堤防 0+000~0+800', subtitle: '土堤 · 4 级' },
      { key: 'inspection-4', kind: 'inspection' as const, id: 4, name: '堤防 0+600', subtitle: 'P-07' },
      { key: 'hazard-5', kind: 'hazard' as const, id: 5, name: '坝脚渗水', subtitle: '较大 · 未闭环' },
    ];
    expect(searchObjects(objects, '水位')).toHaveLength(1);
    expect(searchObjects(objects, '视频')).toHaveLength(1);
    expect(searchObjects(objects, '堤防')).toHaveLength(2);
    expect(searchObjects(objects, '渗水')).toHaveLength(1);
    expect(searchObjects(objects, '不存在')).toHaveLength(0);
    expect(searchObjects(objects, '  ')).toHaveLength(0);
  });

  it('危险源只把已关闭视为闭环，状态文案可读', () => {
    expect(isActiveRisk({ status: 'open' })).toBe(true);
    expect(isActiveRisk({ status: 'controlled' })).toBe(true);
    expect(isActiveRisk({ status: 'closed' })).toBe(false);
    expect(riskStatusMeta('controlled').label).toBe('已管控');
    expect(hazardSeverityMeta('critical').label).toBe('重大');
  });

  it('测点快捷筛选与状态语义一致', () => {
    expect(stationMatchesFilter(station(), 'all')).toBe(true);
    expect(stationMatchesFilter(station({ tone: 'danger' }), 'attention')).toBe(true);
    expect(stationMatchesFilter(station({ status: 'offline' }), 'data')).toBe(true);
    expect(stationMatchesFilter(station({ status: 'offline' }), 'offline')).toBe(true);
    expect(stationMatchesFilter(station({ latest_sample_quality: 'bad', quality_note: '回退' }), 'data')).toBe(true);
    expect(stationMatchesFilter(station(), 'normal')).toBe(true);
  });

  it('测距和测面使用球面计算，面积有可读单位', () => {
    const a = { lat: 30.2475, lon: 119.798611 };
    const b = { lat: 30.2475, lon: 119.808611 };
    expect(pathLengthKm([a, b])).toBeCloseTo(0.962, 2);
    const square = [
      { lat: 30.2475, lon: 119.798611 },
      { lat: 30.2475, lon: 119.808611 },
      { lat: 30.2575, lon: 119.808611 },
      { lat: 30.2575, lon: 119.798611 },
    ];
    expect(polygonAreaKm2(square)).toBeCloseTo(1.07, 1);
    expect(formatArea(0.0002)).toBe('200 m²');
    expect(formatArea(0.02)).toBe('2.00 公顷');
    expect(formatArea(1.234)).toBe('1.23 km²');
    expect(polygonAreaKm2([a, b])).toBe(0);
  });

  it('框选范围按经纬度边界过滤对象', () => {
    const bounds = { south: 30.24, west: 119.79, north: 30.25, east: 119.80 };
    expect(filterByBounds([station(), station({ id: 2, lat: 30.3, lon: 119.9 })], bounds)).toHaveLength(1);
  });

  it('过程线几何包含阈值线、面积和最小最大读数', () => {
    const series = [
      { ts: '2026-10-28T12:00:00', value: 184.8 },
      { ts: '2026-10-28T13:00:00', value: 185.2 },
      { ts: '2026-10-28T14:00:00', value: 185.6 },
    ];
    const geometry = sparklineGeometry(series, { width: 260, height: 64, threshold: 185 });
    expect(geometry).not.toBeNull();
    expect(geometry!.path.startsWith('M')).toBe(true);
    expect(geometry!.area.endsWith('Z')).toBe(true);
    expect(geometry!.min).toBe(184.8);
    expect(geometry!.max).toBe(185.6);
    expect(geometry!.thresholdY).toBeGreaterThan(0);
    expect(geometry!.thresholdY).toBeLessThan(64);
    expect(formatSeriesSpan(series)).toBe('近 2.0 小时');
    expect(sparklineGeometry([{ ts: '2026-10-28T12:00:00', value: 1 }])).toBeNull();
  });
});

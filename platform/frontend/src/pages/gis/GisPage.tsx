import {
  AimOutlined,
  BorderOutlined,
  ColumnWidthOutlined,
  DragOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Empty,
  Input,
  List,
  Popover,
  Row,
  Segmented,
  Slider,
  Space,
  Spin,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import type { DikeSegment, Hazard, InspectionPoint, InspectionTrackPoint, RiskSource, Station } from '../../types/api';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import { GisMap, type LayerKey, type LocatedHazard, type MapTool } from './GisMap';
import {
  CAMERA_META,
  OBJECT_KIND_LABEL,
  STATION_FILTERS,
  STATE_META,
  alarmLevelMeta,
  alarmsForStation,
  basemapForSite,
  cameraState,
  dataAgeMinutes,
  distanceKm,
  formatAge,
  formatDistance,
  formatReading,
  hazardSeverityMeta,
  isActiveRisk,
  isCameraStation,
  isReservoirLevel,
  levelLimitText,
  metricOptions,
  primaryLevelStation,
  reservoirLevelStation,
  riskStatusMeta,
  searchObjects,
  stationMatchesFilter,
  stationState,
  type BasemapData,
  type BasemapManifest,
  type SearchObject,
  type SnapshotAlarm,
  type SnapshotStation,
  type StationFilter,
} from './helpers';

type LatLon = [number, number];
type FocusTarget = { kind: 'site' | 'station' | 'camera' | 'risk' | 'hazard' | 'dike' | 'inspection'; id?: number; nonce: number };

type TwinSnapshot = {
  site: { id: number; name: string };
  generated_at: string;
  stations: SnapshotStation[];
  alarms: SnapshotAlarm[];
};

type MeasurementRow = { id: number; ts: string; value: number; quality: string };

type ReplayStation = {
  station_id: number;
  name: string;
  metric: string;
  unit: string;
  value: number | null;
  ts: string | null;
  quality: string | null;
  found: boolean;
  lag_minutes: number | null;
};

type ReplayState = {
  site_id: number;
  at: string;
  window_hours: number;
  available: boolean;
  stations: ReplayStation[];
  reason: string | null;
  note: string;
};

/** 时间轴回放窗口：最近 24 小时，10 分钟一档。 */
const REPLAY_HOURS = 24;
const REPLAY_STEP_MINUTES = 10;

const REGIONAL_BBOX: [number, number, number, number] = [117.78, 29.48, 120.75, 30.84];

function hasCoordinate(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function toSnapshotStation(station: Station): SnapshotStation {
  return {
    id: station.id,
    code: station.code,
    name: station.name,
    type: station.type,
    metric: station.metric,
    metric_label: station.metric_label,
    unit: station.unit,
    decimals: station.decimals,
    lat: station.lat,
    lon: station.lon,
    status: station.status,
    last_seen_at: station.last_seen_at,
    expected_interval_minutes: station.expected_interval_minutes,
    value: null,
    ts: null,
    source: '测站档案（读数不可用）',
  };
}

function inBbox(lon: number, lat: number, bbox: [number, number, number, number]): boolean {
  return lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3];
}

function stateCounts(stations: SnapshotStation[]) {
  const counts = { danger: 0, warn: 0, quality: 0, offline: 0, stale: 0, no_data: 0, normal: 0 };
  for (const station of stations) counts[stationState(station)] += 1;
  return counts;
}

function riskMeta(level: string): { label: string; color: string } {
  return {
    major: { label: '重大', color: '#bd3d39' },
    high: { label: '较大', color: '#d98b16' },
    medium: { label: '一般', color: '#c9a227' },
    low: { label: '较低', color: '#16876b' },
  }[level] || { label: level || '未分级', color: '#6d7f8d' };
}

function statusLabel(status: string): string {
  return { open: '未处置', acked: '已确认', closed: '已关闭' }[status] || status;
}

function Kpi({ label, value, note, error, loading, tone }: {
  label: string;
  value: string | number;
  note: string;
  error?: boolean;
  loading?: boolean;
  tone?: 'danger' | 'warn';
}) {
  return (
    <div className={`gis-kpi${tone ? ` is-${tone}` : ''}`}>
      <span>{label}</span>
      <strong>{loading ? '…' : error ? '—' : value}</strong>
      <small>{error ? '读取失败' : loading ? '加载中' : note}</small>
    </div>
  );
}

function LoadingRow({ message }: { message: string }) {
  return <div className="gis-loading"><Spin size="small" /> {message}</div>;
}

function ErrorRow({ message, retry }: { message: string; retry: () => void }) {
  return <Alert type="error" showIcon message={message} action={<Button size="small" onClick={retry}>重试</Button>} />;
}

function LayerPanel({
  layers,
  onLayers,
  metrics,
  selectedMetrics,
  onMetrics,
  stateFilter,
  onStateFilter,
  visibleCount,
  totalCount,
  trackCount,
  hazardCount,
  onReset,
}: {
  layers: Record<LayerKey, boolean>;
  onLayers: (layers: Record<LayerKey, boolean>) => void;
  metrics: Array<{ metric: string; label: string; count: number }>;
  selectedMetrics: string[];
  onMetrics: (metrics: string[]) => void;
  stateFilter: StationFilter;
  onStateFilter: (filter: StationFilter) => void;
  visibleCount: number;
  totalCount: number;
  trackCount: number;
  hazardCount: number;
  onReset: () => void;
}) {
  const toggle = (key: LayerKey, checked: boolean) => onLayers({ ...layers, [key]: checked });
  return (
    <div className="gis-layer-panel">
      <section>
        <b>对象图层</b>
        <div className="gis-layer-grid">
          <Checkbox checked={layers.stations} onChange={(event) => toggle('stations', event.target.checked)}>监测点</Checkbox>
          <Checkbox checked={layers.cameras} onChange={(event) => toggle('cameras', event.target.checked)}>视频点</Checkbox>
          <Checkbox checked={layers.risks} onChange={(event) => toggle('risks', event.target.checked)}>危险源</Checkbox>
          <Checkbox checked={layers.hazards} onChange={(event) => toggle('hazards', event.target.checked)}>隐患 {hazardCount > 0 ? `(${hazardCount})` : ''}</Checkbox>
          <Checkbox checked={layers.dikes} onChange={(event) => toggle('dikes', event.target.checked)}>堤防</Checkbox>
          <Checkbox checked={layers.inspections} onChange={(event) => toggle('inspections', event.target.checked)}>巡查点</Checkbox>
          <Checkbox checked={layers.tracks} onChange={(event) => toggle('tracks', event.target.checked)}>巡查轨迹 {trackCount > 0 ? `(${trackCount})` : ''}</Checkbox>
        </div>
      </section>
      <section>
        <b>测点类型</b>
        {metrics.length === 0 ? <small className="muted">暂无监测点</small> : (
          <Checkbox.Group
            className="gis-metric-grid"
            value={selectedMetrics}
            onChange={(values) => onMetrics(values as string[])}
            options={metrics.map((item) => ({ value: item.metric, label: `${item.label} (${item.count})` }))}
          />
        )}
      </section>
      <section>
        <b>测点状态</b>
        <Segmented
          size="small"
          block
          value={stateFilter}
          onChange={(value) => onStateFilter(value as StationFilter)}
          options={STATION_FILTERS.map((item) => ({ value: item.value, label: item.label }))}
        />
      </section>
      <div className="gis-layer-foot">
        <span>显示 {visibleCount}/{totalCount} 个监测点</span>
        <Button size="small" onClick={onReset}>重置筛选</Button>
      </div>
    </div>
  );
}

function SearchResults({ results, query, onOpen }: { results: SearchObject[]; query: string; onOpen: (result: SearchObject) => void }) {
  if (results.length === 0) return <Empty description={`没有匹配“${query}”的对象`} />;
  return (
    <div className="gis-search-results">
      {results.map((result) => (
        <button key={result.key} type="button" className="gis-search-row" onClick={() => onOpen(result)}>
          <Tag>{OBJECT_KIND_LABEL[result.kind]}</Tag>
          <span className="gis-search-main"><b>{result.name}</b><small>{result.subtitle || '未登记补充信息'}</small></span>
          <span className="gis-row-link">定位</span>
        </button>
      ))}
      <small className="gis-search-note">显示前 {results.length} 条，点击定位并打开对应图层。</small>
    </div>
  );
}

export function GisPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { siteId, site, stations } = useSite();
  const [search, setSearch] = useState('');
  const [layers, setLayers] = useState<Record<LayerKey, boolean>>({
    stations: true,
    cameras: true,
    risks: true,
    dikes: true,
    inspections: true,
    hazards: true,
    tracks: true,
  });
  const [selectedStationId, setSelectedStationId] = useState<number | null>(null);
  const [focus, setFocus] = useState<FocusTarget>({ kind: 'site', nonce: 0 });
  const [tool, setTool] = useState<MapTool>('none');
  const [stateFilter, setStateFilter] = useState<StationFilter>('all');
  // null 表示实时；有值表示回放到该时刻（毫秒时间戳）。
  const [replayAt, setReplayAt] = useState<number | null>(null);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [metricFilter, setMetricFilter] = useState<string[] | null>(null);
  const appliedLinkRef = useRef('');
  const lastSiteRef = useRef<number | null>(siteId);

  const snapshot = useQuery({
    queryKey: ['gis-snapshot', siteId],
    queryFn: ({ signal }) => api<TwinSnapshot>(`/api/twin/snapshot?site_id=${siteId}&points=2`, { signal }),
    enabled: Boolean(siteId),
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
  const risks = useQuery({
    queryKey: ['gis-risks', siteId],
    queryFn: ({ signal }) => api<RiskSource[]>(`/api/risk/sources?site_id=${siteId}`, { signal }),
    enabled: Boolean(siteId),
  });
  const dikes = useQuery({
    queryKey: ['gis-dikes', siteId],
    queryFn: ({ signal }) => api<DikeSegment[]>(`/api/dike/segments?site_id=${siteId}`, { signal }),
    enabled: Boolean(siteId),
  });
  const inspections = useQuery({
    queryKey: ['gis-inspections', siteId],
    queryFn: ({ signal }) => api<InspectionPoint[]>(`/api/inspection/points?site_id=${siteId}`, { signal }),
    enabled: Boolean(siteId),
  });
  const hazards = useQuery({
    queryKey: ['gis-hazards', siteId],
    queryFn: ({ signal }) => api<Hazard[]>(`/api/inspection/hazards?site_id=${siteId}`, { signal }),
    enabled: Boolean(siteId),
  });
  const tracks = useQuery({
    queryKey: ['gis-tracks', siteId],
    queryFn: ({ signal }) => api<InspectionTrackPoint[]>(`/api/inspection/tracks?site_id=${siteId}&days=7`, { signal }),
    enabled: Boolean(siteId),
    staleTime: 60_000,
  });
  const replay = useQuery({
    queryKey: ['gis-replay', siteId, replayAt],
    queryFn: ({ signal }) => api<ReplayState>(`/api/gis/state?site_id=${siteId}&at=${new Date(replayAt as number).toISOString()}`, { signal }),
    enabled: Boolean(siteId && replayAt !== null),
    staleTime: 5 * 60_000,
  });
  // 播放：每 1.2 秒前进一档，走到当前时间自动停。
  useEffect(() => {
    if (!replayPlaying) return;
    const timer = window.setInterval(() => {
      setReplayAt((current) => {
        const next = (current ?? Date.now()) + REPLAY_STEP_MINUTES * 60_000;
        if (next >= Date.now() - 60_000) {
          setReplayPlaying(false);
          return null;
        }
        return next;
      });
    }, 1200);
    return () => window.clearInterval(timer);
  }, [replayPlaying]);
  const manifest = useQuery({
    queryKey: ['gis-basemaps'],
    queryFn: async ({ signal }) => {
      const response = await fetch('/geo/basemaps.json', { signal });
      if (!response.ok) throw new Error('底图索引加载失败');
      return response.json() as Promise<BasemapManifest>;
    },
    staleTime: Infinity,
  });
  const entry = basemapForSite(manifest.data, site);
  const regional = Boolean(site && hasCoordinate(site.lon) && hasCoordinate(site.lat) && inBbox(site.lon, site.lat, REGIONAL_BBOX));
  const basemapFile = manifest.isLoading ? null : entry?.file ?? (regional ? '/geo/local-context.geojson' : null);
  const basemap = useQuery({
    queryKey: ['gis-basemap', basemapFile],
    queryFn: async ({ signal }) => {
      const response = await fetch(basemapFile as string, { signal });
      if (!response.ok) throw new Error('离线底图加载失败');
      return response.json() as Promise<BasemapData>;
    },
    enabled: Boolean(basemapFile),
    staleTime: Infinity,
  });

  const stationById = useMemo(() => new Map(stations.map((station) => [station.id, station])), [stations]);
  const replayById = useMemo(() => new Map((replay.data?.stations || []).map((row) => [row.station_id, row])), [replay.data]);
  const replayActive = replayAt !== null;
  const gisStations = useMemo<SnapshotStation[]>(() => {
    const source = snapshot.data?.stations ?? (snapshot.isError ? stations.map(toSnapshotStation) : []);
    const merged = source.map((station) => {
      const archived = stationById.get(station.id);
      return {
        ...archived,
        ...station,
        type: station.type ?? archived?.type,
        lat: hasCoordinate(station.lat) ? station.lat : archived?.lat ?? null,
        lon: hasCoordinate(station.lon) ? station.lon : archived?.lon ?? null,
        status: station.status ?? archived?.status,
        last_seen_at: station.last_seen_at ?? archived?.last_seen_at,
        expected_interval_minutes: station.expected_interval_minutes ?? archived?.expected_interval_minutes,
      };
    });
    if (!replayActive) return merged;
    // 回放模式只替换读数与时间戳；在线状态、告警等仍来自实时接口，页面单独标注这是历史回放。
    return merged.map((station) => {
      const hit = replayById.get(station.id);
      return {
        ...station,
        replay: true,
        value: hit?.value ?? null,
        ts: hit?.ts ?? null,
        data_age_minutes: null,
        latest_sample_quality: hit?.quality ?? null,
        series: [],
      };
    });
  }, [snapshot.data?.stations, snapshot.isError, stationById, stations, replayActive, replayById]);
  const alarms = snapshot.data?.alarms ?? [];
  const riskRows = useMemo(() => risks.data ?? [], [risks.data]);
  const dikeRows = useMemo(() => dikes.data ?? [], [dikes.data]);
  const inspectionRows = useMemo(() => inspections.data ?? [], [inspections.data]);
  const hazardRows = useMemo(() => hazards.data ?? [], [hazards.data]);
  const trackRows = useMemo(() => tracks.data ?? [], [tracks.data]);
  const monitorStations = useMemo(() => gisStations.filter((station) => !isCameraStation(station)), [gisStations]);
  const cameraStations = useMemo(() => gisStations.filter((station) => isCameraStation(station)), [gisStations]);
  const locatedStations = useMemo(
    () => gisStations.filter((station) => hasCoordinate(station.lat) && hasCoordinate(station.lon)),
    [gisStations],
  );
  const pointById = useMemo(() => new Map(inspectionRows.map((point) => [point.id, point])), [inspectionRows]);
  const locatedHazards = useMemo<LocatedHazard[]>(() => hazardRows.map((hazard) => {
    const point = hazard.point_id ? pointById.get(hazard.point_id) : undefined;
    return { ...hazard, point_name: point?.name, lat: point?.lat ?? null, lon: point?.lon ?? null };
  }), [hazardRows, pointById]);
  const openRisks = useMemo(() => riskRows.filter(isActiveRisk), [riskRows]);
  const openHazards = useMemo(() => locatedHazards.filter((hazard) => hazard.status !== 'closed'), [locatedHazards]);
  const primary = useMemo(() => reservoirLevelStation(gisStations) || primaryLevelStation(gisStations), [gisStations]);
  const limit = levelLimitText(primary, site?.flood_limit_level);
  const readingClock = primary?.ts ? formatBusinessTime(primary.ts).slice(-5) : '暂无数据';
  const counts = useMemo(() => stateCounts(monitorStations), [monitorStations]);
  const dataIssues = counts.offline + counts.stale + counts.no_data + counts.quality;
  const criticalAlarms = alarms.filter((alarm) => alarm.level <= 2).length;
  const majorRisks = openRisks.filter((risk) => risk.risk_level === 'major').length;
  const highRisks = openRisks.filter((risk) => risk.risk_level === 'high').length;
  const metrics = useMemo(() => metricOptions(monitorStations), [monitorStations]);
  const selectedMetrics = useMemo(
    () => metricFilter ?? metrics.map((item) => item.metric),
    [metricFilter, metrics],
  );
  const visibleMonitorStations = useMemo(
    () => monitorStations.filter((station) => (
      selectedMetrics.includes(station.metric) && stationMatchesFilter(station, stateFilter)
    )),
    [monitorStations, selectedMetrics, stateFilter],
  );
  const visibleStations = useMemo(() => [...visibleMonitorStations, ...cameraStations], [cameraStations, visibleMonitorStations]);
  const selectedStation = useMemo(
    () => gisStations.find((station) => station.id === selectedStationId) || null,
    [gisStations, selectedStationId],
  );
  const series = useQuery({
    queryKey: ['gis-station-history', selectedStation?.id, selectedStation?.metric],
    enabled: Boolean(selectedStation && !isCameraStation(selectedStation)),
    queryFn: async ({ signal }) => {
      const start = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const rows = await api<MeasurementRow[]>(
        `/api/measurements?station_id=${selectedStation!.id}&metric=${encodeURIComponent(selectedStation!.metric)}&start=${encodeURIComponent(start)}&limit=1500`,
        { signal },
      );
      return rows.filter((row) => row.quality === 'ok').reverse();
    },
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const countsReady = snapshot.isSuccess || snapshot.isError;
  const snapshotLoading = snapshot.isLoading && !snapshot.data;
  const risksLoading = risks.isLoading && !risks.data;
  const dikesLoading = dikes.isLoading && !dikes.data;
  const inspectionsLoading = inspections.isLoading && !inspections.data;
  const hazardsLoading = hazards.isLoading && !hazards.data;
  const tracksLoading = tracks.isLoading && !tracks.data;

  const listStations = useMemo(() => {
    const monitor = layers.stations ? visibleMonitorStations : [];
    const cameras = layers.cameras ? cameraStations : [];
    const sortedMonitor = [...monitor].sort((a, b) => {
      const delta = STATE_META[stationState(a)].order - STATE_META[stationState(b)].order;
      return delta !== 0 ? delta : a.name.localeCompare(b.name, 'zh-CN');
    });
    return [...sortedMonitor, ...[...cameras].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))];
  }, [cameraStations, layers.cameras, layers.stations, visibleMonitorStations]);

  const searchable = useMemo<SearchObject[]>(() => [
    ...monitorStations.map((station) => ({
      key: `station-${station.id}`,
      kind: 'station' as const,
      id: station.id,
      name: station.name,
      subtitle: `${station.code || '无编码'} · ${station.metric_label || station.metric}`,
      lat: station.lat,
      lon: station.lon,
    })),
    ...cameraStations.map((station) => ({
      key: `camera-${station.id}`,
      kind: 'camera' as const,
      id: station.id,
      name: station.name,
      subtitle: `${station.code || '无编码'} · 视频未接入`,
      lat: station.lat,
      lon: station.lon,
    })),
    ...openRisks.filter((risk) => hasCoordinate(risk.lat) && hasCoordinate(risk.lon)).map((risk) => ({
      key: `risk-${risk.id}`,
      kind: 'risk' as const,
      id: risk.id,
      name: risk.name,
      subtitle: `${riskMeta(risk.risk_level).label} · ${risk.location || '位置未登记'}`,
      lat: risk.lat,
      lon: risk.lon,
    })),
    ...dikeRows.filter((dike) => hasCoordinate(dike.lat) && hasCoordinate(dike.lon)).map((dike) => ({
      key: `dike-${dike.id}`,
      kind: 'dike' as const,
      id: dike.id,
      name: dike.name,
      subtitle: `${dike.length_km} km · ${enumLabel(dike.status)}`,
      lat: dike.lat,
      lon: dike.lon,
    })),
    ...inspectionRows.filter((point) => hasCoordinate(point.lat) && hasCoordinate(point.lon)).map((point) => ({
      key: `inspection-${point.id}`,
      kind: 'inspection' as const,
      id: point.id,
      name: point.name,
      subtitle: `${point.code} · ${enumLabel(point.category)}`,
      lat: point.lat,
      lon: point.lon,
    })),
    ...openHazards.filter((hazard) => hasCoordinate(hazard.lat) && hasCoordinate(hazard.lon)).map((hazard) => ({
      key: `hazard-${hazard.id}`,
      kind: 'hazard' as const,
      id: hazard.id,
      name: hazard.title,
      subtitle: `${hazardSeverityMeta(hazard.severity).label} · ${hazard.point_name || '未关联巡查点'}`,
      lat: hazard.lat,
      lon: hazard.lon,
    })),
  ], [cameraStations, dikeRows, inspectionRows, monitorStations, openHazards, openRisks]);
  const searchResults = useMemo(
    () => (search.trim() ? searchObjects(searchable, search).slice(0, 8) : []),
    [search, searchable],
  );

  const focusCenter = useMemo<LatLon | null>(() => {
    if (focus.kind === 'site') {
      if (site && hasCoordinate(site.lat) && hasCoordinate(site.lon)) return [site.lat, site.lon];
      const points = [
        ...locatedStations,
        ...riskRows.filter((risk) => hasCoordinate(risk.lat) && hasCoordinate(risk.lon)),
        ...dikeRows.filter((dike) => hasCoordinate(dike.lat) && hasCoordinate(dike.lon)),
        ...inspectionRows.filter((point) => hasCoordinate(point.lat) && hasCoordinate(point.lon)),
        ...locatedHazards.filter((hazard) => hasCoordinate(hazard.lat) && hasCoordinate(hazard.lon)),
        ...trackRows,
      ];
      if (!points.length) return null;
      return [
        points.reduce((sum, point) => sum + (point.lat as number), 0) / points.length,
        points.reduce((sum, point) => sum + (point.lon as number), 0) / points.length,
      ];
    }
    const found = focus.kind === 'station' || focus.kind === 'camera'
      ? gisStations.find((item) => item.id === focus.id)
      : focus.kind === 'risk'
        ? riskRows.find((item) => item.id === focus.id)
        : focus.kind === 'hazard'
          ? locatedHazards.find((item) => item.id === focus.id)
          : focus.kind === 'dike'
            ? dikeRows.find((item) => item.id === focus.id)
            : inspectionRows.find((item) => item.id === focus.id);
    if (!found || !hasCoordinate(found.lat) || !hasCoordinate(found.lon)) return null;
    return [found.lat, found.lon];
  }, [dikeRows, focus, gisStations, inspectionRows, locatedHazards, locatedStations, riskRows, site, trackRows]);

  const focusZoom = focus.kind === 'site' ? 15.5 : 16.5;
  const basemapName = manifest.isLoading
    ? '底图索引加载中'
    : basemap.isLoading
      ? '离线底图加载中'
      : basemap.isError
        ? '底图不可用'
        : entry?.name || (basemapFile ? '区域参考底图' : '无离线底图');
  const basemapAttribution = entry?.attribution || (basemapFile && !entry ? 'Natural Earth（公共领域）' : '');
  const generatedClock = snapshot.data?.generated_at ? formatBusinessTime(snapshot.data.generated_at).slice(-5) : '不可用';

  function writeLink(kind: string, id: number) {
    appliedLinkRef.current = `${kind}-${id}`;
    setSearchParams({ kind, id: String(id) }, { replace: true });
  }

  function clearLink() {
    appliedLinkRef.current = '';
    if (searchParams.toString()) setSearchParams({}, { replace: true });
  }

  function focusOn(kind: FocusTarget['kind'], id?: number) {
    if (kind !== 'station') setSelectedStationId(null);
    if (kind === 'site') clearLink();
    else if (id !== undefined) writeLink(kind, id);
    setFocus((current) => ({ kind, id, nonce: current.nonce + 1 }));
  }

  function selectStation(id: number, move = true) {
    setSelectedStationId(id);
    writeLink('station', id);
    if (move) setFocus((current) => ({ kind: 'station', id, nonce: current.nonce + 1 }));
  }

  function clearStation() {
    setSelectedStationId(null);
    clearLink();
  }

  function openSearchResult(result: SearchObject) {
    setSearch('');
    if (result.kind === 'station') {
      setMetricFilter(null);
      setStateFilter('all');
      setLayers((current) => ({ ...current, stations: true }));
      selectStation(result.id);
      return;
    }
    if (result.kind === 'camera') {
      setLayers((current) => ({ ...current, cameras: true }));
      focusOn('camera', result.id);
      return;
    }
    if (result.kind === 'risk') setLayers((current) => ({ ...current, risks: true }));
    if (result.kind === 'hazard') setLayers((current) => ({ ...current, hazards: true }));
    if (result.kind === 'dike') setLayers((current) => ({ ...current, dikes: true }));
    if (result.kind === 'inspection') setLayers((current) => ({ ...current, inspections: true }));
    focusOn(result.kind, result.id);
  }

  useEffect(() => {
    if (lastSiteRef.current === siteId) return;
    lastSiteRef.current = siteId;
    appliedLinkRef.current = '';
    setSelectedStationId(null);
    setMetricFilter(null);
    setStateFilter('all');
    setSearch('');
    setTool('none');
    setFocus({ kind: 'site', nonce: 0 });
    setSearchParams({}, { replace: true });
  }, [siteId, setSearchParams]);

  useEffect(() => {
    const kind = searchParams.get('kind');
    const id = Number(searchParams.get('id'));
    if (!kind || !Number.isFinite(id)) return;
    const key = `${kind}-${id}`;
    if (appliedLinkRef.current === key) return;
    if (kind === 'station' && monitorStations.some((station) => station.id === id)) {
      setMetricFilter(null);
      setStateFilter('all');
      setLayers((current) => ({ ...current, stations: true }));
      setSelectedStationId(id);
      setFocus((current) => ({ kind: 'station', id, nonce: current.nonce + 1 }));
      appliedLinkRef.current = key;
    } else if (kind === 'camera' && cameraStations.some((station) => station.id === id)) {
      setLayers((current) => ({ ...current, cameras: true }));
      setFocus((current) => ({ kind: 'camera', id, nonce: current.nonce + 1 }));
      appliedLinkRef.current = key;
    } else {
      const exists = kind === 'risk'
        ? riskRows.some((item) => item.id === id)
        : kind === 'hazard'
          ? locatedHazards.some((item) => item.id === id)
          : kind === 'dike'
            ? dikeRows.some((item) => item.id === id)
            : kind === 'inspection'
              ? inspectionRows.some((item) => item.id === id)
              : false;
      if (!exists) return;
      setSelectedStationId(null);
      setLayers((current) => ({ ...current, [kind === 'risk' ? 'risks' : kind === 'hazard' ? 'hazards' : kind === 'dike' ? 'dikes' : 'inspections']: true }));
      setFocus((current) => ({ kind: kind as FocusTarget['kind'], id, nonce: current.nonce + 1 }));
      appliedLinkRef.current = key;
    }
  }, [cameraStations, dikeRows, inspectionRows, locatedHazards, monitorStations, riskRows, searchParams]);

  useEffect(() => {
    if (searchParams.toString() || !appliedLinkRef.current) return;
    appliedLinkRef.current = '';
    setSelectedStationId(null);
    setFocus((current) => ({ kind: 'site', nonce: current.nonce + 1 }));
  }, [searchParams]);

  useEffect(() => {
    if (selectedStationId && !visibleStations.some((station) => station.id === selectedStationId)) {
      setSelectedStationId(null);
    }
  }, [selectedStationId, visibleStations]);

  function refresh() {
    void snapshot.refetch();
    void risks.refetch();
    void dikes.refetch();
    void inspections.refetch();
    void hazards.refetch();
    void tracks.refetch();
    if (basemapFile) void basemap.refetch();
  }

  function resetFilters() {
    setMetricFilter(null);
    setStateFilter('all');
    setLayers({ stations: true, cameras: true, risks: true, dikes: true, inspections: true, hazards: true, tracks: true });
  }

  if (!siteId || !site) {
    return (
      <div className="page-wrap gis-page">
        <PageHeader title="工程一张图" description="按空间位置汇总工程布置、测点状态、告警与风险。" />
        <Card><Empty description="请先选择有权限的水库站点" /></Card>
      </div>
    );
  }

  const refreshing = snapshot.isFetching || risks.isFetching || dikes.isFetching || inspections.isFetching || hazards.isFetching || tracks.isFetching;
  const layerError = risks.isError || dikes.isError || inspections.isError || hazards.isError || tracks.isError;

  return (
    <div className="page-wrap gis-page">
      <PageHeader
        title={`${site.name} · 工程一张图`}
        description="工程布置、测点状态、未闭环告警、风险与巡查轨迹按空间汇总；底图为离线示意，不替代现场测绘。"
        extra={(
          <Space wrap>
            <Button icon={<ReloadOutlined />} loading={refreshing} onClick={refresh}>刷新</Button>
            <Button onClick={() => navigate('/profile')}>一库一档</Button>
          </Space>
        )}
      />

      <div className="gis-summary">
        <Kpi
          label={replayActive ? '回放水位' : '当前水位'}
          value={primary ? formatReading(primary) : '—'}
          note={primary ? `${primary.name} · ${limit.text} · ${readingClock}` : '未接入水位站'}
          error={snapshot.isError || (replayActive && replay.isError)}
          loading={snapshotLoading || (replayActive && replay.isLoading)}
          tone={limit.danger ? 'danger' : undefined}
        />
        <Kpi
          label="未闭环告警"
          value={alarms.length}
          note={alarms.length ? `Ⅰ/Ⅱ级 ${criticalAlarms} 条 · Ⅲ/Ⅳ级 ${alarms.length - criticalAlarms} 条` : '当前没有未闭环告警'}
          error={snapshot.isError}
          loading={snapshotLoading}
          tone={criticalAlarms > 0 ? 'danger' : alarms.length ? 'warn' : undefined}
        />
        <Kpi
          label="数据异常测点"
          value={countsReady ? dataIssues : '—'}
          note={countsReady
            ? `离线 ${counts.offline} · 超时 ${counts.stale} · 无数据 ${counts.no_data}${counts.quality ? ` · 质量 ${counts.quality}` : ''} · 监测 ${monitorStations.length}${cameraStations.length ? ` · 视频 ${cameraStations.length}` : ''}`
            : '测点状态未取到'}
          error={snapshot.isError}
          loading={snapshotLoading}
          tone={dataIssues > 0 ? 'warn' : undefined}
        />
        <Kpi
          label="未闭环危险源"
          value={openRisks.length}
          note={hazards.isError ? `重大 ${majorRisks} · 较大 ${highRisks} · 隐患读取失败` : `重大 ${majorRisks} · 较大 ${highRisks} · 未闭环隐患 ${openHazards.length} 项`}
          error={risks.isError}
          loading={risksLoading}
          tone={majorRisks > 0 ? 'danger' : openRisks.length || openHazards.length ? 'warn' : undefined}
        />
      </div>

      {snapshot.isError && (
        <Alert
          className="section-row"
          type="error"
          showIcon
          message="测点读数与告警加载失败"
          description="地图仍显示已登记测点，但读数、在线状态和告警不可用。"
          action={<Button size="small" onClick={() => void snapshot.refetch()}>重试</Button>}
        />
      )}
      {layerError && (
        <Alert
          className="section-row"
          type="warning"
          showIcon
          message="部分工程图层加载失败"
          description="失败图层不会用 0 或“无数据”代替，请重试后再判断。"
          action={<Button size="small" onClick={refresh}>重试</Button>}
        />
      )}
      {manifest.isError && (
        <Alert className="section-row" type="warning" showIcon message="库区底图索引不可用，已退回区域参考底图" />
      )}
      {basemap.isError && (
        <Alert
          className="section-row"
          type="warning"
          showIcon
          message="离线底图加载失败，仅显示测点与工程要素"
          action={basemapFile ? <Button size="small" onClick={() => void basemap.refetch()}>重试</Button> : undefined}
        />
      )}
      {!basemapFile && !manifest.isLoading && (
        <Alert
          className="section-row"
          type="info"
          showIcon
          message="当前站点没有离线底图"
          description="地图只显示已登记的测点和工程要素。"
        />
      )}

      <Row gutter={[16, 16]} className="gis-main">
        <Col xs={24} xl={16} className="gis-map-col">
          <Card
            className="gis-map-card"
            title={`${site.name} · 测点与工程要素`}
            extra={<Typography.Text type="secondary" className="gis-map-meta">{basemapName} · 数据 {generatedClock} · 60 秒刷新</Typography.Text>}
          >
            <div className="gis-toolbar">
              <Space wrap size={[8, 4]}>
                <Popover
                  trigger="click"
                  placement="bottomLeft"
                  content={(
                    <LayerPanel
                      layers={layers}
                      onLayers={setLayers}
                      metrics={metrics}
                      selectedMetrics={selectedMetrics}
                      onMetrics={(next) => setMetricFilter(next.length === metrics.length ? null : next)}
                      stateFilter={stateFilter}
                      onStateFilter={setStateFilter}
                      visibleCount={visibleMonitorStations.length}
                      totalCount={monitorStations.length}
                      trackCount={trackRows.length}
                      hazardCount={openHazards.length}
                      onReset={resetFilters}
                    />
                  )}
                >
                  <Button size="small" icon={<SettingOutlined />}>图层与筛选</Button>
                </Popover>
                <Typography.Text type="secondary" className="gis-toolbar-note">
                  显示 {visibleMonitorStations.length}/{monitorStations.length} 个监测点
                  {trackRows.length > 0 ? ` · 轨迹 ${trackRows.length} 点` : ''}
                  {openHazards.length > 0 ? ` · 隐患 ${openHazards.length} 项` : ''}
                </Typography.Text>
              </Space>
              <Space wrap size={[6, 4]}>
                <Button size="small" type={tool === 'distance' ? 'primary' : 'default'} icon={<ColumnWidthOutlined />} onClick={() => setTool(tool === 'distance' ? 'none' : 'distance')}>测距</Button>
                <Button size="small" type={tool === 'area' ? 'primary' : 'default'} icon={<BorderOutlined />} onClick={() => setTool(tool === 'area' ? 'none' : 'area')}>测面</Button>
                <Button size="small" type={tool === 'box' ? 'primary' : 'default'} icon={<DragOutlined />} onClick={() => setTool(tool === 'box' ? 'none' : 'box')}>框选</Button>
                {tool !== 'none' && <Button size="small" onClick={() => setTool('none')}>{tool === 'box' ? '取消' : '完成'}</Button>}
                <Button size="small" icon={<AimOutlined />} onClick={() => { setTool('none'); focusOn('site'); }}>复位</Button>
              </Space>
            </div>
            <div className={`gis-replay-bar${replayActive ? ' is-active' : ''}`}>
              <Typography.Text strong>时间回放</Typography.Text>
              <Button
                size="small"
                icon={replayPlaying ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
                onClick={() => {
                  if (replayPlaying) { setReplayPlaying(false); return; }
                  setReplayAt((current) => current ?? Date.now() - REPLAY_HOURS * 3_600_000);
                  setReplayPlaying(true);
                }}
              >
                {replayPlaying ? '暂停' : '播放'}
              </Button>
              <Slider
                aria-label="回放时间轴"
                min={0}
                max={REPLAY_HOURS * 60}
                step={REPLAY_STEP_MINUTES}
                value={replayAt === null ? REPLAY_HOURS * 60 : Math.min(REPLAY_HOURS * 60, Math.max(0, Math.round((Date.now() - replayAt) / 60_000)))}
                tooltip={{ formatter: (value) => `${value} 分钟前` }}
                onChange={(minutes) => {
                  setReplayPlaying(false);
                  setReplayAt(minutes >= REPLAY_HOURS * 60 ? null : Date.now() - minutes * 60_000);
                }}
              />
              <Typography.Text type={replayActive ? 'warning' : 'secondary'}>
                {replayActive
                  ? `回放 ${replay.data ? formatBusinessTime(replay.data.at) : (replay.isError ? '读取失败' : '加载中')}`
                  : '实时'}
              </Typography.Text>
              {replayActive && <Button size="small" onClick={() => { setReplayPlaying(false); setReplayAt(null); }}>回到实时</Button>}
              {replayActive && replay.data && !replay.data.available && (
                <Tag color="warning">{replay.data.reason || '该时刻没有有效观测'}</Tag>
              )}
            </div>
            <GisMap
              site={site}
              stations={visibleStations}
              alarms={alarms}
              risks={riskRows}
              dikes={dikeRows}
              inspections={inspectionRows}
              hazards={locatedHazards}
              tracks={trackRows}
              basemap={basemap.data ?? null}
              basemapName={basemapName}
              basemapAttribution={basemapAttribution}
              layers={layers}
              selectedStationId={selectedStationId}
              selectedSeries={series.data}
              seriesLoading={series.isLoading && Boolean(selectedStationId)}
              seriesError={series.isError}
              seriesThreshold={selectedStation && isReservoirLevel(selectedStation) ? site.flood_limit_level ?? null : null}
              focusNonce={focus.nonce}
              focusCenter={focusCenter}
              focusZoom={focusZoom}
              tool={tool}
              onToolChange={setTool}
              replayLabel={replayActive ? `历史回放 · ${replay.data ? formatBusinessTime(replay.data.at) : '加载中'}（读数不代表当前状态）` : null}
              onSelectStation={(id) => selectStation(id, false)}
              onClearSelection={clearStation}
              onOpenAlarms={() => navigate('/alarms')}
              onOpenRisk={() => navigate('/risk')}
              onOpenCamera={() => navigate(selectedStationId ? `/video-gauge?station=${selectedStationId}` : '/video-gauge')}
              onOpenInspection={() => navigate('/inspection')}
            />
          </Card>
        </Col>

        <Col xs={24} xl={8} className="gis-info-col">
          <Card className="gis-info-card" title="站点信息" size="small">
            <div className="gis-site-grid">
              <span>编码</span><b>{site.code}</b>
              <span>地区</span><b>{site.region || '未登记'}</b>
              <span>河流</span><b>{site.river || '未登记'}</b>
              <span>管理单位</span><b>{site.manager || '未登记'}</b>
              <span>汛限水位</span><b>{site.flood_limit_level ?? '未登记'}{site.flood_limit_level !== null && site.flood_limit_level !== undefined ? ' m' : ''}</b>
              <span>坝顶高程</span><b>{site.crest_elevation ?? '未登记'}{site.crest_elevation !== null && site.crest_elevation !== undefined ? ' m' : ''}</b>
              <span>责任人</span><b className="gis-site-wide">{site.responsibility?.management?.name || '未登记'}{site.responsibility?.management?.phone ? ` · ${site.responsibility.management.phone}` : ''}</b>
              <span>坐标</span>
              <b className="gis-site-wide">
                {hasCoordinate(site.lat) && hasCoordinate(site.lon)
                  ? <Typography.Text copyable={{ text: `${site.lat}, ${site.lon}` }}>{site.lat.toFixed(6)}, {site.lon.toFixed(6)}</Typography.Text>
                  : '未登记'}
              </b>
            </div>
            {hasCoordinate(site.lat) && hasCoordinate(site.lon) && !manifest.isLoading && entry === null && (
              <Typography.Paragraph type="secondary" className="gis-info-note">
                站点不在已配置的库区底图范围内，地图仅显示测点和工程要素。
              </Typography.Paragraph>
            )}
          </Card>

          <Card
            className="gis-object-card"
            title="图层与对象"
            extra={<Typography.Text type="secondary">{listStations.length} 个测点{openHazards.length ? ` · ${openHazards.length} 项隐患` : ''}</Typography.Text>}
          >
            <Input
              allowClear
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              prefix={<SearchOutlined />}
              placeholder="搜索测点 / 视频点 / 危险源 / 堤防 / 巡查点 / 隐患"
              aria-label="搜索一张图对象"
            />
            {search.trim() ? (
              <SearchResults results={searchResults} query={search.trim()} onOpen={openSearchResult} />
            ) : (
              <Tabs
                size="small"
                className="gis-object-tabs"
                items={[
                  {
                    key: 'stations',
                    label: '测点',
                    children: (
                      <>
                        <div className="gis-section-label">测点 {listStations.length} 个 · 已定位 {locatedStations.length} 个</div>
                        {snapshotLoading ? <LoadingRow message="正在加载测点读数" /> : snapshot.isError ? (
                          <ErrorRow message="测点读数加载失败" retry={() => void snapshot.refetch()} />
                        ) : (
                          <List
                            className="gis-list"
                            dataSource={listStations}
                            locale={{ emptyText: <Empty description={layers.stations || layers.cameras ? '当前筛选下没有测点' : '测点图层已关闭'} /> }}
                            renderItem={(station) => {
                              const camera = isCameraStation(station);
                              const state = stationState(station);
                              const meta = camera ? CAMERA_META[cameraState(station)] : STATE_META[state];
                              const age = dataAgeMinutes(station);
                              const distance = hasCoordinate(station.lat) && hasCoordinate(station.lon) && hasCoordinate(site.lat) && hasCoordinate(site.lon)
                                ? formatDistance(distanceKm({ lat: site.lat, lon: site.lon }, { lat: station.lat, lon: station.lon }))
                                : null;
                              const stationAlarms = camera ? [] : alarmsForStation(alarms, station.id);
                              return (
                                <List.Item
                                  className={`gis-list-item${selectedStationId === station.id ? ' is-selected' : ''}`}
                                  onClick={() => (camera ? focusOn('camera', station.id) : selectStation(station.id))}
                                >
                                  <div className="gis-row">
                                    <i className={`gis-dot${camera ? ' is-camera' : ''}`} style={{ background: meta.color }} />
                                    <div className="gis-row-main">
                                      <div className="gis-row-title">
                                        <b>{station.name}</b>
                                        <Tag color={meta.color}>{meta.label}</Tag>
                                        {stationAlarms.length > 0 && <Tag color="red">{stationAlarms.length} 条告警</Tag>}
                                      </div>
                                      <small>{enumLabel(station.metric_label || station.metric)} · {distance ? `距坝址 ${distance}` : '坐标未登记'}</small>
                                      <small>
                                        {camera
                                          ? '平台尚未接入实时视频，点位仅表达设备位置'
                                          : state === 'offline'
                                            ? `设备离线${station.last_seen_at ? ` · 最后上报 ${formatBusinessTime(station.last_seen_at)}` : ''}`
                                            : station.ts ? `数据 ${formatBusinessTime(station.ts)} · ${formatAge(age)}` : '尚无读数'}
                                      </small>
                                      {station.quality_note && <small className="gis-quality-note">{station.quality_note}</small>}
                                    </div>
                                    <div className="gis-row-value">
                                      <strong>{camera ? '—' : formatReading(station)}</strong>
                                      {hasCoordinate(station.lat) && hasCoordinate(station.lon) && (
                                        <Button
                                          size="small"
                                          type="link"
                                          onClick={(event) => {
                                            event.stopPropagation();
                                            if (camera) focusOn('camera', station.id);
                                            else selectStation(station.id);
                                          }}
                                        >
                                          定位
                                        </Button>
                                      )}
                                    </div>
                                  </div>
                                </List.Item>
                              );
                            }}
                          />
                        )}
                      </>
                    ),
                  },
                  {
                    key: 'alarms',
                    label: '告警',
                    children: snapshotLoading ? <LoadingRow message="正在加载告警" /> : snapshot.isError ? (
                      <ErrorRow message="告警加载失败" retry={() => void snapshot.refetch()} />
                    ) : alarms.length === 0 ? <Empty description="当前没有未闭环告警" /> : (
                      <>
                        <div className="gis-section-label">未闭环告警 {alarms.length} 条</div>
                        <List
                          className="gis-list"
                          dataSource={alarms}
                          renderItem={(alarm) => {
                            const meta = alarmLevelMeta(alarm.level);
                            return (
                              <List.Item className="gis-list-item" onClick={() => alarm.station_id && selectStation(alarm.station_id)}>
                                <div className="gis-row gis-alarm-row">
                                  <Tag color={meta.color}>{meta.label}</Tag>
                                  <div className="gis-row-main">
                                    <div className="gis-row-title"><b>{alarm.message}</b></div>
                                    <small>{statusLabel(alarm.status)} · {formatBusinessTime(alarm.triggered_at)}</small>
                                  </div>
                                </div>
                              </List.Item>
                            );
                          }}
                        />
                      </>
                    ),
                  },
                  {
                    key: 'risks',
                    label: '风险',
                    children: risksLoading ? <LoadingRow message="正在加载危险源" /> : risks.isError ? (
                      <ErrorRow message="危险源加载失败" retry={() => void risks.refetch()} />
                    ) : (
                      <>
                        <div className="gis-section-label">危险源 · 未闭环 {openRisks.length} / 共 {riskRows.length}</div>
                        {openRisks.length === 0 ? <small className="gis-section-empty">没有未闭环危险源</small> : (
                          <List
                            className="gis-list"
                            dataSource={openRisks}
                            renderItem={(risk) => {
                              const meta = riskMeta(risk.risk_level);
                              const status = riskStatusMeta(risk.status);
                              return (
                                <List.Item className="gis-list-item" onClick={() => (hasCoordinate(risk.lat) && hasCoordinate(risk.lon) ? focusOn('risk', risk.id) : undefined)}>
                                  <div className="gis-row">
                                    <Tag color={meta.color}>{meta.label}</Tag>
                                    <div className="gis-row-main">
                                      <div className="gis-row-title"><b>{risk.name}</b><Tag color={status.color}>{status.label}</Tag></div>
                                      <small>{enumLabel(risk.category)} · {risk.location || '位置未登记'}</small>
                                      <small>责任人：{risk.responsible || '未登记'}</small>
                                    </div>
                                    <span className="gis-row-link">{hasCoordinate(risk.lat) && hasCoordinate(risk.lon) ? '定位' : '坐标未登记'}</span>
                                  </div>
                                </List.Item>
                              );
                            }}
                          />
                        )}
                        <div className="gis-section-label">隐患 · 未闭环 {openHazards.length}</div>
                        {hazardsLoading ? <LoadingRow message="正在加载隐患" /> : hazards.isError ? <ErrorRow message="隐患加载失败" retry={() => void hazards.refetch()} /> : openHazards.length === 0 ? <small className="gis-section-empty">没有未闭环隐患</small> : (
                          <List
                            className="gis-list"
                            dataSource={openHazards}
                            renderItem={(hazard) => {
                              const meta = hazardSeverityMeta(hazard.severity);
                              return (
                                <List.Item className="gis-list-item" onClick={() => (hasCoordinate(hazard.lat) && hasCoordinate(hazard.lon) ? focusOn('hazard', hazard.id) : navigate('/inspection'))}>
                                  <div className="gis-row">
                                    <Tag color={meta.color}>{meta.label}</Tag>
                                    <div className="gis-row-main">
                                      <div className="gis-row-title"><b>{hazard.title}</b><Tag>{hazard.status === 'open' ? '未闭环' : '整改中'}</Tag></div>
                                      <small>{hazard.point_name || '未关联巡查点'} · 发现 {formatBusinessTime(hazard.created_at)}</small>
                                    </div>
                                    <span className="gis-row-link">{hasCoordinate(hazard.lat) && hasCoordinate(hazard.lon) ? '定位' : '去巡检'}</span>
                                  </div>
                                </List.Item>
                              );
                            }}
                          />
                        )}
                        {riskRows.length > openRisks.length && <small className="gis-section-empty">另有 {riskRows.length - openRisks.length} 项已关闭危险源未在图上显示</small>}
                      </>
                    ),
                  },
                  {
                    key: 'dikes',
                    label: '堤防',
                    children: dikesLoading ? <LoadingRow message="正在加载堤防" /> : dikes.isError ? (
                      <ErrorRow message="堤防加载失败" retry={() => void dikes.refetch()} />
                    ) : dikeRows.length === 0 ? <Empty description="暂无堤防分段" /> : (
                      <>
                        <div className="gis-section-label">堤防分段 {dikeRows.length} 段</div>
                        <List
                          className="gis-list"
                          dataSource={dikeRows}
                          renderItem={(dike) => {
                            const meta = riskMeta(dike.risk_level);
                            return (
                              <List.Item className="gis-list-item" onClick={() => (hasCoordinate(dike.lat) && hasCoordinate(dike.lon) ? focusOn('dike', dike.id) : undefined)}>
                                <div className="gis-row">
                                  <Tag color={meta.color}>{meta.label}</Tag>
                                  <div className="gis-row-main">
                                    <div className="gis-row-title"><b>{dike.name}</b><Tag>{enumLabel(dike.status)}</Tag></div>
                                    <small>{dike.length_km} km · {dike.dike_type} · {dike.grade} 级</small>
                                    <small>最近巡查：{formatBusinessTime(dike.last_inspection_at)}</small>
                                  </div>
                                  <span className="gis-row-link">{hasCoordinate(dike.lat) && hasCoordinate(dike.lon) ? '定位' : '坐标未登记'}</span>
                                </div>
                              </List.Item>
                            );
                          }}
                        />
                      </>
                    ),
                  },
                  {
                    key: 'inspections',
                    label: '巡查',
                    children: inspectionsLoading ? <LoadingRow message="正在加载巡查点" /> : inspections.isError ? (
                      <ErrorRow message="巡查点加载失败" retry={() => void inspections.refetch()} />
                    ) : inspectionRows.length === 0 ? <Empty description="暂无巡查点" /> : (
                      <>
                        <div className="gis-section-label">
                          巡查点 {inspectionRows.length} 个 · 近 7 天定位记录 {trackRows.length} 条
                          {tracksLoading ? ' · 轨迹加载中' : ''}
                        </div>
                        <List
                          className="gis-list"
                          dataSource={inspectionRows}
                          renderItem={(point) => (
                            <List.Item className="gis-list-item" onClick={() => (hasCoordinate(point.lat) && hasCoordinate(point.lon) ? focusOn('inspection', point.id) : undefined)}>
                              <div className="gis-row">
                                <i className="gis-dot is-inspection" />
                                <div className="gis-row-main">
                                  <div className="gis-row-title"><b>{point.name}</b><Tag>{enumLabel(point.category)}</Tag></div>
                                  <small>{point.code} · 可查隐患：{(point.hazard_types || []).join('、') || '未登记'}</small>
                                </div>
                                <span className="gis-row-link">{hasCoordinate(point.lat) && hasCoordinate(point.lon) ? '定位' : '坐标未登记'}</span>
                              </div>
                            </List.Item>
                          )}
                        />
                        {trackRows.length === 0 && !tracksLoading && !tracks.isError && (
                          <small className="gis-section-empty">近 7 天没有带定位的巡查记录；移动端提交记录时会自动保存坐标。</small>
                        )}
                        {tracks.isError && <small className="gis-section-empty">巡查轨迹加载失败，巡查点仍可定位。</small>}
                      </>
                    ),
                  },
                ]}
              />
            )}
          </Card>
        </Col>
      </Row>
    </div>
  );
}

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Tag, Tooltip as AntTooltip } from 'antd';
import { FullscreenExitOutlined, FullscreenOutlined } from '@ant-design/icons';
import L from 'leaflet';
import type { Feature, GeoJsonObject, Geometry } from 'geojson';
import {
  CircleMarker,
  GeoJSON,
  MapContainer,
  Marker,
  Polygon,
  Polyline,
  Popup,
  Rectangle,
  ScaleControl,
  Tooltip,
  ZoomControl,
  useMap,
} from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import './gis-visual.css';
import type { DikeSegment, Hazard, InspectionPoint, InspectionTrackPoint, RiskSource, Site } from '../../types/api';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import { twinStationIdForMetric } from '../twin/stationMap';
import { Sparkline } from './Sparkline';
import {
  CAMERA_META,
  STATE_META,
  alarmLevelMeta,
  alarmsForStation,
  cameraState,
  clusterPoints,
  clusterRadiusKm,
  dataAgeMinutes,
  formatAge,
  formatArea,
  formatDistance,
  formatReading,
  hazardSeverityMeta,
  isActiveRisk,
  isCameraStation,
  nearestPoint,
  pathLengthKm,
  polygonAreaKm2,
  riskStatusMeta,
  stationState,
  withinBounds,
  type BasemapData,
  type GeoBounds,
  type GisPoint,
  type SnapshotAlarm,
  type SnapshotStation,
  type StationSeriesPoint,
} from './helpers';

export type LayerKey = 'stations' | 'cameras' | 'risks' | 'dikes' | 'inspections' | 'hazards' | 'tracks';
export type MapTool = 'none' | 'distance' | 'area' | 'box';
export type LocatedHazard = Hazard & { point_name?: string; lat?: number | null; lon?: number | null };

type LatLon = [number, number];

type GisMapProps = {
  site: Site;
  stations: SnapshotStation[];
  alarms: SnapshotAlarm[];
  risks: RiskSource[];
  dikes: DikeSegment[];
  inspections: InspectionPoint[];
  hazards: LocatedHazard[];
  tracks: InspectionTrackPoint[];
  basemap: BasemapData | null;
  basemapName: string;
  basemapAttribution: string;
  layers: Record<LayerKey, boolean>;
  selectedStationId: number | null;
  selectedSeries: StationSeriesPoint[] | undefined;
  seriesLoading: boolean;
  seriesError: boolean;
  seriesThreshold: number | null;
  focusNonce: number;
  focusCenter: LatLon | null;
  focusZoom: number;
  tool: MapTool;
  onToolChange: (tool: MapTool) => void;
  replayLabel?: string | null;
  onSelectStation: (stationId: number) => void;
  onClearSelection: () => void;
  onOpenAlarms: () => void;
  onOpenRisk: () => void;
  onOpenCamera: () => void;
  onOpenInspection: () => void;
};

type MapObject =
  | { kind: 'station'; id: number; name: string; lat: number; lon: number; station: SnapshotStation }
  | { kind: 'camera'; id: number; name: string; lat: number; lon: number; station: SnapshotStation }
  | { kind: 'risk'; id: number; name: string; lat: number; lon: number; risk: RiskSource }
  | { kind: 'hazard'; id: number; name: string; lat: number; lon: number; hazard: LocatedHazard }
  | { kind: 'dike'; id: number; name: string; lat: number; lon: number; dike: DikeSegment }
  | { kind: 'inspection'; id: number; name: string; lat: number; lon: number; point: InspectionPoint };

type BoxResult = { bounds: GeoBounds; objects: MapObject[] };

const RISK_META: Record<string, { label: string; color: string }> = {
  major: { label: '重大', color: '#bd3d39' },
  high: { label: '较大', color: '#d98b16' },
  medium: { label: '一般', color: '#c9a227' },
  low: { label: '较低', color: '#16876b' },
};

const KEY_PLACES = new Set(['青山湖街道', '胜联社区', '环湖村', '朱村', '鹤亭社区']);

function hasCoordinate(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character] || character));
}

function basemapStyle(feature?: Feature<Geometry, Record<string, unknown>>): L.PathOptions {
  const layer = String(feature?.properties?.layer || '');
  if (layer === 'water') return { color: '#7aaec3', weight: 1, fillColor: '#b8dceb', fillOpacity: 0.82 };
  if (layer === 'river') return { color: '#79aec5', weight: 2, fillOpacity: 0, opacity: 0.9 };
  if (layer === 'dam') return { color: '#7b5a2c', weight: 5, opacity: 0.92 };
  if (layer === 'road') {
    const highway = String(feature?.properties?.highway || '');
    const weight = highway === 'trunk' || highway === 'primary' ? 2.4 : highway === 'secondary' ? 1.8 : 1.2;
    return { color: '#c9bea8', weight, opacity: 0.9 };
  }
  if (layer === 'urban') return { color: '#d9e1e4', weight: 0.5, fillColor: '#e7ecee', fillOpacity: 0.55 };
  return { color: '#ccd6da', weight: 1, fillColor: '#e7ecee', fillOpacity: 0.5 };
}

function stationLabel(station: SnapshotStation): string {
  if (station.value === null || station.value === undefined) return station.name;
  return `${station.name} ${formatReading(station)}`;
}

function clusterColor(objects: MapObject[]): string {
  if (objects.some((object) => (
    (object.kind === 'station' && stationState(object.station) === 'danger')
    || (object.kind === 'risk' && object.risk.risk_level === 'major')
    || (object.kind === 'hazard' && object.hazard.severity === 'critical')
  ))) return STATE_META.danger.color;
  if (objects.some((object) => (
    (object.kind === 'station' && stationState(object.station) === 'warn')
    || (object.kind === 'risk' && object.risk.risk_level === 'high')
    || (object.kind === 'hazard' && object.hazard.severity === 'high')
  ))) return STATE_META.warn.color;
  if (objects.some((object) => object.kind === 'station' && ['quality', 'offline', 'stale', 'no_data'].includes(stationState(object.station)))) {
    return STATE_META.stale.color;
  }
  if (objects.every((object) => object.kind === 'camera')) return CAMERA_META.not_integrated.color;
  if (objects.every((object) => object.kind !== 'station')) return '#5f7b86';
  return STATE_META.normal.color;
}

function clusterSummary(objects: MapObject[]): string {
  const counts = { danger: 0, warn: 0, issues: 0, normal: 0, camera: 0, risk: 0, hazard: 0, dike: 0, inspection: 0 };
  for (const object of objects) {
    if (object.kind === 'station') {
      const state = stationState(object.station);
      if (state === 'danger') counts.danger += 1;
      else if (state === 'warn') counts.warn += 1;
      else if (state === 'normal') counts.normal += 1;
      else counts.issues += 1;
    } else if (object.kind === 'camera') {
      counts.camera += 1;
    } else if (object.kind === 'risk') {
      counts.risk += 1;
    } else if (object.kind === 'hazard') {
      counts.hazard += 1;
    } else if (object.kind === 'dike') {
      counts.dike += 1;
    } else {
      counts.inspection += 1;
    }
  }
  const parts = [
    counts.danger ? `${counts.danger} 预警` : '',
    counts.warn ? `${counts.warn} 关注` : '',
    counts.issues ? `${counts.issues} 异常` : '',
    counts.normal ? `${counts.normal} 正常` : '',
    counts.camera ? `${counts.camera} 视频` : '',
    counts.risk ? `${counts.risk} 危险源` : '',
    counts.hazard ? `${counts.hazard} 隐患` : '',
    counts.dike ? `${counts.dike} 堤防` : '',
    counts.inspection ? `${counts.inspection} 巡查点` : '',
  ].filter(Boolean);
  return parts.slice(0, 3).join(' · ') || `${objects.length} 个对象`;
}

function clusterObjects(objects: MapObject[], zoom: number): Array<{ key: string; lat: number; lon: number; objects: MapObject[] }> {
  const radius = clusterRadiusKm(zoom, objects.length);
  if (radius <= 0) {
    return objects.map((object) => ({ key: `${object.kind}-${object.id}`, lat: object.lat, lon: object.lon, objects: [object] }));
  }
  return clusterPoints(objects, radius).map((cluster) => ({
    key: cluster.key,
    lat: cluster.lat,
    lon: cluster.lon,
    objects: cluster.items,
  }));
}

function boundsFrom(a: L.LatLng, b: L.LatLng): GeoBounds {
  return {
    south: Math.min(a.lat, b.lat),
    north: Math.max(a.lat, b.lat),
    west: Math.min(a.lng, b.lng),
    east: Math.max(a.lng, b.lng),
  };
}

export function GisMap({
  site,
  stations,
  alarms,
  risks,
  dikes,
  inspections,
  hazards,
  tracks,
  basemap,
  basemapName,
  basemapAttribution,
  layers,
  selectedStationId,
  selectedSeries,
  seriesLoading,
  seriesError,
  seriesThreshold,
  focusNonce,
  focusCenter,
  focusZoom,
  tool,
  onToolChange,
  replayLabel,
  onSelectStation,
  onClearSelection,
  onOpenAlarms,
  onOpenRisk,
  onOpenCamera,
  onOpenInspection,
}: GisMapProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const [measureMode, setMeasureMode] = useState<'distance' | 'area' | null>(null);
  const [measurePoints, setMeasurePoints] = useState<LatLon[]>([]);
  const [boxResult, setBoxResult] = useState<BoxResult | null>(null);
  const [boxBounds, setBoxBounds] = useState<GeoBounds | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const attentionCount = stations.filter((station) => !isCameraStation(station) && stationState(station) !== 'normal').length;

  const located = useMemo(
    () => stations.filter((station) => hasCoordinate(station.lat) && hasCoordinate(station.lon)),
    [stations],
  );
  const initialCenter = useMemo<LatLon | null>(() => {
    if (site && hasCoordinate(site.lat) && hasCoordinate(site.lon)) return [site.lat, site.lon];
    const points: Array<{ lat: number; lon: number }> = [
      ...located.map((station) => ({ lat: station.lat as number, lon: station.lon as number })),
      ...risks.filter((risk) => hasCoordinate(risk.lat) && hasCoordinate(risk.lon)).map((risk) => ({ lat: risk.lat as number, lon: risk.lon as number })),
      ...dikes.filter((dike) => hasCoordinate(dike.lat) && hasCoordinate(dike.lon)).map((dike) => ({ lat: dike.lat as number, lon: dike.lon as number })),
      ...inspections.filter((point) => hasCoordinate(point.lat) && hasCoordinate(point.lon)).map((point) => ({ lat: point.lat as number, lon: point.lon as number })),
      ...hazards.filter((hazard) => hasCoordinate(hazard.lat) && hasCoordinate(hazard.lon)).map((hazard) => ({ lat: hazard.lat as number, lon: hazard.lon as number })),
      ...tracks.map((track) => ({ lat: track.lat, lon: track.lon })),
    ];
    if (!points.length) return null;
    return [
      points.reduce((sum, point) => sum + point.lat, 0) / points.length,
      points.reduce((sum, point) => sum + point.lon, 0) / points.length,
    ];
  }, [dikes, hazards, inspections, located, risks, site, tracks]);

  const objects = useMemo<MapObject[]>(() => {
    const list: MapObject[] = [];
    if (layers.stations) {
      for (const station of located) {
        if (!isCameraStation(station)) list.push({ kind: 'station', id: station.id, name: station.name, lat: station.lat as number, lon: station.lon as number, station });
      }
    }
    if (layers.cameras) {
      for (const station of located) {
        if (isCameraStation(station)) list.push({ kind: 'camera', id: station.id, name: station.name, lat: station.lat as number, lon: station.lon as number, station });
      }
    }
    if (layers.risks) {
      for (const risk of risks) {
        if (isActiveRisk(risk) && hasCoordinate(risk.lat) && hasCoordinate(risk.lon)) {
          list.push({ kind: 'risk', id: risk.id, name: risk.name, lat: risk.lat, lon: risk.lon, risk });
        }
      }
    }
    if (layers.hazards) {
      for (const hazard of hazards) {
        if (hazard.status !== 'closed' && hasCoordinate(hazard.lat) && hasCoordinate(hazard.lon)) {
          list.push({ kind: 'hazard', id: hazard.id, name: hazard.title, lat: hazard.lat, lon: hazard.lon, hazard });
        }
      }
    }
    if (layers.dikes) {
      for (const dike of dikes) {
        if (hasCoordinate(dike.lat) && hasCoordinate(dike.lon)) list.push({ kind: 'dike', id: dike.id, name: dike.name, lat: dike.lat, lon: dike.lon, dike });
      }
    }
    if (layers.inspections) {
      for (const point of inspections) {
        if (hasCoordinate(point.lat) && hasCoordinate(point.lon)) list.push({ kind: 'inspection', id: point.id, name: point.name, lat: point.lat, lon: point.lon, point });
      }
    }
    return list;
  }, [dikes, hazards, inspections, layers, located, risks]);

  const nearestPoints = useMemo<GisPoint[]>(
    () => objects.map((object) => ({ id: object.id, type: object.kind, name: object.name, lat: object.lat, lon: object.lon })),
    [objects],
  );
  const selectedStation = stations.find((station) => station.id === selectedStationId) || null;

  useEffect(() => {
    if (tool === 'distance' || tool === 'area') {
      setMeasureMode(tool);
      setMeasurePoints([]);
      setBoxResult(null);
      setBoxBounds(null);
    } else if (tool === 'box') {
      setMeasureMode(null);
      setMeasurePoints([]);
      setBoxResult(null);
      setBoxBounds(null);
    }
  }, [tool]);

  useEffect(() => {
    const handler = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', handler);
    return () => document.removeEventListener('fullscreenchange', handler);
  }, []);

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await shellRef.current?.requestFullscreen();
    } catch {
      /* 浏览器不允许全屏时保持普通视图 */
    }
  }

  function clearMeasure() {
    setMeasureMode(null);
    setMeasurePoints([]);
    onToolChange('none');
  }

  function clearBox() {
    setBoxResult(null);
    setBoxBounds(null);
    onToolChange('none');
  }

  function handleBoxSelect(bounds: GeoBounds) {
    setBoxBounds(bounds);
    setBoxResult({ bounds, objects: objects.filter((object) => withinBounds(object, bounds)) });
    onToolChange('none');
  }

  if (!initialCenter) return <div className="gis-map-empty">站点和测点都没有登记坐标，无法绘制地图。</div>;

  const measurePanel = measureMode && measurePoints.length > 0 ? (
    <section className="gis-measure-card" aria-label="测量结果">
      <div className="gis-station-card-head">
        <b>{measureMode === 'distance' ? '测距结果' : '测面结果'}</b>
        <button type="button" aria-label="清除测量" onClick={clearMeasure}>×</button>
      </div>
      <div className="gis-measure-value">
        {measureMode === 'distance'
          ? formatDistance(pathLengthKm(measurePoints.map(([lat, lon]) => ({ lat, lon }))))
          : formatArea(polygonAreaKm2(measurePoints.map(([lat, lon]) => ({ lat, lon }))))}
      </div>
      <small>{measurePoints.length} 个点 · 示意测量，非测绘成果</small>
    </section>
  ) : null;

  const showStationCard = selectedStation && tool === 'none' && !measurePanel && !boxResult;
  const nearestEnabled = tool === 'none' && !measurePanel && !boxResult;

  return (
    <div ref={shellRef} className={`gis-map-shell${tool !== 'none' ? ` is-tool-${tool}` : ''}`}>
      <MapContainer
        key={site.id}
        className="gis-map"
        center={initialCenter}
        zoom={hasCoordinate(site.lat) && hasCoordinate(site.lon) ? 15.5 : 14}
        zoomSnap={0.5}
        minZoom={11}
        maxZoom={18}
        scrollWheelZoom={false}
        attributionControl={false}
        zoomControl={false}
      >
        <ZoomControl position="topright" />
        <MapFocus nonce={focusNonce} center={focusCenter} zoom={focusZoom} />
        <MapNearest points={nearestPoints} enabled={nearestEnabled} onClear={onClearSelection} />
        {basemap && (
          <GeoJSON
            data={basemap as unknown as GeoJsonObject}
            style={basemapStyle}
            interactive={false}
            pointToLayer={(_feature, latlng) => L.circleMarker(latlng, { radius: 2.5, color: '#7c8f84', weight: 1, fillColor: '#7c8f84', fillOpacity: 0.65 })}
            onEachFeature={(feature, layer) => {
              const name = String(feature?.properties?.name || '');
              if (!name) return;
              const target = layer as L.Layer & { bindTooltip?: (content: string, options?: L.TooltipOptions) => void };
              if (feature?.properties?.layer === 'dam') {
                const main = name === '青山水库大坝';
                target.bindTooltip?.(name, {
                  permanent: main,
                  direction: 'top',
                  offset: [0, -14],
                  className: 'gis-feature-label',
                });
              } else if (feature?.properties?.layer === 'place' && KEY_PLACES.has(name)) {
                target.bindTooltip?.(name, { permanent: true, direction: 'center', className: 'gis-place-label' });
              }
            }}
          />
        )}
        <ScaleControl position="bottomright" imperial={false} />
        {layers.tracks && <TrackLayer tracks={tracks} />}
        <ObjectLayer
          objects={objects}
          alarms={alarms}
          selectedStationId={selectedStationId}
          onSelectStation={onSelectStation}
          onOpenRisk={onOpenRisk}
          onOpenCamera={onOpenCamera}
          onOpenInspection={onOpenInspection}
        />
        <MeasureLayer mode={measureMode} active={tool === 'distance' || tool === 'area'} points={measurePoints} onAdd={(point) => setMeasurePoints((current) => [...current, point])} />
        <BoxSelectLayer active={tool === 'box'} bounds={boxBounds} onSelect={handleBoxSelect} />
      </MapContainer>

      {showStationCard && selectedStation && (
        <StationCard
          station={selectedStation}
          alarms={alarms}
          series={selectedSeries}
          seriesLoading={seriesLoading}
          seriesError={seriesError}
          seriesThreshold={seriesThreshold}
          onClose={onClearSelection}
          onOpenAlarms={onOpenAlarms}
        />
      )}
      {measurePanel}
      {boxResult && <BoxCard result={boxResult} onClear={clearBox} />}

      {tool !== 'none' && (
        <div className="gis-map-hint">
          {tool === 'box' ? '按住鼠标拖出矩形范围' : '点击地图添加点，点击“完成”结束'}
        </div>
      )}

      {replayLabel && <div className="gis-replay-banner" role="status">{replayLabel}</div>}

      {typeof document !== 'undefined' && document.fullscreenEnabled && (
        <AntTooltip title={fullscreen ? '退出全屏' : '全屏查看'}>
          <button type="button" className="gis-fullscreen-btn" aria-label={fullscreen ? '退出全屏' : '全屏查看'} onClick={() => void toggleFullscreen()}>
            {fullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
          </button>
        </AntTooltip>
      )}

      {!showStationCard && !measurePanel && !boxResult && (
        <div className={`gis-legend${legendOpen ? ' is-open' : ''}`} aria-label="一张图图例">
          <button type="button" className="gis-legend-toggle" aria-expanded={legendOpen} onClick={() => setLegendOpen((open) => !open)}>
            <b>图例 · {attentionCount} 个异常/关注点</b><span>{legendOpen ? '收起' : '展开'}</span>
          </button>
          {legendOpen && (
            <div className="gis-legend-body">
              <section className="gis-legend-group" aria-label="监测状态">
                <b>监测状态 · 实心点</b>
                {(['danger', 'warn', 'quality', 'offline', 'stale', 'no_data', 'normal'] as const).map((state) => (
                  <span key={state}><i style={{ background: STATE_META[state].color }} />{STATE_META[state].label}</span>
                ))}
                <span><i className="gis-legend-selected" />选中点双环</span>
              </section>
              <details className="gis-legend-group">
                <summary>工程对象与巡查 · 空心点 / 轨迹</summary>
                <span><i className="gis-legend-camera" />视频点</span>
                <span><i className="gis-legend-diamond" />危险源</span>
                <span><i className="gis-legend-hazard" />隐患</span>
                <span><i className="gis-legend-dike" />堤防</span>
                <span><i className="gis-legend-inspection" />巡查点</span>
                <span><i className="gis-legend-track" />巡查轨迹</span>
                <span><i className="gis-legend-cluster" />聚合对象</span>
              </details>
              <small>{basemapName}{basemapAttribution ? ` · ${basemapAttribution}` : ''} · 非测绘成果</small>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MeasureLayer({ mode, active, points, onAdd }: {
  mode: 'distance' | 'area' | null;
  active: boolean;
  points: LatLon[];
  onAdd: (point: LatLon) => void;
}) {
  const map = useMap();
  const activeRef = useRef(active);
  const onAddRef = useRef(onAdd);
  activeRef.current = active;
  onAddRef.current = onAdd;
  useEffect(() => {
    const handler = (event: L.LeafletMouseEvent) => {
      if (activeRef.current) onAddRef.current([event.latlng.lat, event.latlng.lng]);
    };
    map.on('click', handler);
    return () => { map.off('click', handler); };
  }, [map]);
  useEffect(() => {
    if (!active) return;
    map.doubleClickZoom.disable();
    return () => { map.doubleClickZoom.enable(); };
  }, [active, map]);
  if (!mode) return null;
  return (
    <>
      {mode === 'distance' && points.length > 1 && (
        <Polyline positions={points} pathOptions={{ color: '#0f6b87', weight: 3, opacity: 0.9 }} />
      )}
      {mode === 'area' && points.length > 2 && (
        <Polygon positions={points} pathOptions={{ color: '#0f6b87', weight: 2.5, fillColor: '#168da2', fillOpacity: 0.18 }} />
      )}
      {points.map((point, index) => (
        <CircleMarker key={`${point[0]}-${point[1]}-${index}`} center={point} radius={4} pathOptions={{ color: '#0f6b87', weight: 2, fillColor: '#fff', fillOpacity: 0.96 }} />
      ))}
    </>
  );
}

function BoxSelectLayer({ active, bounds, onSelect }: {
  active: boolean;
  bounds: GeoBounds | null;
  onSelect: (bounds: GeoBounds) => void;
}) {
  const map = useMap();
  const [draft, setDraft] = useState<GeoBounds | null>(null);
  const startRef = useRef<L.LatLng | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  useEffect(() => {
    if (!active) {
      startRef.current = null;
      setDraft(null);
      return;
    }
    map.dragging.disable();
    map.boxZoom.disable();
    map.doubleClickZoom.disable();
    const down = (event: L.LeafletMouseEvent) => {
      startRef.current = event.latlng;
      setDraft(null);
    };
    const move = (event: L.LeafletMouseEvent) => {
      if (!startRef.current) return;
      setDraft(boundsFrom(startRef.current, event.latlng));
    };
    const up = (event: L.LeafletMouseEvent) => {
      if (!startRef.current) return;
      const next = boundsFrom(startRef.current, event.latlng);
      startRef.current = null;
      setDraft(null);
      if (next.north - next.south > 0.00003 && next.east - next.west > 0.00003) onSelectRef.current(next);
    };
    map.on('mousedown', down);
    map.on('mousemove', move);
    map.on('mouseup', up);
    return () => {
      map.off('mousedown', down);
      map.off('mousemove', move);
      map.off('mouseup', up);
      map.dragging.enable();
      map.boxZoom.enable();
      map.doubleClickZoom.enable();
    };
  }, [active, map]);
  const display = bounds || draft;
  if (!display) return null;
  return (
    <Rectangle
      bounds={[[display.south, display.west], [display.north, display.east]]}
      pathOptions={{ color: '#0f6b87', weight: 2, dashArray: '5 3', fillColor: '#168da2', fillOpacity: 0.12 }}
    />
  );
}

function TrackLayer({ tracks }: { tracks: InspectionTrackPoint[] }) {
  const groups = useMemo(() => {
    const grouped = new Map<number, InspectionTrackPoint[]>();
    for (const point of tracks) {
      const rows = grouped.get(point.task_id) || [];
      rows.push(point);
      grouped.set(point.task_id, rows);
    }
    return Array.from(grouped.values()).map((rows) => [...rows].sort((a, b) => a.recorded_at.localeCompare(b.recorded_at)));
  }, [tracks]);
  return (
    <>
      {groups.map((points) => {
        const positions = points.map((point) => [point.lat, point.lon] as LatLon);
        const km = pathLengthKm(points);
        return (
          <Fragment key={points[0].task_id}>
            {positions.length > 1 && (
              <Polyline positions={positions} pathOptions={{ color: '#2f7f6f', weight: 3, opacity: 0.88 }}>
                <Tooltip sticky>巡查轨迹 · {points.length} 点 · {formatDistance(km)}</Tooltip>
              </Polyline>
            )}
            {points.map((point, index) => {
              const abnormal = point.status === 'abnormal';
              const color = abnormal ? '#bd3d39' : index === 0 ? '#16876b' : index === points.length - 1 ? '#0f6b87' : '#5f7b86';
              return (
                <CircleMarker
                  key={point.id}
                  center={[point.lat, point.lon]}
                  radius={4.5}
                  pathOptions={{ color: '#fff', weight: 1.5, fillColor: color, fillOpacity: 0.95, bubblingMouseEvents: false }}
                >
                  <Tooltip direction="top" offset={[0, -5]} className="gis-inspection-label">
                    {point.point_name} · {abnormal ? '异常' : '正常'} · {formatBusinessTime(point.recorded_at)}
                  </Tooltip>
                </CircleMarker>
              );
            })}
          </Fragment>
        );
      })}
    </>
  );
}

function ObjectLayer({ objects, alarms, selectedStationId, onSelectStation, onOpenRisk, onOpenCamera, onOpenInspection }: {
  objects: MapObject[];
  alarms: SnapshotAlarm[];
  selectedStationId: number | null;
  onSelectStation: (stationId: number) => void;
  onOpenRisk: () => void;
  onOpenCamera: () => void;
  onOpenInspection: () => void;
}) {
  const map = useMap();
  const [zoom, setZoom] = useState(map.getZoom());
  const [viewport, setViewport] = useState(() => ({ size: map.getSize(), bounds: map.getBounds() }));
  useEffect(() => {
    const handleView = () => { setZoom(map.getZoom()); setViewport({ size: map.getSize(), bounds: map.getBounds() }); };
    map.on('moveend resize', handleView);
    return () => { map.off('moveend resize', handleView); };
  }, [map]);
  const clusters = useMemo(() => {
    // 选中点始终独立显示，保留真实坐标，不被坝址聚合吞掉。
    const selected = objects.filter((object) => object.kind === 'station' && object.id === selectedStationId);
    const rest = objects.filter((object) => object.kind !== 'station' || object.id !== selectedStationId);
    return [...clusterObjects(rest, zoom), ...clusterObjects(selected, 18)];
  }, [objects, zoom, selectedStationId]);
  const visibleLabelIds = useMemo(() => {
    const size = viewport.size;
    const candidates = clusters.flatMap((cluster) => cluster.objects.length === 1 ? cluster.objects : [])
      .filter((object) => object.kind === 'station' && (object.id === selectedStationId || stationState(object.station) !== 'normal'))
      .sort((a, b) => {
        const rank = (object: MapObject) => object.id === selectedStationId ? -1 : object.kind === 'station'
          ? ['danger', 'warn', 'quality', 'offline', 'stale', 'no_data'].indexOf(stationState(object.station)) : 9;
        return rank(a) - rank(b) || a.id - b.id;
      });
    const boxes: Array<{ x: number; y: number }> = [];
    const ids = new Set<number>();
    for (const object of candidates) {
      if (!viewport.bounds.contains([object.lat, object.lon])) continue;
      const point = map.latLngToContainerPoint([object.lat, object.lon]);
      if (point.x < 20 || point.x > size.x - 20 || point.y < 35 || point.y > size.y - 20) continue;
      if (boxes.some((box) => Math.abs(box.x - point.x) < 210 && Math.abs(box.y - point.y) < 58)) continue;
      ids.add(object.id);
      boxes.push(point);
      if (ids.size >= 4) break;
    }
    return ids;
  }, [clusters, map, selectedStationId, viewport]);

  return (
    <>
      {clusters.map((cluster) => {
        if (cluster.objects.length > 1) {
          const count = cluster.objects.length;
          const summary = clusterSummary(cluster.objects);
          const color = clusterColor(cluster.objects);
          return (
            <Marker
              key={cluster.key}
              position={[cluster.lat, cluster.lon]}
              icon={L.divIcon({
                className: 'gis-cluster-marker',
                html: `<div class="gis-cluster-bubble" style="background:${color}"><b>${count} 个</b><span>${summary}</span></div>`,
                iconSize: [0, 0],
                iconAnchor: [0, 0],
              })}
              eventHandlers={{ click: () => map.setView([cluster.lat, cluster.lon], Math.min(18, zoom + 2), { animate: false }) }}
            />
          );
        }
        return cluster.objects.map((object) => (
          <ObjectMarker
            key={`${object.kind}-${object.id}`}
            object={object}
            permanentLabel={visibleLabelIds.has(object.id) && object.kind === 'station'}
            alarms={alarms}
            selectedStationId={selectedStationId}
            onSelectStation={onSelectStation}
            onOpenRisk={onOpenRisk}
            onOpenCamera={onOpenCamera}
            onOpenInspection={onOpenInspection}
          />
        ));
      })}
    </>
  );
}

function ObjectMarker({ object, permanentLabel, alarms, selectedStationId, onSelectStation, onOpenRisk, onOpenCamera, onOpenInspection }: {
  object: MapObject;
  permanentLabel: boolean;
  alarms: SnapshotAlarm[];
  selectedStationId: number | null;
  onSelectStation: (stationId: number) => void;
  onOpenRisk: () => void;
  onOpenCamera: () => void;
  onOpenInspection: () => void;
}) {
  if (object.kind === 'station') {
    const state = stationState(object.station);
    const meta = STATE_META[state];
    // 回放时读数是历史值，“正常/预警”是当下口径，标签改写为“回放”避免误读。
    const stateLabel = object.station.replay ? '回放' : meta.label;
    const selected = object.id === selectedStationId;
    const alarmCount = alarmsForStation(alarms, object.id).length;
    return (
      <>
        {(selected || state !== 'normal') && (
          <CircleMarker center={[object.lat, object.lon]} radius={selected ? 17 : 13}
            pathOptions={{ className: selected ? 'gis-point-halo is-selected' : 'gis-point-halo', color: selected ? '#123f57' : meta.color, weight: selected ? 3 : 2, fillOpacity: 0, opacity: 0.9, interactive: false }} />
        )}
        <CircleMarker
          center={[object.lat, object.lon]}
          radius={selected ? 10 : alarmCount > 0 || state !== 'normal' ? 9 : 6}
          pathOptions={{ className: `gis-monitor-point is-${state}`, color: '#ffffff', weight: 2.5, fillColor: meta.color, fillOpacity: 1, bubblingMouseEvents: false }}
          eventHandlers={{ click: () => onSelectStation(object.id) }}
        >
          <Tooltip permanent={permanentLabel} direction="top" offset={[0, -15]} className={`gis-station-label${permanentLabel ? ' is-priority' : ''}`}>
            <b>{stateLabel}</b> · {stationLabel(object.station)}
          </Tooltip>
        </CircleMarker>
      </>
    );
  }

  if (object.kind === 'camera') {
    const state = cameraState(object.station);
    const meta = CAMERA_META[state];
    return (
      <CircleMarker
        center={[object.lat, object.lon]}
        radius={7}
        pathOptions={{ color: meta.color, weight: 2, dashArray: '3 2', fillColor: '#ffffff', fillOpacity: 0.95, bubblingMouseEvents: false }}
      >
        <Tooltip direction="top" offset={[0, -5]} className="gis-inspection-label">{object.name} · {meta.label}</Tooltip>
        <Popup className="gis-popup">
          <div className="gis-popup-body">
            <strong>{object.name}</strong>
            <div><Tag color={meta.color}>{meta.label}</Tag>{enumLabel(object.station.metric_label || object.station.metric)}</div>
            <div className="muted">平台尚未接入 GB28181 / WVP 实时视频，点位只表达设备位置。</div>
            <Button size="small" type="link" onClick={onOpenCamera}>查看视频水尺（离线样例）</Button>
          </div>
        </Popup>
      </CircleMarker>
    );
  }

  if (object.kind === 'risk') {
    const meta = RISK_META[object.risk.risk_level] || RISK_META.medium;
    const status = riskStatusMeta(object.risk.status);
    return (
      <CircleMarker
        center={[object.lat, object.lon]}
        radius={object.risk.risk_level === 'major' ? 10 : 7}
        pathOptions={{ color: meta.color, weight: 2.5, fillColor: '#ffffff', fillOpacity: 0.95, bubblingMouseEvents: false }}
      >
        <Tooltip direction="top" offset={[0, -6]} className="gis-risk-label">
          {object.risk.name}
        </Tooltip>
        <Popup className="gis-popup">
          <div className="gis-popup-body">
            <strong>{object.risk.name}</strong>
            <div><Tag color={meta.color}>{meta.label}</Tag><Tag color={status.color}>{status.label}</Tag>{enumLabel(object.risk.category)} · {object.risk.location || '位置未登记'}</div>
            <div className="muted">责任人：{object.risk.responsible || '未登记'}{object.risk.phone ? ` · ${object.risk.phone}` : ''}</div>
            <div className="muted">复核到期：{formatBusinessTime(object.risk.review_due_at)}</div>
            <Button size="small" type="link" onClick={onOpenRisk}>去风险防控</Button>
          </div>
        </Popup>
      </CircleMarker>
    );
  }

  if (object.kind === 'hazard') {
    const meta = hazardSeverityMeta(object.hazard.severity);
    return (
      <CircleMarker
        center={[object.lat, object.lon]}
        radius={8}
        pathOptions={{ color: meta.color, weight: 2.5, dashArray: '4 2', fillColor: '#ffffff', fillOpacity: 0.96, bubblingMouseEvents: false }}
      >
        <Tooltip direction="top" offset={[0, -6]} className="gis-risk-label">{object.name}</Tooltip>
        <Popup className="gis-popup">
          <div className="gis-popup-body">
            <strong>{object.name}</strong>
            <div><Tag color={meta.color}>{meta.label}</Tag><Tag color={object.hazard.status === 'open' ? 'red' : 'gold'}>{object.hazard.status === 'open' ? '未闭环' : '整改中'}</Tag></div>
            <div className="muted">位置：{object.hazard.point_name || '未关联巡查点'}</div>
            <div className="muted">发现：{formatBusinessTime(object.hazard.created_at)}</div>
            <Button size="small" type="link" onClick={onOpenInspection}>去巡检处置</Button>
          </div>
        </Popup>
      </CircleMarker>
    );
  }

  if (object.kind === 'dike') {
    const meta = RISK_META[object.dike.risk_level] || RISK_META.low;
    return (
      <CircleMarker
        center={[object.lat, object.lon]}
        radius={7}
        pathOptions={{ color: '#7b5a2c', weight: 2, fillColor: meta.color, fillOpacity: 0.85, dashArray: '2 2', bubblingMouseEvents: false }}
      >
        <Tooltip direction="top" offset={[0, -6]} className="gis-risk-label">{object.dike.name}</Tooltip>
        <Popup className="gis-popup">
          <div className="gis-popup-body">
            <strong>{object.dike.name}</strong>
            <div><Tag color={meta.color}>{meta.label}</Tag>{object.dike.length_km} km · {enumLabel(object.dike.status)}</div>
            <div className="muted">责任人：{object.dike.responsible || '未登记'}{object.dike.phone ? ` · ${object.dike.phone}` : ''}</div>
            <div className="muted">最近巡查：{formatBusinessTime(object.dike.last_inspection_at)}</div>
          </div>
        </Popup>
      </CircleMarker>
    );
  }

  return (
    <CircleMarker
      center={[object.lat, object.lon]}
      radius={4.5}
      pathOptions={{ color: '#5f7b86', weight: 1.5, fillColor: '#d7e1e6', fillOpacity: 0.95, bubblingMouseEvents: false }}
    >
      <Tooltip direction="top" offset={[0, -4]} className="gis-inspection-label">{object.point.name}</Tooltip>
      <Popup className="gis-popup">
        <div className="gis-popup-body">
          <strong>{object.point.name}</strong>
          <div>{enumLabel(object.point.category)} · 巡查点 {object.point.code}</div>
          <div className="muted">可查隐患：{(object.point.hazard_types || []).join('、') || '未登记'}</div>
        </div>
      </Popup>
    </CircleMarker>
  );
}

function StationCard({ station, alarms, series, seriesLoading, seriesError, seriesThreshold, onClose, onOpenAlarms }: {
  station: SnapshotStation;
  alarms: SnapshotAlarm[];
  series: StationSeriesPoint[] | undefined;
  seriesLoading: boolean;
  seriesError: boolean;
  seriesThreshold: number | null;
  onClose: () => void;
  onOpenAlarms: () => void;
}) {
  const state = stationState(station);
  const meta = STATE_META[state];
  const age = dataAgeMinutes(station);
  const stationAlarms = alarmsForStation(alarms, station.id);
  const highest = stationAlarms.reduce((min, alarm) => Math.min(min, alarm.level), 4);
  const lastSeen = station.last_seen_at ? formatBusinessTime(station.last_seen_at) : null;
  const twinId = twinStationIdForMetric(station.metric);
  return (
    <section className="gis-station-card" aria-label="测点详情">
      <div className="gis-station-card-head">
        <b>{station.name}</b>
        <Tag color={meta.color}>{meta.label}</Tag>
        <button type="button" aria-label="关闭测点详情" onClick={onClose}>×</button>
      </div>
      <div className="gis-station-card-value">{formatReading(station)}</div>
      <small>
        {enumLabel(station.metric_label || station.metric)} · {state === 'offline'
          ? `设备离线${lastSeen ? `，最后上报 ${lastSeen}` : ''}`
          : station.ts ? `数据 ${formatBusinessTime(station.ts)} · ${formatAge(age)}` : '尚无读数'}
      </small>
      {station.quality_note && (
        <div className="gis-station-card-quality">数据质量：{station.quality_note}</div>
      )}
      <Sparkline station={station} series={series} threshold={seriesThreshold} loading={seriesLoading} error={seriesError} />
      {twinId && (
        <div className="gis-station-card-twin">
          <Link to={`/twin?station=${twinId}`}>在三维场景中查看</Link>
        </div>
      )}
      {stationAlarms.length > 0 && (
        <div className="gis-station-card-alarm">
          <Tag color={alarmLevelMeta(highest).color}>{alarmLevelMeta(highest).label}</Tag>
          未闭环告警 {stationAlarms.length} 条
          <Button size="small" type="link" onClick={onOpenAlarms}>去预警处置</Button>
        </div>
      )}
    </section>
  );
}

function BoxCard({ result, onClear }: { result: BoxResult; onClear: () => void }) {
  const counts = { station: 0, camera: 0, risk: 0, hazard: 0, dike: 0, inspection: 0 };
  for (const object of result.objects) counts[object.kind] += 1;
  const labels: Array<[keyof typeof counts, string]> = [
    ['station', '测点'],
    ['camera', '视频点'],
    ['risk', '危险源'],
    ['hazard', '隐患'],
    ['dike', '堤防'],
    ['inspection', '巡查点'],
  ];
  return (
    <section className="gis-measure-card" aria-label="框选范围统计">
      <div className="gis-station-card-head">
        <b>框选范围 · {result.objects.length} 个对象</b>
        <button type="button" aria-label="清除框选" onClick={onClear}>×</button>
      </div>
      <div className="gis-box-counts">
        {labels.map(([kind, label]) => <span key={kind}>{label} <b>{counts[kind]}</b></span>)}
      </div>
      <small>
        {result.bounds.south.toFixed(5)}, {result.bounds.west.toFixed(5)} — {result.bounds.north.toFixed(5)}, {result.bounds.east.toFixed(5)}
      </small>
      {result.objects.length > 0 && (
        <div className="gis-box-names">
          {result.objects.slice(0, 4).map((object) => <span key={`${object.kind}-${object.id}`}>{object.name}</span>)}
          {result.objects.length > 4 && <span>等 {result.objects.length} 个</span>}
        </div>
      )}
    </section>
  );
}

function MapFocus({ nonce, center, zoom }: { nonce: number; center: LatLon | null; zoom: number }) {
  const map = useMap();
  const lat = center?.[0];
  const lon = center?.[1];
  useEffect(() => {
    if (nonce > 0 && lat !== undefined && lon !== undefined) map.setView([lat, lon], zoom, { animate: false });
  }, [lat, lon, map, nonce, zoom]);
  return null;
}

function MapNearest({ points, enabled, onClear }: { points: GisPoint[]; enabled: boolean; onClear: () => void }) {
  const map = useMap();
  useEffect(() => {
    if (!enabled) return;
    const handleClick = (event: L.LeafletMouseEvent) => {
      onClear();
      const nearest = nearestPoint({ lat: event.latlng.lat, lon: event.latlng.lng }, points);
      if (!nearest) return;
      const typeLabel = { station: '测点', camera: '视频点', risk: '危险源', hazard: '隐患', dike: '堤防', inspection: '巡查点' }[nearest.point.type];
      L.popup()
        .setLatLng(event.latlng)
        .setContent(`<div class="gis-popup-body"><strong>最近对象：${escapeHtml(nearest.point.name)}</strong><div>${typeLabel} · 直线距离 ${formatDistance(nearest.km)}</div><div class="muted">点击位置分析，非测绘成果</div></div>`)
        .openOn(map);
    };
    map.on('click', handleClick);
    return () => { map.off('click', handleClick); };
  }, [enabled, map, onClear, points]);
  return null;
}

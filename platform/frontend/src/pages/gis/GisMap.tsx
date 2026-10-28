import { useEffect, useMemo, useState } from 'react';
import { Button, Tag } from 'antd';
import L from 'leaflet';
import type { Feature, GeoJsonObject, Geometry } from 'geojson';
import { CircleMarker, GeoJSON, MapContainer, Popup, ScaleControl, Tooltip, ZoomControl, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import type { DikeSegment, InspectionPoint, RiskSource, Site } from '../../types/api';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import {
  STATE_META,
  alarmLevelMeta,
  alarmsForStation,
  clusterPoints,
  dataAgeMinutes,
  formatAge,
  formatDistance,
  formatReading,
  nearestPoint,
  stationState,
  type BasemapData,
  type GisPoint,
  type SnapshotAlarm,
  type SnapshotStation,
} from './helpers';

export type LayerKey = 'stations' | 'risks' | 'dikes' | 'inspections';

type LatLon = [number, number];

type GisMapProps = {
  site: Site;
  stations: SnapshotStation[];
  alarms: SnapshotAlarm[];
  risks: RiskSource[];
  dikes: DikeSegment[];
  inspections: InspectionPoint[];
  basemap: BasemapData | null;
  basemapName: string;
  basemapAttribution: string;
  layers: Record<LayerKey, boolean>;
  selectedStationId: number | null;
  focusNonce: number;
  focusCenter: LatLon | null;
  focusZoom: number;
  onSelectStation: (stationId: number) => void;
  onClearSelection: () => void;
  onOpenAlarms: () => void;
  onOpenRisk: () => void;
};

type MapObject =
  | { kind: 'station'; id: number; name: string; lat: number; lon: number; station: SnapshotStation }
  | { kind: 'risk'; id: number; name: string; lat: number; lon: number; risk: RiskSource }
  | { kind: 'dike'; id: number; name: string; lat: number; lon: number; dike: DikeSegment }
  | { kind: 'inspection'; id: number; name: string; lat: number; lon: number; point: InspectionPoint };

type ObjectCluster = { key: string; lat: number; lon: number; objects: MapObject[] };

const RISK_META: Record<string, { label: string; color: string }> = {
  major: { label: '重大', color: '#bd3d39' },
  high: { label: '较大', color: '#d98b16' },
  medium: { label: '一般', color: '#c9a227' },
  low: { label: '较低', color: '#16876b' },
};

const KEY_PLACES = new Set(['青山湖街道', '青山社区', '胜联社区', '环湖村', '朱村', '鹤亭社区']);

const CLUSTER_RADIUS_KM = { low: 3, mid: 0.25 };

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
  if (objects.some((object) => (object.kind === 'station' && stationState(object.station) === 'danger') || (object.kind === 'risk' && object.risk.risk_level === 'major'))) {
    return STATE_META.danger.color;
  }
  if (objects.some((object) => (object.kind === 'station' && stationState(object.station) === 'warn') || (object.kind === 'risk' && object.risk.risk_level === 'high'))) {
    return STATE_META.warn.color;
  }
  if (objects.every((object) => object.kind !== 'station' || ['offline', 'stale', 'no_data'].includes(stationState(object.station)))) {
    return STATE_META.no_data.color;
  }
  return STATE_META.normal.color;
}

function clusterObjects(objects: MapObject[], zoom: number): ObjectCluster[] {
  const radius = zoom < 15 ? CLUSTER_RADIUS_KM.low : zoom < 16 ? CLUSTER_RADIUS_KM.mid : 0;
  return clusterPoints(objects, radius).map((cluster) => ({
    key: cluster.key,
    lat: cluster.lat,
    lon: cluster.lon,
    objects: cluster.items,
  }));
}

export function GisMap({
  site,
  stations,
  alarms,
  risks,
  dikes,
  inspections,
  basemap,
  basemapName,
  basemapAttribution,
  layers,
  selectedStationId,
  focusNonce,
  focusCenter,
  focusZoom,
  onSelectStation,
  onClearSelection,
  onOpenAlarms,
  onOpenRisk,
}: GisMapProps) {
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
    ];
    if (!points.length) return null;
    return [
      points.reduce((sum, point) => sum + point.lat, 0) / points.length,
      points.reduce((sum, point) => sum + point.lon, 0) / points.length,
    ];
  }, [dikes, inspections, located, risks, site]);

  const objects = useMemo<MapObject[]>(() => {
    const list: MapObject[] = [];
    if (layers.stations) {
      for (const station of located) {
        list.push({ kind: 'station', id: station.id, name: station.name, lat: station.lat as number, lon: station.lon as number, station });
      }
    }
    if (layers.risks) {
      for (const risk of risks) {
        if (hasCoordinate(risk.lat) && hasCoordinate(risk.lon)) list.push({ kind: 'risk', id: risk.id, name: risk.name, lat: risk.lat, lon: risk.lon, risk });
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
  }, [dikes, inspections, layers, located, risks]);

  const nearestPoints = useMemo<GisPoint[]>(
    () => objects.map((object) => ({ id: object.id, type: object.kind, name: object.name, lat: object.lat, lon: object.lon })),
    [objects],
  );
  const selectedStation = stations.find((station) => station.id === selectedStationId) || null;

  if (!initialCenter) return <div className="gis-map-empty">站点和测点都没有登记坐标，无法绘制地图。</div>;

  return (
    <div className="gis-map-shell">
      <MapContainer
        key={site.id}
        className="gis-map"
        center={initialCenter}
        zoom={hasCoordinate(site.lat) && hasCoordinate(site.lon) ? 14 : 13}
        minZoom={11}
        maxZoom={17}
        scrollWheelZoom={false}
        attributionControl={false}
        zoomControl={false}
      >
        <ZoomControl position="topright" />
        <MapFocus nonce={focusNonce} center={focusCenter} zoom={focusZoom} />
        <MapNearest points={nearestPoints} />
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
                  direction: main ? 'bottom' : 'top',
                  offset: main ? [0, 18] : [0, -4],
                  className: 'gis-feature-label',
                });
              } else if (feature?.properties?.layer === 'place' && KEY_PLACES.has(name)) {
                target.bindTooltip?.(name, { permanent: true, direction: 'center', className: 'gis-place-label' });
              }
            }}
          />
        )}
        <ScaleControl position="bottomright" imperial={false} />
        <ObjectLayer
          objects={objects}
          alarms={alarms}
          selectedStationId={selectedStationId}
          onSelectStation={onSelectStation}
          onOpenRisk={onOpenRisk}
        />
      </MapContainer>

      {selectedStation && (
        <StationCard station={selectedStation} alarms={alarms} onClose={onClearSelection} onOpenAlarms={onOpenAlarms} />
      )}

      <div className="gis-legend" aria-label="一张图图例">
        <b>图例</b>
        <span><i style={{ background: STATE_META.normal.color }} />正常</span>
        <span><i style={{ background: STATE_META.warn.color }} />关注</span>
        <span><i style={{ background: STATE_META.danger.color }} />预警</span>
        <span><i style={{ background: STATE_META.offline.color }} />离线</span>
        <span><i style={{ background: STATE_META.stale.color }} />超时</span>
        <span><i style={{ background: STATE_META.no_data.color }} />无数据</span>
        <span><i className="gis-legend-diamond" />危险源</span>
        <span><i className="gis-legend-dike" />堤防</span>
        <span><i className="gis-legend-inspection" />巡查点</span>
        <span><i className="gis-legend-cluster" />聚合对象</span>
        <small>{basemapName}{basemapAttribution ? ` · ${basemapAttribution}` : ''} · 非测绘成果</small>
      </div>
    </div>
  );
}

function ObjectLayer({ objects, alarms, selectedStationId, onSelectStation, onOpenRisk }: {
  objects: MapObject[];
  alarms: SnapshotAlarm[];
  selectedStationId: number | null;
  onSelectStation: (stationId: number) => void;
  onOpenRisk: () => void;
}) {
  const map = useMap();
  const [zoom, setZoom] = useState(map.getZoom());
  useEffect(() => {
    const handleZoom = () => setZoom(map.getZoom());
    map.on('zoomend', handleZoom);
    return () => { map.off('zoomend', handleZoom); };
  }, [map]);
  const clusters = useMemo(() => clusterObjects(objects, zoom), [objects, zoom]);

  return (
    <>
      {clusters.map((cluster) => {
        if (cluster.objects.length > 1 && zoom < 16) {
          return (
            <CircleMarker
              key={cluster.key}
              center={[cluster.lat, cluster.lon]}
              radius={16}
              pathOptions={{ color: '#ffffff', weight: 2.5, fillColor: clusterColor(cluster.objects), fillOpacity: 0.94, bubblingMouseEvents: false }}
              eventHandlers={{ click: () => map.setView([cluster.lat, cluster.lon], 16, { animate: false }) }}
            >
              <Tooltip permanent direction="center" className="gis-cluster-count">
                {cluster.objects.length} 个
              </Tooltip>
            </CircleMarker>
          );
        }
        return cluster.objects.map((object) => (
          <ObjectMarker
            key={`${object.kind}-${object.id}`}
            object={object}
            alarms={alarms}
            selectedStationId={selectedStationId}
            onSelectStation={onSelectStation}
            onOpenRisk={onOpenRisk}
          />
        ));
      })}
    </>
  );
}

function ObjectMarker({ object, alarms, selectedStationId, onSelectStation, onOpenRisk }: {
  object: MapObject;
  alarms: SnapshotAlarm[];
  selectedStationId: number | null;
  onSelectStation: (stationId: number) => void;
  onOpenRisk: () => void;
}) {
  if (object.kind === 'station') {
    const state = stationState(object.station);
    const meta = STATE_META[state];
    const selected = object.id === selectedStationId;
    const alarmCount = alarmsForStation(alarms, object.id).length;
    return (
      <CircleMarker
        center={[object.lat, object.lon]}
        radius={selected ? 13 : alarmCount > 0 ? 10 : 8}
        pathOptions={{ color: '#ffffff', weight: 2.5, fillColor: meta.color, fillOpacity: 0.94, bubblingMouseEvents: false }}
        eventHandlers={{ click: () => onSelectStation(object.id) }}
      >
        <Tooltip key={selected ? 'selected' : 'idle'} permanent={selected} direction="top" offset={[0, -8]} className="gis-station-label">
          {stationLabel(object.station)}
        </Tooltip>
      </CircleMarker>
    );
  }

  if (object.kind === 'risk') {
    const meta = RISK_META[object.risk.risk_level] || RISK_META.medium;
    return (
      <CircleMarker
        center={[object.lat, object.lon]}
        radius={object.risk.risk_level === 'major' ? 10 : 7}
        pathOptions={{ color: meta.color, weight: 2.5, fillColor: '#ffffff', fillOpacity: 0.95, bubblingMouseEvents: false }}
      >
        <Tooltip direction="top" permanent={object.risk.risk_level === 'major'} offset={[0, -6]} className="gis-risk-label">
          {object.risk.name}
        </Tooltip>
        <Popup className="gis-popup">
          <div className="gis-popup-body">
            <strong>{object.risk.name}</strong>
            <div><Tag color={meta.color}>{meta.label}</Tag>{enumLabel(object.risk.category)} · {object.risk.location || '位置未登记'}</div>
            <div className="muted">责任人：{object.risk.responsible || '未登记'}{object.risk.phone ? ` · ${object.risk.phone}` : ''}</div>
            <div className="muted">复核到期：{formatBusinessTime(object.risk.review_due_at)}</div>
            <Button size="small" type="link" onClick={onOpenRisk}>去风险防控</Button>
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

function StationCard({ station, alarms, onClose, onOpenAlarms }: {
  station: SnapshotStation;
  alarms: SnapshotAlarm[];
  onClose: () => void;
  onOpenAlarms: () => void;
}) {
  const state = stationState(station);
  const meta = STATE_META[state];
  const age = dataAgeMinutes(station);
  const stationAlarms = alarmsForStation(alarms, station.id);
  const highest = stationAlarms.reduce((min, alarm) => Math.min(min, alarm.level), 4);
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
          ? '设备离线'
          : station.ts ? `数据 ${formatBusinessTime(station.ts)} · ${formatAge(age)}` : '尚无读数'}
      </small>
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

function MapFocus({ nonce, center, zoom }: { nonce: number; center: LatLon | null; zoom: number }) {
  const map = useMap();
  const lat = center?.[0];
  const lon = center?.[1];
  useEffect(() => {
    if (nonce > 0 && lat !== undefined && lon !== undefined) map.setView([lat, lon], zoom, { animate: false });
  }, [lat, lon, map, nonce, zoom]);
  return null;
}

function MapNearest({ points }: { points: GisPoint[] }) {
  const map = useMap();
  useEffect(() => {
    const handleClick = (event: L.LeafletMouseEvent) => {
      const nearest = nearestPoint({ lat: event.latlng.lat, lon: event.latlng.lng }, points);
      if (!nearest) return;
      const typeLabel = { station: '测点', risk: '危险源', dike: '堤防', inspection: '巡查点' }[nearest.point.type];
      L.popup()
        .setLatLng(event.latlng)
        .setContent(`<div class="gis-popup-body"><strong>最近对象：${escapeHtml(nearest.point.name)}</strong><div>${typeLabel} · 直线距离 ${formatDistance(nearest.km)}</div><div class="muted">点击位置分析，非测绘成果</div></div>`)
        .openOn(map);
    };
    map.on('click', handleClick);
    return () => { map.off('click', handleClick); };
  }, [map, points]);
  return null;
}

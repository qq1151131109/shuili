import { Alert, Card, Col, Empty, Input, List, Row, Select, Space, Tag, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { CircleMarker, GeoJSON, MapContainer, Popup, Tooltip, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import type { Site, Station } from '../../types/api';
import { enumLabel } from '../../utils/display';
import type { GeoJsonObject } from 'geojson';

type SnapshotStation = {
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
  tone?: 'danger' | 'warn' | 'normal' | string;
  source?: string | null;
};

type TwinSnapshot = { stations: SnapshotStation[] };
type GisStation = SnapshotStation & { lat: number | null; lon: number | null };
type LatLon = [number, number];

function hasCoordinate(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function stationTone(tone: string | undefined) {
  if (tone === 'danger') return { color: '#bd3d39', label: '预警' };
  if (tone === 'warn') return { color: '#d98b16', label: '关注' };
  return { color: '#1684a5', label: '正常' };
}

export function GisPage() {
  const { siteId, site, sites, setSiteId, stations } = useSite();
  const [stationSearch, setStationSearch] = useState('');
  const [selectedStationId, setSelectedStationId] = useState<number | null>(null);
  const contextGeoJson = useQuery({ queryKey: ['gis-context'], queryFn: async ({ signal }) => {
    const response = await fetch('/geo/local-context.geojson', { signal });
    if (!response.ok) throw new Error('离线矢量背景加载失败');
    return response.json() as Promise<GeoJsonObject & { attribution?: string }>;
  }, staleTime: Infinity });
  const snapshot = useQuery({
    queryKey: ['gis-snapshot', siteId],
    queryFn: ({ signal }) => api<TwinSnapshot>(`/api/twin/snapshot?site_id=${siteId}&points=2`, { signal }),
    enabled: Boolean(siteId),
  });

  const stationById = useMemo(() => new Map<number, Station>(stations.map((station) => [station.id, station])), [stations]);
  const gisStations = useMemo<GisStation[]>(() => {
    const source: SnapshotStation[] = snapshot.data?.stations ?? stations;
    return source.map((point) => {
      const archived = stationById.get(point.id);
      const lat = hasCoordinate(point.lat) ? point.lat : (hasCoordinate(archived?.lat) ? archived.lat : null);
      const lon = hasCoordinate(point.lon) ? point.lon : (hasCoordinate(archived?.lon) ? archived.lon : null);
      return {
        ...archived,
        ...point,
        lat,
        lon,
        name: point.name || archived?.name || `测点 ${point.id}`,
        metric: point.metric || archived?.metric || '',
        metric_label: point.metric_label || archived?.metric_label,
        unit: point.unit || archived?.unit,
      };
    });
  }, [snapshot.data?.stations, stationById, stations]);

  const locatedStations = useMemo(() => gisStations.filter((station): station is GisStation & { lat: number; lon: number } => hasCoordinate(station.lat) && hasCoordinate(station.lon)), [gisStations]);
  const coordinateGroups = useMemo(() => {
    const groups = new Map<string, (GisStation & { lat: number; lon: number })[]>();
    for (const station of locatedStations) {
      const key = `${station.lat},${station.lon}`;
      groups.set(key, [...(groups.get(key) || []), station]);
    }
    return Array.from(groups.entries());
  }, [locatedStations]);
  const sitePosition: LatLon | null = site && hasCoordinate(site.lat) && hasCoordinate(site.lon) ? [site.lat, site.lon] : null;
  const mapCenter = useMemo<LatLon | null>(() => {
    if (sitePosition) return sitePosition;
    if (!locatedStations.length) return null;
    return [
      locatedStations.reduce((sum, item) => sum + item.lat, 0) / locatedStations.length,
      locatedStations.reduce((sum, item) => sum + item.lon, 0) / locatedStations.length,
    ];
  }, [locatedStations, sitePosition]);
  const selectedStation = locatedStations.find((station) => station.id === selectedStationId);
  const focusedPosition: LatLon | null = selectedStation ? [selectedStation.lat, selectedStation.lon] : mapCenter;
  const filteredStations = useMemo(() => {
    const needle = stationSearch.trim().toLocaleLowerCase();
    if (!needle) return gisStations;
    return gisStations.filter((station) => [station.name, station.code, station.metric_label, station.metric]
      .some((value) => String(value ?? '').toLocaleLowerCase().includes(needle)));
  }, [gisStations, stationSearch]);

  const siteOptions = sites.map((item: Site) => ({
    value: item.id,
    label: `${item.name}（${item.code}${item.region ? ` · ${item.region}` : ''}）`,
  }));

  return (
    <div className="page-wrap">
      <PageHeader
        title="GIS 一张图"
        description="基于平台测站档案坐标展示真实点位；没有坐标时不生成虚构布点。"
        extra={(
          <Select
            aria-label="搜索并选择站点"
            showSearch
            value={siteId ?? undefined}
            placeholder="搜索站点"
            options={siteOptions}
            filterOption={(input, option) => String(option?.label ?? '').toLocaleLowerCase().includes(input.toLocaleLowerCase())}
            onChange={(value: number) => { setSelectedStationId(null); setSiteId(value); }}
            style={{ width: 300, maxWidth: '100%' }}
            disabled={!siteOptions.length}
          />
        )}
      />

      {!siteId || !site ? (
        <Card><Empty description="请先选择有权限的水库站点" /></Card>
      ) : (
        <>
          {snapshot.isError && <Alert className="section-row" type="error" showIcon message="快照数据加载失败" description="测点实时读数暂不可用；仍可查看已加载的站点档案与坐标。" />}
          {contextGeoJson.isError && <Alert className="section-row" type="warning" showIcon message="离线矢量背景暂不可用" description="测点数据仍来自平台 API；地图背景资源加载失败，不影响测点明细。" />}
          {!locatedStations.length && (
            <Alert
              className="section-row"
              type="warning"
              showIcon
              message="当前没有可绘制的真实测点坐标"
              description="页面不会按测点序号或站点位置补造坐标。下方地图仅在站点本身有真实经纬度时定位，否则以明确示意态代替地图。"
            />
          )}

          <Row gutter={[16, 16]} className="section-row">
            <Col xs={24} xl={16}>
              <Card title={`${site.name} · 测点分布`} extra={<Typography.Text type="secondary">真实坐标 {locatedStations.length} / {gisStations.length}</Typography.Text>}>
                {mapCenter ? (
                  <MapContainer key={siteId} center={mapCenter} zoom={sitePosition ? 12 : 13} scrollWheelZoom style={{ background: '#edf4f6', height: 520, width: '100%', borderRadius: 8 }}>
                    <MapFocusUpdater center={focusedPosition ?? mapCenter} zoom={selectedStation ? 15 : (sitePosition ? 12 : 13)} />
                    {contextGeoJson.data && <GeoJSON data={contextGeoJson.data} style={(feature) => ({ color: feature?.properties?.layer === 'river' ? '#7baabb' : '#b5c3ca', weight: feature?.properties?.layer === 'river' ? 2 : 1, fillColor: '#d8e8ec', fillOpacity: 0.25 })} />}
                    {coordinateGroups.map(([key, group]) => {
                      const first = group[0];
                      const tone = stationTone(group.some((item) => item.tone === 'danger') ? 'danger' : group.some((item) => item.tone === 'warn') ? 'warn' : 'normal');
                      return <CircleMarker key={key} center={[first.lat, first.lon]} radius={group.length > 1 ? 13 : 8} pathOptions={{ color: tone.color, fillColor: tone.color, fillOpacity: 0.82, weight: 2 }}>
                        <Tooltip permanent direction="center" className="map-count">{group.length}</Tooltip><Popup><strong>{group.length > 1 ? `同一档案坐标 · ${group.length} 个测点` : first.name}</strong>{group.map((station) => <div key={station.id}><b>{station.name}</b> · {enumLabel(station.metric_label || station.metric)}：{station.value ?? '暂无读数'} {station.unit || ''}</div>)}<div>坐标：{first.lat.toFixed(6)}, {first.lon.toFixed(6)}</div></Popup>
                      </CircleMarker>;
                    })}
                  </MapContainer>
                ) : (
                  <div style={{ minHeight: 520, display: 'grid', placeItems: 'center', border: '1px dashed #c7d4dd', borderRadius: 8, background: '#f7fafc' }}>
                    <Empty description="无真实坐标，地图未绘制示意点位" />
                  </div>
                )}
                <Typography.Paragraph className="boundary-note" type="secondary">背景为本地离线矢量参考，不是水库测绘成果。{contextGeoJson.data?.attribution || ''} 共 {coordinateGroups.length} 个坐标位置、{locatedStations.length} 个测点；同坐标点位已合并，点击查看全部读数。</Typography.Paragraph>
                {mapCenter && !locatedStations.length && (
                  <Typography.Paragraph type="secondary" style={{ margin: '12px 0 0' }}>
                    地图中心仅使用站点档案的真实坐标；尚无测点可定位。
                  </Typography.Paragraph>
                )}
              </Card>
            </Col>
            <Col xs={24} xl={8}>
              <Card title="站点信息" className="section-row" style={{ marginTop: 0 }}>
                <Space direction="vertical" size={8} style={{ width: '100%' }}>
                  <Typography.Text strong>{site.name}</Typography.Text>
                  <Typography.Text type="secondary">编码：{site.code}</Typography.Text>
                  <Typography.Text type="secondary">地区：{site.region || '未登记'}</Typography.Text>
                  <Typography.Text type="secondary">
                    坐标：{sitePosition ? `${sitePosition[0].toFixed(6)}, ${sitePosition[1].toFixed(6)}` : '未登记'}
                  </Typography.Text>
                  <Space wrap aria-label="测点图例">
                    <Tag color="#1684a5">正常</Tag>
                    <Tag color="#d98b16">关注</Tag>
                    <Tag color="#bd3d39">预警</Tag>
                  </Space>
                </Space>
              </Card>
              <Card
                className="section-row"
                title={`测点 ${filteredStations.length} / ${gisStations.length}`}
                extra={<Typography.Text type="secondary">可按名称、编码或指标搜索</Typography.Text>}
              >
                <Input.Search
                  allowClear
                  value={stationSearch}
                  onChange={(event) => setStationSearch(event.target.value)}
                  placeholder="搜索测点 / 指标"
                  aria-label="搜索测点"
                />
                <List
                  style={{ maxHeight: 410, overflowY: 'auto', marginTop: 8 }}
                  loading={snapshot.isLoading && stations.length === 0}
                  dataSource={filteredStations}
                  locale={{ emptyText: <Empty description={stationSearch ? '没有匹配的测点' : '暂无测点'} /> }}
                  renderItem={(station) => {
                    const tone = stationTone(station.tone);
                    const hasLocation = hasCoordinate(station.lat) && hasCoordinate(station.lon);
                    return (
                      <List.Item
                        key={station.id}
                        onClick={() => setSelectedStationId(hasLocation ? station.id : null)}
                        style={{ cursor: hasLocation ? 'pointer' : 'default', background: selectedStationId === station.id ? '#f0f8fb' : undefined, paddingInline: 8 }}

                      >
                        <List.Item.Meta
                          title={<Space><span style={{ color: tone.color }}>●</span><span>{station.name}</span>{station.tone && <Tag color={tone.color}>{tone.label}</Tag>}</Space>}
                          description={<Space direction="vertical" size={2}><Typography.Text strong>{station.value ?? '暂无读数'} {station.unit === '-' ? '' : station.unit}</Typography.Text><Typography.Text type="secondary">{enumLabel(station.metric_label || station.metric)} · {hasLocation ? `${station.lat!.toFixed(5)}, ${station.lon!.toFixed(5)}` : '坐标未登记'}</Typography.Text></Space>}
                        />
                      </List.Item>
                    );
                  }}
                />
              </Card>
            </Col>
          </Row>
        </>
      )}
    </div>
  );
}

function MapFocusUpdater({ center, zoom }: { center: LatLon; zoom: number }) {
  const map = useMap();
  useEffect(() => { map.setView(center, zoom); }, [center, map, zoom]);
  return null;
}

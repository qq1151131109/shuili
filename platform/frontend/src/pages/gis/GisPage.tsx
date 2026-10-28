import { AimOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Checkbox, Col, Empty, Input, List, Row, Space, Spin, Tabs, Tag, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import type { DikeSegment, InspectionPoint, RiskSource, Station } from '../../types/api';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import { GisMap, type LayerKey } from './GisMap';
import {
  STATE_META,
  alarmLevelMeta,
  alarmsForStation,
  basemapForSite,
  dataAgeMinutes,
  distanceKm,
  formatAge,
  formatDistance,
  formatReading,
  overLimitText,
  primaryLevelStation,
  searchStations,
  stationState,
  type BasemapData,
  type BasemapManifest,
  type SnapshotAlarm,
  type SnapshotStation,
} from './helpers';

type LatLon = [number, number];
type FocusTarget = { kind: 'site' | 'station' | 'risk' | 'dike' | 'inspection'; id?: number; nonce: number };

type TwinSnapshot = {
  site: { id: number; name: string };
  generated_at: string;
  stations: SnapshotStation[];
  alarms: SnapshotAlarm[];
};

const REGIONAL_BBOX: [number, number, number, number] = [117.78, 29.48, 120.75, 30.84];

function hasCoordinate(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function toSnapshotStation(station: Station): SnapshotStation {
  return {
    id: station.id,
    code: station.code,
    name: station.name,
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
  const counts = { danger: 0, warn: 0, offline: 0, stale: 0, no_data: 0, normal: 0 };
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

export function GisPage() {
  const navigate = useNavigate();
  const { siteId, site, stations } = useSite();
  const [search, setSearch] = useState('');
  const [layers, setLayers] = useState<Record<LayerKey, boolean>>({ stations: true, risks: true, dikes: true, inspections: true });
  const [selectedStationId, setSelectedStationId] = useState<number | null>(null);
  const [focus, setFocus] = useState<FocusTarget>({ kind: 'site', nonce: 0 });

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
  const gisStations = useMemo<SnapshotStation[]>(() => {
    const source = snapshot.data?.stations ?? (snapshot.isError ? stations.map(toSnapshotStation) : []);
    return source.map((station) => {
      const archived = stationById.get(station.id);
      return {
        ...archived,
        ...station,
        lat: hasCoordinate(station.lat) ? station.lat : archived?.lat ?? null,
        lon: hasCoordinate(station.lon) ? station.lon : archived?.lon ?? null,
        status: station.status ?? archived?.status,
        last_seen_at: station.last_seen_at ?? archived?.last_seen_at,
        expected_interval_minutes: station.expected_interval_minutes ?? archived?.expected_interval_minutes,
      };
    });
  }, [snapshot.data?.stations, snapshot.isError, stationById, stations]);
  const alarms = snapshot.data?.alarms ?? [];
  const riskRows = useMemo(() => risks.data ?? [], [risks.data]);
  const dikeRows = useMemo(() => dikes.data ?? [], [dikes.data]);
  const inspectionRows = useMemo(() => inspections.data ?? [], [inspections.data]);
  const locatedStations = useMemo(
    () => gisStations.filter((station) => hasCoordinate(station.lat) && hasCoordinate(station.lon)),
    [gisStations],
  );
  const primary = useMemo(() => primaryLevelStation(gisStations), [gisStations]);
  const limit = primary ? overLimitText(primary.value, site?.flood_limit_level) : { text: '', danger: false };
  const readingClock = primary?.ts ? formatBusinessTime(primary.ts).slice(-5) : '暂无数据';
  const counts = useMemo(() => stateCounts(gisStations), [gisStations]);
  const dataIssues = counts.offline + counts.stale + counts.no_data;
  const criticalAlarms = alarms.filter((alarm) => alarm.level <= 2).length;
  const openRisks = riskRows.filter((risk) => risk.status !== 'controlled');
  const majorRisks = openRisks.filter((risk) => risk.risk_level === 'major').length;
  const highRisks = openRisks.filter((risk) => risk.risk_level === 'high').length;
  const countsReady = snapshot.isSuccess || snapshot.isError;
  const snapshotLoading = snapshot.isLoading && !snapshot.data;
  const risksLoading = risks.isLoading && !risks.data;
  const dikesLoading = dikes.isLoading && !dikes.data;
  const inspectionsLoading = inspections.isLoading && !inspections.data;

  const filteredStations = useMemo(() => {
    const rows = searchStations(gisStations, search);
    return [...rows].sort((a, b) => {
      const delta = STATE_META[stationState(a)].order - STATE_META[stationState(b)].order;
      return delta !== 0 ? delta : a.name.localeCompare(b.name, 'zh-CN');
    });
  }, [gisStations, search]);

  const focusCenter = useMemo<LatLon | null>(() => {
    if (focus.kind === 'site') {
      if (site && hasCoordinate(site.lat) && hasCoordinate(site.lon)) return [site.lat, site.lon];
      const points = [
        ...locatedStations,
        ...riskRows.filter((risk) => hasCoordinate(risk.lat) && hasCoordinate(risk.lon)),
        ...dikeRows.filter((dike) => hasCoordinate(dike.lat) && hasCoordinate(dike.lon)),
        ...inspectionRows.filter((point) => hasCoordinate(point.lat) && hasCoordinate(point.lon)),
      ];
      if (!points.length) return null;
      return [
        points.reduce((sum, point) => sum + (point.lat as number), 0) / points.length,
        points.reduce((sum, point) => sum + (point.lon as number), 0) / points.length,
      ];
    }
    const found = focus.kind === 'station'
      ? gisStations.find((item) => item.id === focus.id)
      : focus.kind === 'risk'
        ? riskRows.find((item) => item.id === focus.id)
        : focus.kind === 'dike'
          ? dikeRows.find((item) => item.id === focus.id)
          : inspectionRows.find((item) => item.id === focus.id);
    if (!found || !hasCoordinate(found.lat) || !hasCoordinate(found.lon)) return null;
    return [found.lat, found.lon];
  }, [dikeRows, focus, gisStations, inspectionRows, locatedStations, riskRows, site]);

  const focusZoom = focus.kind === 'site' ? 14 : 16;
  const basemapName = manifest.isLoading
    ? '底图索引加载中'
    : basemap.isLoading
      ? '离线底图加载中'
      : basemap.isError
        ? '底图不可用'
        : entry?.name || (basemapFile ? '区域参考底图' : '无离线底图');
  const basemapAttribution = entry?.attribution || (basemapFile && !entry ? 'Natural Earth（公共领域）' : '');

  function focusOn(kind: FocusTarget['kind'], id?: number) {
    setFocus((current) => ({ kind, id, nonce: current.nonce + 1 }));
  }

  function selectStation(id: number, move = true) {
    setSelectedStationId(id);
    if (move) focusOn('station', id);
  }

  function refresh() {
    void snapshot.refetch();
    void risks.refetch();
    void dikes.refetch();
    void inspections.refetch();
    if (basemapFile) void basemap.refetch();
  }

  if (!siteId || !site) {
    return (
      <div className="page-wrap gis-page">
        <PageHeader title="工程一张图" description="按空间位置汇总工程布置、测点状态、告警与风险。" />
        <Card><Empty description="请先选择有权限的水库站点" /></Card>
      </div>
    );
  }

  const refreshing = snapshot.isFetching || risks.isFetching || dikes.isFetching || inspections.isFetching;
  const layerError = risks.isError || dikes.isError || inspections.isError;

  return (
    <div className="page-wrap gis-page">
      <PageHeader
        title={`${site.name} · 工程一张图`}
        description="工程布置、测点状态、未闭环告警与风险按空间位置汇总；底图为离线示意，不替代现场测绘。"
        extra={(
          <Space wrap>
            <Button icon={<ReloadOutlined />} loading={refreshing} onClick={refresh}>刷新</Button>
            <Button onClick={() => navigate('/profile')}>一库一档</Button>
          </Space>
        )}
      />

      <div className="gis-summary">
        <Kpi
          label="当前水位"
          value={primary ? formatReading(primary) : '—'}
          note={primary ? `${primary.name} · ${limit.text} · ${readingClock}` : '未接入水位站'}
          error={snapshot.isError}
          loading={snapshotLoading}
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
          note={countsReady ? `离线 ${counts.offline} · 超时 ${counts.stale} · 无数据 ${counts.no_data} · 共 ${gisStations.length} 个` : '测点状态未取到'}
          error={snapshot.isError}
          loading={snapshotLoading}
          tone={dataIssues > 0 ? 'warn' : undefined}
        />
        <Kpi
          label="未闭环危险源"
          value={openRisks.length}
          note={openRisks.length ? `重大 ${majorRisks} · 较大 ${highRisks} · 共 ${riskRows.length} 项` : '当前没有未闭环危险源'}
          error={risks.isError}
          loading={risksLoading}
          tone={majorRisks > 0 ? 'danger' : openRisks.length ? 'warn' : undefined}
        />
      </div>

      <div className="gis-freshness">
        <span>数据生成：{snapshot.data?.generated_at ? formatBusinessTime(snapshot.data.generated_at) : '不可用'}</span>
        <span>最新水位读数：{primary?.ts ? formatBusinessTime(primary.ts) : '不可用'}</span>
        <span>底图：{basemapName}</span>
        <span>自动刷新：60 秒</span>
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
          description="地图只显示已登记的测点和工程要素。可在 /geo/basemaps.json 增加该库区的离线底图。"
        />
      )}

      <Row gutter={[16, 16]} className="section-row">
        <Col xs={24} xl={16}>
          <Card
            className="gis-map-card"
            title={`${site.name} · 测点与工程要素`}
            extra={<Typography.Text type="secondary">{basemapName}</Typography.Text>}
          >
            <div className="gis-toolbar">
              <Space wrap size={[12, 4]}>
                <Checkbox checked={layers.stations} onChange={(event) => setLayers((current) => ({ ...current, stations: event.target.checked }))}>测点</Checkbox>
                <Checkbox checked={layers.risks} onChange={(event) => setLayers((current) => ({ ...current, risks: event.target.checked }))}>危险源</Checkbox>
                <Checkbox checked={layers.dikes} onChange={(event) => setLayers((current) => ({ ...current, dikes: event.target.checked }))}>堤防</Checkbox>
                <Checkbox checked={layers.inspections} onChange={(event) => setLayers((current) => ({ ...current, inspections: event.target.checked }))}>巡查点</Checkbox>
              </Space>
              <Space wrap>
                <Typography.Text type="secondary">数字气泡为同区域聚合，点击放大；点击空白查最近对象</Typography.Text>
                <Button size="small" icon={<AimOutlined />} onClick={() => focusOn('site')}>复位视图</Button>
              </Space>
            </div>
            <GisMap
              site={site}
              stations={gisStations}
              alarms={alarms}
              risks={riskRows}
              dikes={dikeRows}
              inspections={inspectionRows}
              basemap={basemap.data ?? null}
              basemapName={basemapName}
              basemapAttribution={basemapAttribution}
              layers={layers}
              selectedStationId={selectedStationId}
              focusNonce={focus.nonce}
              focusCenter={focusCenter}
              focusZoom={focusZoom}
              onSelectStation={(id) => selectStation(id, false)}
              onClearSelection={() => setSelectedStationId(null)}
              onOpenAlarms={() => navigate('/alarms')}
              onOpenRisk={() => navigate('/risk')}
            />
          </Card>
        </Col>

        <Col xs={24} xl={8}>
          <Card className="gis-info-card" title="站点信息">
            <div className="gis-site-grid">
              <span>编码</span><b>{site.code}</b>
              <span>地区</span><b>{site.region || '未登记'}</b>
              <span>管理单位</span><b>{site.manager || '未登记'}</b>
              <span>汛限水位</span><b>{site.flood_limit_level ?? '未登记'}{site.flood_limit_level !== null && site.flood_limit_level !== undefined ? ' m' : ''}</b>
              <span>坝顶高程</span><b>{site.crest_elevation ?? '未登记'}{site.crest_elevation !== null && site.crest_elevation !== undefined ? ' m' : ''}</b>
              <span>责任人</span><b>{site.responsibility?.management?.name || '未登记'}{site.responsibility?.management?.phone ? ` · ${site.responsibility.management.phone}` : ''}</b>
              <span>坐标</span>
              <b>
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

          <Card className="gis-object-card section-row" title="图层与对象" extra={<Typography.Text type="secondary">{locatedStations.length} 个测点已定位</Typography.Text>}>
            <Tabs
              size="small"
              items={[
                {
                  key: 'stations',
                  label: `测点 ${gisStations.length}`,
                  children: (
                    <>
                      <Input.Search
                        allowClear
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        onSearch={(value) => {
                          const first = searchStations(gisStations, value)[0];
                          if (first) selectStation(first.id);
                        }}
                        onPressEnter={(event) => {
                          const first = searchStations(gisStations, event.currentTarget.value)[0];
                          if (first) selectStation(first.id);
                        }}
                        placeholder="搜索测点 / 编码 / 指标"
                        aria-label="搜索测点"
                      />
                      {snapshotLoading ? <LoadingRow message="正在加载测点读数" /> : snapshot.isError ? (
                        <ErrorRow message="测点读数加载失败" retry={() => void snapshot.refetch()} />
                      ) : (
                        <List
                          className="gis-list"
                          dataSource={filteredStations}
                          locale={{ emptyText: <Empty description={search ? '没有匹配的测点' : '暂无测点'} /> }}
                          renderItem={(station) => {
                            const state = stationState(station);
                            const meta = STATE_META[state];
                            const age = dataAgeMinutes(station);
                            const distance = hasCoordinate(station.lat) && hasCoordinate(station.lon) && hasCoordinate(site.lat) && hasCoordinate(site.lon)
                              ? formatDistance(distanceKm({ lat: site.lat, lon: site.lon }, { lat: station.lat, lon: station.lon }))
                              : null;
                            const stationAlarms = alarmsForStation(alarms, station.id);
                            return (
                              <List.Item className={`gis-list-item${selectedStationId === station.id ? ' is-selected' : ''}`} onClick={() => selectStation(station.id)}>
                                <div className="gis-row">
                                  <i className="gis-dot" style={{ background: meta.color }} />
                                  <div className="gis-row-main">
                                    <div className="gis-row-title"><b>{station.name}</b><Tag color={meta.color}>{meta.label}</Tag>{stationAlarms.length > 0 && <Tag color="red">{stationAlarms.length} 条告警</Tag>}</div>
                                    <small>{enumLabel(station.metric_label || station.metric)} · {distance ? `距坝址 ${distance}` : '坐标未登记'}</small>
                                    <small>{state === 'offline' ? '设备离线' : station.ts ? `数据 ${formatBusinessTime(station.ts)} · ${formatAge(age)}` : '尚无读数'}</small>
                                  </div>
                                  <div className="gis-row-value">
                                    <strong>{formatReading(station)}</strong>
                                    {hasCoordinate(station.lat) && hasCoordinate(station.lon) && <Button size="small" type="link" onClick={(event) => { event.stopPropagation(); selectStation(station.id); }}>定位</Button>}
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
                  label: `告警 ${alarms.length}`,
                  children: snapshotLoading ? <LoadingRow message="正在加载告警" /> : snapshot.isError ? (
                    <ErrorRow message="告警加载失败" retry={() => void snapshot.refetch()} />
                  ) : alarms.length === 0 ? <Empty description="当前没有未闭环告警" /> : (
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
                  ),
                },
                {
                  key: 'risks',
                  label: `危险源 ${riskRows.length}`,
                  children: risksLoading ? <LoadingRow message="正在加载危险源" /> : risks.isError ? (
                    <ErrorRow message="危险源加载失败" retry={() => void risks.refetch()} />
                  ) : riskRows.length === 0 ? <Empty description="暂无危险源" /> : (
                    <List
                      className="gis-list"
                      dataSource={riskRows}
                      renderItem={(risk) => {
                        const meta = riskMeta(risk.risk_level);
                        return (
                          <List.Item className="gis-list-item" onClick={() => focusOn('risk', risk.id)}>
                            <div className="gis-row">
                              <Tag color={meta.color}>{meta.label}</Tag>
                              <div className="gis-row-main">
                                <div className="gis-row-title"><b>{risk.name}</b>{risk.status === 'controlled' && <Tag>已管控</Tag>}</div>
                                <small>{enumLabel(risk.category)} · {risk.location || '位置未登记'}</small>
                                <small>责任人：{risk.responsible || '未登记'}</small>
                              </div>
                              <span className="gis-row-link">定位</span>
                            </div>
                          </List.Item>
                        );
                      }}
                    />
                  ),
                },
                {
                  key: 'dikes',
                  label: `堤防 ${dikeRows.length}`,
                  children: dikesLoading ? <LoadingRow message="正在加载堤防" /> : dikes.isError ? (
                    <ErrorRow message="堤防加载失败" retry={() => void dikes.refetch()} />
                  ) : dikeRows.length === 0 ? <Empty description="暂无堤防分段" /> : (
                    <List
                      className="gis-list"
                      dataSource={dikeRows}
                      renderItem={(dike) => {
                        const meta = riskMeta(dike.risk_level);
                        return (
                          <List.Item className="gis-list-item" onClick={() => focusOn('dike', dike.id)}>
                            <div className="gis-row">
                              <Tag color={meta.color}>{meta.label}</Tag>
                              <div className="gis-row-main">
                                <div className="gis-row-title"><b>{dike.name}</b><Tag>{enumLabel(dike.status)}</Tag></div>
                                <small>{dike.length_km} km · {dike.dike_type} · {dike.grade} 级</small>
                                <small>最近巡查：{formatBusinessTime(dike.last_inspection_at)}</small>
                              </div>
                              <span className="gis-row-link">定位</span>
                            </div>
                          </List.Item>
                        );
                      }}
                    />
                  ),
                },
                {
                  key: 'inspections',
                  label: `巡查点 ${inspectionRows.length}`,
                  children: inspectionsLoading ? <LoadingRow message="正在加载巡查点" /> : inspections.isError ? (
                    <ErrorRow message="巡查点加载失败" retry={() => void inspections.refetch()} />
                  ) : inspectionRows.length === 0 ? <Empty description="暂无巡查点" /> : (
                    <List
                      className="gis-list"
                      dataSource={inspectionRows}
                      renderItem={(point) => (
                        <List.Item className="gis-list-item" onClick={() => focusOn('inspection', point.id)}>
                          <div className="gis-row">
                            <i className="gis-dot is-inspection" />
                            <div className="gis-row-main">
                              <div className="gis-row-title"><b>{point.name}</b><Tag>{enumLabel(point.category)}</Tag></div>
                              <small>{point.code} · 可查隐患：{(point.hazard_types || []).join('、') || '未登记'}</small>
                            </div>
                            <span className="gis-row-link">定位</span>
                          </div>
                        </List.Item>
                      )}
                    />
                  ),
                },
              ]}
            />
          </Card>
        </Col>
      </Row>
    </div>
  );
}

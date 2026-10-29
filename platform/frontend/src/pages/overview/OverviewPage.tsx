import { Alert, Button, Card, Col, Empty, Popover, Progress, Row, Space, Table, Tag, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { DecisionPipeline } from '../../components/DecisionPipeline';
import { PageHeader } from '../../components/PageChrome';
import { WaterRainChart } from '../../components/WaterRainChart';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import type { Alarm, Overview, RainCapacity, Site, Station, TimeSeries } from '../../types/api';
import '../../styles/workbench.css';

type RainfallSummary = {
  rainfall_24h: number | null;
  rainfall_24h_method?: string;
  rainfall_24h_active_stations?: number;
  rainfall_24h_site_id?: number | null;
  rainfall_24h_reason?: string | null;
};
type OverviewData = Omit<Overview, 'rainfall_24h'> & RainfallSummary;

function rainfallNote(data?: RainfallSummary) {
  if (!data || data.rainfall_24h == null || !Number.isFinite(data.rainfall_24h)) return data?.rainfall_24h_reason || '暂无有效雨量观测';
  if (data.rainfall_24h_method === 'arithmetic') return `算术平均 · ${data.rainfall_24h_active_stations ?? '—'} 站`;
  return '计算方法未提供';
}

const levelMeta: Record<number, { color: string; label: string }> = {
  1: { color: 'red', label: 'Ⅰ级' },
  2: { color: 'orange', label: 'Ⅱ级' },
  3: { color: 'gold', label: 'Ⅲ级' },
  4: { color: 'blue', label: 'Ⅳ级' },
};

function levelTag(level: number) {
  return <Tag color={levelMeta[level]?.color}>{levelMeta[level]?.label || `${level}级`}</Tag>;
}

function WaterLevelLadder({ site, current }: { site: Site | null; current: number | null }) {
  if (!site) return <Empty description="请先选择水库" />;
  const marksSource = [
    { key: 'dead', label: '死水位', value: site.dead_level, color: '#8aa0ad' },
    { key: 'normal', label: '正常蓄水位', value: site.normal_level, color: '#1684a5' },
    { key: 'flood', label: '汛限水位', value: site.flood_limit_level, color: '#d98b1f' },
    { key: 'design', label: '设计洪水位', value: site.design_flood_level, color: '#c9403a' },
    { key: 'check', label: '校核洪水位', value: site.check_flood_level, color: '#8f2f2b' },
    { key: 'crest', label: '坝顶高程', value: site.crest_elevation, color: '#3a3f45' },
  ].filter((item): item is { key: string; label: string; value: number; color: string } => typeof item.value === 'number');
  const byValue = new Map<number, { labels: string[]; color: string }>();
  marksSource.forEach((item) => {
    const existing = byValue.get(item.value);
    if (existing) existing.labels.push(item.label);
    else byValue.set(item.value, { labels: [item.label], color: item.color });
  });
  const marks = Array.from(byValue.entries()).map(([value, meta], index) => ({
    key: `mark-${index}`,
    label: meta.labels.join(' / '),
    value,
    color: meta.color,
  }));
  if (!marks.length && current === null) return <Empty description="特征水位未登记" />;
  const values = marks.map((item) => item.value);
  if (current !== null) values.push(current);
  const min = Math.min(...values) - 0.4;
  const max = Math.max(...values) + 0.4;
  const span = Math.max(max - min, 0.1);
  const pct = (value: number) => Math.max(0, Math.min(100, ((value - min) / span) * 100));
  const flood = site.flood_limit_level;
  const crest = site.crest_elevation;
  const floodPct = flood !== null && flood !== undefined ? pct(flood) : 68;
  const crestPct = crest !== null && crest !== undefined ? pct(crest) : 96;
  const currentColor = current !== null && flood !== null && flood !== undefined && current >= flood ? '#c9403a' : '#1684a5';
  return (
    <div className="water-ladder">
      <div
        className="water-ladder-bar"
        style={{ background: `linear-gradient(to top, #2f9e8f 0%, #2f9e8f ${floodPct}%, #e0a33a ${floodPct}%, #e0a33a ${crestPct}%, #c9403a ${crestPct}%, #c9403a 100%)` }}
      >
        {marks.map((mark) => (
          <span key={mark.key} className="ladder-mark" style={{ bottom: `${pct(mark.value)}%`, background: mark.color }} title={`${mark.label} ${mark.value.toFixed(2)} m`} />
        ))}
        {current !== null && (
          <span className="ladder-current" style={{ bottom: `${pct(current)}%`, borderColor: currentColor, color: currentColor }}>
            <b>{current.toFixed(2)}</b><small> m</small>
          </span>
        )}
      </div>
      <div className="water-ladder-legend">
        {marks.map((mark) => (
          <div key={mark.key}>
            <i style={{ background: mark.color }} />
            <span>{mark.label}</span>
            <strong>{mark.value.toFixed(2)}</strong>
          </div>
        ))}
        {current !== null && (
          <div className="current-row">
            <i style={{ background: currentColor }} />
            <span>当前水位</span>
            <strong>{current.toFixed(2)}</strong>
          </div>
        )}
      </div>
    </div>
  );
}

function statValue(value: number | null | undefined, unit: string, decimals = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '暂无数据';
  return `${value.toFixed(decimals)} ${unit}`;
}

function sinceLabel(lastSeen?: string | null): string {
  if (!lastSeen) return '从未到报';
  const last = dayjs(lastSeen);
  if (!last.isValid()) return '时间未知';
  const minutes = Math.max(dayjs().diff(last, 'minute'), 0);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时 ${minutes % 60} 分钟`;
  return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
}

export function OverviewPage() {
  const { siteId, site, stations, sites, setSiteId, stationsError } = useSite();
  const navigate = useNavigate();
  const stationStripRef = useRef<HTMLDivElement>(null);
  const overview = useQuery({
    queryKey: ['overview', siteId],
    queryFn: () => api<OverviewData>(`/api/dashboard/overview?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const alarms = useQuery({
    queryKey: ['overview-alarms', siteId],
    queryFn: () => api<Alarm[]>(`/api/alarms?site_id=${siteId}&status=open,acked&limit=6`),
    enabled: Boolean(siteId),
  });
  const priorityAlarms = useQuery({
    queryKey: ['overview-alarms', siteId, 'high-level'],
    queryFn: () => api<Alarm[]>(`/api/alarms?site_id=${siteId}&status=open,acked&level=1,2&limit=6`),
    enabled: Boolean(siteId),
  });
  const alarmStats = useQuery({
    queryKey: ['alarm-stats', siteId],
    queryFn: () => api<{ open_only: number }>(`/api/alarms/stats?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const waterStation = stations.find((station: Station) => ['water_level', 'water_level_up'].includes(station.metric));
  const rainStation = stations.find((station: Station) => station.metric === 'rainfall');
  const end = dayjs();
  const start = end.subtract(24, 'hour');
  const waterSeries = useQuery({
    queryKey: ['overview-water', siteId, waterStation?.id],
    enabled: Boolean(siteId && waterStation),
    queryFn: () => api<TimeSeries>(`/api/dashboard/timeseries?station_id=${waterStation!.id}&metric=${encodeURIComponent(waterStation!.metric)}&start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}&limit=2000`),
  });
  const rainCapacity = useQuery({
    queryKey: ['rain-capacity', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<RainCapacity>(`/api/forecast/rain-capacity?site_id=${siteId}`),
  });
  const multiSite = useQuery({
    queryKey: ['multi-site'],
    enabled: sites.length > 1,
    queryFn: () => api<{ sites: Array<RainfallSummary & { site_id: number; site_name: string; flood_limit_level: number | null; latest_water_level: number | null; station_total: number; station_online: number; open_alarms: number; highest_alarm_level: number | null; open_hazards: number; inspection_open: number }> }>('/api/dashboard/multi-site'),
  });
  const rainSeries = useQuery({
    queryKey: ['overview-rain', siteId, rainStation?.id],
    enabled: Boolean(siteId && rainStation),
    queryFn: () => api<TimeSeries>(`/api/dashboard/timeseries?station_id=${rainStation!.id}&metric=rainfall&start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}&limit=2000`),
  });

  if (!siteId) return <PageHeader title="总览" description="请先选择有权限的水库" />;
  if (overview.isError) return <PageHeader title="总览" description="总览数据加载失败，请刷新重试" />;

  const data = overview.data;
  const water = data?.latest_water_level?.value ?? null;
  const flood = site?.flood_limit_level ?? null;
  const crest = site?.crest_elevation ?? null;
  const floodDiff = water !== null && flood !== null ? flood - water : null;
  const crestDiff = water !== null && crest !== null ? crest - water : null;
  const online = stations.filter((station) => station.status === 'online').length;
  const offline = stations.filter((station) => station.online === false || (station.online === undefined && station.status !== 'online'));
  const lastUpdate = data?.latest_water_level?.ts || data?.latest_rainfall?.ts;
  const waterPoints = (waterSeries.data?.points || []).filter((point) => Number.isFinite(point.value));
  const rainPoints = (rainSeries.data?.points || []).filter((point) => Number.isFinite(point.value));
  const floodConclusion = water === null
    ? '暂无有效水位'
    : flood !== null && water >= flood
      ? `超汛限 ${Math.abs(water - flood).toFixed(2)} m`
      : flood !== null
        ? `低于汛限 ${Math.max(0, flood - water).toFixed(2)} m`
        : '特征水位未登记';
  const stationConclusion = stationsError
    ? '测站状态加载失败'
    : stations.length === 0
      ? '尚未接入测站'
      : offline.length
        ? `${offline.length} 个测站离线`
        : '测站全部在线';
  const alarmConclusion = data?.open_alarms ? `${data.open_alarms} 条预警未闭环` : '当前无未闭环预警';
  const unacked = alarmStats.isError ? undefined : alarmStats.data?.open_only;
  const highAlarms = [...(priorityAlarms.data || [])].sort((a, b) => a.level - b.level || b.id - a.id);
  const visibleAlarms = highAlarms.length ? highAlarms.slice(0, 4) : (alarms.data || []).slice(0, 4);

  return (
    <div className="page-wrap overview-workbench">
      <PageHeader
        title="总览"
        description={`${site?.name || ''} · 值班结论`}
        extra={<Space wrap><Typography.Text type="secondary">最后更新 {lastUpdate ? formatBusinessTime(lastUpdate) : '暂无数据'}</Typography.Text><Button onClick={() => navigate('/meeting')}>会商模式</Button></Space>}
      />
      <DecisionPipeline data={data} floodLimit={flood} />
      <div className="overview-kpis">
        <div
          className="overview-kpi kpi-clickable"
          role="link"
          title="查看水位过程线"
          onClick={() => navigate('/monitoring/rain')}
        >
          <span>当前水位</span><strong style={{ color: water !== null && flood !== null && water >= flood ? '#bd3d39' : undefined }}>{statValue(water, 'm')}</strong><small>{floodConclusion}</small>
        </div>
        <div className="overview-kpi"><span>24h 面雨量</span><strong>{statValue(data?.rainfall_24h, 'mm', 1)}</strong><small>{rainfallNote(data)}</small></div>
        <div className="overview-kpi"><span>距汛限</span><strong>{floodDiff === null ? '暂无数据' : floodDiff < 0 ? `超限 ${Math.abs(floodDiff).toFixed(2)} m` : `${floodDiff.toFixed(2)} m`}</strong><small>{floodDiff !== null && floodDiff < 0 ? '已超限' : '余量'}</small></div>
        <div className="overview-kpi"><span>距坝顶</span><strong>{crestDiff === null ? '暂无数据' : crestDiff < 0 ? `超顶 ${Math.abs(crestDiff).toFixed(2)} m` : `${crestDiff.toFixed(2)} m`}</strong><small>{crestDiff !== null && crestDiff < 0 ? '已超坝顶' : '余量'}</small></div>
        <div
          className="overview-kpi kpi-clickable"
          role="link"
          title="查看未闭环预警"
          onClick={() => navigate('/alarms?status=open,acked')}
        >
          <span>未闭环预警</span>
          <strong style={{ color: data?.open_alarms ? '#bd3d39' : undefined }}>{data?.open_alarms ?? '—'}<small> 条</small></strong>
          <small>{alarmConclusion}</small>
        </div>
        <div className="overview-kpi"><span>测站在线</span><strong>{online}<small> / {stations.length}</small></strong><small>{stationConclusion}</small></div>
      </div>

      <Row gutter={[12, 12]} className="section-row overview-priority-row">
        <Col xs={24} lg={15}>
          <Card size="small"
            title={<Space wrap><span>值班结论与关键待办</span><Tag color={data?.open_alarms ? 'red' : 'green'}>{data?.open_alarms ?? '—'} 条未闭环</Tag>{data?.emergency_active ? <Tag color="red">应急响应 {data.emergency_active}</Tag> : null}</Space>}
            extra={<Typography.Link onClick={() => navigate('/alarms')}>进入预警</Typography.Link>}
          >
            <div className="conclusion-list">
              <div className={`conclusion-item ${water !== null && flood !== null && water >= flood ? 'danger' : ''}`}>
                <strong>{floodConclusion}</strong>
                <span>当前 {statValue(water, 'm')}；汛限 {statValue(flood, 'm')}；坝顶 {statValue(crest, 'm')}</span>
              </div>
              <div className={`conclusion-item ${data?.open_alarms ? 'warn' : ''}`}>
                <strong>{alarmConclusion}</strong>
                <span>未处置不等于未闭环；进入预警页可确认、关闭并查看通知记录，叫应应答在值班交接中登记。</span>
              </div>
              <div className={`conclusion-item ${offline.length ? 'warn' : ''}`}>
                <strong>{stationConclusion}</strong>
                <span>{offline.length ? `离线：${offline.map((station) => station.name).join('、')}` : '全部测站最近一次上报正常。'}</span>
              </div>
              {data?.emergency_active ? (
                <div className="conclusion-item danger">
                  <strong><Typography.Link onClick={() => navigate('/emergency')}>应急响应进行中 {data.emergency_active} 起</Typography.Link></strong>
                  <span>应急响应记录启动、处置与结束复盘；是否启动由属地政府和防汛指挥机构决定。</span>
                </div>
              ) : null}
            </div>
            <div className="today-todo">
              <button type="button" className="todo-clickable" title="查看未处置预警" onClick={() => navigate('/alarms?status=open')}><span>待确认预警</span><strong>{unacked ?? '—'}</strong>{alarmStats.isError && <small>统计加载失败</small>}</button>
              <button type="button" className="todo-clickable" title="查看待办巡检任务" onClick={() => navigate('/inspection?task=active')}><span>巡检待办</span><strong>{data?.inspection_open_tasks ?? '—'}</strong><small>逾期 {data?.inspection_overdue_tasks ?? '—'}</small></button>
              <button type="button" className="todo-clickable" title="查看未闭环隐患" onClick={() => navigate('/inspection?view=hazards')}><span>未闭环隐患</span><strong>{data?.hazards_open ?? '—'}</strong></button>
              <button type="button" className="todo-clickable" title="查看离线测站" onClick={() => stationStripRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}><span>离线测站</span><strong>{offline.length}</strong></button>
            </div>
            <Space wrap className="quick-actions">
              <Button size="small" type="primary" onClick={() => navigate('/alarms')}>处置预警</Button>
              <Button size="small" onClick={() => navigate('/duty')}>值班交接</Button>
              <Button size="small" onClick={() => navigate('/inspection')}>去巡检</Button>
              <Button size="small" onClick={() => navigate('/profile')}>一库一档</Button>
            </Space>
          </Card>
        </Col>
        <Col xs={24} lg={9}>
          <Card size="small" title={highAlarms.length ? 'Ⅰ / Ⅱ级未闭环预警优先' : '未闭环预警'} extra={<Typography.Link onClick={() => navigate('/alarms?status=open,acked')}>查看全部</Typography.Link>}>
            {(priorityAlarms.isError || alarms.isError) && <Alert type="error" showIcon message="预警摘要加载不完整" description="请进入预警页核对高等级与全部未闭环预警。" />}
            <div className="overview-alarm-list">
              {visibleAlarms.map((alarm) => (
                <button type="button" className="overview-alarm alarm-clickable" key={alarm.id} title="查看预警详情" onClick={() => navigate(`/alarms?focus=${alarm.id}`)}>
                  <Space size={6} align="start">{levelTag(alarm.level)}<Typography.Text>{alarm.message}</Typography.Text></Space>
                  <Space size={6} wrap>
                    <Tag color={alarm.status === 'acked' ? 'warning' : 'error'}>{alarm.status === 'acked' ? '已确认未闭环' : '待确认'}</Tag>
                    <Typography.Text type="secondary">{formatBusinessTime(alarm.triggered_at)}</Typography.Text>
                  </Space>
                </button>
              ))}
              {!visibleAlarms.length && !priorityAlarms.isError && !alarms.isError && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={priorityAlarms.isLoading || alarms.isLoading ? '正在加载预警' : '当前没有未闭环预警'} />}
            </div>
            {visibleAlarms.length > 0 && <Typography.Text type="secondary" className="overview-summary-note">展示最近{highAlarms.length ? '高等级' : ''}未闭环预警摘要，全部记录请进入预警页。</Typography.Text>}
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} className="section-row overview-monitoring-row">
        <Col xs={24} lg={14}>
          <Card title="24 小时水位与雨量" extra={<Typography.Text type="secondary">单站过程线 · 虚线为汛限</Typography.Text>}>
            {waterSeries.isError || rainSeries.isError ? (
              <Alert type="error" showIcon message="过程线加载失败" description="请检查测站权限或稍后重试。" />
            ) : waterPoints.length === 0 && rainPoints.length === 0 ? (
              <Empty description="最近 24 小时暂无有效观测" />
            ) : (
              <WaterRainChart water={waterPoints} rain={rainPoints} flood={flood} />
            )}
          </Card>
        </Col>
        <Col xs={24} lg={10}>
          <Card
            className="overview-ladder-card"
            title="水位安全阶梯"
            extra={<Typography.Link onClick={() => navigate('/monitoring/rain')}>查看过程线</Typography.Link>}
          >
            <Tag color={water === null || flood === null ? 'default' : water >= flood ? 'error' : 'success'}>{floodConclusion}</Tag>
            <WaterLevelLadder site={site} current={water} />
          </Card>
          <Card
            className="section-row rain-capacity kpi-clickable"
            hoverable
            title="纳雨能力（估算）"
            onClick={() => navigate('/forecast')}
            extra={<Tag color="gold">非调度依据</Tag>}
          >
            {rainCapacity.data?.available ? (
              <>
                <div className="rain-capacity-value">
                  {rainCapacity.data.status === 'over_limit' ? '已超汛限' : `≈ ${rainCapacity.data.capacity_mm?.toFixed(0)} mm`}
                </div>
                <Typography.Text type="secondary">
                  {rainCapacity.data.status === 'over_limit'
                    ? '当前已无剩余调蓄，应按调度权限处理。'
                    : `到汛限还有 ${rainCapacity.data.delta_level_m?.toFixed(2)} m，剩余库容约 ${rainCapacity.data.remaining_storage_wan_m3?.toFixed(1)} 万m³。`}
                </Typography.Text>
                <Typography.Paragraph type="secondary" className="boundary-note">
                  {rainCapacity.data.assumptions?.join('；')}
                </Typography.Paragraph>
              </>
            ) : (
              <Typography.Text type="secondary">{rainCapacity.data?.reason || '纳雨能力暂不可用'}</Typography.Text>
            )}
            <Typography.Text type="secondary" className="rain-capacity-note">{rainCapacity.data?.note || '估算值，非专业洪水预报。'}</Typography.Text>
          </Card>
        </Col>
      </Row>

      {sites.length > 1 && (
        <Card title="多库概览" className="section-row" extra={<Typography.Text type="secondary">点击水库切换当前视图</Typography.Text>}>
          <Table
            rowKey="site_id"
            size="small"
            pagination={false}
            loading={multiSite.isLoading}
            dataSource={multiSite.data?.sites || []}
            scroll={{ x: 900 }}
            onRow={(record) => ({ onClick: () => setSiteId(record.site_id), style: { cursor: 'pointer' } })}
            columns={[
              { title: '水库', dataIndex: 'site_name', width: 160 },
              { title: '当前水位', dataIndex: 'latest_water_level', width: 130, render: (value: number | null, row) => value === null ? '暂无数据' : `${value.toFixed(2)} m${row.flood_limit_level !== null ? ` / 汛限 ${row.flood_limit_level.toFixed(2)}` : ''}` },
              { title: '24h 面雨量', dataIndex: 'rainfall_24h', width: 160, render: (value: number | null, row) => <><div>{statValue(value, 'mm', 1)}</div><Typography.Text type="secondary">{rainfallNote(row)}</Typography.Text></> },
              { title: '在线测站', width: 110, render: (_value, row) => `${row.station_online}/${row.station_total}` },
              { title: '未闭环预警', width: 130, render: (_value, row) => row.open_alarms ? <Space size={6}><Tag color={row.highest_alarm_level ? levelMeta[row.highest_alarm_level]?.color : 'red'}>{row.open_alarms} 条</Tag>{row.highest_alarm_level && <span>{levelMeta[row.highest_alarm_level]?.label}</span>}</Space> : <Tag color="success">无</Tag> },
              { title: '隐患', dataIndex: 'open_hazards', width: 80 },
              { title: '巡检待办', dataIndex: 'inspection_open', width: 100 },
            ]}
          />
        </Card>
      )}

      <Card ref={stationStripRef} title={`测站状态 ${online}/${stations.length} 在线`} className="section-row" extra={<Typography.Text type="secondary">点击测站查看最后到报时间；离线测站不参与实时结论</Typography.Text>}>
        <div className="station-strip">
          {stations.map((station) => (
            <Popover
              key={station.id}
              trigger="click"
              title={station.name}
              content={
                <div className="station-popover">
                  <div><span>指标</span><b>{enumLabel(station.metric)}</b></div>
                  <div><span>状态</span><b>{station.status === 'online' ? '在线' : enumLabel(station.status || 'offline')}</b></div>
                  <div><span>最后到报</span><b>{station.last_seen_at ? formatBusinessTime(station.last_seen_at) : '无到报记录'}</b></div>
                  <div>
                    <span>{station.status === 'online' ? '距上次到报' : '已离线'}</span>
                    <b style={{ color: station.status === 'online' ? undefined : '#bd3d39' }}>{sinceLabel(station.last_seen_at)}</b>
                  </div>
                  {station.expected_interval_minutes ? <div><span>期望采样间隔</span><b>{station.expected_interval_minutes} 分钟</b></div> : null}
                </div>
              }
            >
              <div className={`station-chip ${station.status === 'online' ? 'online' : 'offline'}`}>
                <i />
                <span>{station.name}</span>
                <small>{station.status === 'online' ? '在线' : enumLabel(station.status || 'offline')}</small>
              </div>
            </Popover>
          ))}
          {!stations.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无测站" />}
        </div>
      </Card>

      <div className="overview-footnote">
        <Typography.Text type="secondary">数据来自平台接入测站；未接入设备不显示为 0。预报与调度判断请进入对应页面，非专业洪水预报不得作为调度依据。</Typography.Text>
        <Progress percent={stations.length ? Math.round((online / stations.length) * 100) : 0} size="small" showInfo={false} />
      </div>
    </div>
  );
}

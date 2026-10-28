import ReactECharts from 'echarts-for-react';
import dayjs from 'dayjs';
import { ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Descriptions, Empty, Row, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { ModulePlaceholder } from '../../components/ModulePlaceholder';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime, formatValue } from '../../utils/display';
import { GateOperationPanel } from '../dispatch/GateOperationPanel';

type GateState = {
  configured: boolean;
  station_id?: number;
  station_name?: string;
  unit?: string;
  value?: number | null;
  ts?: string | null;
  source?: string;
  warning?: string;
};

type MeasurementRow = { id: number; ts: string; value: number; quality: string; source: string };

type QualityIssue = {
  measurement_id: number;
  station_id: number;
  station_name: string;
  metric: string;
  ts: string;
  value: number;
  quality: string;
  note: string;
  updated_by: string;
  updated_at: string | null;
};

const QUALITY_TAG: Record<string, { text: string; color: string }> = {
  ok: { text: '正常', color: 'success' },
  suspect: { text: '可疑', color: 'warning' },
  bad: { text: '错误', color: 'error' },
};



export function GatePage() {
  const { siteId } = useSite();
  const gate = useQuery({
    queryKey: ['gate-state', siteId],
    queryFn: () => api<GateState>(`/api/ops/gate?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const gateStationId = gate.data?.configured ? gate.data.station_id : undefined;
  const series = useQuery({
    queryKey: ['gate-series', siteId, gateStationId],
    queryFn: () => api<MeasurementRow[]>(`/api/measurements?station_id=${gateStationId}&metric=gate&limit=50`),
    enabled: Boolean(gateStationId),
  });

  return (
    <div className="page-wrap">
      <PageHeader title="工情监测" description="闸门开度与启闭记录；操作票在调度运用中办理，执行结果由执行人填写。" />
      {gate.isError ? <Alert type="error" showIcon message="闸门状态加载失败" /> : !gate.data ? null : !gate.data.configured ? (
        <Card size="small"><Empty description={gate.data.warning || '未接入闸门开度测点'} /></Card>
      ) : (
        <>
          <Row gutter={[12, 12]}>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="当前开度" value={formatValue(gate.data.value, 1, gate.data.unit)} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="采集时间" value={formatBusinessTime(gate.data.ts)} valueStyle={{ fontSize: 18 }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="数据来源" value={enumLabel(gate.data.source) || '—'} valueStyle={{ fontSize: 18 }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="闸门测点" value={gate.data.station_name || '—'} valueStyle={{ fontSize: 18 }} /></Card></Col>
          </Row>
          <Card size="small" title="开度过程" className="section-row">
            <Table
              rowKey="id"
              size="small"
              loading={series.isLoading}
              dataSource={series.data || []}
              pagination={{ pageSize: 6, hideOnSinglePage: true }}
              columns={[
                { title: '时间', dataIndex: 'ts', render: (value) => formatBusinessTime(value) },
                { title: '开度', dataIndex: 'value', render: (value) => formatValue(value, 1, gate.data.unit) },
                { title: '质量', dataIndex: 'quality', width: 100, render: (value) => <Tag color={QUALITY_TAG[value]?.color}>{QUALITY_TAG[value]?.text || value}</Tag> },
                { title: '来源', dataIndex: 'source', width: 120, render: (value) => enumLabel(value) },
              ]}
              locale={{ emptyText: '暂无闸门开度观测' }}
            />
          </Card>
          <div className="section-row"><GateOperationPanel readOnly /></div>
        </>
      )}
    </div>
  );
}

type WeatherRainfall = {
  available: boolean;
  reason?: string;
  source_label?: string;
  is_demo?: boolean;
  method_label?: string;
  issued_at?: string;
  stale?: boolean;
  stale_hours?: number;
  total_mm?: number;
  totals?: Record<string, number>;
  points?: Array<{ ts: string; mm: number; cumulative_mm: number }>;
  note?: string;
  provider?: { provider: string; label: string; configured: boolean; note: string };
  weather_status?: {
    available: boolean;
    age_minutes: number | null;
    stale: boolean;
    last_success_at: string | null;
    last_error: string;
    consecutive_failures: number;
  };
};

type WeatherNow = {
  configured: boolean;
  note?: string;
  observation_time?: string;
  current?: {
    temperature_c: number | null;
    humidity_pct: number | null;
    precipitation_mm: number | null;
    pressure_hpa: number | null;
    wind_speed_ms: number | null;
    wind_direction_label: string;
  };
  hourly?: Array<{ ts: string; precipitation_mm: number | null; temperature_c: number | null }>;
};

export function WeatherPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canFetch = user?.role === 'admin' || user?.role === 'manager';
  const rainfall = useQuery({
    queryKey: ['weather-rainfall', siteId],
    queryFn: () => api<WeatherRainfall>(`/api/forecast/rainfall?site_id=${siteId}&hours=24`),
    enabled: Boolean(siteId),
  });
  const weatherNow = useQuery({
    queryKey: ['weather-now', siteId],
    queryFn: () => api<WeatherNow>(`/api/forecast/weather?site_id=${siteId}`),
    enabled: Boolean(siteId),
    retry: false,
    staleTime: 60_000,
  });
  const fetchNow = useMutation({
    mutationFn: () => api<{ fetched?: number }>(`/api/forecast/rainfall/fetch?site_id=${siteId}`, { method: 'POST' }),
    onSuccess: async () => {
      message.success('预报面雨量已拉取');
      await qc.invalidateQueries({ queryKey: ['weather-rainfall', siteId] });
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '拉取失败'),
  });
  const data = rainfall.data;
  const provider = data?.provider;
  const status = data?.weather_status;
  const configured = Boolean(provider?.configured);
  const total24 = data?.totals?.['24h'] ?? data?.total_mm;
  const age = status?.age_minutes;
  const sourceLabel = configured ? (provider?.label || '外部预报源') : '未配置';
  // 按当前实际生效的预报显示来源：演示预报不能被 Open-Meteo 的配置状态掩盖。
  const forecastSourceLabel = data?.available ? (data.source_label || sourceLabel) : sourceLabel;
  const statusText = !configured ? '未配置' : data?.is_demo ? '演示预报' : status?.stale ? '可能过期' : status?.available ? '已接入' : '尚未拉取';
  const statusColor = !configured ? 'default' : data?.is_demo ? 'blue' : status?.stale ? 'warning' : status?.available ? 'success' : 'default';
  const weatherCurrent = weatherNow.data?.configured ? weatherNow.data.current : undefined;
  const chartPoints = (data?.available && data.points?.length
    ? data.points
    : (weatherNow.data?.hourly || []).map((point) => ({ ts: point.ts, mm: point.precipitation_mm ?? 0 }))
  ).filter((point) => dayjs(point.ts).isAfter(dayjs().subtract(1, 'hour')) && dayjs(point.ts).isBefore(dayjs().add(24, 'hour')));
  const chartOption = {
    animation: false,
    tooltip: { trigger: 'axis', valueFormatter: (value: unknown) => `${Number(value).toFixed(1)} mm` },
    grid: { left: 8, right: 12, top: 24, bottom: 24, containLabel: true },
    xAxis: { type: 'category', data: chartPoints.map((point) => formatBusinessTime(point.ts).slice(5)), axisLabel: { hideOverlap: true } },
    yAxis: { type: 'value', name: 'mm', minInterval: 1 },
    series: [{ type: 'bar', data: chartPoints.map((point) => point.mm), barMaxWidth: 14, itemStyle: { color: '#1684a5' } }],
  };

  return (
    <div className="page-wrap">
      <PageHeader
        title="气象监测"
        description="实况气象站网与预报面雨量来源分开表达；预报只作会商参考"
        extra={canFetch && configured && <Button icon={<ReloadOutlined />} loading={fetchNow.isPending} onClick={() => fetchNow.mutate()}>立即拉取预报</Button>}
      />
      {rainfall.isError ? <Alert type="error" showIcon message="气象与预报状态加载失败" description="请检查站点权限或稍后重试。" /> : (
        <>
          <Alert
            className="section-row"
            type={configured ? 'warning' : 'info'}
            showIcon
            message={configured ? (data?.is_demo ? '当前展示演示预报面雨量；Open-Meteo 联调源已配置，可点击“立即拉取预报”' : '实况气象站网未接入；当前接入免费预报面雨量（联调用）') : '实况气象站网和预报源均未接入'}
            description={configured
              ? `${forecastSourceLabel} 不是气象部门正式预报产品，不得据此对外发布预报或直接调度；实况气温、风速、雷达回波仍需气象站或气象部门接口。`
              : '页面不展示任何补造的气温、风速或降雨数值；接入气象站或气象部门接口后，这里会显示实况与预报状态。'}
          />
          <Row gutter={[12, 12]}>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="未来 24 小时面雨量" value={data?.available && total24 != null ? `${formatValue(total24, 1)} mm` : '暂无'} valueStyle={{ fontSize: 22 }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="当前生效预报" value={forecastSourceLabel} valueStyle={{ fontSize: 16 }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="最近成功拉取" value={age != null ? `${formatValue(age, 0)} 分钟前` : '尚未拉取'} valueStyle={{ fontSize: 18 }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="数据状态" value={statusText} valueStyle={{ fontSize: 18, color: status?.stale ? '#d46b08' : undefined }} /></Card></Col>
          </Row>

          <Card
            className="section-row"
            size="small"
            title="当前气象要素（模式分析值）"
            extra={<Tag color="warning">非本站实测</Tag>}
          >
            {weatherNow.isError ? (
              <Alert type="error" showIcon message="当前气象要素拉取失败" description={weatherNow.error instanceof Error ? weatherNow.error.message : '请检查气象源配置或网络。'} />
            ) : !weatherNow.data?.configured ? (
              <Empty description={weatherNow.data?.note || '未配置气象数据源，不展示补造的气温、湿度、风速。'} />
            ) : (
              <>
                <Row gutter={[12, 12]}>
                  <Col xs={12} xl={4}><Statistic title="气温" value={weatherCurrent?.temperature_c ?? '—'} suffix="℃" /></Col>
                  <Col xs={12} xl={4}><Statistic title="相对湿度" value={weatherCurrent?.humidity_pct ?? '—'} suffix="%" /></Col>
                  <Col xs={12} xl={5}><Statistic title="风速 / 风向" value={weatherCurrent?.wind_speed_ms ?? '—'} suffix={`m/s ${weatherCurrent?.wind_direction_label || ''}`} /></Col>
                  <Col xs={12} xl={4}><Statistic title="气压" value={weatherCurrent?.pressure_hpa ?? '—'} suffix="hPa" /></Col>
                  <Col xs={12} xl={4}><Statistic title="当前降水" value={weatherCurrent?.precipitation_mm ?? '—'} suffix="mm" /></Col>
                  <Col xs={12} xl={3}><Statistic title="模式时次" value={weatherNow.data.observation_time ? formatBusinessTime(weatherNow.data.observation_time).slice(5) : '—'} valueStyle={{ fontSize: 16 }} /></Col>
                </Row>
                <Typography.Paragraph type="secondary" className="boundary-note">
                  {weatherNow.data.note || 'Open-Meteo 模式分析值，不是本站气象站实测；不能作为气象部门正式产品引用。'}
                </Typography.Paragraph>
              </>
            )}
          </Card>

          <Card className="section-row" size="small" title="未来 24 小时降雨预报" extra={<Tag>{data?.available ? (data.source_label || '预报面雨量') : '气象模式值'}</Tag>}>
            {chartPoints.length ? (
              <ReactECharts option={chartOption} style={{ height: 240, width: '100%' }} notMerge lazyUpdate opts={{ renderer: 'canvas' }} />
            ) : (
              <Empty description={data?.available ? '预报期内没有降雨量' : (data?.reason || '暂无可用降雨预报')} />
            )}
          </Card>

          <Card className="section-row" size="small" title="接入清单">
            <Table
              rowKey="name"
              size="small"
              pagination={false}
              dataSource={[
                { name: '站点气象（气温、湿度、风速风向、气压）', source: '气象站 / 气象部门接口', status: '未接入' },
                { name: '面雨量与雷达回波', source: '气象部门数据接口', status: '未接入' },
                { name: '气象预警信号', source: '气象预警发布接口', status: '未接入' },
                { name: '短期与中期天气预报', source: configured ? `${sourceLabel}（联调）` : '气象部门预报接口', status: configured ? '已接入（联调）' : '未配置' },
              ]}
              columns={[
                { title: '数据项', dataIndex: 'name' },
                { title: '来源 / 依赖', dataIndex: 'source' },
                { title: '状态', dataIndex: 'status', width: 150, render: (value: string) => <Tag color={value === '未接入' ? 'default' : value === '未配置' ? 'orange' : 'success'}>{value}</Tag> },
              ]}
            />
          </Card>

          <Card
            className="section-row"
            size="small"
            title="未来 24 小时预报面雨量"
            extra={<Space wrap>{data?.method_label && <Tag color="blue">{data.method_label}</Tag>}{status?.last_success_at && <Tag color={statusColor}>{`最近成功 ${formatBusinessTime(status.last_success_at)}`}</Tag>}</Space>}
          >
            {!data?.available ? (
              <Empty description={data?.reason || '暂无可用预报面雨量'} />
            ) : (
              <Table
                rowKey="ts"
                size="small"
                pagination={{ pageSize: 12, hideOnSinglePage: true }}
                dataSource={data.points || []}
                columns={[
                  { title: '时段', dataIndex: 'ts', render: (value: string) => formatBusinessTime(value) },
                  { title: '时段雨量（mm）', dataIndex: 'mm', width: 150, render: (value: number) => formatValue(value, 1) },
                  { title: '累计雨量（mm）', dataIndex: 'cumulative_mm', width: 150, render: (value: number) => formatValue(value, 1) },
                ]}
                locale={{ emptyText: <Empty description="预报期内没有降雨量" /> }}
              />
            )}
            <Typography.Paragraph type="secondary" className="boundary-note">
              {data?.note || provider?.note || '预报产品来自外部数据源；平台只做落库、统计与展示，不改写预报数值。'}
              {status?.last_error ? ` 最近一次失败：${status.last_error}` : ''}
            </Typography.Paragraph>
            <Space wrap>
              <Button onClick={() => window.location.assign('#/forecast')}>进入水情预报</Button>
              <Button onClick={() => window.location.assign('#/forecast/watch')}>监测预报预警</Button>
            </Space>
          </Card>
        </>
      )}
    </div>
  );
}

export function TermitePage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '白蚁危害监测',
        summary: '白蚁监测桩、诱杀装置与检查记录；当前只有资产台账，没有监测数据。',
        status: '未接入',
        items: [
          { name: '白蚁监测桩状态', source: '白蚁监测设备', status: '未接入' },
          { name: '诱杀装置与用药记录', source: '现场防治记录', status: '未录入' },
          { name: '危害等级与处理', source: '安全监测 / 巡检', status: '未配置' },
        ],
        related: [{ label: '安全监测', path: '/monitoring/safety' }, { label: '设备运行监控', path: '/devices' }],
      }}
    />
  );
}

export function IntrusionPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '入侵检测告警',
        summary: '摄像机智能分析的人员闯入、越界与徘徊告警；当前视频只做水位识别，未接入智能分析。',
        status: '未接入',
        items: [
          { name: '人员闯入 / 越界告警', source: '视频智能分析', status: '未接入' },
          { name: '告警抓拍与录像片段', source: '视频平台 / 录像存储', status: '未接入' },
          { name: '告警联动与处置', source: '预警 / 值班处置', status: '未配置' },
        ],
        related: [{ label: '视频水尺', path: '/video-gauge' }, { label: '预警', path: '/alarms' }],
      }}
    />
  );
}


export function QualityPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canScan = user?.role !== 'viewer';
  const issues = useQuery({
    queryKey: ['quality-issues', siteId],
    queryFn: () => api<QualityIssue[]>(`/api/quality/issues?site_id=${siteId}&limit=300`),
    enabled: Boolean(siteId),
  });
  const scan = useMutation({
    mutationFn: () => api<{ scanned: number; issue_count: number }>(`/api/quality/scan?site_id=${siteId}&hours=24`, { method: 'POST' }),
    onSuccess: async (result) => {
      message.success(`扫描 ${result.scanned} 条观测，发现 ${result.issue_count} 条异常`);
      await qc.invalidateQueries({ queryKey: ['quality-issues', siteId] });
      await issues.refetch();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '扫描失败'),
  });

  return (
    <div className="page-wrap">
      <PageHeader
        title="数据质量"
        description="缺报、突跳、不变与量程越界的扫描结果；只列出平台实际标记的观测。"
        extra={<Button icon={<ReloadOutlined />} loading={scan.isPending} disabled={!canScan || !siteId} onClick={() => scan.mutate()}>运行扫描</Button>}
      />
      {issues.isError ? <Alert type="error" showIcon message="质量记录加载失败" /> : (
        <Card size="small" title={`异常观测 ${issues.data?.length || 0} 条`}>
          <Table
            rowKey="measurement_id"
            size="small"
            loading={issues.isLoading}
            dataSource={issues.data || []}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            columns={[
              { title: '时间', dataIndex: 'ts', width: 150, render: (value) => formatBusinessTime(value) },
              { title: '测站', dataIndex: 'station_name' },
              { title: '指标', dataIndex: 'metric', width: 100, render: (value) => enumLabel(value) },
              { title: '数值', dataIndex: 'value', width: 110, render: (value) => formatValue(value, 3) },
              { title: '质量', dataIndex: 'quality', width: 90, render: (value) => <Tag color={QUALITY_TAG[value]?.color}>{QUALITY_TAG[value]?.text || value}</Tag> },
              { title: '原因', dataIndex: 'note', render: (value) => value || '—' },
              { title: '处理人', dataIndex: 'updated_by', width: 110, render: (value) => value || '—' },
              { title: '处理时间', dataIndex: 'updated_at', width: 160, render: (value) => value ? formatBusinessTime(value) : '—' },
            ]}
            locale={{ emptyText: '当前没有质量异常记录' }}
          />
          <Descriptions size="small" column={1} className="section-row">
            <Descriptions.Item label="扫描规则">
              <Typography.Text type="secondary">量程越界；非雨量指标相邻值突跳（6×MAD 或量程 8%）；非雨量指标连续 6 点不变。</Typography.Text>
            </Descriptions.Item>
          </Descriptions>
        </Card>
      )}
    </div>
  );
}

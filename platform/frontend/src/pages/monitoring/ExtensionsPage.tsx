import ReactECharts from 'echarts-for-react';
import dayjs from 'dayjs';
import { DownloadOutlined, PrinterOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, DatePicker, Descriptions, Empty, Modal, Row, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api, exportCsv } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { ModulePlaceholder } from '../../components/ModulePlaceholder';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime, formatValue } from '../../utils/display';
import { GateOperationPanel, OPERATION_STATUS, OPERATION_TYPE, type GateOperation } from '../dispatch/GateOperationPanel';
import { GatePrintSheet, GateTicketDetail, runGatePrint } from '../dispatch/GatePrintSheet';
import { checklistText, deviceStateLabel, flowRegimeLabel, freshnessText } from './gate-format';
import './monitoring.css';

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



type GateAux = {
  value: number | null;
  label?: string | null;
  ts?: string | null;
  note?: string | null;
  source_kind?: string;
  station_name?: string;
  unit?: string;
} | null;

type GateItem = {
  id: number;
  code: string;
  name: string;
  station_name: string;
  gate_no: string;
  unit: string;
  value: number | null;
  ts: string | null;
  source: string;
  age_minutes: number | null;
  stale: boolean;
  online: boolean;
  status: string;
  range_max: number | null;
  load: GateAux;
  state: GateAux;
  limit: GateAux;
  power: GateAux;
};

type GateStateResponse = {
  configured: boolean;
  gate_count: number;
  gates: GateItem[];
  warning?: string;
  note?: string;
  state_labels?: Record<string, string>;
  limit_labels?: Record<string, string>;
  power_labels?: Record<string, string>;
};

type GateHealthItem = {
  key: string;
  label: string;
  status: 'ok' | 'warn' | 'risk' | 'unknown';
  detail: string;
  refs?: string[];
};

type GateHealth = { overall: string; items: GateHealthItem[]; note?: string; generated_at: string };

type GateLedger = {
  month: string;
  count: number;
  summary: {
    executed: number;
    pending: number;
    approved: number;
    cancelled: number;
    abnormal: number;
    average_duration_minutes: number | null;
    reconcile_mismatch: number;
  };
  rows: GateOperation[];
  note: string;
};

const HEALTH_TAG: Record<string, { color: string; text: string }> = {
  ok: { color: 'success', text: '正常' },
  warn: { color: 'warning', text: '需关注' },
  risk: { color: 'error', text: '需处理' },
  unknown: { color: 'default', text: '未接入' },
};

const GATE_RANGES = [
  { value: '6', label: '6 小时' },
  { value: '24', label: '24 小时' },
  { value: '72', label: '72 小时' },
];

function thinPoints<T>(points: T[], limit: number): T[] {
  if (points.length <= limit) return points;
  const step = Math.ceil(points.length / limit);
  return points.filter((_, index) => index % step === 0 || index === points.length - 1);
}

export function GatePage() {
  const { siteId, site } = useSite();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [range, setRange] = useState('24');
  const [month, setMonth] = useState(dayjs());
  const [viewing, setViewing] = useState<GateOperation | null>(null);
  const [printingTicket, setPrintingTicket] = useState<GateOperation | null>(null);
  const [printingLedger, setPrintingLedger] = useState(false);

  const gate = useQuery({
    queryKey: ['gate-state', siteId],
    queryFn: () => api<GateStateResponse>(`/api/ops/gate?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const gates = gate.data?.gates || [];
  const activeId = selectedId && gates.some((item) => item.id === selectedId) ? selectedId : gates[0]?.id ?? null;
  const active = gates.find((item) => item.id === activeId) || null;

  const series = useQuery({
    queryKey: ['gate-series', siteId, activeId, range],
    queryFn: () =>
      api<MeasurementRow[]>(
        `/api/measurements?station_id=${activeId}&metric=gate&limit=2000&start=${dayjs().subtract(Number(range), 'hour').toISOString()}`,
      ),
    enabled: Boolean(activeId),
  });
  const points = useMemo(() => thinPoints([...(series.data || [])].reverse(), 200), [series.data]);

  const health = useQuery({
    queryKey: ['gate-health', siteId],
    queryFn: () => api<GateHealth>(`/api/ops/gate/health?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const ledger = useQuery({
    queryKey: ['gate-ledger', siteId, month.format('YYYY-MM')],
    queryFn: () => api<GateLedger>(`/api/ops/gate/ledger?site_id=${siteId}&month=${month.format('YYYY-MM')}`),
    enabled: Boolean(siteId),
  });

  const chartOption = useMemo(() => ({
    animation: false,
    tooltip: {
      trigger: 'axis' as const,
      valueFormatter: (value: unknown) => `${Number(value).toFixed(1)} %`,
    },
    grid: { left: 16, right: 20, top: 28, bottom: 28, containLabel: true },
    xAxis: {
      type: 'category' as const,
      data: points.map((point) => formatBusinessTime(point.ts).slice(5)),
      axisLabel: { hideOverlap: true },
    },
    yAxis: {
      type: 'value' as const,
      min: 0,
      max: Math.max(100, Number(active?.range_max) || 100),
      axisLabel: { formatter: '{value}%' },
      splitLine: { lineStyle: { color: '#eef2f5' } },
    },
    series: [
      {
        type: 'line' as const,
        data: points.map((point) => point.value),
        showSymbol: false,
        smooth: false,
        lineStyle: { width: 2, color: '#1684a5' },
        areaStyle: { color: 'rgba(22,132,165,0.12)' },
        markLine: active?.value != null
          ? {
              silent: true,
              symbol: 'none' as const,
              data: [
                {
                  yAxis: active.value,
                  label: {
                    formatter: `当前 ${formatValue(active.value, 1)}%`,
                    position: 'insideStartTop' as const,
                    backgroundColor: 'rgba(255,255,255,0.85)',
                    padding: [2, 4],
                  },
                },
              ],
              lineStyle: { color: '#d46b08', type: 'dashed' as const },
            }
          : undefined,
      },
    ],
  }), [points, active?.range_max, active?.value]);

  const freshness = freshnessText(active?.age_minutes, active?.stale, active?.online);
  const ledgerRows = ledger.data?.rows || [];

  function printTicket(row: GateOperation) {
    setPrintingTicket(row);
    runGatePrint();
  }
  function printLedger() {
    setPrintingLedger(true);
    runGatePrint();
  }
  function exportLedger() {
    const rows = (ledger.data?.rows || []).map((row) => [
      row.op_no,
      row.gate_no,
      OPERATION_TYPE[row.operation_type] || row.operation_type,
      row.exec_finished_at ? formatBusinessTime(row.exec_finished_at) : formatBusinessTime(row.applied_at),
      row.before_opening_pct == null ? '' : formatValue(row.before_opening_pct, 1),
      formatValue(row.target_opening_pct, 1),
      row.after_opening_pct == null ? '' : formatValue(row.after_opening_pct, 1),
      row.measured_opening_pct == null ? '' : formatValue(row.measured_opening_pct, 1),
      row.level_up_before == null ? '' : formatValue(row.level_up_before),
      row.level_down_before == null ? '' : formatValue(row.level_down_before),
      row.level_up_after == null ? '' : formatValue(row.level_up_after),
      row.level_down_after == null ? '' : formatValue(row.level_down_after),
      flowRegimeLabel(row.flow_regime),
      deviceStateLabel(row.device_before),
      deviceStateLabel(row.device_after),
      row.reason,
      row.abnormal,
      row.measures,
      checklistText(row.checklist),
      row.applicant,
      row.approver,
      row.executor,
      row.monitor,
      row.signature,
      formatBusinessTime(row.applied_at),
      row.status,
    ]);
    exportCsv(`闸门运行台账-${month.format('YYYY-MM')}.csv`, [
      '票号', '闸孔', '操作类型', '操作时间', '操作前开度(%)', '目标开度(%)', '实际开度(%)', '遥测开度(%)',
      '操作前上游水位(m)', '操作前下游水位(m)', '操作后上游水位(m)', '操作后下游水位(m)',
      '流态', '操作前设备状况', '操作后设备状况', '操作依据', '异常情况', '采取措施', '操作前检查',
      '申请人', '批准人', '操作人', '监护人', '签字', '申请时间', '状态',
    ], rows);
  }

  return (
    <div className="page-wrap gate-page">
      <PageHeader
        title="闸门运行"
        description="多闸孔开度、荷重与启闭记录；操作票在调度运用办理，执行记录由操作人填写并签字"
        extra={
          <Space wrap>
            <Button onClick={() => window.location.assign('#/alarms')}>工情预警</Button>
            <Button onClick={() => window.location.assign('#/dispatch?tab=gates')}>去调度运用</Button>
          </Space>
        }
      />

      {gate.isError ? <Alert type="error" showIcon message="闸门状态加载失败" /> : !gate.data ? null : !gate.data.configured ? (
        <Card size="small"><Empty description={gate.data.warning || '未接入闸门开度测点'} /></Card>
      ) : (
        <>
          <Card size="small" className="section-row gate-selector">
            <Space wrap size={12}>
              <Typography.Text type="secondary">闸孔</Typography.Text>
              {gates.map((item) => {
                const selected = item.id === activeId;
                const state = freshnessText(item.age_minutes, item.stale, item.online);
                return (
                  <Button
                    key={item.id}
                    type={selected ? 'primary' : 'default'}
                    className="gate-selector-item"
                    onClick={() => setSelectedId(item.id)}
                  >
                    <span className="gate-selector-title">{item.gate_no ? `${item.gate_no} 号孔` : item.name}</span>
                    <span className="gate-selector-value">{item.value == null ? '无观测' : `${formatValue(item.value, 1)}%`}</span>
                    <span className={`gate-selector-note is-${state.tone}`}>{state.text}</span>
                  </Button>
                );
              })}
            </Space>
          </Card>

          <Row gutter={[12, 12]} className="section-row gate-kpi-row">
            <Col xs={12} xl={6}>
              <Card size="small" className="gate-kpi-card">
                <Statistic title="当前开度" value={active?.value == null ? '无观测' : formatValue(active.value, 1, active.unit)} valueStyle={{ fontSize: 22 }} />
                <Tag className="gate-kpi-tag" color={freshness.tone === 'ok' ? 'success' : freshness.tone === 'warn' ? 'warning' : 'error'}>{freshness.text}</Tag>
              </Card>
            </Col>
            <Col xs={12} xl={6}>
              <Card size="small" className="gate-kpi-card">
                <Statistic
                  title="启闭状态"
                  value={active?.state?.label || (active?.state?.value == null ? '未知' : String(active.state.value))}
                  valueStyle={{ fontSize: 22 }}
                />
                <Typography.Text type="secondary" className="gate-kpi-note">
                  {active?.state?.source_kind === 'sensor' ? '启闭状态传感器' : active?.state?.note || '无启闭状态数据'}
                </Typography.Text>
              </Card>
            </Col>
            <Col xs={12} xl={6}>
              <Card size="small" className="gate-kpi-card">
                <Statistic
                  title="启闭机荷重"
                  value={active?.load?.value == null ? '未接入' : formatValue(active.load.value, 1, active.load.unit || 'kN')}
                  valueStyle={{ fontSize: 22 }}
                />
                <Typography.Text type="secondary" className="gate-kpi-note">
                  {active?.load?.value == null ? '未接入荷重测点' : formatBusinessTime(active.load.ts || '')}
                </Typography.Text>
              </Card>
            </Col>
            <Col xs={12} xl={6}>
              <Card size="small" className="gate-kpi-card">
                <Statistic title="采集时间 / 来源" value={active?.ts ? formatBusinessTime(active.ts) : '—'} valueStyle={{ fontSize: 18 }} />
                <Typography.Text type="secondary" className="gate-kpi-note">
                  {enumLabel(active?.source) || '—'}{active?.status === 'offline' ? ' · 测站离线' : ''}
                </Typography.Text>
              </Card>
            </Col>
          </Row>

          <Card
            size="small"
            className="section-row"
            title={`开度过程 · ${active?.gate_no ? `${active.gate_no} 号孔` : active?.name || ''}`}
            extra={
              <Space>
                <Space.Compact>
                  {GATE_RANGES.map((item) => (
                    <Button key={item.value} size="small" type={range === item.value ? 'primary' : 'default'} onClick={() => setRange(item.value)}>{item.label}</Button>
                  ))}
                </Space.Compact>
                <Button size="small" onClick={() => void series.refetch()} loading={series.isFetching}>刷新</Button>
              </Space>
            }
          >
            {series.isError ? (
              <Alert type="error" showIcon message="开度过程加载失败" action={<Button size="small" onClick={() => void series.refetch()}>重试</Button>} />
            ) : points.length ? (
              <ReactECharts option={chartOption} style={{ height: 260, width: '100%' }} notMerge lazyUpdate opts={{ renderer: 'canvas' }} />
            ) : (
              <Empty description={series.isLoading ? '正在加载…' : `最近 ${range} 小时没有有效开度观测`} />
            )}
          </Card>

          <Card
            size="small"
            className="section-row"
            title="工情体检"
            extra={health.data ? <Tag color={HEALTH_TAG[health.data.overall]?.color}>{HEALTH_TAG[health.data.overall]?.text || health.data.overall}</Tag> : null}
          >
            {health.isError ? <Alert type="error" showIcon message="体检数据加载失败" /> : (
              <Table
                rowKey="key"
                size="small"
                loading={health.isLoading}
                pagination={false}
                dataSource={health.data?.items || []}
                columns={[
                  { title: '检查项', dataIndex: 'label', width: 160 },
                  { title: '结论', dataIndex: 'status', width: 100, render: (value) => <Tag color={HEALTH_TAG[value]?.color}>{HEALTH_TAG[value]?.text || value}</Tag> },
                  { title: '说明', dataIndex: 'detail' },
                  { title: '相关票号', dataIndex: 'refs', width: 200, render: (value?: string[]) => (value && value.length ? value.join('、') : '—') },
                ]}
                locale={{ emptyText: '暂无体检项' }}
              />
            )}
            <Typography.Paragraph type="secondary" className="boundary-note">
              {health.data?.note || '体检只汇总平台已有数据；未接入项显示未接入，不做估算。'}
            </Typography.Paragraph>
          </Card>

          <Card
            size="small"
            className="section-row"
            title={`月度运行台账 · ${ledger.data?.month || month.format('YYYY-MM')}`}
            extra={
              <Space wrap>
                <DatePicker picker="month" value={month} onChange={(value) => value && setMonth(value)} allowClear={false} />
                <Button icon={<DownloadOutlined />} onClick={exportLedger} disabled={!ledgerRows.length}>导出 CSV</Button>
                <Button icon={<PrinterOutlined />} onClick={printLedger} disabled={!ledgerRows.length}>打印台账</Button>
              </Space>
            }
          >
            {ledger.isError ? <Alert type="error" showIcon message="月度台账加载失败" /> : (
              <>
                <div className="gate-ledger-summary">
                  <Statistic title="本月操作票" value={ledger.data?.count ?? 0} suffix="张" />
                  <Statistic title="已执行" value={ledger.data?.summary.executed ?? 0} suffix="张" />
                  <Statistic title="未办结" value={(ledger.data?.summary.pending ?? 0) + (ledger.data?.summary.approved ?? 0)} suffix="张" />
                  <Statistic title="有异常记录" value={ledger.data?.summary.abnormal ?? 0} suffix="张" />
                  <Statistic
                    title="平均历时"
                    value={ledger.data?.summary.average_duration_minutes == null ? '—' : `${formatValue(ledger.data.summary.average_duration_minutes, 0)} 分钟`}
                  />
                  <Statistic title="登记与遥测不一致" value={ledger.data?.summary.reconcile_mismatch ?? 0} suffix="张" />
                </div>
                <Table
                  rowKey="id"
                  size="small"
                  className="section-row"
                  loading={ledger.isLoading}
                  dataSource={ledgerRows}
                  pagination={{ pageSize: 10, hideOnSinglePage: true }}
                  scroll={{ x: 900 }}
                  expandable={{
                    expandedRowRender: (row) => (
                      <Descriptions column={2} size="small">
                        <Descriptions.Item label="上下游水位（前 → 后）">
                          {row.level_up_before == null ? '—' : formatValue(row.level_up_before)} / {row.level_down_before == null ? '—' : formatValue(row.level_down_before)} → {row.level_up_after == null ? '—' : formatValue(row.level_up_after)} / {row.level_down_after == null ? '—' : formatValue(row.level_down_after)}
                        </Descriptions.Item>
                        <Descriptions.Item label="流态">{flowRegimeLabel(row.flow_regime)}</Descriptions.Item>
                        <Descriptions.Item label="设备状况（前 → 后）">{deviceStateLabel(row.device_before)} → {deviceStateLabel(row.device_after)}</Descriptions.Item>
                        <Descriptions.Item label="操作前检查">{checklistText(row.checklist)}</Descriptions.Item>
                        <Descriptions.Item label="操作依据" span={2}>{row.reason || '—'}</Descriptions.Item>
                        <Descriptions.Item label="异常情况" span={2}>{row.abnormal || '—'}</Descriptions.Item>
                        <Descriptions.Item label="采取措施" span={2}>{row.measures || '—'}</Descriptions.Item>
                        <Descriptions.Item label="申请人 / 批准人">{row.applicant || '—'} / {row.approver || '—'}</Descriptions.Item>
                        <Descriptions.Item label="操作人">{row.executor || '—'}</Descriptions.Item>
                        <Descriptions.Item label="备注" span={2}>{row.note || '—'}</Descriptions.Item>
                      </Descriptions>
                    ),
                  }}
                  columns={[
                    { title: '票号', dataIndex: 'op_no', width: 148 },
                    { title: '闸孔 / 类型', width: 108, render: (_v, row) => `${row.gate_no ? `${row.gate_no} 号` : '—'} · ${OPERATION_TYPE[row.operation_type] || row.operation_type}` },
                    { title: '操作时间', width: 142, render: (_v, row) => formatBusinessTime(row.exec_finished_at || row.applied_at) },
                    {
                      title: '开度（前→目标→实际）',
                      width: 158,
                      render: (_v, row) => `${row.before_opening_pct == null ? '—' : formatValue(row.before_opening_pct, 1)} → ${formatValue(row.target_opening_pct, 1)}${row.after_opening_pct != null ? ` → ${formatValue(row.after_opening_pct, 1)}` : ''}`,
                    },
                    { title: '监护 / 签字', width: 112, render: (_v, row) => `${row.monitor || '—'} / ${row.signature || '—'}` },
                    { title: '状态', dataIndex: 'status', width: 76, render: (value) => OPERATION_STATUS[value]?.text || value },
                    {
                      title: '操作',
                      width: 120,
                      render: (_v, row) => (
                        <Space size={2}>
                          <Button type="link" size="small" onClick={() => setViewing(row)}>详情</Button>
                          <Button type="link" size="small" icon={<PrinterOutlined />} onClick={() => printTicket(row)}>打印</Button>
                        </Space>
                      ),
                    },
                  ]}
                  locale={{ emptyText: '本月没有操作票' }}
                />
                <Typography.Paragraph type="secondary" className="boundary-note">
                  {ledger.data?.note || '台账按申请时间归月，含调度指令来源；平台不自动改写登记值。'}
                </Typography.Paragraph>
              </>
            )}
          </Card>

          <div className="section-row"><GateOperationPanel readOnly stationId={activeId ?? undefined} /></div>

          <Typography.Paragraph type="secondary" className="boundary-note">
            {gate.data.note || '开度、荷重、启闭状态取最近一条有效实测；平台只读不下发启闭控制，执行结果由操作人登记并签字。'}
          </Typography.Paragraph>
        </>
      )}

      <Modal
        title={viewing ? `运行记录 · ${viewing.op_no}` : '运行记录'}
        open={Boolean(viewing)}
        onCancel={() => setViewing(null)}
        width={860}
        footer={<Space><Button onClick={() => setViewing(null)}>关闭</Button>{viewing ? <Button type="primary" icon={<PrinterOutlined />} onClick={() => printTicket(viewing)}>打印记录</Button> : null}</Space>}
      >
        {viewing ? <GateTicketDetail ticket={viewing} /> : null}
      </Modal>

      {printingTicket ? <GatePrintSheet ticket={printingTicket} siteName={site?.name} /> : null}
      {printingLedger ? (
        <GatePrintSheet ledger={ledgerRows} monthLabel={ledger.data?.month || month.format('YYYY-MM')} siteName={site?.name} />
      ) : null}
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
                { name: '面雨量（模式网格预报）', source: configured ? sourceLabel : '气象模式接口', status: configured ? '已接入（联调）' : '未配置' },
                { name: '雷达回波图', source: '气象部门数据接口', status: '未接入' },
                { name: '气象预警信号', source: '气象预警发布接口', status: '未接入' },
                { name: '短期与中期天气预报', source: configured ? sourceLabel : '气象部门预报接口', status: configured ? '已接入（联调）' : '未配置' },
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

import { Alert, Button, Card, Col, Descriptions, Empty, Form, InputNumber, Row, Select, Space, Spin, Table, Tag, Typography } from 'antd';
import type { TableProps } from 'antd';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';

type ForecastParams = {
  hours: number;
  rain_mm?: number;
  runoff_coeff: number;
  outflow_m3s?: number;
  gate_pct: number;
  rehearsal_hours: number;
};
type ForecastPoint = { hour: number; ts: string; level: number; lower?: number; upper?: number; rain_mm?: number; inflow_m3s?: number; outflow_m3s?: number };
type ForecastResult = {
  configured: boolean;
  warning?: string;
  warnings?: string[];
  current?: Record<string, unknown>;
  assumptions?: Record<string, unknown>;
  thresholds?: Record<string, unknown>;
  series?: ForecastPoint[];
  summary?: Record<string, unknown>;
  model?: string;
};
type RehearsalResult = {
  configured: boolean;
  warning?: string;
  warnings?: string[];
  scenario?: Record<string, unknown>;
  series?: ForecastPoint[];
  summary?: Record<string, unknown>;
};

const initialParams: ForecastParams = { hours: 24, runoff_coeff: 0.55, gate_pct: 50, rehearsal_hours: 12 };
const fieldLabels: Record<string, string> = {
  level: '水位', ts: '观测时间', station: '测站', trend_m_per_h: '水位趋势 (m/h)', observed_rain_3h_mm: '近 3 小时雨量 (mm)',
  hours: '时长 (小时)', surface_area_km2: '库面面积 (km²)', catchment_area_km2: '集水面积 (km²)', runoff_coeff: '径流系数',
  rain_total_mm: '情景总雨量 (mm)', rain_source: '雨量来源', base_inflow_m3s: '基础入库流量 (m³/s)', base_outflow_m3s: '出库流量 (m³/s)',
  outflow_source: '出库流量来源', curve_id: '流量曲线编号', curve_calibrated: '流量曲线率定', dead_level: '死水位 (m)',
  flood_limit_level: '汛限水位 (m)', crest_elevation: '坝顶高程 (m)', max_level: '最高水位 (m)', min_level: '最低水位 (m)',
  final_level: '期末水位 (m)', change: '水位变化 (m)', volume_change_wan_m3: '库容变化 (万 m³)', time_to_flood_limit_h: '预计触及汛限 (小时)',
  time_to_crest_h: '预计触及坝顶 (小时)', gate_pct: '闸门开度 (%)', initial_level: '起始水位 (m)', max_outflow_m3s: '最大出库流量 (m³/s)',
  drop: '水位降幅 (m)', released_wan_m3: '下泄水量 (万 m³)',
};

function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function StructuredDetails({ title, values }: { title: string; values?: Record<string, unknown> }) {
  const entries = Object.entries(values || {});
  return <Card title={title} size="small">
    {entries.length ? <Descriptions size="small" column={{ xs: 1, sm: 2, xl: 3 }} bordered>
      {entries.map(([key, value]) => <Descriptions.Item key={key} label={fieldLabels[key] || key}>{formatValue(value)}</Descriptions.Item>)}
    </Descriptions> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" />}
  </Card>;
}

const forecastColumns: TableProps<ForecastPoint>['columns'] = [
  { title: '小时', dataIndex: 'hour', width: 72, render: (value) => `${value} h` },
  { title: '时间', dataIndex: 'ts', width: 180, render: (value: string) => value?.replace('T', ' ').slice(0, 16) || '—' },
  { title: '水位 (m)', dataIndex: 'level' },
  { title: '下界 (m)', dataIndex: 'lower', render: (value) => value ?? '—' },
  { title: '上界 (m)', dataIndex: 'upper', render: (value) => value ?? '—' },
  { title: '雨量 (mm)', dataIndex: 'rain_mm', render: (value) => value ?? '—' },
  { title: '入库 (m³/s)', dataIndex: 'inflow_m3s', render: (value) => value ?? '—' },
  { title: '出库 (m³/s)', dataIndex: 'outflow_m3s', render: (value) => value ?? '—' },
];
const rehearsalColumns: TableProps<ForecastPoint>['columns'] = [
  { title: '小时', dataIndex: 'hour', width: 72, render: (value) => `${value} h` },
  { title: '时间', dataIndex: 'ts', width: 180, render: (value: string) => value?.replace('T', ' ').slice(0, 16) || '—' },
  { title: '水位 (m)', dataIndex: 'level' },
  { title: '出库流量 (m³/s)', dataIndex: 'outflow_m3s' },
];

export function ForecastPage() {
  const { siteId } = useSite();
  const [form] = Form.useForm<ForecastParams>();
  const [params, setParams] = useState<ForecastParams>(initialParams);
  const forecast = useQuery({
    queryKey: ['forecast-reservoir', siteId, params],
    enabled: Boolean(siteId),
    queryFn: () => {
      const query = new URLSearchParams({ site_id: String(siteId), hours: String(params.hours), runoff_coeff: String(params.runoff_coeff) });
      if (params.rain_mm !== undefined) query.set('rain_mm', String(params.rain_mm));
      if (params.outflow_m3s !== undefined) query.set('outflow_m3s', String(params.outflow_m3s));
      return api<ForecastResult>(`/api/forecast/reservoir?${query.toString()}`);
    },
  });
  const rehearsal = useQuery({
    queryKey: ['forecast-rehearsal', siteId, params.gate_pct, params.rehearsal_hours],
    enabled: Boolean(siteId),
    queryFn: () => api<RehearsalResult>(`/api/forecast/rehearsal?site_id=${siteId}&gate_pct=${params.gate_pct}&hours=${params.rehearsal_hours}`),
  });
  const forecastData = forecast.data;
  const rehearsalData = rehearsal.data;

  function submit(values: ForecastParams) {
    setParams({
      hours: values.hours ?? initialParams.hours,
      runoff_coeff: values.runoff_coeff ?? initialParams.runoff_coeff,
      rain_mm: values.rain_mm === undefined || values.rain_mm === null ? undefined : Number(values.rain_mm),
      outflow_m3s: values.outflow_m3s === undefined || values.outflow_m3s === null ? undefined : Number(values.outflow_m3s),
      gate_pct: values.gate_pct ?? initialParams.gate_pct,
      rehearsal_hours: values.rehearsal_hours ?? initialParams.rehearsal_hours,
    });
  }

  return <div className="page-wrap">
    <PageHeader title="预报预演" description="水库水位情景外推与闸门开度预演" />
    <Alert className="section-row" type="error" showIcon message="非专业洪水预报警示" description="此页面采用简化水量平衡和闸门情景模型，不是专业洪水预报，不得作为调度依据。遇到洪水风险或接近控制阈值时，应立即进行人工复核、会商并按预案处置。" />
    <Card className="section-row" title="情景参数" extra={<Space><Tag color="warning">参数调整后点击计算</Tag></Space>}>
      <Form form={form} layout="vertical" initialValues={initialParams} onFinish={submit}>
        <Row gutter={[16, 0]}>
          <Col xs={24} sm={12} xl={4}><Form.Item name="hours" label="预见期 (小时)" rules={[{ required: true }]}><Select options={[6, 12, 24, 48, 72].map((hours) => ({ value: hours, label: `${hours} 小时` }))} /></Form.Item></Col>
          <Col xs={24} sm={12} xl={4}><Form.Item name="rain_mm" label="面雨量 (mm)" extra="留空时采用近期实测延续"><InputNumber min={0} max={1000} step={1} style={{ width: '100%' }} placeholder="实测延续" /></Form.Item></Col>
          <Col xs={24} sm={12} xl={4}><Form.Item name="runoff_coeff" label="径流系数" rules={[{ required: true }]}><InputNumber min={0} max={1} step={0.05} style={{ width: '100%' }} /></Form.Item></Col>
          <Col xs={24} sm={12} xl={4}><Form.Item name="outflow_m3s" label="出库流量 (m³/s)" extra="留空时按曲线估算"><InputNumber min={0} max={10000} step={0.1} style={{ width: '100%' }} placeholder="按曲线估算" /></Form.Item></Col>
          <Col xs={24} sm={12} xl={4}><Form.Item name="gate_pct" label="闸门开度 (%)" rules={[{ required: true }]}><InputNumber min={0} max={100} step={5} style={{ width: '100%' }} /></Form.Item></Col>
          <Col xs={24} sm={12} xl={4}><Form.Item name="rehearsal_hours" label="预演时长 (小时)" rules={[{ required: true }]}><Select options={[6, 12, 24, 48].map((hours) => ({ value: hours, label: `${hours} 小时` }))} /></Form.Item></Col>
        </Row>
        <Form.Item style={{ marginBottom: 0 }}><Space><button type="submit" style={{ display: 'none' }} /></Space></Form.Item>
        <button type="submit" style={{ display: 'none' }} />
        <Typography.Text type="secondary">修改任一参数后按 Enter 提交表单以刷新情景结果。</Typography.Text>
      </Form>
    </Card>

    {forecast.isError && <Alert className="section-row" type="error" showIcon message="水位预报加载失败" description={forecast.error instanceof Error ? forecast.error.message : '请求失败，请稍后重试'} />}
    <Row gutter={[16, 16]} className="section-row">
      <Col xs={24} xl={12}><StructuredDetails title="当前观测 current" values={forecastData?.configured ? forecastData.current : undefined} /></Col>
      <Col xs={24} xl={12}><StructuredDetails title="模型假设 assumptions" values={forecastData?.configured ? forecastData.assumptions : undefined} /></Col>
    </Row>
    <div className="section-row"><StructuredDetails title="控制阈值 thresholds" values={forecastData?.configured ? forecastData.thresholds : undefined} /></div>
    <Card className="section-row" title={`水位预报序列 series · ${params.hours} 小时`} extra={forecast.isFetching && <Spin size="small" />}>
      {forecastData?.configured ? <Table<ForecastPoint> rowKey="hour" size="small" scroll={{ x: 900 }} pagination={{ pageSize: 12 }} columns={forecastColumns} dataSource={forecastData.series || []} /> : <Empty description={forecastData?.warning || (forecast.isLoading ? '正在获取预报数据…' : '暂无可用预报数据')} />}
    </Card>
    {forecastData?.warnings?.length ? <Alert className="section-row" type="warning" showIcon message="预报 warnings" description={<ul style={{ margin: 0, paddingLeft: 20 }}>{forecastData.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}</ul>} /> : null}

    {rehearsal.isError && <Alert className="section-row" type="error" showIcon message="闸门预演加载失败" description={rehearsal.error instanceof Error ? rehearsal.error.message : '请求失败，请稍后重试'} />}
    <Card className="section-row" title="闸门情景预演" extra={rehearsal.isFetching && <Spin size="small" />}>
      {rehearsalData?.configured ? <>
        <Row gutter={[16, 16]}>
          <Col xs={24} xl={12}><StructuredDetails title="预演场景" values={rehearsalData.scenario} /></Col>
          <Col xs={24} xl={12}><StructuredDetails title="预演汇总" values={rehearsalData.summary} /></Col>
        </Row>
        <Table<ForecastPoint> className="section-row" rowKey="hour" size="small" scroll={{ x: 600 }} pagination={{ pageSize: 12 }} columns={rehearsalColumns} dataSource={rehearsalData.series || []} />
        {!!rehearsalData.warnings?.length && <Alert type="warning" showIcon message="预演 warnings" description={<ul style={{ margin: 0, paddingLeft: 20 }}>{rehearsalData.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}</ul>} />}
      </> : <Empty description={rehearsalData?.warning || (rehearsal.isLoading ? '正在运行闸门预演…' : '暂无可用预演数据')} />}
    </Card>
  </div>;
}

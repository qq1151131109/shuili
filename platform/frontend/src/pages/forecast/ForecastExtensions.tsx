import { Alert, Button, Card, Col, Descriptions, Empty, Form, InputNumber, Row, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { ModulePlaceholder } from '../../components/ModulePlaceholder';
import { useSite } from '../../sites/SiteProvider';
import { formatBusinessTime, formatValue } from '../../utils/display';

type RainCapacity = {
  available: boolean;
  status?: 'under_limit' | 'over_limit';
  capacity_mm?: number | null;
  current_level?: number;
  flood_limit_level?: number;
  delta_level_m?: number;
  remaining_storage_wan_m3?: number;
  method?: string;
  curve_source?: string;
  curve_calibrated?: boolean;
  runoff_coeff?: number;
  assumptions?: string[];
  reason?: string;
  note?: string;
};

type InflowPoint = {
  ts: string;
  level: number;
  storage_wan_m3: number | null;
  inflow_m3s: number;
  outflow_m3s: number;
  suspect: boolean;
};

type InflowResponse = {
  available: boolean;
  hours: number;
  station?: string;
  storage_model?: string;
  outflow_source?: string;
  points?: InflowPoint[];
  summary?: {
    latest_inflow_m3s: number;
    max_inflow_m3s: number;
    mean_inflow_m3s: number;
    total_inflow_wan_m3: number;
    samples: number;
    suspect_intervals: number;
  };
  reason?: string;
  note?: string;
};

type ReverseResponse = {
  available: boolean;
  storage_model?: string;
  current_level?: number;
  target_level?: number;
  hours?: number;
  rain_mm?: number;
  runoff_coeff?: number;
  inflow_volume_wan_m3?: number;
  storage_change_wan_m3?: number;
  required_outflow_wan_m3?: number;
  average_outflow_m3s?: number;
  feasible?: boolean;
  reason?: string | null;
  note?: string;
};

export function RainCapacityPage() {
  const { siteId } = useSite();
  const navigate = useNavigate();
  const estimate = useQuery({
    queryKey: ['rain-capacity', siteId],
    queryFn: () => api<RainCapacity>(`/api/forecast/rain-capacity?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const data = estimate.data;

  return (
    <div className="page-wrap">
      <PageHeader
        title="纳雨能力"
        description="按库容曲线和集雨面积估算还能承接多少毫米降雨；不是专业洪水预报。"
        extra={<Space wrap><Button onClick={() => navigate('/capacity')}>库容曲线</Button><Button icon={<ReloadOutlined />} onClick={() => void estimate.refetch()}>刷新</Button></Space>}
      />
      {estimate.isError ? <Alert type="error" showIcon message="纳雨能力计算失败" /> : estimate.isLoading ? <Card loading /> : !data?.available ? (
        <Card size="small">
          <Empty description={data?.reason || '暂不能估算纳雨能力'} image={Empty.PRESENTED_IMAGE_SIMPLE}>
            <Button type="primary" onClick={() => navigate('/capacity')}>去录入库容曲线</Button>
          </Empty>
        </Card>
      ) : (
        <>
          <Row gutter={[12, 12]}>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="可承受降雨" value={data.status === 'over_limit' ? '已超汛限' : data.capacity_mm == null ? '—' : `≈ ${formatValue(data.capacity_mm, 0)} mm`} valueStyle={{ fontSize: data.status === 'over_limit' || data.capacity_mm == null ? 22 : 30 }} /></Card></Col>
            <Col xs={12} xl={5}><Card size="small"><Statistic title="当前水位" value={formatValue(data.current_level, 2, 'm')} /></Card></Col>
            <Col xs={12} xl={5}><Card size="small"><Statistic title="汛限水位" value={formatValue(data.flood_limit_level, 2, 'm')} /></Card></Col>
            <Col xs={12} xl={4}><Card size="small"><Statistic title="距汛限" value={formatValue(data.delta_level_m, 2, 'm')} /></Card></Col>
            <Col xs={12} xl={4}><Card size="small"><Statistic title="剩余库容" value={formatValue(data.remaining_storage_wan_m3, 1, '万m³')} /></Card></Col>
          </Row>
          <Card
            size="small"
            title="计算口径"
            className="section-row"
            extra={<Space wrap>
              <Tag color={data.method === '库容曲线' ? 'blue' : 'default'}>{data.method || '—'}</Tag>
              {data.curve_source === 'demo' && <Tag color="gold">演示概化曲线</Tag>}
              {data.method === '库容曲线' && <Tag color={data.curve_calibrated ? 'success' : 'default'}>{data.curve_calibrated ? '已率定' : '未率定'}</Tag>}
            </Space>}
          >
            <Descriptions column={2} size="small">
              <Descriptions.Item label="径流系数">{formatValue(data.runoff_coeff, 2)}</Descriptions.Item>
              <Descriptions.Item label="计算方式">{data.method || '—'}</Descriptions.Item>
              {(data.assumptions || []).map((item) => <Descriptions.Item key={item} label="说明" span={2}>{item}</Descriptions.Item>)}
            </Descriptions>
            <Typography.Paragraph type="secondary" className="vg-note">{data.note || '估算值，非专业洪水预报，不得作为调度依据。'}</Typography.Paragraph>
          </Card>
        </>
      )}
    </div>
  );
}

export function InversionPage() {
  const { siteId, site } = useSite();
  const [form] = Form.useForm();
  const inflow = useQuery({
    queryKey: ['forecast-inflow', siteId],
    queryFn: () => api<InflowResponse>(`/api/forecast/inflow?site_id=${siteId}&hours=24`),
    enabled: Boolean(siteId),
  });
  const reverse = useMutation({
    mutationFn: (values: { target_level: number; hours: number; rain_mm: number; runoff_coeff: number }) =>
      api<ReverseResponse>(
        `/api/forecast/reverse?site_id=${siteId}&target_level=${values.target_level}&hours=${values.hours}&rain_mm=${values.rain_mm}&runoff_coeff=${values.runoff_coeff}`,
        { method: 'POST' },
      ),
    onError: (error) => message.error(error instanceof Error ? error.message : '反推失败'),
  });
  useEffect(() => {
    reverse.reset();
    if (site?.flood_limit_level != null) {
      form.setFieldsValue({ target_level: site.flood_limit_level, hours: 12, rain_mm: 0, runoff_coeff: 0.55 });
    } else {
      form.setFieldsValue({ hours: 12, rain_mm: 0, runoff_coeff: 0.55 });
    }
  }, [form, reverse, site?.id, site?.flood_limit_level]);

  const inflowData = inflow.data;
  return (
    <div className="page-wrap">
      <PageHeader
        title="正反演分析"
        description="由水位过程反推入库流量，或按目标水位推演平均出库流量；不校核闸门泄流能力和下游约束。"
        extra={<Button icon={<ReloadOutlined />} onClick={() => void inflow.refetch()}>刷新入库反推</Button>}
      />
      <Row gutter={[16, 16]}>
        <Col xl={14} span={24}>
          <Card
            size="small"
            title="入库流量反推"
            extra={<Space wrap>
              <Tag>{inflowData?.storage_model || '—'}</Tag>
              <Typography.Text type="secondary">{inflowData?.outflow_source || ''}</Typography.Text>
            </Space>}
            loading={inflow.isLoading}
          >
            {inflow.isError ? <Alert type="error" showIcon message="入库流量反推失败" /> : !inflowData?.available ? (
              <Empty description={inflowData?.reason || '暂不能反推入库流量'} image={Empty.PRESENTED_IMAGE_SIMPLE} />
            ) : (
              <>
                <Row gutter={[12, 12]}>
                  <Col xs={12} xl={6}><Statistic title="最新入库" value={formatValue(inflowData.summary?.latest_inflow_m3s, 2, 'm³/s')} /></Col>
                  <Col xs={12} xl={6}><Statistic title="平均入库" value={formatValue(inflowData.summary?.mean_inflow_m3s, 2, 'm³/s')} /></Col>
                  <Col xs={12} xl={6}><Statistic title="最大入库" value={formatValue(inflowData.summary?.max_inflow_m3s, 2, 'm³/s')} /></Col>
                  <Col xs={12} xl={6}><Statistic title="累计入库" value={formatValue(inflowData.summary?.total_inflow_wan_m3, 1, '万m³')} /></Col>
                </Row>
                <Table
                  rowKey="ts"
                  size="small"
                  className="section-row"
                  dataSource={inflowData.points || []}
                  pagination={{ pageSize: 6, hideOnSinglePage: true }}
                  columns={[
                    { title: '时间', dataIndex: 'ts', width: 150, render: (value) => formatBusinessTime(value) },
                    { title: '水位', dataIndex: 'level', width: 100, render: (value) => formatValue(value, 3, 'm') },
                    { title: '蓄水量', dataIndex: 'storage_wan_m3', width: 120, render: (value) => value == null ? '—' : `${formatValue(value, 1)} 万m³` },
                    { title: '入库', dataIndex: 'inflow_m3s', width: 110, render: (value) => formatValue(value, 2, 'm³/s') },
                    { title: '出库', dataIndex: 'outflow_m3s', width: 110, render: (value) => formatValue(value, 2, 'm³/s') },
                    { title: '质量', dataIndex: 'suspect', width: 90, render: (value) => value ? <Tag color="warning">跳变剔除</Tag> : <Tag color="success">参与统计</Tag> },
                  ]}
                />
                <Typography.Paragraph type="secondary" className="vg-note">{inflowData.note}</Typography.Paragraph>
              </>
            )}
          </Card>
        </Col>
        <Col xl={10} span={24}>
          <Card size="small" title="目标水位反推" loading={reverse.isPending}>
            <Form name="reverse-target" form={form} layout="vertical" onFinish={(values) => reverse.mutate(values)}>
              <Row gutter={12}>
                <Col span={12}><Form.Item name="target_level" label="目标水位（m）" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} step={0.01} /></Form.Item></Col>
                <Col span={12}><Form.Item name="hours" label="时长（小时）" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} min={1} max={72} /></Form.Item></Col>
              </Row>
              <Row gutter={12}>
                <Col span={12}><Form.Item name="rain_mm" label="情景降雨（mm）"><InputNumber style={{ width: '100%' }} min={0} max={1000} /></Form.Item></Col>
                <Col span={12}><Form.Item name="runoff_coeff" label="径流系数"><InputNumber style={{ width: '100%' }} min={0.05} max={1} step={0.05} /></Form.Item></Col>
              </Row>
              <Button type="primary" htmlType="submit" loading={reverse.isPending}>反推平均出库流量</Button>
            </Form>
            {reverse.isError ? <Alert className="section-row" type="error" showIcon message="反推失败" /> : reverse.data ? !reverse.data.available ? (
              <Alert className="section-row" type="warning" showIcon message={reverse.data.reason || '当前条件无法反推'} />
            ) : (
              <div className="section-row">
                <Descriptions column={1} size="small">
                  <Descriptions.Item label="平均出库流量"><Typography.Text strong>{formatValue(reverse.data.average_outflow_m3s, 2, 'm³/s')}</Typography.Text></Descriptions.Item>
                  <Descriptions.Item label="是否可行"><Tag color={reverse.data.feasible ? 'success' : 'warning'}>{reverse.data.feasible ? '可行' : '不可行'}</Tag></Descriptions.Item>
                  <Descriptions.Item label="当前 → 目标">{formatValue(reverse.data.current_level, 2)} m → {formatValue(reverse.data.target_level, 2)} m</Descriptions.Item>
                  <Descriptions.Item label="蓄量变化">{formatValue(reverse.data.storage_change_wan_m3, 2, '万m³')}</Descriptions.Item>
                  <Descriptions.Item label="降雨入库">{formatValue(reverse.data.inflow_volume_wan_m3, 2, '万m³')}</Descriptions.Item>
                  <Descriptions.Item label="需要出库">{formatValue(reverse.data.required_outflow_wan_m3, 2, '万m³')}</Descriptions.Item>
                  <Descriptions.Item label="计算方式">{reverse.data.storage_model || '—'}</Descriptions.Item>
                </Descriptions>
                {reverse.data.reason && <Alert type="warning" showIcon message={reverse.data.reason} />}
                <Typography.Paragraph type="secondary" className="vg-note">{reverse.data.note}</Typography.Paragraph>
              </div>
            ) : null}
          </Card>
        </Col>
      </Row>
    </div>
  );
}

export function ForecastWatchPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '监测预报预警',
        summary: '把实时监测、预报结果和预警叫应串成一条线；当前只有实时预警和预报，未做联合研判。',
        status: '未配置',
        items: [
          { name: '实时监测越限', source: '预警', status: '未接入' },
          { name: '预报结果越限', source: '水情预报', status: '未接入' },
          { name: '联合研判与叫应', source: '预警规则 / 通知渠道', status: '未配置' },
        ],
        related: [{ label: '预警', path: '/alarms' }, { label: '水情预报', path: '/forecast' }],
      }}
    />
  );
}

export function DamBreakPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '溃坝影响分析',
        summary: '溃坝洪水演进与下游影响范围；需要溃坝模型和下游影响区数据，当前未接入。',
        status: '未接入',
        items: [
          { name: '溃坝洪水演进模型', source: '专业模型', status: '未接入' },
          { name: '下游影响区（村庄、道路、人口）', source: '一张图 / 外部数据', status: '未录入' },
          { name: '溃坝影响范围与到达时间', source: '模型计算', status: '待建设' },
        ],
        related: [{ label: '一张图', path: '/gis' }, { label: '水情预报', path: '/forecast' }],
      }}
    />
  );
}

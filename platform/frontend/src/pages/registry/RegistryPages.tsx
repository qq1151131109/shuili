import { Alert, Button, Card, Col, Descriptions, Empty, Form, Input, InputNumber, Modal, Row, Space, Statistic, Switch, Table, Tabs, Tag, Typography, Upload, message } from 'antd';
import { EditOutlined, UploadOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import ReactECharts from 'echarts-for-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { CapacityProfile } from './CapacityProfile';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import type { SafetyAppraisal, Site } from '../../types/api';
import { formatBusinessTime, formatValue, reservoirTypeLabel } from '../../utils/display';



const APPRAISAL_CATEGORY: Record<string, string> = {
  registration: '注册登记',
  appraisal: '安全鉴定',
  reinforcement: '除险加固',
};

export function RegistryPage() {
  const sites = useQuery({ queryKey: ['sites-registry'], queryFn: () => api<Site[]>('/api/sites') });
  return (
    <div className="page-wrap">
      <PageHeader title="水库名录" description="本账号可见水库的基础信息与特征指标；新增和修改在一库一档完成。" />
      {sites.isError ? <Alert type="error" showIcon message="水库名录加载失败" /> : (
        <Card size="small" title={`水库 ${sites.data?.length || 0} 座`}>
          <Table
            rowKey="id"
            size="small"
            loading={sites.isLoading}
            dataSource={sites.data || []}
            pagination={{ pageSize: 12, hideOnSinglePage: true }}
            scroll={{ x: 1100 }}
            columns={[
              { title: '编码', dataIndex: 'code', width: 120 },
              { title: '名称', dataIndex: 'name', width: 160 },
              { title: '地区', dataIndex: 'region', render: (value) => value || '—' },
              { title: '类型', dataIndex: 'reservoir_type', width: 100, render: (value) => reservoirTypeLabel(value) || '—' },
              { title: '总库容', dataIndex: 'total_capacity', width: 120, render: (value) => value == null ? '—' : `${formatValue(value, 0)} 万m³` },
              { title: '正常蓄水位', dataIndex: 'normal_level', width: 120, render: (value) => value == null ? '—' : `${formatValue(value, 2)} m` },
              { title: '汛限水位', dataIndex: 'flood_limit_level', width: 120, render: (value) => value == null ? '—' : `${formatValue(value, 2)} m` },
              { title: '坝高', dataIndex: 'dam_height', width: 90, render: (value) => value == null ? '—' : `${formatValue(value, 1)} m` },
              { title: '安全类别', dataIndex: 'safety_category', width: 110, render: (value) => value ? <Tag color="success">{value}</Tag> : <Tag color="warning">未登记</Tag> },
              { title: '管理单位', dataIndex: 'manager', render: (value) => value || '—' },
            ]}
            locale={{ emptyText: '本账号没有可见水库' }}
          />
        </Card>
      )}
    </div>
  );
}

type CapacityPoint = { level: number; storage_wan_m3: number };

type CapacityCurve = {
  id: number;
  name: string;
  points: CapacityPoint[];
  calibrated: boolean;
  source: string;
  note: string;
  updated_by: string;
  updated_at: string | null;
};

type CapacityRain = {
  available: boolean;
  current_storage_wan_m3?: number;
  flood_storage_wan_m3?: number;
  remaining_storage_wan_m3?: number;
  capacity_mm?: number | null;
  reason?: string;
};

type CapacityResponse = {
  available: boolean;
  current_level: number | null;
  curve: CapacityCurve | null;
  rain_capacity: CapacityRain | null;
};

type DischargeCurve = {
  id: number;
  name: string;
  h0: number;
  a: number;
  b: number;
  min_level: number | null;
  max_level: number | null;
  calibrated: boolean;
  note: string;
};

type DischargeResponse = {
  available: boolean;
  station: string | null;
  curve: DischargeCurve | null;
};

function storageAtLevel(points: CapacityPoint[], level: number): number | null {
  if (points.length < 2) return null;
  if (level < points[0].level || level > points[points.length - 1].level) return null;
  for (let index = 0; index < points.length - 1; index += 1) {
    const left = points[index];
    const right = points[index + 1];
    if (level >= left.level && level <= right.level) {
      if (right.level === left.level) return right.storage_wan_m3;
      return left.storage_wan_m3 + ((right.storage_wan_m3 - left.storage_wan_m3) * (level - left.level)) / (right.level - left.level);
    }
  }
  return null;
}

function outflowAtLevel(curve: DischargeCurve | null | undefined, level: number | null | undefined): number | null {
  if (!curve || level == null || level <= curve.h0) return null;
  if (curve.min_level != null && level < curve.min_level) return null;
  if (curve.max_level != null && level > curve.max_level) return null;
  return curve.a * Math.pow(level - curve.h0, curve.b);
}

function parseCurveCsv(text: string): CapacityPoint[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => line.split(/[,\s]+/).map(Number))
    .filter((parts) => parts.length >= 2 && parts.every((value) => Number.isFinite(value)))
    .map(([level, storage_wan_m3]) => ({ level, storage_wan_m3 }))
    .filter((point) => point.storage_wan_m3 >= 0)
    .sort((a, b) => a.level - b.level);
}

export function CapacityPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { siteId, site } = useSite();
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'manager';
  const [editing, setEditing] = useState(false);
  const [form] = Form.useForm();

  const capacity = useQuery({
    queryKey: ['capacity-curve', siteId],
    queryFn: () => api<CapacityResponse>(`/api/forecast/capacity-curve?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const discharge = useQuery({
    queryKey: ['discharge-curve', siteId],
    queryFn: () => api<DischargeResponse>(`/api/forecast/discharge-curve?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const [dischargeOpen, setDischargeOpen] = useState(false);
  const [dischargeForm] = Form.useForm();

  const save = useMutation({
    mutationFn: (values: { name: string; csv: string; calibrated: boolean; note: string }) => {
      const points = parseCurveCsv(values.csv);
      if (points.length < 2) throw new Error('至少需要两个有效曲线点');
      return api<{ saved: boolean }>('/api/forecast/capacity-curve', {
        method: 'PUT',
        body: jsonBody({
          site_id: siteId,
          name: values.name,
          points,
          calibrated: Boolean(values.calibrated),
          source: 'manual',
          note: values.note || '',
        }),
      });
    },
    onSuccess: async () => {
      message.success('库容曲线已保存');
      setEditing(false);
      await qc.invalidateQueries({ queryKey: ['capacity-curve', siteId] });
      await qc.invalidateQueries({ queryKey: ['rain-capacity', siteId] });
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '保存失败'),
  });

  const saveDischarge = useMutation({
    mutationFn: (values: { name: string; h0: number; a: number; b: number; min_level?: number | null; max_level?: number | null; calibrated: boolean; note?: string }) =>
      api<{ saved: boolean }>('/api/forecast/discharge-curve', {
        method: 'PUT',
        body: jsonBody({
          site_id: siteId,
          name: values.name,
          h0: values.h0,
          a: values.a,
          b: values.b,
          min_level: values.min_level ?? null,
          max_level: values.max_level ?? null,
          calibrated: Boolean(values.calibrated),
          note: values.note || '',
        }),
      }),
    onSuccess: async () => {
      message.success('泄流曲线已保存');
      setDischargeOpen(false);
      await qc.invalidateQueries({ queryKey: ['discharge-curve', siteId] });
      await qc.invalidateQueries({ queryKey: ['forecast-inflow', siteId] });
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '保存失败'),
  });

  const curve = capacity.data?.curve || null;
  const rain = capacity.data?.rain_capacity;
  const current = capacity.data?.current_level ?? null;
  const points = curve?.points || [];
  const sourceLabel = curve?.source === 'demo' ? '概化曲线' : curve?.source === 'design' ? '设计成果' : '人工录入';

  function openEditor() {
    form.setFieldsValue({
      name: curve?.name || '水位—库容曲线',
      csv: points.map((point) => `${point.level},${point.storage_wan_m3}`).join('\n'),
      calibrated: curve?.calibrated || false,
      note: curve?.note || '',
    });
    setEditing(true);
  }

  function openDischargeEditor() {
    const current = discharge.data?.curve;
    dischargeForm.setFieldsValue({
      name: current?.name || '坝前水位—出库流量关系',
      h0: current?.h0 ?? 184,
      a: current?.a ?? 2.5,
      b: current?.b ?? 1.5,
      min_level: current?.min_level ?? site?.dead_level ?? null,
      max_level: current?.max_level ?? site?.crest_elevation ?? null,
      calibrated: current?.calibrated || false,
      note: current?.note || '',
    });
    setDischargeOpen(true);
  }

  const checkRows = [
    { key: 'dead', label: '死水位', level: site?.dead_level ?? null, reference: null as number | null },
    { key: 'normal', label: '正常蓄水位', level: site?.normal_level ?? null, reference: site?.total_capacity ?? null },
    { key: 'flood', label: '汛限水位', level: site?.flood_limit_level ?? null, reference: null as number | null },
    { key: 'flood_high', label: '防洪高水位', level: site?.flood_high_level ?? null, reference: null as number | null },
    { key: 'crest', label: '坝顶高程', level: site?.crest_elevation ?? null, reference: null as number | null },
  ].filter((row) => row.level != null).map((row) => {
    const storage = storageAtLevel(points, row.level as number);
    const diffPct = storage != null && row.reference ? ((storage - row.reference) / row.reference) * 100 : null;
    return { ...row, storage, diffPct };
  });

  // 区间库容：两端都有曲线值才算，缺特征水位或曲线时显示"—"，不按经验估算。
  const layerVolume = (low: number | null | undefined, high: number | null | undefined) => {
    if (low == null || high == null) return null;
    const lowStorage = storageAtLevel(points, low);
    const highStorage = storageAtLevel(points, high);
    if (lowStorage == null || highStorage == null) return null;
    return highStorage - lowStorage;
  };
  const layerRows = [
    { key: 'dead', label: '死库容', value: site?.dead_level != null ? storageAtLevel(points, site.dead_level) : null },
    { key: 'utilization', label: '兴利库容', value: layerVolume(site?.dead_level, site?.normal_level) },
    { key: 'flood', label: '防洪库容', value: layerVolume(site?.flood_limit_level, site?.flood_high_level) },
    { key: 'regulation', label: '调洪库容', value: layerVolume(site?.flood_limit_level, site?.check_flood_level) },
  ];
  const normalStorage = site?.normal_level != null ? storageAtLevel(points, site.normal_level) : null;
  const currentVsNormal = rain?.current_storage_wan_m3 != null && normalStorage != null
    ? rain.current_storage_wan_m3 - normalStorage
    : null;
  const dischargeLevels = [
    { label: '正常蓄水位', level: site?.normal_level ?? null },
    { label: '汛限水位', level: site?.flood_limit_level ?? null },
    { label: '当前水位', level: current },
  ].map((row) => ({ ...row, outflow: outflowAtLevel(discharge.data?.curve, row.level) }));

  const option = points.length >= 2 ? {
    animation: false,
    tooltip: { trigger: 'axis', valueFormatter: (value: unknown) => typeof value === 'number' ? value.toFixed(1) : String(value) },
    grid: { left: 52, right: 20, top: 34, bottom: 38, containLabel: true },
    xAxis: { type: 'value', name: '水位 m', nameLocation: 'middle', nameGap: 28, min: points[0].level, max: points[points.length - 1].level, axisLabel: { formatter: (value: number) => value.toFixed(1) } },
    yAxis: { type: 'value', name: '万m³', nameLocation: 'middle', nameGap: 42 },
    series: [
      {
        type: 'line', smooth: false, showSymbol: false, connectNulls: false,
        data: points.map((point) => [point.level, point.storage_wan_m3]),
        lineStyle: { width: 2, color: '#0f6b87' },
        areaStyle: { opacity: 0.12, color: '#0f6b87' },
      },
      ...(current !== null && rain?.current_storage_wan_m3 != null ? [{
        type: 'scatter', symbolSize: 9,
        data: [[current, rain.current_storage_wan_m3]],
        itemStyle: { color: '#d46b08' },
        label: { show: true, position: 'top', formatter: '当前水位' },
      }] : []),
    ],
  } : null;

  return (
    <div className={embedded ? undefined : 'page-wrap'}>
      {embedded ? (
        <Space wrap style={{ marginBottom: 12 }}>
          <Button onClick={() => navigate('/forecast/capacity')}>纳雨能力</Button>
          {canEdit && <Button type="primary" icon={<EditOutlined />} onClick={openEditor}>{curve ? '编辑曲线' : '录入曲线'}</Button>}
          <Typography.Text type="secondary">水位—面积—库容关系。</Typography.Text>
        </Space>
      ) : (
        <PageHeader
          title="库容曲线"
          description="水位—面积—库容关系。"
          extra={<Space wrap>
            <Button onClick={() => navigate('/forecast/capacity')}>纳雨能力</Button>
            {canEdit && <Button type="primary" icon={<EditOutlined />} onClick={openEditor}>{curve ? '编辑曲线' : '录入曲线'}</Button>}
          </Space>}
        />
      )}
      {capacity.isError ? <Alert type="error" showIcon message="库容曲线加载失败" /> : capacity.isLoading ? <Card loading /> : !curve ? (
        <Card size="small">
          <Empty description="尚未录入库容曲线" image={Empty.PRESENTED_IMAGE_SIMPLE}>
            {canEdit && <Button type="primary" onClick={openEditor}>录入曲线</Button>}
          </Empty>
        </Card>
      ) : (
        <>
          <Row gutter={[12, 12]}>
            <Col xs={12} xl={5}><Card size="small"><Statistic title="当前水位" value={formatValue(current, 2, 'm')} /></Card></Col>
            <Col xs={12} xl={5}><Card size="small"><Statistic title="当前蓄水量" value={rain?.current_storage_wan_m3 != null ? formatValue(rain.current_storage_wan_m3, 1, '万m³') : '—'} /></Card></Col>
            <Col xs={12} xl={5}><Card size="small"><Statistic title="汛限对应库容" value={rain?.flood_storage_wan_m3 != null ? formatValue(rain.flood_storage_wan_m3, 1, '万m³') : '—'} /></Card></Col>
            <Col xs={12} xl={5}><Card size="small"><Statistic title="剩余可用库容" value={rain?.remaining_storage_wan_m3 != null ? formatValue(rain.remaining_storage_wan_m3, 1, '万m³') : '—'} /></Card></Col>
            <Col xs={12} xl={4}><Card size="small"><Statistic title="曲线点" value={points.length} suffix="个" /></Card></Col>
          </Row>
          <Card size="small" title="特征水位剖面（示意）" className="section-row">
            <CapacityProfile
              site={site}
              current={current}
              points={points}
              layers={layerRows}
              currentStorage={rain?.current_storage_wan_m3 ?? null}
              normalStorage={normalStorage}
            />
          </Card>
          <Card size="small" title="特征水位与区间库容" className="section-row">
            <Row gutter={[12, 12]}>
              {layerRows.map((row) => (
                <Col xs={12} xl={6} key={row.key}>
                  <Statistic
                    title={row.label}
                    value={row.value != null ? formatValue(row.value, 1, '万m³') : '未配置'}
                    valueStyle={row.value == null ? { fontSize: 18, color: '#8c8c8c' } : undefined}
                  />
                </Col>
              ))}
            </Row>
            <Typography.Paragraph type="secondary" style={{ margin: '12px 0 0' }}>
              区间库容按库容曲线内插/外推；缺特征水位或曲线点时不估算。
              {currentVsNormal != null && ` 当前蓄量与正常蓄水位库容差 ${currentVsNormal >= 0 ? '+' : '−'}${Math.abs(currentVsNormal).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} 万m³。`}
            </Typography.Paragraph>
          </Card>
          <Card
            size="small"
            title={curve.name}
            className="section-row"
            extra={<Space wrap>
              <Tag color={curve.source === 'demo' ? 'gold' : 'blue'}>{sourceLabel}</Tag>
              <Tag color={curve.calibrated ? 'success' : 'default'}>{curve.calibrated ? '已率定' : '未率定'}</Tag>
              <Typography.Text type="secondary">{curve.updated_at ? `${formatBusinessTime(curve.updated_at)} 由 ${curve.updated_by || '—'} 更新` : ''}</Typography.Text>
            </Space>}
          >
            {option ? <ReactECharts option={option} style={{ height: 320, width: '100%' }} notMerge lazyUpdate /> : <Empty description="曲线点不足，无法绘制" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
            {curve.note && <Typography.Paragraph type="secondary" className="vg-note">{curve.note}</Typography.Paragraph>}
          </Card>
          <Row gutter={[16, 16]} className="section-row">
            <Col xl={12} span={24}>
              <Card size="small" title="与特征水位校核">
                <Table
                  rowKey="key"
                  size="small"
                  pagination={false}
                  dataSource={checkRows}
                  columns={[
                    { title: '特征值', dataIndex: 'label', width: 120 },
                    { title: '高程', dataIndex: 'level', width: 100, render: (value) => formatValue(value, 2, 'm') },
                    { title: '曲线库容', dataIndex: 'storage', width: 130, render: (value) => value == null ? '超出曲线范围' : `${formatValue(value, 1)} 万m³` },
                    {
                      title: '校核', key: 'check', render: (_v, row) => {
                        if (row.storage == null) return <Tag color="warning">曲线未覆盖</Tag>;
                        if (row.reference == null || row.diffPct == null) return <Typography.Text type="secondary">—</Typography.Text>;
                        return <Tag color={Math.abs(row.diffPct) <= 10 ? 'success' : 'warning'}>与总库容相差 {row.diffPct.toFixed(1)}%</Tag>;
                      },
                    },
                  ]}
                />
              </Card>
            </Col>
            <Col xl={12} span={24}>
              <Card
                size="small"
                title="泄流曲线"
                extra={canEdit && <Button size="small" onClick={openDischargeEditor}>{discharge.data?.curve ? '编辑' : '录入'}</Button>}
              >
                {discharge.isError ? <Alert type="error" showIcon message="泄流曲线加载失败" /> : !discharge.data?.curve ? (
                  <Empty description="尚未录入泄流曲线" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                ) : (
                  <>
                    <Descriptions column={1} size="small">
                      <Descriptions.Item label="测站">{discharge.data.station || '—'}</Descriptions.Item>
                      <Descriptions.Item label="公式">{`Q = ${discharge.data.curve.a} × (H − ${discharge.data.curve.h0})^${discharge.data.curve.b}`}</Descriptions.Item>
                      <Descriptions.Item label="适用范围">
                        {discharge.data.curve.min_level == null && discharge.data.curve.max_level == null
                          ? '未限定'
                          : `${formatValue(discharge.data.curve.min_level, 2)} ~ ${formatValue(discharge.data.curve.max_level, 2)} m`}
                      </Descriptions.Item>
                      <Descriptions.Item label="率定">
                        <Tag color={discharge.data.curve.calibrated ? 'success' : 'default'}>{discharge.data.curve.calibrated ? '已率定' : '未率定'}</Tag>
                      </Descriptions.Item>
                    </Descriptions>
                    <Table
                      rowKey="label"
                      size="small"
                      pagination={false}
                      dataSource={dischargeLevels}
                      columns={[
                        { title: '水位', dataIndex: 'label', width: 120 },
                        { title: '高程', dataIndex: 'level', width: 110, render: (value) => formatValue(value, 2, 'm') },
                        { title: '出库流量', dataIndex: 'outflow', render: (value) => value == null ? '不在适用范围内' : formatValue(value, 2, 'm³/s') },
                      ]}
                    />
                  </>
                )}
              </Card>
            </Col>
          </Row>
          <Card size="small" title="曲线点" className="section-row">
            <Table
              rowKey="level"
              size="small"
              dataSource={points}
              pagination={{ pageSize: 8, hideOnSinglePage: true }}
              columns={[
                { title: '水位（m）', dataIndex: 'level', render: (value: number) => formatValue(value, 2) },
                { title: '蓄水量（万m³）', dataIndex: 'storage_wan_m3', render: (value: number) => formatValue(value, 1) },
              ]}
            />
          </Card>
        </>
      )}

      <Modal
        title={curve ? '编辑库容曲线' : '录入库容曲线'}
        open={editing}
        onCancel={() => setEditing(false)}
        onOk={() => void form.submit()}
        okText="保存"
        confirmLoading={save.isPending}
        width={720}
        destroyOnClose
      >
        <Form name="capacity-curve" form={form} layout="vertical" onFinish={(values) => save.mutate(values)}>
          <Form.Item name="name" label="曲线名称" rules={[{ required: true, message: '请填写曲线名称' }]}><Input /></Form.Item>
          <Form.Item
            name="csv"
            label={<Space>曲线点<Upload accept=".csv,.txt" showUploadList={false} beforeUpload={(file) => { void file.text().then((text) => { form.setFieldValue('csv', text); message.success('已读取 CSV'); }); return false; }}><Button size="small" icon={<UploadOutlined />}>导入 CSV</Button></Upload></Space>}
            rules={[{ required: true, message: '请填写曲线点' }]}
            extra="每行一个点：水位(m), 蓄水量(万m³)；至少 2 个点，水位严格递增。"
          >
            <Input.TextArea rows={8} placeholder={'175,0\n180,300\n185,1000'} />
          </Form.Item>
          <Form.Item name="calibrated" label="已按实测断面率定" valuePropName="checked"><Switch /></Form.Item>
          <Form.Item name="note" label="说明"><Input.TextArea rows={2} placeholder="数据来源、率定单位或使用限制" /></Form.Item>
        </Form>
      </Modal>

      <Modal
        title={discharge.data?.curve ? '编辑泄流曲线' : '录入泄流曲线'}
        open={dischargeOpen}
        onCancel={() => setDischargeOpen(false)}
        onOk={() => void dischargeForm.submit()}
        okText="保存"
        confirmLoading={saveDischarge.isPending}
        width={640}
        destroyOnClose
      >
        <Form name="discharge-curve" form={dischargeForm} layout="vertical" onFinish={(values) => saveDischarge.mutate(values)}>
          <Form.Item name="name" label="曲线名称" rules={[{ required: true }]}><Input /></Form.Item>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="h0" label="起算水位 h0（m）" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} step={0.01} /></Form.Item></Col>
            <Col span={8}><Form.Item name="a" label="系数 a" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} min={0.0001} step={0.1} /></Form.Item></Col>
            <Col span={8}><Form.Item name="b" label="指数 b" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} min={0.1} max={5} step={0.1} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="min_level" label="适用下限（m）"><InputNumber style={{ width: '100%' }} step={0.01} /></Form.Item></Col>
            <Col span={12}><Form.Item name="max_level" label="适用上限（m）"><InputNumber style={{ width: '100%' }} step={0.01} /></Form.Item></Col>
          </Row>
          <Form.Item name="calibrated" label="已按实测流量率定" valuePropName="checked"><Switch /></Form.Item>
          <Form.Item name="note" label="说明"><Input.TextArea rows={2} placeholder="数据来源、率定单位或使用限制" /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

function AppraisalTable({ category }: { category: 'appraisal' | 'reinforcement' }) {
  const { siteId } = useSite();
  const appraisals = useQuery({
    queryKey: ['appraisals', siteId],
    queryFn: () => api<SafetyAppraisal[]>(`/api/ops/appraisals?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const rows = (appraisals.data || []).filter((item) => item.category === category);
  return (
    <Card size="small" title={`${APPRAISAL_CATEGORY[category]}记录 ${rows.length} 条`}>
      <Table
        rowKey="id"
        size="small"
        loading={appraisals.isLoading}
        dataSource={rows}
        pagination={{ pageSize: 10, hideOnSinglePage: true }}
        columns={[
          { title: '名称', dataIndex: 'title' },
          { title: '类别', dataIndex: 'category', width: 110, render: (value) => APPRAISAL_CATEGORY[value] || value },
          { title: '组织单位', dataIndex: 'organization', render: (value) => value || '—' },
          { title: '鉴定日期', dataIndex: 'appraisal_date', width: 120, render: (value) => value ? formatBusinessTime(value) : '—' },
          { title: '有效期至', dataIndex: 'valid_until', width: 120, render: (value) => value ? formatBusinessTime(value) : '—' },
          { title: '结论', dataIndex: 'conclusion', render: (value) => value || '—' },
          { title: '存在问题', dataIndex: 'issues', render: (value) => value || '—' },
        ]}
        locale={{ emptyText: `尚无${APPRAISAL_CATEGORY[category]}记录` }}
      />
      <Typography.Paragraph type="secondary" className="section-row" style={{ marginBottom: 0 }}>
        记录在一库一档维护，本页按类别汇总。
      </Typography.Paragraph>
    </Card>
  );
}

/** 大坝安全档案：安全鉴定与除险加固共用一张台账表，旧路由 /appraisal、/reinforcement 分别预选对应 tab。 */
export function SafetyArchivePage({ tab = 'appraisal' }: { tab?: 'appraisal' | 'reinforcement' }) {
  const navigate = useNavigate();
  return (
    <div className="page-wrap">
      <PageHeader title="大坝安全档案" description="大坝安全鉴定结论与除险加固项目记录；鉴定到期前应重新鉴定。" />
      <Tabs
        defaultActiveKey={tab}
        onChange={(key) => navigate(key === 'reinforcement' ? '/reinforcement' : '/appraisal', { replace: true })}
        items={[
          { key: 'appraisal', label: '安全鉴定', children: <AppraisalTable category="appraisal" /> },
          { key: 'reinforcement', label: '除险加固', children: <AppraisalTable category="reinforcement" /> },
        ]}
      />
    </div>
  );
}

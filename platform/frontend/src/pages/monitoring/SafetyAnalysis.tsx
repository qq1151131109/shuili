import ReactECharts from 'echarts-for-react';
import { Alert, Button, Card, Col, Empty, Form, Input, InputNumber, Modal, Row, Segmented, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { EditOutlined, PlusOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { Station } from '../../types/api';
import { enumLabel, formatBusinessTime, formatValue } from '../../utils/display';

type SectionStation = { id: number; name: string; metric: string; unit: string; elevation: number | null; section_offset_m: number | null };
type Section = {
  id: number;
  site_id: number;
  code: string;
  name: string;
  chainage_m: number | null;
  crest_elevation: number | null;
  design_phreatic: Array<{ offset_m: number; elevation: number }>;
  note: string;
  stations: SectionStation[];
};
type PhreaticPoint = {
  station_id: number;
  name: string;
  offset_m: number;
  elevation: number;
  pressure_kpa: number;
  head_m: number;
  water_elevation: number;
  design_elevation: number | null;
  delta_m: number | null;
  ts: string;
};
type DeformationPoint = {
  station_id: number;
  code: string;
  name: string;
  role: string;
  base_code: string;
  antenna_height_m: number | null;
  east_mm: number | null;
  north_mm: number | null;
  up_mm: number | null;
  resultant_mm: number | null;
  threshold_mm: number | null;
  status: string;
  ts: string | null;
};
type Deformation = {
  available: boolean;
  points: DeformationPoint[];
  base_count: number;
  monitor_count: number;
  reason?: string;
  note: string;
};
type Phreatic = {
  available: boolean;
  sections: Array<{ id: number; name: string; code: string }>;
  section: Section;
  points: PhreaticPoint[];
  skipped: Array<{ station_id: number; name: string; reason: string }>;
  reservoir_level: number | null;
  reservoir_level_ts: string | null;
  reason: string | null;
  note: string;
};
type Correlation = {
  available: boolean;
  station: { id: number; name: string; unit: string; metric: string };
  level_station: { id: number; name: string; unit: string } | null;
  days: number;
  points: Array<{ ts: string; level: number; pressure: number }>;
  samples?: number;
  pearson_r?: number | null;
  slope_kpa_per_m?: number | null;
  intercept_kpa?: number | null;
  reason: string | null;
  note: string;
};

const DESIGN_HINT = '每行一个折点："沿断面位置,高程"，例如 8,182.6；用于对比，不是设计图纸成果。';

function parseDesignPoints(text: string) {
  const points: Array<{ offset_m: number; elevation: number }> = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [offset, elevation] = trimmed.split(/[,，\s]+/).map(Number);
    if (!Number.isFinite(offset) || !Number.isFinite(elevation)) continue;
    points.push({ offset_m: offset, elevation });
  }
  return points;
}

function SectionEditor({ open, siteId, section, safetyStations, onClose, onSaved }: {
  open: boolean;
  siteId: number | null;
  section: Section | null;
  safetyStations: Station[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [assignments, setAssignments] = useState<Record<number, { offset: number | null; elevation: number | null }>>({});

  const initial = section
    ? {
        code: section.code,
        name: section.name,
        chainage_m: section.chainage_m,
        crest_elevation: section.crest_elevation,
        design: section.design_phreatic.map((point) => `${point.offset_m},${point.elevation}`).join('\n'),
      }
    : { code: '', name: '', chainage_m: null, crest_elevation: null, design: '' };

  const initialAssignments = Object.fromEntries(
    (section?.stations || []).map((station) => [station.id, { offset: station.section_offset_m, elevation: station.elevation }]),
  );
  // 打开时用当前断面回填表单与测点归属；关闭后保留上一次输入，避免动画期读到空值。
  useEffect(() => {
    if (!open) return;
    form.setFieldsValue(initial);
    setAssignments({ ...initialAssignments });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, section?.id]);

  async function submit() {
    if (!siteId) return;
    const values = await form.validateFields();
    const design = parseDesignPoints(values.design || '');
    const stations = Object.entries(assignments)
      .filter(([, item]) => item.offset !== null && item.offset !== undefined)
      .map(([id, item]) => ({ station_id: Number(id), section_offset_m: item.offset, elevation: item.elevation }));
    setSaving(true);
    try {
      const body = JSON.stringify({
        site_id: siteId,
        code: values.code || '',
        name: values.name,
        chainage_m: values.chainage_m ?? null,
        crest_elevation: values.crest_elevation ?? null,
        design_phreatic: design,
        note: values.note || '',
        stations,
      });
      if (section) await api(`/api/safety/sections/${section.id}`, { method: 'PUT', body });
      else await api('/api/safety/sections', { method: 'POST', body });
      message.success(section ? '断面已更新' : '断面已创建');
      onSaved();
      onClose();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存断面失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      title={section ? `编辑断面 · ${section.name}` : '新建安全监测断面'}
      okText="保存"
      confirmLoading={saving}
      onCancel={onClose}
      onOk={() => void submit()}
      width={760}
    >
      <Form form={form} layout="vertical" initialValues={initial}>
        <Row gutter={12}>
          <Col span={8}><Form.Item name="name" label="断面名称" rules={[{ required: true, message: '请填写断面名称' }]}><Input placeholder="如 主坝 0+120 断面" /></Form.Item></Col>
          <Col span={8}><Form.Item name="code" label="断面编码"><Input placeholder="如 DM-0+120" /></Form.Item></Col>
          <Col span={4}><Form.Item name="chainage_m" label="坝轴线桩号 (m)"><InputNumber style={{ width: '100%' }} min={0} /></Form.Item></Col>
          <Col span={4}><Form.Item name="crest_elevation" label="坝顶高程 (m)"><InputNumber style={{ width: '100%' }} min={0} /></Form.Item></Col>
        </Row>
        <Form.Item name="design" label="设计（或校核工况）浸润线折点" extra={DESIGN_HINT}>
          <Input.TextArea rows={4} placeholder={'0,184.4\n8,182.6\n16,180.9\n24,178.6'} />
        </Form.Item>
        <Form.Item name="note" label="说明"><Input placeholder="数据来源、是否演示值" /></Form.Item>
      </Form>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
        归属到本断面的测点需要登记「沿断面位置」和「测点高程」，浸润线按 测点高程 + 压力水头 计算测压管水位。
      </Typography.Paragraph>
      <Table
        rowKey="id"
        size="small"
        pagination={false}
        dataSource={safetyStations}
        locale={{ emptyText: '本库没有渗压类测点' }}
        columns={[
          { title: '测点', dataIndex: 'name', width: 140 },
          { title: '指标', dataIndex: 'metric', width: 90, render: (value: string) => enumLabel(value) },
          {
            title: '沿断面位置 (m)',
            width: 150,
            render: (_: unknown, row: Station) => (
              <InputNumber
                style={{ width: '100%' }}
                min={0}
                value={assignments[row.id]?.offset ?? null}
                onChange={(value) => setAssignments((current) => ({
                  ...current,
                  [row.id]: { offset: value ?? null, elevation: current[row.id]?.elevation ?? null },
                }))}
                placeholder="不填则不属于断面"
              />
            ),
          },
          {
            title: '测点高程 (m)',
            width: 150,
            render: (_: unknown, row: Station) => (
              <InputNumber
                style={{ width: '100%' }}
                min={0}
                value={assignments[row.id]?.elevation ?? null}
                onChange={(value) => setAssignments((current) => ({
                  ...current,
                  [row.id]: { offset: current[row.id]?.offset ?? null, elevation: value ?? null },
                }))}
              />
            ),
          },
        ]}
      />
    </Modal>
  );
}

export function SafetyAnalysis({ siteId, stations, canEdit }: { siteId: number | null; stations: Station[]; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const safetyStations = stations.filter((station) => station.metric === 'pore_pressure');
  const [sectionId, setSectionId] = useState<number | null>(null);
  // 只用断面 id 做编辑态：完整断面（含测点归属）从列表接口取，浸润线接口不返回测点清单。
  const [editing, setEditing] = useState<{ open: boolean; sectionId: number | null }>({ open: false, sectionId: null });
  const [correlationStation, setCorrelationStation] = useState<number | null>(null);
  const [correlationDays, setCorrelationDays] = useState(30);

  const sections = useQuery({
    queryKey: ['safety-sections', siteId],
    enabled: Boolean(siteId),
    queryFn: ({ signal }) => api<Section[]>(`/api/safety/sections?site_id=${siteId}`, { signal }),
  });
  const editingSection = editing.sectionId
    ? (sections.data || []).find((item) => item.id === editing.sectionId) ?? null
    : null;
  const phreatic = useQuery({
    queryKey: ['safety-phreatic', siteId, sectionId],
    enabled: Boolean(siteId),
    queryFn: ({ signal }) => api<Phreatic>(`/api/safety/phreatic?site_id=${siteId}${sectionId ? `&section_id=${sectionId}` : ''}`, { signal }),
  });
  const activeStation = correlationStation ?? phreatic.data?.points[0]?.station_id ?? safetyStations[0]?.id ?? null;
  const correlation = useQuery({
    queryKey: ['safety-correlation', siteId, activeStation, correlationDays],
    enabled: Boolean(siteId && activeStation),
    queryFn: ({ signal }) => api<Correlation>(`/api/safety/correlation?site_id=${siteId}&station_id=${activeStation}&days=${correlationDays}`, { signal }),
  });

  const deformation = useQuery({
    queryKey: ['safety-deformation', siteId],
    enabled: Boolean(siteId),
    queryFn: ({ signal }) => api<Deformation>(`/api/safety/deformation?site_id=${siteId}`, { signal }),
  });

  const data = phreatic.data;
  const crest = data?.section.crest_elevation ?? null;
  const designLine = (data?.section.design_phreatic || []).slice().sort((a, b) => a.offset_m - b.offset_m);
  const offsets = [...designLine.map((point) => point.offset_m), ...(data?.points || []).map((point) => point.offset_m)];
  const xMin = offsets.length ? Math.min(...offsets) : 0;
  const xMax = offsets.length ? Math.max(...offsets) : 1;
  const elevations = [
    ...(data?.points || []).map((point) => point.water_elevation),
    ...designLine.map((point) => point.elevation),
    ...(data?.reservoir_level != null ? [data.reservoir_level] : []),
    ...(crest != null ? [crest] : []),
  ];
  const yMin = elevations.length ? Math.min(...elevations) - 1 : 0;
  const yMax = elevations.length ? Math.max(...elevations) + 1 : 1;

  const phreaticOption = {
    animation: false,
    tooltip: {
      trigger: 'axis',
      valueFormatter: (value: unknown) => (typeof value === 'number' ? `${value.toFixed(2)} m` : String(value ?? '—')),
    },
    legend: { data: ['实测浸润线', '设计浸润线'], top: 0, right: 0, itemHeight: 8 },
    grid: { left: 10, right: 20, top: 34, bottom: 32, containLabel: true },
    xAxis: { type: 'value', name: '沿断面位置 m', nameLocation: 'middle', nameGap: 24, min: xMin, max: xMax || 1, axisLabel: { formatter: (value: number) => value.toFixed(0) } },
    yAxis: { type: 'value', name: '高程 m', min: Math.floor(yMin), max: Math.ceil(yMax), splitNumber: 4 },
    series: [
      {
        name: '实测浸润线',
        type: 'line',
        data: (data?.points || []).map((point) => [point.offset_m, point.water_elevation]),
        symbolSize: 9,
        lineStyle: { width: 2, color: '#0f6b87' },
        itemStyle: { color: '#0f6b87' },
        label: { show: true, position: 'top', formatter: (item: { value: [number, number] }) => `${item.value[1].toFixed(2)}` },
        ...(data?.reservoir_level != null
          ? {
              markLine: {
                silent: true,
                symbol: 'none',
                label: { formatter: '库水位', position: 'insideStartTop' },
                lineStyle: { color: '#1684a5', type: 'dotted' },
                data: [{ yAxis: data.reservoir_level }],
              },
            }
          : {}),
      },
      {
        name: '设计浸润线',
        type: 'line',
        data: designLine.map((point) => [point.offset_m, point.elevation]),
        symbol: 'none',
        lineStyle: { width: 2, color: '#d98b1f', type: 'dashed' },
        itemStyle: { color: '#d98b1f' },
      },
      ...(crest != null ? [{
        name: '坝顶',
        type: 'line',
        data: [[xMin, crest], [xMax || 1, crest]],
        symbol: 'none',
        lineStyle: { width: 1, color: '#8c8c8c', type: 'dashed' },
        tooltip: { show: false },
      }] : []),
    ],
  };

  const correlationPoints = correlation.data?.points || [];
  const regression = correlation.data?.slope_kpa_per_m != null && correlation.data?.intercept_kpa != null && correlationPoints.length
    ? [[correlationPoints[0].level, correlation.data.intercept_kpa + correlation.data.slope_kpa_per_m * correlationPoints[0].level],
       [correlationPoints[correlationPoints.length - 1].level, correlation.data.intercept_kpa + correlation.data.slope_kpa_per_m * correlationPoints[correlationPoints.length - 1].level]]
    : [];
  const correlationOption = {
    animation: false,
    tooltip: { trigger: 'item', formatter: (item: { value?: [number, number] }) => item.value ? `库水位 ${item.value[0].toFixed(2)} m<br/>渗压 ${item.value[1].toFixed(2)} kPa` : '' },
    grid: { left: 10, right: 20, top: 24, bottom: 32, containLabel: true },
    xAxis: { type: 'value', name: '库水位 m', nameLocation: 'middle', nameGap: 24, scale: true },
    yAxis: { type: 'value', name: '渗压 kPa', scale: true, splitNumber: 4 },
    series: [
      { type: 'scatter', symbolSize: 6, data: correlationPoints.map((point) => [point.level, point.pressure]), itemStyle: { color: '#0f6b87', opacity: 0.6 } },
      ...(regression.length ? [{ type: 'line', data: regression, symbol: 'none', lineStyle: { color: '#d98b1f', width: 2, type: 'dashed' }, tooltip: { show: false } }] : []),
    ],
  };

  return (
    <>
      <Card
        className="section-row"
        title="浸润线剖面"
        extra={(
          <Space wrap>
            {(data?.sections?.length || 0) > 1 && (
              <Select
                size="small"
                aria-label="选择断面"
                value={data?.section.id}
                onChange={(value) => setSectionId(value)}
                options={(data?.sections || []).map((item) => ({ value: item.id, label: item.name }))}
                style={{ minWidth: 180 }}
              />
            )}
            {canEdit && <Button size="small" icon={<EditOutlined />} onClick={() => setEditing({ open: true, sectionId: data?.section?.id ?? null })}>{data?.section ? '编辑断面' : '配置断面'}</Button>}
            {canEdit && !data?.section && <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => setEditing({ open: true, sectionId: null })}>新建断面</Button>}
          </Space>
        )}
      >
        {phreatic.isError ? <Alert type="error" showIcon message="浸润线加载失败" description={phreatic.error instanceof Error ? phreatic.error.message : '请求失败'} /> : !data ? <Card loading /> : !data.available ? (
          <Empty description={data.reason || '暂不能绘制浸润线'}>
            {canEdit && <Button type="primary" onClick={() => setEditing({ open: true, sectionId: data.section?.id ?? null })}>配置断面与测点</Button>}
          </Empty>
        ) : (
          <>
            <Row gutter={[16, 16]}>
              <Col xs={12} xl={6}><Statistic title="断面" value={data.section.name} valueStyle={{ fontSize: 18 }} /><Typography.Text type="secondary">{data.section.chainage_m != null ? `桩号 ${data.section.chainage_m} m` : '桩号未登记'}{crest != null ? ` · 坝顶 ${crest} m` : ''}</Typography.Text></Col>
              <Col xs={12} xl={6}><Statistic title="库水位" value={data.reservoir_level ?? '—'} precision={2} suffix={data.reservoir_level != null ? 'm' : undefined} /><Typography.Text type="secondary">{data.reservoir_level_ts ? formatBusinessTime(data.reservoir_level_ts) : '无有效水位'}</Typography.Text></Col>
              <Col xs={12} xl={6}><Statistic title="测点多于设计的最大差值" value={Math.max(...data.points.map((point) => point.delta_m ?? 0)).toFixed(2)} suffix="m" valueStyle={{ color: Math.max(...data.points.map((point) => point.delta_m ?? 0)) > 0.5 ? '#b16f12' : undefined }} /></Col>
              <Col xs={12} xl={6}><Statistic title="参与连线测点" value={data.points.length} suffix="个" /><Typography.Text type="secondary">{data.skipped.length ? `${data.skipped.length} 个测点不可用` : '全部可用'}</Typography.Text></Col>
            </Row>
            <div className="chart-shell section-row">
              <ReactECharts option={phreaticOption} style={{ height: 'clamp(260px, 38vh, 340px)', width: '100%' }} notMerge lazyUpdate opts={{ renderer: 'canvas' }} />
            </div>
            <Table<PhreaticPoint>
              rowKey="station_id"
              size="small"
              pagination={false}
              dataSource={data.points}
              columns={[
                { title: '测点', dataIndex: 'name', width: 120 },
                { title: '位置 (m)', dataIndex: 'offset_m', width: 90 },
                { title: '高程 (m)', dataIndex: 'elevation', width: 100, render: (value: number) => value.toFixed(2) },
                { title: '渗压 (kPa)', dataIndex: 'pressure_kpa', width: 110, render: (value: number) => value.toFixed(2) },
                { title: '压力水头 (m)', dataIndex: 'head_m', width: 110, render: (value: number) => value.toFixed(2) },
                { title: '测压管水位 (m)', dataIndex: 'water_elevation', width: 130, render: (value: number) => value.toFixed(2) },
                { title: '设计 (m)', dataIndex: 'design_elevation', width: 100, render: (value: number | null) => value == null ? '—' : value.toFixed(2) },
                { title: '差值 (m)', dataIndex: 'delta_m', width: 100, render: (value: number | null) => value == null ? '—' : <Tag color={Math.abs(value) > 0.5 ? 'warning' : 'default'}>{value > 0 ? '+' : ''}{value.toFixed(2)}</Tag> },
                { title: '观测时间', dataIndex: 'ts', width: 160, render: (value: string) => formatBusinessTime(value) },
              ]}
            />
            {data.skipped.length > 0 && (
              <Alert
                className="section-row"
                type="warning"
                showIcon
                message={`${data.skipped.length} 个断面测点未参与连线`}
                description={<ul style={{ margin: 0, paddingLeft: 18 }}>{data.skipped.map((item) => <li key={item.station_id}>{item.name}：{item.reason}</li>)}</ul>}
              />
            )}
            <Typography.Paragraph type="secondary" className="boundary-note">{data.note}{data.section.note ? ` ${data.section.note}` : ''}</Typography.Paragraph>
          </>
        )}
      </Card>

      <Card
        className="section-row"
        title="渗压—库水位相关图"
        extra={(
          <Space wrap>
            <Select
              size="small"
              aria-label="选择渗压测点"
              value={activeStation ?? undefined}
              onChange={(value) => setCorrelationStation(value)}
              options={safetyStations.map((station) => ({ value: station.id, label: station.name }))}
              placeholder="选择渗压测点"
              style={{ minWidth: 160 }}
            />
            <Segmented size="small" value={correlationDays} onChange={(value) => setCorrelationDays(Number(value))} options={[{ label: '近 30 天', value: 30 }, { label: '近 90 天', value: 90 }]} />
          </Space>
        )}
      >
        {correlation.isError ? <Alert type="error" showIcon message="相关分析加载失败" description={correlation.error instanceof Error ? correlation.error.message : '请求失败'} /> : correlation.isLoading ? <Card loading /> : !correlation.data?.available ? (
          <Empty description={correlation.data?.reason || '暂不能做相关分析'} />
        ) : (
          <>
            <Row gutter={[16, 16]}>
              <Col xs={12} xl={6}><Statistic title="相关系数 r" value={correlation.data.pearson_r ?? '—'} precision={3} /><Typography.Text type="secondary">{Math.abs(correlation.data.pearson_r ?? 0) >= 0.7 ? '强相关' : Math.abs(correlation.data.pearson_r ?? 0) >= 0.4 ? '中等相关' : '弱相关'}（仅描述线性关系）</Typography.Text></Col>
              <Col xs={12} xl={6}><Statistic title="回归斜率" value={correlation.data.slope_kpa_per_m ?? '—'} precision={2} suffix="kPa/m" /></Col>
              <Col xs={12} xl={6}><Statistic title="小时样本" value={correlation.data.samples ?? 0} suffix="个" /><Typography.Text type="secondary">库水位 {formatValue(correlation.data.points[0]?.level ?? null, 2, 'm')} ～ {formatValue(correlation.data.points.at(-1)?.level ?? null, 2, 'm')}</Typography.Text></Col>
              <Col xs={12} xl={6}><Statistic title="对比水位站" value={correlation.data.level_station?.name || '—'} valueStyle={{ fontSize: 16 }} /></Col>
            </Row>
            <div className="chart-shell section-row">
              <ReactECharts option={correlationOption} style={{ height: 'clamp(240px, 34vh, 320px)', width: '100%' }} notMerge lazyUpdate opts={{ renderer: 'canvas' }} />
            </div>
            <Typography.Paragraph type="secondary" className="boundary-note">{correlation.data.note}</Typography.Paragraph>
          </>
        )}
      </Card>

      <Card className="section-row" title="变形监测（GNSS）" extra={<Typography.Text type="secondary">{deformation.data ? `基点 ${deformation.data.base_count} · 监测点 ${deformation.data.monitor_count}` : ''}</Typography.Text>}>
        {deformation.isError ? <Alert type="error" showIcon message="变形监测加载失败" description={deformation.error instanceof Error ? deformation.error.message : '请求失败'} /> : deformation.isLoading ? <Card loading /> : !deformation.data?.available ? (
          <Empty description={deformation.data?.reason || '尚未接入 GNSS 变形监测网'} />
        ) : (
          <>
            <Table<DeformationPoint>
              rowKey="station_id"
              size="small"
              pagination={false}
              dataSource={deformation.data.points}
              columns={[
                { title: '点号', dataIndex: 'code', width: 130 },
                { title: '名称', dataIndex: 'name', ellipsis: true },
                { title: '类型', dataIndex: 'role', width: 90, render: (value: string) => <Tag color={value === 'base' ? 'blue' : 'geekblue'}>{value === 'base' ? '基点' : value === 'monitor' ? '监测点' : '未分类'}</Tag> },
                { title: '所属基点', dataIndex: 'base_code', width: 120, render: (value: string) => value || '—' },
                { title: '东向 mm', dataIndex: 'east_mm', width: 90, render: (value: number | null) => formatValue(value, 2) },
                { title: '北向 mm', dataIndex: 'north_mm', width: 90, render: (value: number | null) => formatValue(value, 2) },
                { title: '垂向 mm', dataIndex: 'up_mm', width: 90, render: (value: number | null) => formatValue(value, 2) },
                { title: '合位移 mm', dataIndex: 'resultant_mm', width: 100, render: (value: number | null) => value == null ? '—' : <b>{formatValue(value, 2)}</b> },
                { title: '阈值 mm', dataIndex: 'threshold_mm', width: 90, render: (value: number | null) => value == null ? '—' : formatValue(value, 1) },
                { title: '状态', dataIndex: 'status', width: 100, render: (value: string) => <Tag color={value === 'exceeded' ? 'red' : value === 'no-data' ? 'default' : value === 'base' ? 'blue' : 'green'}>{value === 'exceeded' ? '超阈值' : value === 'no-data' ? '无数据' : value === 'base' ? '基准' : '正常'}</Tag> },
              ]}
            />
            <Typography.Paragraph type="secondary" className="boundary-note">{deformation.data.note}</Typography.Paragraph>
          </>
        )}
      </Card>

      <SectionEditor
        open={editing.open}
        siteId={siteId}
        section={editingSection}
        safetyStations={safetyStations}
        onClose={() => setEditing({ open: false, sectionId: null })}
        onSaved={() => {
          void queryClient.invalidateQueries({ queryKey: ['safety-sections', siteId] });
          void queryClient.invalidateQueries({ queryKey: ['safety-phreatic', siteId] });
        }}
      />
    </>
  );
}

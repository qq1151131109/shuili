import { Alert, Button, Card, Col, Form, Input, InputNumber, Modal, Row, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import './dambreak.css';

type TargetRow = {
  id: number;
  name: string;
  kind: string;
  distance_km: number | null;
  distance_source: string;
  zone: string;
  ground_elevation: number | null;
  elevation_vs_normal: number | null;
  below_normal_level: boolean;
  below_crest: boolean;
  population: number | null;
  lon: number | null;
  lat: number | null;
  note: string;
};

type Analysis = {
  site_name: string;
  normal_level: number | null;
  crest_elevation: number | null;
  dam_height: number | null;
  total_capacity: number | null;
  target_total: number;
  below_normal_total: number;
  below_crest_total: number;
  population_below_normal: number;
  nearest_km: number | null;
  targets: TargetRow[];
  model: string;
  boundary: string;
  note: string;
};

const KINDS: Record<string, string> = {
  village: '村庄', school: '学校', hospital: '医院', factory: '工厂',
  road: '道路', bridge: '桥梁', farmland: '农田',
};
const ZONES: Record<string, { text: string; color: string }> = {
  near: { text: '1 km 内', color: 'error' },
  mid: { text: '1–3 km', color: 'warning' },
  far: { text: '3 km 外', color: 'default' },
  unknown: { text: '距离未填', color: 'default' },
};

export function DamBreakPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canWrite = user?.role === 'admin' || user?.role === 'manager';
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<TargetRow | null>(null);
  const [form] = Form.useForm();

  const analysis = useQuery({
    queryKey: ['dam-break-analysis', siteId],
    queryFn: () => api<Analysis>(`/api/dam-break/analysis?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });

  const refresh = () => void qc.invalidateQueries({ queryKey: ['dam-break-analysis'] });
  const fail = (error: Error) => message.error(error.message);

  const create = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      api('/api/dam-break/targets', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) }),
    onSuccess: () => { message.success('下游对象已登记'); setOpen(false); form.resetFields(); refresh(); },
    onError: fail,
  });
  const update = useMutation({
    mutationFn: (payload: { id: number; values: Record<string, unknown> }) =>
      api(`/api/dam-break/targets/${payload.id}`, { method: 'PATCH', body: jsonBody(payload.values) }),
    onSuccess: () => { message.success('下游对象已更新'); setOpen(false); setEditing(null); form.resetFields(); refresh(); },
    onError: fail,
  });
  const openCreate = () => { form.resetFields(); setEditing(null); form.setFieldsValue({ kind: 'village' }); setOpen(true); };
  const openEdit = (row: TargetRow) => {
    setEditing(row);
    form.setFieldsValue({
      name: row.name, kind: row.kind, distance_km: row.distance_km,
      ground_elevation: row.ground_elevation, population: row.population,
      lon: row.lon, lat: row.lat, note: row.note,
    });
    setOpen(true);
  };
  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/dam-break/targets/${id}`, { method: 'DELETE' }),
    onSuccess: () => { message.success('已删除'); refresh(); },
    onError: fail,
  });

  const body = analysis.data;
  const rows = body?.targets || [];

  return (
    <div className="page-wrap">
      <PageHeader
        title="溃坝影响分析"
        description="下游影响对象台账，以及地坪高程与正常蓄水位/坝顶的静态判读。平台没有溃坝洪水演进模型，不计算淹没范围、水深与到达时间。"
        extra={<Button type="primary" icon={<PlusOutlined />} onClick={openCreate} disabled={!canWrite}>登记下游对象</Button>}
      />

      {analysis.isError && <Alert type="error" showIcon message="分析结果加载失败" description={analysis.error instanceof Error ? analysis.error.message : '请求失败'} />}

      {body && (
        <Alert
          className="dambreak-boundary"
          type="warning"
          showIcon
          message="边界说明：不是溃坝洪水演进计算结果"
          description={body.boundary}
        />
      )}

      <Row gutter={[12, 12]} className="section-row">
        <Col xs={12} xl={6}><Card size="small"><Statistic title="下游对象" value={body?.target_total ?? 0} /></Card></Col>
        <Col xs={12} xl={6}>
          <Card size="small">
            <Statistic title="低于正常蓄水位" value={body?.below_normal_total ?? 0} valueStyle={{ color: (body?.below_normal_total ?? 0) > 0 ? '#c0392b' : undefined }} />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>正常蓄水位 {body?.normal_level == null ? '未配置' : `${body.normal_level} m`}</Typography.Text>
          </Card>
        </Col>
        <Col xs={12} xl={6}>
          <Card size="small">
            <Statistic title="涉及人口（低于正常蓄水位）" value={body?.population_below_normal ?? 0} />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>按登记对象人口求和</Typography.Text>
          </Card>
        </Col>
        <Col xs={12} xl={6}>
          <Card size="small">
            <Statistic title="最近对象距离" value={body?.nearest_km == null ? '—' : body.nearest_km} suffix={body?.nearest_km == null ? undefined : 'km'} />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>坝顶高程 {body?.crest_elevation == null ? '未配置' : `${body.crest_elevation} m`}</Typography.Text>
          </Card>
        </Col>
      </Row>

      <Card size="small" className="section-row" title={`下游影响对象 ${rows.length} 个`} loading={analysis.isLoading}>
        <Table<TargetRow>
          rowKey="id"
          size="small"
          dataSource={rows}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          scroll={{ x: 1040 }}
          locale={{ emptyText: '还没有登记下游影响对象' }}
          columns={[
            { title: '名称', dataIndex: 'name', width: 170, ellipsis: true },
            { title: '类型', dataIndex: 'kind', width: 88, render: (value: string) => KINDS[value] || value },
            {
              title: '距坝距离', dataIndex: 'distance_km', width: 130,
              render: (value: number | null, row) => (
                <Space direction="vertical" size={0}>
                  <span>{value == null ? '未填' : `${value} km`}</span>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>{row.distance_source}</Typography.Text>
                </Space>
              ),
            },
            { title: '分区', dataIndex: 'zone', width: 96, render: (value: string) => <Tag color={ZONES[value]?.color}>{ZONES[value]?.text || value}</Tag> },
            { title: '地坪高程', dataIndex: 'ground_elevation', width: 100, render: (value: number | null) => (value == null ? '未填' : `${value} m`) },
            {
              title: '与正常蓄水位差', dataIndex: 'elevation_vs_normal', width: 132,
              render: (value: number | null) =>
                value == null ? '—' : (
                  <span style={{ color: value >= 0 ? '#c0392b' : undefined }}>
                    {value >= 0 ? `低 ${value.toFixed(2)} m` : `高 ${Math.abs(value).toFixed(2)} m`}
                  </span>
                ),
            },
            {
              title: '静态判读', width: 176,
              render: (_v, row) => (
                <Space size={4} wrap>
                  {row.below_normal_level ? <Tag color="error">低于正常蓄水位</Tag> : <Tag color="success">高于正常蓄水位</Tag>}
                  {row.below_crest && <Tag color="warning">低于坝顶</Tag>}
                </Space>
              ),
            },
            { title: '人口', dataIndex: 'population', width: 80, align: 'right', render: (value: number | null) => (value == null ? '—' : value) },
            {
              title: '操作', width: 76,
              render: (_v, row) =>
                canWrite ? (
                  <Space size={0}>
                  <Button type="link" size="small" onClick={() => openEdit(row)}>编辑</Button>
                  <Button type="link" size="small" danger onClick={() => Modal.confirm({
                    title: `删除「${row.name}」？`, content: '删除后不再参与下游影响统计。',
                    okText: '删除', cancelText: '取消', okButtonProps: { danger: true },
                    onOk: () => remove.mutate(row.id),
                  })}>删除</Button>
                  </Space>
                ) : (
                  <Typography.Text type="secondary">—</Typography.Text>
                ),
            },
          ]}
        />
        <Typography.Paragraph type="secondary" className="dambreak-note">{body?.note || '判读只做高程与距离比较。'}</Typography.Paragraph>
      </Card>

      <Modal open={open} title={editing ? `编辑下游对象 · ${editing.name}` : '登记下游影响对象'} okText="保存" cancelText="取消"
        confirmLoading={create.isPending || update.isPending}
        onCancel={() => { setOpen(false); setEditing(null); }} onOk={() => form.submit()} destroyOnClose width={620}>
        <Form form={form} layout="vertical" onFinish={(values) => (editing ? update.mutate({ id: editing.id, values }) : create.mutate(values))}>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="name" label="名称" rules={[{ required: true, message: '请填写名称' }]}><Input maxLength={128} placeholder="下游李家村" /></Form.Item></Col>
            <Col span={12}><Form.Item name="kind" label="类型"><Select options={Object.entries(KINDS).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="distance_km" label="距坝距离（km）"><InputNumber min={0} step={0.1} style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={8}><Form.Item name="ground_elevation" label="地坪高程（m）"><InputNumber step={0.1} style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={8}><Form.Item name="population" label="人口"><InputNumber min={0} step={10} style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="lon" label="经度"><InputNumber step={0.0001} style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={12}><Form.Item name="lat" label="纬度"><InputNumber step={0.0001} style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Form.Item name="note" label="备注"><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
          <Typography.Text type="secondary">
            距坝距离优先按登记值；未填时用坝址与对象坐标估算直线距离。地坪高程用于与正常蓄水位比较，请填实测或地形图高程。
          </Typography.Text>
        </Form>
      </Modal>
    </div>
  );
}

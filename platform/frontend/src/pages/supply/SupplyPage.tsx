import { DeleteOutlined, EditOutlined, PlusOutlined, UploadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, DatePicker, Descriptions, Form, Input, InputNumber, Modal, Row, Select, Space, Statistic, Switch, Table, Tabs, Tag, Typography, Upload, message } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs, { type Dayjs } from 'dayjs';
import { useState } from 'react';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { QueryFailureText } from '../../components/QueryState';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { formatBusinessTime, formatValue } from '../../utils/display';

type SupplyPlan = { id: number; plan_year: number; category: string; planned_volume_wan_m3: number; note: string };
type ReleaseRecord = {
  id: number;
  released_at: string;
  purpose: string;
  target: string;
  volume_wan_m3: number;
  duration_hours: number | null;
  gate_opening_pct: number | null;
  measured: boolean;
  measure_method: string;
  evidence_url: string;
  evidence_name: string;
  note: string;
  recorded_by: string;
};
type CategoryRow = { category: string; planned_wan_m3: number; released_wan_m3: number; rate: number | null };
type Ecological = {
  configured: boolean;
  min_flow_m3s: number | null;
  station_id: number | null;
  station_name: string | null;
  latest_flow_m3s: number | null;
  latest_ts: string | null;
  sample_count: number;
  compliant_count: number;
  rate: number | null;
  data_status: string;
  approval_no: string;
  approved_on: string | null;
  file_url: string;
  file_name: string;
  note: string;
  days: number;
};
type Summary = {
  year: number;
  plan_count: number;
  release_count: number;
  planned_total_wan_m3: number;
  released_total_wan_m3: number;
  flood_released_wan_m3: number;
  all_released_wan_m3: number;
  completion_rate: number | null;
  unmeasured_releases: number;
  by_category: CategoryRow[];
  ecological: Ecological;
  note: string;
};

const CATEGORIES: Record<string, string> = { domestic: '生活供水', irrigation: '灌溉', industry: '工业', ecological: '生态', other: '其他' };
const PURPOSES: Record<string, string> = { ...CATEGORIES, flood: '防洪' };
const MEASURE_METHODS: Record<string, string> = { weir: '量水堰', meter: '水表', electric: '以电折水', velocity: '流速仪', estimate: '估算', other: '其他' };
const STATUS_META: Record<string, { text: string; color: string }> = {
  ok: { text: '实测统计', color: 'success' },
  demo: { text: '演示遥测', color: 'warning' },
  no_station: { text: '未接入流量站', color: 'default' },
  no_data: { text: '无有效流量', color: 'default' },
  unset: { text: '未核定', color: 'orange' },
};

export function SupplyPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canManage = user?.role === 'admin' || user?.role === 'manager';
  const canRecord = user?.role !== 'viewer';
  const [year, setYear] = useState(dayjs().year());
  const [tab, setTab] = useState('plans');
  const [planOpen, setPlanOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<SupplyPlan | null>(null);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [ecologicalOpen, setEcologicalOpen] = useState(false);
  const [planForm] = Form.useForm();
  const [releaseForm] = Form.useForm();
  const [ecologicalForm] = Form.useForm();

  const summary = useQuery({ queryKey: ['supply-summary', siteId, year], queryFn: () => api<Summary>(`/api/supply/summary?site_id=${siteId}&year=${year}`), enabled: Boolean(siteId) });
  const plans = useQuery({ queryKey: ['supply-plans', siteId, year], queryFn: () => api<SupplyPlan[]>(`/api/supply/plans?site_id=${siteId}&plan_year=${year}`), enabled: Boolean(siteId) });
  const releases = useQuery({ queryKey: ['supply-releases', siteId, year], queryFn: () => api<ReleaseRecord[]>(`/api/supply/releases?site_id=${siteId}&year=${year}`), enabled: Boolean(siteId) });

  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['supply-summary', siteId, year] }),
      qc.invalidateQueries({ queryKey: ['supply-plans', siteId, year] }),
      qc.invalidateQueries({ queryKey: ['supply-releases', siteId, year] }),
    ]);
  }

  const savePlan = useMutation({
    mutationFn: (values: Record<string, unknown>) => editingPlan
      ? api(`/api/supply/plans/${editingPlan.id}`, { method: 'PATCH', body: jsonBody(values) })
      : api('/api/supply/plans', { method: 'POST', body: jsonBody({ site_id: siteId, plan_year: year, ...values }) }),
    onSuccess: async () => {
      message.success(editingPlan ? '供水计划已更新' : '供水计划已登记');
      setPlanOpen(false);
      planForm.resetFields();
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '保存失败'),
  });

  const deletePlan = useMutation({
    mutationFn: (id: number) => api(`/api/supply/plans/${id}`, { method: 'DELETE' }),
    onSuccess: async () => { message.success('供水计划已删除'); await refresh(); },
    onError: (error) => message.error(error instanceof Error ? error.message : '删除失败'),
  });

  const saveRelease = useMutation({
    mutationFn: (values: Record<string, unknown>) => api('/api/supply/releases', {
      method: 'POST',
      body: jsonBody({
        site_id: siteId,
        ...values,
        // 业务时间按本地时间发送，后端按 Asia/Shanghai 朴素时间落库，避免 UTC 偏移 8 小时。
        released_at: (values.released_at as Dayjs).format('YYYY-MM-DDTHH:mm:ss'),
      }),
    }),
    onSuccess: async () => {
      message.success('放水记录已登记');
      setReleaseOpen(false);
      releaseForm.resetFields();
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '登记失败'),
  });

  const deleteRelease = useMutation({
    mutationFn: (id: number) => api(`/api/supply/releases/${id}`, { method: 'DELETE' }),
    onSuccess: async () => { message.success('放水记录已删除'); await refresh(); },
    onError: (error) => message.error(error instanceof Error ? error.message : '删除失败'),
  });

  async function uploadEvidence(record: ReleaseRecord, file: File) {
    try {
      const body = new FormData();
      body.append('file', file);
      await api(`/api/supply/releases/${record.id}/attachment`, { method: 'POST', body });
      message.success('计量凭证已上传');
      await refresh();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '上传失败');
    }
  }

  async function uploadApproval(file: File) {
    try {
      const body = new FormData();
      body.append('file', file);
      await api(`/api/supply/ecological/attachment?site_id=${siteId}`, { method: 'POST', body });
      message.success('批复文件已上传');
      await refresh();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '上传失败');
    }
  }

  const saveEcological = useMutation({
    mutationFn: (values: Record<string, unknown>) => api(`/api/supply/ecological?site_id=${siteId}`, {
      method: 'PUT',
      body: jsonBody({ ...values, approved_on: values.approved_on ? (values.approved_on as Dayjs).format('YYYY-MM-DD') : null }),
    }),
    onSuccess: async () => {
      message.success('生态流量核定值已保存');
      setEcologicalOpen(false);
      ecologicalForm.resetFields();
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '保存失败'),
  });

  const data = summary.data;
  const ecological = data?.ecological;
  const status = ecological ? STATUS_META[ecological.data_status] || { text: ecological.data_status, color: 'default' } : undefined;
  const planRows = plans.data || [];
  const releaseRows = releases.data || [];
  const progress = data?.completion_rate == null ? null : Math.round(data.completion_rate * 100);

  function openPlan(row?: SupplyPlan) {
    setEditingPlan(row || null);
    planForm.setFieldsValue(row ? { category: row.category, planned_volume_wan_m3: row.planned_volume_wan_m3, note: row.note } : { category: 'irrigation', planned_volume_wan_m3: 0, note: '' });
    setPlanOpen(true);
  }

  function openRelease() {
    releaseForm.resetFields();
    releaseForm.setFieldsValue({ released_at: dayjs(), purpose: 'irrigation', measured: false, measure_method: 'estimate' });
    setReleaseOpen(true);
  }

  function openEcological() {
    ecologicalForm.setFieldsValue({
      min_flow_m3s: ecological?.min_flow_m3s ?? 0,
      approval_no: ecological?.approval_no ?? '',
      approved_on: ecological?.approved_on ? dayjs(ecological.approved_on) : null,
      note: '',
    });
    setEcologicalOpen(true);
  }

  return (
    <div className="page-wrap">
      <PageHeader
        title="兴利调度"
        description="年度供水计划、人工放水台账与生态流量核定；放水量不等同于计量水量，生态流量按出库流量站实测统计"
        extra={<Space wrap>
          <Select value={year} onChange={setYear} style={{ width: 110 }} options={[0, 1, 2].map((offset) => { const value = dayjs().year() - offset; return { value, label: `${value} 年` }; })} />
          {canManage && <Button icon={<PlusOutlined />} onClick={() => openPlan()}>登记计划</Button>}
          {canRecord && <Button type="primary" icon={<PlusOutlined />} onClick={openRelease}>登记放水</Button>}
        </Space>}
      />

      {summary.isError ? <Alert type="error" showIcon message="兴利调度数据加载失败" /> : (
        <>
          <Row gutter={[12, 12]}>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="年度计划" value={formatValue(data?.planned_total_wan_m3, 1, '万m³')} valueStyle={{ fontSize: 22 }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="已登记供水量" value={formatValue(data?.released_total_wan_m3, 1, '万m³')} valueStyle={{ fontSize: 22 }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="计划完成率" value={progress == null ? '暂无计划' : `${progress}%`} valueStyle={{ fontSize: 22, color: progress != null && progress > 100 ? '#d46b08' : undefined }} /><Typography.Text type="secondary">只统计五类供水；弃水 {formatValue(data?.flood_released_wan_m3, 1, '万m³')}</Typography.Text></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title={`生态流量达标率（${ecological?.days ?? 7} 天${ecological?.data_status === 'demo' ? ' · 演示' : ''}）`} value={ecological?.rate == null ? (ecological?.configured ? '暂无数据' : '未核定') : `${Math.round(ecological.rate * 100)}%`} valueStyle={{ fontSize: 22 }} /></Card></Col>
          </Row>

          <Alert className="section-row" type="info" showIcon message={data?.note || '放水记录为人工登记，未标计量的记录不等同于计量水量。'} description={ecological?.note} />

          <Card className="section-row" size="small">
            <QueryFailureText label="供水计划" query={plans} />
            <QueryFailureText label="放水记录" query={releases} />
            <Tabs
              activeKey={tab}
              onChange={setTab}
              items={[
                {
                  key: 'plans',
                  label: `供水计划 ${planRows.length}`,
                  children: (
                    <Table
                      rowKey="id"
                      size="small"
                      loading={plans.isLoading}
                      dataSource={planRows}
                      pagination={false}
                      scroll={{ x: 900 }}
                      columns={[
                        { title: '类别', dataIndex: 'category', width: 110, render: (value) => <Tag color="blue">{CATEGORIES[value] || value}</Tag> },
                        { title: '计划量（万m³）', dataIndex: 'planned_volume_wan_m3', width: 150, render: (value) => formatValue(value, 1) },
                        { title: '已登记放水（万m³）', width: 170, render: (_v, row) => formatValue(data?.by_category.find((item) => item.category === row.category)?.released_wan_m3, 1) },
                        { title: '完成率', width: 100, render: (_v, row) => { const rate = data?.by_category.find((item) => item.category === row.category)?.rate; return rate == null ? '—' : <Tag color={rate > 1 ? 'warning' : rate >= 0.8 ? 'success' : 'default'}>{(rate * 100).toFixed(0)}%</Tag>; } },
                        { title: '说明', dataIndex: 'note', render: (value) => value || '—' },
                        ...(canManage ? [{
                          title: '操作', width: 160, render: (_v: unknown, row: SupplyPlan) => <Space>
                            <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openPlan(row)}>编辑</Button>
                            <Button type="link" size="small" danger icon={<DeleteOutlined />} onClick={() => Modal.confirm({ title: '删除供水计划', content: '删除后不影响已登记的放水记录。', okText: '删除', okButtonProps: { danger: true }, cancelText: '取消', onOk: () => deletePlan.mutate(row.id) })}>删除</Button>
                          </Space>,
                        }] : []),
                      ]}
                      locale={{ emptyText: '尚未登记年度供水计划' }}
                    />
                  ),
                },
                {
                  key: 'releases',
                  label: `放水记录 ${releaseRows.length}`,
                  children: (
                    <>
                      {data?.unmeasured_releases ? <Typography.Paragraph type="warning">有 {data.unmeasured_releases} 条放水记录未标计量，统计中已标注，不能直接作为计量依据。</Typography.Paragraph> : null}
                      <Table
                        rowKey="id"
                        size="small"
                        loading={releases.isLoading}
                        dataSource={releaseRows}
                        pagination={{ pageSize: 10, hideOnSinglePage: true }}
                        scroll={{ x: 1100 }}
                        columns={[
                          { title: '放水时间', dataIndex: 'released_at', width: 160, render: (value) => formatBusinessTime(value) },
                          { title: '用途', dataIndex: 'purpose', width: 100, render: (value) => <Tag>{PURPOSES[value] || value}</Tag> },
                          { title: '对象', dataIndex: 'target', render: (value) => value || '—' },
                          { title: '放水量（万m³）', dataIndex: 'volume_wan_m3', width: 150, render: (value) => formatValue(value, 1) },
                          { title: '时长（h）', dataIndex: 'duration_hours', width: 100, render: (value) => value == null ? '—' : formatValue(value, 1) },
                          { title: '开度（%）', dataIndex: 'gate_opening_pct', width: 100, render: (value) => value == null ? '—' : formatValue(value, 1) },
                          { title: '计量', dataIndex: 'measured', width: 90, render: (value) => <Tag color={value ? 'success' : 'warning'}>{value ? '已计量' : '未计量'}</Tag> },
                          { title: '计量方式', dataIndex: 'measure_method', width: 100, render: (value) => MEASURE_METHODS[value] || value },
                          { title: '登记人', dataIndex: 'recorded_by', width: 100, render: (value) => value || '—' },
                          ...(canManage ? [{
                            title: '操作', width: 90, render: (_v: unknown, row: ReleaseRecord) => <Button type="link" size="small" danger onClick={() => Modal.confirm({ title: '删除放水记录', content: '删除后统计会同步变化。', okText: '删除', okButtonProps: { danger: true }, cancelText: '取消', onOk: () => deleteRelease.mutate(row.id) })}>删除</Button>,
                          }] : []),
                        ]}
                        expandable={{
                          expandedRowRender: (row) => (
                            <Space direction="vertical" size={4}>
                              <Typography.Text type="secondary">{row.note || '未填写备注'}</Typography.Text>
                              <Space wrap>
                                <Typography.Text>计量凭证：{row.evidence_url ? <Typography.Link href={row.evidence_url} target="_blank" rel="noreferrer">{row.evidence_name || '查看'}</Typography.Link> : '未上传'}</Typography.Text>
                                {canRecord && <Upload showUploadList={false} beforeUpload={(file) => { void uploadEvidence(row, file); return false; }}><Button size="small" icon={<UploadOutlined />}>上传凭证</Button></Upload>}
                              </Space>
                            </Space>
                          ),
                        }}
                        locale={{ emptyText: '尚未登记放水记录' }}
                      />
                    </>
                  ),
                },
                {
                  key: 'ecological',
                  label: '生态流量核定',
                  children: ecological ? (
                    <>
                      <Descriptions bordered size="small" column={{ xs: 1, sm: 2, xl: 4 }}>
                        <Descriptions.Item label="核定最小下泄">{ecological.min_flow_m3s == null ? '未登记' : `${formatValue(ecological.min_flow_m3s, 2)} m³/s`}</Descriptions.Item>
                        <Descriptions.Item label="流量测站">{ecological.station_name || '未接入'}</Descriptions.Item>
                        <Descriptions.Item label="最新出库流量">{ecological.latest_flow_m3s == null ? '暂无' : `${formatValue(ecological.latest_flow_m3s, 2)} m³/s`}</Descriptions.Item>
                        <Descriptions.Item label="数据状态"><Tag color={status?.color}>{status?.text || '—'}</Tag></Descriptions.Item>
                        <Descriptions.Item label="批复文号">{ecological.approval_no || '未登记'}</Descriptions.Item>
                        <Descriptions.Item label="批准日期">{ecological.approved_on || '未登记'}</Descriptions.Item>
                        <Descriptions.Item label="批复文件">{ecological.file_url ? <Typography.Link href={ecological.file_url} target="_blank" rel="noreferrer">{ecological.file_name || '查看'}</Typography.Link> : '未上传'}</Descriptions.Item>
                        <Descriptions.Item label={`近 ${ecological.days} 天样本`}>{ecological.sample_count} 条</Descriptions.Item>
                        <Descriptions.Item label="达标样本">{ecological.compliant_count} 条</Descriptions.Item>
                        <Descriptions.Item label="达标率">{ecological.rate == null ? '—' : `${(ecological.rate * 100).toFixed(1)}%`}</Descriptions.Item>
                        <Descriptions.Item label="最新时间">{ecological.latest_ts ? formatBusinessTime(ecological.latest_ts) : '—'}</Descriptions.Item>
                      </Descriptions>
                      <Alert className="section-row" type={ecological.data_status === 'ok' ? 'success' : ecological.data_status === 'demo' ? 'warning' : 'info'} showIcon message={ecological.note} />
                      {canManage && <Space className="section-row"><Button onClick={openEcological}>登记/修改核定值</Button><Upload showUploadList={false} beforeUpload={(file) => { void uploadApproval(file); return false; }}><Button icon={<UploadOutlined />}>上传批复文件</Button></Upload></Space>}
                      <Typography.Paragraph type="secondary" className="boundary-note">
                        达标率按出库流量测站质量正常的观测统计，未用闸门开度或水位—流量曲线推算替代；没有流量站或数据时明确显示无法核定。
                      </Typography.Paragraph>
                    </>
                  ) : <Alert type="info" showIcon message="生态流量状态加载失败，请刷新重试。" />,
                },
              ]}
            />
          </Card>
        </>
      )}

      <Modal title={editingPlan ? '编辑供水计划' : '登记供水计划'} open={planOpen} onCancel={() => setPlanOpen(false)} onOk={() => void planForm.submit()} okText="保存" confirmLoading={savePlan.isPending} destroyOnClose>
        <Form form={planForm} layout="vertical" onFinish={(values) => savePlan.mutate(values)}>
          <Form.Item name="category" label="供水类别" rules={[{ required: true }]}><Select disabled={Boolean(editingPlan)} options={Object.entries(CATEGORIES).map(([value, label]) => ({ value, label }))} /></Form.Item>
          <Form.Item name="planned_volume_wan_m3" label="年度计划量（万m³）" rules={[{ required: true, message: '请填写计划量' }]}><InputNumber style={{ width: '100%' }} min={0} step={1} /></Form.Item>
          <Form.Item name="note" label="说明"><Input.TextArea rows={3} placeholder="计划依据、供水对象或分解口径" /></Form.Item>
        </Form>
      </Modal>

      <Modal title="登记放水记录" open={releaseOpen} onCancel={() => setReleaseOpen(false)} onOk={() => void releaseForm.submit()} okText="保存" confirmLoading={saveRelease.isPending} width={640} destroyOnClose>
        <Form form={releaseForm} layout="vertical" onFinish={(values) => saveRelease.mutate(values)}>
          <Row gutter={12}>
            <Col span={10}><Form.Item name="released_at" label="放水时间" rules={[{ required: true }]}><DatePicker showTime style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={7}><Form.Item name="purpose" label="用途" rules={[{ required: true }]}><Select options={Object.entries(PURPOSES).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
            <Col span={7}><Form.Item name="volume_wan_m3" label="放水量（万m³）" rules={[{ required: true, message: '请填写放水量' }]}><InputNumber style={{ width: '100%' }} min={0} step={1} /></Form.Item></Col>
          </Row>
          <Form.Item name="target" label="供水对象"><Input placeholder="例如：南干渠灌区、青山水厂、下游河道" /></Form.Item>
          <Form.Item name="measure_method" label="计量方式" tooltip="已计量请选择量水堰/水表/以电折水/流速仪；未计量请选择估算"><Select options={Object.entries(MEASURE_METHODS).map(([value, label]) => ({ value, label }))} /></Form.Item>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="duration_hours" label="时长（小时）"><InputNumber style={{ width: '100%' }} min={0} step={1} /></Form.Item></Col>
            <Col span={8}><Form.Item name="gate_opening_pct" label="闸门开度（%）"><InputNumber style={{ width: '100%' }} min={0} max={100} step={0.5} /></Form.Item></Col>
            <Col span={8}><Form.Item name="measured" label="是否计量" valuePropName="checked"><Switch checkedChildren="已计量" unCheckedChildren="未计量" onChange={(checked) => releaseForm.setFieldValue('measure_method', checked ? 'weir' : 'estimate')} /></Form.Item></Col>
          </Row>
          <Form.Item name="note" label="备注"><Input.TextArea rows={3} placeholder="计量方式、渠道或需要说明的情况" /></Form.Item>
        </Form>
      </Modal>

      <Modal title="生态流量核定值" open={ecologicalOpen} onCancel={() => setEcologicalOpen(false)} onOk={() => void ecologicalForm.submit()} okText="保存" confirmLoading={saveEcological.isPending} destroyOnClose>
        <Alert type="info" showIcon className="section-row" message="按批复文件登记最小下泄流量；平台只按出库流量站实测值统计达标率，不代替主管部门核定。" />
        <Form form={ecologicalForm} layout="vertical" onFinish={(values) => saveEcological.mutate(values)}>
          <Form.Item name="min_flow_m3s" label="最小下泄流量（m³/s）" rules={[{ required: true, message: '请填写核定值' }]}><InputNumber style={{ width: '100%' }} min={0} step={0.01} /></Form.Item>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="approval_no" label="批复文号"><Input placeholder="例如：临水〔2026〕12号" /></Form.Item></Col>
            <Col span={12}><Form.Item name="approved_on" label="批准日期"><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Form.Item name="note" label="依据说明"><Input.TextArea rows={3} placeholder="批复文件名称、适用时段或需要说明的边界" /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

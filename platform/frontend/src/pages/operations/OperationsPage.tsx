import { CheckOutlined, DownloadOutlined, PlusOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, DatePicker, Descriptions, Drawer, Form, Input, InputNumber, Modal, Row, Select, Space, Statistic, Switch, Table, Tabs, Tag, Timeline, Typography, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import dayjs from 'dayjs';
import { api, exportCsv, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { QrModal } from '../../components/QrModal';
import { QueryFailureText } from '../../components/QueryState';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, fieldLabel, formatBusinessTime, formatValue } from '../../utils/display';
import type { Asset, AssetEvent } from '../../types/api';

const eventTypes = [
  { value: 'out_stock', label: '出库到测站' },
  { value: 'recycle', label: '回收入库' },
  { value: 'repair', label: '送修' },
  { value: 'scrap', label: '报废' },
  { value: 'in_stock', label: '入库' },
];
const eventLabel = (value: string) => eventTypes.find((item) => item.value === value)?.label || enumLabel(value);
const eventStatusMeta: Record<string, { color: string; label: string }> = {
  pending: { color: 'processing', label: '待审批' },
  approved: { color: 'success', label: '已批准' },
  rejected: { color: 'error', label: '已驳回' },
  cancelled: { color: 'default', label: '已撤销' },
};

const text = (value: unknown) => enumLabel(value);

interface SparePart {
  id: number;
  name: string;
  model: string;
  quantity: number;
  min_quantity: number;
  unit: string;
  location: string;
  status: string;
  note: string;
  updated_at: string;
}

interface ServiceContract {
  id: number;
  provider: string;
  scope: string;
  contact: string;
  phone: string;
  start_date: string | null;
  end_date: string | null;
  response_hours: number;
  status: string;
  note: string;
}

interface DischargeCurve {
  id: number;
  station_id: number;
  name: string;
  h0: number;
  a: number;
  b: number;
  min_level: number | null;
  max_level: number | null;
  calibrated: boolean;
  note: string;
}

type MaintenancePlan = {
  id: number;
  title: string;
  category: string;
  cycle: string;
  standard: string;
  assignee: string;
  next_due_at: string;
  last_generated_at: string | null;
  enabled: boolean;
  note: string;
  overdue_days: number;
  due_now: boolean;
  generated_count: number;
};

const PLAN_CYCLES: Record<string, string> = { daily: '每日', weekly: '每周', monthly: '每月', quarterly: '每季度', yearly: '每年' };

export function OperationsPage() {
  const { siteId, stations } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [assetOpen, setAssetOpen] = useState(false);
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);
  const [checkOpen, setCheckOpen] = useState(false);
  const [partOpen, setPartOpen] = useState(false);
  const [contractOpen, setContractOpen] = useState(false);
  const [curveOpen, setCurveOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<MaintenancePlan | null>(null);
  const [maintenance, setMaintenance] = useState<any>();
  const [assigning, setAssigning] = useState<any>();
  const [runningCheck, setRunningCheck] = useState<any>();
  const [qrAsset, setQrAsset] = useState<any>(null);
  const [editingAsset, setEditingAsset] = useState<Asset | null>(null);
  const [lifecycleAsset, setLifecycleAsset] = useState<Asset | null>(null);
  const [eventRequest, setEventRequest] = useState<{ asset: Asset; type: string } | null>(null);
  const [decision, setDecision] = useState<{ event: AssetEvent; action: 'approve' | 'reject' } | null>(null);
  const [assetForm] = Form.useForm();
  const [eventForm] = Form.useForm();
  const [decisionForm] = Form.useForm();
  const [maintenanceForm] = Form.useForm();
  const [assignForm] = Form.useForm();
  const [runForm] = Form.useForm();
  const [checkForm] = Form.useForm();
  const [partForm] = Form.useForm();
  const [contractForm] = Form.useForm();
  const [curveForm] = Form.useForm();
  const [planForm] = Form.useForm();
  const [editingCheck, setEditingCheck] = useState<any>(null);
  const [editingContract, setEditingContract] = useState<ServiceContract | null>(null);
  const [runHistoryFor, setRunHistoryFor] = useState<any>(null);

  const summary = useQuery({ queryKey: ['operations-summary', siteId], queryFn: () => api<any>(`/api/ops/summary?site_id=${siteId}`), enabled: Boolean(siteId) });
  const assets = useQuery({ queryKey: ['ops-assets', siteId], queryFn: () => api<Asset[]>(`/api/ops/assets?site_id=${siteId}`), enabled: Boolean(siteId) });
  const assetEvents = useQuery({ queryKey: ['ops-asset-events', siteId], queryFn: () => api<AssetEvent[]>(`/api/ops/asset-events?site_id=${siteId}&limit=200`), enabled: Boolean(siteId) });
  const orders = useQuery({ queryKey: ['ops-maintenance', siteId], queryFn: () => api<any[]>(`/api/ops/maintenance?site_id=${siteId}`), enabled: Boolean(siteId) });
  const checks = useQuery({ queryKey: ['ops-checks', siteId], queryFn: () => api<any[]>(`/api/ops/platform-checks?site_id=${siteId}`), enabled: Boolean(siteId) });
  const parts = useQuery({ queryKey: ['ops-parts', siteId], queryFn: () => api<SparePart[]>(`/api/ops/spare-parts?site_id=${siteId}`), enabled: Boolean(siteId) });
  const contracts = useQuery({ queryKey: ['ops-contracts', siteId], queryFn: () => api<ServiceContract[]>(`/api/ops/contracts?site_id=${siteId}`), enabled: Boolean(siteId) });
  const curves = useQuery({ queryKey: ['ops-curves', siteId], queryFn: () => api<DischargeCurve[]>(`/api/ops/curves?site_id=${siteId}`), enabled: Boolean(siteId) });
  const discharge = useQuery({ queryKey: ['ops-discharge', siteId], queryFn: () => api<any>(`/api/ops/discharge?site_id=${siteId}`), enabled: Boolean(siteId) });
  const gate = useQuery({ queryKey: ['ops-gate', siteId], queryFn: () => api<any>(`/api/ops/gate?site_id=${siteId}`), enabled: Boolean(siteId) });
  const checkRuns = useQuery({ queryKey: ['ops-check-runs', siteId], queryFn: () => api<any[]>(`/api/ops/platform-check-runs?site_id=${siteId}&limit=100`), enabled: Boolean(siteId) });
  const plans = useQuery({ queryKey: ['ops-maintenance-plans', siteId], queryFn: () => api<MaintenancePlan[]>(`/api/ops/maintenance-plans?site_id=${siteId}`), enabled: Boolean(siteId) });
  const canEdit = user?.role === 'admin' || user?.role === 'manager';
  const canRequest = canEdit || user?.role === 'inspector';

  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['operations-summary', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-assets', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-asset-events', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-maintenance', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-checks', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-parts', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-contracts', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-curves', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-discharge', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-maintenance-plans', siteId] }),
    ]);
  }

  function openPlanForm(row?: MaintenancePlan) {
    setEditingPlan(row || null);
    if (row) {
      planForm.setFieldsValue({
        title: row.title,
        category: row.category,
        cycle: row.cycle,
        assignee: row.assignee,
        standard: row.standard,
        next_due_at: row.next_due_at ? dayjs(row.next_due_at) : null,
        enabled: row.enabled,
        note: row.note,
      });
    } else {
      planForm.resetFields();
    }
    setPlanOpen(true);
  }

  async function savePlan(values: any) {
    try {
      const body = {
        ...values,
        next_due_at: values.next_due_at ? (values.next_due_at as dayjs.Dayjs).toISOString() : null,
      };
      if (editingPlan) {
        await api(`/api/ops/maintenance-plans/${editingPlan.id}`, { method: 'PATCH', body: jsonBody(body) });
        message.success('周期养护计划已更新');
      } else {
        await api('/api/ops/maintenance-plans', { method: 'POST', body: jsonBody({ site_id: siteId, ...body }) });
        message.success('周期养护计划已登记');
      }
      setPlanOpen(false);
      setEditingPlan(null);
      planForm.resetFields();
      await qc.invalidateQueries({ queryKey: ['ops-maintenance-plans', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    }
  }

  async function runPlan(row: MaintenancePlan) {
    try {
      const result = await api<{ created: number }>(`/api/ops/maintenance-plans/${row.id}/run`, { method: 'POST' });
      message.success(result.created ? `已生成 ${result.created} 张养护工单` : '该周期工单已存在，未重复生成');
      await refresh();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '生成失败');
    }
  }

  async function togglePlan(row: MaintenancePlan) {
    try {
      await api(`/api/ops/maintenance-plans/${row.id}`, { method: 'PATCH', body: jsonBody({ enabled: !row.enabled }) });
      message.success(row.enabled ? '计划已停用' : '计划已启用');
      await qc.invalidateQueries({ queryKey: ['ops-maintenance-plans', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '更新失败');
    }
  }

  function openAsset(row?: Asset) {
    setEditingAsset(row || null);
    assetForm.resetFields();
    assetForm.setFieldsValue(row || { category: 'civil', status: 'normal' });
    setAssetOpen(true);
  }
  async function saveAsset(values: any) {
    try {
      if (editingAsset) {
        await api(`/api/ops/assets/${editingAsset.id}`, { method: 'PATCH', body: jsonBody(values) });
        message.success('资产已更新');
      } else {
        await api('/api/ops/assets', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) });
        message.success('资产已登记');
      }
      setAssetOpen(false);
      setEditingAsset(null);
      assetForm.resetFields();
      await refresh();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    }
  }
  async function requestEvent(values: { note?: string }) {
    if (!eventRequest) return;
    try {
      await api('/api/ops/asset-events', { method: 'POST', body: jsonBody({ site_id: siteId, asset_id: eventRequest.asset.id, event_type: eventRequest.type, note: values.note || '' }) });
      message.success('流转申请已提交，等待审批');
      setEventRequest(null);
      eventForm.resetFields();
      await refresh();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '提交失败');
    }
  }
  async function decideEvent(values: { note?: string }) {
    if (!decision) return;
    try {
      await api(`/api/ops/asset-events/${decision.event.id}/${decision.action}`, { method: 'POST', body: jsonBody({ note: values.note || '' }) });
      message.success(decision.action === 'approve' ? '申请已批准，资产状态已更新' : '申请已驳回');
      setDecision(null);
      decisionForm.resetFields();
      await refresh();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '审批失败');
    }
  }
  async function cancelEvent(event: AssetEvent) {
    try {
      await api(`/api/ops/asset-events/${event.id}/cancel`, { method: 'POST' });
      message.success('申请已撤销');
      await refresh();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '撤销失败');
    }
  }
  async function createOrder(values: any) { try { await api('/api/ops/maintenance', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) }); message.success('工单已创建'); setMaintenanceOpen(false); maintenanceForm.resetFields(); await refresh(); } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); } }
  function openCheck(row?: any) {
    setEditingCheck(row || null);
    checkForm.resetFields();
    checkForm.setFieldsValue(row ? { ...row, checklist: (row.checklist || []).join('\n') } : { frequency: 'weekly' });
    setCheckOpen(true);
  }
  async function saveCheck(values: any) {
    try {
      const payload = { ...values, checklist: values.checklist ? String(values.checklist).split('\n').map((item: string) => item.trim()).filter(Boolean) : [] };
      if (editingCheck) {
        await api(`/api/ops/platform-checks/${editingCheck.id}`, { method: 'PATCH', body: jsonBody(payload) });
      } else {
        await api('/api/ops/platform-checks', { method: 'POST', body: jsonBody({ ...payload, site_id: siteId }) });
      }
      message.success(editingCheck ? '巡检计划已更新' : '巡检计划已创建');
      setCheckOpen(false);
      setEditingCheck(null);
      checkForm.resetFields();
      await refresh();
    } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); }
  }
  async function createPart(values: any) { try { await api('/api/ops/spare-parts', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) }); message.success('备件已登记'); setPartOpen(false); partForm.resetFields(); await refresh(); } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); } }
  function openContract(row?: ServiceContract) {
    setEditingContract(row || null);
    contractForm.resetFields();
    contractForm.setFieldsValue(row || { response_hours: 24 });
    setContractOpen(true);
  }
  async function saveContract(values: any) {
    try {
      if (editingContract) {
        await api(`/api/ops/contracts/${editingContract.id}`, { method: 'PATCH', body: jsonBody(values) });
      } else {
        await api('/api/ops/contracts', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) });
      }
      message.success(editingContract ? '服务合同已更新' : '服务合同已登记');
      setContractOpen(false);
      setEditingContract(null);
      contractForm.resetFields();
      await refresh();
    } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); }
  }
  async function createCurve(values: any) { try { await api('/api/ops/curves', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) }); message.success('放水曲线已登记'); setCurveOpen(false); curveForm.resetFields(); await refresh(); } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); } }
  async function action(path: string, body?: unknown) { try { await api(path, { method: 'POST', ...(body ? { body: jsonBody(body) } : {}) }); message.success('操作已完成'); await refresh(); } catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); } }

  async function reassignOrder(values: any) {
    if (!assigning) return;
    try {
      await api(`/api/ops/maintenance/${assigning.id}`, {
        method: 'PATCH',
        body: jsonBody({
          assignee: values.assignee || '',
          description: values.description || '',
          planned_at: values.planned_at ? values.planned_at.format('YYYY-MM-DDTHH:mm:ss') : null,
        }),
      });
      message.success('工单已改派');
      setAssigning(undefined);
      await refresh();
    } catch (e) { message.error(e instanceof Error ? e.message : '改派失败'); }
  }

  async function runPlatformCheck(values: any) {
    if (!runningCheck) return;
    try {
      await api(`/api/ops/platform-checks/${runningCheck.id}/run`, {
        method: 'POST',
        body: jsonBody({ result: values.result, findings: values.findings || '', duration_minutes: values.duration_minutes || 0 }),
      });
      message.success('巡检结果已登记');
      setRunningCheck(undefined);
      await refresh();
    } catch (e) { message.error(e instanceof Error ? e.message : '登记失败'); }
  }

  const data = summary.data || {};
  const kpis = ['assets', 'maintenance', 'appraisals', 'spare_parts', 'contracts', 'platform_checks'];
  const pendingEvents = (assetEvents.data || []).filter((event) => event.status === 'pending');
  const lifecycleCurrent = lifecycleAsset ? assets.data?.find((item) => item.id === lifecycleAsset.id) || lifecycleAsset : null;
  const lifeEvents = lifecycleCurrent ? (assetEvents.data || []).filter((event) => event.asset_id === lifecycleCurrent.id) : [];

  return (
    <div className="page-wrap">
      <PageHeader
        title="管护运维"
        description="工程资产全生命周期、维护工单、备件合同、平台巡检与放水曲线"
        extra={canEdit && <Space wrap><Button icon={<PlusOutlined />} onClick={() => openAsset()}>登记资产</Button><Button onClick={() => setMaintenanceOpen(true)}>创建工单</Button><Button onClick={() => setCheckOpen(true)}>新建平台巡检</Button></Space>}
      />
      {summary.isError ? <Alert type="error" message="运维数据加载失败" showIcon /> : <>
        <Card className="health-card">
          <Row align="middle" gutter={24}>
            <Col><ProgressValue value={data.health_score} /></Col>
            <Col flex="auto"><Typography.Title level={3}>运维健康分</Typography.Title><Typography.Text type="secondary">状态：{text(data.health_level)} · 待处理事项 {data.issues?.length || 0} 项</Typography.Text><ul>{(data.issues || []).slice(0, 4).map((item: string) => <li key={item}>{item}</li>)}</ul></Col>
          </Row>
        </Card>
        <Row gutter={[16, 16]} className="section-row">{kpis.map((key) => <Col xs={12} xl={4} key={key}><Card><Statistic title={fieldLabel(key)} value={data[key]?.total ?? data[key]?.pending ?? 0} /></Card></Col>)}</Row>
        <Tabs
          className="section-row"
          items={[
            {
              key: 'assets',
              label: '资产与工单',
              children: <Space direction="vertical" size={16} style={{ width: '100%' }}>
                {canEdit && pendingEvents.length > 0 && (
                  <Card title={`待审批设备流转 ${pendingEvents.length} 项`} extra={<Tag color="processing">审批后自动变更资产状态</Tag>}>
                    <Table<AssetEvent>
                      rowKey="id"
                      size="small"
                      pagination={false}
                      dataSource={pendingEvents}
                      columns={[
                        { title: '资产', render: (_value, row) => `${row.asset_code} · ${row.asset_name}` },
                        { title: '申请', dataIndex: 'event_type', width: 110, render: eventLabel },
                        { title: '状态变化', width: 150, render: (_value, row) => `${text(row.from_status)} → ${text(row.to_status)}` },
                        { title: '申请人', dataIndex: 'applicant', width: 100 },
                        { title: '申请时间', dataIndex: 'applied_at', width: 150, render: (value: string) => formatBusinessTime(value) },
                        { title: '操作', width: 150, render: (_value, row) => <Space><Button size="small" type="primary" onClick={() => setDecision({ event: row, action: 'approve' })}>批准</Button><Button size="small" danger onClick={() => setDecision({ event: row, action: 'reject' })}>驳回</Button></Space> },
                      ]}
                    />
                  </Card>
                )}
                <Card title={`工程资产 ${assets.data?.length || 0} 项`} loading={assets.isLoading} extra={<Button icon={<DownloadOutlined />} onClick={() => exportCsv('工程资产.csv', ['编码', '名称', '类别', '状态', '责任人', '位置', '月通信费', '物联网卡'], (assets.data || []).map((row) => [row.code, row.name, text(row.category), text(row.status), row.responsible, row.location, row.monthly_fee ?? '', row.sim_number || '']))}>导出 CSV</Button>}>
                  <Table<Asset> rowKey="id" dataSource={assets.data || []} scroll={{ x: 860 }} expandable={{ expandedRowRender: (row) => (
                    <Descriptions column={3} size="small">
                      <Descriptions.Item label="位置">{row.location || '—'}</Descriptions.Item>
                      <Descriptions.Item label="月通信费">{row.monthly_fee ? `¥${row.monthly_fee}/月` : '—'}</Descriptions.Item>
                      <Descriptions.Item label="物联网卡">{row.sim_number || '—'}</Descriptions.Item>
                      <Descriptions.Item label="资料" span={3}>
                        {row.doc_url ? <a href={row.doc_url} target="_blank" rel="noreferrer">{row.doc_name || '设备资料'}</a> : row.manual_url ? <a href={row.manual_url} target="_blank" rel="noreferrer">说明书</a> : '—'}
                      </Descriptions.Item>
                    </Descriptions>
                  ) }} columns={[
                    { title: '编码', dataIndex: 'code', width: 110 },
                    { title: '名称', dataIndex: 'name', width: 150 },
                    { title: '类别', dataIndex: 'category', width: 90, render: text },
                    { title: '状态', dataIndex: 'status', width: 90, render: (value: string) => <Tag color={value === 'retired' ? 'default' : value === 'in_stock' ? 'blue' : value === 'maintenance' ? 'warning' : 'success'}>{text(value)}</Tag> },
                    { title: '责任人', dataIndex: 'responsible', width: 90, render: (value: string) => value || '—' },
                    { title: '二维码', width: 80, render: (_value, row) => <Button type="link" onClick={() => setQrAsset(row)}>二维码</Button> },
                    { title: '生命周期', width: 100, render: (_value, row) => <Button type="link" onClick={() => setLifecycleAsset(row)}>流转记录</Button> },
                    ...(canEdit ? [{ title: '操作', width: 150, fixed: 'right' as const, render: (_value: unknown, row: Asset) => <Space><Button type="link" onClick={() => openAsset(row)}>编辑</Button><Button type="link" onClick={() => Modal.confirm({ title: `登记检查 · ${row.name}`, content: '只记录本次检查时间；设备故障状态需在“编辑”里按实际情况修改，不会自动恢复正常。', okText: '已现场检查', cancelText: '取消', onOk: () => action(`/api/ops/assets/${row.id}/check`) })}>检查</Button></Space> }] : []),
                  ]} />
                </Card>
                <Row gutter={[16, 16]}>
                  <Col xs={24} xxl={14}>
                    <Card title={`维护工单 ${orders.data?.length || 0} 条`} loading={orders.isLoading} extra={<Button icon={<DownloadOutlined />} onClick={() => exportCsv('维护工单.csv', ['工单', '类别', '负责人', '状态', '计划时间', '完成时间'], (orders.data || []).map((row) => [row.title, text(row.category), row.assignee, text(row.status), formatBusinessTime(row.planned_at), formatBusinessTime(row.completed_at)]))}>导出 CSV</Button>}>
                      <Table rowKey="id" dataSource={orders.data || []} columns={[
                        { title: '工单', dataIndex: 'title' }, { title: '类别', dataIndex: 'category', width: 88, render: text }, { title: '负责人', dataIndex: 'assignee', width: 118, render: (v) => v || '—' }, { title: '状态', dataIndex: 'status', width: 88, render: text },
                        ...(canEdit ? [{ title: '操作', width: 218, render: (_: unknown, row: any) => ['done', 'cancelled'].includes(row.status) ? <Typography.Text type="secondary">已结束</Typography.Text> : <Space size={4} wrap>{['pending', 'overdue'].includes(row.status) && <Button size="small" icon={<PlayCircleOutlined />} onClick={() => void action(`/api/ops/maintenance/${row.id}/start`)}>开始</Button>}{row.status === 'in_progress' && <Button size="small" icon={<CheckOutlined />} onClick={() => { setMaintenance(row); setMaintenanceOpen(true); }}>验收</Button>}<Button size="small" onClick={() => { setAssigning(row); assignForm.setFieldsValue({ assignee: row.assignee || '', description: row.description || '', planned_at: row.planned_at ? dayjs(row.planned_at) : null }); }}>改派</Button>{row.status !== 'done' && <Button size="small" danger onClick={() => Modal.confirm({ title: '取消工单', content: `确定取消「${row.title}」吗？取消后不能恢复。`, okText: '取消工单', okButtonProps: { danger: true }, cancelText: '返回', onOk: () => action(`/api/ops/maintenance/${row.id}/cancel`) })}>取消</Button>}</Space> }] : []),
                      ]} />
                    </Card>
                  </Col>
                  <Col xs={24} xxl={10}>
                    <Card title={`平台巡检计划 ${checks.data?.length || 0} 项`} loading={checks.isLoading}>
                      <QueryFailureText label="平台巡检计划" query={checks} />
                      <Table rowKey="id" pagination={{ pageSize: 5 }} dataSource={checks.data || []} columns={[
                        { title: '计划', dataIndex: 'name' }, { title: '频率', dataIndex: 'frequency', width: 64, render: text }, { title: '负责人', dataIndex: 'assignee', width: 108, render: (v) => v || '—' }, { title: '状态', dataIndex: 'status', width: 76, render: text },
                        { title: '操作', width: 196, render: (_: unknown, row: any) => (
                          <Space size={0} wrap={false}>
                            {canEdit && <Button type="link" size="small" onClick={() => openCheck(row)}>编辑</Button>}
                            {canEdit && <Button type="link" size="small" onClick={() => { setRunningCheck(row); runForm.setFieldsValue({ result: undefined, findings: '', duration_minutes: undefined }); }}>执行</Button>}
                            <Button type="link" size="small" onClick={() => setRunHistoryFor(row)}>历史</Button>
                          </Space>
                        ) },
                      ]} />
                    </Card>
                  </Col>
                </Row>
              </Space>,
            },
            {
              key: 'spares',
              label: '备件与合同',
              children: <Space direction="vertical" size={16} style={{ width: '100%' }}>
                <Card title={`备件库存 ${parts.data?.length || 0} 项`} loading={parts.isLoading} extra={canEdit && <Button icon={<PlusOutlined />} onClick={() => setPartOpen(true)}>登记备件</Button>}>
                  <Table<SparePart> rowKey="id" dataSource={parts.data || []} scroll={{ x: 900 }} columns={[
                    { title: '名称', dataIndex: 'name' }, { title: '型号', dataIndex: 'model', render: (v) => v || '—' },
                    { title: '库存', dataIndex: 'quantity', render: (v, row) => `${v} ${row.unit}` }, { title: '最低库存', dataIndex: 'min_quantity' },
                    { title: '位置', dataIndex: 'location', render: (v) => v || '—' },
                    { title: '状态', dataIndex: 'status', render: (v) => <Tag color={v === 'low' ? 'error' : 'success'}>{v === 'low' ? '低于最低库存' : '正常'}</Tag> },
                    ...(canEdit ? [{ title: '操作', render: (_: unknown, row: SparePart) => <Button type="link" onClick={() => { const value = window.prompt(`调整「${row.name}」库存数量`, String(row.quantity)); if (value === null) return; const quantity = Number(value); if (!Number.isFinite(quantity) || quantity < 0) { message.error('请输入有效数量'); return; } void api(`/api/ops/spare-parts/${row.id}`, { method: 'PATCH', body: jsonBody({ quantity }) }).then(() => { message.success('库存已调整'); void refresh(); }).catch((error) => message.error(error instanceof Error ? error.message : '调整失败')); }}>调整库存</Button> }] : []),
                  ]} />
                </Card>
                <Card title={`服务合同 ${contracts.data?.length || 0} 项`} loading={contracts.isLoading} extra={canEdit && <Button icon={<PlusOutlined />} onClick={() => openContract()}>登记合同</Button>}>
                  <Table<ServiceContract> rowKey="id" dataSource={contracts.data || []} scroll={{ x: 1000 }} columns={[
                    { title: '服务商', dataIndex: 'provider' }, { title: '范围', dataIndex: 'scope', render: (v) => v || '—' },
                    { title: '联系人', dataIndex: 'contact', render: (v) => v || '—' }, { title: '电话', dataIndex: 'phone', render: (v) => v || '—' },
                    { title: '响应时限', dataIndex: 'response_hours', render: (v) => `${v} 小时` },
                    { title: '到期', dataIndex: 'end_date', render: (v) => v || '—' },
                    { title: '状态', dataIndex: 'status', render: (v) => <Tag color={v === 'expired' ? 'error' : v === 'expiring' ? 'warning' : 'success'}>{v === 'expired' ? '已到期' : v === 'expiring' ? '临期' : '有效'}</Tag> },
                    ...(canEdit ? [{ title: '操作', width: 76, render: (_: unknown, row: ServiceContract) => <Button type="link" size="small" onClick={() => openContract(row)}>编辑</Button> }] : []),
                  ]} />
                </Card>
              </Space>,
            },
            {
              key: 'curves',
              label: '放水曲线',
              children: <Space direction="vertical" size={16} style={{ width: '100%' }}>
                <Row gutter={[16, 16]}>
                  <Col xs={24} md={12}><Card title="当前推算流量">{discharge.data?.configured ? <><Statistic value={formatValue(discharge.data.flow, 2, 'm³/s')} /><Typography.Text type="secondary">{discharge.data.warning || '曲线已率定'}</Typography.Text></> : <Alert type="warning" showIcon message={discharge.data?.warning || '未配置放水曲线'} />}</Card></Col>
                  <Col xs={24} md={12}><Card title="闸门开度">{gate.data?.configured ? <><Statistic value={formatValue(gate.data.value, 1, gate.data.unit)} /><Typography.Text type="secondary">{formatBusinessTime(gate.data.ts)}</Typography.Text></> : <Alert type="info" showIcon message={gate.data?.warning || '未接入闸门开度测点'} />}</Card></Col>
                </Row>
                <Card title={`水位-流量曲线 ${curves.data?.length || 0} 条`} loading={curves.isLoading} extra={canEdit && <Button icon={<PlusOutlined />} onClick={() => setCurveOpen(true)}>登记曲线</Button>}>
                  <Table<DischargeCurve> rowKey="id" dataSource={curves.data || []} pagination={false} columns={[
                    { title: '名称', dataIndex: 'name' }, { title: '公式', render: (_v, row) => `Q = ${row.a} × (H - ${row.h0})^${row.b}` },
                    { title: '适用范围', render: (_v, row) => `${row.min_level ?? '—'} ~ ${row.max_level ?? '—'} m` },
                    { title: '率定', dataIndex: 'calibrated', render: (v: boolean) => <Tag color={v ? 'success' : 'warning'}>{v ? '已率定' : '未率定'}</Tag> },
                    { title: '说明', dataIndex: 'note', render: (v) => v || '—' },
                  ]} />
                  <Alert className="boundary-note" type="warning" showIcon message="未率定曲线只能用于演示或趋势参考，不得用于水资源计量或调度决策。" />
                </Card>
              </Space>,
            },
            {
              key: 'plans',
              label: `周期养护 ${plans.data?.length || 0}`,
              children: (
                <Card
                  title="周期养护计划"
                  loading={plans.isLoading}
                  extra={canEdit && <Button icon={<PlusOutlined />} onClick={() => openPlanForm()}>新增计划</Button>}
                >
                  <Alert
                    className="section-row"
                    type="info"
                    showIcon
                    message="到期自动生成养护工单"
                    description="割草、清淤、闸门年度保养、汛前试运行等按规程重复的工作登记为计划；到期由后台生成待办工单，仍需现场响应、完成与验收。同一计划同一周期只生成一张工单。"
                  />
                  <Table<MaintenancePlan>
                    rowKey="id"
                    size="small"
                    dataSource={plans.data || []}
                    pagination={false}
                    scroll={{ x: 980 }}
                    locale={{ emptyText: '尚未登记周期养护计划' }}
                    columns={[
                      { title: '计划', dataIndex: 'title', ellipsis: true },
                      { title: '类别', dataIndex: 'category', width: 90, render: (value: string) => text(value) },
                      { title: '周期', dataIndex: 'cycle', width: 80, render: (value: string) => PLAN_CYCLES[value] || value },
                      { title: '责任人', dataIndex: 'assignee', width: 100, render: (value: string) => value || '—' },
                      {
                        title: '下次到期',
                        dataIndex: 'next_due_at',
                        width: 168,
                        render: (value: string, row) => (
                          <Space size={4} wrap>
                            <span>{formatBusinessTime(value)}</span>
                            {row.due_now && <Tag color="error">已到期{row.overdue_days ? ` ${row.overdue_days} 天` : ''}</Tag>}
                          </Space>
                        ),
                      },
                      { title: '已生成工单', dataIndex: 'generated_count', width: 100 },
                      { title: '启用', dataIndex: 'enabled', width: 70, render: (value: boolean) => <Tag color={value ? 'success' : 'default'}>{value ? '启用' : '停用'}</Tag> },
                      ...(canEdit
                        ? [{
                            title: '操作',
                            width: 170,
                            render: (_v: unknown, row: MaintenancePlan) => (
                              <Space size={2}>
                                <Button type="link" size="small" onClick={() => void runPlan(row)}>立即生成</Button>
                                <Button type="link" size="small" onClick={() => openPlanForm(row)}>编辑</Button>
                                <Button type="link" size="small" onClick={() => void togglePlan(row)}>{row.enabled ? '停用' : '启用'}</Button>
                              </Space>
                            ),
                          }]
                        : []),
                    ]}
                    expandable={{
                      expandedRowRender: (row) => (
                        <Space direction="vertical" size={2}>
                          <Typography.Text type="secondary">作业标准 / 时限：{row.standard || '未填写'}</Typography.Text>
                          <Typography.Text type="secondary">{row.last_generated_at ? `上次生成 ${formatBusinessTime(row.last_generated_at)}` : '尚未生成过工单'}{row.note ? ` · ${row.note}` : ''}</Typography.Text>
                        </Space>
                      ),
                    }}
                  />
                </Card>
              ),
            },
          ]}
        />
      </>}

      <QrModal open={Boolean(qrAsset)} title={`资产二维码 · ${qrAsset?.name || ''}`} value={`asset:${qrAsset?.code || ''}`} description="扫码可读取资产编码，用于现场巡检和盘点。" onClose={() => setQrAsset(null)} />
      <Modal title={editingAsset ? `编辑资产 · ${editingAsset.name}` : '登记资产'} open={assetOpen} onCancel={() => { setAssetOpen(false); setEditingAsset(null); }} onOk={() => void assetForm.submit()} okText="保存" width={720} destroyOnClose>
        <Form form={assetForm} layout="vertical" onFinish={saveAsset}>
          <Row gutter={12}><Col span={12}><Form.Item name="code" label="资产编码" rules={[{ required: true }]}><Input disabled={Boolean(editingAsset)} /></Form.Item></Col><Col span={12}><Form.Item name="name" label="资产名称" rules={[{ required: true }]}><Input /></Form.Item></Col></Row>
          <Row gutter={12}><Col span={8}><Form.Item name="category" label="类别" initialValue="civil"><Select options={['civil', 'communication', 'gate', 'lightning', 'power', 'termite', 'video'].map((value) => ({ value, label: text(value) }))} /></Form.Item></Col><Col span={8}><Form.Item name="status" label="状态"><Select options={['normal', 'fault', 'maintenance', 'in_stock', 'out_stock', 'retired'].map((value) => ({ value, label: text(value) }))} /></Form.Item></Col><Col span={8}><Form.Item name="responsible" label="责任人"><Input /></Form.Item></Col></Row>
          <Row gutter={12}><Col span={12}><Form.Item name="location" label="安装位置"><Input /></Form.Item></Col><Col span={12}><Form.Item name="phone" label="联系电话"><Input /></Form.Item></Col></Row>
          <Row gutter={12}><Col span={12}><Form.Item name="model" label="型号"><Input /></Form.Item></Col><Col span={12}><Form.Item name="manufacturer" label="厂商"><Input /></Form.Item></Col></Row>
          <Row gutter={12}><Col span={8}><Form.Item name="install_date" label="安装日期"><Input type="date" /></Form.Item></Col><Col span={8}><Form.Item name="monthly_fee" label="月通信费（元）"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col><Col span={8}><Form.Item name="fee_expires_on" label="通信费到期"><Input type="date" /></Form.Item></Col></Row>
          <Row gutter={12}><Col span={12}><Form.Item name="sim_number" label="物联网卡号"><Input /></Form.Item></Col><Col span={12}><Form.Item name="doc_name" label="资料名称"><Input placeholder="设备说明书/合格证" /></Form.Item></Col></Row>
          <Row gutter={12}><Col span={12}><Form.Item name="doc_url" label="设备资料链接"><Input placeholder="/uploads/… 或 https://…" /></Form.Item></Col><Col span={12}><Form.Item name="manual_url" label="说明书链接"><Input placeholder="/uploads/… 或 https://…" /></Form.Item></Col></Row>
          <Form.Item name="notes" label="备注"><Input.TextArea rows={2} /></Form.Item>
        </Form>
      </Modal>

      <Drawer
        title={`设备生命周期 · ${lifecycleCurrent?.name || ''}`}
        open={Boolean(lifecycleCurrent)}
        onClose={() => setLifecycleAsset(null)}
        width={640}
      >
        {lifecycleCurrent && (
          <>
            <Descriptions column={2} size="small" bordered>
              <Descriptions.Item label="资产编码">{lifecycleCurrent.code}</Descriptions.Item>
              <Descriptions.Item label="当前状态"><Tag>{text(lifecycleCurrent.status)}</Tag></Descriptions.Item>
              <Descriptions.Item label="月通信费">{lifecycleCurrent.monthly_fee ? `¥${lifecycleCurrent.monthly_fee}` : '未登记'}</Descriptions.Item>
              <Descriptions.Item label="通信费到期">{lifecycleCurrent.fee_expires_on || '未登记'}</Descriptions.Item>
              <Descriptions.Item label="物联网卡号" span={2}>{lifecycleCurrent.sim_number || '未登记'}</Descriptions.Item>
            </Descriptions>
            <Typography.Title level={5}>发起流转申请</Typography.Title>
            {canRequest ? (
              <Space wrap>
                {eventTypes.map((item) => (
                  <Button key={item.value} onClick={() => { setEventRequest({ asset: lifecycleCurrent, type: item.value }); eventForm.resetFields(); }}>{item.label}</Button>
                ))}
              </Space>
            ) : <Typography.Text type="secondary">当前账号无权发起流转申请。</Typography.Text>}
            <Typography.Title level={5} style={{ marginTop: 20 }}>流转记录</Typography.Title>
            <Timeline
              items={lifeEvents.map((event) => ({
                color: eventStatusMeta[event.status]?.color === 'success' ? 'green' : event.status === 'pending' ? 'blue' : event.status === 'rejected' ? 'red' : 'gray',
                children: (
                  <Space direction="vertical" size={2}>
                    <Space><Tag color={eventStatusMeta[event.status]?.color}>{eventStatusMeta[event.status]?.label || event.status}</Tag><b>{eventLabel(event.event_type)}</b></Space>
                    <Typography.Text type="secondary">{text(event.from_status)} → {text(event.to_status)} · 申请人 {event.applicant} · {formatBusinessTime(event.applied_at)}</Typography.Text>
                    {event.note && <Typography.Text>申请说明：{event.note}</Typography.Text>}
                    {event.approver && <Typography.Text type="secondary">审批人 {event.approver}{event.approval_note ? ` · ${event.approval_note}` : ''}</Typography.Text>}
                    {event.status === 'pending' && (canEdit || event.applicant === user?.username) && <Space>{canEdit && <><Button size="small" type="primary" onClick={() => setDecision({ event, action: 'approve' })}>批准</Button><Button size="small" danger onClick={() => setDecision({ event, action: 'reject' })}>驳回</Button></>}<Button size="small" onClick={() => void cancelEvent(event)}>撤销申请</Button></Space>}
                  </Space>
                ),
              }))}
            />
            {!lifeEvents.length && <Typography.Text type="secondary">暂无流转记录</Typography.Text>}
          </>
        )}
      </Drawer>

      <Modal title={`${eventLabel(eventRequest?.type || '')} · ${eventRequest?.asset.name || ''}`} open={Boolean(eventRequest)} onCancel={() => setEventRequest(null)} onOk={() => void eventForm.submit()} okText="提交审批">
        <Alert type="info" showIcon message="提交后进入待审批状态，审批通过才会变更资产状态；同一资产不能同时存在两条待审批申请。" />
        <Form form={eventForm} layout="vertical" onFinish={requestEvent} style={{ marginTop: 16 }}>
          <Form.Item name="note" label="申请说明"><Input.TextArea rows={3} placeholder="出库到哪个测站、送修原因、报废依据等" /></Form.Item>
        </Form>
      </Modal>

      <Modal title={decision?.action === 'approve' ? `批准 · ${eventLabel(decision?.event.event_type || '')}` : `驳回 · ${eventLabel(decision?.event.event_type || '')}`} open={Boolean(decision)} onCancel={() => setDecision(null)} onOk={() => void decisionForm.submit()} okText={decision?.action === 'approve' ? '确认批准' : '确认驳回'}>
        <Form form={decisionForm} layout="vertical" onFinish={decideEvent}>
          <Alert type={decision?.action === 'approve' ? 'warning' : 'info'} showIcon message={decision?.action === 'approve' ? '批准后将立即把资产状态更新为目标状态。' : '驳回不会变更资产状态。'} />
          <Form.Item name="note" label="审批意见"><Input.TextArea rows={3} placeholder="可选" /></Form.Item>
        </Form>
      </Modal>
      <Modal title={maintenance ? '工单验收' : '创建维护工单'} open={maintenanceOpen} onCancel={() => { setMaintenanceOpen(false); setMaintenance(undefined); }} onOk={() => void (maintenance ? action(`/api/ops/maintenance/${maintenance.id}/complete`, maintenanceForm.getFieldsValue()).then(() => { setMaintenanceOpen(false); setMaintenance(undefined); }) : maintenanceForm.submit())} okText={maintenance ? '完成验收' : '保存'}>
        <Form form={maintenanceForm} layout="vertical" onFinish={createOrder}>{maintenance ? <><Form.Item name="score" label="验收评分"><InputNumber min={0} max={100} /></Form.Item><Form.Item name="acceptance_note" label="验收说明"><Input.TextArea /></Form.Item></> : <><Form.Item name="title" label="工单标题" rules={[{ required: true }]}><Input /></Form.Item><Form.Item name="category" label="类别" initialValue="repair"><Select options={[{ value: 'repair', label: '维修' }, { value: 'inspection', label: '检查' }]} /></Form.Item><Form.Item name="assignee" label="负责人"><Input /></Form.Item><Form.Item name="description" label="问题描述"><Input.TextArea /></Form.Item></>}</Form>
      </Modal>
      <Modal title={editingCheck ? `编辑巡检计划 · ${editingCheck.name}` : '新建平台巡检计划'} open={checkOpen} onCancel={() => { setCheckOpen(false); setEditingCheck(null); }} onOk={() => void checkForm.submit()} okText="保存">
        <Form form={checkForm} layout="vertical" onFinish={saveCheck}><Form.Item name="name" label="计划名称" rules={[{ required: true }]}><Input /></Form.Item><Form.Item name="frequency" label="频率" initialValue="weekly"><Select options={['daily', 'weekly', 'monthly'].map((v) => ({ value: v, label: text(v) }))} /></Form.Item><Form.Item name="assignee" label="负责人"><Input /></Form.Item><Form.Item name="status" label="状态" initialValue="active"><Select options={[{ value: 'active', label: '启用' }, { value: 'inactive', label: '停用' }]} /></Form.Item><Form.Item name="checklist" label="检查项"><Input.TextArea rows={4} placeholder="每行一项" /></Form.Item></Form>
      </Modal>
      <Modal title={`巡检历史 · ${runHistoryFor?.name || ''}`} open={Boolean(runHistoryFor)} footer={null} onCancel={() => setRunHistoryFor(null)} width={760}>
        <QueryFailureText label="巡检历史" query={checkRuns} />
        <Table rowKey="id" size="small" loading={checkRuns.isLoading} pagination={{ pageSize: 8 }} dataSource={(checkRuns.data || []).filter((row: any) => !runHistoryFor || row.plan_id === runHistoryFor.id)} columns={[
          { title: '执行时间', dataIndex: 'run_at', render: (v: string) => formatBusinessTime(v) },
          { title: '结果', dataIndex: 'result', width: 96, render: (v: string) => <Tag color={v === 'ok' ? 'success' : v === 'issue' ? 'warning' : 'error'}>{v === 'ok' ? '正常' : v === 'issue' ? '发现问题' : v}</Tag> },
          { title: '发现', dataIndex: 'findings', render: (v: string) => v || '—' },
          { title: '耗时', dataIndex: 'duration_minutes', width: 90, render: (v: number) => `${v} 分钟` },
          { title: '执行人', dataIndex: 'created_by', width: 110, render: (v: string) => v || '—' },
        ]} locale={{ emptyText: '还没有执行记录' }} />
      </Modal>
      <Modal title="登记备件" open={partOpen} onCancel={() => setPartOpen(false)} onOk={() => void partForm.submit()} okText="保存">
        <Form form={partForm} layout="vertical" onFinish={createPart} initialValues={{ unit: '件', quantity: 0, min_quantity: 0 }}>
          <Form.Item name="name" label="备件名称" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="model" label="型号"><Input /></Form.Item>
          <Row gutter={12}><Col span={8}><Form.Item name="quantity" label="库存"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col><Col span={8}><Form.Item name="min_quantity" label="最低库存"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col><Col span={8}><Form.Item name="unit" label="单位"><Input /></Form.Item></Col></Row>
          <Form.Item name="location" label="存放位置"><Input /></Form.Item>
        </Form>
      </Modal>
      <Modal title={editingContract ? `编辑服务合同 · ${editingContract.provider}` : '登记服务合同'} open={contractOpen} onCancel={() => { setContractOpen(false); setEditingContract(null); }} onOk={() => void contractForm.submit()} okText="保存">
        <Form form={contractForm} layout="vertical" onFinish={saveContract} initialValues={{ response_hours: 24 }}>
          <Form.Item name="provider" label="服务商" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="scope" label="服务范围"><Input.TextArea rows={2} /></Form.Item>
          <Row gutter={12}><Col span={12}><Form.Item name="contact" label="联系人"><Input /></Form.Item></Col><Col span={12}><Form.Item name="phone" label="电话"><Input /></Form.Item></Col></Row>
          <Row gutter={12}><Col span={8}><Form.Item name="start_date" label="开始"><Input type="date" /></Form.Item></Col><Col span={8}><Form.Item name="end_date" label="到期"><Input type="date" /></Form.Item></Col><Col span={8}><Form.Item name="response_hours" label="响应时限（h）"><InputNumber min={1} style={{ width: '100%' }} /></Form.Item></Col></Row>
          <Form.Item name="note" label="备注"><Input.TextArea rows={2} /></Form.Item>
        </Form>
      </Modal>
      <Modal title={`巡检结果 · ${runningCheck?.name || ''}`} open={Boolean(runningCheck)} onCancel={() => setRunningCheck(undefined)} onOk={() => void runForm.submit()} okText="保存结果">
        <Form form={runForm} layout="vertical" onFinish={runPlatformCheck}>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="result" label="结果" rules={[{ required: true }]}><Select options={[{ value: 'ok', label: '正常' }, { value: 'issue', label: '发现问题' }]} /></Form.Item></Col>
            <Col span={12}><Form.Item name="duration_minutes" label="耗时（分钟）"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Form.Item name="findings" label="检查情况" rules={[{ required: true, message: '请填写实际检查情况' }]}><Input.TextArea rows={3} placeholder="检查了哪些项、结果如何、发现问题及处理" /></Form.Item>
        </Form>
      </Modal>
      <Modal title={`改派工单 · ${assigning?.title || ''}`} open={Boolean(assigning)} onCancel={() => setAssigning(undefined)} onOk={() => void assignForm.submit()} okText="保存">
        <Form form={assignForm} layout="vertical" onFinish={reassignOrder}>
          <Form.Item name="assignee" label="负责人"><Input placeholder="姓名 / 班组" /></Form.Item>
          <Form.Item name="planned_at" label="计划时间"><DatePicker showTime style={{ width: '100%' }} /></Form.Item>
          <Form.Item name="description" label="问题描述"><Input.TextArea rows={3} /></Form.Item>
        </Form>
      </Modal>
      <Modal title="登记放水曲线" open={curveOpen} onCancel={() => setCurveOpen(false)} onOk={() => void curveForm.submit()} okText="保存">
        <Form form={curveForm} layout="vertical" onFinish={createCurve} initialValues={{ h0: 0, a: 1, b: 1.5, calibrated: false }}>
          <Form.Item name="name" label="曲线名称" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="station_id" label="水位测站" rules={[{ required: true }]}><Select options={stations.filter((station) => station.metric === 'water_level').map((station) => ({ value: station.id, label: `${station.name}（${station.code}）` }))} /></Form.Item>
          <Row gutter={12}><Col span={8}><Form.Item name="h0" label="起算水位 h0"><InputNumber step={0.01} style={{ width: '100%' }} /></Form.Item></Col><Col span={8}><Form.Item name="a" label="系数 a"><InputNumber step={0.01} style={{ width: '100%' }} /></Form.Item></Col><Col span={8}><Form.Item name="b" label="指数 b"><InputNumber step={0.01} style={{ width: '100%' }} /></Form.Item></Col></Row>
          <Row gutter={12}><Col span={12}><Form.Item name="min_level" label="适用下限"><InputNumber step={0.01} style={{ width: '100%' }} /></Form.Item></Col><Col span={12}><Form.Item name="max_level" label="适用上限"><InputNumber step={0.01} style={{ width: '100%' }} /></Form.Item></Col></Row>
          <Form.Item name="calibrated" label="已率定" valuePropName="checked"><Switch /></Form.Item>
          <Form.Item name="note" label="率定说明"><Input.TextArea rows={2} /></Form.Item>
        </Form>
      </Modal>
      <Modal title={editingPlan ? '编辑周期养护计划' : '新增周期养护计划'} open={planOpen} onCancel={() => { setPlanOpen(false); setEditingPlan(null); }} onOk={() => void planForm.submit()} okText="保存" width={680} destroyOnClose>
        <Form form={planForm} layout="vertical" onFinish={savePlan} initialValues={{ category: 'mow', cycle: 'quarterly', enabled: true, next_due_at: dayjs() }}>
          <Form.Item name="title" label="计划名称" rules={[{ required: true, message: '请填写计划名称' }]}><Input placeholder="例如：坝坡割草、溢洪道清淤、闸门年度保养、汛前试运行" maxLength={128} /></Form.Item>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="category" label="类别"><Select options={['repair', 'clean', 'mow', 'duty', 'termite', 'inspection', 'other'].map((value) => ({ value, label: text(value) }))} /></Form.Item></Col>
            <Col span={8}><Form.Item name="cycle" label="周期"><Select options={Object.entries(PLAN_CYCLES).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
            <Col span={8}><Form.Item name="assignee" label="责任人"><Input placeholder="养护队 / 值班员" maxLength={64} /></Form.Item></Col>
          </Row>
          <Form.Item name="standard" label="作业标准 / 时限"><Input.TextArea rows={3} maxLength={2000} placeholder="例如：草高控制在 20 cm 以下，每季度至少 1 次；排水沟淤泥 3 天内清理" /></Form.Item>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="next_due_at" label="首次到期时间" rules={[{ required: true, message: '请选择首次到期时间' }]}><DatePicker showTime style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={12}><Form.Item name="enabled" label="启用" valuePropName="checked"><Switch checkedChildren="启用" unCheckedChildren="停用" /></Form.Item></Col>
          </Row>
          <Form.Item name="note" label="备注"><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

function ProgressValue({ value }: { value?: number }) {
  return <div style={{ width: 96, height: 96, borderRadius: '50%', display: 'grid', placeItems: 'center', background: `conic-gradient(#1684a5 ${(value || 0) * 1}%, #e6eef2 0)` }}><div style={{ width: 78, height: 78, borderRadius: '50%', background: '#fff', display: 'grid', placeItems: 'center', fontWeight: 700 }}>{value ?? '—'}</div></div>;
}

import { CheckOutlined, DownloadOutlined, PlusOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Form, Input, InputNumber, Modal, Row, Select, Space, Statistic, Switch, Table, Tabs, Tag, Typography, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, exportCsv, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { QrModal } from '../../components/QrModal';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime, formatValue } from '../../utils/display';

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
  const [maintenance, setMaintenance] = useState<any>();
  const [qrAsset, setQrAsset] = useState<any>(null);
  const [assetForm] = Form.useForm();
  const [maintenanceForm] = Form.useForm();
  const [checkForm] = Form.useForm();
  const [partForm] = Form.useForm();
  const [contractForm] = Form.useForm();
  const [curveForm] = Form.useForm();

  const summary = useQuery({ queryKey: ['operations-summary', siteId], queryFn: () => api<any>(`/api/ops/summary?site_id=${siteId}`), enabled: Boolean(siteId) });
  const assets = useQuery({ queryKey: ['ops-assets', siteId], queryFn: () => api<any[]>(`/api/ops/assets?site_id=${siteId}`), enabled: Boolean(siteId) });
  const orders = useQuery({ queryKey: ['ops-maintenance', siteId], queryFn: () => api<any[]>(`/api/ops/maintenance?site_id=${siteId}`), enabled: Boolean(siteId) });
  const checks = useQuery({ queryKey: ['ops-checks', siteId], queryFn: () => api<any[]>(`/api/ops/platform-checks?site_id=${siteId}`), enabled: Boolean(siteId) });
  const parts = useQuery({ queryKey: ['ops-parts', siteId], queryFn: () => api<SparePart[]>(`/api/ops/spare-parts?site_id=${siteId}`), enabled: Boolean(siteId) });
  const contracts = useQuery({ queryKey: ['ops-contracts', siteId], queryFn: () => api<ServiceContract[]>(`/api/ops/contracts?site_id=${siteId}`), enabled: Boolean(siteId) });
  const curves = useQuery({ queryKey: ['ops-curves', siteId], queryFn: () => api<DischargeCurve[]>(`/api/ops/curves?site_id=${siteId}`), enabled: Boolean(siteId) });
  const discharge = useQuery({ queryKey: ['ops-discharge', siteId], queryFn: () => api<any>(`/api/ops/discharge?site_id=${siteId}`), enabled: Boolean(siteId) });
  const gate = useQuery({ queryKey: ['ops-gate', siteId], queryFn: () => api<any>(`/api/ops/gate?site_id=${siteId}`), enabled: Boolean(siteId) });
  const canEdit = user?.role === 'admin' || user?.role === 'manager';

  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['operations-summary', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-assets', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-maintenance', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-checks', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-parts', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-contracts', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-curves', siteId] }),
      qc.invalidateQueries({ queryKey: ['ops-discharge', siteId] }),
    ]);
  }

  async function createAsset(values: any) { try { await api('/api/ops/assets', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) }); message.success('资产已登记'); setAssetOpen(false); assetForm.resetFields(); await refresh(); } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); } }
  async function createOrder(values: any) { try { await api('/api/ops/maintenance', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) }); message.success('工单已创建'); setMaintenanceOpen(false); maintenanceForm.resetFields(); await refresh(); } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); } }
  async function createCheck(values: any) { try { await api('/api/ops/platform-checks', { method: 'POST', body: jsonBody({ ...values, site_id: siteId, checklist: values.checklist ? values.checklist.split('\n').filter(Boolean) : [] }) }); message.success('巡检计划已创建'); setCheckOpen(false); checkForm.resetFields(); await refresh(); } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); } }
  async function createPart(values: any) { try { await api('/api/ops/spare-parts', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) }); message.success('备件已登记'); setPartOpen(false); partForm.resetFields(); await refresh(); } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); } }
  async function createContract(values: any) { try { await api('/api/ops/contracts', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) }); message.success('服务合同已登记'); setContractOpen(false); contractForm.resetFields(); await refresh(); } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); } }
  async function createCurve(values: any) { try { await api('/api/ops/curves', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) }); message.success('放水曲线已登记'); setCurveOpen(false); curveForm.resetFields(); await refresh(); } catch (e) { message.error(e instanceof Error ? e.message : '保存失败'); } }
  async function action(path: string, body?: unknown) { try { await api(path, { method: 'POST', ...(body ? { body: jsonBody(body) } : {}) }); message.success('操作已完成'); await refresh(); } catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); } }

  const data = summary.data || {};
  const kpis = ['assets', 'maintenance', 'appraisals', 'spare_parts', 'contracts', 'platform_checks'];

  return (
    <div className="page-wrap">
      <PageHeader
        title="管护运维"
        description="工程资产、维护工单、备件合同、平台巡检与放水曲线"
        extra={canEdit && <Space wrap><Button icon={<PlusOutlined />} onClick={() => setAssetOpen(true)}>登记资产</Button><Button onClick={() => setMaintenanceOpen(true)}>创建工单</Button><Button onClick={() => setCheckOpen(true)}>新建平台巡检</Button></Space>}
      />
      {summary.isError ? <Alert type="error" message="运维数据加载失败" showIcon /> : <>
        <Card className="health-card">
          <Row align="middle" gutter={24}>
            <Col><ProgressValue value={data.health_score} /></Col>
            <Col flex="auto"><Typography.Title level={3}>运维健康分</Typography.Title><Typography.Text type="secondary">状态：{text(data.health_level)} · 待处理事项 {data.issues?.length || 0} 项</Typography.Text><ul>{(data.issues || []).slice(0, 4).map((item: string) => <li key={item}>{item}</li>)}</ul></Col>
          </Row>
        </Card>
        <Row gutter={[16, 16]} className="section-row">{kpis.map((key) => <Col xs={12} xl={4} key={key}><Card><Statistic title={text(key)} value={data[key]?.total ?? data[key]?.pending ?? 0} /></Card></Col>)}</Row>
        <Tabs
          className="section-row"
          items={[
            {
              key: 'assets',
              label: '资产与工单',
              children: <Space direction="vertical" size={16} style={{ width: '100%' }}>
                <Card title={`工程资产 ${assets.data?.length || 0} 项`} loading={assets.isLoading} extra={<Button icon={<DownloadOutlined />} onClick={() => exportCsv('工程资产.csv', ['编码', '名称', '类别', '状态', '责任人', '位置'], (assets.data || []).map((row) => [row.code, row.name, text(row.category), text(row.status), row.responsible, row.location]))}>导出 CSV</Button>}>
                  <Table rowKey="id" dataSource={assets.data || []} scroll={{ x: 900 }} columns={[
                    { title: '编码', dataIndex: 'code' }, { title: '名称', dataIndex: 'name' }, { title: '类别', dataIndex: 'category', render: text }, { title: '状态', dataIndex: 'status', render: text }, { title: '责任人', dataIndex: 'responsible', render: (v) => v || '—' },
                    { title: '二维码', width: 90, render: (_: unknown, row: any) => <Button type="link" onClick={() => setQrAsset(row)}>二维码</Button> },
                    ...(canEdit ? [{ title: '操作', render: (_: unknown, row: any) => <Button type="link" onClick={() => void action(`/api/ops/assets/${row.id}/check`)}>完成检查</Button> }] : []),
                  ]} />
                </Card>
                <Row gutter={[16, 16]}>
                  <Col xs={24} xl={14}>
                    <Card title={`维护工单 ${orders.data?.length || 0} 条`} loading={orders.isLoading} extra={<Button icon={<DownloadOutlined />} onClick={() => exportCsv('维护工单.csv', ['工单', '类别', '负责人', '状态', '计划时间', '完成时间'], (orders.data || []).map((row) => [row.title, text(row.category), row.assignee, text(row.status), formatBusinessTime(row.planned_at), formatBusinessTime(row.completed_at)]))}>导出 CSV</Button>}>
                      <Table rowKey="id" dataSource={orders.data || []} columns={[
                        { title: '工单', dataIndex: 'title' }, { title: '类别', dataIndex: 'category', render: text }, { title: '负责人', dataIndex: 'assignee', render: (v) => v || '—' }, { title: '状态', dataIndex: 'status', render: text },
                        ...(canEdit ? [{ title: '操作', render: (_: unknown, row: any) => row.status === 'pending' ? <Button icon={<PlayCircleOutlined />} onClick={() => void action(`/api/ops/maintenance/${row.id}/start`)}>开始</Button> : row.status === 'in_progress' ? <Button icon={<CheckOutlined />} onClick={() => { setMaintenance(row); setMaintenanceOpen(true); }}>验收</Button> : null }] : []),
                      ]} />
                    </Card>
                  </Col>
                  <Col xs={24} xl={10}>
                    <Card title={`平台巡检计划 ${checks.data?.length || 0} 项`} loading={checks.isLoading}>
                      <Table rowKey="id" pagination={{ pageSize: 5 }} dataSource={checks.data || []} columns={[
                        { title: '计划', dataIndex: 'name' }, { title: '频率', dataIndex: 'frequency', render: text }, { title: '负责人', dataIndex: 'assignee', render: (v) => v || '—' }, { title: '状态', dataIndex: 'status', render: text },
                        ...(canEdit ? [{ title: '操作', render: (_: unknown, row: any) => <Button type="link" onClick={() => void action(`/api/ops/platform-checks/${row.id}/run`, { result: 'ok', findings: '', duration_minutes: 0 })}>执行</Button> }] : []),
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
                <Card title={`服务合同 ${contracts.data?.length || 0} 项`} loading={contracts.isLoading} extra={canEdit && <Button icon={<PlusOutlined />} onClick={() => setContractOpen(true)}>登记合同</Button>}>
                  <Table<ServiceContract> rowKey="id" dataSource={contracts.data || []} scroll={{ x: 1000 }} columns={[
                    { title: '服务商', dataIndex: 'provider' }, { title: '范围', dataIndex: 'scope', render: (v) => v || '—' },
                    { title: '联系人', dataIndex: 'contact', render: (v) => v || '—' }, { title: '电话', dataIndex: 'phone', render: (v) => v || '—' },
                    { title: '响应时限', dataIndex: 'response_hours', render: (v) => `${v} 小时` },
                    { title: '到期', dataIndex: 'end_date', render: (v) => v || '—' },
                    { title: '状态', dataIndex: 'status', render: (v) => <Tag color={v === 'expired' ? 'error' : v === 'expiring' ? 'warning' : 'success'}>{v === 'expired' ? '已到期' : v === 'expiring' ? '临期' : '有效'}</Tag> },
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
          ]}
        />
      </>}

      <QrModal open={Boolean(qrAsset)} title={`资产二维码 · ${qrAsset?.name || ''}`} value={`asset:${qrAsset?.code || ''}`} description="扫码可读取资产编码；现场巡检和盘点时使用。二维码由平台本地生成，不依赖外部服务。" onClose={() => setQrAsset(null)} />
      <Modal title="登记资产" open={assetOpen} onCancel={() => setAssetOpen(false)} onOk={() => void assetForm.submit()} okText="保存">
        <Form form={assetForm} layout="vertical" onFinish={createAsset}>
          <Row gutter={12}><Col span={12}><Form.Item name="code" label="资产编码" rules={[{ required: true }]}><Input /></Form.Item></Col><Col span={12}><Form.Item name="name" label="资产名称" rules={[{ required: true }]}><Input /></Form.Item></Col></Row>
          <Form.Item name="category" label="类别" initialValue="civil"><Select options={['civil', 'communication', 'gate', 'lightning', 'power', 'termite', 'video'].map((value) => ({ value, label: text(value) }))} /></Form.Item>
          <Form.Item name="location" label="位置"><Input /></Form.Item>
          <Form.Item name="responsible" label="责任人"><Input /></Form.Item>
        </Form>
      </Modal>
      <Modal title={maintenance ? '工单验收' : '创建维护工单'} open={maintenanceOpen} onCancel={() => { setMaintenanceOpen(false); setMaintenance(undefined); }} onOk={() => void (maintenance ? action(`/api/ops/maintenance/${maintenance.id}/complete`, maintenanceForm.getFieldsValue()).then(() => { setMaintenanceOpen(false); setMaintenance(undefined); }) : maintenanceForm.submit())} okText={maintenance ? '完成验收' : '保存'}>
        <Form form={maintenanceForm} layout="vertical" onFinish={createOrder}>{maintenance ? <><Form.Item name="score" label="验收评分"><InputNumber min={0} max={100} /></Form.Item><Form.Item name="acceptance_note" label="验收说明"><Input.TextArea /></Form.Item></> : <><Form.Item name="title" label="工单标题" rules={[{ required: true }]}><Input /></Form.Item><Form.Item name="category" label="类别" initialValue="repair"><Select options={[{ value: 'repair', label: '维修' }, { value: 'inspection', label: '检查' }]} /></Form.Item><Form.Item name="assignee" label="负责人"><Input /></Form.Item><Form.Item name="description" label="问题描述"><Input.TextArea /></Form.Item></>}</Form>
      </Modal>
      <Modal title="新建平台巡检计划" open={checkOpen} onCancel={() => setCheckOpen(false)} onOk={() => void checkForm.submit()} okText="保存">
        <Form form={checkForm} layout="vertical" onFinish={createCheck}><Form.Item name="name" label="计划名称" rules={[{ required: true }]}><Input /></Form.Item><Form.Item name="frequency" label="频率" initialValue="weekly"><Select options={['daily', 'weekly', 'monthly'].map((v) => ({ value: v, label: text(v) }))} /></Form.Item><Form.Item name="assignee" label="负责人"><Input /></Form.Item><Form.Item name="checklist" label="检查项"><Input.TextArea placeholder="每行一项" /></Form.Item></Form>
      </Modal>
      <Modal title="登记备件" open={partOpen} onCancel={() => setPartOpen(false)} onOk={() => void partForm.submit()} okText="保存">
        <Form form={partForm} layout="vertical" onFinish={createPart} initialValues={{ unit: '件', quantity: 0, min_quantity: 0 }}>
          <Form.Item name="name" label="备件名称" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="model" label="型号"><Input /></Form.Item>
          <Row gutter={12}><Col span={8}><Form.Item name="quantity" label="库存"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col><Col span={8}><Form.Item name="min_quantity" label="最低库存"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col><Col span={8}><Form.Item name="unit" label="单位"><Input /></Form.Item></Col></Row>
          <Form.Item name="location" label="存放位置"><Input /></Form.Item>
        </Form>
      </Modal>
      <Modal title="登记服务合同" open={contractOpen} onCancel={() => setContractOpen(false)} onOk={() => void contractForm.submit()} okText="保存">
        <Form form={contractForm} layout="vertical" onFinish={createContract} initialValues={{ response_hours: 24 }}>
          <Form.Item name="provider" label="服务商" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="scope" label="服务范围"><Input.TextArea rows={2} /></Form.Item>
          <Row gutter={12}><Col span={12}><Form.Item name="contact" label="联系人"><Input /></Form.Item></Col><Col span={12}><Form.Item name="phone" label="电话"><Input /></Form.Item></Col></Row>
          <Row gutter={12}><Col span={8}><Form.Item name="start_date" label="开始"><Input type="date" /></Form.Item></Col><Col span={8}><Form.Item name="end_date" label="到期"><Input type="date" /></Form.Item></Col><Col span={8}><Form.Item name="response_hours" label="响应时限（h）"><InputNumber min={1} style={{ width: '100%' }} /></Form.Item></Col></Row>
          <Form.Item name="note" label="备注"><Input.TextArea rows={2} /></Form.Item>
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
    </div>
  );
}

function ProgressValue({ value }: { value?: number }) {
  return <div style={{ width: 96, height: 96, borderRadius: '50%', display: 'grid', placeItems: 'center', background: `conic-gradient(#1684a5 ${(value || 0) * 1}%, #e6eef2 0)` }}><div style={{ width: 78, height: 78, borderRadius: '50%', background: '#fff', display: 'grid', placeItems: 'center', fontWeight: 700 }}>{value ?? '—'}</div></div>;
}

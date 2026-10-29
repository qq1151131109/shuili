import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, DatePicker, Form, Input, InputNumber, Modal, Row, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { QueryFailureText } from '../../components/QueryState';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, fieldLabel, formatSummaryValue } from '../../utils/display';

const categoryLabels: Record<string, string> = { dam: '大坝', dike: '堤防', spillway: '溢洪道', outlet: '泄洪设施', power: '供电', communication: '通信', fire: '消防', termite: '白蚁防治', other: '其他' };
const statusLabels: Record<string, string> = { ok: '已完成', partial: '部分完成', gap: '待完善' };
const text = (value: unknown) => enumLabel(value);
const categoryText = (value: unknown) => categoryLabels[String(value)] || fieldLabel(value);
const statusText = (value: unknown) => statusLabels[String(value)] || enumLabel(value);

export function RiskPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [sourceOpen, setSourceOpen] = useState(false);
  const [editingSource, setEditingSource] = useState<any>(null);
  const [resourceOpen, setResourceOpen] = useState(false);
  const [editingResource, setEditingResource] = useState<any>(null);
  const [disposalOpen, setDisposalOpen] = useState(false);
  const [form] = Form.useForm();
  const [resourceForm] = Form.useForm();
  const [disposalForm] = Form.useForm();
  const board = useQuery({ queryKey: ['risk-board', siteId], queryFn: () => api<any>(`/api/risk/board?site_id=${siteId}`), enabled: Boolean(siteId) });
  const sources = useQuery({ queryKey: ['risk-sources', siteId], queryFn: () => api<any[]>(`/api/risk/sources?site_id=${siteId}`), enabled: Boolean(siteId) });
  const resources = useQuery({ queryKey: ['risk-resources', siteId], queryFn: () => api<any[]>(`/api/risk/resources?site_id=${siteId}`), enabled: Boolean(siteId) });
  const disposals = useQuery({ queryKey: ['risk-disposals', siteId], queryFn: () => api<any[]>(`/api/risk/disposals?site_id=${siteId}`), enabled: Boolean(siteId) });
  const canEdit = user?.role === 'admin' || user?.role === 'manager';
  function openSource(row?: any) {
    setEditingSource(row || null);
    form.resetFields();
    form.setFieldsValue(row
      ? { ...row, review_due_at: row.review_due_at ? dayjs(row.review_due_at) : null }
      : { category: 'dam', status: 'open', likelihood: 3, consequence: 3, lon: null, lat: null, responsible: '', control_measures: '' });
    setSourceOpen(true);
  }

  async function saveSource(values: any) {
    try {
      const payload = {
        ...values,
        review_due_at: values.review_due_at ? (values.review_due_at as Dayjs).format('YYYY-MM-DDTHH:mm:ss') : null,
      };
      if (editingSource) {
        await api(`/api/risk/sources/${editingSource.id}`, { method: 'PATCH', body: jsonBody(payload) });
      } else {
        await api('/api/risk/sources', { method: 'POST', body: jsonBody({ ...payload, site_id: siteId }) });
      }
      message.success(editingSource ? '危险源已更新' : '危险源已登记');
      setSourceOpen(false);
      setEditingSource(null);
      form.resetFields();
      await qc.invalidateQueries({ queryKey: ['risk-sources', siteId] });
      await qc.invalidateQueries({ queryKey: ['risk-board', siteId] });
    } catch (error) { message.error(error instanceof Error ? error.message : '保存失败'); }
  }
  async function removeSource(id: number) { try { await api(`/api/risk/sources/${id}`, { method: 'DELETE' }); message.success('危险源已删除'); await qc.invalidateQueries({ queryKey: ['risk-sources', siteId] }); await qc.invalidateQueries({ queryKey: ['risk-board', siteId] }); } catch (error) { message.error(error instanceof Error ? error.message : '删除失败'); } }
  function openResource(row?: any) {
    setEditingResource(row || null);
    resourceForm.resetFields();
    resourceForm.setFieldsValue(row || { category: 'material', quantity: 0, unit: '件', status: 'ready' });
    setResourceOpen(true);
  }
  async function saveResource(values: any) {
    try {
      if (editingResource) {
        await api(`/api/risk/resources/${editingResource.id}`, { method: 'PATCH', body: jsonBody(values) });
      } else {
        await api('/api/risk/resources', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) });
      }
      message.success(editingResource ? '资源已更新' : '资源已登记');
      setResourceOpen(false);
      setEditingResource(null);
      resourceForm.resetFields();
      await qc.invalidateQueries({ queryKey: ['risk-resources', siteId] });
      await qc.invalidateQueries({ queryKey: ['risk-board', siteId] });
    } catch (error) { message.error(error instanceof Error ? error.message : '保存失败'); }
  }
  async function createDisposal(values: any) { try { await api('/api/risk/disposals', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) }); message.success('处置记录已登记'); setDisposalOpen(false); disposalForm.resetFields(); await qc.invalidateQueries({ queryKey: ['risk-disposals', siteId] }); await qc.invalidateQueries({ queryKey: ['risk-board', siteId] }); } catch (error) { message.error(error instanceof Error ? error.message : '保存失败'); } }
  const summary = board.data?.summary || {};
  const distributions = [
    { key: 'by_level', title: '风险等级分布', label: text, color: (key: string) => key === 'major' ? 'red' : key === 'high' ? 'orange' : key === 'medium' ? 'gold' : 'blue' },
    { key: 'by_category', title: '危险源类别分布', label: categoryText, color: () => 'default' },
  ] as const;
  return <div className="page-wrap"><PageHeader title="风险防控" description="危险源、应急资源、处置记录与六项机制" extra={canEdit && <Space><Button icon={<PlusOutlined />} onClick={() => openSource()}>登记危险源</Button><Button onClick={() => openResource()}>登记资源</Button><Button onClick={() => setDisposalOpen(true)}>登记处置</Button></Space>} />
    {board.isError ? <Alert type="error" message="风险看板加载失败" showIcon /> : <><Row gutter={[16, 16]}>{Object.entries(summary).filter(([, value]) => typeof value === 'number').map(([key, value]) => <Col xs={12} xl={6} key={key}><Card><Statistic title={text(key)} value={value as number} /></Card></Col>)}</Row>
      <Row gutter={[16, 16]} className="section-row">{distributions.map(({ key, title, label, color }) => { const entries = Object.entries(summary[key] || {}); return <Col xs={24} xl={12} key={key}><Card title={title}><Table size="small" pagination={false} rowKey="key" dataSource={entries.map(([name, count]) => ({ key: name, count }))} columns={[{ title: key === 'by_level' ? '等级' : '类别', dataIndex: 'key', render: (name: string) => <Tag color={color(name)}>{label(name)}</Tag> }, { title: '数量', dataIndex: 'count', align: 'right' }]} locale={{ emptyText: '暂无统计数据' }} /></Card></Col>; })}</Row>
      <Card className="section-row" title={`危险源清单 ${sources.data?.length || 0} 项`} loading={sources.isLoading}><QueryFailureText label="危险源清单" query={sources} /><Table rowKey="id" scroll={{ x: 900 }} dataSource={sources.data || []} columns={[{ title: '编号', dataIndex: 'code' }, { title: '名称', dataIndex: 'name' }, { title: '类别', dataIndex: 'category', render: categoryText }, { title: '风险等级', dataIndex: 'risk_level', render: (v) => <Tag color={v === 'major' ? 'red' : v === 'high' ? 'orange' : 'blue'}>{text(v)}</Tag> }, { title: '状态', dataIndex: 'status', render: text }, { title: '责任人', dataIndex: 'responsible', render: (v) => v || '—' }, ...(canEdit ? [{ title: '操作', key: 'actions', render: (_: unknown, row: any) => <Space size={0}><Button type="link" size="small" icon={<EditOutlined />} onClick={() => openSource(row)}>编辑</Button><Button danger type="text" size="small" icon={<DeleteOutlined />} onClick={() => Modal.confirm({ title: '确认删除此危险源？', content: '删除后无法恢复。', okText: '删除', okButtonProps: { danger: true }, cancelText: '取消', onOk: () => removeSource(row.id) })}>删除</Button></Space> }] : [])]} /></Card>
      <Row gutter={[16, 16]} className="section-row"><Col xs={24} xl={12}><Card title={`应急资源 ${resources.data?.length || 0} 项`} loading={resources.isLoading}><QueryFailureText label="应急资源" query={resources} /><Table rowKey="id" pagination={{ pageSize: 5 }} dataSource={resources.data || []} columns={[{ title: '名称', dataIndex: 'name' }, { title: '类别', dataIndex: 'category', render: text }, { title: '数量', render: (_: unknown, r: any) => `${r.quantity} ${r.unit}` }, { title: '状态', dataIndex: 'status', render: text }, { title: '位置', dataIndex: 'location', render: (v) => v || '—' }, ...(canEdit ? [{ title: '操作', key: 'actions', render: (_: unknown, r: any) => <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openResource(r)}>编辑</Button> }] : [])]} /></Card></Col><Col xs={24} xl={12}><Card title={`处置记录 ${disposals.data?.length || 0} 条`} loading={disposals.isLoading}><QueryFailureText label="处置记录" query={disposals} /><Table rowKey="id" pagination={{ pageSize: 5 }} dataSource={disposals.data || []} columns={[{ title: '事项', dataIndex: 'title' }, { title: '行动', dataIndex: 'action', render: (v) => v || '—' }, { title: '队伍', dataIndex: 'team', render: (v) => v || '—' }, { title: '结果', dataIndex: 'result', render: text }]} /></Card></Col></Row>
      <Card className="section-row" title="六项机制"><Row gutter={[12, 12]}>{(board.data?.mechanisms || []).map((item: any) => <Col xs={24} md={12} xl={8} key={item.key}><Card size="small" title={item.name || text(item.key)} extra={<Tag color={item.status === 'ok' ? 'success' : item.status === 'gap' ? 'error' : 'warning'}>{statusText(item.status)}</Tag>}><Typography.Text>{formatSummaryValue(item.value)}</Typography.Text><Typography.Paragraph type="secondary">{item.note || '—'}</Typography.Paragraph></Card></Col>)}</Row></Card></>}
    <Modal title={editingSource ? `编辑危险源 · ${editingSource.name}` : '登记危险源'} open={sourceOpen} onCancel={() => { setSourceOpen(false); setEditingSource(null); }} onOk={() => void form.submit()} okText="保存" width={680} destroyOnClose><Form form={form} layout="vertical" onFinish={saveSource}><Row gutter={12}><Col span={12}><Form.Item name="code" label="编号" rules={[{ required: true }]}><Input disabled={Boolean(editingSource)} /></Form.Item></Col><Col span={12}><Form.Item name="name" label="名称" rules={[{ required: true }]}><Input /></Form.Item></Col></Row><Row gutter={12}><Col span={8}><Form.Item name="category" label="类别"><Select options={['dam', 'dike', 'spillway', 'outlet', 'power', 'communication', 'fire', 'termite', 'other'].map((v) => ({ value: v, label: categoryText(v) }))} /></Form.Item></Col><Col span={8}><Form.Item name="status" label="状态"><Select options={[{ value: 'open', label: '未闭环' }, { value: 'controlled', label: '已管控' }, { value: 'closed', label: '已关闭' }]} /></Form.Item></Col><Col span={8}><Form.Item name="hazard_type" label="危险源类型"><Input placeholder="如：渗漏、滑坡、设备老化" /></Form.Item></Col></Row><Row gutter={12}><Col span={12}><Form.Item name="likelihood" label="可能性（1-5）" rules={[{ required: true, message: '请选择可能性' }]}><Select options={[1, 2, 3, 4, 5].map((value) => ({ value, label: `${value} · ${['极低', '低', '中', '高', '极高'][value - 1]}` }))} /></Form.Item></Col><Col span={12}><Form.Item name="consequence" label="后果严重度（1-5）" rules={[{ required: true, message: '请选择后果严重度' }]}><Select options={[1, 2, 3, 4, 5].map((value) => ({ value, label: `${value} · ${['轻微', '较小', '一般', '严重', '灾难'][value - 1]}` }))} /></Form.Item></Col></Row><Row gutter={12}><Col span={8}><Form.Item name="lon" label="经度"><Input type="number" step="0.000001" /></Form.Item></Col><Col span={8}><Form.Item name="lat" label="纬度"><Input type="number" step="0.000001" /></Form.Item></Col><Col span={8}><Form.Item name="review_due_at" label="复核期限"><DatePicker showTime style={{ width: '100%' }} /></Form.Item></Col></Row><Form.Item name="location" label="位置"><Input placeholder="坝体、溢洪道、下游河道等" /></Form.Item><Row gutter={12}><Col span={12}><Form.Item name="responsible" label="责任人"><Input /></Form.Item></Col><Col span={12}><Form.Item name="phone" label="联系电话"><Input /></Form.Item></Col></Row><Form.Item name="control_measures" label="管控措施"><Input.TextArea rows={2} /></Form.Item><Form.Item name="monitor_measures" label="监测措施"><Input.TextArea rows={2} /></Form.Item></Form></Modal>
    <Modal title={editingResource ? `编辑应急资源 · ${editingResource.name}` : '登记应急资源'} open={resourceOpen} onCancel={() => { setResourceOpen(false); setEditingResource(null); }} onOk={() => void resourceForm.submit()} okText="保存"><Form form={resourceForm} layout="vertical" onFinish={saveResource}><Form.Item name="name" label="资源名称" rules={[{ required: true }]}><Input /></Form.Item><Row gutter={12}><Col span={12}><Form.Item name="category" label="类别" initialValue="material"><Select options={[{ value: 'material', label: '物资' }, { value: 'team', label: '队伍' }, { value: 'equipment', label: '设备' }]} /></Form.Item></Col><Col span={12}><Form.Item name="quantity" label="数量" initialValue={0}><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col></Row><Row gutter={12}><Col span={12}><Form.Item name="unit" label="单位" initialValue="件"><Input /></Form.Item></Col><Col span={12}><Form.Item name="status" label="状态" initialValue="ready"><Select options={[{ value: 'ready', label: '可用' }, { value: 'shortage', label: '短缺' }, { value: 'expired', label: '已过期' }, { value: 'unavailable', label: '不可用' }]} /></Form.Item></Col></Row><Form.Item name="location" label="位置"><Input /></Form.Item><Row gutter={12}><Col span={12}><Form.Item name="contact" label="联系人"><Input /></Form.Item></Col><Col span={12}><Form.Item name="phone" label="联系电话"><Input /></Form.Item></Col></Row><Form.Item name="note" label="备注"><Input.TextArea rows={2} /></Form.Item></Form></Modal>
    <Modal title="登记处置记录" open={disposalOpen} onCancel={() => setDisposalOpen(false)} onOk={() => void disposalForm.submit()} okText="保存"><Form form={disposalForm} layout="vertical" onFinish={createDisposal}><Form.Item name="title" label="事项" rules={[{ required: true }]}><Input /></Form.Item><Form.Item name="action" label="处置行动"><Input.TextArea rows={2} /></Form.Item><Form.Item name="team" label="责任队伍"><Input /></Form.Item><Form.Item name="result" label="结果" initialValue="ongoing"><Select options={[{ value: 'ongoing', label: '进行中' }, { value: 'resolved', label: '已解决' }]} /></Form.Item></Form></Modal>
  </div>;
}

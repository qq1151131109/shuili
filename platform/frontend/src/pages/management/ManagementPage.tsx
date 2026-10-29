import { DeleteOutlined, EditOutlined, PlusOutlined, UploadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Form, Input, Modal, Select, Space, Table, Tag, Tooltip, Typography, Upload, message } from 'antd';
import type { TableProps } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import { useAuth } from '../../auth/AuthProvider';

type ManagementRecord = {
  id: number;
  site_id: number;
  category: string;
  title: string;
  status: string;
  occurred_on: string | null;
  note: string;
  file_url: string;
  file_name?: string;
  created_at: string;
};
type RecordValues = { category: string; title: string; status: string; occurred_on?: string | null; note?: string; file_url?: string };

const categories = [
  { value: 'system', label: '制度' },
  { value: 'training', label: '培训' },
  { value: 'funding', label: '资金' },
  { value: 'plan', label: '预案' },
  { value: 'drill', label: '演练' },
  { value: 'review', label: '复核' },
];
const statuses = [
  { value: 'registered', label: '已登记', color: 'success' },
  { value: 'expired', label: '已过期', color: 'warning' },
  { value: 'missing', label: '缺失', color: 'error' },
];
const categoryName = (value: string) => categories.find((category) => category.value === value)?.label || value;

export function ManagementPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const canEdit = user?.role === 'admin' || user?.role === 'manager';
  const client = useQueryClient();
  const [category, setCategory] = useState<string>();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<ManagementRecord | null>(null);
  const [form] = Form.useForm<RecordValues>();
  const query = useQuery({
    queryKey: ['management-records', siteId, category],
    enabled: Boolean(siteId),
    queryFn: () => {
      const params = new URLSearchParams({ site_id: String(siteId) });
      if (category) params.set('category', category);
      return api<ManagementRecord[]>(`/api/management-records?${params.toString()}`);
    },
  });

  function startCreate() {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ category: 'system', status: 'registered', note: '', file_url: '' });
    setOpen(true);
  }
  function startEdit(record: ManagementRecord) {
    setEditing(record);
    form.setFieldsValue({
      category: record.category,
      title: record.title,
      status: record.status,
      occurred_on: record.occurred_on || null,
      note: record.note || '',
      file_url: record.file_url || '',
    });
    setOpen(true);
  }
  async function save(values: RecordValues) {
    if (!siteId) return;
    const payload = { ...values, occurred_on: values.occurred_on || null, note: values.note || '', file_url: values.file_url || '' };
    try {
      if (editing) {
        await api(`/api/management-records/${editing.id}`, { method: 'PATCH', body: jsonBody(payload) });
        message.success('台账记录已更新');
      } else {
        await api('/api/management-records', { method: 'POST', body: jsonBody({ ...payload, site_id: siteId }) });
        message.success('台账记录已新增');
      }
      setOpen(false);
      setEditing(null);
      form.resetFields();
      await client.invalidateQueries({ queryKey: ['management-records', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    }
  }
  async function remove(record: ManagementRecord) {
    try {
      await api(`/api/management-records/${record.id}`, { method: 'DELETE' });
      message.success('台账记录已删除');
      await client.invalidateQueries({ queryKey: ['management-records', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '删除失败');
    }
  }
  async function uploadAttachment(record: ManagementRecord, file: File) {
    try {
      const body = new FormData();
      body.append('file', file);
      await api(`/api/management-records/${record.id}/attachment`, { method: 'POST', body });
      message.success('附件已上传');
      await client.invalidateQueries({ queryKey: ['management-records', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '附件上传失败');
    }
  }

  const columns: TableProps<ManagementRecord>['columns'] = [
    { title: '类别', dataIndex: 'category', width: 84, render: (value: string) => <Tag>{categoryName(value)}</Tag> },
    { title: '名称', dataIndex: 'title', width: 158 },
    { title: '状态', dataIndex: 'status', width: 84, render: (value: string) => { const item = statuses.find((status) => status.value === value); return <Tag color={item?.color}>{item?.label || value}</Tag>; } },
    { title: '日期', dataIndex: 'occurred_on', width: 122, render: (value: string | null) => value || '—' },
    { title: '备注', dataIndex: 'note', width: 228, render: (value: string) => value || '—' },
    { title: '附件', dataIndex: 'file_url', width: 100, render: (value: string, record) => value ? <Typography.Link href={value} target="_blank" rel="noreferrer">{record.file_name || '查看附件'}</Typography.Link> : <Typography.Text type="secondary">—</Typography.Text> },
    ...(canEdit ? [{
      title: '操作',
      key: 'actions',
      width: 140,
      fixed: 'right' as const,
      render: (_value: unknown, record: ManagementRecord) => <Space size={4}>
        <Tooltip title="上传附件"><Upload showUploadList={false} beforeUpload={(file) => { void uploadAttachment(record, file); return false; }}><Button type="link" aria-label="上传附件" icon={<UploadOutlined />} /></Upload></Tooltip>
        <Tooltip title="编辑"><Button type="link" aria-label="编辑" icon={<EditOutlined />} onClick={() => startEdit(record)} /></Tooltip>
        <Tooltip title="删除"><Button type="link" danger aria-label="删除" icon={<DeleteOutlined />} onClick={() => Modal.confirm({ title: '删除台账记录', content: `确定删除「${record.title}」吗？此操作不可撤销。`, okText: '删除', okButtonProps: { danger: true }, cancelText: '取消', onOk: () => remove(record) })} /></Tooltip>
      </Space>,
    }] : []),
  ];

  return <div className="page-wrap">
    <PageHeader title="管理台账" description="制度、培训、资金、预案、演练与复核资料，可上传原件附件" extra={canEdit && <Button type="primary" icon={<PlusOutlined />} onClick={startCreate} disabled={!siteId}>新增记录</Button>} />
    {query.isError && <Alert className="section-row" type="error" showIcon message="管理台账加载失败" description={query.error instanceof Error ? query.error.message : '请求失败，请稍后重试'} />}
    <Card className="section-row" title={`台账记录 ${query.data?.length || 0} 条`} extra={<Select allowClear value={category} placeholder="全部分类" style={{ width: 160 }} options={categories} onChange={setCategory} />}>
      <Table<ManagementRecord> rowKey="id" loading={query.isLoading || query.isFetching} dataSource={query.data || []} columns={columns} scroll={{ x: 920 }} pagination={{ pageSize: 10, showSizeChanger: true }} locale={{ emptyText: '暂无台账记录' }} />
    </Card>
    <Modal title={editing ? '编辑管理台账' : '新增管理台账'} open={open} onCancel={() => { setOpen(false); setEditing(null); }} onOk={() => void form.submit()} okText="保存" cancelText="取消" destroyOnClose>
      <Form form={form} layout="vertical" onFinish={save}>
        <Form.Item name="category" label="类别" rules={[{ required: true, message: '请选择类别' }]}><Select options={categories} /></Form.Item>
        <Form.Item name="title" label="名称" rules={[{ required: true, whitespace: true, message: '请输入名称' }]}><Input maxLength={128} placeholder="例如：水库调度规程" /></Form.Item>
        <Form.Item name="status" label="状态" rules={[{ required: true, message: '请选择状态' }]}><Select options={statuses.map(({ value, label }) => ({ value, label }))} /></Form.Item>
        <Form.Item name="occurred_on" label="发生/登记日期"><Input type="date" /></Form.Item>
        <Form.Item name="note" label="备注"><Input.TextArea rows={3} maxLength={2000} /></Form.Item>
        <Form.Item name="file_url" label="附件链接"><Input type="url" maxLength={255} placeholder="https://…" /></Form.Item>
      </Form>
    </Modal>
  </div>;
}

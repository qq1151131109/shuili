import { DeleteOutlined, EditOutlined, SearchOutlined, UploadOutlined } from '@ant-design/icons';
import { Button, Card, Col, Empty, Form, Input, List, Modal, Row, Select, Space, Tag, Typography, Upload, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import type { KnowledgeDocument } from '../../types/api';

const categories = [{ value: 'regulation', label: '规范/制度' }, { value: 'system', label: '制度' }, { value: 'plan', label: '预案' }, { value: 'drill', label: '演练' }, { value: 'manual', label: '手册' }, { value: 'other', label: '其他' }];

export function KnowledgePage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const canEdit = user?.role === 'admin' || user?.role === 'manager';
  const client = useQueryClient();
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<KnowledgeDocument | null>(null);
  const [editForm] = Form.useForm();
  const docs = useQuery({ queryKey: ['knowledge-docs', siteId], queryFn: () => api<KnowledgeDocument[]>(`/api/knowledge/docs?site_id=${siteId}`), enabled: Boolean(siteId) });
  const search = useQuery({ queryKey: ['knowledge-search', siteId, query], queryFn: () => api<{ results: KnowledgeDocument[] }>(`/api/knowledge/search?site_id=${siteId}&limit=8&q=${encodeURIComponent(query)}`), enabled: Boolean(siteId && query) });
  async function create(values: Record<string, unknown>) {
    try {
      await api('/api/knowledge/docs', { method: 'POST', body: jsonBody({ ...values, site_id: user?.role === 'admin' && values.global ? null : siteId, tags: String(values.tags || '').split(',').map((item) => item.trim()).filter(Boolean) }) });
      message.success('文档已登记');
      await client.invalidateQueries({ queryKey: ['knowledge-docs', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '登记失败');
    }
  }
  async function update(values: Record<string, unknown>) {
    if (!editing) return;
    try {
      await api(`/api/knowledge/docs/${editing.id}`, { method: 'PATCH', body: jsonBody({ ...values, tags: String(values.tags || '').split(/[,，]/).map((item) => item.trim()).filter(Boolean) }) });
      message.success('文档已更新');
      setEditing(null);
      await client.invalidateQueries({ queryKey: ['knowledge-docs', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '更新失败');
    }
  }
  async function remove(doc: KnowledgeDocument) {
    try {
      await api(`/api/knowledge/docs/${doc.id}`, { method: 'DELETE' });
      message.success('文档已删除');
      await client.invalidateQueries({ queryKey: ['knowledge-docs', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '删除失败');
    }
  }
  async function uploadAttachment(doc: KnowledgeDocument, file: File) {
    try {
      const body = new FormData();
      body.append('file', file);
      await api(`/api/knowledge/docs/${doc.id}/attachment`, { method: 'POST', body });
      message.success('附件已上传');
      await client.invalidateQueries({ queryKey: ['knowledge-docs', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '附件上传失败');
    }
  }
  function openEdit(doc: KnowledgeDocument) {
    setEditing(doc);
    editForm.setFieldsValue({ category: doc.category, title: doc.title, content: doc.content, tags: doc.tags.join(','), source: doc.source || '' });
  }
  return <div className="page-wrap"><PageHeader title="知识库" description="制度、预案、规范与检索增强问答" />
    <Card title="知识检索"><Form layout="inline" onFinish={() => void client.invalidateQueries({ queryKey: ['knowledge-search', siteId, query] })}><Form.Item style={{ flex: 1, minWidth: 280 }}><Input value={query} onChange={(event) => setQuery(event.target.value)} prefix={<SearchOutlined />} placeholder="例如：汛限水位怎么控制？" /></Form.Item><Button type="primary" htmlType="submit">检索</Button><Button onClick={() => setQuery('')}>清空</Button></Form></Card>
    {query && <Card className="section-row" title={`检索结果 “${query}”`}><List loading={search.isLoading} dataSource={search.data?.results || []} locale={{ emptyText: <Empty description={search.isError ? '检索失败，请稍后重试' : '未检索到相关文档'} /> }} renderItem={(item) => <List.Item><List.Item.Meta title={item.title} description={<Typography.Paragraph ellipsis={{ rows: 3 }}>{item.content}</Typography.Paragraph>} /></List.Item>} /></Card>}
    <Row gutter={[16, 16]} className="section-row"><Col xs={24} xl={14}><Card title={`文档库 ${docs.data?.length || 0} 篇`}><List loading={docs.isLoading} dataSource={docs.data || []} locale={{ emptyText: <Empty description={docs.isError ? '知识库加载失败' : '知识库为空'} /> }} renderItem={(item) => <List.Item extra={<Space><Tag color={item.site_id === null ? 'blue' : 'default'}>{item.site_id === null ? '全局' : '本站'}</Tag>{item.file_url ? <Typography.Link href={item.file_url} target="_blank" rel="noreferrer">{item.file_name || '查看附件'}</Typography.Link> : null}{canEdit && <Upload showUploadList={false} beforeUpload={(file) => { void uploadAttachment(item, file); return false; }}><Button size="small" type="text" icon={<UploadOutlined />}>上传附件</Button></Upload>}{canEdit && <Button size="small" type="text" icon={<EditOutlined />} onClick={() => openEdit(item)}>编辑</Button>}{canEdit && <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => Modal.confirm({ title: '删除知识文档', content: `确定删除「${item.title}」吗？删除后检索结果也会移除。`, okText: '删除', okButtonProps: { danger: true }, cancelText: '取消', onOk: () => remove(item) })}>删除</Button>}</Space>}><List.Item.Meta title={item.title} description={<><Tag>{categories.find((cat) => cat.value === item.category)?.label || item.category}</Tag> {item.source || '来源未登记'}<Typography.Paragraph ellipsis={{ rows: 2 }}>{item.content}</Typography.Paragraph></>} /></List.Item>} /></Card></Col><Col xs={24} xl={10}>{canEdit ? <Card title="登记文档"><Form layout="vertical" onFinish={create}><Row gutter={12}><Col span={8}><Form.Item name="category" label="类别" initialValue="regulation"><Select options={categories} /></Form.Item></Col><Col span={16}><Form.Item name="title" label="标题" rules={[{ required: true }]}><Input placeholder="青山水库调度规程" /></Form.Item></Col></Row><Form.Item name="content" label="正文" rules={[{ required: true }]}><Input.TextArea rows={8} placeholder="粘贴制度、预案或规范正文" /></Form.Item><Row gutter={12}><Col span={12}><Form.Item name="tags" label="标签"><Input placeholder="调度,汛限水位" /></Form.Item></Col><Col span={12}><Form.Item name="source" label="来源"><Input placeholder="文件号/发布单位" /></Form.Item></Col></Row>{user?.role === 'admin' && <Form.Item name="global" valuePropName="checked"><label><input type="checkbox" /> 全局文档（所有水库可用）</label></Form.Item>}<Button type="primary" htmlType="submit" block>登记</Button></Form></Card> : <Card title="登记文档"><Typography.Paragraph type="secondary">当前账号为只读权限，登记、编辑和上传附件需要管理员或水库管理员角色。</Typography.Paragraph></Card>}</Col></Row>
    <Modal title={`编辑文档 · ${editing?.title || ''}`} open={Boolean(editing)} onCancel={() => setEditing(null)} onOk={() => void editForm.submit()} okText="保存">
      <Form form={editForm} layout="vertical" onFinish={update}>
        <Form.Item name="category" label="类别" rules={[{ required: true }]}><Select options={categories} /></Form.Item>
        <Form.Item name="title" label="标题" rules={[{ required: true }]}><Input /></Form.Item>
        <Form.Item name="content" label="正文" rules={[{ required: true }]}><Input.TextArea rows={8} /></Form.Item>
        <Form.Item name="tags" label="标签"><Input placeholder="调度,汛限水位" /></Form.Item>
        <Form.Item name="source" label="来源"><Input /></Form.Item>
      </Form>
    </Modal>
  </div>;
}

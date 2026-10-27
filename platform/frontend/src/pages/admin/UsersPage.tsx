import { PlusOutlined, ReloadOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Form, Input, Modal, Select, Space, Switch, Table, Tag, Typography, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import type { User } from '../../types/api';

const roleLabels: Record<string, string> = { admin: '系统管理员', manager: '水库管理员', inspector: '巡查员', viewer: '查看' };
const roleOptions = Object.entries(roleLabels).map(([value, label]) => ({ value, label }));

export function UsersPage() {
  const { user: current } = useAuth();
  const { sites } = useSite();
  const client = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const [resetting, setResetting] = useState<User | null>(null);
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();
  const [resetForm] = Form.useForm();

  const users = useQuery({
    queryKey: ['users'],
    queryFn: () => api<User[]>('/api/auth/users'),
    enabled: current?.role === 'admin',
  });

  const siteName = (id: number) => sites.find((site) => site.id === id)?.name || `#${id}`;

  async function create(values: Record<string, unknown>) {
    try {
      await api('/api/auth/users', { method: 'POST', body: jsonBody(values) });
      message.success('账号已创建');
      setCreateOpen(false);
      form.resetFields();
      await client.invalidateQueries({ queryKey: ['users'] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '创建失败');
    }
  }

  async function save(values: Record<string, unknown>) {
    if (!editing) return;
    try {
      await api(`/api/auth/users/${editing.id}`, { method: 'PATCH', body: jsonBody(values) });
      message.success('账号已更新');
      setEditing(null);
      await client.invalidateQueries({ queryKey: ['users'] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '更新失败');
    }
  }

  async function resetPassword(values: { new_password: string }) {
    if (!resetting) return;
    try {
      await api(`/api/auth/users/${resetting.id}/reset-password`, { method: 'POST', body: jsonBody(values) });
      message.success(`已重置 ${resetting.username} 的密码`);
      setResetting(null);
      resetForm.resetFields();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '重置失败');
    }
  }

  if (current?.role !== 'admin') {
    return <div className="page-wrap"><Alert type="warning" showIcon message="仅系统管理员可管理账号" /></div>;
  }

  return (
    <div className="page-wrap">
      <PageHeader
        title="用户管理"
        description="账号、角色与水库可见范围；密码修改和停用即时生效"
        extra={<Space><Button icon={<ReloadOutlined />} onClick={() => void client.invalidateQueries({ queryKey: ['users'] })}>刷新</Button><Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>新建账号</Button></Space>}
      />
      {users.isError && <Alert className="section-row" type="error" showIcon message="账号列表加载失败" description={users.error instanceof Error ? users.error.message : '请稍后重试'} />}
      <Card title={`账号 ${users.data?.length || 0} 个`}>
        <Table<User>
          rowKey="id"
          loading={users.isLoading}
          dataSource={users.data || []}
          scroll={{ x: 900 }}
          columns={[
            { title: '账号', dataIndex: 'username', width: 150, render: (value: string, row) => <Space direction="vertical" size={0}><Typography.Text strong>{value}</Typography.Text>{row.id === current.id && <Tag color="blue">当前登录</Tag>}</Space> },
            { title: '姓名', dataIndex: 'full_name', width: 120, render: (value: string) => value || '—' },
            { title: '角色', dataIndex: 'role', width: 130, render: (value: string) => <Tag color={value === 'admin' ? 'red' : value === 'manager' ? 'blue' : 'default'}>{roleLabels[value] || value}</Tag> },
            { title: '水库范围', dataIndex: 'site_ids', render: (value: number[] | null) => value && value.length ? value.map(siteName).join('、') : '全部水库' },
            { title: '状态', dataIndex: 'active', width: 90, render: (value: boolean, row) => <Switch size="small" checked={value !== false} disabled={row.id === current.id} onChange={(checked) => void api(`/api/auth/users/${row.id}`, { method: 'PATCH', body: jsonBody({ active: checked }) }).then(() => client.invalidateQueries({ queryKey: ['users'] })).catch((error) => message.error(error instanceof Error ? error.message : '更新失败'))} /> },
            { title: '操作', width: 210, render: (_value, row) => <Space><Button type="link" onClick={() => { setEditing(row); editForm.setFieldsValue({ full_name: row.full_name, role: row.role, site_ids: row.site_ids || [], active: row.active !== false }); }}>编辑</Button><Button type="link" icon={<SafetyCertificateOutlined />} onClick={() => setResetting(row)}>重置密码</Button></Space> },
          ]}
          locale={{ emptyText: '暂无账号' }}
        />
      </Card>

      <Modal title="新建账号" open={createOpen} onCancel={() => setCreateOpen(false)} onOk={() => void form.submit()} okText="创建">
        <Form form={form} layout="vertical" onFinish={create} initialValues={{ role: 'viewer', site_ids: [], password: '' }}>
          <Form.Item name="username" label="登录账号" rules={[{ required: true, message: '请输入登录账号' }]}><Input autoComplete="off" placeholder="zhangsan" /></Form.Item>
          <Form.Item name="full_name" label="姓名"><Input placeholder="张三" /></Form.Item>
          <Form.Item name="password" label="初始密码" rules={[{ required: true, message: '请输入初始密码' }, { min: 10, message: '至少 10 位' }]}><Input.Password autoComplete="new-password" placeholder="至少 10 位，需含字母和数字" /></Form.Item>
          <Form.Item name="role" label="角色" rules={[{ required: true }]}><Select options={roleOptions} /></Form.Item>
          <Form.Item name="site_ids" label="水库范围" extra="不选表示可访问全部水库；非管理员建议至少指定一个水库"><Select mode="multiple" allowClear options={sites.map((site) => ({ value: site.id, label: site.name }))} /></Form.Item>
        </Form>
      </Modal>

      <Modal title={`编辑账号 · ${editing?.username || ''}`} open={Boolean(editing)} onCancel={() => setEditing(null)} onOk={() => void editForm.submit()} okText="保存">
        <Form form={editForm} layout="vertical" onFinish={save}>
          <Form.Item name="full_name" label="姓名"><Input /></Form.Item>
          <Form.Item name="role" label="角色" rules={[{ required: true }]}><Select options={roleOptions} disabled={editing?.id === current.id} /></Form.Item>
          <Form.Item name="site_ids" label="水库范围"><Select mode="multiple" allowClear options={sites.map((site) => ({ value: site.id, label: site.name }))} /></Form.Item>
          <Form.Item name="active" label="启用账号" valuePropName="checked"><Switch disabled={editing?.id === current.id} /></Form.Item>
        </Form>
      </Modal>

      <Modal title={`重置密码 · ${resetting?.username || ''}`} open={Boolean(resetting)} onCancel={() => setResetting(null)} onOk={() => void resetForm.submit()} okText="重置">
        <Form form={resetForm} layout="vertical" onFinish={resetPassword}>
          <Form.Item name="new_password" label="新密码" rules={[{ required: true, message: '请输入新密码' }, { min: 10, message: '至少 10 位' }]}><Input.Password autoComplete="new-password" placeholder="至少 10 位，需含字母和数字" /></Form.Item>
          <Alert type="warning" showIcon message="重置后该账号的旧会话立即失效，需要重新登录。" />
        </Form>
      </Modal>
    </div>
  );
}

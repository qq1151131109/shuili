import { PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Form, Input, InputNumber, Modal, Select, Space, Table, Tag, Typography, message } from 'antd';
import { ProForm } from '@ant-design/pro-components';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import type { Alarm, AlarmRule, NotificationChannels, NotificationLog, Station } from '../../types/api';

const levelMeta: Record<number, { color: string; label: string }> = { 1: { color: 'red', label: 'Ⅰ级' }, 2: { color: 'orange', label: 'Ⅱ级' }, 3: { color: 'gold', label: 'Ⅲ级' }, 4: { color: 'blue', label: 'Ⅳ级' } };
const can = (role: string | undefined, values: string[]) => Boolean(role && values.includes(role));

export function AlarmsPage() {
  const { siteId, stations } = useSite();
  const { user } = useAuth();
  const client = useQueryClient();
  const alarms = useQuery({ queryKey: ['alarms', siteId], queryFn: () => api<Alarm[]>(`/api/alarms?site_id=${siteId}&limit=200`), enabled: Boolean(siteId) });
  const rules = useQuery({ queryKey: ['alarm-rules', siteId], queryFn: () => api<AlarmRule[]>(`/api/alarm-rules?site_id=${siteId}`), enabled: Boolean(siteId) });
  const notifications = useQuery({ queryKey: ['notifications', siteId], queryFn: () => api<NotificationLog[]>(`/api/notifications?site_id=${siteId}&limit=20`), enabled: Boolean(siteId) });
  const channels = useQuery({ queryKey: ['notification-channels', siteId], queryFn: () => api<NotificationChannels>(`/api/notifications/channels?site_id=${siteId}`), enabled: Boolean(siteId) });
  async function mutateAlarm(id: number, action: 'ack' | 'close') { await api(`/api/alarms/${id}/${action}`, { method: 'POST', body: action === 'close' ? jsonBody({ note: '后台手动关闭' }) : undefined }); message.success(action === 'ack' ? '已确认预警' : '已关闭预警'); await client.invalidateQueries({ queryKey: ['alarms', siteId] }); }
  const manageable = can(user?.role, ['admin', 'manager']);
  const handleRule = () => { Modal.confirm({ title: '新增阈值规则', content: <ProForm layout="vertical" onFinish={async (values) => { await api('/api/alarm-rules', { method: 'POST', body: jsonBody({ ...values, site_id: siteId, enabled: true }) }); message.success('规则已创建'); await client.invalidateQueries({ queryKey: ['alarm-rules', siteId] }); }}><ProForm.Item name="name" label="规则名称" rules={[{ required: true }]}><Input /></ProForm.Item><ProForm.Item name="station_id" label="测站" rules={[{ required: true }]}><Select options={stations.map((item: Station) => ({ value: item.id, label: item.name }))} /></ProForm.Item><ProForm.Item name="metric" label="指标" initialValue="water_level"><Input /></ProForm.Item><ProForm.Item name="threshold_a" label="阈值" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} /></ProForm.Item><ProForm.Item name="level" label="级别" initialValue={3}><Select options={[1, 2, 3, 4].map((value) => ({ value, label: levelMeta[value].label }))} /></ProForm.Item></ProForm> }); };
  return <div className="page-wrap"><PageHeader title="预警" description="阈值、级别与处置闭环" extra={manageable && <Button type="primary" icon={<PlusOutlined />} onClick={handleRule}>新增规则</Button>} />
    <Card title={<Space>预警列表 <Tag color="red">{alarms.data?.filter((item) => item.status !== 'closed').length || 0} 未闭环</Tag></Space>}><Table rowKey="id" loading={alarms.isLoading} dataSource={alarms.data || []} columns={[{ title: '级别', dataIndex: 'level', width: 90, render: (value: number) => <Tag color={levelMeta[value]?.color}>{levelMeta[value]?.label}</Tag> }, { title: '内容', dataIndex: 'message' }, { title: '触发值', dataIndex: 'value', width: 100 }, { title: '时间', dataIndex: 'triggered_at', width: 150, render: (value: string) => value?.slice(5, 16).replace('T', ' ') }, { title: '状态', dataIndex: 'status', width: 90, render: (value: Alarm['status']) => <Tag color={value === 'open' ? 'error' : value === 'acked' ? 'warning' : 'default'}>{value === 'open' ? '未处置' : value === 'acked' ? '已确认' : '已关闭'}</Tag> }, { title: '操作', key: 'actions', width: 180, render: (_: unknown, record: Alarm) => <Space>{record.status === 'open' && can(user?.role, ['admin', 'manager', 'inspector']) && <Button size="small" onClick={() => void mutateAlarm(record.id, 'ack')}>确认</Button>}{record.status !== 'closed' && manageable && <Button size="small" danger onClick={() => void mutateAlarm(record.id, 'close')}>关闭</Button>}</Space> }]} /></Card>
    <div className="section-row"><Card title={`预警规则 ${rules.data?.length || 0} 条`}><Table rowKey="id" loading={rules.isLoading} pagination={{ pageSize: 8 }} dataSource={rules.data || []} columns={[{ title: '规则', dataIndex: 'name' }, { title: '类型', dataIndex: 'rule_type' }, { title: '指标', dataIndex: 'metric' }, { title: '阈值', dataIndex: 'threshold_a' }, { title: '级别', dataIndex: 'level', render: (value: number) => <Tag color={levelMeta[value]?.color}>{levelMeta[value]?.label}</Tag> }, { title: '状态', dataIndex: 'enabled', render: (value: boolean) => <Tag color={value ? 'success' : 'default'}>{value ? '启用' : '停用'}</Tag> }]} /></Card></div>
    <RowChannels channels={channels.data} notifications={notifications.data} />
    <Alert className="boundary-note" type="warning" showIcon message="模型边界" description="外推预警是线性趋势提示，非专业洪水预报、不得作为调度依据。未配置的 Webhook/SMS 只记录未发送，不会伪造成功。" />
  </div>;
}

function RowChannels({ channels, notifications }: { channels?: NotificationChannels; notifications?: NotificationLog[] }) {
  return <div className="section-row"><Card title="叫应通道">
    <Space wrap>{['Webhook', '短信'].map((name, index) => {
      const channel = index === 0 ? channels?.webhook : channels?.sms;
      const tag = <Tag color={channel?.configured ? 'success' : 'default'}>{channel?.configured ? '已配置' : '未配置'}</Tag>;
      return <Card size="small" key={name} title={name} extra={tag}>
        <Typography.Text type="secondary">{channel?.configured ? '可用于通知' : '未启用，不会伪造发送成功'}</Typography.Text>
      </Card>;
    })}</Space>
    <Typography.Title level={5}>最近叫应记录</Typography.Title>
    <Table rowKey="id" size="small" pagination={false} dataSource={notifications || []} columns={[{ title: '时间', dataIndex: 'created_at' }, { title: '通道', dataIndex: 'channel' }, { title: '状态', dataIndex: 'status' }, { title: '说明', dataIndex: 'error' }]} />
  </Card></div>;
}

import { PlusOutlined } from '@ant-design/icons';
import {
  Button,
  Card,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Timeline,
  Typography,
  message,
} from 'antd';
import { ProForm } from '@ant-design/pro-components';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import type { Alarm, AlarmRule, AlarmStats, NotificationChannels, NotificationLog, Station } from '../../types/api';

const levelMeta: Record<number, { color: string; label: string }> = {
  1: { color: 'red', label: 'Ⅰ级' },
  2: { color: 'orange', label: 'Ⅱ级' },
  3: { color: 'gold', label: 'Ⅲ级' },
  4: { color: 'blue', label: 'Ⅳ级' },
};
const statusMeta: Record<string, { color: string; label: string }> = {
  open: { color: 'error', label: '未处置' },
  acked: { color: 'warning', label: '已确认' },
  closed: { color: 'default', label: '已关闭' },
};
const can = (role: string | undefined, values: string[]) => Boolean(role && values.includes(role));

export function AlarmsPage() {
  const { siteId, stations } = useSite();
  const { user } = useAuth();
  const client = useQueryClient();
  const [selected, setSelected] = useState<Alarm | null>(null);
  const alarms = useQuery({ queryKey: ['alarms', siteId], queryFn: () => api<Alarm[]>(`/api/alarms?site_id=${siteId}&limit=200`), enabled: Boolean(siteId) });
  const stats = useQuery({ queryKey: ['alarm-stats', siteId], queryFn: () => api<AlarmStats>(`/api/alarms/stats?site_id=${siteId}`), enabled: Boolean(siteId) });
  const rules = useQuery({ queryKey: ['alarm-rules', siteId], queryFn: () => api<AlarmRule[]>(`/api/alarm-rules?site_id=${siteId}`), enabled: Boolean(siteId) });
  const notifications = useQuery({ queryKey: ['notifications', siteId], queryFn: () => api<NotificationLog[]>(`/api/notifications?site_id=${siteId}&limit=20`), enabled: Boolean(siteId) });
  const channels = useQuery({ queryKey: ['notification-channels', siteId], queryFn: () => api<NotificationChannels>(`/api/notifications/channels?site_id=${siteId}`), enabled: Boolean(siteId) });
  const manageable = can(user?.role, ['admin', 'manager']);
  const canAck = can(user?.role, ['admin', 'manager', 'inspector']);

  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['alarms', siteId] }),
      client.invalidateQueries({ queryKey: ['overview', siteId] }),
      client.invalidateQueries({ queryKey: ['overview-alarms', siteId] }),
      client.invalidateQueries({ queryKey: ['alarm-stats', siteId] }),
    ]);
  }

  async function convertToInspection(alarm: Alarm) {
    try {
      const result = await api<{ task_id: number; route_id: number; created: boolean }>(`/api/alarms/${alarm.id}/inspection-task`, { method: 'POST' });
      message.success(result.created ? `已生成巡检任务 #${result.task_id}` : `该预警已有巡检任务 #${result.task_id}`);
      await client.invalidateQueries({ queryKey: ['inspection-tasks', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '转巡检失败');
    }
  }

  async function mutateAlarm(id: number, action: 'ack' | 'close') {
    try {
      await api(`/api/alarms/${id}/${action}`, { method: 'POST', body: action === 'close' ? jsonBody({ note: '后台手动关闭' }) : undefined });
      message.success(action === 'ack' ? '已确认预警' : '已关闭预警');
      setSelected(null);
      await refresh();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '操作失败');
    }
  }

  const handleRule = () => {
    Modal.confirm({
      title: '新增阈值规则',
      width: 520,
      content: (
        <ProForm
          layout="vertical"
          onFinish={async (values) => {
            await api('/api/alarm-rules', { method: 'POST', body: jsonBody({ ...values, site_id: siteId, enabled: true }) });
            message.success('规则已创建');
            await client.invalidateQueries({ queryKey: ['alarm-rules', siteId] });
          }}
        >
          <ProForm.Item name="name" label="规则名称" rules={[{ required: true }]}><Input /></ProForm.Item>
          <ProForm.Item name="station_id" label="测站" rules={[{ required: true }]}><Select options={stations.map((item: Station) => ({ value: item.id, label: item.name }))} /></ProForm.Item>
          <ProForm.Item name="metric" label="指标" initialValue="water_level"><Input /></ProForm.Item>
          <ProForm.Item name="threshold_a" label="阈值" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} /></ProForm.Item>
          <ProForm.Item name="level" label="级别" initialValue={3}><Select options={[1, 2, 3, 4].map((value) => ({ value, label: levelMeta[value].label }))} /></ProForm.Item>
        </ProForm>
      ),
    });
  };

  const rows = alarms.data || [];
  const summary = [
    { label: '未处置', value: stats.data?.open_only ?? rows.filter((row) => row.status === 'open').length, color: '#bd3d39' },
    { label: '已确认', value: stats.data?.acked_alarms ?? rows.filter((row) => row.status === 'acked').length, color: '#d98b1f' },
    { label: '已关闭', value: stats.data?.closed_alarms ?? rows.filter((row) => row.status === 'closed').length, color: '#2f9e8f' },
    { label: '已升级叫应', value: stats.data?.escalated_alarms ?? rows.filter((row) => (row.escalation_count || 0) > 0).length, color: '#7a4ea3' },
    { label: '叫应率', value: stats.data?.total_alarms ? `${Math.round(stats.data.call_rate * 100)}%` : '—', color: '#0f6b87' },
  ];
  const timelineItems = selected ? [
    { color: 'red', children: <><b>触发预警</b><div>{formatBusinessTime(selected.triggered_at)}</div></> },
    ...(selected.escalation_count ? [{ color: 'purple', children: <><b>升级叫应 #{selected.escalation_count}</b><div>{formatBusinessTime(selected.escalated_at)}</div></> }] : []),
    ...(selected.acked_at ? [{ color: 'orange', children: <><b>已确认</b><div>{formatBusinessTime(selected.acked_at)} · {selected.acked_by || '值班人员'}</div></> }] : []),
    ...(selected.closed_at ? [{ color: 'green', children: <><b>已关闭</b><div>{formatBusinessTime(selected.closed_at)}</div><div>{selected.close_note || '未填写关闭说明'}</div></> }] : []),
  ] : [];

  return (
    <div className="page-wrap">
      <PageHeader
        title="预警"
        description="触发、叫应、确认、关闭全过程留痕"
        extra={manageable && <Button type="primary" icon={<PlusOutlined />} onClick={handleRule}>新增规则</Button>}
      />
      <div className="alarm-summary">
        {summary.map((item) => (
          <div className="alarm-summary-item" key={item.label}>
            <span>{item.label}</span>
            <strong style={{ color: item.value ? item.color : undefined }}>{item.value}</strong>
          </div>
        ))}
      </div>
      <Card title={<Space>预警列表 <Tag color="red">{rows.filter((item) => item.status !== 'closed').length} 未闭环</Tag></Space>}>
        <Table
          rowKey="id"
          loading={alarms.isLoading}
          dataSource={rows}
          onRow={(record) => ({ onClick: () => setSelected(record) })}
          rowClassName="clickable-row"
          columns={[
            { title: '级别', dataIndex: 'level', width: 90, render: (value: number) => <Tag color={levelMeta[value]?.color}>{levelMeta[value]?.label || `${value}级`}</Tag> },
            { title: '内容', dataIndex: 'message' },
            { title: '触发值', dataIndex: 'value', width: 100 },
            { title: '触发时间', dataIndex: 'triggered_at', width: 150, render: (value: string) => formatBusinessTime(value) },
            { title: '状态', dataIndex: 'status', width: 90, render: (value: string) => <Tag color={statusMeta[value]?.color}>{statusMeta[value]?.label || enumLabel(value)}</Tag> },
            {
              title: '操作',
              key: 'actions',
              width: 150,
              render: (_: unknown, record: Alarm) => (
                <Space onClick={(event) => event.stopPropagation()}>
                  {record.status === 'open' && canAck && <Button size="small" onClick={() => void mutateAlarm(record.id, 'ack')}>确认</Button>}
                  {record.status !== 'closed' && manageable && <Button size="small" danger onClick={() => void mutateAlarm(record.id, 'close')}>关闭</Button>}
                  <Button size="small" type="link" onClick={() => setSelected(record)}>详情</Button>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <div className="section-row">
        <Card title={`预警规则 ${rules.data?.length || 0} 条`}>
          <Table
            rowKey="id"
            loading={rules.isLoading}
            pagination={{ pageSize: 8 }}
            dataSource={rules.data || []}
            columns={[
              { title: '规则', dataIndex: 'name' },
              { title: '类型', dataIndex: 'rule_type', render: (value: string) => enumLabel(value) },
              { title: '指标', dataIndex: 'metric', render: (value: string) => enumLabel(value) },
              { title: '阈值', dataIndex: 'threshold_a' },
              { title: '级别', dataIndex: 'level', render: (value: number) => <Tag color={levelMeta[value]?.color}>{levelMeta[value]?.label}</Tag> },
              { title: '状态', dataIndex: 'enabled', render: (value: boolean) => <Tag color={value ? 'success' : 'default'}>{value ? '启用' : '停用'}</Tag> },
            ]}
          />
        </Card>
      </div>

      <RowChannels channels={channels.data} notifications={notifications.data} />

      <Drawer
        title={selected ? `预警详情 · ${selected.message}` : '预警详情'}
        width={520}
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        extra={selected && (
          <Space>
            <Button onClick={() => void convertToInspection(selected)}>转巡检</Button>
            {selected.status === 'open' && canAck && <Button onClick={() => void mutateAlarm(selected.id, 'ack')}>确认</Button>}
            {selected.status !== 'closed' && manageable && <Button danger onClick={() => void mutateAlarm(selected.id, 'close')}>关闭</Button>}
          </Space>
        )}
      >
        {selected && (
          <>
            <Descriptions column={1} size="small">
              <Descriptions.Item label="级别">{levelMeta[selected.level]?.label || `${selected.level}级`}</Descriptions.Item>
              <Descriptions.Item label="状态">{statusMeta[selected.status]?.label || enumLabel(selected.status)}</Descriptions.Item>
              <Descriptions.Item label="触发值">{selected.value}</Descriptions.Item>
              <Descriptions.Item label="触发类型">{enumLabel(selected.trigger_kind || 'threshold')}</Descriptions.Item>
              <Descriptions.Item label="升级次数">{selected.escalation_count || 0}</Descriptions.Item>
            </Descriptions>
            <Typography.Title level={5}>处置时间轴</Typography.Title>
            <Timeline items={timelineItems} />
            <Typography.Paragraph type="secondary">
              确认表示已知悉，关闭表示处置完成；未配置短信或企业微信时只记录“未配置”，不伪造发送成功。
            </Typography.Paragraph>
          </>
        )}
      </Drawer>
    </div>
  );
}

function RowChannels({ channels, notifications }: { channels?: NotificationChannels; notifications?: NotificationLog[] }) {
  return (
    <div className="section-row">
      <Card title="叫应通道">
        <Space wrap>
          {['Webhook', '短信'].map((name, index) => {
            const channel = index === 0 ? channels?.webhook : channels?.sms;
            const tag = <Tag color={channel?.configured ? 'success' : 'default'}>{channel?.configured ? '已配置' : '未配置'}</Tag>;
            return (
              <Card size="small" key={name} title={name} extra={tag}>
                <Typography.Text type="secondary">{channel?.configured ? '可用于通知' : '未启用，暂不能发送'}</Typography.Text>
              </Card>
            );
          })}
        </Space>
        <Typography.Title level={5}>最近叫应记录</Typography.Title>
        <Table
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={notifications || []}
          columns={[
            { title: '时间', dataIndex: 'created_at', render: (value: string) => formatBusinessTime(value) },
            { title: '通道', dataIndex: 'channel', render: (value: string) => enumLabel(value) },
            { title: '状态', dataIndex: 'status', render: (value: string) => enumLabel(value) },
            { title: '说明', dataIndex: 'error' },
          ]}
        />
      </Card>
    </div>
  );
}

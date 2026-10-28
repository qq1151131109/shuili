import { DownloadOutlined, PlusOutlined, SoundOutlined } from '@ant-design/icons';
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
  Switch,
  Table,
  Tag,
  Timeline,
  Typography,
  message,
} from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type Key } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, exportCsv, jsonBody } from '../../api/client';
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

type AlarmFilter = 'all' | 'unclosed' | 'open' | 'acked' | 'closed';
const alarmFilterLabels: Record<AlarmFilter, string> = {
  all: '全部状态', unclosed: '未闭环（未处置+已确认）', open: '未处置', acked: '已确认', closed: '已关闭',
};

function normalizeAlarmFilter(value: string | null): AlarmFilter {
  if (!value) return 'all';
  if (value === 'open,acked' || value === 'acked,open' || value === 'unclosed') return 'unclosed';
  if (value === 'open' || value === 'acked' || value === 'closed') return value;
  return 'all';
}

export function AlarmsPage() {
  const { siteId, stations } = useSite();
  const { user } = useAuth();
  const client = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [statusFilter, setStatusFilter] = useState<AlarmFilter>(() => normalizeAlarmFilter(searchParams.get('status')));
  const [selected, setSelected] = useState<Alarm | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Key[]>([]);
  const [ruleOpen, setRuleOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<AlarmRule | null>(null);
  const [ruleForm] = Form.useForm();
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem('ros_alarm_sound') === '1');
  const [olderAlarms, setOlderAlarms] = useState<Alarm[]>([]);
  const [olderNotifications, setOlderNotifications] = useState<NotificationLog[]>([]);
  const [loadingAlarms, setLoadingAlarms] = useState(false);
  const [loadingNotifications, setLoadingNotifications] = useState(false);
  const lastAlertRef = useRef('');
  const alarms = useQuery({ queryKey: ['alarms', siteId], queryFn: () => api<Alarm[]>(`/api/alarms?site_id=${siteId}&limit=100`), enabled: Boolean(siteId) });
  const stats = useQuery({ queryKey: ['alarm-stats', siteId], queryFn: () => api<AlarmStats>(`/api/alarms/stats?site_id=${siteId}`), enabled: Boolean(siteId) });
  const rules = useQuery({ queryKey: ['alarm-rules', siteId], queryFn: () => api<AlarmRule[]>(`/api/alarm-rules?site_id=${siteId}`), enabled: Boolean(siteId) });
  const notifications = useQuery({ queryKey: ['notifications', siteId], queryFn: () => api<NotificationLog[]>(`/api/notifications?site_id=${siteId}&limit=20`), enabled: Boolean(siteId) });
  const channels = useQuery({ queryKey: ['notification-channels', siteId], queryFn: () => api<NotificationChannels>(`/api/notifications/channels?site_id=${siteId}`), enabled: Boolean(siteId) });
  const manageable = can(user?.role, ['admin', 'manager']);
  const canAck = can(user?.role, ['admin', 'manager', 'inspector']);
  const rows = useMemo(() => [...(alarms.data || []), ...olderAlarms], [alarms.data, olderAlarms]);
  const filteredRows = useMemo(() => {
    if (statusFilter === 'all') return rows;
    if (statusFilter === 'unclosed') return rows.filter((row) => row.status === 'open' || row.status === 'acked');
    return rows.filter((row) => row.status === statusFilter);
  }, [rows, statusFilter]);

  function changeStatusFilter(value: AlarmFilter) {
    setStatusFilter(value);
    setSearchParams(value === 'all' ? {} : { status: value === 'unclosed' ? 'open,acked' : value }, { replace: true });
  }

  const focusId = searchParams.get('focus');
  useEffect(() => {
    if (!focusId || !alarms.data) return;
    const target = [...(alarms.data || []), ...olderAlarms].find((row) => row.id === Number(focusId));
    if (!target) return;
    setSelected(target);
    const next = new URLSearchParams(searchParams);
    next.delete('focus');
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, alarms.data]);
  const notificationRows = useMemo(() => [...(notifications.data || []), ...olderNotifications], [notifications.data, olderNotifications]);

  useEffect(() => {
    setOlderAlarms([]);
    setOlderNotifications([]);
  }, [siteId]);

  async function loadMoreAlarms() {
    const last = rows.at(-1);
    if (!last) return;
    setLoadingAlarms(true);
    try {
      const page = await api<Alarm[]>(`/api/alarms?site_id=${siteId}&before_id=${last.id}&limit=100`);
      setOlderAlarms((current) => [...current, ...page]);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载更多失败');
    } finally {
      setLoadingAlarms(false);
    }
  }

  async function loadMoreNotifications() {
    const last = notificationRows.at(-1);
    if (!last) return;
    setLoadingNotifications(true);
    try {
      const page = await api<NotificationLog[]>(`/api/notifications?site_id=${siteId}&before_id=${last.id}&limit=20`);
      setOlderNotifications((current) => [...current, ...page]);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载更多失败');
    } finally {
      setLoadingNotifications(false);
    }
  }

  useEffect(() => {
    if (!soundOn) return;
    const critical = rows.filter((row) => row.status === 'open' && row.level <= 2);
    const key = critical.map((row) => row.id).join(',');
    if (!key || key === lastAlertRef.current) return;
    lastAlertRef.current = key;
    try {
      const context = new AudioContext();
      [0, 0.35].forEach((delay) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = 880;
        gain.gain.value = 0.08;
        oscillator.connect(gain).connect(context.destination);
        oscillator.start(context.currentTime + delay);
        oscillator.stop(context.currentTime + delay + 0.18);
      });
      window.setTimeout(() => void context.close(), 1200);
    } catch {
      // 浏览器禁止自动播放时保持静默，界面仍有红色标识。
    }
  }, [rows, soundOn]);

  async function refresh() {
    setOlderAlarms([]);
    setOlderNotifications([]);
    await Promise.all([
      client.invalidateQueries({ queryKey: ['alarms', siteId] }),
      client.invalidateQueries({ queryKey: ['overview', siteId] }),
      client.invalidateQueries({ queryKey: ['overview-alarms', siteId] }),
      client.invalidateQueries({ queryKey: ['alarm-stats', siteId] }),
      client.invalidateQueries({ queryKey: ['notifications', siteId] }),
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

  async function batch(action: 'ack' | 'close') {
    const targets = rows.filter((row) => selectedKeys.includes(row.id) && (action === 'ack' ? row.status === 'open' : row.status !== 'closed'));
    if (!targets.length) {
      message.info(action === 'ack' ? '所选预警中没有未处置记录' : '所选预警中没有可关闭记录');
      return;
    }
    for (const row of targets) {
      try {
        await api(`/api/alarms/${row.id}/${action}`, { method: 'POST', body: action === 'close' ? jsonBody({ note: '批量关闭' }) : undefined });
      } catch (error) {
        message.error(`预警 #${row.id} 处理失败：${error instanceof Error ? error.message : '未知错误'}`);
      }
    }
    message.success(`已处理 ${targets.length} 条预警`);
    setSelectedKeys([]);
    await refresh();
  }

  function openRule(rule?: AlarmRule) {
    setEditingRule(rule || null);
    ruleForm.resetFields();
    ruleForm.setFieldsValue(rule || { metric: 'water_level', operator: 'ge', level: 3, rule_type: 'threshold', cooldown_minutes: 30, enabled: true });
    setRuleOpen(true);
  }

  async function saveRule(values: Record<string, unknown>) {
    try {
      if (editingRule) {
        await api(`/api/alarm-rules/${editingRule.id}`, { method: 'PATCH', body: jsonBody(values) });
        message.success('规则已更新');
      } else {
        await api('/api/alarm-rules', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) });
        message.success('规则已创建');
      }
      setRuleOpen(false);
      setEditingRule(null);
      await client.invalidateQueries({ queryKey: ['alarm-rules', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    }
  }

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
        extra={<Space wrap>
          <Button icon={<SoundOutlined />} type={soundOn ? 'primary' : 'default'} onClick={() => { const next = !soundOn; setSoundOn(next); localStorage.setItem('ros_alarm_sound', next ? '1' : '0'); }}>{soundOn ? '声音提醒已开' : '开启声音提醒'}</Button>
          <Button icon={<DownloadOutlined />} onClick={() => exportCsv('预警列表.csv', ['级别', '内容', '触发值', '触发时间', '状态', '升级次数'], filteredRows.map((row) => [levelMeta[row.level]?.label || row.level, row.message, row.value, formatBusinessTime(row.triggered_at), statusMeta[row.status]?.label || row.status, row.escalation_count || 0]))}>导出 CSV</Button>
          {manageable && <Button type="primary" icon={<PlusOutlined />} onClick={() => openRule()}>新增规则</Button>}
        </Space>}
      />
      <div className="alarm-summary">
        {summary.map((item) => (
          <div className="alarm-summary-item" key={item.label}>
            <span>{item.label}</span>
            <strong style={{ color: item.value ? item.color : undefined }}>{item.value}</strong>
          </div>
        ))}
      </div>
      <Card
        title={<Space>预警列表 <Tag color="red">{rows.filter((item) => item.status !== 'closed').length} 未闭环</Tag></Space>}
        extra={<Space><Select<AlarmFilter> size="small" style={{ minWidth: 190 }} value={statusFilter} onChange={changeStatusFilter} options={Object.entries(alarmFilterLabels).map(([value, label]) => ({ value: value as AlarmFilter, label }))} />{manageable && <><Button size="small" disabled={!selectedKeys.length} onClick={() => void batch('ack')}>批量确认</Button><Button size="small" danger disabled={!selectedKeys.length} onClick={() => void batch('close')}>批量关闭</Button></>}{rows.length >= 100 && <Button size="small" loading={loadingAlarms} onClick={() => void loadMoreAlarms()}>加载更多</Button>}</Space>}
      >
        <Table
          rowKey="id"
          loading={alarms.isLoading}
          dataSource={filteredRows}
          onRow={(record) => ({ onClick: () => setSelected(record) })}
          rowClassName="clickable-row"
          rowSelection={{ selectedRowKeys: selectedKeys, onChange: (keys) => setSelectedKeys(keys) }}
          locale={{ emptyText: statusFilter === 'all' ? '暂无预警记录' : `当前筛选（${alarmFilterLabels[statusFilter]}）下暂无预警` }}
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
        <Card title={`预警规则 ${rules.data?.length || 0} 条`} extra={manageable && <Button size="small" icon={<PlusOutlined />} onClick={() => openRule()}>新增规则</Button>}>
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
              { title: '启用', dataIndex: 'enabled', width: 90, render: (value: boolean, row) => <Switch size="small" checked={value} disabled={!manageable} onChange={(checked) => void api(`/api/alarm-rules/${row.id}`, { method: 'PATCH', body: jsonBody({ enabled: checked }) }).then(() => client.invalidateQueries({ queryKey: ['alarm-rules', siteId] })).catch((error) => message.error(error instanceof Error ? error.message : '更新失败'))} /> },
              ...(manageable ? [{ title: '操作', width: 90, render: (_value: unknown, row: AlarmRule) => <Button type="link" onClick={() => openRule(row)}>编辑</Button> }] : []),
            ]}
          />
        </Card>
      </div>

      <RowChannels channels={channels.data} notifications={notificationRows} onLoadMore={notificationRows.length >= 20 ? () => void loadMoreNotifications() : undefined} loadingMore={loadingNotifications} onRetry={async (id) => { try { await api(`/api/notifications/${id}/retry`, { method: 'POST' }); message.success('已重新发送'); await refresh(); } catch (error) { message.error(error instanceof Error ? error.message : '重试失败'); } }} />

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

      <Modal title={editingRule ? '编辑预警规则' : '新增预警规则'} open={ruleOpen} onCancel={() => { setRuleOpen(false); setEditingRule(null); }} onOk={() => void ruleForm.submit()} okText="保存" width={560}>
        <Form form={ruleForm} layout="vertical" onFinish={saveRule}>
          <Form.Item name="name" label="规则名称" rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="station_id" label="测站" rules={[{ required: true }]}><Select disabled={Boolean(editingRule)} options={stations.map((item: Station) => ({ value: item.id, label: item.name }))} /></Form.Item>
          <Form.Item name="metric" label="指标" rules={[{ required: true }]}><Input /></Form.Item>
          <Space size={12} style={{ display: 'flex' }}>
            <Form.Item name="operator" label="比较符"><Select style={{ width: 120 }} options={[{ value: 'ge', label: '≥' }, { value: 'gt', label: '>' }, { value: 'le', label: '≤' }, { value: 'lt', label: '<' }, { value: 'outside', label: '区间外' }, { value: 'inside', label: '区间内' }]} /></Form.Item>
            <Form.Item name="threshold_a" label="阈值" rules={[{ required: true }]}><InputNumber style={{ width: 140 }} /></Form.Item>
            <Form.Item name="threshold_b" label="上限（区间）"><InputNumber style={{ width: 140 }} /></Form.Item>
          </Space>
          <Space size={12} style={{ display: 'flex' }}>
            <Form.Item name="level" label="级别"><Select style={{ width: 120 }} options={[1, 2, 3, 4].map((value) => ({ value, label: levelMeta[value].label }))} /></Form.Item>
            <Form.Item name="rule_type" label="规则类型"><Select style={{ width: 140 }} options={[{ value: 'threshold', label: '阈值' }, { value: 'rate', label: '变化率' }, { value: 'trend', label: '趋势' }, { value: 'forecast', label: '外推' }, { value: 'compound', label: '复合' }]} /></Form.Item>
            <Form.Item name="cooldown_minutes" label="冷却（分钟）"><InputNumber min={0} style={{ width: 140 }} /></Form.Item>
          </Space>
          <Form.Item name="message_template" label="消息模板"><Input placeholder="{station} {metric} 触发预警：{value}" /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

function RowChannels({ channels, notifications, onRetry, onLoadMore, loadingMore }: { channels?: NotificationChannels; notifications?: NotificationLog[]; onRetry: (id: number) => Promise<void>; onLoadMore?: () => void; loadingMore?: boolean }) {
  return (
    <div className="section-row">
      <Card title="叫应通道">
        <Space wrap>
          {['Webhook', '短信', '语音电话'].map((name, index) => {
            const channel = index === 0 ? channels?.webhook : index === 1 ? channels?.sms : channels?.voice;
            const tag = <Tag color={channel?.configured ? 'success' : 'default'}>{channel?.configured ? '已配置' : '未配置'}</Tag>;
            return (
              <Card size="small" key={name} title={name} extra={tag}>
                <Typography.Text type="secondary">{channel?.configured ? '可用于通知' : (channel as { reason?: string } | undefined)?.reason || '未启用，暂不能发送'}</Typography.Text>
              </Card>
            );
          })}
        </Space>
        <Typography.Title level={5}>最近叫应记录</Typography.Title>
        {onLoadMore && <Button size="small" loading={loadingMore} onClick={onLoadMore} style={{ marginBottom: 8 }}>加载更早记录</Button>}
        <Table
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={notifications || []}
          columns={[
            { title: '时间', dataIndex: 'created_at', render: (value: string) => formatBusinessTime(value) },
            { title: '通道', dataIndex: 'channel', render: (value: string) => enumLabel(value) },
            { title: '状态', dataIndex: 'status', render: (value: string) => <Tag color={value === 'sent' ? 'success' : value === 'failed' ? 'error' : 'default'}>{enumLabel(value)}</Tag> },
            { title: '说明', dataIndex: 'error', render: (value: string) => value || '—' },
            { title: '操作', width: 80, render: (_value: unknown, row: NotificationLog) => row.status === 'failed' ? <Button size="small" type="link" onClick={() => void onRetry(row.id)}>重试</Button> : null },
          ]}
        />
      </Card>
    </div>
  );
}

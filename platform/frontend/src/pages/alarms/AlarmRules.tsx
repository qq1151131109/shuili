import { Alert, Button, Card, Form, Input, InputNumber, Modal, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api, jsonBody } from '../../api/client';
import type { Station } from '../../types/api';
import { enumLabel } from '../../utils/display';
import { comparisonOptions, describeRule, errorText, intervalError, levelMeta, POLL_INTERVAL, rulePayload, type WorkbenchRule } from './helpers';
import { QueryFailure } from './NotificationRecords';

export function AlarmRules({ siteId, stations, manageable }: { siteId: number | null; stations: Station[]; manageable: boolean }) {
  const client = useQueryClient();
  const rules = useQuery({ queryKey: ['alarm-rules', siteId], queryFn: ({ signal }) => api<WorkbenchRule[]>(`/api/alarm-rules?site_id=${siteId}`, { signal }), enabled: Boolean(siteId), refetchInterval: POLL_INTERVAL });
  const [editing, setEditing] = useState<WorkbenchRule | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState<string>();
  const [form] = Form.useForm();
  const kind = Form.useWatch('rule_type', form) as string | undefined;
  const operator = Form.useWatch('operator', form) as string | undefined;
  const stationId = Form.useWatch('station_id', form) as number | undefined;
  const station = stations.find((item) => item.id === stationId);
  const unit = station?.unit || '';
  const rate = kind === 'rate' || kind === 'trend';
  function edit(rule?: WorkbenchRule) {
    setError(undefined); setEditing(rule || null); form.resetFields();
    form.setFieldsValue(rule || { operator: 'ge', level: 3, rule_type: 'threshold', cooldown_minutes: 30, enabled: true, window_minutes: 60, trend_points: 6, lead_minutes: 60, rate_operator: 'ge', escalate_minutes: 0, suppress_lower: true });
    setOpen(true);
  }
  async function save(values: Record<string, unknown>) {
    if (busy.current || !manageable) return;
    busy.current = true; setSaving(true); setError(undefined);
    try {
      await api(editing ? `/api/alarm-rules/${editing.id}` : '/api/alarm-rules', { method: editing ? 'PATCH' : 'POST', body: jsonBody(rulePayload(values, Boolean(editing), siteId)) });
      setOpen(false); setEditing(null); await client.invalidateQueries({ queryKey: ['alarm-rules', siteId] });
    } catch (cause) { setError(errorText(cause)); }
    finally { busy.current = false; setSaving(false); }
  }
  const ruleStation = (rule: WorkbenchRule) => stations.find((item) => item.id === rule.station_id);
  const ruleUnit = (rule: WorkbenchRule) => ruleStation(rule)?.unit || stations.find((item) => item.metric === rule.metric)?.unit || '';
  return <Card title="规则配置" extra={manageable && <Button type="primary" onClick={() => edit()}>新增规则</Button>}>
    <QueryFailure label="规则查询" query={rules} />
    {!open && error && <Alert type="error" message={error} showIcon />}
    <Typography.Paragraph type="secondary">规则指标随测站自动确定；外推预警为非专业洪水预报，不得作为调度依据。</Typography.Paragraph>
    <div className="alarm-desktop-table"><Table<WorkbenchRule> rowKey="id" loading={rules.isLoading} dataSource={rules.data || []} scroll={{ x: 950 }} columns={[
      { title: '规则 / 测站', render: (_: unknown, row) => <>{row.name}<div>{row.station_id ? ruleStation(row)?.name || `测站 #${row.station_id}` : '全库适用测站'}</div></> },
      { title: '指标', render: (_: unknown, row) => ruleStation(row)?.metric_label || enumLabel(row.metric) },
      { title: '完整业务条件', render: (_: unknown, row) => describeRule(row, ruleUnit(row)) },
      { title: '级别', dataIndex: 'level', render: (value: number) => <Tag color={levelMeta[value]?.color}>{levelMeta[value]?.label}</Tag> },
      { title: '状态', dataIndex: 'enabled', render: (value: boolean) => value ? '已启用' : '已停用' },
      ...(manageable ? [{ title: '操作', render: (_: unknown, row: WorkbenchRule) => <Button onClick={() => edit(row)}>编辑</Button> }] : []),
    ]} /></div>
    <div className="alarm-mobile-list">{rules.data?.map((row) => <Card size="small" key={row.id} className="alarm-mobile-card">
      <Space wrap><strong>{row.name}</strong><Tag color={levelMeta[row.level]?.color}>{levelMeta[row.level]?.label}</Tag><Tag>{row.enabled ? '已启用' : '已停用'}</Tag></Space>
      <div>{ruleStation(row)?.name || (row.station_id ? `测站 #${row.station_id}` : '全库适用测站')} · {enumLabel(row.metric)}</div>
      <Typography.Paragraph>{describeRule(row, ruleUnit(row))}</Typography.Paragraph>{manageable && <Button onClick={() => edit(row)}>编辑</Button>}
    </Card>)}{rules.data?.length === 0 && <Typography.Text>暂无规则</Typography.Text>}</div>
    <Modal title={editing ? '编辑预警规则' : '新增预警规则'} open={open} onCancel={() => { if (!saving) setOpen(false); }} onOk={() => form.submit()} confirmLoading={saving} okText="保存" width={620} destroyOnClose>
      {error && <Alert type="error" showIcon message={error} />}
      <Form form={form} layout="vertical" onFinish={(values) => void save(values)}>
        <Form.Item name="name" label="规则名称" rules={[{ required: true, whitespace: true, message: '请输入规则名称' }]}><Input maxLength={128} /></Form.Item>
        <Form.Item name="station_id" label="测站" rules={editing ? [] : [{ required: true, message: '请选择测站' }]}><Select disabled={Boolean(editing)} options={stations.map((item) => ({ value: item.id, label: item.name }))} onChange={(id: number) => form.setFieldValue('metric', stations.find((item) => item.id === id)?.metric)} /></Form.Item>
        <Form.Item name="metric" label={`指标（随测站确定${unit ? `，${unit}` : ''}）`} rules={[{ required: true, message: '请选择具有指标的测站' }]}><Input disabled /></Form.Item>
        <div className="alarm-rule-grid">
          <Form.Item name="rule_type" label="规则类型" rules={[{ required: true }]}><Select options={[{ value: 'threshold', label: '阈值' }, { value: 'rate', label: '变化率' }, { value: 'trend', label: '趋势' }, { value: 'forecast', label: '外推' }, { value: 'compound', label: '复合' }]} /></Form.Item>
          <Form.Item name="operator" label="比较符" rules={[{ required: true }]}><Select options={comparisonOptions} /></Form.Item>
          <Form.Item name="threshold_a" label={`阈值 / 区间下限（${unit || '指标单位'}${rate ? '/小时' : ''}）`} rules={[{ required: true, message: '请输入阈值' }]}><InputNumber style={{ width: '100%' }} /></Form.Item>
          {['inside', 'outside'].includes(operator || '') && <Form.Item name="threshold_b" label="区间上限" dependencies={['threshold_a', 'operator']} rules={[({ getFieldValue }) => ({ validator: (_, value) => { const reason = intervalError(getFieldValue('operator'), getFieldValue('threshold_a'), value); return reason ? Promise.reject(new Error(reason)) : Promise.resolve(); } })]}><InputNumber style={{ width: '100%' }} /></Form.Item>}
          {['rate', 'forecast', 'compound'].includes(kind || '') && <Form.Item name="window_minutes" label="统计窗口（分钟）" rules={[{ required: true }]}><InputNumber min={1} max={10080} precision={0} style={{ width: '100%' }} /></Form.Item>}
          {kind === 'trend' && <Form.Item name="trend_points" label="历史趋势点数" rules={[{ required: true }]}><InputNumber min={3} max={100} precision={0} style={{ width: '100%' }} /></Form.Item>}
          {kind === 'forecast' && <Form.Item name="lead_minutes" label="预见期（分钟）" rules={[{ required: true }]}><InputNumber min={1} max={1440} precision={0} style={{ width: '100%' }} /></Form.Item>}
          {kind === 'compound' && <>
            <Form.Item name="rate_operator" label="变化率比较符" rules={[{ required: true }]}><Select options={comparisonOptions.filter((item) => !['inside', 'outside'].includes(item.value))} /></Form.Item>
            <Form.Item name="rate_threshold" label={`变化率阈值（${unit || '指标单位'}/小时）`} rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} /></Form.Item>
          </>}
          <Form.Item name="level" label="预警级别" rules={[{ required: true }]}><Select options={[1, 2, 3, 4].map((value) => ({ value, label: levelMeta[value].label }))} /></Form.Item>
          <Form.Item name="cooldown_minutes" label="冷却时间（分钟）" rules={[{ required: true }]}><InputNumber min={0} max={10080} precision={0} style={{ width: '100%' }} /></Form.Item>
          <Form.Item name="escalate_minutes" label="未确认升级通知（分钟，0禁用）" rules={[{ required: true }]}><InputNumber min={0} max={1440} precision={0} style={{ width: '100%' }} /></Form.Item>
        </div>
        {kind === 'forecast' && <Alert type="warning" message="非专业洪水预报，不得作为调度依据" showIcon />}
        <Form.Item name="enabled" label="启用规则" valuePropName="checked"><Switch /></Form.Item>
        <Form.Item name="suppress_lower" label="抑制低等级重复预警" valuePropName="checked"><Switch /></Form.Item>
        <Form.Item name="message_template" label="消息模板"><Input placeholder="{station} {metric} 触发预警：{value}" /></Form.Item>
      </Form>
    </Modal>
  </Card>;
}

import { CheckCircleOutlined, DownloadOutlined, PhoneOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, DatePicker, Descriptions, Form, Input, Modal, Row, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs, { type Dayjs } from 'dayjs';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, exportCsv, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { QueryFailureText } from '../../components/QueryState';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { formatBusinessTime } from '../../utils/display';

type Shift = {
  id: number;
  shift_date: string;
  shift_type: string;
  leader: string;
  leader_phone: string;
  members: string;
  status: string;
  handover_note: string;
  incoming_note: string;
  started_at: string | null;
  ended_at: string | null;
};

type Callout = {
  id: number;
  alarm_id: number | null;
  person_name: string;
  person_role: string;
  phone: string;
  channel: string;
  notified_at: string;
  answered: boolean;
  answered_at: string | null;
  answer_method: string;
  note: string;
  recorded_by: string;
};

type DutySummary = {
  today_shifts: Shift[];
  on_duty: Shift[];
  callout_notified: number;
  callout_answered: number;
  callout_rate: number | null;
  callout_days: number;
  note: string;
};

type AlarmRow = { id: number; message: string; level: number; status: string; triggered_at: string };

const SHIFT_TYPES: Record<string, string> = { day: '白班', night: '夜班', full: '全天' };
const SHIFT_STATUS: Record<string, { text: string; color: string }> = {
  planned: { text: '待值班', color: 'default' },
  on_duty: { text: '在岗', color: 'processing' },
  handed_over: { text: '已交接', color: 'success' },
};
const CHANNELS: Record<string, string> = { phone: '电话', sms: '短信', voice: '语音电话', wecom: '企业微信' };
const ANSWER_METHODS: Record<string, string> = { callback: '电话回拨', sms_reply: '短信回复', in_person: '当面确认', wecom_reply: '企业微信回复', other: '其他方式' };

export function DutyPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canManage = user?.role === 'admin' || user?.role === 'manager';
  const canCallout = user?.role !== 'viewer';
  const [shiftOpen, setShiftOpen] = useState(false);
  const [handover, setHandover] = useState<Shift | null>(null);
  const [calloutOpen, setCalloutOpen] = useState(false);
  const [answering, setAnswering] = useState<Callout | null>(null);
  const [params, setParams] = useSearchParams();
  const [shiftForm] = Form.useForm();
  const [handoverForm] = Form.useForm();
  const [calloutForm] = Form.useForm();
  const [answerForm] = Form.useForm();
  const linkedAlarmId = Number(params.get('callout_alarm') || 0) || null;

  const summary = useQuery({ queryKey: ['duty-summary', siteId], queryFn: () => api<DutySummary>(`/api/duty/summary?site_id=${siteId}`), enabled: Boolean(siteId) });
  const shifts = useQuery({ queryKey: ['duty-shifts', siteId], queryFn: () => api<Shift[]>(`/api/duty/shifts?site_id=${siteId}&limit=60`), enabled: Boolean(siteId) });
  const callouts = useQuery({ queryKey: ['duty-callouts', siteId], queryFn: () => api<Callout[]>(`/api/duty/callouts?site_id=${siteId}&days=30`), enabled: Boolean(siteId) });
  const alarms = useQuery({ queryKey: ['duty-alarms', siteId], queryFn: () => api<AlarmRow[]>(`/api/alarms?site_id=${siteId}&status=open,acked&limit=20`), enabled: Boolean(siteId) });
  const linkedAlarm = useQuery({ queryKey: ['duty-linked-alarm', siteId, linkedAlarmId], enabled: Boolean(siteId && linkedAlarmId), queryFn: () => api<AlarmRow>(`/api/alarms/${linkedAlarmId}`) });

  // 从预警页“登记叫应”跳转过来时，直接带出关联预警并打开登记框。
  useEffect(() => {
    if (!linkedAlarmId || !linkedAlarm.data) return;
    calloutForm.resetFields();
    calloutForm.setFieldsValue({ channel: 'phone', alarm_id: linkedAlarmId });
    setCalloutOpen(true);
    const next = new URLSearchParams(params);
    next.delete('callout_alarm');
    setParams(next, { replace: true });
  }, [linkedAlarmId, linkedAlarm.data, calloutForm, params, setParams]);

  const alarmOptions = useMemo(() => {
    const options = (alarms.data || []).map((item) => ({ value: item.id, label: `#${item.id} ${item.message}` }));
    const linked = linkedAlarm.data;
    if (linked && !options.some((item) => item.value === linked.id)) {
      options.unshift({ value: linked.id, label: `#${linked.id} ${linked.message}` });
    }
    return options;
  }, [alarms.data, linkedAlarm.data]);

  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['duty-summary', siteId] }),
      qc.invalidateQueries({ queryKey: ['duty-shifts', siteId] }),
      qc.invalidateQueries({ queryKey: ['duty-callouts', siteId] }),
    ]);
  }

  const createShift = useMutation({
    mutationFn: (values: Record<string, unknown>) => api('/api/duty/shifts', {
      method: 'POST',
      body: jsonBody({ site_id: siteId, ...values, shift_date: (values.shift_date as Dayjs).format('YYYY-MM-DD') }),
    }),
    onSuccess: async () => {
      message.success('值班安排已登记');
      setShiftOpen(false);
      shiftForm.resetFields();
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '登记失败'),
  });

  const handoverShift = useMutation({
    mutationFn: ({ id, handover_note, incoming_note }: { id: number; handover_note: string; incoming_note: string }) =>
      api(`/api/duty/shifts/${id}/handover`, { method: 'POST', body: jsonBody({ handover_note, incoming_note }) }),
    onSuccess: async () => {
      message.success('交接班已登记');
      setHandover(null);
      handoverForm.resetFields();
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '交接失败'),
  });

  const createCallout = useMutation({
    mutationFn: (values: Record<string, unknown>) => api('/api/duty/callouts', {
      method: 'POST',
      body: jsonBody({ site_id: siteId, ...values }),
    }),
    onSuccess: async () => {
      message.success('叫应记录已登记，收到回复后请补登应答');
      setCalloutOpen(false);
      calloutForm.resetFields();
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '登记失败'),
  });

  const answerCallout = useMutation({
    mutationFn: ({ id, ...values }: { id: number; note: string; answer_method: string; answered_at: string }) =>
      api(`/api/duty/callouts/${id}/answer`, { method: 'POST', body: jsonBody(values) }),
    onSuccess: async () => {
      message.success('应答已登记');
      setAnswering(null);
      answerForm.resetFields();
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '登记失败'),
  });

  const today = summary.data?.today_shifts || [];
  const onDuty = summary.data?.on_duty || [];
  const rate = summary.data?.callout_rate;
  const unanswered = (summary.data?.callout_notified || 0) - (summary.data?.callout_answered || 0);
  const shiftRows = shifts.data || [];
  const calloutRows = callouts.data || [];

  return (
    <div className="page-wrap">
      <PageHeader
        title="值班交接"
        description="值班安排、交接班与叫应台账；通知发出不等于应答，叫应率按人工登记结果计算"
        extra={canManage && <Space wrap>
          <Button icon={<PlusOutlined />} onClick={() => { shiftForm.setFieldsValue({ shift_date: dayjs(), shift_type: 'day', status: 'on_duty', leader: '', leader_phone: '', members: '' }); setShiftOpen(true); }}>安排值班</Button>
          <Button type="primary" icon={<PhoneOutlined />} onClick={() => { calloutForm.resetFields(); calloutForm.setFieldsValue({ channel: 'phone' }); setCalloutOpen(true); }}>登记叫应</Button>
        </Space>}
      />

      {summary.isError ? <Alert type="error" showIcon message="值班与叫应信息加载失败" /> : (
        <Row gutter={[12, 12]}>
          <Col xs={12} xl={6}><Card size="small"><Statistic title="今日值班" value={today.length ? today.map((item) => item.leader).filter(Boolean).join('、') || '已安排' : '未安排'} valueStyle={{ fontSize: 20, color: today.length ? undefined : '#bd3d39' }} suffix={today.length ? `（${today.length} 班）` : undefined} /></Card></Col>
          <Col xs={12} xl={6}><Card size="small"><Statistic title="当前在岗" value={onDuty.length} suffix="班" valueStyle={{ color: onDuty.length ? undefined : '#d46b08' }} /></Card></Col>
          <Col xs={12} xl={6}><Card size="small"><Statistic title={`近 ${summary.data?.callout_days ?? 30} 天叫应率`} value={rate == null ? '暂无' : `${(rate * 100).toFixed(0)}%`} valueStyle={{ fontSize: 22 }} /></Card></Col>
          <Col xs={12} xl={6}><Card size="small"><Statistic title="未应答叫应" value={unanswered} suffix="条" valueStyle={{ color: unanswered > 0 ? '#bd3d39' : undefined }} /></Card></Col>
        </Row>
      )}

      {onDuty.length > 1 && (
        <Alert className="section-row" type="error" showIcon message={`存在 ${onDuty.length} 个在岗班次`} description="同一水库只能有一个在岗班次。请对历史班次点“交接班”补登交接事项。" />
      )}
      {onDuty.length > 0 && (
        <Card size="small" className="section-row" title="当前在岗">
          <Space wrap>
            {onDuty.map((item) => (
              <Tag key={item.id} color="processing" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{item.shift_date} · {SHIFT_TYPES[item.shift_type] || item.shift_type} · {item.leader || '未填带班'} {item.leader_phone ? `/ ${item.leader_phone}` : ''}{item.members ? ` · ${item.members}` : ''}</Tag>
            ))}
          </Space>
        </Card>
      )}

      <Card className="section-row" size="small" title={`值班与交接 ${shiftRows.length} 条`} extra={<Button icon={<DownloadOutlined />} onClick={() => exportCsv('值班记录.csv', ['日期', '班次', '带班领导', '电话', '值班人员', '状态', '交接事项'], shiftRows.map((row) => [row.shift_date, SHIFT_TYPES[row.shift_type] || row.shift_type, row.leader, row.leader_phone, row.members, SHIFT_STATUS[row.status]?.text || row.status, row.handover_note]))}>导出 CSV</Button>}>
        <QueryFailureText label="值班与交接" query={shifts} />
        <Table
          rowKey="id"
          size="small"
          loading={shifts.isLoading}
          dataSource={shiftRows}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          scroll={{ x: 900 }}
          columns={[
            { title: '日期', dataIndex: 'shift_date', width: 110 },
            { title: '班次', dataIndex: 'shift_type', width: 80, render: (value) => SHIFT_TYPES[value] || value },
            { title: '带班领导', dataIndex: 'leader', width: 128, render: (value, row) => (<><div>{value || '—'}</div>{row.leader_phone ? <Typography.Text type="secondary" style={{ fontSize: 12 }}>{row.leader_phone}</Typography.Text> : null}</>) },
            { title: '值班人员', dataIndex: 'members', render: (value) => value || '—' },
            { title: '状态', dataIndex: 'status', width: 90, render: (value) => <Tag color={SHIFT_STATUS[value]?.color}>{SHIFT_STATUS[value]?.text || value}</Tag> },
            { title: '开始 / 结束', width: 170, render: (_v, row) => (<><div>{row.started_at ? formatBusinessTime(row.started_at) : '—'}</div><Typography.Text type="secondary" style={{ fontSize: 12 }}>→ {row.ended_at ? formatBusinessTime(row.ended_at) : '进行中'}</Typography.Text></>) },
            ...(canManage ? [{
              title: '操作', width: 100, render: (_v: unknown, row: Shift) => row.status === 'handed_over'
                ? <Typography.Text type="secondary">已交接</Typography.Text>
                : <Button type="link" size="small" onClick={() => { handoverForm.resetFields(); setHandover(row); }}>交接班</Button>,
            }] : []),
          ]}
          expandable={{
            expandedRowRender: (row) => (
              <Descriptions column={2} size="small">
                <Descriptions.Item label="本班交接事项" span={2}>{row.handover_note || '—'}</Descriptions.Item>
                <Descriptions.Item label="下一班注意事项" span={2}>{row.incoming_note || '—'}</Descriptions.Item>
              </Descriptions>
            ),
          }}
          locale={{ emptyText: '尚未安排值班' }}
        />
      </Card>

      <Card className="section-row" size="small" title={`叫应台账 ${calloutRows.length} 条`} extra={<Space><Typography.Text type="secondary">{summary.data?.note || '叫应率＝已应答 ÷ 已通知'}</Typography.Text><Button icon={<DownloadOutlined />} onClick={() => exportCsv('叫应台账.csv', ['通知时间', '被叫应人', '岗位', '电话', '渠道', '应答', '应答时间', '方式'], calloutRows.map((row) => [formatBusinessTime(row.notified_at), row.person_name, row.person_role, row.phone, CHANNELS[row.channel] || row.channel, row.answered ? '已应答' : '未应答', row.answered_at ? formatBusinessTime(row.answered_at) : '', ANSWER_METHODS[row.answer_method] || row.answer_method]))}>导出 CSV</Button></Space>}>
        <QueryFailureText label="叫应台账" query={callouts} />
        <Table
          rowKey="id"
          size="small"
          loading={callouts.isLoading}
          dataSource={calloutRows}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          scroll={{ x: 956 }}
          columns={[
            { title: '通知时间', dataIndex: 'notified_at', width: 156, render: (value) => formatBusinessTime(value) },
            { title: '被叫应人', dataIndex: 'person_name', width: 92 },
            { title: '岗位', dataIndex: 'person_role', width: 106, render: (value) => value || '—' },
            { title: '电话', dataIndex: 'phone', width: 122, render: (value) => value || '—' },
            { title: '渠道', dataIndex: 'channel', width: 84, render: (value) => CHANNELS[value] || value },
            { title: '关联预警', dataIndex: 'alarm_id', width: 80, render: (value) => value ? `#${value}` : '—' },
            { title: '应答', dataIndex: 'answered', width: 176, render: (value, row) => value ? <Tag color="success">已应答 {row.answered_at ? formatBusinessTime(row.answered_at) : ''}{row.answer_method ? ` · ${ANSWER_METHODS[row.answer_method] || row.answer_method}` : ''}</Tag> : <Tag color="error">未应答</Tag> },
            
            ...(canCallout ? [{
              title: '操作', width: 100, render: (_v: unknown, row: Callout) => row.answered
                ? <Typography.Text type="secondary">—</Typography.Text>
                : <Button type="link" size="small" icon={<CheckCircleOutlined />} onClick={() => { answerForm.setFieldsValue({ answered_at: dayjs(), answer_method: 'callback', note: '' }); setAnswering(row); }}>登记应答</Button>,
            }] : []),
          ]}
          expandable={{ expandedRowRender: (row) => <Typography.Paragraph type="secondary">登记人：{row.recorded_by || '—'}；备注：{row.note || '未填写备注'}</Typography.Paragraph> }}
          locale={{ emptyText: '暂无叫应记录' }}
        />
      </Card>

      <Typography.Paragraph type="secondary" className="boundary-note">
        短信、语音或企业微信发送记录只证明通知已发出；值班人员必须补登对方是否应答。未配置通知通道时不会生成发送记录，也不会显示为已叫应。
      </Typography.Paragraph>

      <Modal title="安排值班" open={shiftOpen} onCancel={() => setShiftOpen(false)} onOk={() => void shiftForm.submit()} okText="保存" confirmLoading={createShift.isPending} destroyOnClose>
        <Form form={shiftForm} layout="vertical" onFinish={(values) => createShift.mutate(values)}>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="shift_date" label="日期" rules={[{ required: true }]}><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={8}><Form.Item name="shift_type" label="班次" rules={[{ required: true }]}><Select options={Object.entries(SHIFT_TYPES).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
            <Col span={8}><Form.Item name="status" label="状态" rules={[{ required: true }]}><Select options={Object.entries(SHIFT_STATUS).map(([value, label]) => ({ value, label: label.text }))} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="leader" label="带班领导" rules={[{ required: true, message: '请填写带班领导' }]}><Input /></Form.Item></Col>
            <Col span={12}><Form.Item name="leader_phone" label="联系电话"><Input /></Form.Item></Col>
          </Row>
          <Form.Item name="members" label="值班人员"><Input placeholder="例如：王强（带班）、赵敏（巡查）" /></Form.Item>
        </Form>
      </Modal>

      <Modal title="交接班" open={Boolean(handover)} onCancel={() => setHandover(null)} onOk={() => void handoverForm.submit()} okText="完成交接" confirmLoading={handoverShift.isPending} destroyOnClose>
        <Typography.Paragraph type="secondary">{handover ? `${handover.shift_date} · ${SHIFT_TYPES[handover.shift_type] || handover.shift_type} · ${handover.leader || '未填带班'}` : ''}</Typography.Paragraph>
        <Form form={handoverForm} layout="vertical" onFinish={(values) => handover && handoverShift.mutate({ id: handover.id, handover_note: values.handover_note, incoming_note: values.incoming_note || '' })}>
          <Form.Item name="handover_note" label="本班交接事项" rules={[{ required: true, message: '请填写本班交接事项' }]}><Input.TextArea rows={3} placeholder="设备、水情、预警、巡检、待办等" /></Form.Item>
          <Form.Item name="incoming_note" label="下一班注意事项"><Input.TextArea rows={2} placeholder="需要下一班重点跟踪的事项" /></Form.Item>
        </Form>
      </Modal>

      <Modal title="登记叫应" open={calloutOpen} onCancel={() => setCalloutOpen(false)} onOk={() => void calloutForm.submit()} okText="登记" confirmLoading={createCallout.isPending} destroyOnClose>
        <Alert type="info" showIcon className="section-row" message="先登记通知，收到回复后再登记应答；不要把“已发送”当作“已应答”。" />
        <Form form={calloutForm} layout="vertical" onFinish={(values) => createCallout.mutate(values)}>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="person_name" label="被叫应人" rules={[{ required: true, message: '请填写被叫应人' }]}><Input /></Form.Item></Col>
            <Col span={12}><Form.Item name="person_role" label="岗位"><Input placeholder="带班领导 / 巡查员 / 技术负责人" /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="phone" label="电话"><Input /></Form.Item></Col>
            <Col span={12}><Form.Item name="channel" label="渠道" rules={[{ required: true }]}><Select options={Object.entries(CHANNELS).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
          </Row>
          <Form.Item name="alarm_id" label="关联预警（可选）">
            <Select allowClear showSearch optionFilterProp="label" placeholder="选择本次叫应对应的预警" options={alarmOptions} />
          </Form.Item>
          <Form.Item name="note" label="备注"><Input.TextArea rows={2} /></Form.Item>
        </Form>
      </Modal>

      <Modal title="登记应答" open={Boolean(answering)} onCancel={() => setAnswering(null)} onOk={() => void answerForm.submit()} okText="保存应答" confirmLoading={answerCallout.isPending} destroyOnClose>
        <Typography.Paragraph type="secondary">{answering ? `${answering.person_name}${answering.phone ? ` · ${answering.phone}` : ''}；请如实登记对方答复方式和时间，不能只写“已应答”。` : ''}</Typography.Paragraph>
        <Form form={answerForm} layout="vertical" onFinish={(values) => answering && answerCallout.mutate({ id: answering.id, note: values.note || '', answer_method: values.answer_method, answered_at: (values.answered_at as Dayjs).format('YYYY-MM-DDTHH:mm:ss') })}>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="answer_method" label="应答方式" rules={[{ required: true, message: '请选择应答方式' }]}><Select options={Object.entries(ANSWER_METHODS).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
            <Col span={12}><Form.Item name="answered_at" label="应答时间" rules={[{ required: true, message: '请填写应答时间' }]}><DatePicker showTime style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Form.Item name="note" label="应答内容"><Input.TextArea rows={3} placeholder="例如：已收到，马上到岗；或：正在外地，请联络副值班。" /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

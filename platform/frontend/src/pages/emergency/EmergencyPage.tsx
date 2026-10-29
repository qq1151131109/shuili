import { AlertOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Descriptions, Form, Input, Modal, Row, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { QueryFailureText } from '../../components/QueryState';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import type { KnowledgeDocument } from '../../types/api';
import { formatBusinessTime } from '../../utils/display';

type EmergencyEvent = {
  id: number;
  title: string;
  event_type: string;
  level: string;
  status: string;
  source: string;
  alarm_id: number | null;
  alarm_message: string | null;
  command_lead: string;
  measures: string;
  started_at: string;
  started_by: string;
  closed_at: string | null;
  closed_by: string;
  review: string;
};

type EmergencySummary = {
  active: EmergencyEvent[];
  active_count: number;
  total: number;
  closed_30d: number;
  plan_count: number;
  plan_files: number;
  plan_records: number;
  plan_docs: number;
  drill_count: number;
  drill_files: number;
  drill_records: number;
  drill_docs: number;
  gaps: string[];
  note: string;
};

type ManagementRecord = {
  id: number;
  category: string;
  title: string;
  status: string;
  occurred_on: string | null;
  note: string;
  file_url: string;
  file_name?: string;
};

type AlarmRow = { id: number; message: string; level: number; status: string; triggered_at: string };

const EVENT_TYPES: Record<string, string> = { flood: '洪水', landslide: '滑坡', seepage: '渗漏', damage: '工程损坏', power: '供电中断', other: '其他' };
const LEVELS: Record<string, { text: string; color: string }> = {
  I: { text: 'Ⅰ级（特别重大）', color: 'red' },
  II: { text: 'Ⅱ级（重大）', color: 'volcano' },
  III: { text: 'Ⅲ级（较大）', color: 'gold' },
  IV: { text: 'Ⅳ级（一般）', color: 'blue' },
};
const STATUS: Record<string, { text: string; color: string }> = {
  active: { text: '响应中', color: 'processing' },
  closed: { text: '已结束', color: 'success' },
};

export function EmergencyPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canManage = user?.role === 'admin' || user?.role === 'manager';
  const [startOpen, setStartOpen] = useState(false);
  const [editing, setEditing] = useState<EmergencyEvent | null>(null);
  const [closing, setClosing] = useState<EmergencyEvent | null>(null);
  const [startForm] = Form.useForm();
  const [params, setParams] = useSearchParams();
  const linkedAlarmId = Number(params.get('start_alarm') || 0) || null;
  const [editForm] = Form.useForm();
  const [closeForm] = Form.useForm();

  const summary = useQuery({ queryKey: ['emergency-summary', siteId], queryFn: () => api<EmergencySummary>(`/api/emergency/summary?site_id=${siteId}`), enabled: Boolean(siteId) });
  const events = useQuery({ queryKey: ['emergency-events', siteId], queryFn: () => api<EmergencyEvent[]>(`/api/emergency/events?site_id=${siteId}&limit=100`), enabled: Boolean(siteId) });
  const records = useQuery({ queryKey: ['emergency-records', siteId], queryFn: () => api<ManagementRecord[]>(`/api/management-records?site_id=${siteId}`), enabled: Boolean(siteId) });
  const docs = useQuery({ queryKey: ['emergency-docs', siteId], queryFn: () => api<KnowledgeDocument[]>(`/api/knowledge/docs?site_id=${siteId}`), enabled: Boolean(siteId) });
  const alarms = useQuery({ queryKey: ['emergency-alarms', siteId], queryFn: () => api<AlarmRow[]>(`/api/alarms?site_id=${siteId}&status=open,acked&limit=20`), enabled: Boolean(siteId) });
  const linkedAlarm = useQuery({ queryKey: ['emergency-linked-alarm', siteId, linkedAlarmId], enabled: Boolean(siteId && linkedAlarmId), queryFn: () => api<AlarmRow>(`/api/alarms/${linkedAlarmId}`) });

  // 从预警页“启动应急响应”跳转过来：带出关联预警，但标题和级别仍需人工确认。
  useEffect(() => {
    if (!linkedAlarmId || !linkedAlarm.data) return;
    startForm.resetFields();
    startForm.setFieldsValue({
      event_type: 'flood', level: 'IV', command_lead: '', measures: '',
      alarm_id: linkedAlarmId,
      title: linkedAlarm.data.message.slice(0, 60),
    });
    setStartOpen(true);
    const next = new URLSearchParams(params);
    next.delete('start_alarm');
    setParams(next, { replace: true });
  }, [linkedAlarmId, linkedAlarm.data, startForm, params, setParams]);

  const alarmOptions = (() => {
    const options = (alarms.data || []).map((item) => ({ value: item.id, label: `#${item.id} ${item.message}` }));
    if (linkedAlarm.data && !options.some((item) => item.value === linkedAlarm.data!.id)) {
      options.unshift({ value: linkedAlarm.data.id, label: `#${linkedAlarm.data.id} ${linkedAlarm.data.message}` });
    }
    return options;
  })();

  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['emergency-summary', siteId] }),
      qc.invalidateQueries({ queryKey: ['emergency-events', siteId] }),
      qc.invalidateQueries({ queryKey: ['overview', siteId] }),
    ]);
  }

  const start = useMutation({
    mutationFn: (values: Record<string, unknown>) => api('/api/emergency/events', {
      method: 'POST',
      body: jsonBody({ site_id: siteId, ...values, source: values.alarm_id ? 'alarm' : values.source || 'manual' }),
    }),
    onSuccess: async () => {
      message.success('应急响应已启动并留痕');
      setStartOpen(false);
      startForm.resetFields();
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '启动失败'),
  });

  const update = useMutation({
    mutationFn: ({ id, ...values }: { id: number; command_lead: string; measures: string }) =>
      api(`/api/emergency/events/${id}`, { method: 'PATCH', body: jsonBody(values) }),
    onSuccess: async () => {
      message.success('处置措施已更新');
      setEditing(null);
      editForm.resetFields();
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '更新失败'),
  });

  const close = useMutation({
    mutationFn: ({ id, review }: { id: number; review: string }) =>
      api(`/api/emergency/events/${id}/close`, { method: 'POST', body: jsonBody({ review }) }),
    onSuccess: async () => {
      message.success('响应已结束，复盘已留痕');
      setClosing(null);
      closeForm.resetFields();
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '结束失败'),
  });

  const active = summary.data?.active || [];
  const rows = events.data || [];
  const materials = [
    ...(records.data || [])
      .filter((item) => ['plan', 'drill'].includes(item.category))
      .map((item) => ({
        key: `m-${item.id}`,
        kind: item.category === 'plan' ? '预案' : '演练',
        source: '管理台账',
        title: item.title,
        date: item.occurred_on,
        // 已登记但没有原件时按“缺失”显示，避免状态与附件列互相矛盾。
        status: item.file_url || item.status !== 'registered' ? item.status : 'missing',
        fileUrl: item.file_url,
        fileName: item.file_name,
      })),
    ...(docs.data || [])
      .filter((item) => ['plan', 'drill'].includes(item.category))
      .map((item) => ({
        key: `k-${item.id}`,
        kind: item.category === 'plan' ? '预案' : '演练',
        source: '知识库',
        title: item.title,
        // 知识库文档没有单独的发布日期，用登记时间作“登记日期”，不要用更新时间冒充。
        date: item.created_at?.slice(0, 10) || null,
        status: item.file_url ? 'registered' : 'missing',
        fileUrl: item.file_url || '',
        fileName: item.file_name,
      })),
  ];

  function openStart() {
    startForm.resetFields();
    startForm.setFieldsValue({ event_type: 'flood', level: 'IV', command_lead: '', measures: '' });
    setStartOpen(true);
  }

  return (
    <div className="page-wrap">
      <PageHeader
        title="应急响应"
        description="预案与演练就绪度、响应启动、处置措施、结束与复盘；平台只记录过程，不替代属地政府或防汛指挥机构决策"
        extra={canManage && <Button type="primary" icon={<PlusOutlined />} onClick={openStart}>启动响应</Button>}
      />

      {summary.isError ? <Alert type="error" showIcon message="应急响应信息加载失败" /> : (
        <>
          <Row gutter={[12, 12]}>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="当前响应中" value={summary.data?.active_count ?? 0} suffix="起" valueStyle={{ color: summary.data?.active_count ? '#bd3d39' : undefined }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="近 30 天结束" value={summary.data?.closed_30d ?? 0} suffix="起" /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="预案记录" value={summary.data?.plan_count ?? 0} suffix={`份 / 原件 ${summary.data?.plan_files ?? 0}`} valueStyle={{ fontSize: 22 }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="演练记录" value={summary.data?.drill_count ?? 0} suffix={`次 / 原件 ${summary.data?.drill_files ?? 0}`} valueStyle={{ fontSize: 22 }} /></Card></Col>
          </Row>

          <Alert className="section-row" type="warning" showIcon message="平台不自动启动或终止应急响应" description={summary.data?.note || '是否启动响应、如何处置由属地政府和防汛指挥机构按权限决定；平台只记录启动、处置和结束过程。'} />

          {active.length > 0 && (
            <Card className="section-row" size="small" title={`进行中的响应 ${active.length} 起`}>
              <QueryFailureText label="应急响应" query={events} />
              <Space direction="vertical" style={{ width: '100%' }} size={12}>
                {active.map((item) => (
                  <Card key={item.id} size="small" type="inner" title={<Space wrap><AlertOutlined style={{ color: '#bd3d39' }} /><span>{item.title}</span><Tag color={LEVELS[item.level]?.color}>{LEVELS[item.level]?.text || item.level}</Tag><Tag color="processing">响应中</Tag></Space>} extra={canManage && <Space>
                    <Button size="small" icon={<EditOutlined />} onClick={() => { editForm.setFieldsValue({ command_lead: item.command_lead, measures: item.measures }); setEditing(item); }}>更新措施</Button>
                    <Button size="small" danger onClick={() => { closeForm.resetFields(); setClosing(item); }}>结束响应</Button>
                  </Space>}>
                    <Descriptions size="small" column={{ xs: 1, sm: 2, xl: 4 }}>
                      <Descriptions.Item label="类型">{EVENT_TYPES[item.event_type] || item.event_type}</Descriptions.Item>
                      <Descriptions.Item label="指挥人员">{item.command_lead || '未填写'}</Descriptions.Item>
                      <Descriptions.Item label="启动时间">{formatBusinessTime(item.started_at)}</Descriptions.Item>
                      <Descriptions.Item label="启动人">{item.started_by || '—'}</Descriptions.Item>
                      <Descriptions.Item label="关联预警" span={4}>{item.alarm_id ? <span>#{item.alarm_id} {item.alarm_message || '（预警内容未提供）'}</span> : '未关联'}</Descriptions.Item>
                      <Descriptions.Item label="处置措施" span={4}>{item.measures || '未填写'}</Descriptions.Item>
                    </Descriptions>
                  </Card>
                ))}
              </Space>
            </Card>
          )}

          {summary.data?.gaps?.length ? (
            <Alert
              className="section-row"
              type="warning"
              showIcon
              message={`应急准备缺口 ${summary.data.gaps.length} 项`}
              description={<ul style={{ margin: 0, paddingLeft: 18 }}>{summary.data.gaps.map((gap) => <li key={gap}>{gap}</li>)}</ul>}
            />
          ) : null}

          <Card className="section-row" size="small" title={`预案与演练资料 ${materials.length} 份`}>
            <QueryFailureText label="预案与演练资料" query={records} />
            <QueryFailureText label="知识库预案" query={docs} />
            <Table
              rowKey="key"
              size="small"
              loading={records.isLoading || docs.isLoading}
              dataSource={materials}
              pagination={{ pageSize: 8, hideOnSinglePage: true }}
              columns={[
                { title: '类别', dataIndex: 'kind', width: 80, render: (value: string) => <Tag color={value === '预案' ? 'blue' : 'cyan'}>{value}</Tag> },
                { title: '名称', dataIndex: 'title' },
                { title: '来源', dataIndex: 'source', width: 100 },
                { title: '日期', dataIndex: 'date', width: 110, render: (value: string | null) => value || '—' },
                { title: '状态', dataIndex: 'status', width: 100, render: (value: string) => <Tag color={value === 'registered' ? 'success' : value === 'expired' ? 'warning' : 'error'}>{value === 'registered' ? '已登记' : value === 'expired' ? '已过期' : '缺失'}</Tag> },
                { title: '附件', dataIndex: 'fileUrl', width: 140, render: (value: string, row) => value ? <Typography.Link href={value} target="_blank" rel="noreferrer">{row.fileName || '查看附件'}</Typography.Link> : <Typography.Text type="secondary">未上传</Typography.Text> },
              ]}
              locale={{ emptyText: '尚未登记预案或演练资料' }}
            />
            <Typography.Paragraph type="secondary" className="boundary-note">预案和演练资料同时来自管理台账与知识库；未上传原件的显示“未上传”，不计为已具备。</Typography.Paragraph>
          </Card>

          <Card className="section-row" size="small" title={`响应记录 ${rows.length} 起`}>
            <QueryFailureText label="响应记录" query={events} />
            <Table
              rowKey="id"
              size="small"
              loading={events.isLoading}
              dataSource={rows}
              pagination={{ pageSize: 10, hideOnSinglePage: true }}
              scroll={{ x: 950 }}
              columns={[
                { title: '启动时间', dataIndex: 'started_at', width: 160, render: (value) => formatBusinessTime(value) },
                { title: '事件', dataIndex: 'title', ellipsis: true },
                { title: '类型', dataIndex: 'event_type', width: 100, render: (value) => EVENT_TYPES[value] || value },
                { title: '级别', dataIndex: 'level', width: 120, render: (value) => <Tag color={LEVELS[value]?.color}>{LEVELS[value]?.text || value}</Tag> },
                { title: '状态', dataIndex: 'status', width: 90, render: (value) => <Tag color={STATUS[value]?.color}>{STATUS[value]?.text || value}</Tag> },
                { title: '指挥', dataIndex: 'command_lead', width: 100, render: (value) => value || '—' },
                { title: '结束', width: 140, render: (_v, row) => row.closed_at ? `${row.closed_by || '—'} · ${formatBusinessTime(row.closed_at)}` : '—' },
                ...(canManage ? [{
                  title: '操作', width: 100, render: (_v: unknown, row: EmergencyEvent) => row.status === 'active'
                    ? <Button type="link" size="small" onClick={() => { closeForm.resetFields(); setClosing(row); }}>结束响应</Button>
                    : <Typography.Text type="secondary">已结束</Typography.Text>,
                }] : []),
              ]}
              expandable={{
                expandedRowRender: (row) => (
                  <Descriptions column={2} size="small">
                    <Descriptions.Item label="处置措施" span={2}>{row.measures || '—'}</Descriptions.Item>
                    <Descriptions.Item label="启动人">{row.started_by || '—'}</Descriptions.Item>
                    <Descriptions.Item label="来源">{row.source === 'alarm' ? '预警转入' : row.source === 'inspection' ? '巡检转入' : '人工启动'}</Descriptions.Item>
                    <Descriptions.Item label="结束复盘" span={2}>{row.review || '未结束或未填写复盘'}</Descriptions.Item>
                  </Descriptions>
                ),
              }}
              locale={{ emptyText: '尚未启动应急响应' }}
            />
          </Card>
        </>
      )}

      <Modal title="启动应急响应" open={startOpen} onCancel={() => setStartOpen(false)} onOk={() => void startForm.submit()} okText="启动并留痕" confirmLoading={start.isPending} width={620} destroyOnClose>
        <Alert type="info" showIcon className="section-row" message="启动前请确认响应级别和指挥人员；平台不自动判断是否达到响应条件。" />
        <Form form={startForm} layout="vertical" onFinish={(values) => start.mutate(values)}>
          <Form.Item name="title" label="事件名称" rules={[{ required: true, message: '请填写事件名称' }]}><Input placeholder="例如：强降雨过程Ⅲ级应急响应" /></Form.Item>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="event_type" label="类型" rules={[{ required: true }]}><Select options={Object.entries(EVENT_TYPES).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
            <Col span={8}><Form.Item name="level" label="响应级别" rules={[{ required: true }]}><Select options={Object.entries(LEVELS).map(([value, label]) => ({ value, label: label.text }))} /></Form.Item></Col>
            <Col span={8}><Form.Item name="command_lead" label="指挥人员"><Input /></Form.Item></Col>
          </Row>
          <Form.Item name="alarm_id" label="关联预警（可选）">
            <Select allowClear showSearch optionFilterProp="label" placeholder="选择触发本次响应的预警" options={alarmOptions} />
          </Form.Item>
          <Form.Item name="measures" label="处置措施"><Input.TextArea rows={3} placeholder="值班加密、巡查、闸门操作、下游通知等" /></Form.Item>
        </Form>
      </Modal>

      <Modal title="更新处置措施" open={Boolean(editing)} onCancel={() => setEditing(null)} onOk={() => void editForm.submit()} okText="保存" confirmLoading={update.isPending} destroyOnClose>
        <Typography.Paragraph type="secondary">{editing?.title}</Typography.Paragraph>
        <Form form={editForm} layout="vertical" onFinish={(values) => editing && update.mutate({ id: editing.id, command_lead: values.command_lead || '', measures: values.measures || '' })}>
          <Form.Item name="command_lead" label="指挥人员"><Input /></Form.Item>
          <Form.Item name="measures" label="处置措施"><Input.TextArea rows={4} /></Form.Item>
        </Form>
      </Modal>

      <Modal title="结束响应并复盘" open={Boolean(closing)} onCancel={() => setClosing(null)} onOk={() => void closeForm.submit()} okText="结束并留痕" confirmLoading={close.isPending} destroyOnClose>
        <Typography.Paragraph type="secondary">{closing ? `${closing.title} · ${LEVELS[closing.level]?.text || closing.level}` : ''}；请填写响应结束说明和复盘。</Typography.Paragraph>
        <Form form={closeForm} layout="vertical" onFinish={(values) => closing && close.mutate({ id: closing.id, review: values.review })}>
          <Form.Item name="review" label="结束说明与复盘" rules={[{ required: true, message: '请填写结束说明与复盘' }]}><Input.TextArea rows={4} placeholder="过程情况、处置结果、存在问题、整改事项" /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

import { Alert, Button, Card, Col, DatePicker, Form, Input, InputNumber, Modal, Row, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { DownloadOutlined, PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs, { type Dayjs } from 'dayjs';
import { useState } from 'react';
import { api, exportCsv, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { QueryFailureText } from '../../components/QueryState';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { formatBusinessTime } from '../../utils/display';
import './intrusion.css';

type Event = {
  id: number;
  channel_id: number | null;
  event_type: string;
  occurred_at: string;
  confidence: number | null;
  snapshot_url: string;
  status: string;
  source: string;
  handled_by: string;
  handled_at: string | null;
  note: string;
  created_at: string;
};

type Summary = {
  event_total: number;
  open_total: number;
  recent_7d: number;
  by_type: Record<string, number>;
  last_occurred_at: string | null;
  last_vms_at: string | null;
  vms_feed: string;
  note: string;
};

type Channel = { id: number; code: string; name: string };

const TYPES: Record<string, string> = {
  intrusion: '人员闯入', cross_line: '越界', loiter: '徘徊逗留', other: '其他',
};
const STATUS: Record<string, { text: string; color: string }> = {
  open: { text: '未处置', color: 'error' },
  acked: { text: '已知悉', color: 'processing' },
  closed: { text: '已处置', color: 'success' },
};
const SOURCE: Record<string, { text: string; color: string }> = {
  vms: { text: '接口推送', color: 'blue' },
  manual: { text: '人工上报', color: 'default' },
};

export function IntrusionPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canHandle = user?.role !== 'viewer';
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm<{ event_type: string; occurred_at: Dayjs; channel_id?: number; confidence?: number; note?: string }>();

  const summary = useQuery({
    queryKey: ['intrusion-summary', siteId],
    queryFn: () => api<Summary>(`/api/intrusion/summary?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const events = useQuery({
    queryKey: ['intrusion-events', siteId],
    queryFn: () => api<Event[]>(`/api/intrusion/events?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const channels = useQuery({
    queryKey: ['video-channels-min', siteId],
    queryFn: () => api<Channel[]>(`/api/video-gauge/channels?site_id=${siteId}`),
    enabled: Boolean(siteId),
    retry: false,
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['intrusion-summary'] });
    void qc.invalidateQueries({ queryKey: ['intrusion-events'] });
  };
  const fail = (error: Error) => message.error(error.message);

  const create = useMutation({
    mutationFn: (values: { event_type: string; occurred_at: Dayjs; channel_id?: number; confidence?: number; note?: string }) =>
      api('/api/intrusion/events', {
        method: 'POST',
        body: jsonBody({
          site_id: siteId,
          event_type: values.event_type,
          channel_id: values.channel_id ?? null,
          occurred_at: values.occurred_at ? values.occurred_at.toISOString() : null,
          confidence: values.confidence ?? null,
          note: values.note || '',
        }),
      }),
    onSuccess: () => { message.success('事件已登记'); setOpen(false); form.resetFields(); refresh(); },
    onError: fail,
  });
  const act = useMutation({
    mutationFn: ({ id, status }: { id: number; status: 'acked' | 'closed' }) =>
      api(`/api/intrusion/events/${id}/action`, { method: 'POST', body: jsonBody({ status }) }),
    onSuccess: () => { message.success('处置状态已更新'); refresh(); },
    onError: fail,
  });

  const body = summary.data;
  const rows = events.data || [];

  return (
    <div className="page-wrap">
      <PageHeader
        title="入侵检测告警"
        description="视频智能分析的人员闯入、越界与徘徊告警；未接入时只接收视频平台推送或现场人工上报，平台不生成模拟告警。"
        extra={
          <Button type="primary" icon={<PlusOutlined />} onClick={() => { form.resetFields(); form.setFieldsValue({ event_type: 'intrusion', occurred_at: dayjs() }); setOpen(true); }} disabled={!canHandle}>
            人工上报
          </Button>
        }
      />

      {summary.isError && <Alert type="error" showIcon message="告警概况加载失败" description={summary.error instanceof Error ? summary.error.message : '请求失败'} />}

      {body && body.vms_feed !== 'receiving' && (
        <Alert
          className="intrusion-feed"
          type="warning"
          showIcon
          message="视频智能分析未接入"
          description="尚未收到视频平台推送的入侵告警（接口地址 /api/intrusion/ingest，设备密钥鉴权）。列表中的记录若标注「人工上报」，是现场人员登记，不是设备识别结果。"
        />
      )}

      <Row gutter={[12, 12]} className="section-row">
        <Col xs={12} xl={6}><Card size="small"><Statistic title="未处置" value={body?.open_total ?? 0} valueStyle={{ color: (body?.open_total ?? 0) > 0 ? '#c0392b' : undefined }} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="近 7 天" value={body?.recent_7d ?? 0} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="累计事件" value={body?.event_total ?? 0} /></Card></Col>
        <Col xs={12} xl={6}>
          <Card size="small">
            <Statistic title="接口链路" value={body?.vms_feed === 'receiving' ? '已收到推送' : '未接入'} valueStyle={{ fontSize: 20 }} />
            {body?.last_vms_at && <Typography.Text type="secondary" style={{ fontSize: 12 }}>最近推送 {formatBusinessTime(body.last_vms_at)}</Typography.Text>}
          </Card>
        </Col>
      </Row>

      <Card size="small" className="section-row" title={`告警记录 ${rows.length} 条`} loading={events.isLoading} extra={<Button icon={<DownloadOutlined />} onClick={() => exportCsv('入侵告警.csv', ['发生时间', '类型', '来源', '置信度', '状态', '处置人', '说明'], rows.map((row) => [formatBusinessTime(row.occurred_at), TYPES[row.event_type] || row.event_type, SOURCE[row.source]?.text || row.source, row.confidence == null ? '' : `${Math.round(row.confidence * 100)}%`, STATUS[row.status]?.text || row.status, row.handled_by, row.note]))}>导出 CSV</Button>}>
        <QueryFailureText label="告警记录" query={events} />
        <Table<Event>
          rowKey="id"
          size="small"
          dataSource={rows}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          scroll={{ x: 1040 }}
          locale={{ emptyText: '还没有入侵告警记录' }}
          expandable={{
            rowExpandable: (row) => Boolean(row.note || row.snapshot_url),
            expandedRowRender: (row) => (
              <Space direction="vertical" size={4}>
                <Typography.Text>处置说明：{row.note || '未填写'}</Typography.Text>
                {row.snapshot_url ? <a href={row.snapshot_url} target="_blank" rel="noreferrer">查看抓拍</a> : <Typography.Text type="secondary">没有抓拍图（未接入录像存储时不会生成）</Typography.Text>}
              </Space>
            ),
          }}
          columns={[
            { title: '发生时间', dataIndex: 'occurred_at', width: 170, render: (value: string) => formatBusinessTime(value) },
            { title: '类型', dataIndex: 'event_type', width: 106, render: (value: string) => TYPES[value] || value },
            { title: '来源', dataIndex: 'source', width: 100, render: (value: string) => <Tag color={SOURCE[value]?.color}>{SOURCE[value]?.text || value}</Tag> },
            { title: '置信度', dataIndex: 'confidence', width: 88, render: (value: number | null) => (value == null ? '—' : `${(value * 100).toFixed(0)}%`) },
            { title: '状态', dataIndex: 'status', width: 96, render: (value: string) => <Tag color={STATUS[value]?.color}>{STATUS[value]?.text || value}</Tag> },
            { title: '处置人', dataIndex: 'handled_by', width: 100, render: (value: string) => value || '—' },
            { title: '处置时间', dataIndex: 'handled_at', width: 170, render: (value: string | null) => (value ? formatBusinessTime(value) : '—') },
            {
              title: '操作', width: 132,
              render: (_v, row) => {
                if (!canHandle) return <Typography.Text type="secondary">—</Typography.Text>;
                if (row.status === 'closed') return <Typography.Text type="secondary">已处置</Typography.Text>;
                return (
                  <Space size={2} wrap>
                    {row.status === 'open' && <Button type="link" size="small" onClick={() => act.mutate({ id: row.id, status: 'acked' })}>知悉</Button>}
                    <Button type="link" size="small" onClick={() => Modal.confirm({ title: '确认处置完成？', content: '请确认已现场核实或排除误报。', okText: '处置完成', cancelText: '取消', onOk: () => act.mutate({ id: row.id, status: 'closed' }) })}>关闭</Button>
                  </Space>
                );
              },
            },
          ]}
        />
        <Typography.Paragraph type="secondary" className="intrusion-note">{body?.note || '平台不生成模拟告警。'}</Typography.Paragraph>
      </Card>

      <Modal open={open} title="人工上报入侵事件" okText="保存" cancelText="取消" confirmLoading={create.isPending}
        onCancel={() => setOpen(false)} onOk={() => form.submit()} destroyOnClose width={600}>
        <Form form={form} layout="vertical" onFinish={(values) => create.mutate(values)}>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="event_type" label="事件类型"><Select options={Object.entries(TYPES).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
            <Col span={12}><Form.Item name="occurred_at" label="发生时间" rules={[{ required: true, message: '请选择发生时间' }]}><DatePicker showTime style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="channel_id" label="关联视频通道">
                <Select allowClear placeholder="可不关联" options={(channels.data || []).map((channel) => ({ value: channel.id, label: `${channel.code} ${channel.name}` }))} />
              </Form.Item>
            </Col>
            <Col span={12}><Form.Item name="confidence" label="置信度（0–1，可不填）"><InputNumber min={0} max={1} step={0.01} style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Form.Item name="note" label="情况说明"><Input.TextArea rows={3} maxLength={2000} showCount placeholder="例如：14:20 巡查发现有人翻越东侧围栏，已劝离。" /></Form.Item>
          <Typography.Text type="secondary">人工上报在列表中标注为「人工上报」，与视频平台推送区分；平台不会把它当成设备识别结果。</Typography.Text>
        </Form>
      </Modal>
    </div>
  );
}

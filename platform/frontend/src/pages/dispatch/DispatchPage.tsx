import { DownOutlined, EditOutlined, PlusOutlined, SendOutlined, UploadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, DatePicker, Descriptions, Dropdown, Form, Input, InputNumber, Modal, Row, Select, Space, Statistic, Switch, Table, Tabs, Tag, Typography, Upload, message } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs, { type Dayjs } from 'dayjs';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { QueryFailureText } from '../../components/QueryState';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { formatBusinessTime, formatValue } from '../../utils/display';
import { GateOperationPanel } from './GateOperationPanel';
import '../../styles/workbench.css';

type Plan = {
  id: number;
  site_id: number;
  plan_year: number;
  plan_type: string;
  title: string;
  flood_limit_level: number | null;
  normal_level: number | null;
  dead_level: number | null;
  crest_level: number | null;
  max_discharge: number | null;
  approved_by: string;
  approved_on: string | null;
  status: string;
  note: string;
  file_url: string;
  file_name: string;
};

type Order = {
  id: number;
  order_no: string;
  title: string;
  instruction: string;
  basis: string;
  target_level: number | null;
  target_opening_pct: number | null;
  downstream_notice_required: boolean;
  status: string;
  drafted_by: string;
  issued_by: string;
  issued_at: string | null;
  acknowledged_by: string;
  acknowledged_at: string | null;
  closed_by: string;
  closed_at: string | null;
  feedback: string;
  created_at: string;
};

type Summary = {
  active_plan: Plan | null;
  open_orders: number;
  awaiting_ack: number;
  closed_30d: number;
  linked_operations: number;
  note: string;
};

type DownstreamNotice = {
  id: number;
  target_id: number | null;
  target_name: string;
  channel: string;
  contact: string;
  notified_at: string;
  notified_by: string;
  acknowledged: boolean;
  acknowledged_at: string | null;
  note: string;
};

type DownstreamTarget = { id: number; name: string; kind: string; distance_km: number | null; population: number | null };

const NOTICE_CHANNELS: Record<string, string> = {
  phone: '电话',
  sms: '短信',
  voice: '语音外呼',
  wecom: '企业微信',
  broadcast: '广播/大喇叭',
  other: '其他',
};

const PLAN_TYPES: Record<string, string> = { annual: '年度计划', flood: '汛期计划', benefit: '兴利计划', emergency: '应急调度' };
const PLAN_STATUS: Record<string, { text: string; color: string }> = {
  draft: { text: '草稿', color: 'default' },
  active: { text: '生效', color: 'success' },
  archived: { text: '已归档', color: 'default' },
};
const ORDER_STATUS: Record<string, { text: string; color: string }> = {
  draft: { text: '拟令', color: 'default' },
  issued: { text: '已下达', color: 'processing' },
  acknowledged: { text: '已回令', color: 'blue' },
  closed: { text: '已关闭', color: 'success' },
  cancelled: { text: '已取消', color: 'default' },
};
const TAB_KEYS = ['plans', 'orders', 'gates'] as const;
type TabKey = (typeof TAB_KEYS)[number];

export function DispatchPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const [tab, setTab] = useState<TabKey>(TAB_KEYS.includes(tabParam as TabKey) ? (tabParam as TabKey) : 'orders');
  useEffect(() => {
    setTab(tabParam && TAB_KEYS.includes(tabParam as TabKey) ? tabParam as TabKey : 'orders');
  }, [tabParam]);

  const canManage = user?.role === 'admin' || user?.role === 'manager';
  const canAck = user?.role !== 'viewer';
  const [planOpen, setPlanOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<Plan | null>(null);
  const [orderOpen, setOrderOpen] = useState(false);
  const [closing, setClosing] = useState<Order | null>(null);
  const [ticketing, setTicketing] = useState<Order | null>(null);
  const [viewingOrder, setViewingOrder] = useState<Order | null>(null);
  useEffect(() => { setViewingOrder(null); }, [siteId]);
  const [planForm] = Form.useForm();
  const [orderForm] = Form.useForm();
  const [closeForm] = Form.useForm();
  const [ticketForm] = Form.useForm();
  const [noticeForm] = Form.useForm();
  const [noticeOrder, setNoticeOrder] = useState<Order | null>(null);

  const summary = useQuery({ queryKey: ['dispatch-summary', siteId], queryFn: () => api<Summary>(`/api/dispatch/summary?site_id=${siteId}`), enabled: Boolean(siteId) });
  const gates = useQuery({
    queryKey: ['gate-state', siteId],
    queryFn: () => api<{ gates?: Array<{ id: number; name: string; gate_no: string }> }>(`/api/ops/gate?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const gateOptions = gates.data?.gates || [];
  const plans = useQuery({ queryKey: ['dispatch-plans', siteId], queryFn: () => api<Plan[]>(`/api/dispatch/plans?site_id=${siteId}`), enabled: Boolean(siteId) });
  const orders = useQuery({ queryKey: ['dispatch-orders', siteId], queryFn: () => api<Order[]>(`/api/dispatch/orders?site_id=${siteId}&limit=200`), enabled: Boolean(siteId) });
  const activeOrders = useQuery({ queryKey: ['dispatch-orders', siteId, 'active'], queryFn: () => api<Order[]>(`/api/dispatch/orders?site_id=${siteId}&status=issued,acknowledged&limit=500`), enabled: Boolean(siteId) });
  const downstreamTargets = useQuery({
    queryKey: ['dam-break-targets', siteId],
    queryFn: () => api<DownstreamTarget[]>(`/api/dam-break/targets?site_id=${siteId}`),
    enabled: Boolean(siteId) && Boolean(noticeOrder),
  });
  const notices = useQuery({
    queryKey: ['dispatch-notices', noticeOrder?.id],
    queryFn: () => api<DownstreamNotice[]>(`/api/dispatch/orders/${noticeOrder!.id}/notices`),
    enabled: Boolean(noticeOrder),
  });

  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['dispatch-summary', siteId] }),
      qc.invalidateQueries({ queryKey: ['dispatch-plans', siteId] }),
      qc.invalidateQueries({ queryKey: ['dispatch-orders', siteId] }),
    ]);
  }

  function changeTab(key: string) {
    setTab(key as TabKey);
    const next = new URLSearchParams(searchParams);
    next.set('tab', key);
    setSearchParams(next, { replace: true });
  }

  function openPlan(row?: Plan) {
    setEditingPlan(row || null);
    planForm.setFieldsValue(row ? { ...row, approved_on: row.approved_on ? dayjs(row.approved_on) : null } : {
      plan_year: dayjs().year(),
      plan_type: 'annual',
      status: 'draft',
      approved_by: '',
      note: '',
    });
    setPlanOpen(true);
  }

  async function uploadPlanFile(planId: number, file: File) {
    try {
      const body = new FormData();
      body.append('file', file);
      await api(`/api/dispatch/plans/${planId}/attachment`, { method: 'POST', body });
      message.success('批复文件已上传');
      await refresh();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '上传失败');
    }
  }

  const savePlan = useMutation({
    mutationFn: (values: Record<string, unknown>) => {
      const payload = { ...values, approved_on: values.approved_on ? (values.approved_on as Dayjs).format('YYYY-MM-DD') : null };
      if (editingPlan) {
        return api(`/api/dispatch/plans/${editingPlan.id}`, { method: 'PATCH', body: jsonBody(payload) });
      }
      return api('/api/dispatch/plans', { method: 'POST', body: jsonBody({ site_id: siteId, ...payload }) });
    },
    onSuccess: async () => {
      message.success(editingPlan ? '调度计划已更新' : '调度计划已登记');
      setPlanOpen(false);
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '保存失败'),
  });

  const createOrder = useMutation({
    mutationFn: (values: Record<string, unknown>) => api('/api/dispatch/orders', { method: 'POST', body: jsonBody({ site_id: siteId, ...values }) }),
    onSuccess: async () => {
      message.success('调度指令已拟制，下一步是下达');
      setOrderOpen(false);
      orderForm.resetFields();
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '拟令失败'),
  });

  function orderAction(id: number, action: string, payload: Record<string, unknown> = {}, success = '指令状态已更新') {
    return api(`/api/dispatch/orders/${id}/${action}`, { method: 'POST', body: jsonBody(payload) })
      .then(async () => { message.success(success); await refresh(); })
      .catch((error) => message.error(error instanceof Error ? error.message : '操作失败'));
  }

  const closeOrder = useMutation({
    mutationFn: ({ id, feedback }: { id: number; feedback: string }) => api(`/api/dispatch/orders/${id}/close`, { method: 'POST', body: jsonBody({ feedback }) }),
    onSuccess: async () => {
      message.success('指令已关闭并留存复盘');
      setClosing(null);
      closeForm.resetFields();
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '关闭失败'),
  });

  const createTicket = useMutation({
    mutationFn: (values: Record<string, unknown>) => api('/api/ops/gate/operations', {
      method: 'POST',
      body: jsonBody({ site_id: siteId, dispatch_order_id: ticketing?.id, ...values }),
    }),
    onSuccess: async () => {
      message.success('已按调度指令开票，等待批准');
      setTicketing(null);
      ticketForm.resetFields();
      await qc.invalidateQueries({ queryKey: ['gate-operations', siteId] });
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '开票失败'),
  });

  const createNotice = useMutation({
    mutationFn: (values: Record<string, unknown>) => api(`/api/dispatch/orders/${noticeOrder?.id}/notices`, {
      method: 'POST',
      body: jsonBody(values),
    }),
    onSuccess: async () => {
      message.success('下游通知已登记');
      noticeForm.resetFields();
      await qc.invalidateQueries({ queryKey: ['dispatch-notices', noticeOrder?.id] });
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '登记失败'),
  });

  const planRows = plans.data || [];
  const orderRows = orders.data || [];
  const activePlan = summary.data?.active_plan;
  const priorityOrders = [...(activeOrders.data || [])].sort((a, b) => Number(b.status === 'issued') - Number(a.status === 'issued') || b.id - a.id);
  const currentOrder = activeOrders.data?.find((order) => order.id === viewingOrder?.id) || orderRows.find((order) => order.id === viewingOrder?.id) || viewingOrder;

  return (
    <div className="page-wrap dispatch-workbench">
      <PageHeader
        title="调度运用"
        description="调度计划、调度指令与闸门操作票；预报只作参考，指令由有权限人员下达和关闭"
        extra={canManage && <Space wrap>
          <Button icon={<PlusOutlined />} onClick={() => openPlan()}>登记计划</Button>
          <Button type="primary" icon={<SendOutlined />} onClick={() => { orderForm.resetFields(); setOrderOpen(true); }}>拟调度指令</Button>
        </Space>}
      />

      {summary.isError ? <Alert type="error" showIcon message="调度信息加载失败" /> : (
        <Row gutter={[12, 12]}>
          <Col xs={12} xl={6}><Card size="small"><Statistic title="生效调度计划" value={activePlan ? `${activePlan.plan_year} ${PLAN_TYPES[activePlan.plan_type] || activePlan.plan_type}` : '未登记'} valueStyle={{ fontSize: 20, color: activePlan ? undefined : '#bd3d39' }} /></Card></Col>
          <Col xs={12} xl={6}><Card size="small"><Statistic title="待回令" value={summary.data?.awaiting_ack ?? 0} suffix="条" valueStyle={{ color: summary.data?.awaiting_ack ? '#d46b08' : undefined }} /></Card></Col>
          <Col xs={12} xl={6}><Card size="small"><Statistic title="执行中指令" value={summary.data?.open_orders ?? 0} suffix="条" /></Card></Col>
          <Col xs={12} xl={6}><Card size="small"><Statistic title="近 30 天关闭" value={summary.data?.closed_30d ?? 0} suffix="条" /></Card></Col>
        </Row>
      )}

      {!activePlan && !plans.isLoading && (
        <Alert
          className="section-row"
          type="warning"
          showIcon
          message="尚未登记生效调度计划"
          description="没有计划也可以下达指令，但迎检和复盘会缺少依据。建议先登记年度调度运用计划。"
          action={canManage && <Button size="small" onClick={() => openPlan()}>登记计划</Button>}
        />
      )}

      <Card className="section-row dispatch-priority" size="small" title="当前调度任务 · 待回令优先" extra={<Button size="small" onClick={() => changeTab('orders')}>查看全部指令</Button>}>
        <Typography.Paragraph type="secondary" className="dispatch-summary-note">待回令属于执行中指令；以下汇总已下达、已回令记录，查看详情不会修改状态。下达、回令、开票、关闭仍在原管理页操作。</Typography.Paragraph>
        {activeOrders.isError ? <Alert type="error" showIcon message="当前调度任务加载失败" action={<Button size="small" onClick={() => void activeOrders.refetch()}>重试</Button>} /> : (
          <Table<Order>
            rowKey="id" size="small" loading={activeOrders.isLoading}
            dataSource={priorityOrders} pagination={{ pageSize: 4, hideOnSinglePage: true, showSizeChanger: false }}
            scroll={{ x: 640 }}
            columns={[
              { title: '状态', width: 110, render: (_value, row) => <Tag color={row.status === 'issued' ? 'warning' : 'blue'}>{row.status === 'issued' ? '待回令' : '已回令 · 执行中'}</Tag> },
              { title: '指令 / 任务摘要', render: (_value, row) => <><strong>{row.order_no} · {row.title}</strong><div className="dispatch-instruction-preview">{row.instruction || '未填写指令内容'}</div></> },
              { title: '目标 / 下达时间', width: 170, render: (_value, row) => <><div>{[row.target_level != null ? `${formatValue(row.target_level)} m` : '', row.target_opening_pct != null ? `开度 ${formatValue(row.target_opening_pct, 1)}%` : ''].filter(Boolean).join(' / ') || '未登记目标'}</div><Typography.Text type="secondary">{row.issued_at ? formatBusinessTime(row.issued_at) : '未提供下达时间'}</Typography.Text></> },
              { title: '查看', width: 110, render: (_value, row) => <Button type="link" size="small" onClick={() => setViewingOrder(row)}>只读查看</Button> },
            ]}
            locale={{ emptyText: '当前没有待回令或执行中指令' }}
          />
        )}
        {priorityOrders.length >= 500 && <Typography.Text type="warning">摘要仅加载最近 500 条执行中指令。</Typography.Text>}
      </Card>

      <Card className="section-row" size="small">
        <QueryFailureText label="调度计划" query={plans} />
        <QueryFailureText label="调度指令" query={orders} />
        <Tabs
          activeKey={tab}
          onChange={changeTab}
          items={[
            {
              key: 'plans',
              label: `调度计划 ${planRows.length}`,
              children: (
                <>
                  {activePlan ? (
                    <Descriptions className="section-row" size="small" bordered column={{ xs: 1, sm: 2, xl: 4 }}>
                      <Descriptions.Item label="汛限水位">{activePlan.flood_limit_level != null ? `${formatValue(activePlan.flood_limit_level)} m` : '未登记'}</Descriptions.Item>
                      <Descriptions.Item label="正常蓄水位">{activePlan.normal_level != null ? `${formatValue(activePlan.normal_level)} m` : '未登记'}</Descriptions.Item>
                      <Descriptions.Item label="死水位">{activePlan.dead_level != null ? `${formatValue(activePlan.dead_level)} m` : '未登记'}</Descriptions.Item>
                      <Descriptions.Item label="最大下泄">{activePlan.max_discharge != null ? `${formatValue(activePlan.max_discharge)} m³/s` : '未登记'}</Descriptions.Item>
                    </Descriptions>
                  ) : null}
                  <Table
                    rowKey="id"
                    size="small"
                    loading={plans.isLoading}
                    dataSource={planRows}
                    pagination={false}
                    scroll={{ x: 980 }}
                    columns={[
                      { title: '年度', dataIndex: 'plan_year', width: 70 },
                      { title: '类型', dataIndex: 'plan_type', width: 90, render: (value) => PLAN_TYPES[value] || value },
                      { title: '计划名称', dataIndex: 'title', width: 240, ellipsis: true },
                      { title: '批准单位', dataIndex: 'approved_by', width: 120, render: (value) => value || '—' },
                      { title: '批准日期', dataIndex: 'approved_on', width: 100, render: (value) => value || '—' },
                      { title: '状态', dataIndex: 'status', width: 80, render: (value) => <Tag color={PLAN_STATUS[value]?.color}>{PLAN_STATUS[value]?.text || value}</Tag> },
                      { title: '批复文件', width: 120, render: (_v: unknown, row: Plan) => row.file_url
                        ? <Typography.Link href={row.file_url} target="_blank" rel="noreferrer">{row.file_name || '查看批复'}</Typography.Link>
                        : row.status === 'active' ? <Tag color="warning">未上传</Tag> : <Typography.Text type="secondary">未上传</Typography.Text> },
                      ...(canManage ? [{ title: '操作', width: 140, render: (_v: unknown, row: Plan) => <Space size={0}><Button type="link" size="small" icon={<EditOutlined />} onClick={() => openPlan(row)}>编辑</Button><Upload showUploadList={false} beforeUpload={(file) => { void uploadPlanFile(row.id, file); return false; }}><Button type="link" size="small" icon={<UploadOutlined />}>批复</Button></Upload></Space> }] : []),
                    ]}
                    expandable={{ expandedRowRender: (row) => <Space direction="vertical" size={2}><Typography.Paragraph type="secondary" style={{ margin: 0 }}>{row.note || '未填写说明'}</Typography.Paragraph>{row.status === 'active' && !row.file_url ? <Alert type="warning" showIcon message="计划已生效但未上传批复文件，迎检时无法提供批准依据。" /> : null}</Space> }}
                    locale={{ emptyText: '尚未登记调度计划' }}
                  />
                </>
              ),
            },
            {
              key: 'orders',
              label: `调度指令 ${orderRows.length}`,
              children: (
                <Table
                  rowKey="id"
                  size="small"
                  loading={orders.isLoading}
                  dataSource={orderRows}
                  pagination={{ pageSize: 10, hideOnSinglePage: true }}
                  scroll={{ x: 950 }}
                  columns={[
                    { title: '指令号', dataIndex: 'order_no', width: 110 },
                    { title: '标题', dataIndex: 'title', ellipsis: { showTitle: true } },
                    { title: '目标', width: 150, render: (_v, row) => [row.target_level != null ? `${formatValue(row.target_level)} m` : '', row.target_opening_pct != null ? `开度 ${formatValue(row.target_opening_pct, 1)}%` : ''].filter(Boolean).join(' / ') || '—' },
                    {
                      title: '状态',
                      dataIndex: 'status',
                      width: 132,
                      render: (value: string, row: Order) => (
                        <Space size={4} wrap>
                          <Tag color={ORDER_STATUS[value]?.color}>{ORDER_STATUS[value]?.text || value}</Tag>
                          {row.downstream_notice_required && <Tag color="warning">需通知下游</Tag>}
                        </Space>
                      ),
                    },
                    {
                      title: '下达 / 回令',
                      width: 160,
                      render: (_v, row) => (
                        <>
                          <div>{row.issued_at ? `${row.issued_by || '—'} · ${formatBusinessTime(row.issued_at)}` : '未下达'}</div>
                          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                            {row.acknowledged_at ? `${row.acknowledged_by || '—'} · ${formatBusinessTime(row.acknowledged_at)}` : '未回令'}
                          </Typography.Text>
                        </>
                      ),
                    },
                    {
                      title: '操作',
                      width: 172,
                      render: (_v, row) => {
                        // 主操作按状态只留一个，其余收进「更多」，避免操作列折行把整行撑高
                        const more: NonNullable<React.ComponentProps<typeof Dropdown>['menu']>['items'] = [
                          { key: 'view', label: '只读查看', onClick: () => setViewingOrder(row) },
                        ];
                        if (canAck && !row.downstream_notice_required) {
                          more.push({ key: 'notice', label: '通知登记', onClick: () => { noticeForm.resetFields(); setNoticeOrder(row); } });
                        }
                        if (canManage && ['issued', 'acknowledged'].includes(row.status)) {
                          more.push({ key: 'close', label: '关闭指令', onClick: () => { closeForm.resetFields(); setClosing(row); } });
                        }
                        if (canAck && ['issued', 'acknowledged'].includes(row.status)) {
                          more.push({
                            key: 'ticket',
                            label: '开操作票',
                            onClick: () => {
                              ticketForm.setFieldsValue({ station_id: gateOptions[0]?.id, operation_type: 'adjust', target_opening_pct: row.target_opening_pct ?? 0, reason: `按调度指令 ${row.order_no} 开票：${row.title}`, monitor: '', note: '' });
                              setTicketing(row);
                            },
                          });
                        }
                        if (canManage && ['draft', 'issued', 'acknowledged'].includes(row.status)) {
                          more.push({
                            key: 'cancel',
                            label: '取消指令',
                            danger: true,
                            onClick: () => Modal.confirm({ title: '取消调度指令', content: '取消后不能恢复，请确认。', okText: '取消指令', cancelText: '返回', onOk: () => orderAction(row.id, 'cancel', { note: '人工取消' }, '指令已取消') }),
                          });
                        }
                        return (
                          <Space size={2}>
                            {canManage && row.status === 'draft' && <Button type="link" size="small" onClick={() => void orderAction(row.id, 'issue', {}, '指令已下达')}>下达</Button>}
                            {canAck && row.status === 'issued' && <Button type="link" size="small" onClick={() => void orderAction(row.id, 'acknowledge', {}, '回令已登记')}>回令</Button>}
                            {canAck && row.status === 'acknowledged' && (
                              <Button type="link" size="small" onClick={() => {
                                ticketForm.setFieldsValue({ station_id: gateOptions[0]?.id, operation_type: 'adjust', target_opening_pct: row.target_opening_pct ?? 0, reason: `按调度指令 ${row.order_no} 开票：${row.title}`, monitor: '', note: '' });
                                setTicketing(row);
                              }}>开票</Button>
                            )}
                            {row.downstream_notice_required && canAck && (
                              <Button type="link" size="small" onClick={() => { noticeForm.resetFields(); setNoticeOrder(row); }}>下游通知</Button>
                            )}
                            <Dropdown menu={{ items: more }} trigger={['click']}>
                              <Button type="link" size="small">更多 <DownOutlined /></Button>
                            </Dropdown>
                          </Space>
                        );
                      },
                    },
                  ]}
                  expandable={{
                    expandedRowRender: (row) => (
                      <Descriptions column={2} size="small">
                        <Descriptions.Item label="指令内容" span={2}>{row.instruction || '—'}</Descriptions.Item>
                        <Descriptions.Item label="调度依据" span={2}>{row.basis || '—'}</Descriptions.Item>
                        <Descriptions.Item label="拟令人">{row.drafted_by || '—'}</Descriptions.Item>
                        <Descriptions.Item label="关闭人 / 时间">{row.closed_at ? `${row.closed_by || '—'} · ${formatBusinessTime(row.closed_at)}` : '未关闭'}</Descriptions.Item>
                        <Descriptions.Item label="执行结果 / 复盘" span={2}>{row.feedback || '—'}</Descriptions.Item>
                      </Descriptions>
                    ),
                  }}
                  locale={{ emptyText: '尚未下达调度指令' }}
                />
              ),
            },
            {
              key: 'gates',
              label: '闸门操作票',
              children: <GateOperationPanel onChanged={() => void refresh()} />,
            },
          ]}
        />
      </Card>

      <Typography.Paragraph type="secondary" className="boundary-note">
        调度指令和操作票都要求人工下达、回令、执行和关闭；预报、纳雨能力与正反演结果只作为会商参考，不得直接作为调度依据。
      </Typography.Paragraph>

      <Modal title="调度指令 · 只读查看" open={Boolean(viewingOrder)} onCancel={() => setViewingOrder(null)} footer={<Button onClick={() => setViewingOrder(null)}>关闭查看</Button>} width={680}>
        {currentOrder && <Descriptions column={1} size="small" bordered>
          <Descriptions.Item label="指令">{currentOrder.order_no} · {currentOrder.title}</Descriptions.Item>
          <Descriptions.Item label="状态"><Tag color={ORDER_STATUS[currentOrder.status]?.color}>{ORDER_STATUS[currentOrder.status]?.text || currentOrder.status}</Tag></Descriptions.Item>
          <Descriptions.Item label="指令内容">{currentOrder.instruction || '—'}</Descriptions.Item>
          <Descriptions.Item label="调度依据">{currentOrder.basis || '—'}</Descriptions.Item>
          <Descriptions.Item label="目标水位 / 开度">{currentOrder.target_level != null ? `${formatValue(currentOrder.target_level)} m` : '未登记水位'} / {currentOrder.target_opening_pct != null ? `${formatValue(currentOrder.target_opening_pct, 1)}%` : '未登记开度'}</Descriptions.Item>
          <Descriptions.Item label="拟令">{currentOrder.drafted_by || '—'} · {formatBusinessTime(currentOrder.created_at)}</Descriptions.Item>
          <Descriptions.Item label="下达">{currentOrder.issued_at ? `${currentOrder.issued_by || '—'} · ${formatBusinessTime(currentOrder.issued_at)}` : '未下达'}</Descriptions.Item>
          <Descriptions.Item label="回令">{currentOrder.acknowledged_at ? `${currentOrder.acknowledged_by || '—'} · ${formatBusinessTime(currentOrder.acknowledged_at)}` : '未回令'}</Descriptions.Item>
          <Descriptions.Item label="关闭">{currentOrder.closed_at ? `${currentOrder.closed_by || '—'} · ${formatBusinessTime(currentOrder.closed_at)}` : '未关闭'}</Descriptions.Item>
          <Descriptions.Item label="执行结果 / 复盘">{currentOrder.feedback || '未填写'}</Descriptions.Item>
        </Descriptions>}
      </Modal>

      <Modal title={editingPlan ? '编辑调度计划' : '登记调度计划'} open={planOpen} onCancel={() => setPlanOpen(false)} onOk={() => void planForm.submit()} okText="保存" confirmLoading={savePlan.isPending} width={640} destroyOnClose>
        <Form form={planForm} layout="vertical" onFinish={(values) => savePlan.mutate(values)}>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="plan_year" label="年度" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} min={2000} max={2100} /></Form.Item></Col>
            <Col span={8}><Form.Item name="plan_type" label="类型" rules={[{ required: true }]}><Select options={Object.entries(PLAN_TYPES).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
            <Col span={8}><Form.Item name="status" label="状态" rules={[{ required: true }]}><Select options={Object.entries(PLAN_STATUS).map(([value, label]) => ({ value, label: label.text }))} /></Form.Item></Col>
          </Row>
          <Form.Item name="title" label="计划名称" rules={[{ required: true, message: '请填写计划名称' }]}><Input placeholder="例如：2026 年度调度运用计划" /></Form.Item>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="flood_limit_level" label="汛限水位（m）"><InputNumber style={{ width: '100%' }} step={0.01} /></Form.Item></Col>
            <Col span={8}><Form.Item name="normal_level" label="正常蓄水位（m）"><InputNumber style={{ width: '100%' }} step={0.01} /></Form.Item></Col>
            <Col span={8}><Form.Item name="dead_level" label="死水位（m）"><InputNumber style={{ width: '100%' }} step={0.01} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="crest_level" label="坝顶高程（m）"><InputNumber style={{ width: '100%' }} step={0.01} /></Form.Item></Col>
            <Col span={8}><Form.Item name="max_discharge" label="最大下泄（m³/s）"><InputNumber style={{ width: '100%' }} min={0} step={0.1} /></Form.Item></Col>
            <Col span={8}><Form.Item name="approved_on" label="批准日期"><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Form.Item name="approved_by" label="批准单位"><Input placeholder="例如：县水利局" /></Form.Item>
          <Form.Item name="note" label="说明"><Input.TextArea rows={3} placeholder="计划依据、控制要求或需要说明的边界" /></Form.Item>
        </Form>
      </Modal>

      <Modal title="拟调度指令" open={orderOpen} onCancel={() => setOrderOpen(false)} onOk={() => void orderForm.submit()} okText="保存为拟令" confirmLoading={createOrder.isPending} width={620} destroyOnClose>
        <Alert type="info" showIcon className="section-row" message="拟令保存后还需“下达”；下达、回令、关闭都会留痕。" />
        <Form form={orderForm} layout="vertical" onFinish={(values) => createOrder.mutate(values)}>
          <Form.Item name="title" label="指令标题" rules={[{ required: true, message: '请填写指令标题' }]}><Input placeholder="例如：强降雨过程预泄指令" /></Form.Item>
          <Form.Item name="instruction" label="指令内容" rules={[{ required: true, message: '请填写指令内容' }]}><Input.TextArea rows={3} placeholder="明确闸门、开度、目标水位和时限" /></Form.Item>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="target_level" label="目标水位（m）"><InputNumber style={{ width: '100%' }} step={0.01} /></Form.Item></Col>
            <Col span={12}><Form.Item name="target_opening_pct" label="目标开度（%）"><InputNumber style={{ width: '100%' }} min={0} max={100} step={0.5} /></Form.Item></Col>
          </Row>
          <Form.Item name="basis" label="调度依据"><Input.TextArea rows={2} placeholder="年度计划、会商结论或上级指令文号；不要把预报结果写成确定性依据" /></Form.Item>
          <Form.Item
            name="downstream_notice_required"
            label="开闸前需通知下游"
            valuePropName="checked"
            initialValue={false}
            extra="勾选后，没有登记下游通知记录就不能建开闸/调整操作票；关闸不受限制。"
          >
            <Switch checkedChildren="需要" unCheckedChildren="不需要" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="下游通知登记"
        open={Boolean(noticeOrder)}
        onCancel={() => setNoticeOrder(null)}
        footer={<Space><Button onClick={() => setNoticeOrder(null)}>关闭</Button><Button type="primary" loading={createNotice.isPending} onClick={() => void noticeForm.submit()}>登记通知</Button></Space>}
        width={760}
      >
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          {noticeOrder ? `${noticeOrder.order_no} · ${noticeOrder.title}` : ''}
        </Typography.Paragraph>
        {noticeOrder?.downstream_notice_required && (notices.data?.length || 0) === 0 && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message="该指令要求开闸前通知下游"
            description="尚未登记任何通知记录，此时不能建开闸/调整操作票。平台不自动发送通知：电话、广播、上门通知完成后在此补登。"
          />
        )}
        <Form form={noticeForm} layout="vertical" onFinish={(values) => createNotice.mutate(values)}>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="target_id" label="下游对象（台账）">
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder="从下游对象台账选择，或只填右侧名称"
                  options={(downstreamTargets.data || []).map((item) => ({
                    value: item.id,
                    label: `${item.name}${item.distance_km != null ? `（距坝 ${item.distance_km} km${item.population ? ` · ${item.population} 人` : ''}）` : ''}`,
                  }))}
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="target_name" label="通知对象名称"><Input placeholder="如：沿河村村委会；选了台账可留空" maxLength={128} /></Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item name="channel" label="通知方式" initialValue="phone" rules={[{ required: true }]}>
                <Select options={Object.entries(NOTICE_CHANNELS).map(([value, label]) => ({ value, label }))} />
              </Form.Item>
            </Col>
            <Col span={8}><Form.Item name="contact" label="接收人 / 电话"><Input placeholder="值班电话或接收人" maxLength={64} /></Form.Item></Col>
            <Col span={5}><Form.Item name="acknowledged" label="对方确认" valuePropName="checked" initialValue={false}><Switch checkedChildren="已确认" unCheckedChildren="未确认" /></Form.Item></Col>
            <Col span={5}><Form.Item name="notified_at" label="通知时间"><DatePicker showTime style={{ width: '100%' }} disabledDate={(date) => date.isAfter(dayjs(), 'day')} /></Form.Item></Col>
          </Row>
          <Form.Item name="note" label="通知内容 / 反馈"><Input.TextArea rows={2} maxLength={1000} placeholder="如：已告知加大流量放水，请沿河各村注意安全，村主任确认收到" /></Form.Item>
        </Form>
        <Typography.Text type="secondary">已登记通知</Typography.Text>
        <Table<DownstreamNotice>
          style={{ marginTop: 8 }}
          size="small"
          rowKey="id"
          loading={notices.isLoading}
          dataSource={notices.data || []}
          pagination={false}
          locale={{ emptyText: '还没有通知记录' }}
          columns={[
            { title: '通知时间', dataIndex: 'notified_at', width: 150, render: (value: string) => formatBusinessTime(value) },
            { title: '对象', dataIndex: 'target_name' },
            { title: '方式', dataIndex: 'channel', width: 90, render: (value: string) => NOTICE_CHANNELS[value] || value },
            { title: '接收人', dataIndex: 'contact', width: 120, render: (value: string) => value || '—' },
            { title: '确认', dataIndex: 'acknowledged', width: 80, render: (value: boolean) => (value ? <Tag color="success">已确认</Tag> : <Tag color="warning">未确认</Tag>) },
            { title: '登记人', dataIndex: 'notified_by', width: 90 },
          ]}
        />
      </Modal>

      <Modal title="关闭调度指令" open={Boolean(closing)} onCancel={() => setClosing(null)} onOk={() => void closeForm.submit()} okText="关闭并留存" confirmLoading={closeOrder.isPending} destroyOnClose>
        <Typography.Paragraph type="secondary">{closing ? `${closing.order_no} · ${closing.title}` : ''}；请填写实际执行结果与复盘说明。</Typography.Paragraph>
        <Form form={closeForm} layout="vertical" onFinish={(values) => closing && closeOrder.mutate({ id: closing.id, feedback: values.feedback })}>
          <Form.Item name="feedback" label="执行结果 / 复盘" rules={[{ required: true, message: '请填写执行结果与复盘说明' }]}><Input.TextArea rows={4} placeholder="实际开度、库水位变化、下游情况、存在的问题" /></Form.Item>
        </Form>
      </Modal>

      <Modal title="按指令开闸门操作票" open={Boolean(ticketing)} onCancel={() => setTicketing(null)} onOk={() => void ticketForm.submit()} okText="提交批准" confirmLoading={createTicket.isPending} destroyOnClose>
        <Typography.Paragraph type="secondary">{ticketing ? `${ticketing.order_no} · ${ticketing.title}` : ''}</Typography.Paragraph>
        <Form form={ticketForm} layout="vertical" onFinish={(values) => createTicket.mutate(values)}>
          <Row gutter={12}>
            {gateOptions.length > 1 ? (
              <Col span={8}>
                <Form.Item name="station_id" label="闸孔" rules={[{ required: true, message: '请选择闸孔' }]}>
                  <Select options={gateOptions.map((item) => ({ value: item.id, label: `${item.gate_no || '?'} 号孔 · ${item.name}` }))} />
                </Form.Item>
              </Col>
            ) : null}
            <Col span={gateOptions.length > 1 ? 8 : 12}><Form.Item name="operation_type" label="操作类型" rules={[{ required: true }]}><Select options={Object.entries({ open: '开闸', close: '关闸', adjust: '调整开度' }).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
            <Col span={gateOptions.length > 1 ? 8 : 12}><Form.Item name="target_opening_pct" label="目标开度（%）" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} min={0} max={100} step={0.5} /></Form.Item></Col>
          </Row>
          <Form.Item name="monitor" label="监护人"><Input placeholder="一人操作、一人监护" /></Form.Item>
          <Form.Item name="reason" label="操作原因" rules={[{ required: true, message: '请填写操作原因' }]}><Input.TextArea rows={3} /></Form.Item>
          <Form.Item name="note" label="备注"><Input /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

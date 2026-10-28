import { PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Descriptions, Form, Input, InputNumber, Modal, Row, Select, Space, Table, Tag, Typography, message } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { api, jsonBody } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { formatBusinessTime, formatValue } from '../../utils/display';

export type GateOperation = {
  id: number;
  station_id: number;
  dispatch_order_id?: number | null;
  gate_name: string;
  operation_type: string;
  before_opening_pct: number | null;
  target_opening_pct: number;
  after_opening_pct: number | null;
  planned_at: string | null;
  reason: string;
  status: string;
  applicant: string;
  approver: string;
  approval_note: string;
  applied_at: string;
  approved_at: string | null;
  executor: string;
  executed_at: string | null;
  note: string;
};

type GateState = { configured: boolean; station_id?: number; unit?: string; warning?: string };

export const OPERATION_TYPE: Record<string, string> = { open: '开闸', close: '关闸', adjust: '调整开度' };
export const OPERATION_STATUS: Record<string, { text: string; color: string }> = {
  pending: { text: '待批准', color: 'gold' },
  approved: { text: '已批准', color: 'blue' },
  executed: { text: '已执行', color: 'success' },
  cancelled: { text: '已取消', color: 'default' },
};

/** 闸门操作票：申请、批准、执行。调度运用页与工情监测页共用同一套数据和操作。 */
export function GateOperationPanel({ readOnly = false, onChanged }: { readOnly?: boolean; onChanged?: () => void }) {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canOperate = !readOnly && user?.role !== 'viewer';
  const canApprove = !readOnly && (user?.role === 'admin' || user?.role === 'manager');
  const actorName = user?.full_name || user?.username || '';
  const [createOpen, setCreateOpen] = useState(false);
  const [approving, setApproving] = useState<GateOperation | null>(null);
  const [executing, setExecuting] = useState<GateOperation | null>(null);
  const [createForm] = Form.useForm();
  const [approveForm] = Form.useForm();
  const [executeForm] = Form.useForm();

  const gate = useQuery({
    queryKey: ['gate-state', siteId],
    queryFn: () => api<GateState>(`/api/ops/gate?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const gateStationId = gate.data?.configured ? gate.data.station_id : undefined;
  const operations = useQuery({
    queryKey: ['gate-operations', siteId],
    queryFn: () => api<GateOperation[]>(`/api/ops/gate/operations?site_id=${siteId}&limit=100`),
    enabled: Boolean(siteId),
    refetchInterval: readOnly ? false : 60_000,
  });

  async function refreshOperations() {
    await qc.invalidateQueries({ queryKey: ['gate-operations', siteId] });
    onChanged?.();
  }

  const create = useMutation({
    mutationFn: (values: { operation_type: string; target_opening_pct: number; reason: string; note?: string }) =>
      api<GateOperation>('/api/ops/gate/operations', {
        method: 'POST',
        body: jsonBody({ site_id: siteId, station_id: gateStationId, ...values }),
      }),
    onSuccess: async () => {
      message.success('操作票已提交，等待批准');
      setCreateOpen(false);
      createForm.resetFields();
      await refreshOperations();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '提交失败'),
  });
  const approve = useMutation({
    mutationFn: ({ id, note }: { id: number; note: string }) =>
      api<GateOperation>(`/api/ops/gate/operations/${id}/approve`, { method: 'POST', body: jsonBody({ note }) }),
    onSuccess: async () => {
      message.success('操作票已批准');
      setApproving(null);
      approveForm.resetFields();
      await refreshOperations();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '批准失败'),
  });
  const execute = useMutation({
    mutationFn: ({ id, after_opening_pct, note }: { id: number; after_opening_pct: number; note: string }) =>
      api<GateOperation>(`/api/ops/gate/operations/${id}/execute`, { method: 'POST', body: jsonBody({ after_opening_pct, note }) }),
    onSuccess: async () => {
      message.success('执行结果已登记');
      setExecuting(null);
      executeForm.resetFields();
      await refreshOperations();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '登记执行失败'),
  });
  const cancel = useMutation({
    mutationFn: (id: number) => api<GateOperation>(`/api/ops/gate/operations/${id}/cancel`, { method: 'POST', body: jsonBody({ note: '取消操作票' }) }),
    onSuccess: async () => {
      message.success('操作票已取消');
      await refreshOperations();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '取消失败'),
  });

  const rows = operations.data || [];

  function openCreate() {
    createForm.setFieldsValue({ operation_type: 'adjust', target_opening_pct: 0, reason: '', note: '' });
    setCreateOpen(true);
  }
  function openApprove(row: GateOperation) {
    approveForm.setFieldsValue({ note: '' });
    setApproving(row);
  }
  function openExecute(row: GateOperation) {
    executeForm.setFieldsValue({ after_opening_pct: row.target_opening_pct, note: '' });
    setExecuting(row);
  }

  return (
    <Card
      size="small"
      title={`闸门操作票 ${rows.length} 条`}
      extra={canOperate && <Button type="primary" icon={<PlusOutlined />} onClick={openCreate} disabled={!gate.data?.configured}>新建操作票</Button>}
    >
      {readOnly ? (
        <Alert
          className="section-row"
          type="info"
          showIcon
          message="操作票在“调度运用”中办理，这里只查看启闭记录。"
          action={<Button size="small" onClick={() => navigate('/dispatch')}>去调度运用</Button>}
        />
      ) : (
        <Typography.Paragraph type="secondary">
          操作票先批准后执行；执行结果由执行人填写，平台不根据遥测自动补造。
        </Typography.Paragraph>
      )}
      {operations.isError ? <Alert type="error" showIcon message="启闭记录加载失败" /> : (
        <Table
          rowKey="id"
          size="small"
          loading={operations.isLoading}
          dataSource={rows}
          pagination={{ pageSize: 8, hideOnSinglePage: true }}
          scroll={{ x: 1000 }}
          columns={[
            { title: '申请时间', dataIndex: 'applied_at', width: 150, render: (value) => formatBusinessTime(value) },
            { title: '类型', dataIndex: 'operation_type', width: 100, render: (value) => OPERATION_TYPE[value] || value },
            { title: '开度变化', width: 150, render: (_v, row) => `${row.before_opening_pct == null ? '—' : formatValue(row.before_opening_pct, 1)} → ${formatValue(row.target_opening_pct, 1)}${row.after_opening_pct != null ? `（实际 ${formatValue(row.after_opening_pct, 1)}）` : ''}` },
            { title: '状态', dataIndex: 'status', width: 100, render: (value) => <Tag color={OPERATION_STATUS[value]?.color}>{OPERATION_STATUS[value]?.text || value}</Tag> },
            { title: '申请人 / 批准人', width: 150, render: (_v, row) => `${row.applicant || '—'} / ${row.approver || '—'}` },
            { title: '指令', dataIndex: 'dispatch_order_id', width: 90, render: (value) => value ? `#${value}` : '—' },
            { title: '计划时间', dataIndex: 'planned_at', width: 150, render: (value) => value ? formatBusinessTime(value) : '—' },
            ...(readOnly ? [] : [{
              title: '操作', key: 'actions', width: 150, render: (_v: unknown, row: GateOperation) => (
                <Space size={4} wrap>
                  {canApprove && row.status === 'pending' && !(row.applicant === actorName && user?.role !== 'admin') && <Button type="link" size="small" onClick={() => openApprove(row)}>批准</Button>}
                  {canOperate && row.status === 'approved' && <Button type="link" size="small" onClick={() => openExecute(row)}>登记执行</Button>}
                  {canApprove && ['pending', 'approved'].includes(row.status) && (
                    <Button type="link" size="small" danger onClick={() => Modal.confirm({ title: '取消操作票', content: '取消后不能恢复。', okText: '取消操作票', cancelText: '返回', onOk: () => cancel.mutate(row.id) })}>取消</Button>
                  )}
                </Space>
              ),
            }]),
          ]}
          expandable={{
            expandedRowRender: (row) => (
              <Descriptions column={2} size="small">
                <Descriptions.Item label="操作原因" span={2}>{row.reason || '—'}</Descriptions.Item>
                <Descriptions.Item label="批准意见" span={2}>{row.approval_note || '—'}</Descriptions.Item>
                <Descriptions.Item label="执行">{row.executed_at ? `${row.executor || '—'} · ${formatBusinessTime(row.executed_at)}` : '未执行'}</Descriptions.Item>
                <Descriptions.Item label="备注">{row.note || '—'}</Descriptions.Item>
              </Descriptions>
            ),
          }}
          locale={{ emptyText: '尚无启闭记录' }}
        />
      )}

      <Modal title="新建闸门操作票" open={createOpen} onCancel={() => setCreateOpen(false)} onOk={() => void createForm.submit()} okText="提交批准" confirmLoading={create.isPending} destroyOnClose>
        <Form name="gate-operation" form={createForm} layout="vertical" onFinish={(values) => create.mutate(values)}>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="operation_type" label="操作类型" rules={[{ required: true }]}><Select options={Object.entries(OPERATION_TYPE).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
            <Col span={12}><Form.Item name="target_opening_pct" label="目标开度（%）" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} min={0} max={100} step={0.5} /></Form.Item></Col>
          </Row>
          <Form.Item name="reason" label="操作原因" rules={[{ required: true, message: '请填写操作原因' }]}><Input.TextArea rows={3} placeholder="例如：降雨前预泄，按汛限水位控制要求降低库水位" /></Form.Item>
          <Form.Item name="note" label="备注"><Input /></Form.Item>
        </Form>
      </Modal>

      <Modal title="批准操作票" open={Boolean(approving)} onCancel={() => setApproving(null)} onOk={() => void approveForm.submit()} okText="批准" confirmLoading={approve.isPending} destroyOnClose>
        <Typography.Paragraph type="secondary">
          {approving ? `${approving.gate_name} · ${OPERATION_TYPE[approving.operation_type]}至 ${formatValue(approving.target_opening_pct, 1)}%` : ''}
        </Typography.Paragraph>
        <Form name="gate-approve" form={approveForm} layout="vertical" onFinish={(values) => approving && approve.mutate({ id: approving.id, note: values.note || '' })}>
          <Form.Item name="note" label="批准意见"><Input.TextArea rows={2} placeholder="例如：同意，注意下游河道安全" /></Form.Item>
        </Form>
      </Modal>

      <Modal title="登记执行结果" open={Boolean(executing)} onCancel={() => setExecuting(null)} onOk={() => void executeForm.submit()} okText="保存执行结果" confirmLoading={execute.isPending} destroyOnClose>
        <Typography.Paragraph type="secondary">
          {executing ? `${executing.gate_name} · 目标 ${formatValue(executing.target_opening_pct, 1)}%；请填写实际开度。` : ''}
        </Typography.Paragraph>
        <Form name="gate-execute" form={executeForm} layout="vertical" onFinish={(values) => executing && execute.mutate({ id: executing.id, ...values })}>
          <Form.Item name="after_opening_pct" label="执行后实际开度（%）" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} min={0} max={100} step={0.5} /></Form.Item>
          <Form.Item name="note" label="执行说明"><Input.TextArea rows={2} /></Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}

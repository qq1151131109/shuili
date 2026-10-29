import { PlusOutlined, PrinterOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Checkbox, Col, DatePicker, Descriptions, Form, Input, InputNumber, Modal, Row, Select, Space, Table, Tag, Typography, message } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useState } from 'react';
import dayjs from 'dayjs';
import { api, jsonBody } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { formatBusinessTime, formatValue } from '../../utils/display';
import { CHECKLIST_ITEMS, durationText, openingDelta } from '../monitoring/gate-format';
import { GatePrintSheet, GateTicketDetail, runGatePrint, type PrintableTicket } from './GatePrintSheet';

export type GateOperation = PrintableTicket & {
  id: number;
  site_id: number;
  station_id: number;
  planned_at: string | null;
  created_at: string;
  updated_at: string;
};

export type GateOption = {
  id: number;
  name: string;
  gate_no: string;
  value?: number | null;
  unit?: string;
  stale?: boolean;
  online?: boolean;
};

type GateState = {
  configured: boolean;
  station_id?: number;
  unit?: string;
  warning?: string;
  gates?: GateOption[];
};

export const OPERATION_TYPE: Record<string, string> = { open: '开闸', close: '关闸', adjust: '调整开度' };
export const OPERATION_STATUS: Record<string, { text: string; color: string }> = {
  pending: { text: '待批准', color: 'gold' },
  approved: { text: '已批准', color: 'blue' },
  executed: { text: '已执行', color: 'success' },
  cancelled: { text: '已取消', color: 'default' },
};

type SequenceHint = { applicable: boolean; position: number | null; total: number; text: string };

/** 闸门操作票：申请、批准、执行。调度运用页与闸门运行页共用同一套数据和操作。 */
export function GateOperationPanel({
  readOnly = false,
  stationId,
  gates,
  onChanged,
}: {
  readOnly?: boolean;
  stationId?: number;
  gates?: GateOption[];
  onChanged?: () => void;
}) {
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
  const [viewing, setViewing] = useState<GateOperation | null>(null);
  const [printing, setPrinting] = useState<PrintableTicket | null>(null);
  const [createForm] = Form.useForm();
  const [approveForm] = Form.useForm();
  const [executeForm] = Form.useForm();

  const gate = useQuery({
    queryKey: ['gate-state', siteId],
    queryFn: () => api<GateState>(`/api/ops/gate?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const options: GateOption[] = gates?.length
    ? gates
    : (gate.data?.gates || []).map((item) => ({
        id: item.id,
        name: item.name,
        gate_no: item.gate_no || '',
        value: item.value ?? null,
        unit: item.unit,
        stale: item.stale,
        online: item.online,
      }));
  const defaultStationId = stationId ?? options[0]?.id;
  const operations = useQuery({
    queryKey: ['gate-operations', siteId, stationId ?? 'all'],
    queryFn: () => api<GateOperation[]>(`/api/ops/gate/operations?site_id=${siteId}&limit=100${stationId ? `&station_id=${stationId}` : ''}`),
    enabled: Boolean(siteId),
    refetchInterval: readOnly ? false : 60_000,
  });

  const createType = Form.useWatch('operation_type', createForm) as string | undefined;
  const createStation = Form.useWatch('station_id', createForm) as number | undefined;
  const hintStation = createStation ?? defaultStationId;
  const hint = useQuery({
    queryKey: ['gate-sequence-hint', siteId, hintStation, createType],
    queryFn: () => api<SequenceHint>(`/api/ops/gate/sequence-hint?site_id=${siteId}&station_id=${hintStation}&operation_type=${createType || 'adjust'}`),
    enabled: Boolean(siteId && createOpen && hintStation),
  });

  async function refreshOperations() {
    await qc.invalidateQueries({ queryKey: ['gate-operations'] });
    await qc.invalidateQueries({ queryKey: ['gate-ledger'] });
    await qc.invalidateQueries({ queryKey: ['gate-health'] });
    await qc.invalidateQueries({ queryKey: ['gate-state'] });
    onChanged?.();
  }

  const create = useMutation({
    mutationFn: (values: { station_id?: number; operation_type: string; target_opening_pct: number; reason: string; monitor?: string; planned_at?: dayjs.Dayjs | null; note?: string }) =>
      api<GateOperation>('/api/ops/gate/operations', {
        method: 'POST',
        body: jsonBody({
          site_id: siteId,
          station_id: values.station_id ?? defaultStationId,
          operation_type: values.operation_type,
          target_opening_pct: values.target_opening_pct,
          reason: values.reason,
          monitor: values.monitor || '',
          planned_at: values.planned_at ? values.planned_at.format('YYYY-MM-DDTHH:mm:ss') : null,
          note: values.note || '',
        }),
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
    mutationFn: ({ id, values }: { id: number; values: Record<string, unknown> }) =>
      api<GateOperation>(`/api/ops/gate/operations/${id}/execute`, { method: 'POST', body: jsonBody(values) }),
    onSuccess: async () => {
      message.success('执行记录已保存');
      setExecuting(null);
      executeForm.resetFields();
      await refreshOperations();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '保存执行记录失败'),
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
  const activeRows = rows.filter((row) => ['pending', 'approved'].includes(row.status));
  const scopedGate = stationId ? options.find((item) => item.id === stationId) : undefined;
  const scopeLabel = scopedGate ? ` · ${scopedGate.gate_no ? `${scopedGate.gate_no} 号孔` : scopedGate.name}` : '';

  function openCreate() {
    createForm.setFieldsValue({
      station_id: defaultStationId,
      operation_type: 'adjust',
      target_opening_pct: 0,
      reason: '',
      monitor: '',
      planned_at: null,
      note: '',
    });
    setCreateOpen(true);
  }
  function openApprove(row: GateOperation) {
    approveForm.setFieldsValue({ note: '' });
    setApproving(row);
  }
  function openExecute(row: GateOperation) {
    executeForm.setFieldsValue({
      after_opening_pct: row.target_opening_pct,
      monitor: row.monitor || '',
      exec_started_at: dayjs().subtract(15, 'minute'),
      exec_finished_at: dayjs(),
      level_up_before: null,
      level_down_before: null,
      level_up_after: null,
      level_down_after: null,
      // 流态、设备状态与检查项必须由执行人现场逐项确认，不能预填“正常/已检查”
      flow_regime: undefined,
      device_before: undefined,
      device_after: undefined,
      abnormal: '',
      measures: '',
      checklist: [],
      signature: actorName,
      note: '',
    });
    setExecuting(row);
  }
  function printTicket(row: PrintableTicket) {
    setPrinting(row);
    runGatePrint();
  }

  return (
    <Card
      size="small"
      title={`闸门操作票 ${rows.length} 条${scopeLabel}`}
      extra={canOperate && <Button type="primary" icon={<PlusOutlined />} onClick={openCreate} disabled={!options.length}>新建操作票</Button>}
    >
      {readOnly ? (
        <Alert
          className="section-row"
          type="info"
          showIcon
          message="操作票在“调度运用”中办理，这里只查看启闭记录、打印运行记录。"
          action={<Button size="small" onClick={() => navigate('/dispatch?tab=gates')}>去调度运用</Button>}
        />
      ) : (
        <Typography.Paragraph type="secondary">
          操作票先批准后执行；执行记录由操作人填写并签字，平台不根据遥测自动补造，遥测值只用于对账。
        </Typography.Paragraph>
      )}
      {activeRows.length > 0 && !readOnly ? (
        <Alert
          className="section-row"
          type="warning"
          showIcon
          message={`该范围有 ${activeRows.length} 张未办结票：${activeRows.slice(0, 3).map((row) => row.op_no).join('、')}${activeRows.length > 3 ? ' 等' : ''}`}
          description="同一闸孔同时存在多张未办结票时要先核对现场状态，避免目标开度互相矛盾。"
        />
      ) : null}
      {operations.isError ? <Alert type="error" showIcon message="启闭记录加载失败" /> : (
        <Table
          rowKey="id"
          size="small"
          loading={operations.isLoading}
          dataSource={rows}
          pagination={{ pageSize: 8, hideOnSinglePage: true }}
          scroll={{ x: 935 }}
          columns={[
            { title: '票号', dataIndex: 'op_no', width: 156, render: (value) => <Typography.Text copyable={{ text: value }} style={{ whiteSpace: 'nowrap' }}>{value || '—'}</Typography.Text> },
            { title: '闸孔', dataIndex: 'gate_no', width: 58, render: (value) => (value ? `${value} 号` : '—') },
            { title: '类型', dataIndex: 'operation_type', width: 80, render: (value) => OPERATION_TYPE[value] || value },
            {
              title: '开度变化 / 对账',
              width: 185,
              render: (_v, row) => {
                const delta = openingDelta(row.after_opening_pct, row.measured_opening_pct);
                return (
                  <>
                    <div>{row.before_opening_pct == null ? '—' : formatValue(row.before_opening_pct, 1)} → {formatValue(row.target_opening_pct, 1)}{row.after_opening_pct != null ? `（实际 ${formatValue(row.after_opening_pct, 1)}）` : ''}</div>
                    {row.after_opening_pct != null ? (
                      <Typography.Text type={delta.tone === 'warn' ? 'warning' : 'secondary'} style={{ fontSize: 12 }}>
                        {row.measured_opening_pct == null ? '无同时段遥测' : `遥测 ${formatValue(row.measured_opening_pct, 1)}% · ${delta.text}`}
                      </Typography.Text>
                    ) : null}
                  </>
                );
              },
            },
            { title: '状态', dataIndex: 'status', width: 84, render: (value) => <Tag color={OPERATION_STATUS[value]?.color}>{OPERATION_STATUS[value]?.text || value}</Tag> },
            { title: '申请 / 批准 / 监护', width: 140, render: (_v, row) => `${row.applicant || '—'} / ${row.approver || '—'} / ${row.monitor || '—'}` },
            {
              title: '操作', width: 190, render: (_v, row) => (
                <Space size={2} wrap>
                  <Button type="link" size="small" onClick={() => setViewing(row)}>详情</Button>
                  {canApprove && row.status === 'pending' && !(row.applicant === actorName && user?.role !== 'admin') && <Button type="link" size="small" onClick={() => openApprove(row)}>批准</Button>}
                  {canOperate && row.status === 'approved' && <Button type="link" size="small" onClick={() => openExecute(row)}>执行</Button>}
                  {canApprove && ['pending', 'approved'].includes(row.status) && (
                    <Button type="link" size="small" danger onClick={() => Modal.confirm({ title: '取消操作票', content: '取消后不能恢复。', okText: '取消操作票', cancelText: '返回', onOk: () => cancel.mutate(row.id) })}>取消</Button>
                  )}
                </Space>
              ),
            },
          ]}
          expandable={{
            expandedRowRender: (row) => (
              <Descriptions column={3} size="small">
                <Descriptions.Item label="计划时间">{row.planned_at ? formatBusinessTime(row.planned_at) : '—'}</Descriptions.Item>
                <Descriptions.Item label="关联指令">{row.dispatch_order_id ? `#${row.dispatch_order_id}` : '—'}</Descriptions.Item>
                <Descriptions.Item label="操作历时">{row.exec_started_at && row.exec_finished_at ? durationText(row.exec_started_at, row.exec_finished_at) : '—'}</Descriptions.Item>
                <Descriptions.Item label="操作原因" span={3}>{row.reason || '—'}</Descriptions.Item>
                <Descriptions.Item label="批准意见" span={3}>{row.approval_note || '—'}</Descriptions.Item>
                <Descriptions.Item label="异常情况" span={3}>{row.abnormal || '—'}</Descriptions.Item>
                <Descriptions.Item label="采取措施" span={3}>{row.measures || '—'}</Descriptions.Item>
                <Descriptions.Item label="备注" span={3}>{row.note || '—'}</Descriptions.Item>
              </Descriptions>
            ),
          }}
          locale={{ emptyText: '尚无启闭记录' }}
        />
      )}

      <Modal title="新建闸门操作票" open={createOpen} onCancel={() => setCreateOpen(false)} onOk={() => void createForm.submit()} okText="提交批准" confirmLoading={create.isPending} destroyOnClose width={620}>
        <Form name="gate-operation" form={createForm} layout="vertical" onFinish={(values) => create.mutate(values)}>
          <Row gutter={12}>
            {options.length > 1 ? (
              <Col span={8}>
                <Form.Item name="station_id" label="闸孔" rules={[{ required: true, message: '请选择闸孔' }]}>
                  <Select options={options.map((item) => ({ value: item.id, label: `${item.gate_no || '?'} 号孔 · ${item.name}` }))} />
                </Form.Item>
              </Col>
            ) : null}
            <Col span={options.length > 1 ? 8 : 12}><Form.Item name="operation_type" label="操作类型" rules={[{ required: true }]}><Select options={Object.entries(OPERATION_TYPE).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
            <Col span={options.length > 1 ? 8 : 12}><Form.Item name="target_opening_pct" label="目标开度（%）" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} min={0} max={100} step={0.5} /></Form.Item></Col>
          </Row>
          {hint.data ? (
            <Alert
              className="section-row"
              type={hint.data.applicable ? 'info' : 'success'}
              showIcon
              message={hint.data.text}
            />
          ) : null}
          <Row gutter={12}>
            <Col span={12}><Form.Item name="monitor" label="监护人"><Input placeholder="按两人操作要求填写监护人" /></Form.Item></Col>
            <Col span={12}><Form.Item name="planned_at" label="计划时间"><DatePicker showTime style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Form.Item name="reason" label="操作原因 / 依据" rules={[{ required: true, message: '请填写操作原因' }]}><Input.TextArea rows={3} placeholder="例如：降雨前预泄，按汛限水位控制要求降低库水位；有调度指令时写明指令号" /></Form.Item>
          <Form.Item name="note" label="备注"><Input /></Form.Item>
        </Form>
      </Modal>

      <Modal title="批准操作票" open={Boolean(approving)} onCancel={() => setApproving(null)} onOk={() => void approveForm.submit()} okText="批准" confirmLoading={approve.isPending} destroyOnClose>
        <Typography.Paragraph type="secondary">
          {approving ? `${approving.op_no} · ${approving.gate_no ? `${approving.gate_no} 号孔 ` : ''}${approving.gate_name} · ${OPERATION_TYPE[approving.operation_type]}至 ${formatValue(approving.target_opening_pct, 1)}%` : ''}
        </Typography.Paragraph>
        <Form name="gate-approve" form={approveForm} layout="vertical" onFinish={(values) => approving && approve.mutate({ id: approving.id, note: values.note || '' })}>
          <Form.Item name="note" label="批准意见"><Input.TextArea rows={2} placeholder="例如：同意，注意下游河道安全" /></Form.Item>
        </Form>
      </Modal>

      <Modal title="登记执行记录" open={Boolean(executing)} onCancel={() => setExecuting(null)} onOk={() => void executeForm.submit()} okText="保存并签字" confirmLoading={execute.isPending} destroyOnClose width={760}>
        <Typography.Paragraph type="secondary">
          {executing ? `${executing.op_no} · 目标 ${formatValue(executing.target_opening_pct, 1)}%；记录保存后随票归档，可按月导出、单独打印。` : ''}
        </Typography.Paragraph>
        <Form
          name="gate-execute"
          form={executeForm}
          layout="vertical"
          onFinish={(values) => executing && execute.mutate({
            id: executing.id,
            values: {
              ...values,
              exec_started_at: values.exec_started_at ? values.exec_started_at.format('YYYY-MM-DDTHH:mm:ss') : null,
              exec_finished_at: values.exec_finished_at ? values.exec_finished_at.format('YYYY-MM-DDTHH:mm:ss') : null,
            },
          })}
        >
          <Row gutter={12}>
            <Col span={8}><Form.Item name="after_opening_pct" label="执行后实际开度（%）" rules={[{ required: true }]}><InputNumber style={{ width: '100%' }} min={0} max={100} step={0.5} /></Form.Item></Col>
            <Col span={8}><Form.Item name="exec_started_at" label="操作开始" rules={[{ required: true }]}><DatePicker showTime style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={8}><Form.Item name="exec_finished_at" label="操作结束" rules={[{ required: true }]}><DatePicker showTime style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={6}><Form.Item name="level_up_before" label="操作前上游水位（m）"><InputNumber style={{ width: '100%' }} step={0.01} placeholder="留空取实测" /></Form.Item></Col>
            <Col span={6}><Form.Item name="level_down_before" label="操作前下游水位（m）"><InputNumber style={{ width: '100%' }} step={0.01} placeholder="留空取实测" /></Form.Item></Col>
            <Col span={6}><Form.Item name="level_up_after" label="操作后上游水位（m）"><InputNumber style={{ width: '100%' }} step={0.01} placeholder="留空取实测" /></Form.Item></Col>
            <Col span={6}><Form.Item name="level_down_after" label="操作后下游水位（m）"><InputNumber style={{ width: '100%' }} step={0.01} placeholder="留空取实测" /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={8}>
              <Form.Item name="flow_regime" label="流态">
                <Select options={[{ value: 'steady', label: '平稳' }, { value: 'unsteady', label: '波动' }, { value: 'mixed', label: '明满流交替' }, { value: 'unknown', label: '未记录' }]} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="device_before" label="操作前设备状况">
                <Select options={[{ value: 'normal', label: '正常' }, { value: 'abnormal', label: '异常' }]} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="device_after" label="操作后设备状况">
                <Select options={[{ value: 'normal', label: '正常' }, { value: 'abnormal', label: '异常' }]} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="checklist" label="操作前检查（电源、备用启闭方式、路径卡阻、限位）">
            <Checkbox.Group options={CHECKLIST_ITEMS.map((item) => ({ value: item.key, label: item.label }))} />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="abnormal" label="异常情况"><Input.TextArea rows={2} placeholder="无异常可留空" /></Form.Item></Col>
            <Col span={12}><Form.Item name="measures" label="采取的措施"><Input.TextArea rows={2} placeholder="填写异常情况时必须填写措施" /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="monitor" label="监护人"><Input placeholder="一人操作、一人监护" /></Form.Item></Col>
            <Col span={12}><Form.Item name="signature" label="操作人签字" rules={[{ required: true, message: '请填写签字人姓名' }]}><Input placeholder="输入姓名即视为签字确认" /></Form.Item></Col>
          </Row>
          <Form.Item name="note" label="执行说明"><Input.TextArea rows={2} /></Form.Item>
        </Form>
      </Modal>

      <Modal
        title={viewing ? `运行记录 · ${viewing.op_no}` : '运行记录'}
        open={Boolean(viewing)}
        onCancel={() => setViewing(null)}
        width={860}
        footer={
          <Space>
            <Button onClick={() => setViewing(null)}>关闭</Button>
            {viewing ? <Button type="primary" icon={<PrinterOutlined />} onClick={() => printTicket(viewing)}>打印记录</Button> : null}
          </Space>
        }
      >
        {viewing ? <GateTicketDetail ticket={viewing} /> : null}
      </Modal>

      {printing ? <GatePrintSheet ticket={printing} /> : null}
    </Card>
  );
}

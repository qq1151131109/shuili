import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Descriptions, Empty, Form, Input, InputNumber, Modal, Row, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { ModulePlaceholder } from '../../components/ModulePlaceholder';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime, formatValue } from '../../utils/display';

type GateState = {
  configured: boolean;
  station_id?: number;
  station_name?: string;
  unit?: string;
  value?: number | null;
  ts?: string | null;
  source?: string;
  warning?: string;
};

type MeasurementRow = { id: number; ts: string; value: number; quality: string; source: string };

type QualityIssue = {
  measurement_id: number;
  station_id: number;
  station_name: string;
  metric: string;
  ts: string;
  value: number;
  quality: string;
  note: string;
  updated_by: string;
  updated_at: string | null;
};

const QUALITY_TAG: Record<string, { text: string; color: string }> = {
  ok: { text: '正常', color: 'success' },
  suspect: { text: '可疑', color: 'warning' },
  bad: { text: '错误', color: 'error' },
};

type GateOperation = {
  id: number;
  station_id: number;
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

const OPERATION_TYPE: Record<string, string> = { open: '开闸', close: '关闸', adjust: '调整开度' };
const OPERATION_STATUS: Record<string, { text: string; color: string }> = {
  pending: { text: '待批准', color: 'gold' },
  approved: { text: '已批准', color: 'blue' },
  executed: { text: '已执行', color: 'success' },
  cancelled: { text: '已取消', color: 'default' },
};

export function GatePage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canOperate = user?.role !== 'viewer';
  const canApprove = user?.role === 'admin' || user?.role === 'manager';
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
  const series = useQuery({
    queryKey: ['gate-series', siteId, gateStationId],
    queryFn: () => api<MeasurementRow[]>(`/api/measurements?station_id=${gateStationId}&metric=gate&limit=50`),
    enabled: Boolean(gateStationId),
  });
  const operations = useQuery({
    queryKey: ['gate-operations', siteId],
    queryFn: () => api<GateOperation[]>(`/api/ops/gate/operations?site_id=${siteId}&limit=100`),
    enabled: Boolean(siteId),
  });

  async function refreshOperations() {
    await qc.invalidateQueries({ queryKey: ['gate-operations', siteId] });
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
  const pending = rows.filter((row) => row.status === 'pending').length;

  function openCreate() {
    createForm.setFieldsValue({ operation_type: 'adjust', target_opening_pct: gate.data?.value ?? 0, reason: '', note: '' });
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
    <div className="page-wrap">
      <PageHeader title="工情监测" description="闸门开度、启闭操作票与执行记录；操作结果由执行人填写，平台不根据遥测自动补造。" />
      {gate.isError ? <Alert type="error" showIcon message="闸门状态加载失败" /> : !gate.data ? null : !gate.data.configured ? (
        <Card size="small"><Empty description={gate.data.warning || '未接入闸门开度测点'} /></Card>
      ) : (
        <>
          <Row gutter={[12, 12]}>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="当前开度" value={formatValue(gate.data.value, 1, gate.data.unit)} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="采集时间" value={formatBusinessTime(gate.data.ts)} valueStyle={{ fontSize: 18 }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="数据来源" value={enumLabel(gate.data.source) || '—'} valueStyle={{ fontSize: 18 }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="待批准操作票" value={pending} valueStyle={{ color: pending ? '#d46b08' : undefined }} /></Card></Col>
          </Row>
          <Card size="small" title="开度过程" className="section-row">
            <Table
              rowKey="id"
              size="small"
              loading={series.isLoading}
              dataSource={series.data || []}
              pagination={{ pageSize: 6, hideOnSinglePage: true }}
              columns={[
                { title: '时间', dataIndex: 'ts', render: (value) => formatBusinessTime(value) },
                { title: '开度', dataIndex: 'value', render: (value) => formatValue(value, 1, gate.data.unit) },
                { title: '质量', dataIndex: 'quality', width: 100, render: (value) => <Tag color={QUALITY_TAG[value]?.color}>{QUALITY_TAG[value]?.text || value}</Tag> },
                { title: '来源', dataIndex: 'source', width: 120, render: (value) => enumLabel(value) },
              ]}
              locale={{ emptyText: '暂无闸门开度观测' }}
            />
          </Card>
          <Card
            size="small"
            title={`启闭记录 ${rows.length} 条`}
            className="section-row"
            extra={canOperate && <Button type="primary" icon={<PlusOutlined />} onClick={openCreate} disabled={!gate.data.configured}>新建操作票</Button>}
          >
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
                  { title: '开度变化', width: 140, render: (_v, row) => `${row.before_opening_pct == null ? '—' : formatValue(row.before_opening_pct, 1)} → ${formatValue(row.target_opening_pct, 1)}${row.after_opening_pct != null ? `（实际 ${formatValue(row.after_opening_pct, 1)}）` : ''}` },
                  { title: '状态', dataIndex: 'status', width: 100, render: (value) => <Tag color={OPERATION_STATUS[value]?.color}>{OPERATION_STATUS[value]?.text || value}</Tag> },
                  { title: '申请人 / 批准人', width: 140, render: (_v, row) => `${row.applicant || '—'} / ${row.approver || '—'}` },
                  { title: '计划时间', dataIndex: 'planned_at', width: 150, render: (value) => value ? formatBusinessTime(value) : '—' },
                  {
                    title: '操作', key: 'actions', width: 150, render: (_v, row) => (
                      <Space size={4} wrap>
                        {canApprove && row.status === 'pending' && !(row.applicant === actorName && user?.role !== 'admin') && <Button type="link" size="small" onClick={() => openApprove(row)}>批准</Button>}
                        {canOperate && row.status === 'approved' && <Button type="link" size="small" onClick={() => openExecute(row)}>登记执行</Button>}
                        {canApprove && ['pending', 'approved'].includes(row.status) && (
                          <Button type="link" size="small" danger onClick={() => Modal.confirm({ title: '取消操作票', content: '取消后不能恢复。', okText: '取消操作票', cancelText: '返回', onOk: () => cancel.mutate(row.id) })}>取消</Button>
                        )}
                      </Space>
                    ),
                  },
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
          </Card>
        </>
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
    </div>
  );
}

export function WeatherPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '气象监测',
        summary: '气温、降水、风速风向与雷达回波；当前未接入气象数据源。',
        status: '未接入',
        items: [
          { name: '站点气象（气温、湿度、风速风向、气压）', source: '气象站 / 气象部门接口', status: '未接入' },
          { name: '面雨量与雷达回波', source: '气象部门数据接口', status: '未接入' },
          { name: '气象预警信号', source: '气象预警发布接口', status: '未接入' },
          { name: '短期与中期天气预报', source: '气象部门预报接口', status: '未接入' },
        ],
        related: [{ label: '水情监测', path: '/monitoring/rain' }, { label: '水情预报', path: '/forecast' }],
      }}
    />
  );
}

export function TermitePage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '白蚁危害监测',
        summary: '白蚁监测桩、诱杀装置与检查记录；当前只有资产台账，没有监测数据。',
        status: '未接入',
        items: [
          { name: '白蚁监测桩状态', source: '白蚁监测设备', status: '未接入' },
          { name: '诱杀装置与用药记录', source: '现场防治记录', status: '未录入' },
          { name: '危害等级与处理', source: '安全监测 / 巡检', status: '未配置' },
        ],
        related: [{ label: '安全监测', path: '/monitoring/safety' }, { label: '设备运行监控', path: '/devices' }],
      }}
    />
  );
}

export function IntrusionPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '入侵检测告警',
        summary: '摄像机智能分析的人员闯入、越界与徘徊告警；当前视频只做水位识别，未接入智能分析。',
        status: '未接入',
        items: [
          { name: '人员闯入 / 越界告警', source: '视频智能分析', status: '未接入' },
          { name: '告警抓拍与录像片段', source: '视频平台 / 录像存储', status: '未接入' },
          { name: '告警联动与处置', source: '预警 / 值班处置', status: '未配置' },
        ],
        related: [{ label: '视频水尺', path: '/video-gauge' }, { label: '预警', path: '/alarms' }],
      }}
    />
  );
}


export function QualityPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canScan = user?.role !== 'viewer';
  const issues = useQuery({
    queryKey: ['quality-issues', siteId],
    queryFn: () => api<QualityIssue[]>(`/api/quality/issues?site_id=${siteId}&limit=300`),
    enabled: Boolean(siteId),
  });
  const scan = useMutation({
    mutationFn: () => api<{ scanned: number; issue_count: number }>(`/api/quality/scan?site_id=${siteId}&hours=24`, { method: 'POST' }),
    onSuccess: async (result) => {
      message.success(`扫描 ${result.scanned} 条观测，发现 ${result.issue_count} 条异常`);
      await qc.invalidateQueries({ queryKey: ['quality-issues', siteId] });
      await issues.refetch();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '扫描失败'),
  });

  return (
    <div className="page-wrap">
      <PageHeader
        title="数据质量"
        description="缺报、突跳、不变与量程越界的扫描结果；只列出平台实际标记的观测。"
        extra={<Button icon={<ReloadOutlined />} loading={scan.isPending} disabled={!canScan || !siteId} onClick={() => scan.mutate()}>运行扫描</Button>}
      />
      {issues.isError ? <Alert type="error" showIcon message="质量记录加载失败" /> : (
        <Card size="small" title={`异常观测 ${issues.data?.length || 0} 条`}>
          <Table
            rowKey="measurement_id"
            size="small"
            loading={issues.isLoading}
            dataSource={issues.data || []}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            columns={[
              { title: '时间', dataIndex: 'ts', width: 150, render: (value) => formatBusinessTime(value) },
              { title: '测站', dataIndex: 'station_name' },
              { title: '指标', dataIndex: 'metric', width: 100, render: (value) => enumLabel(value) },
              { title: '数值', dataIndex: 'value', width: 110, render: (value) => formatValue(value, 3) },
              { title: '质量', dataIndex: 'quality', width: 90, render: (value) => <Tag color={QUALITY_TAG[value]?.color}>{QUALITY_TAG[value]?.text || value}</Tag> },
              { title: '原因', dataIndex: 'note', render: (value) => value || '—' },
              { title: '处理人', dataIndex: 'updated_by', width: 110, render: (value) => value || '—' },
              { title: '处理时间', dataIndex: 'updated_at', width: 160, render: (value) => value ? formatBusinessTime(value) : '—' },
            ]}
            locale={{ emptyText: '当前没有质量异常记录' }}
          />
          <Descriptions size="small" column={1} className="section-row">
            <Descriptions.Item label="扫描规则">
              <Typography.Text type="secondary">量程越界；非雨量指标相邻值突跳（6×MAD 或量程 8%）；非雨量指标连续 6 点不变。</Typography.Text>
            </Descriptions.Item>
          </Descriptions>
        </Card>
      )}
    </div>
  );
}

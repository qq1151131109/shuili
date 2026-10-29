import { Alert, Button, Card, Col, DatePicker, Descriptions, Form, Input, Modal, Row, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs, { type Dayjs } from 'dayjs';
import { useState } from 'react';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { QueryFailureText } from '../../components/QueryState';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import './dam-condition.css';

type Defect = {
  id: number;
  level: string;
  identified_on: string | null;
  defect_types: string[];
  conclusion: string;
  authority: string;
  document_no: string;
  restriction: string;
  status: string;
  plan: string;
  closed_on: string | null;
  note: string;
  created_by: string;
  created_at: string;
};

type Decommission = {
  id: number;
  kind: string;
  reason: string;
  technical_conclusion: string;
  authority: string;
  approval_no: string;
  approved_on: string | null;
  status: string;
  effective_on: string | null;
  file_url: string;
  file_name: string;
  note: string;
  created_by: string;
  created_at: string;
  updated_at: string;
};

type Summary = {
  site_name: string;
  safety_category: string;
  is_defect: boolean;
  defect_level: string;
  defect_since: string | null;
  restriction: string;
  defect_status: string;
  defect_count: number;
  latest_identified_on: string | null;
  decommission_total: number;
  decommission_open: number;
  decommission_effective: number;
  note: string;
};

const LEVELS: Record<string, { text: string; color: string }> = {
  class1: { text: '一类坝', color: 'success' },
  class2: { text: '二类坝', color: 'warning' },
  class3: { text: '三类坝（病险）', color: 'error' },
};
const DEFECT_TYPES: Record<string, string> = {
  flood: '防洪能力不足', structure: '结构缺陷', seepage: '渗流隐患', metal: '金属结构与机电', other: '其他',
};
const DEFECT_STATUS: Record<string, { text: string; color: string }> = {
  identified: { text: '已认定', color: 'error' },
  rectifying: { text: '整改中', color: 'processing' },
  closed: { text: '已销号', color: 'success' },
};
const KINDS: Record<string, string> = { downgrade: '降等', scrap: '报废' };
const DECOMMISSION_STATUS: Record<string, { text: string; color: string }> = {
  draft: { text: '草稿', color: 'default' },
  submitted: { text: '已上报', color: 'processing' },
  approved: { text: '已批复', color: 'blue' },
  rejected: { text: '未通过', color: 'error' },
  effective: { text: '已生效', color: 'success' },
};

const toStr = (value: unknown) => (value && dayjs.isDayjs(value) ? value.format('YYYY-MM-DD') : null);

function useCondition() {
  const { siteId } = useSite();
  const summary = useQuery({
    queryKey: ['dam-condition-summary', siteId],
    queryFn: () => api<Summary>(`/api/dam-condition/summary?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  return { siteId, summary };
}

export function DangerousPage() {
  const { user } = useAuth();
  const { siteId, summary } = useCondition();
  const qc = useQueryClient();
  const canWrite = user?.role === 'admin' || user?.role === 'manager';
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Defect | null>(null);
  const [form] = Form.useForm();

  const defects = useQuery({
    queryKey: ['dam-defects', siteId],
    queryFn: () => api<Defect[]>(`/api/dam-condition/defects?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['dam-defects'] });
    void qc.invalidateQueries({ queryKey: ['dam-condition-summary'] });
  };
  const fail = (error: Error) => message.error(error.message);

  const save = useMutation({
    mutationFn: async (values: Record<string, unknown>) => {
      // 销号日期由后端按状态迁移维护，前端不再回传，避免编辑其它字段时改写历史日期
      const payload = { ...values, identified_on: toStr(values.identified_on) };
      return editing
        ? api(`/api/dam-condition/defects/${editing.id}`, { method: 'PATCH', body: jsonBody(payload) })
        : api('/api/dam-condition/defects', { method: 'POST', body: jsonBody({ ...payload, site_id: siteId }) });
    },
    onSuccess: () => { message.success(editing ? '认定记录已更新' : '病险认定已登记'); setOpen(false); setEditing(null); form.resetFields(); refresh(); },
    onError: fail,
  });
  const markClosed = useMutation({
    mutationFn: (record: Defect) =>
      api(`/api/dam-condition/defects/${record.id}`, { method: 'PATCH', body: jsonBody({ status: 'closed' }) }),
    onSuccess: () => { message.success('已销号，取消病险标记'); refresh(); },
    onError: fail,
  });

  const body = summary.data;
  const rows = defects.data || [];

  const startEdit = (record: Defect | null) => {
    setEditing(record);
    form.resetFields();
    form.setFieldsValue(
      record
        ? {
            ...record,
            identified_on: record.identified_on ? dayjs(record.identified_on) : null,
          }
        : { level: 'class3', status: 'identified', defect_types: [], identified_on: dayjs() },
    );
    setOpen(true);
  };

  return (
    <div className="page-wrap">
      <PageHeader
        title="病险水库"
        description="登记主管部门的病险认定结论、限制运用措施与整改销号。平台不自行判定病险等级，也不据此自动调整调度参数。"
        extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => startEdit(null)} disabled={!canWrite}>登记认定</Button>}
      />

      {summary.isError && <Alert type="error" showIcon message="病险概况加载失败" description={summary.error instanceof Error ? summary.error.message : '请求失败'} />}

      <Card size="small" className="dam-defect-state" loading={summary.isLoading}>
        {body && (
          <>
            <Space wrap align="center">
              <Tag color={body.is_defect ? 'error' : 'success'} style={{ fontSize: 14, padding: '2px 10px' }}>
                {body.is_defect ? `病险水库 · ${LEVELS[body.defect_level]?.text || body.defect_level}` : '未登记未销号病险认定'}
              </Tag>
              {body.defect_since && <Typography.Text type="secondary">认定日期 {body.defect_since}</Typography.Text>}
              {body.latest_identified_on && body.latest_identified_on !== body.defect_since && (
                <Typography.Text type="secondary">最近鉴定 {body.latest_identified_on}</Typography.Text>
              )}
              <Typography.Text type="secondary">历史认定记录 {body.defect_count} 条</Typography.Text>
            </Space>
            {body.is_defect ? (
              <Alert
                className="dam-defect-restriction"
                type="warning"
                showIcon
                message="限制运用措施（按认定结论执行）"
                description={body.restriction || '认定记录未填写限制运用措施'}
              />
            ) : (
              <Typography.Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
                没有未销号的病险认定记录。若已由主管部门鉴定为二类/三类坝，请在此登记认定结论与限制运用措施。
              </Typography.Paragraph>
            )}
          </>
        )}
      </Card>

      <Card size="small" className="section-row" title={`病险认定记录 ${rows.length} 条`} loading={defects.isLoading}>
        <QueryFailureText label="病险认定记录" query={defects} />
        <Table<Defect>
          rowKey="id"
          size="small"
          dataSource={rows}
          pagination={{ pageSize: 8, hideOnSinglePage: true }}
          scroll={{ x: 1080 }}
          locale={{ emptyText: '还没有病险认定记录' }}
          expandable={{
            expandedRowRender: (row) => (
              <Descriptions column={1} size="small">
                <Descriptions.Item label="鉴定结论">{row.conclusion || '—'}</Descriptions.Item>
                <Descriptions.Item label="限制运用">{row.restriction || '—'}</Descriptions.Item>
                <Descriptions.Item label="整改计划">{row.plan || '—'}</Descriptions.Item>
                <Descriptions.Item label="备注">{row.note || '—'}</Descriptions.Item>
              </Descriptions>
            ),
          }}
          columns={[
            { title: '认定日期', dataIndex: 'identified_on', width: 112, render: (value: string | null) => value || '—' },
            { title: '安全类别', dataIndex: 'level', width: 132, render: (value: string) => <Tag color={LEVELS[value]?.color}>{LEVELS[value]?.text || value}</Tag> },
            {
              title: '病害类别', dataIndex: 'defect_types', width: 220,
              render: (value: string[]) => (value?.length ? value.map((item) => <Tag key={item}>{DEFECT_TYPES[item] || item}</Tag>) : '—'),
            },
            { title: '认定单位 / 文号', width: 200, render: (_v, row) => (
              <Space direction="vertical" size={0}>
                <span>{row.authority || '—'}</span>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>{row.document_no || '无文号'}</Typography.Text>
              </Space>
            ) },
            { title: '状态', dataIndex: 'status', width: 96, render: (value: string) => <Tag color={DEFECT_STATUS[value]?.color}>{DEFECT_STATUS[value]?.text || value}</Tag> },
            { title: '销号日期', dataIndex: 'closed_on', width: 112, render: (value: string | null) => value || '—' },
            {
              title: '操作', width: 150,
              render: (_v, row) =>
                !canWrite ? <Typography.Text type="secondary">—</Typography.Text> : (
                  <Space size={2} wrap>
                    <Button type="link" size="small" onClick={() => startEdit(row)}>编辑</Button>
                    {row.status !== 'closed' && (
                      <Button type="link" size="small" onClick={() => Modal.confirm({
                        title: '确认已销号？',
                        content: '销号后该记录不再计入病险状态。除险加固验收完成后再销号。',
                        okText: '确认销号', cancelText: '取消',
                        onOk: () => markClosed.mutate(row),
                      })}>销号</Button>
                    )}
                  </Space>
                ),
            },
          ]}
        />
        <Typography.Paragraph type="secondary" className="dam-defect-note">{body?.note || '病险等级以主管部门认定为准。'}</Typography.Paragraph>
      </Card>

      <Modal open={open} title={editing ? '编辑病险认定' : '登记病险认定'} okText="保存" cancelText="取消"
        confirmLoading={save.isPending} onCancel={() => { setOpen(false); setEditing(null); }} onOk={() => form.submit()} destroyOnClose width={680}>
        <Form form={form} layout="vertical" onFinish={(values) => save.mutate(values)}>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="level" label="安全类别"><Select options={Object.entries(LEVELS).map(([value, item]) => ({ value, label: item.text }))} /></Form.Item></Col>
            <Col span={8}><Form.Item name="identified_on" label="认定日期"><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={8}><Form.Item name="status" label="状态"><Select options={Object.entries(DEFECT_STATUS).map(([value, item]) => ({ value, label: item.text }))} /></Form.Item></Col>
          </Row>
          <Form.Item name="defect_types" label="病害类别">
            <Select mode="multiple" options={Object.entries(DEFECT_TYPES).map(([value, label]) => ({ value, label }))} placeholder="可多选" />
          </Form.Item>
          <Form.Item name="conclusion" label="鉴定结论"><Input.TextArea rows={2} maxLength={2000} showCount /></Form.Item>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="authority" label="认定单位"><Input maxLength={128} placeholder="县水利局" /></Form.Item></Col>
            <Col span={12}><Form.Item name="document_no" label="认定文号"><Input maxLength={128} /></Form.Item></Col>
          </Row>
          <Form.Item name="restriction" label="限制运用措施" rules={[{ required: true, message: '病险认定必须填写限制运用措施' }]}>
            <Input.TextArea rows={2} maxLength={2000} showCount placeholder="例如：主汛期限水位 117.50 m 运行，禁止蓄至正常蓄水位。" />
          </Form.Item>
          <Form.Item name="plan" label="整改计划"><Input.TextArea rows={2} maxLength={2000} showCount /></Form.Item>
          <Form.Item name="note" label="备注"><Input.TextArea rows={2} maxLength={2000} /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

export function DecommissionPage() {
  const { user } = useAuth();
  const { siteId, summary } = useCondition();
  const qc = useQueryClient();
  const canWrite = user?.role === 'admin' || user?.role === 'manager';
  const [open, setOpen] = useState(false);
  const [approving, setApproving] = useState<Decommission | null>(null);
  const [form] = Form.useForm();
  const [approveForm] = Form.useForm();

  const requests = useQuery({
    queryKey: ['decommission-requests', siteId],
    queryFn: () => api<Decommission[]>(`/api/dam-condition/decommissions?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['decommission-requests'] });
    void qc.invalidateQueries({ queryKey: ['dam-condition-summary'] });
  };
  const fail = (error: Error) => message.error(error.message);

  const create = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      api('/api/dam-condition/decommissions', {
        method: 'POST',
        body: jsonBody({ ...values, site_id: siteId, status: 'submitted' }),
      }),
    onSuccess: () => { message.success('降等报废申请已登记'); setOpen(false); form.resetFields(); refresh(); },
    onError: fail,
  });
  const approve = useMutation({
    mutationFn: (values: { approval_no: string; approved_on: Dayjs; status: string; note?: string }) =>
      api(`/api/dam-condition/decommissions/${approving?.id}`, {
        method: 'PATCH',
        body: jsonBody({ ...values, approved_on: toStr(values.approved_on) }),
      }),
    onSuccess: () => { message.success('批复信息已登记'); setApproving(null); approveForm.resetFields(); refresh(); },
    onError: fail,
  });
  const effective = useMutation({
    mutationFn: (request: Decommission) =>
      api(`/api/dam-condition/decommissions/${request.id}`, { method: 'PATCH', body: jsonBody({ status: 'effective' }) }),
    onSuccess: () => { message.success('已标记生效；水库名录请同步人工维护'); refresh(); },
    onError: fail,
  });

  const body = summary.data;
  const rows = requests.data || [];

  return (
    <div className="page-wrap">
      <PageHeader
        title="降等报废"
        description="降等与报废的申请、技术认定、主管部门批复与生效。批复后平台只留痕，水库名录与等级由人工同步维护。"
        extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => { form.resetFields(); form.setFieldsValue({ kind: 'downgrade' }); setOpen(true); }} disabled={!canWrite}>登记申请</Button>}
      />

      {requests.isError && <Alert type="error" showIcon message="申请列表加载失败" description={requests.error instanceof Error ? requests.error.message : '请求失败'} />}

      <Row gutter={[12, 12]}>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="申请总数" value={body?.decommission_total ?? 0} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="在办" value={body?.decommission_open ?? 0} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="已生效" value={body?.decommission_effective ?? 0} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="当前安全类别" value={body?.safety_category || '未登记'} valueStyle={{ fontSize: 20 }} /></Card></Col>
      </Row>

      <Card size="small" className="section-row" title={`降等报废申请 ${rows.length} 条`} loading={requests.isLoading}>
        <QueryFailureText label="降等报废申请" query={requests} />
        <QueryFailureText label="降等报废概况" query={summary} />
        <Table<Decommission>
          rowKey="id"
          size="small"
          dataSource={rows}
          pagination={{ pageSize: 8, hideOnSinglePage: true }}
          scroll={{ x: 1000 }}
          locale={{ emptyText: '还没有降等报废申请' }}
          expandable={{
            expandedRowRender: (row) => (
              <Descriptions column={1} size="small">
                <Descriptions.Item label="申请理由">{row.reason || '—'}</Descriptions.Item>
                <Descriptions.Item label="技术认定结论">{row.technical_conclusion || '—'}</Descriptions.Item>
                <Descriptions.Item label="批复文件">
                  {row.file_url ? <a href={row.file_url} target="_blank" rel="noreferrer">{row.file_name || '查看批复'}</a> : '未上传'}
                </Descriptions.Item>
                <Descriptions.Item label="备注">{row.note || '—'}</Descriptions.Item>
              </Descriptions>
            ),
          }}
          columns={[
            { title: '类型', dataIndex: 'kind', width: 80, render: (value: string) => <Tag color={value === 'scrap' ? 'error' : 'warning'}>{KINDS[value] || value}</Tag> },
            { title: '申请理由', dataIndex: 'reason', width: 240, ellipsis: true, render: (value: string) => value || '—' },
            { title: '批复文号', dataIndex: 'approval_no', width: 180, render: (value: string) => value || '—' },
            { title: '批复日期', dataIndex: 'approved_on', width: 112, render: (value: string | null) => value || '—' },
            { title: '生效日期', dataIndex: 'effective_on', width: 112, render: (value: string | null) => value || '—' },
            { title: '状态', dataIndex: 'status', width: 96, render: (value: string) => <Tag color={DECOMMISSION_STATUS[value]?.color}>{DECOMMISSION_STATUS[value]?.text || value}</Tag> },
            {
              title: '操作', width: 168,
              render: (_v, row) => {
                if (!canWrite) return <Typography.Text type="secondary">—</Typography.Text>;
                if (row.status === 'effective') return <Typography.Text type="secondary">已生效</Typography.Text>;
                return (
                  <Space size={2} wrap>
                    {['submitted', 'rejected'].includes(row.status) && (
                      <Button type="link" size="small" onClick={() => {
                        approveForm.resetFields();
                        approveForm.setFieldsValue({ approval_no: row.approval_no, approved_on: row.approved_on ? dayjs(row.approved_on) : null, status: 'approved' });
                        setApproving(row);
                      }}>登记批复</Button>
                    )}
                    {row.status === 'approved' && (
                      <Button type="link" size="small" onClick={() => Modal.confirm({
                        title: '标记为已生效？',
                        content: '生效后请同步维护水库名录与等级；平台不会自动改动基础档案。',
                        okText: '确认生效', cancelText: '取消',
                        onOk: () => effective.mutate(row),
                      })}>标记生效</Button>
                    )}
                  </Space>
                );
              },
            },
          ]}
        />
        <Typography.Paragraph type="secondary" className="dam-defect-note">{body?.note || '结论以主管部门批复为准。'}</Typography.Paragraph>
      </Card>

      <Modal open={open} title="登记降等报废申请" okText="上报" cancelText="取消" confirmLoading={create.isPending}
        onCancel={() => setOpen(false)} onOk={() => form.submit()} destroyOnClose width={640}>
        <Form form={form} layout="vertical" onFinish={(values) => create.mutate(values)}>
          <Form.Item name="kind" label="类型"><Select options={Object.entries(KINDS).map(([value, label]) => ({ value, label }))} /></Form.Item>
          <Form.Item name="reason" label="申请理由" rules={[{ required: true, message: '请填写申请理由' }]}>
            <Input.TextArea rows={3} maxLength={2000} showCount />
          </Form.Item>
          <Form.Item name="technical_conclusion" label="技术认定结论"><Input.TextArea rows={2} maxLength={2000} showCount /></Form.Item>
          <Form.Item name="authority" label="拟定批复单位"><Input maxLength={128} /></Form.Item>
        </Form>
      </Modal>

      <Modal open={Boolean(approving)} title="登记批复" okText="保存批复" cancelText="取消" confirmLoading={approve.isPending}
        onCancel={() => setApproving(null)} onOk={() => approveForm.submit()} destroyOnClose>
        <Form form={approveForm} layout="vertical" onFinish={(values) => approve.mutate(values)}>
          <Form.Item name="status" label="批复结果"><Select options={[
            { value: 'approved', label: '同意（已批复）' },
            { value: 'rejected', label: '不同意（未通过）' },
          ]} /></Form.Item>
          <Form.Item name="approval_no" label="批复文号" rules={[{ required: true, message: '请填写批复文号' }]}>
            <Input maxLength={128} />
          </Form.Item>
          <Form.Item name="approved_on" label="批复日期" rules={[{ required: true, message: '请选择批复日期' }]}>
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="note" label="备注"><Input.TextArea rows={2} maxLength={2000} /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

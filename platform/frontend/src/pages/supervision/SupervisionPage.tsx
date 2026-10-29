import { Alert, Button, Card, Col, DatePicker, Descriptions, Form, Input, Modal, Row, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { DownloadOutlined, PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useState } from 'react';
import { api, exportCsv, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { QueryFailureText } from '../../components/QueryState';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { formatBusinessTime } from '../../utils/display';
import './supervision.css';

type Task = {
  id: number;
  title: string;
  kind: string;
  source: string;
  leader: string;
  members: string;
  planned_on: string | null;
  started_on: string | null;
  ended_on: string | null;
  status: string;
  summary: string;
  created_by: string;
  created_at: string;
};

type Issue = {
  id: number;
  task_id: number | null;
  title: string;
  category: string;
  severity: string;
  description: string;
  status: string;
  responsible: string;
  due_on: string | null;
  rectification: string;
  evidence_url: string;
  evidence_name: string;
  closed_by: string;
  closed_at: string | null;
  created_at: string;
};

type Summary = {
  task_total: number;
  task_closed: number;
  issue_total: number;
  issue_open: number;
  issue_overdue: number;
  issue_major_open: number;
  issue_closed: number;
  close_rate: number | null;
  by_category: Record<string, number>;
  last_task: { title: string; ended_on: string | null; status: string } | null;
  overdue_issues: Array<{ id: number; title: string; responsible: string; due_on: string | null }>;
  note: string;
  today: string;
};

const KINDS: Record<string, string> = { superior: '上级检查', special: '专项督查', self: '自查', flood: '汛前检查' };
const TASK_KINDS: Record<string, string> = {
  superior: '上级检查', special: '专项督查', self: '自查', flood: '防汛检查',
};
const TASK_STATUS: Record<string, { text: string; color: string }> = {
  planned: { text: '待开展', color: 'default' },
  in_progress: { text: '进行中', color: 'processing' },
  closed: { text: '已结束', color: 'success' },
};
const CATEGORIES: Record<string, string> = {
  engineering: '工程', equipment: '设备', management: '管理', archive: '档案', safety: '安全',
};
const SEVERITIES: Record<string, { text: string; color: string }> = {
  major: { text: '重大', color: 'error' },
  medium: { text: '一般', color: 'warning' },
  minor: { text: '轻微', color: 'default' },
};
const ISSUE_STATUS: Record<string, { text: string; color: string }> = {
  open: { text: '待整改', color: 'error' },
  rectifying: { text: '整改中', color: 'processing' },
  closed: { text: '已销号', color: 'success' },
};

const toStr = (value: unknown) => (value && dayjs.isDayjs(value) ? value.format('YYYY-MM-DD') : null);

export function SupervisionPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canWrite = user?.role === 'admin' || user?.role === 'manager';
  const canReport = canWrite || user?.role === 'inspector';
  const [taskOpen, setTaskOpen] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const [closing, setClosing] = useState<Issue | null>(null);
  const [taskForm] = Form.useForm();
  const [issueForm] = Form.useForm();
  const [editingIssue, setEditingIssue] = useState<Issue | null>(null);
  const [closeForm] = Form.useForm();

  const summary = useQuery({
    queryKey: ['supervision-summary', siteId],
    queryFn: () => api<Summary>(`/api/supervision/summary?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const tasks = useQuery({
    queryKey: ['supervision-tasks', siteId],
    queryFn: () => api<Task[]>(`/api/supervision/tasks?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const issues = useQuery({
    queryKey: ['supervision-issues', siteId],
    queryFn: () => api<Issue[]>(`/api/supervision/issues?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['supervision-summary'] });
    void qc.invalidateQueries({ queryKey: ['supervision-tasks'] });
    void qc.invalidateQueries({ queryKey: ['supervision-issues'] });
  };
  const fail = (error: Error) => message.error(error.message);

  const createTask = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      api('/api/supervision/tasks', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) }),
    onSuccess: () => { message.success('督查任务已登记'); setTaskOpen(false); taskForm.resetFields(); refresh(); },
    onError: fail,
  });
  const closeTask = useMutation({
    mutationFn: (taskId: number) =>
      api(`/api/supervision/tasks/${taskId}`, { method: 'PATCH', body: jsonBody({ status: 'closed' }) }),
    onSuccess: () => { message.success('督查任务已结束'); refresh(); },
    onError: fail,
  });
  const createIssue = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      api('/api/supervision/issues', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) }),
    onSuccess: () => { message.success('问题已登记'); setIssueOpen(false); issueForm.resetFields(); refresh(); },
    onError: fail,
  });
  const updateIssue = useMutation({
    mutationFn: (payload: { id: number; values: Record<string, unknown> }) =>
      api(`/api/supervision/issues/${payload.id}`, { method: 'PATCH', body: jsonBody(payload.values) }),
    onSuccess: () => { message.success('问题已更新'); setIssueOpen(false); setEditingIssue(null); issueForm.resetFields(); refresh(); },
    onError: fail,
  });
  function openIssue(row?: Issue) {
    issueForm.resetFields();
    setEditingIssue(row || null);
    issueForm.setFieldsValue(row ? {
      title: row.title, category: row.category, severity: row.severity,
      due_on: row.due_on ? dayjs(row.due_on) : null, responsible: row.responsible,
      task_id: row.task_id ?? undefined, description: row.description,
    } : { severity: 'medium', category: 'engineering' });
    setIssueOpen(true);
  }
  const rectify = useMutation({
    mutationFn: (issueId: number) => api(`/api/supervision/issues/${issueId}/rectify`, { method: 'POST' }),
    onSuccess: () => { message.success('已转为整改中'); refresh(); },
    onError: fail,
  });
  const closeIssue = useMutation({
    mutationFn: (values: { rectification: string; evidence_name?: string; evidence_url?: string }) =>
      api(`/api/supervision/issues/${closing?.id}/close`, { method: 'POST', body: jsonBody(values) }),
    onSuccess: () => { message.success('问题已销号'); setClosing(null); closeForm.resetFields(); refresh(); },
    onError: fail,
  });

  const body = summary.data;
  const taskRows = tasks.data || [];
  const issueRows = issues.data || [];
  const issueCountByTask = new Map<number, number>();
  for (const issue of issueRows) {
    if (issue.task_id) issueCountByTask.set(issue.task_id, (issueCountByTask.get(issue.task_id) || 0) + 1);
  }

  return (
    <div className="page-wrap">
      <PageHeader
        title="运行管理督查"
        description="上级检查、专项督查与自查的问题清单和整改销号。平台只记录过程与结论，不代替主管部门下达处理决定。"
        extra={
          <Space wrap>
            <Button icon={<PlusOutlined />} onClick={() => { taskForm.resetFields(); taskForm.setFieldsValue({ kind: 'superior', status: 'in_progress', started_on: dayjs() }); setTaskOpen(true); }} disabled={!canWrite}>
              登记督查
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => openIssue()} disabled={!canReport}>
              登记问题
            </Button>
          </Space>
        }
      />

      {summary.isError && <Alert type="error" showIcon message="督查概况加载失败" description={summary.error instanceof Error ? summary.error.message : '请求失败'} />}

      <Row gutter={[12, 12]} className="supervision-kpi">
        <Col xs={12} xl={6}><Card size="small"><Statistic title="督查任务" value={body?.task_total ?? 0} suffix="次" /><Typography.Text type="secondary" style={{ fontSize: 12 }}>已结束 {body?.task_closed ?? 0} 次</Typography.Text></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="未闭环问题" value={body?.issue_open ?? 0} valueStyle={{ color: (body?.issue_open ?? 0) > 0 ? '#b45309' : undefined }} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="逾期未整改" value={body?.issue_overdue ?? 0} valueStyle={{ color: (body?.issue_overdue ?? 0) > 0 ? '#c0392b' : undefined }} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="销号率" value={body?.close_rate == null ? '—' : `${(body.close_rate * 100).toFixed(1)}%`} /></Card></Col>
      </Row>

      {body && body.issue_overdue > 0 && (
        <Alert
          className="section-row"
          type="warning"
          showIcon
          message={`${body.issue_overdue} 项问题已过整改期限仍未销号`}
          description={
            <Space direction="vertical" size={2}>
              {body.overdue_issues.map((issue) => (
                <span key={issue.id}>{issue.title}（{issue.responsible || '未指派'}，期限 {issue.due_on || '未填'}）</span>
              ))}
            </Space>
          }
        />
      )}

      <Card size="small" className="section-row" title={`督查任务 ${taskRows.length} 次`} loading={tasks.isLoading} extra={<Button icon={<DownloadOutlined />} onClick={() => exportCsv('督查任务.csv', ['名称', '类型', '来源', '组长', '成员', '计划', '开始', '结束', '状态'], taskRows.map((row) => [row.title, TASK_KINDS[row.kind] || row.kind, row.source, row.leader, row.members, row.planned_on, row.started_on, row.ended_on, TASK_STATUS[row.status]?.text || row.status]))}>导出 CSV</Button>}>
        <QueryFailureText label="督查任务" query={tasks} />
        <Table<Task>
          rowKey="id"
          size="small"
          dataSource={taskRows}
          pagination={{ pageSize: 8, hideOnSinglePage: true }}
          scroll={{ x: 1000 }}
          locale={{ emptyText: '还没有督查任务' }}
          expandable={{
            expandedRowRender: (row) => {
              const related = issueRows.filter((issue) => issue.task_id === row.id);
              if (!related.length) return <Typography.Text type="secondary">本次督查未登记问题。</Typography.Text>;
              return (
                <Space direction="vertical" size={6} style={{ width: '100%' }}>
                  {related.map((issue) => (
                    <Space key={issue.id} wrap>
                      <Tag color={SEVERITIES[issue.severity]?.color}>{SEVERITIES[issue.severity]?.text}</Tag>
                      <span>{issue.title}</span>
                      <Tag color={ISSUE_STATUS[issue.status]?.color}>{ISSUE_STATUS[issue.status]?.text}</Tag>
                    </Space>
                  ))}
                </Space>
              );
            },
          }}
          columns={[
            { title: '督查名称', dataIndex: 'title', width: 220, ellipsis: true },
            { title: '类型', dataIndex: 'kind', width: 96, render: (value: string) => KINDS[value] || value },
            { title: '组织单位', dataIndex: 'source', width: 130, render: (value: string) => value || '—' },
            {
              title: '时间', width: 180,
              render: (_v, row) => (
                <Space direction="vertical" size={0}>
                  <span>{row.started_on || row.planned_on || '未定'}</span>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {row.ended_on ? `结束 ${row.ended_on}` : '进行中'}
                  </Typography.Text>
                </Space>
              ),
            },
            { title: '发现问题', width: 92, align: 'right', render: (_v, row) => issueCountByTask.get(row.id) || 0 },
            { title: '状态', dataIndex: 'status', width: 96, render: (value: string) => <Tag color={TASK_STATUS[value]?.color}>{TASK_STATUS[value]?.text || value}</Tag> },
            {
              title: '操作', width: 96,
              render: (_v, row) =>
                row.status !== 'closed' && canWrite ? (
                  <Button type="link" size="small" onClick={() => Modal.confirm({ title: '结束本次督查？', content: '结束后仍可继续补登问题。', okText: '结束督查', cancelText: '取消', onOk: () => closeTask.mutate(row.id) })}>
                    结束督查
                  </Button>
                ) : (
                  <Typography.Text type="secondary">—</Typography.Text>
                ),
            },
          ]}
        />
      </Card>

      <Card size="small" className="section-row" title={`问题清单 ${issueRows.length} 项`} loading={issues.isLoading} extra={<Button icon={<DownloadOutlined />} onClick={() => exportCsv('督查问题.csv', ['问题', '类别', '等级', '责任人', '整改期限', '状态', '整改措施', '销号时间'], issueRows.map((row) => [row.title, CATEGORIES[row.category] || row.category, SEVERITIES[row.severity]?.text || row.severity, row.responsible, row.due_on, ISSUE_STATUS[row.status]?.text || row.status, row.rectification, row.closed_at ? formatBusinessTime(row.closed_at) : '']))}>导出 CSV</Button>}>
        <QueryFailureText label="问题清单" query={issues} />
        <Table<Issue>
          rowKey="id"
          size="small"
          dataSource={issueRows}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          scroll={{ x: 1080 }}
          locale={{ emptyText: '还没有登记督查问题' }}
          expandable={{
            rowExpandable: (row) => Boolean(row.description || row.rectification || row.evidence_name),
            expandedRowRender: (row) => (
              <Descriptions column={1} size="small">
                <Descriptions.Item label="问题描述">{row.description || '未填写'}</Descriptions.Item>
                <Descriptions.Item label="整改措施">{row.rectification || '未填写'}</Descriptions.Item>
                <Descriptions.Item label="整改凭证">
                  {row.evidence_url ? <a href={row.evidence_url} target="_blank" rel="noreferrer">{row.evidence_name || '查看凭证'}</a> : '—'}
                </Descriptions.Item>
                <Descriptions.Item label="销号">{row.closed_at ? `${row.closed_by || '—'} · ${formatBusinessTime(row.closed_at)}` : '未销号'}</Descriptions.Item>
              </Descriptions>
            ),
          }}
          columns={[
            { title: '问题', dataIndex: 'title', width: 232, ellipsis: true },
            { title: '类别', dataIndex: 'category', width: 78, render: (value: string) => CATEGORIES[value] || value },
            { title: '等级', dataIndex: 'severity', width: 78, render: (value: string) => <Tag color={SEVERITIES[value]?.color}>{SEVERITIES[value]?.text}</Tag> },
            { title: '责任人', dataIndex: 'responsible', width: 92, render: (value: string) => value || '—' },
            {
              title: '整改期限', dataIndex: 'due_on', width: 132,
              render: (value: string | null, row) => {
                if (!value) return '未定';
                const overdue = row.status !== 'closed' && body && value < body.today;
                return (
                  <Space direction="vertical" size={0}>
                    <span>{value}</span>
                    {overdue && <Tag color="error" style={{ marginInlineEnd: 0 }}>已逾期</Tag>}
                  </Space>
                );
              },
            },
            { title: '状态', dataIndex: 'status', width: 92, render: (value: string) => <Tag color={ISSUE_STATUS[value]?.color}>{ISSUE_STATUS[value]?.text}</Tag> },
            {
              title: '操作', width: 168,
              render: (_v, row) => {
                if (row.status === 'closed') return <Typography.Text type="secondary">已销号</Typography.Text>;
                if (!canReport) return <Typography.Text type="secondary">—</Typography.Text>;
                return (
                  <Space size={2} wrap>
                    {row.status === 'open' && (
                      <Button type="link" size="small" onClick={() => rectify.mutate(row.id)}>开始整改</Button>
                    )}
                    <Button type="link" size="small" onClick={() => openIssue(row)}>编辑</Button>
                    {canWrite && (
                      <Button type="link" size="small" onClick={() => { closeForm.resetFields(); setClosing(row); }}>销号</Button>
                    )}
                  </Space>
                );
              },
            },
          ]}
        />
        <Typography.Paragraph type="secondary" className="supervision-note">
          {body?.note || '销号必须填写整改措施；逾期只作自查提示。'}
        </Typography.Paragraph>
      </Card>

      <Modal open={taskOpen} title="登记督查任务" okText="保存" cancelText="取消" confirmLoading={createTask.isPending}
        onCancel={() => setTaskOpen(false)} onOk={() => taskForm.submit()} destroyOnClose width={640}>
        <Form form={taskForm} layout="vertical" onFinish={(values) => createTask.mutate({
          ...values,
          planned_on: toStr(values.planned_on),
          started_on: toStr(values.started_on),
          ended_on: toStr(values.ended_on),
        })}>
          <Form.Item name="title" label="督查名称" rules={[{ required: true, message: '请填写督查名称' }]}>
            <Input maxLength={200} placeholder="例如：2026 年汛前专项督查" />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="kind" label="类型"><Select options={Object.entries(KINDS).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
            <Col span={12}><Form.Item name="status" label="状态"><Select options={Object.entries(TASK_STATUS).map(([value, item]) => ({ value, label: item.text }))} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="source" label="组织单位"><Input maxLength={64} placeholder="县水利局" /></Form.Item></Col>
            <Col span={12}><Form.Item name="leader" label="组长"><Input maxLength={64} /></Form.Item></Col>
          </Row>
          <Form.Item name="members" label="成员"><Input maxLength={255} placeholder="用顿号分隔" /></Form.Item>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="planned_on" label="计划时间"><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={8}><Form.Item name="started_on" label="开始时间"><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={8}><Form.Item name="ended_on" label="结束时间"><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Form.Item name="summary" label="督查结论"><Input.TextArea rows={3} maxLength={2000} showCount /></Form.Item>
        </Form>
      </Modal>

      <Modal open={issueOpen} title={editingIssue ? `编辑问题 · ${editingIssue.title}` : '登记督查问题'} okText="保存" cancelText="取消"
        confirmLoading={createIssue.isPending || updateIssue.isPending}
        onCancel={() => { setIssueOpen(false); setEditingIssue(null); }} onOk={() => issueForm.submit()} destroyOnClose width={720}>
        <Form form={issueForm} layout="vertical" onFinish={(values) => {
          const payload = { ...values, due_on: toStr(values.due_on), task_id: values.task_id ?? null };
          if (editingIssue) updateIssue.mutate({ id: editingIssue.id, values: payload });
          else createIssue.mutate(payload);
        }}>
          <Form.Item name="title" label="问题标题" rules={[{ required: true, message: '请填写问题标题' }]}>
            <Input maxLength={200} placeholder="例如：启闭机室应急照明缺失" />
          </Form.Item>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="category" label="类别"><Select options={Object.entries(CATEGORIES).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
            <Col span={8}><Form.Item name="severity" label="等级"><Select options={Object.entries(SEVERITIES).map(([value, item]) => ({ value, label: item.text }))} /></Form.Item></Col>
            <Col span={8}><Form.Item name="due_on" label="整改期限"><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="responsible" label="责任人"><Input maxLength={64} /></Form.Item></Col>
            <Col span={12}>
              <Form.Item name="task_id" label="关联督查">
                <Select allowClear placeholder="可不关联" options={taskRows.map((task) => ({ value: task.id, label: task.title }))} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="description" label="问题描述"><Input.TextArea rows={3} maxLength={2000} showCount /></Form.Item>
        </Form>
      </Modal>

      <Modal open={Boolean(closing)} title={`问题销号 · ${closing?.title || ''}`} okText="确认销号" cancelText="取消"
        confirmLoading={closeIssue.isPending} onCancel={() => setClosing(null)} onOk={() => closeForm.submit()} destroyOnClose>
        <Form form={closeForm} layout="vertical" onFinish={(values) => closeIssue.mutate(values)}>
          <Form.Item name="rectification" label="整改措施" rules={[{ required: true, message: '销号前请填写整改措施' }]}>
            <Input.TextArea rows={3} maxLength={2000} showCount placeholder="写明整改内容、完成时间与验收情况" />
          </Form.Item>
          <Form.Item name="evidence_name" label="凭证名称"><Input maxLength={120} placeholder="例如：验收单.pdf" /></Form.Item>
          <Form.Item name="evidence_url" label="凭证地址"><Input maxLength={255} placeholder="/uploads/supervision/1/xxx.pdf" /></Form.Item>
          <Typography.Text type="secondary">凭证地址来自资料上传；没有凭证时可留空，但整改措施必须填写。</Typography.Text>
        </Form>
      </Modal>
    </div>
  );
}

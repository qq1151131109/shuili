import { Alert, Button, Card, Col, DatePicker, Form, Input, Modal, Row, Select, Space, Statistic, Switch, Table, Tag, Typography, message } from 'antd';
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
import './termite.css';

type Point = {
  id: number;
  code: string;
  name: string;
  kind: string;
  location: string;
  lon: number | null;
  lat: number | null;
  installed_on: string | null;
  device_status: string;
  hazard_level: string;
  last_checked_on: string | null;
  note: string;
  created_at: string;
};

type Check = {
  id: number;
  point_id: number;
  checked_on: string;
  result: string;
  severity: string;
  action: string;
  note: string;
  photo_url: string;
  recorded_by: string;
  created_at: string;
};

type Summary = {
  point_total: number;
  point_attention: number;
  point_offline: number;
  severe_total: number;
  unchecked_overdue: number;
  check_total: number;
  last_checked_on: string | null;
  worst_hazard: string;
  open_orders: number;
  device_feed: string;
  note: string;
};

const KINDS: Record<string, string> = { pile: '监测桩', bait: '诱杀装置' };
const DEVICE_STATUS: Record<string, { text: string; color: string }> = {
  normal: { text: '正常', color: 'success' },
  offline: { text: '离线', color: 'default' },
  damaged: { text: '损坏', color: 'error' },
};
const HAZARD: Record<string, { text: string; color: string }> = {
  none: { text: '未见危害', color: 'success' },
  light: { text: '轻度', color: 'warning' },
  moderate: { text: '中度', color: 'error' },
  severe: { text: '重度', color: 'error' },
};
const RESULTS: Record<string, { text: string; color: string }> = {
  normal: { text: '正常', color: 'success' },
  termite: { text: '发现白蚁', color: 'error' },
  damaged: { text: '装置损坏', color: 'warning' },
};

const toStr = (value: unknown) => (value && dayjs.isDayjs(value) ? value.format('YYYY-MM-DD') : null);

export function TermitePage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canWrite = user?.role === 'admin' || user?.role === 'manager';
  const canCheck = canWrite || user?.role === 'inspector';
  const [pointOpen, setPointOpen] = useState(false);
  const [editingPoint, setEditingPoint] = useState<Point | null>(null);
  const [checking, setChecking] = useState<Point | null>(null);
  const [pointForm] = Form.useForm();
  const [checkForm] = Form.useForm();

  const summary = useQuery({
    queryKey: ['termite-summary', siteId],
    queryFn: () => api<Summary>(`/api/termite/summary?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const points = useQuery({
    queryKey: ['termite-points', siteId],
    queryFn: () => api<Point[]>(`/api/termite/points?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const checks = useQuery({
    queryKey: ['termite-checks', siteId],
    queryFn: () => api<Check[]>(`/api/termite/checks?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['termite-summary'] });
    void qc.invalidateQueries({ queryKey: ['termite-points'] });
    void qc.invalidateQueries({ queryKey: ['termite-checks'] });
    void qc.invalidateQueries({ queryKey: ['operations-summary'] });
    void qc.invalidateQueries({ queryKey: ['ops-maintenance'] });
  };
  const fail = (error: Error) => message.error(error.message);

  const createPoint = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      api('/api/termite/points', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) }),
    onSuccess: () => { message.success('监测点已登记'); setPointOpen(false); pointForm.resetFields(); refresh(); },
    onError: fail,
  });
  const updatePoint = useMutation({
    mutationFn: (payload: { id: number; values: Record<string, unknown> }) =>
      api(`/api/termite/points/${payload.id}`, { method: 'PATCH', body: jsonBody(payload.values) }),
    onSuccess: () => { message.success('监测点已更新'); setPointOpen(false); setEditingPoint(null); pointForm.resetFields(); refresh(); },
    onError: fail,
  });
  function openPoint(row?: Point) {
    pointForm.resetFields();
    setEditingPoint(row || null);
    pointForm.setFieldsValue(row ? {
      code: row.code, name: row.name, kind: row.kind, location: row.location,
      installed_on: row.installed_on ? dayjs(row.installed_on) : null,
      device_status: row.device_status, hazard_level: row.hazard_level,
      lon: row.lon, lat: row.lat, note: row.note,
    } : { kind: 'pile', device_status: 'normal', hazard_level: 'none' });
    setPointOpen(true);
  }
  const createCheck = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      api('/api/termite/checks', {
        method: 'POST',
        body: jsonBody({ ...values, site_id: siteId, point_id: checking?.id, checked_on: toStr(values.checked_on) }),
      }),
    onSuccess: (_result, variables) => {
      const created = Boolean(variables.create_order) && variables.result !== 'normal';
      message.success(created ? '检查已登记，并生成防治工单' : '检查已登记');
      setChecking(null);
      checkForm.resetFields();
      refresh();
    },
    onError: fail,
  });

  const body = summary.data;
  const pointRows = points.data || [];
  const checkRows = checks.data || [];
  const nameOf = new Map(pointRows.map((point) => [point.id, `${point.code} ${point.name}`]));

  return (
    <div className="page-wrap">
      <PageHeader
        title="白蚁危害监测"
        description="监测桩与诱杀装置台账、检查记录和防治工单联动。设备数据未接入时，检查结论来自人工登记。"
        extra={
          <Space wrap>
            <Button icon={<PlusOutlined />} onClick={() => openPoint()} disabled={!canWrite}>
              登记监测点
            </Button>
          </Space>
        }
      />

      {summary.isError && <Alert type="error" showIcon message="白蚁概况加载失败" description={summary.error instanceof Error ? summary.error.message : '请求失败'} />}

      <Alert
        className="termite-feed"
        type="info"
        showIcon
        message="白蚁监测桩设备数据未接入"
        description="平台只汇总人工检查记录与防治工单；接入监测桩/饵站设备后，这里再展示自动采集的危害信号。"
      />

      <Row gutter={[12, 12]} className="section-row">
        <Col xs={12} xl={6}><Card size="small"><Statistic title="监测点" value={body?.point_total ?? 0} suffix="个" /><Typography.Text type="secondary" style={{ fontSize: 12 }}>需关注 {body?.point_attention ?? 0} 个 · 离线 {body?.point_offline ?? 0} 个</Typography.Text></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="中重度危害" value={body?.severe_total ?? 0} valueStyle={{ color: (body?.severe_total ?? 0) > 0 ? '#c0392b' : undefined }} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="超 30 天未检查" value={body?.unchecked_overdue ?? 0} valueStyle={{ color: (body?.unchecked_overdue ?? 0) > 0 ? '#b45309' : undefined }} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="未闭环防治工单" value={body?.open_orders ?? 0} /></Card></Col>
      </Row>

      <Card size="small" className="section-row" title={`监测点 ${pointRows.length} 个`} loading={points.isLoading} extra={<Button icon={<DownloadOutlined />} onClick={() => exportCsv('白蚁监测点.csv', ['编号', '名称', '类型', '位置', '装置状态', '危害等级', '最近检查'], pointRows.map((row) => [row.code, row.name, KINDS[row.kind] || row.kind, row.location, DEVICE_STATUS[row.device_status]?.text || row.device_status, HAZARD[row.hazard_level]?.text || row.hazard_level, row.last_checked_on || '未检查']))}>导出 CSV</Button>}>
        <QueryFailureText label="监测点" query={points} />
        <Table<Point>
          rowKey="id"
          size="small"
          dataSource={pointRows}
          pagination={{ pageSize: 8, hideOnSinglePage: true }}
          scroll={{ x: 980 }}
          locale={{ emptyText: '还没有登记白蚁监测点' }}
          columns={[
            { title: '编号', dataIndex: 'code', width: 92 },
            { title: '名称', dataIndex: 'name', width: 160, ellipsis: true },
            { title: '类型', dataIndex: 'kind', width: 92, render: (value: string) => KINDS[value] || value },
            { title: '位置', dataIndex: 'location', width: 150, ellipsis: true, render: (value: string) => value || '—' },
            {
              title: '装置状态', dataIndex: 'device_status', width: 104,
              render: (value: string) => <Tag color={DEVICE_STATUS[value]?.color}>{DEVICE_STATUS[value]?.text || value}</Tag>,
            },
            {
              title: '危害等级', dataIndex: 'hazard_level', width: 120,
              render: (value: string) => (
                <Space size={4}>
                  <Tag color={HAZARD[value]?.color}>{HAZARD[value]?.text || value}</Tag>
                  {value !== 'none' && <Tag color="warning">需关注</Tag>}
                </Space>
              ),
            },
            { title: '最近检查', dataIndex: 'last_checked_on', width: 112, render: (value: string | null) => value || '未检查' },
            {
              title: '操作', width: 132,
              render: (_v, row) => {
                if (!canWrite && !canCheck) return <Typography.Text type="secondary">—</Typography.Text>;
                return (
                  <Space size={0} wrap>
                    {canWrite && <Button type="link" size="small" onClick={() => openPoint(row)}>编辑</Button>}
                    {canCheck && (
                      <Button type="link" size="small" onClick={() => {
                        checkForm.resetFields();
                        checkForm.setFieldsValue({ checked_on: dayjs(), result: undefined, severity: undefined, create_order: false });
                        setChecking(row);
                      }}>登记检查</Button>
                    )}
                  </Space>
                );
              },
            },
          ]}
        />
      </Card>

      <Card size="small" className="section-row" title={`检查记录 ${checkRows.length} 条`} loading={checks.isLoading} extra={<Button icon={<DownloadOutlined />} onClick={() => exportCsv('白蚁检查记录.csv', ['检查日期', '监测点', '结果', '危害等级', '处置措施', '检查人'], checkRows.map((row) => [row.checked_on, nameOf.get(row.point_id) || `#${row.point_id}`, RESULTS[row.result]?.text || row.result, HAZARD[row.severity]?.text || row.severity, row.action, row.recorded_by]))}>导出 CSV</Button>}>
        <QueryFailureText label="检查记录" query={checks} />
        <Table<Check>
          rowKey="id"
          size="small"
          dataSource={checkRows}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          scroll={{ x: 960 }}
          locale={{ emptyText: '还没有检查记录' }}
          expandable={{
            rowExpandable: (row) => Boolean(row.note || row.photo_url),
            expandedRowRender: (row) => (
              <Space direction="vertical" size={4}>
                <Typography.Text>备注：{row.note || '未填写'}</Typography.Text>
                {row.photo_url && <a href={row.photo_url} target="_blank" rel="noreferrer">查看现场照片</a>}
              </Space>
            ),
          }}
          columns={[
            { title: '检查日期', dataIndex: 'checked_on', width: 112 },
            { title: '监测点', dataIndex: 'point_id', width: 170, ellipsis: true, render: (value: number) => nameOf.get(value) || `#${value}` },
            { title: '结果', dataIndex: 'result', width: 100, render: (value: string) => <Tag color={RESULTS[value]?.color}>{RESULTS[value]?.text || value}</Tag> },
            { title: '危害等级', dataIndex: 'severity', width: 100, render: (value: string) => <Tag color={HAZARD[value]?.color}>{HAZARD[value]?.text || value}</Tag> },
            { title: '处置措施', dataIndex: 'action', ellipsis: true, render: (value: string) => value || '—' },
            { title: '记录人', dataIndex: 'recorded_by', width: 96, render: (value: string) => value || '—' },
            { title: '登记时间', dataIndex: 'created_at', width: 160, render: (value: string) => formatBusinessTime(value) },
          ]}
        />
        <Typography.Paragraph type="secondary" className="termite-note">{body?.note || '检查结论来自人工登记。'}</Typography.Paragraph>
      </Card>

      <Modal open={pointOpen} title={editingPoint ? `编辑监测点 · ${editingPoint.code}` : '登记白蚁监测点'} okText="保存" cancelText="取消"
        confirmLoading={createPoint.isPending || updatePoint.isPending}
        onCancel={() => { setPointOpen(false); setEditingPoint(null); }} onOk={() => pointForm.submit()} destroyOnClose width={620}>
        <Form form={pointForm} layout="vertical" onFinish={(values) => {
          const payload = { ...values, installed_on: toStr(values.installed_on) };
          if (editingPoint) {
            delete payload.code;
            updatePoint.mutate({ id: editingPoint.id, values: payload });
          } else {
            createPoint.mutate(payload);
          }
        }}>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="code" label="编号" rules={[{ required: true, message: '请填写编号' }]}><Input maxLength={64} placeholder="BY-01" disabled={Boolean(editingPoint)} /></Form.Item></Col>
            <Col span={12}><Form.Item name="kind" label="类型"><Select options={Object.entries(KINDS).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
          </Row>
          <Form.Item name="name" label="名称" rules={[{ required: true, message: '请填写名称' }]}><Input maxLength={128} placeholder="坝左端监测桩" /></Form.Item>
          <Form.Item name="location" label="位置"><Input maxLength={255} placeholder="坝左坝肩 / 桩号" /></Form.Item>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="installed_on" label="安装日期"><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={8}><Form.Item name="device_status" label="装置状态"><Select options={Object.entries(DEVICE_STATUS).map(([value, item]) => ({ value, label: item.text }))} /></Form.Item></Col>
            <Col span={8}><Form.Item name="hazard_level" label="当前危害等级"><Select options={Object.entries(HAZARD).map(([value, item]) => ({ value, label: item.text }))} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="lon" label="经度"><Input type="number" /></Form.Item></Col>
            <Col span={12}><Form.Item name="lat" label="纬度"><Input type="number" /></Form.Item></Col>
          </Row>
          <Form.Item name="note" label="备注"><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
        </Form>
      </Modal>

      <Modal open={Boolean(checking)} title={`登记检查 · ${checking?.code || ''} ${checking?.name || ''}`} okText="保存检查"
        cancelText="取消" confirmLoading={createCheck.isPending} onCancel={() => setChecking(null)} onOk={() => checkForm.submit()} destroyOnClose width={600}>
        <Form form={checkForm} layout="vertical" onFinish={(values) => createCheck.mutate(values)}>
          <Row gutter={12}>
            <Col span={8}><Form.Item name="checked_on" label="检查日期" rules={[{ required: true, message: '请选择日期' }]}><DatePicker style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={8}><Form.Item name="result" label="检查结果"><Select options={Object.entries(RESULTS).map(([value, item]) => ({ value, label: item.text }))} /></Form.Item></Col>
            <Col span={8}>
              <Form.Item
                name="severity"
                label="危害等级"
                dependencies={['result']}
                rules={[{
                  validator: (_rule, value) => {
                    const result = checkForm.getFieldValue('result');
                    if (result !== 'normal' && (!value || value === 'none')) {
                      return Promise.reject(new Error('发现危害时必须选择等级'));
                    }
                    return Promise.resolve();
                  },
                }]}
              >
                <Select options={Object.entries(HAZARD).map(([value, item]) => ({ value, label: item.text }))} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="action" label="处置措施"><Input.TextArea rows={2} maxLength={2000} showCount placeholder="例如：投放诱杀饵剂，30 天后复查" /></Form.Item>
          <Form.Item name="note" label="备注"><Input.TextArea rows={2} maxLength={2000} /></Form.Item>
          <Typography.Paragraph type="secondary" style={{ marginTop: -8, fontSize: 12 }}>
            检查结果选「装置损坏」会把该点装置状态改为损坏；「发现白蚁」只更新危害等级，不改装置状态。
          </Typography.Paragraph>
          <Form.Item name="create_order" label="同步生成防治工单" valuePropName="checked" tooltip="仅在检查结果不是「正常」时生成，工单进入运维工单页跟进">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

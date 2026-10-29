import { DownloadOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Form, Input, InputNumber, Modal, Row, Select, Space, Table, Tabs, Tag, Typography, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, exportCsv, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { QrModal } from '../../components/QrModal';
import { QueryFailureText } from '../../components/QueryState';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import type { InspectionPoint, InspectionRoute, InspectionTask } from '../../types/api';

const categories = [
  { value: 'dam', label: '大坝' }, { value: 'spillway', label: '溢洪道' }, { value: 'outlet', label: '放水设施' },
  { value: 'dike', label: '堤防' }, { value: 'slope', label: '边坡' }, { value: 'other', label: '其他' },
];

// 经纬度只保留到 6 位（约 0.1 米），去掉浮点运算产生的多余尾数。
const formatCoord = (value: number) => Number(value.toFixed(6)).toString();

export function InspectionSetupPage() {
  const { user } = useAuth();
  const { siteId } = useSite();
  const client = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'manager';
  const [pointOpen, setPointOpen] = useState(false);
  const [routeOpen, setRouteOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [qrPoint, setQrPoint] = useState<InspectionPoint | null>(null);
  const [pointForm] = Form.useForm();
  const [routeForm] = Form.useForm();
  const [taskForm] = Form.useForm();

  const points = useQuery({ queryKey: ['setup-points', siteId], queryFn: () => api<InspectionPoint[]>(`/api/inspection/points?site_id=${siteId}`), enabled: Boolean(siteId) });
  const routes = useQuery({ queryKey: ['setup-routes', siteId], queryFn: () => api<InspectionRoute[]>(`/api/inspection/routes?site_id=${siteId}`), enabled: Boolean(siteId) });
  const tasks = useQuery({ queryKey: ['setup-tasks', siteId], queryFn: () => api<InspectionTask[]>(`/api/inspection/tasks?site_id=${siteId}`), enabled: Boolean(siteId) });

  async function createPoint(values: Record<string, unknown>) {
    if (!siteId) return;
    try {
      await api('/api/inspection/points', { method: 'POST', body: jsonBody({ ...values, site_id: siteId, hazard_types: String(values.hazard_types || '').split(/[,，]/).map((item) => item.trim()).filter(Boolean) }) });
      message.success('巡检点位已登记');
      setPointOpen(false);
      pointForm.resetFields();
      await client.invalidateQueries({ queryKey: ['setup-points', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    }
  }

  async function createRoute(values: Record<string, unknown>) {
    if (!siteId) return;
    try {
      await api('/api/inspection/routes', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) });
      message.success('巡检路线已登记');
      setRouteOpen(false);
      routeForm.resetFields();
      await client.invalidateQueries({ queryKey: ['setup-routes', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    }
  }

  async function createTask(values: Record<string, unknown>) {
    if (!siteId) return;
    try {
      await api('/api/inspection/tasks', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) });
      message.success('巡检任务已创建');
      setTaskOpen(false);
      taskForm.resetFields();
      await client.invalidateQueries({ queryKey: ['setup-tasks', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    }
  }

  if (!siteId) return <div className="page-wrap"><Alert type="warning" showIcon message="请先选择水库" /></div>;
  if (!canEdit) return <div className="page-wrap"><Alert type="warning" showIcon message="仅管理员或水库管理员可配置巡检点位、路线和任务" /></div>;

  const routeName = (id: number) => routes.data?.find((route) => route.id === id)?.name || `#${id}`;
  const pointName = (id: number) => points.data?.find((point) => point.id === id)?.name || `#${id}`;

  return (
    <div className="page-wrap">
      <PageHeader title="巡检配置" description="点位、路线与任务模板；移动端巡检只负责执行和填报" />
      <Tabs
        items={[
          {
            key: 'points',
            label: `巡检点位（${points.data?.length || 0}）`,
            children: (
              <Card extra={<Space><Button icon={<DownloadOutlined />} onClick={() => exportCsv('巡检点位.csv', ['编码', '名称', '类别', '二维码令牌', '经度', '纬度', '状态'], (points.data || []).map((point) => [point.code, point.name, enumLabel(point.category), point.qr_token, point.lon ?? '', point.lat ?? '', point.active ? '启用' : '停用']))}>导出 CSV</Button><Button type="primary" icon={<PlusOutlined />} onClick={() => setPointOpen(true)}>新增点位</Button></Space>}>
                <QueryFailureText label="巡检点位" query={points} />
                <Table<InspectionPoint>
                  rowKey="id" loading={points.isLoading} dataSource={points.data || []} scroll={{ x: 946 }}
                  columns={[
                    { title: '编码', dataIndex: 'code', width: 100 },
                    { title: '名称', dataIndex: 'name', width: 150, ellipsis: true },
                    { title: '类别', dataIndex: 'category', width: 88, render: (value: string) => enumLabel(value) },
                    { title: '隐患类型', dataIndex: 'hazard_types', width: 198, render: (value: string[]) => value?.length ? <span title={value.join('、')}>{value.join('、')}</span> : '—' },
                    { title: '二维码令牌', dataIndex: 'qr_token', width: 210, render: (value: string, row) => <Space><Typography.Text copyable={{ text: value }} code>{value}</Typography.Text><Button size="small" type="link" onClick={() => setQrPoint(row)}>二维码</Button></Space> },
                    { title: '坐标', width: 130, render: (_value, row) => row.lon != null && row.lat != null ? `${formatCoord(row.lon)}, ${formatCoord(row.lat)}` : '未登记' },
                    { title: '状态', dataIndex: 'active', width: 70, render: (value: boolean) => <Tag color={value ? 'success' : 'default'}>{value ? '启用' : '停用'}</Tag> },
                  ]}
                  locale={{ emptyText: '暂无巡检点位' }}
                />
              </Card>
            ),
          },
          {
            key: 'routes',
            label: `巡检路线（${routes.data?.length || 0}）`,
            children: (
              <Card extra={<Button type="primary" icon={<PlusOutlined />} onClick={() => setRouteOpen(true)}>新增路线</Button>}>
                <QueryFailureText label="巡检路线" query={routes} />
                <Table<InspectionRoute>
                  rowKey="id" loading={routes.isLoading} dataSource={routes.data || []} pagination={false}
                  columns={[
                    { title: '路线名称', dataIndex: 'name' },
                    { title: '点位顺序', dataIndex: 'point_ids', render: (value: number[]) => (value || []).map(pointName).join(' → ') || '—' },
                    { title: '点位数', dataIndex: 'point_ids', width: 90, render: (value: number[]) => value?.length || 0 },
                    { title: '状态', dataIndex: 'active', width: 90, render: (value: boolean) => <Tag color={value ? 'success' : 'default'}>{value ? '启用' : '停用'}</Tag> },
                  ]}
                  locale={{ emptyText: '暂无巡检路线' }}
                />
              </Card>
            ),
          },
          {
            key: 'tasks',
            label: `巡检任务（${tasks.data?.length || 0}）`,
            children: (
              <Card extra={<Space><Button icon={<DownloadOutlined />} onClick={() => exportCsv('巡检任务.csv', ['路线', '类型', '负责人', '开始时间', '截止时间', '状态', '说明'], (tasks.data || []).map((task) => [routeName(task.route_id), enumLabel(task.type), task.assignee, formatBusinessTime(task.start_at), formatBusinessTime(task.due_at), enumLabel(task.status), task.notes]))}>导出 CSV</Button><Button type="primary" icon={<PlusOutlined />} onClick={() => setTaskOpen(true)}>新建任务</Button></Space>}>
                <QueryFailureText label="巡检任务" query={tasks} />
                <Table<InspectionTask>
                  rowKey="id" loading={tasks.isLoading} dataSource={tasks.data || []} scroll={{ x: 900 }}
                  columns={[
                    { title: '路线', dataIndex: 'route_id', width: 180, render: (value: number) => routeName(value) },
                    { title: '类型', dataIndex: 'type', width: 100, render: (value: string) => enumLabel(value) },
                    { title: '负责人', dataIndex: 'assignee', width: 120, render: (value: string) => value || '待指派' },
                    { title: '开始时间', dataIndex: 'start_at', width: 160, render: (value: string) => formatBusinessTime(value) },
                    { title: '截止时间', dataIndex: 'due_at', width: 160, render: (value: string) => formatBusinessTime(value) },
                    { title: '状态', dataIndex: 'status', width: 100, render: (value: string) => <Tag color={value === 'done' ? 'success' : value === 'overdue' ? 'error' : 'blue'}>{enumLabel(value)}</Tag> },
                    { title: '说明', dataIndex: 'notes', render: (value: string) => value || '—' },
                  ]}
                  locale={{ emptyText: '暂无巡检任务' }}
                />
              </Card>
            ),
          },
        ]}
      />

      <QrModal open={Boolean(qrPoint)} title={`巡检点二维码 · ${qrPoint?.name || ''}`} value={qrPoint?.qr_token || ''} description="打印后张贴在点位现场；巡检扫码后自动校验是否在当前路线。" onClose={() => setQrPoint(null)} />
      <Modal title="新增巡检点位" open={pointOpen} onCancel={() => setPointOpen(false)} onOk={() => void pointForm.submit()} okText="保存">
        <Form form={pointForm} layout="vertical" onFinish={createPoint} initialValues={{ category: 'dam' }}>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="code" label="点位编码" rules={[{ required: true }]}><Input placeholder="QS-DAM-01" /></Form.Item></Col>
            <Col span={12}><Form.Item name="name" label="点位名称" rules={[{ required: true }]}><Input placeholder="坝顶左坝段" /></Form.Item></Col>
          </Row>
          <Form.Item name="category" label="类别"><Select options={categories} /></Form.Item>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="lon" label="经度"><InputNumber min={-180} max={180} style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={12}><Form.Item name="lat" label="纬度"><InputNumber min={-90} max={90} style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Form.Item name="hazard_types" label="常见隐患类型" extra="用逗号分隔，例如：渗漏,裂缝,塌陷"><Input /></Form.Item>
        </Form>
      </Modal>

      <Modal title="新增巡检路线" open={routeOpen} onCancel={() => setRouteOpen(false)} onOk={() => void routeForm.submit()} okText="保存">
        <Form form={routeForm} layout="vertical" onFinish={createRoute}>
          <Form.Item name="name" label="路线名称" rules={[{ required: true }]}><Input placeholder="大坝日常巡查线" /></Form.Item>
          <Form.Item name="point_ids" label="点位顺序" rules={[{ required: true, message: '请至少选择一个点位' }]}><Select mode="multiple" options={(points.data || []).map((point) => ({ value: point.id, label: `${point.name}（${point.code}）` }))} placeholder="按巡查顺序选择" /></Form.Item>
        </Form>
      </Modal>

      <Modal title="新建巡检任务" open={taskOpen} onCancel={() => setTaskOpen(false)} onOk={() => void taskForm.submit()} okText="创建">
        <Form form={taskForm} layout="vertical" onFinish={createTask} initialValues={{ type: 'daily' }}>
          <Form.Item name="route_id" label="巡检路线" rules={[{ required: true }]}><Select options={(routes.data || []).map((route) => ({ value: route.id, label: route.name }))} /></Form.Item>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="type" label="任务类型"><Select options={[{ value: 'daily', label: '日常巡查' }, { value: 'special', label: '专项检查' }, { value: 'flood', label: '汛期巡查' }]} /></Form.Item></Col>
            <Col span={12}><Form.Item name="assignee" label="负责人"><Input placeholder="不填则执行时自动指派" /></Form.Item></Col>
          </Row>
          <Form.Item name="due_at" label="截止时间"><Input type="datetime-local" /></Form.Item>
          <Form.Item name="notes" label="任务说明"><Input.TextArea rows={2} /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

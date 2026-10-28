import {
  CheckOutlined,
  CloudUploadOutlined,
  EnvironmentOutlined,
  PlayCircleOutlined,
  QrcodeOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Descriptions,
  Empty,
  Form,
  Image,
  Input,
  List,
  Modal,
  Progress,
  Row,
  Select,
  Space,
  Steps,
  Table,
  Tag,
  Typography,
  Upload,
  message,
} from 'antd';
import type { UploadFile } from 'antd/es/upload/interface';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import type {
  Hazard,
  InspectionPoint,
  InspectionRecord,
  InspectionRoute,
  InspectionTask,
} from '../../types/api';
import { InspectionTrack } from './InspectionTrack';
import { QrScannerModal } from './QrScannerModal';
import {
  type GeoPoint,
  type InspectionQueueItem,
  dataUrlToBlob,
  getCurrentLocation,
  isNetworkError,
  readCache,
  readFileAsDataUrl,
  readQueue,
  uuid,
  writeCache,
  writeQueue,
} from './offline';

const can = (role: string | undefined, values: string[]) => Boolean(role && values.includes(role));

const statusMeta: Record<string, { color: string; label: string }> = {
  pending: { color: 'default', label: '待开始' },
  in_progress: { color: 'processing', label: '进行中' },
  overdue: { color: 'error', label: '已逾期' },
  done: { color: 'success', label: '已完成' },
};

const taskTypeLabel = (value: string) => ({
  daily: '日常巡查',
  annual: '年度检查',
  flood: '汛期特别检查',
  alarm: '预警转派',
  data: '数据质量巡检',
}[value] || enumLabel(value));

type TaskFilter = 'all' | 'active' | 'overdue' | 'done';
const taskFilterLabels: Record<TaskFilter, string> = { all: '全部任务', active: '待办中', overdue: '已逾期', done: '已完成' };

export function InspectionPage() {
  const { siteId, site } = useSite();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const hazardsView = searchParams.get('view') === 'hazards';
  const [taskFilter, setTaskFilter] = useState<TaskFilter>(() => {
    const value = searchParams.get('task');
    return value === 'active' || value === 'overdue' || value === 'done' ? value : 'all';
  });
  const [hazardOpenOnly, setHazardOpenOnly] = useState(hazardsView);
  const hazardCardRef = useRef<HTMLDivElement>(null);
  const [taskId, setTaskId] = useState<number>();
  const requestedTaskId = Number(searchParams.get('task_id'));
  const [recordOpen, setRecordOpen] = useState(false);
  const [recordStep, setRecordStep] = useState(0);
  const [scanOpen, setScanOpen] = useState(false);
  const [photo, setPhoto] = useState<UploadFile>();
  const [location, setLocation] = useState<GeoPoint | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [queue, setQueue] = useState<InspectionQueueItem[]>(() => readQueue());
  const [form] = Form.useForm<{
    point_id: number;
    status: 'normal' | 'abnormal';
    note?: string;
    create_hazard?: boolean;
  }>();
  const recordStatus = Form.useWatch('status', form);
  const recordPointId = Form.useWatch('point_id', form);
  const autoSyncRef = useRef(false);

  const tasksQuery = useQuery({
    queryKey: ['inspection-tasks', siteId],
    enabled: Boolean(siteId),
    queryFn: async () => {
      try {
        const data = await api<InspectionTask[]>(`/api/inspection/tasks?site_id=${siteId}`);
        writeCache({ tasks: data });
        return data;
      } catch (error) {
        const cached = readCache()?.tasks;
        if (isNetworkError(error) && cached) return cached;
        throw error;
      }
    },
  });
  const routesQuery = useQuery({
    queryKey: ['inspection-routes', siteId],
    enabled: Boolean(siteId),
    queryFn: async () => {
      try {
        const data = await api<InspectionRoute[]>(`/api/inspection/routes?site_id=${siteId}`);
        writeCache({ routes: data });
        return data;
      } catch (error) {
        const cached = readCache()?.routes;
        if (isNetworkError(error) && cached) return cached;
        throw error;
      }
    },
  });
  const pointsQuery = useQuery({
    queryKey: ['inspection-points', siteId],
    enabled: Boolean(siteId),
    queryFn: async () => {
      try {
        const data = await api<InspectionPoint[]>(`/api/inspection/points?site_id=${siteId}`);
        writeCache({ points: data });
        return data;
      } catch (error) {
        const cached = readCache()?.points;
        if (isNetworkError(error) && cached) return cached;
        throw error;
      }
    },
  });
  const hazardsQuery = useQuery({
    queryKey: ['inspection-hazards', siteId],
    enabled: Boolean(siteId),
    queryFn: async () => {
      try {
        const data = await api<Hazard[]>(`/api/inspection/hazards?site_id=${siteId}`);
        writeCache({ hazards: data });
        return data;
      } catch (error) {
        const cached = readCache()?.hazards;
        if (isNetworkError(error) && cached) return cached;
        throw error;
      }
    },
  });

  const tasks = useMemo(() => tasksQuery.data || [], [tasksQuery.data]);
  const routes = useMemo(() => routesQuery.data || [], [routesQuery.data]);
  const points = useMemo(() => pointsQuery.data || [], [pointsQuery.data]);
  const hazards = useMemo(() => hazardsQuery.data || [], [hazardsQuery.data]);
  const filteredTasks = useMemo(() => {
    if (taskFilter === 'all') return tasks;
    if (taskFilter === 'active') return tasks.filter((task) => ['pending', 'in_progress', 'overdue'].includes(task.status));
    return tasks.filter((task) => task.status === taskFilter);
  }, [tasks, taskFilter]);
  const visibleHazards = useMemo(() => (hazardOpenOnly ? hazards.filter((hazard) => hazard.status !== 'closed') : hazards), [hazards, hazardOpenOnly]);
  const selectedTask = filteredTasks.find((task) => task.id === taskId) || filteredTasks[0];

  useEffect(() => {
    if (hazardsView && hazardCardRef.current) {
      hazardCardRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [hazardsView]);
  const selectedRoute = routes.find((route) => route.id === selectedTask?.route_id);

  useEffect(() => {
    if (requestedTaskId > 0 && tasks.some((task) => task.id === requestedTaskId)) {
      setTaskFilter('all');
      setTaskId(requestedTaskId);
    }
  }, [requestedTaskId, tasks]);

  useEffect(() => {
    if (!filteredTasks.length) {
      setTaskId(undefined);
      return;
    }
    if (!taskId || !filteredTasks.some((task) => task.id === taskId)) setTaskId(filteredTasks[0].id);
  }, [filteredTasks, taskId]);

  const recordsQuery = useQuery({
    queryKey: ['inspection-records', selectedTask?.id],
    enabled: Boolean(selectedTask?.id),
    queryFn: async () => {
      try {
        const data = await api<InspectionRecord[]>(`/api/inspection/tasks/${selectedTask!.id}/records`);
        writeCache({ recordsByTask: { [selectedTask!.id]: data } });
        return data;
      } catch (error) {
        const cached = readCache()?.recordsByTask?.[String(selectedTask!.id)];
        if (isNetworkError(error) && cached) return cached;
        throw error;
      }
    },
  });
  const records = useMemo(() => recordsQuery.data || [], [recordsQuery.data]);

  const routePoints = useMemo(
    () => (selectedRoute?.point_ids || []).map((id) => points.find((point) => point.id === id)).filter((point): point is InspectionPoint => Boolean(point)),
    [points, selectedRoute],
  );
  const latestByPoint = useMemo(() => {
    const result = new Map<number, InspectionRecord>();
    records.forEach((record) => {
      const current = result.get(record.point_id);
      if (!current || new Date(record.recorded_at).getTime() >= new Date(current.recorded_at).getTime()) {
        result.set(record.point_id, record);
      }
    });
    return result;
  }, [records]);
  const recordedPointIds = new Set(records.map((record) => record.point_id));
  const progress = routePoints.length ? Math.round((routePoints.filter((point) => recordedPointIds.has(point.id)).length / routePoints.length) * 100) : 0;
  const availablePoints = routePoints.filter((point) => !recordedPointIds.has(point.id));
  const canOperate = can(user?.role, ['admin', 'manager', 'inspector']);
  const canManage = can(user?.role, ['admin', 'manager']);
  const canRecord = Boolean(selectedTask && selectedTask.status !== 'done' && canOperate);

  const refresh = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['inspection-tasks', siteId] }),
      queryClient.invalidateQueries({ queryKey: ['inspection-routes', siteId] }),
      queryClient.invalidateQueries({ queryKey: ['inspection-points', siteId] }),
      queryClient.invalidateQueries({ queryKey: ['inspection-hazards', siteId] }),
      selectedTask?.id
        ? queryClient.invalidateQueries({ queryKey: ['inspection-records', selectedTask.id] })
        : Promise.resolve(),
    ]);
  }, [queryClient, selectedTask?.id, siteId]);

  const syncQueue = useCallback(async (announce = false) => {
    const initial = readQueue();
    if (!initial.length) {
      setQueue(initial);
      if (announce) message.info('没有待同步的离线记录');
      return;
    }
    if (!navigator.onLine) {
      setQueue(initial);
      if (announce) message.warning('当前离线，联网后再同步');
      return;
    }
    setSyncing(true);
    let items = initial;
    const remaining: InspectionQueueItem[] = [];
    let synced = 0;
    let failed = 0;
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      try {
        let photoUrl = item.photo_url;
        if (!photoUrl && item.photo_data) {
          const body = new FormData();
          body.append('file', dataUrlToBlob(item.photo_data), 'offline.jpg');
          const uploaded = await api<{ url: string }>(`/api/inspection/tasks/${item.task_id}/photos`, { method: 'POST', body });
          photoUrl = uploaded.url;
          item.photo_url = photoUrl;
          item.photo_data = undefined;
          items = [...items.slice(0, index), item, ...items.slice(index + 1)];
          writeQueue([...remaining, item, ...items.slice(index + 1)]);
        }
        await api(`/api/inspection/tasks/${item.task_id}/records`, {
          method: 'POST',
          body: jsonBody({
            point_id: item.point_id,
            status: item.status,
            note: item.note,
            photo_url: photoUrl,
            lon: item.lon,
            lat: item.lat,
            recorded_at: item.recorded_at,
            client_uuid: item.client_uuid,
            create_hazard: item.create_hazard,
          }),
        });
        synced += 1;
      } catch (error) {
        if (isNetworkError(error)) {
          remaining.push(item, ...items.slice(index + 1));
          break;
        }
        failed += 1;
        item.attempts = (item.attempts || 0) + 1;
        item.last_error = error instanceof Error ? error.message : '同步失败';
        remaining.push(item);
      }
    }
    writeQueue(remaining);
    setQueue(remaining);
    setSyncing(false);
    if (synced) await refresh();
    if (announce) {
      if (synced) message.success(`已同步 ${synced} 条离线记录`);
      if (failed) message.warning(`${failed} 条离线记录同步失败，已保留在队列`);
      if (!synced && !failed && remaining.length) message.warning('网络仍然不可用，记录保留在队列');
    }
  }, [refresh]);

  useEffect(() => {
    const onOnline = () => {
      setOnline(true);
      void syncQueue(true);
    };
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    setQueue(readQueue());
    if (!autoSyncRef.current && navigator.onLine && readQueue().length) {
      autoSyncRef.current = true;
      void syncQueue(false);
    }
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [syncQueue]);

  useEffect(() => {
    if (recordStatus === 'abnormal') form.setFieldValue('create_hazard', true);
    if (recordStatus === 'normal') form.setFieldValue('create_hazard', false);
  }, [form, recordStatus]);

  function openRecord(pointId?: number) {
    if (!selectedTask) {
      message.warning('请先选择巡检任务');
      return;
    }
    if (selectedTask.status === 'done') {
      message.info('该任务已完成');
      return;
    }
    const target = pointId ?? availablePoints[0]?.id ?? routePoints[0]?.id;
    if (!target) {
      message.info('该任务路线没有可填报点位');
      return;
    }
    form.resetFields();
    form.setFieldsValue({ point_id: target, status: 'normal', note: '', create_hazard: false });
    setPhoto(undefined);
    setLocation(null);
    setLocationError('');
    setRecordStep(0);
    setRecordOpen(true);
  }

  async function nextRecordStep() {
    if (recordStep === 0) {
      await form.validateFields(['point_id']);
      setRecordStep(1);
      return;
    }
    if (recordStep === 1) {
      await form.validateFields(['status']);
      setRecordStep(2);
    }
  }

  async function locate() {
    setLocating(true);
    setLocationError('');
    const result = await getCurrentLocation();
    setLocation(result);
    setLocating(false);
    if (!result) setLocationError('未取得定位授权或定位超时；可以继续提交，但记录不会带坐标。');
  }

  async function startTask() {
    if (!selectedTask) return;
    try {
      await api(`/api/inspection/tasks/${selectedTask.id}/start`, { method: 'POST' });
      message.success('任务已开始');
      await refresh();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '开始失败');
    }
  }

  async function submitRecord(values: { point_id: number; status: 'normal' | 'abnormal'; note?: string; create_hazard?: boolean }) {
    if (!selectedTask || submitting) return;
    setSubmitting(true);
    const point = points.find((item) => item.id === values.point_id);
    const recordedAt = new Date().toISOString();
    const clientUuid = uuid();
    let currentLocation = location;
    if (!currentLocation) {
      setLocating(true);
      currentLocation = await getCurrentLocation();
      setLocation(currentLocation);
      setLocating(false);
      if (!currentLocation) message.info('未取得定位，记录将不带坐标');
    }
    const base: InspectionQueueItem = {
      client_uuid: clientUuid,
      site_id: siteId ?? 0,
      task_id: selectedTask.id,
      point_id: values.point_id,
      point_name: point?.name || '巡检点',
      status: values.status,
      note: (values.note || '').trim(),
      lon: currentLocation?.lon ?? null,
      lat: currentLocation?.lat ?? null,
      photo_url: '',
      create_hazard: values.status === 'abnormal' && Boolean(values.create_hazard),
      recorded_at: recordedAt,
    };
    let photoUrl = '';
    let photoData = '';
    try {
      const file = photo?.originFileObj as File | undefined;
      if (file) {
        if (!navigator.onLine) {
          photoData = await readFileAsDataUrl(file);
        } else {
          try {
            const body = new FormData();
            body.append('file', file);
            const uploaded = await api<{ url: string }>(`/api/inspection/tasks/${selectedTask.id}/photos`, { method: 'POST', body });
            photoUrl = uploaded.url;
          } catch (error) {
            if (!isNetworkError(error)) throw error;
            photoData = await readFileAsDataUrl(file);
          }
        }
      }
      if (photoData) {
        if (!writeQueue([...readQueue(), { ...base, photo_url: photoUrl, photo_data: photoData }])) {
          message.error('本地存储空间不足，照片未能暂存；请先同步队列或清理浏览器存储');
          return;
        }
        setQueue(readQueue());
        message.warning('当前离线，巡检记录与照片已暂存，联网后自动同步');
      } else {
        await api(`/api/inspection/tasks/${selectedTask.id}/records`, {
          method: 'POST',
          body: jsonBody({
            ...base,
            photo_url: photoUrl,
          }),
        });
        message.success(base.create_hazard ? '已记录异常并生成隐患' : '巡检记录已保存');
        await refresh();
      }
      setRecordOpen(false);
      form.resetFields();
      setPhoto(undefined);
      setLocation(null);
      setLocationError('');
    } catch (error) {
      if (isNetworkError(error)) {
        const queued = { ...base, photo_url: photoUrl, photo_data: photoData || undefined };
        if (!writeQueue([...readQueue(), queued])) {
          message.error('网络中断且本地存储空间不足，记录未能暂存；请保留页面并重试');
          return;
        }
        setQueue(readQueue());
        message.warning(photoData ? '网络中断，记录与照片已暂存，联网后自动同步' : '网络中断，记录已暂存，联网后自动同步');
        setRecordOpen(false);
        form.resetFields();
        setPhoto(undefined);
        setLocation(null);
      } else {
        message.error(error instanceof Error ? error.message : '提交失败');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function closeHazard(hazard: Hazard) {
    Modal.confirm({
      title: '关闭隐患',
      content: '确认现场已复核并整改完成？关闭后会记录销号人和时间。',
      okText: '确认销号',
      cancelText: '取消',
      onOk: async () => {
        try {
          await api(`/api/inspection/hazards/${hazard.id}/close`, {
            method: 'POST',
            body: jsonBody({ note: '现场复核后关闭' }),
          });
          message.success('隐患已关闭');
          await refresh();
        } catch (error) {
          message.error(error instanceof Error ? error.message : '关闭失败');
        }
      },
    });
  }

  return (
    <div className="page-wrap">
      <PageHeader
        title="巡检工作台"
        description="任务、点位、记录、照片、定位与隐患闭环；离线记录联网后自动同步"
        extra={(
          <Space wrap>
            <Tag color={online ? 'success' : 'warning'}>{online ? '在线' : '离线'}</Tag>
            {queue.length > 0 && (
              <Button icon={<SyncOutlined />} loading={syncing} onClick={() => void syncQueue(true)}>
                同步离线记录（{queue.length}）
              </Button>
            )}
          </Space>
        )}
      />
      {!online && <Alert className="section-row" type="warning" showIcon message="当前网络不可用，页面使用最近缓存的巡检数据；新记录会暂存到本机，联网后自动同步。" />}
      {queue.length > 0 && (
        <Alert
          className="section-row"
          type="info"
          showIcon
          message={`有 ${queue.length} 条离线巡检记录待同步，使用幂等键重试，不会重复入库。`}
          action={<Button size="small" onClick={() => void syncQueue(true)}>立即同步</Button>}
        />
      )}
      {tasksQuery.isError ? (
        <Alert type="error" showIcon message="巡检任务加载失败" description="请检查网络或站点权限后重试。" />
      ) : (
        <Row gutter={[16, 16]}>
          <Col xs={24} xl={14}>
            <Card
              title={<Space>巡检任务 {filteredTasks.length} 项<Select<TaskFilter> size="small" style={{ minWidth: 110 }} value={taskFilter} onChange={setTaskFilter} options={Object.entries(taskFilterLabels).map(([value, label]) => ({ value: value as TaskFilter, label }))} /></Space>}
              extra={tasks.length !== filteredTasks.length ? <Typography.Text type="secondary">共 {tasks.length} 项，当前筛选 {filteredTasks.length} 项</Typography.Text> : null}
              loading={tasksQuery.isLoading}
            >
              <List
                dataSource={filteredTasks}
                locale={{ emptyText: <Empty description={taskFilter === 'all' ? '当前没有巡检任务' : `当前筛选（${taskFilterLabels[taskFilter]}）下暂无任务`} /> }}
                renderItem={(task) => {
                  const meta = statusMeta[task.status] || { color: 'default', label: enumLabel(task.status) };
                  return (
                    <List.Item
                      className={task.id === selectedTask?.id ? 'inspection-task-active' : ''}
                      onClick={() => setTaskId(task.id)}
                      style={{ cursor: 'pointer' }}
                      actions={[
                        <Tag key="status" color={meta.color}>{meta.label}</Tag>,
                      ]}
                    >
                      <List.Item.Meta
                        title={`${taskTypeLabel(task.type)} · 任务 #${task.id}`}
                        description={`${routes.find((route) => route.id === task.route_id)?.name || `路线 ${task.route_id}`} · 负责人 ${task.assignee || '未分配'} · 截止 ${formatBusinessTime(task.due_at)}`}
                      />
                    </List.Item>
                  );
                }}
              />
            </Card>
          </Col>
          <Col xs={24} xl={10}>
            <Card
              title="当前任务"
              extra={selectedTask ? <Tag color={(statusMeta[selectedTask.status] || {}).color}>{statusMeta[selectedTask.status]?.label || enumLabel(selectedTask.status)}</Tag> : null}
              loading={tasksQuery.isLoading || routesQuery.isLoading}
            >
              {!selectedTask ? (
                <Empty description="暂无任务" />
              ) : (
                <>
                  <Descriptions size="small" column={1}>
                    <Descriptions.Item label="路线">{selectedRoute?.name || `路线 ${selectedTask.route_id}`}</Descriptions.Item>
                    <Descriptions.Item label="负责人">{selectedTask.assignee || '未分配'}</Descriptions.Item>
                    <Descriptions.Item label="截止时间">{formatBusinessTime(selectedTask.due_at)}</Descriptions.Item>
                  </Descriptions>
                  <Progress percent={progress} size="small" />
                  <Typography.Paragraph type="secondary" className="boundary-note">
                    点位完成 {routePoints.filter((point) => recordedPointIds.has(point.id)).length}/{routePoints.length}
                  </Typography.Paragraph>
                  <Space wrap>
                    {routePoints.map((point) => {
                      const record = latestByPoint.get(point.id);
                      return (
                        <Tag key={point.id} color={!record ? 'default' : record.status === 'normal' ? 'success' : 'error'}>
                          {point.name}{record ? ` · ${record.status === 'normal' ? '正常' : '异常'}` : ''}
                        </Tag>
                      );
                    })}
                  </Space>
                  <Space wrap className="section-row">
                    {selectedTask.status === 'pending' && canOperate && (
                      <Button icon={<PlayCircleOutlined />} onClick={() => void startTask()}>开始任务</Button>
                    )}
                    {canRecord && (
                      <>
                        <Button icon={<QrcodeOutlined />} onClick={() => setScanOpen(true)}>扫码定位</Button>
                        <Button type="primary" onClick={() => openRecord()}>填报记录</Button>
                      </>
                    )}
                  </Space>
                </>
              )}
            </Card>
          </Col>
        </Row>
      )}

      <Row gutter={[16, 16]} className="section-row">
        <Col xs={24} xl={14}>
          <Card title={`巡检记录 ${records.length} 条`} loading={recordsQuery.isLoading}>
            <Table
              rowKey="id"
              size="small"
              dataSource={records}
              pagination={{ pageSize: 8, hideOnSinglePage: true }}
              locale={{ emptyText: <Empty description="尚无巡检记录" /> }}
              columns={[
                { title: '点位', dataIndex: 'point_id', width: 130, render: (id: number) => points.find((point) => point.id === id)?.name || `点位 ${id}` },
                { title: '结果', dataIndex: 'status', width: 80, render: (value: string) => <Tag color={value === 'normal' ? 'success' : 'error'}>{value === 'normal' ? '正常' : '异常'}</Tag> },
                { title: '说明', dataIndex: 'note', render: (value: string) => value || '—' },
                { title: '照片', dataIndex: 'photo_url', width: 76, render: (url: string) => url ? <Image src={url} width={48} height={36} style={{ objectFit: 'cover' }} /> : '—' },
                { title: '时间', dataIndex: 'recorded_at', width: 145, render: (value: string) => formatBusinessTime(value) },
                { title: '记录人', dataIndex: 'recorded_by', width: 90 },
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} xl={10}>
          <Card
            ref={hazardCardRef}
            title={<Space>隐患台账 {visibleHazards.length} 项{hazards.length !== visibleHazards.length ? <Typography.Text type="secondary">（共 {hazards.length} 项）</Typography.Text> : null}</Space>}
            extra={<Select size="small" style={{ minWidth: 96 }} value={hazardOpenOnly ? 'open' : 'all'} onChange={(value) => setHazardOpenOnly(value === 'open')} options={[{ value: 'open', label: '未闭环' }, { value: 'all', label: '全部' }]} />}
            loading={hazardsQuery.isLoading}
          >
            <List
              dataSource={visibleHazards}
              locale={{ emptyText: <Empty description={hazardOpenOnly ? '当前没有未闭环隐患' : '暂无隐患'} /> }}
              renderItem={(hazard) => (
                <List.Item
                  actions={canManage && hazard.status !== 'closed' ? [
                    <Button key="close" size="small" icon={<CheckOutlined />} onClick={() => void closeHazard(hazard)}>销号</Button>,
                  ] : []}
                >
                  <List.Item.Meta
                    title={hazard.title}
                    description={`${enumLabel(hazard.severity)} · ${formatBusinessTime(hazard.created_at)}${hazard.close_note ? ` · ${hazard.close_note}` : ''}`}
                  />
                  <Tag color={hazard.status === 'closed' ? 'success' : 'error'}>{enumLabel(hazard.status)}</Tag>
                </List.Item>
              )}
            />
          </Card>
        </Col>
      </Row>

      <Card title={`巡查轨迹 ${records.filter((record) => record.lon !== null && record.lat !== null).length} 个定位点`} className="section-row">
        <InspectionTrack records={records} points={points} />
      </Card>

      <Modal
        title="填写巡检记录"
        open={recordOpen}
        onCancel={() => setRecordOpen(false)}
        footer={<Space style={{ display: 'flex', justifyContent: 'flex-end' }}>
          {recordStep > 0 && <Button onClick={() => setRecordStep((step) => step - 1)}>上一步</Button>}
          {recordStep < 2
            ? <Button type="primary" onClick={() => { void nextRecordStep().catch(() => undefined); }}>下一步</Button>
            : <Button type="primary" loading={submitting} onClick={() => void form.submit()}>提交记录</Button>}
        </Space>}
        destroyOnClose
      >
        <Steps
          size="small"
          current={recordStep}
          items={[{ title: '点位与定位' }, { title: '巡检结果' }, { title: '照片与提交' }]}
          style={{ marginBottom: 18 }}
        />
        <Form form={form} layout="vertical" onFinish={(values) => void submitRecord(values)}>
          <div style={{ display: recordStep === 0 ? 'block' : 'none' }}>
            <Form.Item name="point_id" label="巡查点" rules={[{ required: true, message: '请选择巡查点' }]}>
              <Select
                showSearch
                optionFilterProp="label"
                options={routePoints.map((point) => ({
                  value: point.id,
                  label: `${point.code} · ${point.name}${recordedPointIds.has(point.id) ? ' · 已记录' : ''}`,
                }))}
              />
            </Form.Item>
            <Button className="section-row" icon={<QrcodeOutlined />} onClick={() => setScanOpen(true)}>扫码定位点位</Button>
            <Space direction="vertical" size={6} style={{ width: '100%', marginTop: 12 }}>
              <Space wrap>
                <Button size="small" icon={<EnvironmentOutlined />} loading={locating} onClick={() => void locate()}>获取定位</Button>
                <Typography.Text type="secondary">
                  {location ? `经度 ${location.lon.toFixed(6)}，纬度 ${location.lat.toFixed(6)}${location.accuracy ? `，精度约 ${Math.round(location.accuracy)} 米` : ''}` : '提交时自动尝试定位；未授权则记录不带坐标'}
                </Typography.Text>
              </Space>
              {locationError && <Alert type="warning" showIcon message={locationError} />}
            </Space>
          </div>
          <div style={{ display: recordStep === 1 ? 'block' : 'none' }}>
            <Form.Item name="status" label="巡检结果" initialValue="normal">
              <Select options={[{ value: 'normal', label: '正常' }, { value: 'abnormal', label: '异常' }]} />
            </Form.Item>
            <Form.Item name="note" label="现场说明">
              <Input.TextArea rows={3} placeholder="发现的问题、处置情况或需跟进事项" />
            </Form.Item>
            <Form.Item name="create_hazard" valuePropName="checked">
              <Checkbox disabled={recordStatus !== 'abnormal'}>同时登记隐患（异常时自动勾选）</Checkbox>
            </Form.Item>
          </div>
          <div style={{ display: recordStep === 2 ? 'block' : 'none' }}>
            <Alert
              type={recordStatus === 'abnormal' ? 'warning' : 'success'}
              showIcon
              message={`${routePoints.find((point) => point.id === recordPointId)?.name || '未选择点位'} · ${recordStatus === 'abnormal' ? '异常' : '正常'}`}
              description={recordStatus === 'abnormal' ? '提交后会生成巡检异常记录；勾选登记隐患时同步进入隐患台账。' : '提交后计入任务完成进度。'}
            />
            <Form.Item label="现场照片" style={{ marginTop: 16 }}>
              <Upload
                accept="image/*"
                capture="environment"
                beforeUpload={() => false}
                maxCount={1}
                fileList={photo ? [photo] : []}
                onChange={({ fileList }) => setPhoto(fileList[0])}
              >
                <Button icon={<CloudUploadOutlined />}>拍照或选择照片</Button>
              </Upload>
              <Typography.Text type="secondary">离线时照片会压缩后随记录暂存，联网后自动上传。</Typography.Text>
            </Form.Item>
            <Typography.Text type="secondary">
              {location ? `定位：${location.lon.toFixed(6)}, ${location.lat.toFixed(6)}` : '未取得定位，提交时仍会再尝试一次。'}
            </Typography.Text>
          </div>
        </Form>
      </Modal>

      <QrScannerModal
        open={scanOpen}
        siteCode={site?.code}
        routePoints={routePoints}
        onClose={() => setScanOpen(false)}
        onResolved={(point) => {
          message.success(`已定位：${point.name}`);
          setScanOpen(false);
          openRecord(point.id);
        }}
      />
    </div>
  );
}

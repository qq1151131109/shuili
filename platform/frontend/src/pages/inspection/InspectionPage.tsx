import { CheckOutlined, PlayCircleOutlined, QrcodeOutlined, SyncOutlined, ToolOutlined, UploadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Checkbox, Collapse, DatePicker, Descriptions, Empty, Form, Image, Input, List, Modal, Progress, Select, Space, Table, Tag, Typography, Upload, message } from 'antd';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import dayjs, { type Dayjs } from 'dayjs';
import { api, jsonBody } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import type { Hazard, InspectionPoint, InspectionRecord, InspectionRoute, InspectionTask } from '../../types/api';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import { InspectionTrack } from './InspectionTrack';
import { QrScannerModal } from './QrScannerModal';
import { RecordEditor } from './RecordEditor';
import type { RecordDraft, RecordEditorHandle } from './RecordEditor';
import { inspectionFilters, latestRecords, matchesTaskFilter, safePhotoUrl, taskListParams, taskStatusMeta, taskStatusOptions, uniqueTasks } from './helpers';
import {
  appendQueue, claimQueueItem, deleteDraft, exportQueue, isNetworkError,
  readCache, readDraft, readQueue, readQueueSummary, readUnclaimedQueue, uuid, writeCache, writeDraft,
} from './offline';
import type { InspectionCache, InspectionScope } from './offline';
import { syncInspectionQueue } from './sync';
import '../../styles/workbench.css';

const typeLabel = (type: string) => ({ daily: '日常巡查', annual: '年度检查', flood: '汛期特别检查', alarm: '预警转派', data: '数据质量巡检' }[type] || enumLabel(type));
const errorText = (error: unknown) => error instanceof Error ? error.message : '请求失败，请重试';
type Snapshot<T> = { value: T; cachedAt?: string };
function safeRead<T>(read: () => T, fallback: T): { value: T; error?: string } {
  try { return { value: read() }; }
  catch (error) { return { value: fallback, error: errorText(error) }; }
}


function QueryNotice({ error, cachedAt, retry }: { error?: unknown; cachedAt?: string; retry: () => unknown }) {
  if (error) return <Alert className="inspection-query-notice" type="error" showIcon message={errorText(error)} action={<Button size="small" onClick={() => void retry()}>重试</Button>} />;
  if (cachedAt) return <Alert className="inspection-query-notice" type="info" showIcon message={`本机缓存 · ${cachedAt === '时间未知' ? cachedAt : formatBusinessTime(cachedAt)}`} action={<Button size="small" onClick={() => void retry()}>重新联网获取</Button>} />;
  return null;
}

function downloadJson(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function InspectionPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  if (!siteId || !user) return <Empty description="请选择水库并登录后使用巡检工作台" />;
  return <InspectionWorkbench key={`${user.id}:${siteId}`} scope={{ userId: user.id, siteId }} />;
}

function InspectionWorkbench({ scope }: { scope: InspectionScope }) {
  const { user } = useAuth();
  const { site } = useSite();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const canManage = user?.role === 'admin' || user?.role === 'manager';
  const canOperate = canManage || user?.role === 'inspector';
  const { statuses, mine } = inspectionFilters(params, canManage);
  const statusesKey = statuses.join(',');
  const taskParam = params.get('task_id');
  const requestedId = taskParam && /^\d+$/.test(taskParam) && Number(taskParam) > 0 ? Number(taskParam) : undefined;
  const hazardsOpen = params.get('hazard') === 'open' || (!params.has('hazard') && params.get('view') === 'hazards');
  const [controller, setController] = useState(() => new AbortController());
  const signal = controller.signal;
  const [online, setOnline] = useState(navigator.onLine);
  const [, setQueueVersion] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const syncLock = useRef(false);
  const [queueError, setQueueError] = useState('');
  const [editor, setEditor] = useState<{ taskId: number; initial: RecordDraft | null; pointId?: number } | null>(null);
  const editorController = useRef<RecordEditorHandle | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const startLock = useRef(false);
  const [hazard, setHazard] = useState<Hazard | null>(null);
  const [closingHazard, setClosingHazard] = useState<Hazard | null>(null);
  const [closeNote, setCloseNote] = useState('');
  const [closeError, setCloseError] = useState('');
  const [rectifying, setRectifying] = useState<Hazard | null>(null);
  const [rectifyForm] = Form.useForm();
  const [closing, setClosing] = useState(false);
  const closeLock = useRef(false);
  const [claiming, setClaiming] = useState(false);
  const claimLock = useRef(false);
  const [continuePoint, setContinuePoint] = useState<number>();
  const [draftWarning, setDraftWarning] = useState('');
  const scopeKey = [scope.userId, scope.siteId];

  useEffect(() => {
    // 开发环境 StrictMode 会重放 effect，已中止的控制器不能复用。
    if (controller.signal.aborted) { setController(new AbortController()); return; }
    return () => { controller.abort(); };
  }, [controller]);
  const refresh = useCallback(async () => {
    await Promise.all(['inspection-tasks', 'inspection-task', 'inspection-records', 'inspection-hazards'].map((key) => client.invalidateQueries({ queryKey: [key] })));
  }, [client]);

  async function cached<T>(load: () => Promise<T>, fallback: (cache: InspectionCache) => T | undefined, patch: (value: T) => InspectionCache, requestSignal: AbortSignal): Promise<Snapshot<T>> {
    try {
      const value = await load();
      if (requestSignal.aborted || signal.aborted) throw new DOMException('请求已中止', 'AbortError');
      writeCache(patch(value), scope);
      return { value };
    } catch (error) {
      if (requestSignal.aborted || signal.aborted) throw error;
      const cache = safeRead(() => readCache(scope), null).value;
      const value = cache && fallback(cache);
      if (isNetworkError(error) && value !== undefined && value !== null) {
        const cachePatch = patch(value);
        const cacheKey = cachePatch.recordsByTask ? `recordsByTask:${Object.keys(cachePatch.recordsByTask)[0]}` : Object.keys(cachePatch)[0];
        return { value, cachedAt: cache?.savedAtByKey?.[cacheKey] || cache?.savedAt || '时间未知' };
      }
      throw error;
    }
  }

  // queryFn 自己负责网络失败后的本机缓存回退；断网时也必须先执行一次，不能被默认 online 模式暂停。
  const cacheQueryOptions = { networkMode: 'offlineFirst' as const };
  const tasksQuery = useInfiniteQuery({
    ...cacheQueryOptions,
    queryKey: ['inspection-tasks', ...scopeKey, statusesKey, mine], initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal: querySignal }) => cached(
      () => api<InspectionTask[]>(`/api/inspection/tasks?${taskListParams(scope.siteId, statuses, mine, pageParam)}`, { signal: querySignal }),
      (cache) => cache.tasks?.filter((task) => task.site_id === scope.siteId && matchesTaskFilter(task, statuses, mine, user?.username || '') && (!pageParam || task.id < pageParam)).sort((a, b) => b.id - a.id).slice(0, 30),
      (value) => ({ tasks: uniqueTasks([safeRead(() => readCache(scope), null).value?.tasks || [], value]) }), querySignal,
    ),
    getNextPageParam: (last, _all, before) => {
      if (last.value.length < 30 || last.cachedAt) return undefined;
      const next = Math.min(...last.value.map((task) => task.id));
      return before && next >= before ? undefined : next;
    },
  });
  const tasks = useMemo(() => uniqueTasks(tasksQuery.data?.pages.map((page) => page.value) || []), [tasksQuery.data]);
  const taskId = taskParam ? requestedId : tasks[0]?.id;
  const detailQuery = useQuery({
    ...cacheQueryOptions,
    queryKey: ['inspection-task', ...scopeKey, taskId], enabled: Boolean(taskId),
    queryFn: ({ signal: querySignal }) => cached(async () => {
      const task = await api<InspectionTask>(`/api/inspection/tasks/${taskId}`, { signal: querySignal });
      if (task.site_id !== scope.siteId) throw new Error('该任务不属于当前水库，请切换到对应水库后打开');
      return task;
    }, (cache) => cache.tasks?.find((task) => task.id === taskId && task.site_id === scope.siteId),
    (value) => ({ tasks: uniqueTasks([safeRead(() => readCache(scope), null).value?.tasks || [], [value]]) }), querySignal),
  });
  const selectedTask = detailQuery.data?.value;
  const routesQuery = useQuery({ ...cacheQueryOptions, queryKey: ['inspection-routes', ...scopeKey], queryFn: ({ signal: querySignal }) => cached(
    () => api<InspectionRoute[]>(`/api/inspection/routes?site_id=${scope.siteId}`, { signal: querySignal }), (cache) => cache.routes,
    (routes) => ({ routes }), querySignal,
  ) });
  const pointsQuery = useQuery({ ...cacheQueryOptions, queryKey: ['inspection-points', ...scopeKey], queryFn: ({ signal: querySignal }) => cached(
    () => api<InspectionPoint[]>(`/api/inspection/points?site_id=${scope.siteId}`, { signal: querySignal }), (cache) => cache.points,
    (points) => ({ points }), querySignal,
  ) });
  const hazardsQuery = useQuery({ ...cacheQueryOptions, queryKey: ['inspection-hazards', ...scopeKey], queryFn: ({ signal: querySignal }) => cached(
    () => api<Hazard[]>(`/api/inspection/hazards?site_id=${scope.siteId}`, { signal: querySignal }), (cache) => cache.hazards,
    (hazards) => ({ hazards }), querySignal,
  ) });
  const recordsQuery = useQuery({ ...cacheQueryOptions, queryKey: ['inspection-records', ...scopeKey, selectedTask?.id], enabled: Boolean(selectedTask), queryFn: ({ signal: querySignal }) => cached(
    () => api<InspectionRecord[]>(`/api/inspection/tasks/${selectedTask!.id}/records`, { signal: querySignal }), (cache) => cache.recordsByTask?.[String(selectedTask!.id)],
    (records) => ({ recordsByTask: { [selectedTask!.id]: records } }), querySignal,
  ) });
  const hazardRecordsQuery = useQuery({ ...cacheQueryOptions, queryKey: ['inspection-records', ...scopeKey, hazard?.task_id], enabled: Boolean(hazard?.task_id), queryFn: ({ signal: querySignal }) => cached(
    () => api<InspectionRecord[]>(`/api/inspection/tasks/${hazard!.task_id}/records`, { signal: querySignal }), (cache) => cache.recordsByTask?.[String(hazard!.task_id)],
    (records) => ({ recordsByTask: { [hazard!.task_id!]: records } }), querySignal,
  ) });
  const points = pointsQuery.data?.value || [];
  const routes = routesQuery.data?.value || [];
  const records = recordsQuery.data?.value || [];
  const hazards = (hazardsQuery.data?.value || []).filter((item) => !hazardsOpen || item.status !== 'closed');
  const route = routes.find((item) => item.id === selectedTask?.route_id);
  const routePoints = (route?.point_ids || []).map((id) => points.find((point) => point.id === id)).filter((point): point is InspectionPoint => Boolean(point));
  const byPoint = latestRecords(records);
  // 仅自己、当前水库的队列会进入内容视图。其他账号只显示计数。
  const queueRead = safeRead(() => readQueue(scope), []);
  const legacyRead = safeRead(() => readUnclaimedQueue(), []);
  const summaryRead = safeRead(() => readQueueSummary(scope), { otherAccountCount: 0, unclaimedCount: 0 });
  const queue = queueRead.value;
  const legacy = legacyRead.value.filter((item) => item.site_id === scope.siteId || item.site_id === 0);
  const summary = summaryRead.value;
  const storageReadError = queueRead.error || legacyRead.error || summaryRead.error;
  const pending = queue.filter((item) => item.task_id === selectedTask?.id);
  const completed = routePoints.filter((point) => byPoint.has(point.id)).length;
  const recordsKnown = Boolean(recordsQuery.data && !recordsQuery.isError);
  const canRecord = Boolean(canOperate && selectedTask && selectedTask.status !== 'done' && routePoints.length && recordsKnown && !routesQuery.isError && !pointsQuery.isError && !storageReadError);
  const bumpQueue = useCallback(() => setQueueVersion((value) => value + 1), []);

  const sync = useCallback(async (clientUuid?: string, announce = true) => {
    if (!canOperate || signal.aborted || syncLock.current) return;
    if (!navigator.onLine) { if (announce) message.warning('当前离线，记录和照片保留在本机'); return; }
    syncLock.current = true;
    setSyncing(true);
    setQueueError('');
    try {
      const result = await syncInspectionQueue({ scope, signal, clientUuid, shouldContinue: () => !signal.aborted });
      if (signal.aborted) return;
      bumpQueue();
      if (result.synced) await refresh();
      if (announce && !signal.aborted) {
        if (result.synced) message.success(`已同步 ${result.synced} 条记录`);
        if (result.failed) message.warning(`${result.failed} 条同步失败，记录与照片保留，可逐条重试`);
      }
    } catch (error) { if (!signal.aborted) setQueueError(errorText(error)); }
    finally { syncLock.current = false; if (!signal.aborted) { setSyncing(false); bumpQueue(); } }
  }, [scope, signal, bumpQueue, refresh, canOperate]);

  useEffect(() => {
    const onOnline = () => { setOnline(true); void sync(undefined, false); };
    const onOffline = () => setOnline(false);
    const onStorage = () => bumpQueue();
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('storage', onStorage);
    if (navigator.onLine) void sync(undefined, false);
    return () => { window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline); window.removeEventListener('storage', onStorage); };
  }, [sync, bumpQueue]);

  const currentIdRef = useRef(taskId);
  useEffect(() => {
    if (currentIdRef.current !== taskId) {
      editorController.current?.retain();
      setEditor(null);
      setScanOpen(false);
      setContinuePoint(undefined);
      currentIdRef.current = taskId;
    }
  }, [taskId]);

  function changeUrl(patch: (next: URLSearchParams) => void, changesTask = false) {
    if (changesTask && editorController.current && !editorController.current.retain()) { message.error('草稿保存失败，请保留当前页后重试'); return; }
    if (changesTask && editor) message.info('已保留当前任务草稿，可返回继续填写');
    const next = new URLSearchParams(params);
    patch(next);
    setParams(next);
  }

  function loadDraft(id: number): RecordDraft | null {
    const saved = readDraft(scope, id);
    if (!saved) return null;
    return { ...saved.fields, task_id: id, client_uuid: saved.client_uuid, photo_data: saved.photo_data, location: saved.location, savedAt: saved.savedAt, step: saved.step } as RecordDraft;
  }
  function persistDraft(draft: RecordDraft) {
    const { photo_data, location, client_uuid, savedAt, step, ...fields } = draft;
    return writeDraft(scope, draft.task_id, { fields, photo_data, location, client_uuid, savedAt, step: step || 0 });
  }
  function openRecord(pointId?: number, scanned = false) {
    if (!selectedTask || !canRecord) return;
    if (savedDraftRead.error) { message.error(savedDraftRead.error); return; }
    let initial: RecordDraft | null;
    try { initial = loadDraft(selectedTask.id); } catch (error) { message.error(errorText(error)); return; }
    if (scanned && initial && pointId) initial = { ...initial, point_id: pointId };
    setEditor({ taskId: selectedTask.id, initial, pointId: pointId ?? routePoints.find((point) => !byPoint.has(point.id) && !pending.some((item) => item.point_id === point.id))?.id ?? routePoints[0]?.id });
    if (initial && pointId && initial.point_id !== pointId) message.info(`已恢复此任务的草稿（${points.find((point) => point.id === initial.point_id)?.name || '原点位'}），请确认后再切换点位`);
    setContinuePoint(undefined);
  }

  async function submitDraft(draft: RecordDraft) {
    if (!canOperate || signal.aborted || !selectedTask || draft.task_id !== selectedTask.id || !draft.point_id || !draft.status) return false;
    if (draft.status === 'abnormal' && !draft.note?.trim()) throw new Error('请填写异常说明');
    const point = routePoints.find((item) => item.id === draft.point_id);
    if (!point) throw new Error('点位不属于当前任务路线，请重新确认');
    // 幂等 ID 在入队这一刻新铸：草稿按 (用户,水库,任务) 分区，同一账号开两个
    // 标签页会共享同一份草稿；沿用草稿里的 uuid 会让第二条保存被队列判重拒掉，
    // 或在联网后被服务端幂等吞掉。队列项自身仍保持 uuid 不变，重试语义不受影响。
    const clientUuid = uuid();
    if (!await appendQueue({
      owner_id: scope.userId, site_id: scope.siteId, task_id: draft.task_id, point_id: draft.point_id, point_name: point.name,
      client_uuid: clientUuid, status: draft.status, note: draft.note?.trim() || '',
      photo_data: draft.photo_data, photo_url: '', lon: draft.location?.lon ?? null, lat: draft.location?.lat ?? null,
      recorded_at: new Date().toISOString(), create_hazard: draft.status === 'abnormal' && Boolean(draft.create_hazard),
    })) throw new Error('本地队列写入失败，记录尚未保存；草稿与照片仍保留，请重试');
    // 成功入队后才能清理草稿；后续同步与重试都使用入队时铸好的 uuid。
    const removed = deleteDraft(scope, draft.task_id);
    if (!removed) setDraftWarning('记录已保存到队列，但旧草稿清理失败；重试将继续使用同一幂等标识。');
    if (signal.aborted) return true;
    bumpQueue();
    setEditor(null);
    message.success('记录与照片已保存到本机队列');
    const next = routePoints.find((item) => item.id !== draft.point_id && !byPoint.has(item.id) && !readQueue(scope).some((queued) => queued.task_id === draft.task_id && queued.point_id === item.id));
    setContinuePoint(next?.id);
    await sync(clientUuid);
    return true;
  }

  async function startTask() {
    if (!selectedTask || startLock.current || signal.aborted) return;
    startLock.current = true; setStarting(true);
    try { await api(`/api/inspection/tasks/${selectedTask.id}/start`, { method: 'POST', signal }); if (!signal.aborted) await refresh(); }
    catch (error) { if (!signal.aborted) message.error(errorText(error)); }
    finally { startLock.current = false; if (!signal.aborted) setStarting(false); }
  }

  async function saveRectification(values: { responsible?: string; due_at?: Dayjs | null; rectification?: string }) {
    if (!rectifying) return;
    try {
      await api(`/api/inspection/hazards/${rectifying.id}`, {
        method: 'PATCH',
        body: jsonBody({
          responsible: values.responsible || '',
          due_at: values.due_at ? values.due_at.format('YYYY-MM-DDTHH:mm:ss') : null,
          rectification: values.rectification || '',
        }),
      });
      message.success('整改信息已保存');
      setRectifying(null);
      await refresh();
    } catch (error) { message.error(errorText(error)); }
  }

  async function uploadHazardEvidence(file: File) {
    if (!rectifying) return;
    try {
      const body = new FormData();
      body.append('file', file);
      await api(`/api/inspection/hazards/${rectifying.id}/evidence`, { method: 'POST', body });
      message.success('整改照片或凭证已上传');
      await refresh();
    } catch (error) { message.error(errorText(error)); }
  }

  async function toWorkOrder(item: Hazard) {
    try {
      await api(`/api/inspection/hazards/${item.id}/maintenance-order`, { method: 'POST' });
      message.success('已转为管护工单，可在管护运维页跟踪');
      await refresh();
    } catch (error) { message.error(errorText(error)); }
  }

  async function closeHazard() {
    if (!closingHazard || closeLock.current || signal.aborted) return;
    const note = closeNote.trim();
    if (!note || note.length > 2000) { setCloseError('请填写 1–2000 字的真实整改与现场复核说明'); return; }
    closeLock.current = true; setClosing(true); setCloseError('');
    try {
      await api(`/api/inspection/hazards/${closingHazard.id}/close`, { method: 'POST', body: jsonBody({ note }), signal });
      if (!signal.aborted) { setClosingHazard(null); setHazard(null); message.success('隐患已销号'); await refresh(); }
    } catch (error) { if (!signal.aborted) setCloseError(errorText(error)); }
    finally { closeLock.current = false; if (!signal.aborted) setClosing(false); }
  }

  function confirmClaim(clientUuid: string) {
    const item = legacy.find((entry) => entry.client_uuid === clientUuid);
    if (!canOperate || !item || claimLock.current) return;
    Modal.confirm({ title: '逐条确认旧记录归属', content: `任务 #${item.task_id} / ${item.point_name || `点位 #${item.point_id}`}，${formatBusinessTime(item.recorded_at)}。请确认此记录由您填报并属于当前水库。认领不会更改原任务或点位，确认后才可同步。`, okText: '确认是我的记录并认领', cancelText: '取消',
      onOk: async () => {
        if (claimLock.current || signal.aborted) return;
        claimLock.current = true; setClaiming(true);
        try {
          const task = await api<InspectionTask>(`/api/inspection/tasks/${item.task_id}`, { signal });
          if (signal.aborted) return;
          if (task.site_id !== scope.siteId || (item.site_id && item.site_id !== scope.siteId)) throw new Error('原任务不属于当前水库，不能在这里认领；原记录已保留');
          if (!await claimQueueItem(item.client_uuid, scope, { verifiedTaskSiteId: task.site_id })) throw new Error('认领保存失败，原记录已保留，请重试');
          if (!signal.aborted) { bumpQueue(); message.success('已认领，可单条重试同步'); }
        } catch (error) { if (!signal.aborted) { message.error(errorText(error)); throw error; } }
        finally { claimLock.current = false; if (!signal.aborted) setClaiming(false); }
      },
    });
  }

  function exportLocal(unclaimed: boolean) {
    try {
      downloadJson(unclaimed ? JSON.stringify(legacy, null, 2) : exportQueue(scope), unclaimed ? '归属未知-巡检旧记录-含照片.json' : `巡检待同步-${scope.userId}-${scope.siteId}.json`);
    } catch (error) { setQueueError(errorText(error)); }
  }

  const cachedTaskAt = tasksQuery.data?.pages.find((page) => page.cachedAt)?.cachedAt;
  const savedDraftRead = safeRead(() => selectedTask ? readDraft(scope, selectedTask.id) : null, null);
  const savedDraft = savedDraftRead.value;
  return (
    <div className="page-wrap inspection-workbench inspection-density">
      <PageHeader title="巡检工作台" description="按任务巡查点位，记录照片与定位，跟进异常和隐患闭环" extra={<Space wrap><Tag color={online ? 'success' : 'warning'}>{online ? '在线' : '离线'}</Tag>{canManage && <Button onClick={() => navigate('/inspection/setup')}>巡检配置</Button>}<Button icon={<SyncOutlined />} loading={syncing} disabled={!canOperate || !queue.length || !online || Boolean(storageReadError)} onClick={() => void sync()}>同步我的记录（{queue.length}）</Button></Space>} />
      {(storageReadError || savedDraftRead.error) && <Alert className="section-row" type="error" showIcon message={`本机数据读取失败：${storageReadError || savedDraftRead.error}。原始数据已保留，未重置或覆盖。`} action={<Button size="small" onClick={bumpQueue}>重试读取</Button>} />}
      {draftWarning && <Alert type="warning" showIcon message={draftWarning} />}
      <div className="inspection-main-grid section-row">
        <Card className="inspection-current" title={selectedTask ? `当前任务 #${selectedTask.id}` : '当前任务'} loading={detailQuery.isLoading && Boolean(taskId)} extra={selectedTask && <Tag color={taskStatusMeta[selectedTask.status]?.color}>{taskStatusMeta[selectedTask.status]?.label || enumLabel(selectedTask.status)}</Tag>}>
          <QueryNotice error={detailQuery.error} cachedAt={detailQuery.data?.cachedAt} retry={detailQuery.refetch} />
          {taskParam && !requestedId && <Alert type="error" showIcon message="任务链接无效，请检查 task_id；未替换为其他任务" />}
          {!selectedTask ? !detailQuery.isError && <Empty description={taskParam ? '无法打开指定任务，未切换到其他任务' : tasksQuery.isLoading ? '正在加载任务' : '请从任务列表选择任务'} /> : <>
            <Descriptions className="inspection-task-meta" size="small" column={{ xs: 1, sm: 2 }}>
              <Descriptions.Item label="路线">{route?.name || `路线 #${selectedTask.route_id}`}</Descriptions.Item><Descriptions.Item label="类型">{typeLabel(selectedTask.type)}</Descriptions.Item>
              <Descriptions.Item label="负责人">{selectedTask.assignee || '未分配'}</Descriptions.Item><Descriptions.Item label="截止">{formatBusinessTime(selectedTask.due_at)}</Descriptions.Item>
              {selectedTask.notes && <Descriptions.Item label="任务说明">{selectedTask.notes}</Descriptions.Item>}
            </Descriptions>
            {recordsKnown && !routesQuery.isError && !pointsQuery.isError ? <><Progress percent={routePoints.length ? Math.round(completed / routePoints.length * 100) : 0} size="small" /><Typography.Paragraph type="secondary">已提交 {completed}/{routePoints.length} 点 · 本机待同步 {new Set(pending.map((item) => item.point_id)).size} 点</Typography.Paragraph></> : <Typography.Paragraph type="secondary">提交进度未知，请先获取巡检记录和路线点位数据。</Typography.Paragraph>}
            <QueryNotice error={recordsQuery.error} cachedAt={recordsQuery.data?.cachedAt} retry={recordsQuery.refetch} />
            <QueryNotice error={routesQuery.error} cachedAt={routesQuery.data?.cachedAt} retry={routesQuery.refetch} />
            <QueryNotice error={pointsQuery.error} cachedAt={pointsQuery.data?.cachedAt} retry={pointsQuery.refetch} />
            {(canRecord || (selectedTask.status === 'pending' && canOperate)) && <div className="inspection-current-actions">
              {selectedTask.status === 'pending' && canOperate && <Button icon={<PlayCircleOutlined />} loading={starting} onClick={() => void startTask()}>开始任务</Button>}
              {canRecord && <><Button icon={<QrcodeOutlined />} onClick={() => setScanOpen(true)}>扫码</Button><Button type="primary" onClick={() => openRecord()}>{savedDraft ? '恢复草稿' : '填报记录'}</Button></>}
            </div>}
            <div className="inspection-point-grid">{routePoints.map((point) => {
              const record = byPoint.get(point.id);
              const waiting = pending.some((item) => item.point_id === point.id);
              return <button type="button" className="inspection-point" key={point.id} disabled={!canRecord} onClick={() => openRecord(point.id)}>
                <span className="inspection-point-title">{point.name}<Tag color={waiting ? 'warning' : record?.status === 'abnormal' ? 'error' : record ? 'success' : 'default'}>{waiting ? '待同步' : !recordsKnown ? '状态未知' : record ? record.status === 'normal' ? '正常' : '异常' : '未查'}</Tag></span>
                <span>{point.category ? enumLabel(point.category) : '分类未配置'} · {point.code}</span>
                <span>{point.hazard_types?.length ? `关注：${point.hazard_types.map(enumLabel).join('、')}` : '关注项未配置'}</span>
                {waiting && record && <span>上次已提交：{record.status === 'normal' ? '正常' : '异常'}</span>}
              </button>;
            })}</div>
            {!routePoints.length && !pointsQuery.isLoading && !routesQuery.isLoading && !pointsQuery.isError && !routesQuery.isError && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="路线未配置可用点位" />}
            {continuePoint && canRecord && <Alert type="success" showIcon message="记录已保存，可继续下一未完成点位；同步状态见本机记录" action={<Button size="small" onClick={() => openRecord(continuePoint)}>继续 {points.find((point) => point.id === continuePoint)?.name}</Button>} />}
          </>}
        </Card>
        <div className="inspection-task-list"><Collapse defaultActiveKey={['tasks']} items={[{ key: 'tasks', label: `任务列表 · 已加载 ${tasksQuery.isError ? '—' : tasks.length} 项`, children: <>
          <div className="inspection-filters"><Select mode="multiple" aria-label="任务状态" value={statuses} options={taskStatusOptions} onChange={(values) => changeUrl((next) => { next.delete('status'); next.delete('task'); (values.length ? values : ['active']).forEach((value) => next.append('status', value)); next.delete('task_id'); }, true)} /><Checkbox checked={mine} onChange={(event) => changeUrl((next) => { next.set('mine', String(event.target.checked)); next.delete('task_id'); }, true)}>只看我的任务</Checkbox><Typography.Text type="secondary">{mine ? '当前：我的任务' : '当前：全部人员'}</Typography.Text></div>
          <QueryNotice error={tasksQuery.error} cachedAt={cachedTaskAt} retry={tasksQuery.refetch} />
          <List loading={tasksQuery.isLoading} dataSource={tasks} locale={{ emptyText: tasksQuery.isError ? '任务获取失败，请重试' : <Empty description="此筛选下暂无任务" /> }} renderItem={(task) => <List.Item><button type="button" className={`inspection-task-button ${task.id === selectedTask?.id ? 'inspection-task-active' : ''}`} onClick={() => changeUrl((next) => next.set('task_id', String(task.id)), true)}><span><strong>{typeLabel(task.type)} · #{task.id}</strong><Tag color={taskStatusMeta[task.status]?.color}>{taskStatusMeta[task.status]?.label || enumLabel(task.status)}</Tag></span><span>{routes.find((item) => item.id === task.route_id)?.name || `路线 #${task.route_id}`} · {task.assignee || '未分配'}</span><span>截止 {formatBusinessTime(task.due_at)}</span></button></List.Item>} />
          {tasksQuery.hasNextPage && <Button block loading={tasksQuery.isFetchingNextPage} onClick={() => void tasksQuery.fetchNextPage()}>加载更多任务（每页 30 项）</Button>}
        </> }]} /></div>
      </div>

      <Collapse className="section-row inspection-queue" defaultActiveKey={queue.length || legacy.length ? ['queue'] : []} items={[{ key: 'queue', label: `本机记录 · 我的待同步 ${queue.length} 条 · 待认领 ${legacy.length} 条`, children: <>
        <Typography.Paragraph type="secondary">仅本人、本库记录自动同步。每次重试保留原任务、点位与幂等标识；照片保留至整条提交成功。导出文件含照片数据。</Typography.Paragraph>
        <Space wrap><Button disabled={!queue.length} onClick={() => exportLocal(false)}>导出我的记录（含照片）</Button><Button disabled={!legacy.length} onClick={() => exportLocal(true)}>导出旧记录（含照片）</Button></Space>
        <QueryNotice error={queueError || undefined} retry={() => sync()} />
        <List dataSource={queue} locale={{ emptyText: '本人当前水库没有待同步记录' }} renderItem={(item) => <List.Item className="inspection-queue-item"><div><strong>任务 #{item.task_id} · {item.point_name || `点位 #${item.point_id}`}</strong><Tag color={item.status === 'abnormal' ? 'error' : 'default'}>{item.status === 'abnormal' ? '异常' : '正常'}</Tag><p>{formatBusinessTime(item.recorded_at)} · 尝试 {item.attempts || 0} 次</p><p>{item.note || '无现场说明'}</p><Typography.Text type={item.last_error ? 'danger' : 'secondary'}>{item.last_error || '等待同步'}</Typography.Text><div>{item.photo_data ? <Image src={item.photo_data} width={64} alt="待同步照片" /> : safePhotoUrl(item.photo_url) ? <Image src={safePhotoUrl(item.photo_url)} width={64} alt="已上传照片" /> : '无照片'} · {item.lon != null && item.lat != null ? '有定位' : '无定位'}</div></div><Button loading={syncing} disabled={!canOperate || !online || Boolean(storageReadError)} onClick={() => void sync(item.client_uuid)}>单条重试</Button></List.Item>} />
        {legacy.length > 0 && <><Alert type="warning" showIcon message="旧记录归属未知，不会自动认领或同步。请逐条核实账号、水库与原任务。" /><List dataSource={legacy} renderItem={(item) => <List.Item><div><strong>原任务 #{item.task_id} · {item.point_name || `点位 #${item.point_id}`}</strong><p>{formatBusinessTime(item.recorded_at)} · 原水库 {item.site_id || '未知'} · 尝试 {item.attempts || 0} 次</p><Typography.Text type="danger">{item.last_error || '归属未确认'}</Typography.Text></div><Button disabled={!canOperate || claiming || syncing} onClick={() => confirmClaim(item.client_uuid)}>逐条确认归属</Button></List.Item>} /></>}
        {Number(summary.otherAccountCount) > 0 && <Alert type="info" showIcon message={`本机另有 ${summary.otherAccountCount} 条其他账号记录；内容不展示，请原账号登录处理。`} />}
      </> }]} />

      <div className="inspection-secondary-grid section-row">
        <Card title={`巡检记录 · ${recordsQuery.isError ? '—' : records.length} 条`} loading={recordsQuery.isLoading && Boolean(selectedTask)}>
          <QueryNotice error={recordsQuery.error} cachedAt={recordsQuery.data?.cachedAt} retry={recordsQuery.refetch} />
          <div className="inspection-records-desktop"><Table rowKey="id" size="small" dataSource={records} locale={{ emptyText: recordsQuery.isError ? '记录获取失败，请重试' : selectedTask ? '暂无已提交记录' : '请先选择任务' }} pagination={{ pageSize: 8, hideOnSinglePage: true }} columns={[
            { title: '点位 / 结果', dataIndex: 'point_id', render: (id: number, record: InspectionRecord) => <><div>{points.find((point) => point.id === id)?.name || `点位 #${id}`}</div><Tag color={record.status === 'normal' ? 'success' : 'error'}>{record.status === 'normal' ? '正常' : '异常'}</Tag></> },
            { title: '说明', dataIndex: 'note', render: (note: string) => note || '—' },
            { title: '照片', dataIndex: 'photo_url', render: (url: string) => safePhotoUrl(url) ? <Image src={safePhotoUrl(url)} width={48} alt="巡检原记录照片" /> : '—' },
            { title: '时间 / 记录人', dataIndex: 'recorded_at', render: (time: string, record: InspectionRecord) => <>{formatBusinessTime(time)}{record.is_backfill && <Tag color="warning" style={{ marginLeft: 6 }}>补录</Tag>}<div>{record.recorded_by}</div>{record.submitted_at && record.is_backfill && <Typography.Text type="secondary" style={{ fontSize: 12 }}>提交 {formatBusinessTime(record.submitted_at)}</Typography.Text>}</> },
            { title: '核验提示', dataIndex: 'flags', width: 220, render: (flags: string[] | undefined) => (flags && flags.length) ? <Space direction="vertical" size={2}>{flags.map((item) => <Typography.Text key={item} type="warning" style={{ fontSize: 12 }}>{item}</Typography.Text>)}</Space> : <Typography.Text type="secondary">—</Typography.Text> },
          ]} /></div>
          <div className="inspection-records-mobile"><List dataSource={records} locale={{ emptyText: recordsQuery.isError ? '记录获取失败，请重试' : selectedTask ? '暂无已提交记录' : '请先选择任务' }} renderItem={(record) => <List.Item><article><Space wrap><strong>{points.find((point) => point.id === record.point_id)?.name || `点位 #${record.point_id}`}</strong><Tag color={record.status === 'normal' ? 'success' : 'error'}>{record.status === 'normal' ? '正常' : '异常'}</Tag></Space><p>{record.note || '无现场说明'}</p>{safePhotoUrl(record.photo_url) && <Image src={safePhotoUrl(record.photo_url)} width={100} alt="巡检原记录照片" />}<p>{formatBusinessTime(record.recorded_at)} · {record.recorded_by}{record.is_backfill ? ' · 补录' : ''}</p>{record.flags && record.flags.length > 0 && <Typography.Text type="warning" style={{ fontSize: 12 }}>{record.flags.join('；')}</Typography.Text>}</article></List.Item>} /></div>
        </Card>
        <Card title={`隐患台账 · ${hazardsQuery.isError ? '—' : hazards.length} 项`} extra={<Select aria-label="隐患筛选" size="small" value={hazardsOpen ? 'open' : 'all'} options={[{ value: 'open', label: '未闭环' }, { value: 'all', label: '全部' }]} onChange={(value) => changeUrl((next) => next.set('hazard', value))} />} loading={hazardsQuery.isLoading}>
          <QueryNotice error={hazardsQuery.error} cachedAt={hazardsQuery.data?.cachedAt} retry={hazardsQuery.refetch} />
          <List dataSource={hazards} locale={{ emptyText: hazardsQuery.isError ? '隐患获取失败，请重试' : '此筛选下暂无隐患' }} renderItem={(item) => <List.Item><div className="inspection-hazard-content"><Button type="link" onClick={() => setHazard(item)}>{item.title}</Button><p>{enumLabel(item.severity)} · {formatBusinessTime(item.created_at)}</p><p>{item.description || '未填写详情'}</p><p className="hazard-rectify-line">整改：{item.rectification || '未填写'} 责任人：{item.responsible || '未指定'} 期限：{item.due_at ? formatBusinessTime(item.due_at) : '未指定'}{item.maintenance_order_id ? ` 工单 #${item.maintenance_order_id}` : ''}</p><Space wrap><Tag color={item.status === 'closed' ? 'success' : 'error'}>{enumLabel(item.status)}</Tag><Button size="small" onClick={() => setHazard(item)}>详情 / 原记录</Button>{canManage && item.status !== 'closed' && <><Button size="small" icon={<ToolOutlined />} onClick={() => { setRectifying(item); rectifyForm.setFieldsValue({ responsible: item.responsible, due_at: item.due_at ? dayjs(item.due_at) : null, rectification: item.rectification }); }}>整改</Button>{!item.maintenance_order_id && <Button size="small" onClick={() => void toWorkOrder(item)}>转工单</Button>}<Button size="small" icon={<CheckOutlined />} onClick={() => { setClosingHazard(item); setCloseNote(''); setCloseError(''); }}>销号</Button></>}</Space></div></List.Item>} />
        </Card>
      </div>
      <Card className="section-row" title={`巡查轨迹 · ${recordsQuery.isError ? '—' : records.filter((record) => record.lon != null && record.lat != null).length} 个定位点`}><QueryNotice error={recordsQuery.error} cachedAt={recordsQuery.data?.cachedAt} retry={recordsQuery.refetch} />{!recordsQuery.isError && <InspectionTrack records={records} points={points} />}</Card>

      {editor && <RecordEditor key={`${editor.taskId}:${editor.initial?.client_uuid || 'new'}`} taskId={editor.taskId} initial={editor.initial} initialPointId={editor.pointId} points={routePoints} controller={editorController} persist={persistDraft} signal={signal} onSubmit={submitDraft} onClose={() => setEditor(null)} onScan={() => setScanOpen(true)} />}
      <QrScannerModal open={scanOpen} siteCode={site?.code} routePoints={routePoints} onClose={() => setScanOpen(false)} onResolved={(point) => { setScanOpen(false); if (editorController.current) editorController.current.selectPoint(point.id); else openRecord(point.id, true); message.success(`已定位：${point.name}`); }} />
      <Modal title={hazard?.title || '隐患详情'} open={Boolean(hazard)} onCancel={() => setHazard(null)} footer={<Button onClick={() => setHazard(null)}>关闭</Button>}>
        {hazard && <><Descriptions size="small" column={1}><Descriptions.Item label="详情">{hazard.description || '未填写'}</Descriptions.Item><Descriptions.Item label="关联任务">{hazard.task_id ? <Button type="link" onClick={() => { changeUrl((next) => next.set('task_id', String(hazard.task_id)), true); setHazard(null); }}>任务 #{hazard.task_id}</Button> : '未关联'}</Descriptions.Item><Descriptions.Item label="关联点位">{points.find((point) => point.id === hazard.point_id)?.name || (hazard.point_id ? `点位 #${hazard.point_id}` : '未关联')}</Descriptions.Item><Descriptions.Item label="整改措施">{hazard.rectification || '未填写'}</Descriptions.Item><Descriptions.Item label="责任人 / 期限">{`${hazard.responsible || '未指定'} · ${hazard.due_at ? formatBusinessTime(hazard.due_at) : '未指定'}`}</Descriptions.Item><Descriptions.Item label="整改凭证">{hazard.evidence_url ? <a href={hazard.evidence_url} target="_blank" rel="noreferrer">{hazard.evidence_name || '查看凭证'}</a> : '未上传'}</Descriptions.Item><Descriptions.Item label="销号说明">{hazard.close_note || '尚未销号'}{hazard.closed_by ? `（${hazard.closed_by}）` : ''}</Descriptions.Item></Descriptions>
          <QueryNotice error={hazardRecordsQuery.error} cachedAt={hazardRecordsQuery.data?.cachedAt} retry={hazardRecordsQuery.refetch} />
          <List loading={hazardRecordsQuery.isLoading && Boolean(hazard.task_id)} header="关联点位原记录" dataSource={(hazardRecordsQuery.data?.value || []).filter((record) => record.point_id === hazard.point_id)} locale={{ emptyText: hazardRecordsQuery.isError ? '原记录获取失败，请重试' : '无可用关联记录' }} renderItem={(record) => <List.Item><div><p>{formatBusinessTime(record.recorded_at)} · {record.recorded_by}</p><p>{record.note || '无说明'}</p>{safePhotoUrl(record.photo_url) && <><Image src={safePhotoUrl(record.photo_url)} width={100} alt="隐患关联原记录照片" /><div><a href={safePhotoUrl(record.photo_url)} target="_blank" rel="noreferrer">查看原记录照片</a></div></>}</div></List.Item>} /></>}
      </Modal>
      <Modal title={`整改 · ${rectifying?.title || ''}`} open={Boolean(rectifying)} onCancel={() => setRectifying(null)} onOk={() => void rectifyForm.submit()} okText="保存整改信息" destroyOnClose>
        <Typography.Paragraph type="secondary">登记整改措施、责任人和完成期限；销号前必须填写整改措施。</Typography.Paragraph>
        <Form form={rectifyForm} layout="vertical" onFinish={saveRectification}>
          <Space.Compact block>
            <Form.Item name="responsible" label="责任人" style={{ flex: 1, marginRight: 12 }}><Input placeholder="姓名 / 班组" /></Form.Item>
            <Form.Item name="due_at" label="整改期限" style={{ flex: 1 }}><DatePicker showTime style={{ width: '100%' }} /></Form.Item>
          </Space.Compact>
          <Form.Item name="rectification" label="整改措施" rules={[{ required: true, message: '请填写整改措施' }]}><Input.TextArea rows={4} maxLength={2000} showCount placeholder="处理方式、完成情况、复测结果" /></Form.Item>
          <Form.Item label="整改凭证">
            <Upload showUploadList={false} beforeUpload={(file) => { void uploadHazardEvidence(file); return false; }}>
              <Button icon={<UploadOutlined />}>{rectifying?.evidence_url ? '重新上传' : '上传照片或凭证'}</Button>
            </Upload>
            <Typography.Text type="secondary">{rectifying?.evidence_url ? ` 已上传：${rectifying.evidence_name || '查看凭证'}` : ' 未上传'}</Typography.Text>
          </Form.Item>
        </Form>
      </Modal>
      <Modal title={`销号 · ${closingHazard?.title || ''}`} open={Boolean(closingHazard)} okText="确认销号" cancelText="取消" confirmLoading={closing} maskClosable={!closing} closable={!closing} onCancel={() => { if (!closing) setClosingHazard(null); }} onOk={() => void closeHazard()}>
        <Typography.Paragraph>请填写真实整改措施、现场复核情况及结论；销号会记录操作人和时间。</Typography.Paragraph><Input.TextArea aria-label="销号说明" value={closeNote} onChange={(event) => setCloseNote(event.target.value)} rows={5} maxLength={2000} showCount disabled={closing} placeholder="必填，去除首尾空格后 1–2000 字" />{closeError && <Alert className="section-row" type="error" showIcon message={closeError} />}
      </Modal>
    </div>
  );
}

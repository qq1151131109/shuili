import { DownloadOutlined, SoundOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Checkbox, Descriptions, Drawer, Empty, Input, Modal, Select, Space, Spin, Table, Tabs, Tag, Timeline, Typography, message } from 'antd';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type Key } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, exportCsv, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import type { AlarmStats, Station, TimeSeries } from '../../types/api';
import { AlarmRules } from './AlarmRules';
import { NotificationRecords, QueryFailure } from './NotificationRecords';
import '../../styles/workbench.css';
import { alarmFilterLabels, alarmQuery, businessDateInput, businessTimeMs, describeRule, errorText, filterError, levelMeta, loadedPriority, nextCursor, patchSearch, POLL_INTERVAL, positiveId, readAlarmFilters, statusMeta, summarizeBatch, type AlarmFilter, type AlarmRecord, type WorkbenchRule } from './helpers';

export function AlarmsPage() {
  const { siteId, stations } = useSite();
  const [, setParams] = useSearchParams();
  const previousSite = useRef(siteId);
  const siteChanged = previousSite.current !== siteId;
  useEffect(() => {
    if (previousSite.current === siteId) return;
    const hadSite = previousSite.current !== null;
    previousSite.current = siteId;
    if (hadSite) setParams((current) => patchSearch(current, { focus: undefined, station_id: undefined }), { replace: true });
  }, [siteId, setParams]);
  // 站点切换重建整个工作台：详情、批量选择、操作结果和声音去重全部隔离。
  return <AlarmWorkbench key={siteId ?? 'none'} siteId={siteId} ignoreFocus={siteChanged && previousSite.current !== null} stations={stations.filter((station) => station.site_id === siteId)} />;
}

function AlarmWorkbench({ siteId, stations, ignoreFocus }: { siteId: number | null; stations: Station[]; ignoreFocus: boolean }) {
  const { user } = useAuth();
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const filters = readAlarmFilters(params);
  const invalidFilter = filterError(filters);
  const query = alarmQuery(siteId, filters);
  const manageable = user?.role === 'admin' || user?.role === 'manager';
  const canAck = manageable || user?.role === 'inspector';
  const [selection, setSelection] = useState<{ query: string; keys: Key[] }>({ query, keys: [] });
  const selectedKeys = selection.query === query ? selection.keys : [];
  const [selectedId, setSelectedId] = useState<number>();
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem('ros_alarm_sound') === '1');
  const [soundError, setSoundError] = useState<string>();
  const lastSound = useRef('');
  const [busyIds, setBusyIds] = useState<number[]>([]);
  const operationBusy = useRef(false);
  const [operationError, setOperationError] = useState<string>();
  const [closeIds, setCloseIds] = useState<number[]>([]);
  const [closeNote, setCloseNote] = useState('');
  const [closeError, setCloseError] = useState<string>();
  const [taskLinks, setTaskLinks] = useState<Record<number, number>>({});
  const focusId = ignoreFocus ? undefined : positiveId(params.get('focus'));
  const tab = params.get('tab') === 'notifications' ? 'notifications' : params.get('tab') === 'rules' ? 'rules' : 'alarms';
  const alarms = useInfiniteQuery({
    queryKey: ['alarms', siteId, query], initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal }) => api<AlarmRecord[]>(`/api/alarms?${query}${pageParam ? `&before_id=${pageParam}` : ''}`, { signal }),
    getNextPageParam: (page, _pages, previous) => nextCursor(page, previous),
    enabled: Boolean(siteId) && !invalidFilter, refetchInterval: POLL_INTERVAL, gcTime: 0,
  });
  const rows = useMemo(() => loadedPriority(alarms.data?.pages.flat() || []), [alarms.data]);
  const stats = useQuery({ queryKey: ['alarm-stats', siteId], queryFn: ({ signal }) => api<AlarmStats & { acknowledged_rate?: number; unclosed?: number }>(`/api/alarms/stats?site_id=${siteId}`, { signal }), enabled: Boolean(siteId), refetchInterval: POLL_INTERVAL });
  const critical = useQuery({
    queryKey: ['alarm-critical', siteId],
    queryFn: ({ signal }) => api<AlarmRecord[]>(`/api/alarms?site_id=${siteId}&status=open&level=1,2&limit=100`, { signal }),
    enabled: Boolean(siteId), refetchInterval: POLL_INTERVAL,
  });
  // focus 可命中任意历史 ID，完全独立于列表是否加载及当前筛选。
  useEffect(() => { setSelectedId(focusId); }, [focusId]);

  useEffect(() => {
    if (!soundOn || !critical.data || critical.isError) return;
    const key = critical.data.map((row) => row.id).sort((a, b) => a - b).join(',');
    if (!key) { lastSound.current = ''; return; }
    if (key === lastSound.current) return;
    lastSound.current = key;
    let context: AudioContext | undefined;
    try {
      context = new AudioContext();
      if (context.state === 'suspended') { setSoundError('浏览器阻止了声音播放，请点击“开启声音提醒”后重试；高等级预警仍显示在界面。'); void context.close(); return; }
      [0, 0.35].forEach((delay) => {
        const oscillator = context!.createOscillator(); const gain = context!.createGain();
        oscillator.frequency.value = 880; gain.gain.value = 0.08;
        oscillator.connect(gain).connect(context!.destination);
        oscillator.start(context!.currentTime + delay); oscillator.stop(context!.currentTime + delay + 0.18);
      });
      const audio = context;
      window.setTimeout(() => void audio.close(), 1200);
    } catch { setSoundError('声音播放不可用，请留意高等级预警提示。'); if (context) void context.close(); }
  }, [critical.data, critical.isError, soundOn]);

  function updateFilters(changes: Record<string, string | undefined>) {
    setParams((current) => patchSearch(current, changes), { replace: true });
    setSelection({ query: '', keys: [] });
  }
  function showDetail(id?: number) {
    setSelectedId(id);
    setParams((current) => patchSearch(current, { focus: id ? String(id) : undefined }), { replace: true });
  }
  async function refresh() {
    await Promise.all(['alarms', 'alarm-stats', 'alarm-critical', 'alarm-detail', 'alarm-current', 'notifications', 'notification-channels', 'alarm-rules', 'overview', 'overview-alarms'].map((key) => client.invalidateQueries({ queryKey: [key, siteId] })));
  }
  async function mutate(ids: number[], action: 'ack' | 'close', note?: string) {
    if (operationBusy.current || (action === 'ack' ? !canAck : !manageable)) return;
    operationBusy.current = true; setBusyIds(ids); setOperationError(undefined);
    const results: PromiseSettledResult<unknown>[] = [];
    // 逐条提交，准确区分成功/失败，不放大并发写入压力。
    for (const id of ids) {
      try { results.push({ status: 'fulfilled', value: await api(`/api/alarms/${id}/${action}`, { method: 'POST', body: action === 'close' ? jsonBody({ note: note!.trim() }) : undefined }) }); }
      catch (reason) { results.push({ status: 'rejected', reason }); }
    }
    const result = summarizeBatch(ids, results);
    const failedIds = result.failed.map((failure) => failure.id);
    setSelection((current) => ({ query, keys: [...new Set([...current.keys.filter((id) => !result.succeeded.includes(Number(id))), ...failedIds])] }));
    if (result.succeeded.length) message.success(`${action === 'ack' ? '确认' : '关闭'}成功 ${result.succeeded.length} 条，失败 ${result.failed.length} 条`);
    if (result.failed.length) setOperationError(`成功 ${result.succeeded.length} 条，失败 ${result.failed.length} 条。${result.failed.map((failure) => `#${failure.id}：${failure.error}`).join('；')}`);
    if (action === 'close') {
      setCloseIds(failedIds);
      if (failedIds.length) setCloseError(`失败 ${failedIds.length} 条已保留，可重试。${result.failed.map((failure) => `#${failure.id}：${failure.error}`).join('；')}`);
      else { setCloseNote(''); setCloseError(undefined); }
    }
    await refresh();
    operationBusy.current = false; setBusyIds([]);
  }
  function requestClose(ids: number[]) { if (!ids.length) return; setCloseIds(ids); setCloseNote(''); setCloseError(undefined); }
  function batch(action: 'ack' | 'close') {
    const ids = rows.filter((row) => selectedKeys.includes(row.id) && (action === 'ack' ? row.status === 'open' : row.status !== 'closed')).map((row) => row.id);
    if (!ids.length) { message.info('所选记录中没有符合操作条件的预警'); return; }
    if (action === 'close') requestClose(ids); else void mutate(ids, action);
  }
  async function toInspection(id: number) {
    if (operationBusy.current || !manageable) return;
    operationBusy.current = true; setBusyIds([id]); setOperationError(undefined);
    try {
      const result = await api<{ task_id: number; created: boolean }>(`/api/alarms/${id}/inspection-task`, { method: 'POST' });
      setTaskLinks((current) => ({ ...current, [id]: result.task_id }));
      message.success(result.created ? `已生成巡检任务 #${result.task_id}` : `已有巡检任务 #${result.task_id}`);
      await client.invalidateQueries({ queryKey: ['inspection-tasks', siteId] });
    } catch (error) { setOperationError(errorText(error)); }
    finally { operationBusy.current = false; setBusyIds([]); }
  }
  const levelTag = (level: number) => <Tag color={levelMeta[level]?.color}>{levelMeta[level]?.label || `${level}级`}</Tag>;
  // 关闭不强制先确认（暴雨期间值班员可能来不及逐条确认），但跳过确认这件事要看得见，
  // 否则台账里「已关闭」会掩盖没人认领过的事实。
  const statusTag = (status: string, row?: AlarmRecord) => {
    if (status === 'closed' && row && !row.acked_at) {
      return <Tag color="default">未确认关闭</Tag>;
    }
    return <Tag color={statusMeta[status]?.color}>{statusMeta[status]?.label || enumLabel(status)}</Tag>;
  };
  const actions = (row: AlarmRecord) => <Space wrap onClick={(event) => event.stopPropagation()}>
    {canAck && row.status === 'open' && <Button size="small" loading={busyIds.includes(row.id)} disabled={busyIds.length > 0} onClick={() => void mutate([row.id], 'ack')}>确认知悉</Button>}
    {manageable && row.status !== 'closed' && <Button size="small" danger disabled={busyIds.length > 0} onClick={() => requestClose([row.id])}>完成处置</Button>}
    <Button size="small" type="link" onClick={() => showDetail(row.id)}>详情</Button>
  </Space>;
  const stationName = (row: AlarmRecord) => stations.find((station) => station.id === row.station_id)?.name || `测站 #${row.station_id}`;
  // 预警文案由后端拼成「站名 + 情况」，站名已在同一单元格单独强调，去掉重复前缀免得整行折行。
  const alarmDetail = (row: AlarmRecord) => {
    const label = stationName(row);
    return row.message.startsWith(label) ? row.message.slice(label.length).trim() : row.message;
  };
  const valueText = (row: AlarmRecord) => `${row.value} ${stations.find((station) => station.id === row.station_id)?.unit || row.unit || ''}`;
  const summary = [
    { label: '历史预警总数', value: stats.data?.total_alarms, status: 'all' },
    { label: '未处置', value: stats.data?.open_only, status: 'open' }, { label: '已确认（当前状态）', value: stats.data?.acked_alarms, status: 'acked' },
    { label: '已关闭', value: stats.data?.closed_alarms, status: 'closed' }, { label: '发生过升级通知', value: stats.data?.escalated_alarms },
    { label: '确认率', value: stats.data?.acknowledged_rate != null ? `${(stats.data.acknowledged_rate * 100).toFixed(1)}%` : undefined },
  ];
  return <div className="page-wrap alarm-workbench alarm-density">
    <PageHeader title="预警" description="触发、通知、确认、关闭全过程留痕" extra={<Space wrap>
      <Button icon={<SoundOutlined />} type={soundOn ? 'primary' : 'default'} onClick={() => { const next = !soundOn; setSoundOn(next); setSoundError(undefined); lastSound.current = ''; try { localStorage.setItem('ros_alarm_sound', next ? '1' : '0'); } catch { /* 配额满只影响下次记忆，不打断本次提醒 */ } }}>{soundOn ? '声音提醒已开' : '开启声音提醒'}</Button>
      <Button icon={<DownloadOutlined />} disabled={!rows.length} onClick={() => exportCsv('预警已加载记录.csv', ['ID', '级别', '测站', '内容', '触发值', '触发时间', '状态'], rows.map((row) => [row.id, levelMeta[row.level]?.label, stationName(row), row.message, valueText(row), formatBusinessTime(row.triggered_at), statusMeta[row.status]?.label]))}>导出已加载记录</Button>
    </Space>} />
    <QueryFailure label="全库历史统计查询" query={stats} />
    <div className="alarm-summary">{summary.map((item) => item.status ? <button type="button" key={item.label} className="alarm-summary-item" onClick={() => updateFilters({ status: item.status, tab: undefined, level: undefined, station_id: undefined, q: undefined, start: undefined, end: undefined })}><span>{item.label}</span><strong>{item.value ?? '—'}</strong></button> : <div key={item.label} className="alarm-summary-item"><span>{item.label}</span><strong>{item.value ?? '—'}</strong></div>)}</div>
    <div className="alarm-meta-strip">
      <details className="alarm-scope-note"><summary>全历史统计 · 确认率口径</summary><p>统计不受列表筛选与分页影响。确认率＝有人工确认记录的预警数 / 历史预警总数；确认后关闭仍计入，自动恢复不会计入确认。通知发送记录不代表送达或应答。</p></details>
      <div className="alarm-sync-status">
        <details className="alarm-sync-detail"><summary>每15秒同步 · 最近成功 {alarms.dataUpdatedAt ? formatBusinessTime(new Date(alarms.dataUpdatedAt).toISOString()) : '尚未成功'}</summary><p>列表：{alarms.dataUpdatedAt ? formatBusinessTime(new Date(alarms.dataUpdatedAt).toISOString()) : '尚未成功'}；统计：{stats.dataUpdatedAt ? formatBusinessTime(new Date(stats.dataUpdatedAt).toISOString()) : '尚未成功'}</p></details>
        <Button size="small" loading={alarms.isFetching || stats.isFetching} onClick={() => void refresh()}>立即刷新</Button>
      </div>
    </div>
    <QueryFailure label="独立高等级未处置预警查询" query={critical} />
    {critical.data && critical.data.length > 0 && <Alert type="warning" showIcon message={`当前水库存在Ⅰ/Ⅱ级未处置预警${critical.data.length >= 100 ? '（最近100条检测范围）' : ` ${critical.data.length} 条`}；声音提示独立于列表筛选。`} action={<Button size="small" onClick={() => updateFilters({ tab: undefined, status: 'open', level: '1,2', station_id: undefined, q: undefined, start: undefined, end: undefined })}>查看高等级未处置</Button>} />}
    {soundError && <Alert type="warning" message={soundError} showIcon />}
    {operationError && <Alert type="error" showIcon closable onClose={() => setOperationError(undefined)} message="预警操作未全部完成" description={operationError} />}
    <Tabs activeKey={tab} onChange={(value) => setParams((current) => patchSearch(current, { tab: value === 'alarms' ? undefined : value }), { replace: true })} items={[
      { key: 'alarms', label: '待处理 / 历史查询', children: <Card className="alarm-list-card" size="small">
        <div className="alarm-filter-bar alarm-primary-filters">
          <Select aria-label="预警状态" style={{ width: 220 }} value={filters.status} onChange={(value: AlarmFilter) => updateFilters({ status: value === 'unclosed' ? 'open,acked' : value })} options={Object.entries(alarmFilterLabels).map(([value, label]) => ({ value, label }))} />
          <Select aria-label="预警级别" allowClear placeholder="全部级别" style={{ width: 160 }} value={filters.level} options={[...([1, 2, 3, 4].map((value) => ({ value: String(value), label: levelMeta[value].label }))), { value: '1,2', label: 'Ⅰ / Ⅱ级' }]} onChange={(value?: string) => updateFilters({ level: value })} />
          <Select aria-label="测站筛选" allowClear showSearch optionFilterProp="label" placeholder="全部测站" style={{ width: 190 }} value={filters.stationId} options={stations.map((station) => ({ value: station.id, label: station.name }))} onChange={(value?: number) => updateFilters({ station_id: value ? String(value) : undefined })} />
          <Input aria-label="搜索内容或测站" style={{ width: 230 }} placeholder="内容 / 测站名称 / 编码" allowClear value={params.get('q') || ''} onChange={(event) => updateFilters({ q: event.target.value || undefined })} />
          <Button onClick={() => updateFilters({ status: undefined, level: undefined, station_id: undefined, q: undefined, start: undefined, end: undefined })}>重置为未闭环</Button>
        </div>
        <div className="alarm-filter-secondary">
          <details className="alarm-time-filter" open={Boolean(filters.start || filters.end) || undefined}><summary>按时间查询（北京时间）</summary><div className="alarm-filter-bar">
            <label>起始<Input type="datetime-local" aria-label="起始时间（北京时间）" value={businessDateInput(filters.start)} onChange={(event) => updateFilters({ start: event.target.value || undefined })} /></label>
            <label>结束<Input type="datetime-local" aria-label="结束时间（北京时间）" value={businessDateInput(filters.end)} onChange={(event) => updateFilters({ end: event.target.value || undefined })} /></label>
          </div></details>
          <Typography.Text type="secondary" className="alarm-list-scope">已加载 {rows.length} 条 · 按等级与确认状态排序</Typography.Text>
        </div>
        {invalidFilter && <Alert type="warning" showIcon message={invalidFilter} />}
        <QueryFailure label="预警列表查询" query={alarms} />
        {selectedKeys.length > 0 && <Space className="alarm-batch-bar" wrap><Typography.Text>已选 {selectedKeys.length} 条</Typography.Text>{canAck && <Button disabled={busyIds.length > 0} loading={busyIds.length > 1} onClick={() => batch('ack')}>批量确认知悉</Button>}{manageable && <Button danger disabled={busyIds.length > 0} onClick={() => batch('close')}>批量完成处置</Button>}</Space>}
        <div className="alarm-desktop-table"><Table<AlarmRecord> rowKey="id" loading={alarms.isLoading} pagination={false} dataSource={invalidFilter ? [] : rows} scroll={{ x: 900 }} onRow={(row) => ({ onClick: () => showDetail(row.id) })} rowClassName="clickable-row" rowSelection={canAck ? { selectedRowKeys: selectedKeys, onChange: (keys) => setSelection({ query, keys }) } : undefined} locale={{ emptyText: alarms.isError ? '请求失败，请重试' : '当前筛选下暂无预警' }} columns={[
          { title: '级别', dataIndex: 'level', width: 80, render: levelTag },
          { title: '测站 / 内容', render: (_: unknown, row) => <><strong>{stationName(row)}</strong><div>#{row.id} · {alarmDetail(row)}</div></> },
          { title: '触发值', width: 108, render: (_: unknown, row) => valueText(row) },
          { title: '触发时间', dataIndex: 'triggered_at', width: 160, render: formatBusinessTime },
          { title: '状态', dataIndex: 'status', render: (_: unknown, row) => statusTag(row.status, row) }, { title: '操作', width: 244, render: (_: unknown, row) => actions(row) },
        ]} /></div>
        <div className="alarm-mobile-list">{!invalidFilter && rows.map((row) => <Card className="alarm-mobile-card" size="small" key={row.id}>
          <Space wrap>{canAck && <Checkbox aria-label={`选择预警${row.id}`} checked={selectedKeys.includes(row.id)} onChange={(event) => setSelection({ query, keys: event.target.checked ? [...selectedKeys, row.id] : selectedKeys.filter((id) => id !== row.id) })} />}{levelTag(row.level)}{statusTag(row.status, row)}<span>#{row.id}</span></Space>
          {/* 卡片里站名排在文案下面，去掉前缀会先看不到站名，所以移动端保留原文。 */}
          <Typography.Paragraph strong>{row.message}</Typography.Paragraph><div>{stationName(row)} · 触发值 {valueText(row)}</div><div>{formatBusinessTime(row.triggered_at)}</div>{actions(row)}
        </Card>)}{alarms.isLoading && <Spin />}{!rows.length && !alarms.isLoading && <Empty description={alarms.isError ? '请求失败，请重试' : '当前筛选下暂无预警'} />}</div>
        {alarms.hasNextPage && !invalidFilter ? <Button loading={alarms.isFetchingNextPage} disabled={alarms.isFetching} onClick={() => void alarms.fetchNextPage()}>加载更早预警</Button> : rows.length > 0 && <Typography.Text type="secondary">已加载当前筛选的全部记录</Typography.Text>}
      </Card> },
      { key: 'notifications', label: '通知记录', children: <Card title="通知记录"><NotificationRecords siteId={siteId} manageable={manageable} showChannels /></Card> },
      { key: 'rules', label: '规则配置', children: <AlarmRules siteId={siteId} stations={stations} manageable={manageable} /> },
    ]} />
    <AlarmDetail siteId={siteId} id={selectedId} stations={stations} manageable={manageable} canAck={canAck} busyIds={busyIds} operationError={operationError} taskId={selectedId ? taskLinks[selectedId] : undefined} onClose={() => showDetail()} onAck={(id) => void mutate([id], 'ack')} onRequestClose={(id) => requestClose([id])} onInspection={(id) => void toInspection(id)} />
    <Modal title={`完成处置 · ${closeIds.length} 条预警`} open={closeIds.length > 0} confirmLoading={busyIds.length > 0} okText="确认完成处置" cancelButtonProps={{ disabled: busyIds.length > 0 }} onCancel={() => { if (!busyIds.length) setCloseIds([]); }} onOk={() => {
      const note = closeNote.trim();
      if (!note || note.length > 255) { setCloseError('请填写关闭说明（去除首尾空白后1–255字）'); return; }
      void mutate(closeIds, 'close', note);
    }}>
      <Typography.Paragraph>关闭表示处置完成，请填写实际处置说明。批量操作失败的记录会保留选择以便重试。</Typography.Paragraph>
      {closeError && <Alert type="error" showIcon message={closeError} />}
      <Input.TextArea aria-label="关闭说明" value={closeNote} disabled={busyIds.length > 0} onChange={(event) => setCloseNote(event.target.value)} maxLength={255} showCount rows={4} placeholder="必填：处置经过与关闭原因" />
    </Modal>
  </div>;
}

function AlarmDetail({ siteId, id, stations, manageable, canAck, busyIds, operationError, taskId, onClose, onAck, onRequestClose, onInspection }: {
  siteId: number | null; id?: number; stations: Station[]; manageable: boolean; canAck: boolean; busyIds: number[]; operationError?: string; taskId?: number;
  onClose: () => void; onAck: (id: number) => void; onRequestClose: (id: number) => void; onInspection: (id: number) => void;
}) {
  const detail = useQuery({
    queryKey: ['alarm-detail', siteId, id], enabled: Boolean(siteId && id), refetchInterval: POLL_INTERVAL,
    queryFn: async ({ signal }) => { const alarm = await api<AlarmRecord>(`/api/alarms/${id}`, { signal }); if (alarm.site_id !== siteId) throw new Error('该预警不属于当前水库，请切换水库后查看'); return alarm; },
  });
  const alarm = detail.data;
  const station = stations.find((item) => item.id === alarm?.station_id);
  const rule = useQuery({ queryKey: ['alarm-rules', siteId], queryFn: ({ signal }) => api<WorkbenchRule[]>(`/api/alarm-rules?site_id=${siteId}`, { signal }), enabled: Boolean(siteId && id), refetchInterval: POLL_INTERVAL });
  const matchedRule = rule.data?.find((item) => item.id === alarm?.rule_id);
  const current = useQuery({
    queryKey: ['alarm-current', siteId, alarm?.station_id, alarm?.metric],
    enabled: Boolean(alarm?.station_id && alarm.metric && id), refetchInterval: POLL_INTERVAL,
    queryFn: ({ signal }) => {
      const end = new Date(); const start = new Date(end.getTime() - 24 * 3600_000);
      const query = new URLSearchParams({ station_id: String(alarm!.station_id), metric: alarm!.metric, start: start.toISOString(), end: end.toISOString(), limit: '2000' });
      return api<TimeSeries>(`/api/dashboard/timeseries?${query}`, { signal });
    },
  });
  const latest = current.data?.points.reduce<{ ts: string; value: number } | undefined>((last, point) => !last || businessTimeMs(point.ts) > businessTimeMs(last.ts) ? point : last, undefined);
  const freshnessMinutes = (station?.expected_interval_minutes || 5) * 3;
  const stale = latest && Date.now() - businessTimeMs(latest.ts) > freshnessMinutes * 60_000;
  const unit = station?.unit || current.data?.unit || alarm?.unit || '';
  const monitoring = ['rainfall', 'water_level', 'water_level_up', 'water_level_down'].includes(alarm?.metric || '') ? 'rain' : 'safety';
  return <Drawer rootClassName="alarm-workbench" title={id ? `预警详情 #${id}` : '预警详情'} width="min(680px, 100vw)" open={Boolean(id)} onClose={onClose} footer={alarm && <div className="alarm-detail-footer">
    {alarm.status !== 'closed' && <>
      <Button><Link to={`/duty?callout_alarm=${alarm.id}`}>登记叫应</Link></Button>
      <Button><Link to={`/emergency?start_alarm=${alarm.id}`}>启动应急响应</Link></Button>
    </>}
    {taskId ? <Link to={`/inspection?task_id=${taskId}`}>查看巡检任务 #{taskId}</Link> : manageable && <Button loading={busyIds.includes(alarm.id)} disabled={busyIds.length > 0} onClick={() => onInspection(alarm.id)}>转巡检</Button>}
    {canAck && alarm.status === 'open' && <Button type="primary" loading={busyIds.includes(alarm.id)} disabled={busyIds.length > 0} onClick={() => onAck(alarm.id)}>确认知悉</Button>}
    {manageable && alarm.status !== 'closed' && <Button danger disabled={busyIds.length > 0} onClick={() => onRequestClose(alarm.id)}>完成处置</Button>}
  </div>}>
    <QueryFailure label="预警详情查询" query={detail} />
    {operationError && <Alert type="error" showIcon message="操作未完成" description={operationError} />}
    {detail.isLoading && <Spin />}
    {alarm && <>
      <Typography.Title level={5}>{alarm.message}</Typography.Title>
      <Descriptions column={1} size="small">
        <Descriptions.Item label="测站">{station?.name || alarm.station_name || `测站 #${alarm.station_id}`}</Descriptions.Item>
        <Descriptions.Item label="指标">{station?.metric_label || enumLabel(alarm.metric)}{unit ? `（${unit}）` : '（单位未提供）'}</Descriptions.Item>
        <Descriptions.Item label="级别 / 状态">{levelMeta[alarm.level]?.label} · {statusMeta[alarm.status]?.label}</Descriptions.Item>
        <Descriptions.Item label="触发测量值">{alarm.value} {unit}</Descriptions.Item>
        <Descriptions.Item label="触发时间">{formatBusinessTime(alarm.triggered_at)}</Descriptions.Item>
        <Descriptions.Item label="触发类型">{enumLabel(alarm.trigger_kind || 'threshold')}</Descriptions.Item>
        {alarm.baseline_value != null && <Descriptions.Item label="基准测量值">{alarm.baseline_value} {unit}</Descriptions.Item>}
        {alarm.trend_slope != null && <Descriptions.Item label="趋势斜率">{alarm.trend_slope} {unit}/小时</Descriptions.Item>}
        {alarm.projected_value != null && <Descriptions.Item label="外推值">{alarm.projected_value} {unit} · {formatBusinessTime(alarm.projected_at)}</Descriptions.Item>}
        <Descriptions.Item label="升级次数">{alarm.escalation_count || 0}</Descriptions.Item>
        <Descriptions.Item label="关联巡检">{taskId ? <Link to={`/inspection?task_id=${taskId}`}>任务 #{taskId}</Link> : '关联任务暂未查询，点击“转巡检”可查找或创建任务'}</Descriptions.Item>
      </Descriptions>
      {alarm.projected_value != null && <Alert type="warning" showIcon message="非专业洪水预报，不得作为调度依据" />}
      <Typography.Title level={5}>规则条件</Typography.Title>
      <QueryFailure label="规则条件查询" query={rule} />
      <Typography.Paragraph>{matchedRule ? `${matchedRule.name}：${describeRule(matchedRule, unit)}（当前规则配置，非触发时快照）` : rule.isLoading ? '正在查询规则…' : rule.isError ? '规则条件未能加载' : '关联规则不存在或未提供规则信息'}</Typography.Paragraph>
      <Typography.Title level={5}>当前测量（最近24小时查询）</Typography.Title>
      <QueryFailure label="当前测量查询" query={current} />
      {current.isLoading && <Spin />}
      {latest ? <>
        <Typography.Paragraph><strong>{latest.value} {unit}</strong> · {formatBusinessTime(latest.ts)}</Typography.Paragraph>
        {stale && <Alert type="warning" showIcon message={`测量已过期：距当前超过 ${freshnessMinutes} 分钟（${station?.expected_interval_minutes ? '测站预期间隔的3倍' : '默认15分钟'}），不能视为实时值`} />}
      </> : current.data && <Typography.Paragraph type="secondary">最近24小时无测量，无法判断当前状态。</Typography.Paragraph>}
      {alarm.station_id && <Link to={`/monitoring/${monitoring}?station_id=${alarm.station_id}&hours=24`}>查看测站24小时过程线</Link>}
      <Typography.Paragraph type="secondary">每15秒同步 · 详情最近成功同步：{detail.dataUpdatedAt ? formatBusinessTime(new Date(detail.dataUpdatedAt).toISOString()) : '尚未成功'} · 测量最近成功同步：{current.dataUpdatedAt ? formatBusinessTime(new Date(current.dataUpdatedAt).toISOString()) : '尚未成功'}</Typography.Paragraph>
      <Typography.Title level={5}>处置时间轴</Typography.Title>
      <Timeline items={[
        { color: 'red', children: <>触发预警<div>{formatBusinessTime(alarm.triggered_at)}</div></> },
        ...(alarm.escalation_count ? [{ color: 'purple', children: <>升级通知 #{alarm.escalation_count}<div>{formatBusinessTime(alarm.escalated_at)}</div></> }] : []),
        ...(alarm.acked_at ? [{ color: 'orange', children: <>已确认<div>{formatBusinessTime(alarm.acked_at)} · {alarm.acked_by || '未提供确认人'}</div></> }] : []),
        ...(alarm.closed_at ? [{ color: 'green', children: <>已关闭<div>{formatBusinessTime(alarm.closed_at)}{alarm.closed_by ? ` · ${alarm.closed_by}` : ''}</div><div>{alarm.close_note || '未提供关闭说明'}</div></> }] : []),
      ]} />
      <Typography.Title level={5}>关联通知记录</Typography.Title>
      <NotificationRecords key={`${siteId}-${id}`} siteId={siteId} alarmId={id} manageable={manageable} />
    </>}
  </Drawer>;
}

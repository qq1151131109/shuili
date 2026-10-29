import { Alert, Button, Card, Empty, Space, Spin, Table, Tag, Typography, message } from 'antd';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import type { NotificationChannels, NotificationLog } from '../../types/api';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import { errorText, nextCursor, POLL_INTERVAL, retryFeedback } from './helpers';

function channelLabel(value: unknown) {
  // 后端会写 sms:<provider> / voice:<provider>，展示时拆开，避免直接裸露 provider 代码
  const raw = String(value ?? '');
  const [base, provider] = raw.split(':');
  const label = enumLabel(base);
  return provider ? `${label}（${provider}）` : label;
}

export function QueryFailure({ label, query }: { label: string; query: { isError: boolean; error: unknown; data?: unknown; refetch: () => unknown } }) {
  return query.isError ? <Alert type="error" showIcon message={`${label}失败${query.data !== undefined ? '，保留上次成功缓存' : ''}`} description={errorText(query.error)} action={<Button size="small" onClick={() => void query.refetch()}>重试</Button>} /> : null;
}

type Log = NotificationLog & { alarm_id?: number | null; target?: string; response_code?: number | null };
export function NotificationRecords({ siteId, alarmId, manageable, showChannels = false }: { siteId: number | null; alarmId?: number; manageable: boolean; showChannels?: boolean }) {
  const client = useQueryClient();
  const [busyId, setBusyId] = useState<number | null>(null);
  const busyRef = useRef(false);
  const [retryError, setRetryError] = useState<string>();
  const logs = useInfiniteQuery({
    queryKey: ['notifications', siteId, alarmId ?? 'all'],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ site_id: String(siteId), limit: '20' });
      if (alarmId) params.set('alarm_id', String(alarmId));
      if (pageParam) params.set('before_id', String(pageParam));
      return api<Log[]>(`/api/notifications?${params}`, { signal });
    },
    getNextPageParam: (page, _pages, previous) => nextCursor(page, previous, 20),
    enabled: Boolean(siteId), refetchInterval: POLL_INTERVAL,
  });
  const channels = useQuery({
    queryKey: ['notification-channels', siteId],
    queryFn: ({ signal }) => api<NotificationChannels>(`/api/notifications/channels?site_id=${siteId}`, { signal }),
    enabled: Boolean(siteId) && showChannels, refetchInterval: POLL_INTERVAL,
  });
  const rows = [...new Map(logs.data?.pages.flat().map((row) => [row.id, row]) || []).values()];
  async function retry(id: number) {
    if (busyRef.current) return;
    busyRef.current = true; setBusyId(id); setRetryError(undefined);
    try {
      const result = await api<{ status: string; error?: string | null }>(`/api/notifications/${id}/retry`, { method: 'POST' });
      const feedback = retryFeedback(result);
      message[feedback.kind](feedback.text);
      if (feedback.kind !== 'success') setRetryError(feedback.text);
      await client.invalidateQueries({ queryKey: ['notifications', siteId] });
    } catch (error) { setRetryError(errorText(error)); }
    finally { busyRef.current = false; setBusyId(null); }
  }
  const status = (value: string) => <Tag color={value === 'sent' ? 'success' : value === 'failed' ? 'error' : 'default'}>{value === 'sent' ? '发送接口已接受' : value === 'skipped' ? '未发送' : enumLabel(value)}</Tag>;
  const retryButton = (row: Log) => manageable && row.status === 'failed' ? <Button size="small" loading={busyId === row.id} disabled={busyId !== null} onClick={() => void retry(row.id)}>重试发送</Button> : null;
  const alarmLink = (row: Log) => row.alarm_id ? <Link to={`/alarms?focus=${row.alarm_id}`}>预警 #{row.alarm_id}</Link> : '无关联预警';
  return <Space direction="vertical" size="middle" style={{ width: '100%' }}>
    {showChannels && <>
      <QueryFailure label="通知通道配置查询" query={channels} />
      {channels.isLoading && <Spin />}
      {channels.data && <Space wrap>{(['webhook', 'sms', 'voice'] as const).map((key) => {
        const channel = channels.data[key];
        return <Card size="small" key={key} title={{ webhook: 'Webhook', sms: '短信', voice: '语音电话' }[key]}>
          <Tag color={channel?.configured ? 'success' : 'default'}>{channel ? channel.configured ? '已配置' : '未配置' : '未提供配置状态'}</Tag>
          <Typography.Text type="secondary">{channel?.configured ? '配置可用性不代表送达' : channel && 'reason' in channel ? String(channel.reason || '未启用') : ''}</Typography.Text>
        </Card>;
      })}</Space>}
    </>}
    <Alert type="info" showIcon message="通知记录无接收回执；“发送接口已接受”不代表送达或接收人已应答。未发送与请求失败分别记录。" />
    <QueryFailure label="通知记录查询" query={logs} />
    {retryError && <Alert type="error" showIcon closable onClose={() => setRetryError(undefined)} message={retryError} />}
    <Typography.Text type="secondary">每15秒同步 · 最近成功同步：{logs.dataUpdatedAt ? formatBusinessTime(new Date(logs.dataUpdatedAt).toISOString()) : '尚未成功'} <Button size="small" loading={logs.isFetching} onClick={() => void logs.refetch()}>立即刷新</Button></Typography.Text>
    <div className="alarm-desktop-table"><Table<Log> rowKey="id" loading={logs.isLoading} pagination={false} dataSource={rows} scroll={{ x: 850 }} columns={[
      { title: '关联', render: (_: unknown, row) => <>{alarmLink(row)}<div>通知 #{row.id}</div></> },
      { title: '时间', dataIndex: 'created_at', render: formatBusinessTime },
      { title: '通道', dataIndex: 'channel', render: channelLabel },
      { title: '接收人 / 目标', dataIndex: 'target', render: (value) => value || '未提供' },
      { title: '发送结果', dataIndex: 'status', render: status },
      { title: '错误 / 响应码', render: (_: unknown, row) => <>{row.error || '—'}{row.response_code != null && `（${row.response_code}）`}</> },
      { title: '操作', render: (_: unknown, row) => retryButton(row) },
    ]} /></div>
    <div className="alarm-mobile-list">{rows.map((row) => <Card size="small" key={row.id} className="alarm-mobile-card">
      <Space wrap>{alarmLink(row)}<span>通知 #{row.id}</span>{status(row.status)}</Space>
      <div>{formatBusinessTime(row.created_at)} · {channelLabel(row.channel)}</div><div>接收人 / 目标：{row.target || '未提供'}</div><div>错误：{row.error || '—'} · 响应码：{row.response_code ?? '—'}</div>{retryButton(row)}
    </Card>)}{!rows.length && !logs.isLoading && <Empty description={logs.isError ? '通知记录未能加载' : '暂无通知记录'} />}</div>
    {logs.hasNextPage ? <Button loading={logs.isFetchingNextPage} disabled={logs.isFetching} onClick={() => void logs.fetchNextPage()}>加载更早通知</Button> : rows.length > 0 && <Typography.Text type="secondary">已加载全部通知记录</Typography.Text>}
  </Space>;
}

import { api, jsonBody } from '../../api/client';
import {
  dataUrlToBlob,
  readQueue,
  removeQueueItem,
  updateQueueItem,
  withQueueLock,
  type InspectionQueueItem,
  type InspectionScope,
} from './offline';

export interface InspectionSyncTransport {
  uploadPhoto(item: InspectionQueueItem, signal?: AbortSignal): Promise<string>;
  submitRecord(item: InspectionQueueItem, signal?: AbortSignal): Promise<unknown>;
}

export interface InspectionSyncOptions {
  signal?: AbortSignal;
  shouldContinue?: () => boolean;
  clientUuid?: string;
}

export interface InspectionSyncResult {
  synced: number;
  failed: number;
  stopped: boolean;
}

const defaultTransport: InspectionSyncTransport = {
  async uploadPhoto(item, signal) {
    const body = new FormData();
    body.append('file', dataUrlToBlob(item.photo_data!), 'offline.jpg');
    const uploaded = await api<{ url: string }>(`/api/inspection/tasks/${item.task_id}/photos`, { method: 'POST', body, signal });
    return uploaded.url;
  },
  submitRecord(item, signal) {
    return api(`/api/inspection/tasks/${item.task_id}/records`, {
      method: 'POST',
      signal,
      body: jsonBody({
        point_id: item.point_id,
        status: item.status,
        note: item.note,
        photo_url: item.photo_url,
        lon: item.lon,
        lat: item.lat,
        recorded_at: item.recorded_at,
        client_uuid: item.client_uuid,
        create_hazard: item.create_hazard,
      }),
    });
  },
};

/**
 * 调用方须在用户/站点切换或卸载时 abort，并让 shouldContinue 检查当前会话。
 * signal 贯穿传输；网络已受理但响应中断时保留原记录，靠 client_uuid 幂等重试。
 * Web Locks 不可用时仅当前页面互斥（见 queueLockMode）。
 */
export function syncQueue(
  scope: InspectionScope,
  transport: InspectionSyncTransport,
  options: InspectionSyncOptions = {},
): Promise<InspectionSyncResult> {
  const partition = { ...scope };
  return withQueueLock(async () => {
    const result: InspectionSyncResult = { synced: 0, failed: 0, stopped: false };
    const active = () => !options.signal?.aborted && (options.shouldContinue?.() ?? true);
    const stop = () => { result.stopped = true; return result; };
    if (!active()) return stop();
    // 只枚举本轮 ID；每次请求/修改前重新读，不回写初始快照。
    const ids = readQueue(partition)
      .filter((item) => !options.clientUuid || item.client_uuid === options.clientUuid)
      .map((item) => item.client_uuid);
    for (const id of ids) {
      if (!active()) return stop();
      let item = readQueue(partition).find((candidate) => candidate.client_uuid === id);
      if (!item) continue;
      try {
        if (!item.photo_url && item.photo_data) {
          const photoUrl = await transport.uploadPhoto({ ...item }, options.signal);
          if (!active()) return stop();
          if (typeof photoUrl !== 'string' || !photoUrl.trim()) throw new Error('照片上传未返回有效地址');
          // dataURL 保留到整条成功删除；配额/写入失败时不继续提交。
          if (!await updateQueueItem(id, { photo_url: photoUrl }, partition)) throw new Error('照片上传结果未能写入本地队列');
          if (!active()) return stop();
          item = readQueue(partition).find((candidate) => candidate.client_uuid === id);
          if (!item) continue;
        }
        if (!active()) return stop();
        await transport.submitRecord({ ...item }, options.signal);
        if (!active()) return stop();
        if (!await removeQueueItem(id, partition)) throw new Error('服务端已接收，本地队列清理失败；将按幂等 ID 重试');
        result.synced += 1;
      } catch (error) {
        if (!active() || (error instanceof Error && error.name === 'AbortError')) return stop();
        const latest = readQueue(partition).find((candidate) => candidate.client_uuid === id);
        if (latest) {
          const saved = await updateQueueItem(id, {
            attempts: (latest.attempts || 0) + 1,
            last_error: error instanceof Error ? error.message : String(error ?? '同步失败'),
          }, partition);
          if (!saved) throw new Error('同步失败且本地错误状态保存失败，记录与照片仍保留在队列');
        }
        result.failed += 1;
      }
    }
    return result;
  });
}

export function syncInspectionQueue({ scope, transport = defaultTransport, ...options }: InspectionSyncOptions & {
  scope: InspectionScope;
  transport?: InspectionSyncTransport;
}): Promise<InspectionSyncResult> {
  return syncQueue(scope, transport, options);
}

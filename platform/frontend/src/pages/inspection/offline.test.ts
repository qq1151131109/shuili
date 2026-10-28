import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INSPECTION_CACHE_KEY, INSPECTION_QUEUE_KEY, InspectionStorageError,
  appendQueue, claimQueueItem, deleteDraft, exportQueue, exportRawQueue, exportUnclaimedQueue,
  queueLockMode, readCache, readDraft, readQueue, readQueueSummary, readUnclaimedQueue,
  removeQueueItem, updateQueueItem, withQueueLock, writeCache, writeDraft, writeQueue,
  type InspectionDraft, type InspectionQueueItem,
} from './offline';
import { syncInspectionQueue, syncQueue, type InspectionSyncTransport } from './sync';

const scope = { userId: 7, siteId: 3 };
const other = { userId: 8, siteId: 3 };
const photo = 'data:image/jpeg;base64,YWJj';
const record = (id: string, patch: Partial<InspectionQueueItem> = {}): InspectionQueueItem => ({
  client_uuid: id, owner_id: 7, site_id: 3, task_id: 11, point_id: 2, point_name: '坝顶',
  status: 'normal', note: '', lon: 104, lat: 30, photo_url: '', create_hazard: false,
  recorded_at: '2026-10-28T00:00:00.000Z', ...patch,
});
const draft: InspectionDraft = {
  fields: { point_id: 2, status: 'abnormal', note: '渗漏', create_hazard: true },
  photo_data: photo, location: { lon: 104, lat: 30, accuracy: 4 }, step: 2, client_uuid: 'draft-id',
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function transport(): InspectionSyncTransport {
  return { uploadPhoto: vi.fn(async () => '/uploads/offline.jpg'), submitRecord: vi.fn(async () => ({})) };
}

let store: Map<string, string>;
let storage: { getItem: ReturnType<typeof vi.fn>; setItem: ReturnType<typeof vi.fn>; removeItem: ReturnType<typeof vi.fn> };
beforeEach(() => {
  store = new Map();
  storage = {
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { store.set(key, value); }),
    removeItem: vi.fn((key: string) => { store.delete(key); }),
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('navigator', { onLine: true });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('队列历史兼容与隔离', () => {
  it('旧payload字段、照片和未知字段保留，读取不回写且UUID稳定', async () => {
    const old = { taskId: 11, extra: '历史字段', payload: { point_id: 2, site_id: 3, note: '旧记录', photo_data: photo, lon: 104 } };
    store.set(INSPECTION_QUEUE_KEY, JSON.stringify([old]));
    expect(readQueue(scope)).toEqual([]);
    expect(readQueue()).toEqual([]);
    const first = readUnclaimedQueue()[0];
    expect(first).toMatchObject({ task_id: 11, point_id: 2, note: '旧记录', photo_data: photo, lon: 104 });
    expect(first.owner_id).toBeUndefined();
    expect(readUnclaimedQueue()[0].client_uuid).toBe(first.client_uuid);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(await claimQueueItem(first.client_uuid, scope)).toBe(true);
    expect(readQueue(scope)[0].client_uuid).toBe(first.client_uuid);
    expect(JSON.parse(store.get(INSPECTION_QUEUE_KEY)!)[0]).toMatchObject(old);
    expect(readUnclaimedQueue()).toEqual([]);
  });

  it('旧payload已有UUID及owner可识别，无归属记录不会被新用户自动领走', () => {
    store.set(INSPECTION_QUEUE_KEY, JSON.stringify([
      { taskId: 11, payload: { point_id: 2, site_id: 3, client_uuid: 'old-id', owner_id: 7, photo_data: photo } },
      { task_id: 11, point_id: 4, site_id: 3 },
    ]));
    expect(readQueue(scope).map((item) => item.client_uuid)).toEqual(['old-id']);
    expect(readQueue(other)).toEqual([]);
    expect(readUnclaimedQueue()).toHaveLength(1);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('认领仅允许同库或显式验证任务归库的未知库记录，不覆盖已有owner', async () => {
    store.set(INSPECTION_QUEUE_KEY, JSON.stringify([
      record('owned'), record('wrong-site', { owner_id: undefined, site_id: 5 }),
      record('unknown-site', { owner_id: undefined, site_id: 0 }),
    ]));
    expect(await claimQueueItem('owned', other)).toBe(false);
    expect(await claimQueueItem('wrong-site', scope)).toBe(false);
    expect(await claimQueueItem('unknown-site', scope)).toBe(false);
    expect(await claimQueueItem('unknown-site', scope, { verifiedTaskSiteId: 4 })).toBe(false);
    expect(await claimQueueItem('unknown-site', scope, { verifiedTaskSiteId: 3 })).toBe(true);
    expect(readQueue(scope).map((item) => item.client_uuid)).toEqual(['owned', 'unknown-site']);
  });

  it('按owner+site过滤，安全摘要只返回计数，导出包含本账号照片', async () => {
    store.set(INSPECTION_QUEUE_KEY, JSON.stringify([
      record('mine', { photo_data: photo }), record('other', { owner_id: 8 }),
      record('other-site', { site_id: 4 }), record('unclaimed', { owner_id: undefined, photo_data: photo }),
    ]));
    expect(readQueue(scope).map((item) => item.client_uuid)).toEqual(['mine']);
    expect(readQueueSummary(scope)).toEqual({ otherAccountCount: 1, unclaimedCount: 1 });
    expect(JSON.parse(exportQueue(scope))).toEqual([expect.objectContaining({ client_uuid: 'mine', photo_data: photo })]);
    expect(JSON.parse(exportUnclaimedQueue())[0].photo_data).toBe(photo);
    expect(await removeQueueItem('other', scope)).toBe(false);
    expect(await updateQueueItem('mine', { owner_id: 8 } as never, scope)).toBe(false);
    expect(await appendQueue(record('no-owner', { owner_id: undefined }))).toBe(false);
  });

  it.each(['{bad', '{}', 'null', '[null]', '[{}]', '[{"task_id":1,"point_id":2,"owner_id":"bad"}]', '[{"task_id":1,"point_id":2,"client_uuid":""}]'])(
    '坏队列%s显式报错，追加/旧快照不能覆盖原文', async (source) => {
      store.set(INSPECTION_QUEUE_KEY, source);
      expect(() => readQueue(scope)).toThrow(InspectionStorageError);
      expect(await appendQueue(record('new'))).toBe(false);
      expect(writeQueue([])).toBe(false);
      expect(exportRawQueue()).toBe(source);
      expect(storage.setItem).not.toHaveBeenCalled();
    },
  );

  it('混合合法非法记录不丢弃任何历史记录', async () => {
    const source = JSON.stringify([record('valid'), { corrupt: true }]);
    store.set(INSPECTION_QUEUE_KEY, source);
    expect(await removeQueueItem('valid', scope)).toBe(false);
    expect(store.get(INSPECTION_QUEUE_KEY)).toBe(source);
  });
});

describe('原子队列操作与锁', () => {
  it('并发追加读取最新队列，不丢失任何记录；拒绝重复ID', async () => {
    const results = await Promise.all(Array.from({ length: 50 }, (_, index) => appendQueue(record(`id-${index}`))));
    expect(results.every(Boolean)).toBe(true);
    expect(new Set(readQueue(scope).map((item) => item.client_uuid)).size).toBe(50);
    expect(await appendQueue(record('id-1', { note: '覆盖' }))).toBe(false);
    expect(readQueue(scope).find((item) => item.client_uuid === 'id-1')?.note).toBe('');
    expect(await updateQueueItem('id-1', { attempts: 1, last_error: '断网' }, scope)).toBe(true);
    expect(await removeQueueItem('id-2', scope)).toBe(true);
    expect(readQueue(scope)).toHaveLength(49);
  });

  it('新记录必须自带有效UUID/owner/site，重复历史ID不能被静默覆盖', async () => {
    expect(await appendQueue({ ...record('missing'), client_uuid: undefined } as unknown as InspectionQueueItem)).toBe(false);
    expect(await appendQueue(record('bad-owner', { owner_id: 0 }))).toBe(false);
    expect(await appendQueue(record('bad-site', { site_id: 0 }))).toBe(false);
    const source = JSON.stringify([record('duplicate'), record('duplicate')]);
    store.set(INSPECTION_QUEUE_KEY, source);
    expect(() => readQueue(scope)).toThrow(InspectionStorageError);
    expect(await appendQueue(record('new'))).toBe(false);
    expect(store.get(INSPECTION_QUEUE_KEY)).toBe(source);
  });

  it('存储配额和读取权限失败返回false，保留原有队列', async () => {
    await appendQueue(record('one'));
    const original = store.get(INSPECTION_QUEUE_KEY);
    storage.setItem.mockImplementation(() => { throw new Error('QuotaExceededError'); });
    expect(await appendQueue(record('two'))).toBe(false);
    expect(await removeQueueItem('one', scope)).toBe(false);
    expect(store.get(INSPECTION_QUEUE_KEY)).toBe(original);
    storage.getItem.mockImplementation(() => { throw new Error('SecurityError'); });
    expect(() => readQueue(scope)).toThrow(InspectionStorageError);
    expect(await appendQueue(record('three'))).toBe(false);
  });

  it('页面锁串行async callback且异常后释放，callback中可以追加', async () => {
    expect(queueLockMode()).toBe('page');
    const gate = deferred();
    const entered = deferred();
    const events: string[] = [];
    const first = withQueueLock(async () => {
      events.push('first'); entered.resolve(); await gate.promise;
      expect(await appendQueue(record('inside'))).toBe(true);
      throw new Error('callback failed');
    });
    const rejection = expect(first).rejects.toThrow('callback failed');
    await entered.promise;
    const second = withQueueLock(async () => { events.push('second'); return 42; });
    expect(events).toEqual(['first']);
    gate.resolve();
    await rejection;
    expect(await second).toBe(42);
    expect(events).toEqual(['first', 'second']);
  });

  it('Web Locks可用时使用统一跨标签锁名，且异常不静默降级', async () => {
    const request = vi.fn(async (_name: string, callback: () => Promise<unknown>) => callback());
    vi.stubGlobal('navigator', { locks: { request } });
    expect(queueLockMode()).toBe('cross-tab');
    expect(await withQueueLock(async () => 4)).toBe(4);
    await appendQueue(record('one'));
    expect(request.mock.calls.map(([name]) => name)).toEqual([
      `${INSPECTION_QUEUE_KEY}:sync`, `${INSPECTION_QUEUE_KEY}:storage`,
    ]);
    request.mockRejectedValue(new Error('lock denied'));
    const callback = vi.fn(async () => 9);
    await expect(withQueueLock(callback)).rejects.toThrow('lock denied');
    expect(callback).not.toHaveBeenCalled();
  });

  it('模拟两个独立标签模块共享Web Locks，跨标签并发追加不丢失', async () => {
    const tails = new Map<string, Promise<unknown>>();
    const request = vi.fn((name: string, callback: () => Promise<unknown>) => {
      const next = (tails.get(name) ?? Promise.resolve()).then(callback);
      tails.set(name, next.catch(() => {}));
      return next;
    });
    vi.stubGlobal('navigator', { locks: { request } });
    vi.resetModules();
    const tabA = await import('./offline');
    vi.resetModules();
    const tabB = await import('./offline');
    const results = await Promise.all(Array.from({ length: 30 }, (_, index) =>
      (index % 2 ? tabA : tabB).appendQueue(record(`tab-${index}`))));
    expect(results.every(Boolean)).toBe(true);
    expect(readQueue(scope)).toHaveLength(30);
  });
});

describe('缓存与草稿分区', () => {
  it('v1缓存保留且不自动展示，无scope不写；用户和水库独立', () => {
    const old = JSON.stringify({ tasks: [{ id: 99 }] });
    store.set(INSPECTION_CACHE_KEY, old);
    expect(readCache()).toBeNull(); expect(readCache(scope)).toBeNull();
    expect(writeCache({ points: [] })).toBe(false);
    expect(writeCache({ points: [], recordsByTask: { 11: [] } }, scope)).toBe(true);
    expect(writeCache({ routes: [], recordsByTask: { 12: [] } }, scope)).toBe(true);
    expect(readCache(scope)).toMatchObject({ points: [], routes: [], recordsByTask: { 11: [], 12: [] } });
    expect(readCache(other)).toBeNull();
    expect(readCache({ ...scope, siteId: 4 })).toBeNull();
    expect(store.get(INSPECTION_CACHE_KEY)).toBe(old);
  });

  it('各类资源及每个任务保留自己的成功时间，不被其他请求刷新', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-10-28T00:00:00Z'));
      expect(writeCache({ tasks: [], recordsByTask: { 11: [] } }, scope)).toBe(true);
      vi.setSystemTime(new Date('2026-10-28T01:00:00Z'));
      expect(writeCache({ points: [], recordsByTask: { 12: [] }, savedAtByKey: { tasks: '伪造' } }, scope)).toBe(true);
      expect(readCache(scope)).toMatchObject({
        savedAt: '2026-10-28T01:00:00.000Z',
        savedAtByKey: {
          tasks: '2026-10-28T00:00:00.000Z', 'recordsByTask:11': '2026-10-28T00:00:00.000Z',
          points: '2026-10-28T01:00:00.000Z', 'recordsByTask:12': '2026-10-28T01:00:00.000Z',
        },
      });
    } finally { vi.useRealTimers(); }
  });

  it('损坏分区缓存不静默覆盖', () => {
    store.set('ros_inspection_cache_v2:7:3', '{bad');
    expect(() => readCache(scope)).toThrow(InspectionStorageError);
    expect(writeCache({ points: [] }, scope)).toBe(false);
    expect(store.get('ros_inspection_cache_v2:7:3')).toBe('{bad');
  });

  it('草稿完整往返字段/照片/定位/step/UUID，任务/用户/水库隔离，删除只影响指定任务', () => {
    expect(writeDraft(scope, 11, draft)).toBe(true);
    expect(writeDraft({ ...draft, task_id: 12, client_uuid: 'second' }, scope)).toBe(true);
    expect(readDraft(scope, 11)).toMatchObject({ ...draft, task_id: 11 });
    expect(readDraft(other, 11)).toBeNull();
    expect(readDraft({ ...scope, siteId: 4 }, 11)).toBeNull();
    expect(deleteDraft(scope, 11)).toBe(true);
    expect(readDraft(scope, 11)).toBeNull();
    expect(readDraft(scope, 12)?.client_uuid).toBe('second');
  });

  it('草稿/缓存写入或删除失败返回false，损坏草稿保留', () => {
    store.set('ros_inspection_draft_v2:7:3:11', '{bad');
    expect(() => readDraft(scope, 11)).toThrow(InspectionStorageError);
    expect(writeDraft(scope, 11, draft)).toBe(false);
    expect(store.get('ros_inspection_draft_v2:7:3:11')).toBe('{bad');
    expect(writeDraft(scope, 12, { ...draft, client_uuid: '' })).toBe(false);
    storage.setItem.mockImplementation(() => { throw new Error('quota'); });
    storage.removeItem.mockImplementation(() => { throw new Error('denied'); });
    expect(writeDraft(scope, 12, draft)).toBe(false);
    expect(writeCache({ points: [] }, scope)).toBe(false);
    expect(deleteDraft(scope, 12)).toBe(false);
  });
});

describe('队列同步回归', () => {
  it('仅同步匹配owner+site，成功按ID删除，上传等待中追加不会丢失', async () => {
    await appendQueue(record('mine', { photo_data: photo }));
    await appendQueue(record('other', { owner_id: 8 }));
    await appendQueue(record('site4', { site_id: 4 }));
    const gate = deferred(); const entered = deferred();
    const tx = transport();
    tx.uploadPhoto = vi.fn(async () => { entered.resolve(); await gate.promise; return '/uploads/a.jpg'; });
    const run = syncQueue(scope, tx);
    await entered.promise;
    expect(await appendQueue(record('added-during-upload'))).toBe(true);
    gate.resolve();
    expect(await run).toEqual({ synced: 1, failed: 0, stopped: false });
    expect(tx.submitRecord).toHaveBeenCalledWith(expect.objectContaining({ client_uuid: 'mine', photo_url: '/uploads/a.jpg' }), undefined);
    expect(readQueue(scope).map((item) => item.client_uuid)).toEqual(['added-during-upload']);
    expect(readQueue(other)).toHaveLength(1);
    expect(readQueue({ ...scope, siteId: 4 })).toHaveLength(1);
  });

  it('照片上传成功、提交失败保留照片与URL及错误，重试不重传', async () => {
    await appendQueue(record('photo', { photo_data: photo }));
    const tx = transport();
    tx.submitRecord = vi.fn().mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValue({});
    expect(await syncQueue(scope, tx)).toEqual({ synced: 0, failed: 1, stopped: false });
    expect(readQueue(scope)[0]).toMatchObject({ photo_data: photo, photo_url: '/uploads/offline.jpg', attempts: 1, last_error: 'Failed to fetch' });
    expect(await syncQueue(scope, tx)).toEqual({ synced: 1, failed: 0, stopped: false });
    expect(tx.uploadPhoto).toHaveBeenCalledTimes(1);
    expect(readQueue(scope)).toEqual([]);
  });

  it('上传失败保留dataURL并累计attempts，失败记录不阻塞其他记录', async () => {
    await appendQueue(record('photo', { photo_data: photo, attempts: 2 }));
    await appendQueue(record('good'));
    const tx = transport();
    tx.uploadPhoto = vi.fn(async () => { throw new Error('上传失败'); });
    expect(await syncQueue(scope, tx)).toEqual({ synced: 1, failed: 1, stopped: false });
    expect(readQueue(scope)[0]).toMatchObject({ client_uuid: 'photo', photo_data: photo, attempts: 3, last_error: '上传失败' });
    expect(tx.submitRecord).toHaveBeenCalledTimes(1);
  });

  it('上传URL持久化失败时停止提交，存储恢复后仍保留原照片与UUID', async () => {
    await appendQueue(record('photo', { photo_data: photo }));
    const original = store.get(INSPECTION_QUEUE_KEY);
    const tx = transport();
    tx.uploadPhoto = vi.fn(async () => {
      storage.setItem.mockImplementation(() => { throw new Error('quota'); });
      return '/uploads/a.jpg';
    });
    await expect(syncQueue(scope, tx)).rejects.toThrow('本地错误状态保存失败');
    expect(tx.submitRecord).not.toHaveBeenCalled();
    expect(store.get(INSPECTION_QUEUE_KEY)).toBe(original);
    expect(readQueue(scope)[0]).toMatchObject({ client_uuid: 'photo', photo_data: photo });
  });

  it('双同步调用互斥不会重复提交，单条重试只处理指定ID', async () => {
    await appendQueue(record('one')); await appendQueue(record('two'));
    const tx = transport();
    const options = { scope, transport: tx, clientUuid: 'one' };
    const results = await Promise.all([syncInspectionQueue(options), syncInspectionQueue(options)]);
    expect(results.map((result) => result.synced)).toEqual([1, 0]);
    expect(tx.submitRecord).toHaveBeenCalledTimes(1);
    expect(readQueue(scope)[0].client_uuid).toBe('two');
  });

  it('等待锁期间abort后不发起请求', async () => {
    await appendQueue(record('one'));
    const gate = deferred(); const entered = deferred();
    const held = withQueueLock(async () => { entered.resolve(); await gate.promise; });
    await entered.promise;
    const controller = new AbortController(); const tx = transport();
    const run = syncQueue(scope, tx, { signal: controller.signal });
    controller.abort(); gate.resolve(); await held;
    expect(await run).toEqual({ synced: 0, failed: 0, stopped: true });
    expect(tx.submitRecord).not.toHaveBeenCalled();
    expect(readQueue(scope)).toHaveLength(1);
  });

  it.each(['abort', 'session'] as const)('上传中%s后不POST记录，保留dataURL', async (mode) => {
    await appendQueue(record('photo', { photo_data: photo }));
    const controller = new AbortController(); let sameSession = true;
    const tx = transport();
    tx.uploadPhoto = vi.fn(async (_item, signal) => {
      expect(signal).toBe(controller.signal);
      if (mode === 'abort') controller.abort(); else sameSession = false;
      return '/uploads/a.jpg';
    });
    expect(await syncQueue(scope, tx, { signal: controller.signal, shouldContinue: () => sameSession }))
      .toEqual({ synced: 0, failed: 0, stopped: true });
    expect(tx.submitRecord).not.toHaveBeenCalled();
    expect(readQueue(scope)[0].photo_data).toBe(photo);
  });

  it('提交中abort保留幂等UUID及照片，后续记录不再请求', async () => {
    await appendQueue(record('one', { photo_data: photo, photo_url: '/uploads/a.jpg' }));
    await appendQueue(record('two'));
    const controller = new AbortController(); const tx = transport();
    tx.submitRecord = vi.fn(async (_item, signal) => { expect(signal).toBe(controller.signal); controller.abort(); });
    expect((await syncQueue(scope, tx, { signal: controller.signal })).stopped).toBe(true);
    expect(tx.submitRecord).toHaveBeenCalledTimes(1);
    expect(readQueue(scope)).toHaveLength(2);
    expect(readQueue(scope)[0]).toMatchObject({ client_uuid: 'one', photo_data: photo });
  });

  it('默认transport贯穿signal并仅发送记录字段，响应成功后清理', async () => {
    await appendQueue(record('one', { photo_data: photo }));
    const controller = new AbortController();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ url: '/uploads/a.jpg' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 1 }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await syncInspectionQueue({ scope, signal: controller.signal })).toEqual({ synced: 1, failed: 0, stopped: false });
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(['/api/inspection/tasks/11/photos', '/api/inspection/tasks/11/records']);
    for (const [, init] of fetchMock.mock.calls) expect(init.signal).toBe(controller.signal);
    const payload = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(payload).toMatchObject({ client_uuid: 'one', photo_url: '/uploads/a.jpg' });
    expect(payload).not.toHaveProperty('owner_id'); expect(payload).not.toHaveProperty('photo_data');
  });
});

import type {
  Hazard,
  InspectionPoint,
  InspectionRecord,
  InspectionRoute,
  InspectionTask,
} from '../../types/api';
import { bytesToJpegDataUrl, dataUrlToBytes, extractExifSegment, injectExifSegment } from './exif';

export const INSPECTION_QUEUE_KEY = 'ros_inspection_queue_v1';
export const INSPECTION_CACHE_KEY = 'ros_inspection_cache_v1';

export interface InspectionQueueItem {
  owner_id?: number;
  client_uuid: string;
  site_id: number;
  task_id: number;
  point_id: number;
  point_name: string;
  status: 'normal' | 'abnormal';
  note: string;
  lon: number | null;
  lat: number | null;
  photo_url: string;
  photo_data?: string;
  create_hazard: boolean;
  recorded_at: string;
  attempts?: number;
  last_error?: string;
}

export interface InspectionCache {
  tasks?: InspectionTask[];
  routes?: InspectionRoute[];
  points?: InspectionPoint[];
  hazards?: Hazard[];
  recordsByTask?: Record<string, InspectionRecord[]>;
  savedAt?: string;
  savedAtByKey?: Record<string, string>;
}

export interface GeoPoint {
  lon: number;
  lat: number;
  accuracy?: number;
}

export function uuid(): string {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `q-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function isNetworkError(error: unknown): boolean {
  if (!navigator.onLine) return true;
  const text = error instanceof Error ? error.message : String(error ?? '');
  return /Failed to fetch|NetworkError|Load failed|fetch failed|网络/i.test(text);
}

function asPositiveInt(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function asNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export interface InspectionScope {
  userId: number;
  siteId: number;
}

export interface InspectionDraft {
  fields: Record<string, unknown>;
  photo_data?: string;
  photo_url?: string;
  location?: GeoPoint | null;
  step: number;
  client_uuid: string;
  task_id?: number;
  savedAt?: string;
}

export type InspectionQueuePatch = Partial<Omit<InspectionQueueItem, 'client_uuid' | 'owner_id' | 'site_id'>>;

export class InspectionStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InspectionStorageError';
  }
}

type RawQueueItem = Record<string, unknown>;
const isObject = (value: unknown): value is RawQueueItem => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const validId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const validScope = (scope?: InspectionScope): scope is InspectionScope => Boolean(scope && validId(scope.userId) && validId(scope.siteId));

// 两把锁：同步锁覆盖网络等待，存储锁只覆盖读改写，上传期间仍能追加记录。
const lockTails = new Map<string, Promise<void>>();
const syncLock = `${INSPECTION_QUEUE_KEY}:sync`;
const storageLock = `${INSPECTION_QUEUE_KEY}:storage`;

export function queueLockMode(): 'cross-tab' | 'page' {
  return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function' ? 'cross-tab' : 'page';
}

async function locked<T>(name: string, callback: () => Promise<T>): Promise<T> {
  const previous = lockTails.get(name) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  lockTails.set(name, current);
  await previous;
  try {
    if (queueLockMode() === 'cross-tab') return await navigator.locks.request(name, callback);
    // 无 Web Locks 时只保护本模块所在页面；不能声称能防止多标签同时写入。
    return await callback();
  } finally {
    release();
    if (lockTails.get(name) === current) lockTails.delete(name);
  }
}

/** 同步互斥，不可在 callback 内再次调用 withQueueLock（非重入锁）。 */
export function withQueueLock<T>(callback: () => Promise<T>): Promise<T> {
  return locked(syncLock, callback);
}

// 读取历史记录时确定性派生 UUID，不做读后写；真正修改时才持久化 UUID。
// 这样只读、配额不足或多标签同时首次读取均不会产生不同的幂等 ID。
function legacyUuid(raw: RawQueueItem): string {
  const text = JSON.stringify(raw);
  const words = [2166136261, 2246822507, 3266489909, 668265263].map((seed) => {
    let hash = seed;
    for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
    return (hash >>> 0).toString(16).padStart(8, '0');
  });
  return `legacy-${words.join('')}`;
}

function normalizeQueueItem(raw: RawQueueItem): InspectionQueueItem {
  const payload = isObject(raw.payload) ? raw.payload : {};
  const taskId = asPositiveInt(raw.task_id ?? raw.taskId ?? payload.task_id);
  const pointId = asPositiveInt(raw.point_id ?? payload.point_id);
  const siteValue = raw.site_id ?? payload.site_id;
  const ownerValue = raw.owner_id ?? payload.owner_id;
  const id = raw.client_uuid ?? payload.client_uuid;
  if (taskId === null || pointId === null ||
      (siteValue !== undefined && siteValue !== 0 && siteValue !== '0' && asPositiveInt(siteValue) === null) ||
      (ownerValue !== undefined && asPositiveInt(ownerValue) === null) ||
      (id !== undefined && (typeof id !== 'string' || !id.trim()))) {
    throw new InspectionStorageError('离线队列含无效记录，原始数据已保留，请导出后处理');
  }
  const status = raw.status ?? payload.status ?? 'normal';
  if (status !== 'normal' && status !== 'abnormal') throw new InspectionStorageError('离线队列状态无效，原始数据已保留');
  return {
    client_uuid: typeof id === 'string' ? id : legacyUuid(raw),
    ...(ownerValue === undefined ? {} : { owner_id: asPositiveInt(ownerValue)! }),
    site_id: asPositiveInt(siteValue) ?? 0,
    task_id: taskId,
    point_id: pointId,
    point_name: String(raw.point_name ?? payload.point_name ?? ''),
    status,
    note: String(raw.note ?? payload.note ?? ''),
    lon: asNumberOrNull(raw.lon ?? payload.lon),
    lat: asNumberOrNull(raw.lat ?? payload.lat),
    photo_url: String(raw.photo_url ?? payload.photo_url ?? ''),
    photo_data: typeof (raw.photo_data ?? payload.photo_data) === 'string' ? String(raw.photo_data ?? payload.photo_data) : undefined,
    create_hazard: raw.create_hazard === true || payload.create_hazard === true,
    recorded_at: String(raw.recorded_at ?? payload.recorded_at ?? ''),
    attempts: Number(raw.attempts ?? payload.attempts ?? 0) || 0,
    last_error: typeof (raw.last_error ?? payload.last_error) === 'string' ? String(raw.last_error ?? payload.last_error) : undefined,
  };
}

function loadQueue(): { raw: RawQueueItem[]; items: InspectionQueueItem[] } {
  try {
    const source = localStorage.getItem(INSPECTION_QUEUE_KEY);
    const parsed: unknown = source === null ? [] : JSON.parse(source);
    if (!Array.isArray(parsed) || parsed.some((item) => !isObject(item))) throw new Error('invalid queue');
    const raw = parsed as RawQueueItem[];
    const items = raw.map(normalizeQueueItem);
    if (new Set(items.map((item) => item.client_uuid)).size !== items.length) throw new Error('duplicate client_uuid');
    return { raw, items };
  } catch (error) {
    if (error instanceof InspectionStorageError) throw error;
    throw new InspectionStorageError('无法读取离线队列，原始数据已保留，请导出后处理');
  }
}

const matches = (item: InspectionQueueItem, scope: InspectionScope) => item.owner_id === scope.userId && item.site_id === scope.siteId;

/** 无 scope 不展示记录；未认领记录只能通过 readUnclaimedQueue 显式处理。 */
export function readQueue(scope?: InspectionScope): InspectionQueueItem[] {
  const { items } = loadQueue();
  return validScope(scope) ? items.filter((item) => matches(item, scope)) : [];
}

export function readUnclaimedQueue(): InspectionQueueItem[] {
  return loadQueue().items.filter((item) => item.owner_id === undefined);
}

export function readQueueSummary(scope: InspectionScope): { otherAccountCount: number; unclaimedCount: number } {
  if (!validScope(scope)) throw new InspectionStorageError('用户或水库范围无效');
  const { items } = loadQueue();
  return {
    otherAccountCount: items.filter((item) => item.owner_id !== undefined && item.owner_id !== scope.userId).length,
    unclaimedCount: items.filter((item) => item.owner_id === undefined).length,
  };
}

export function exportQueue(scope: InspectionScope): string {
  return JSON.stringify(readQueue(scope), null, 2);
}

export function exportUnclaimedQueue(): string {
  return JSON.stringify(readUnclaimedQueue(), null, 2);
}

/** 用于损坏数据人工恢复；返回原文，包含所有账号数据，不应作为普通账号导出入口。 */
export function exportRawQueue(): string | null {
  return localStorage.getItem(INSPECTION_QUEUE_KEY);
}

async function mutateQueue(change: (raw: RawQueueItem[], items: InspectionQueueItem[]) => boolean): Promise<boolean> {
  try {
    return await locked(storageLock, async () => {
      const { raw, items } = loadQueue();
      if (!change(raw, items)) return false;
      // 原封保留其他历史字段/旧 payload；仅补齐持久化幂等 ID。
      const next = raw.map((item) => ({ ...item, client_uuid: normalizeQueueItem(item).client_uuid }));
      localStorage.setItem(INSPECTION_QUEUE_KEY, JSON.stringify(next));
      return true;
    });
  } catch (error) {
    console.warn('离线队列修改失败，原始数据已保留', error);
    return false;
  }
}

export function appendQueueItem(item: InspectionQueueItem): Promise<boolean> {
  // 入队时捕获调用方数据，避免等待锁时被外部修改。
  let snapshot: InspectionQueueItem;
  try { snapshot = JSON.parse(JSON.stringify(item)) as InspectionQueueItem; } catch { return Promise.resolve(false); }
  return mutateQueue((raw, items) => {
    const normalized = normalizeQueueItem(snapshot as unknown as RawQueueItem);
    if (typeof snapshot.client_uuid !== 'string' || !snapshot.client_uuid.trim() ||
        !validId(snapshot.owner_id) || !validId(snapshot.site_id) ||
        !normalized.recorded_at || items.some((current) => current.client_uuid === normalized.client_uuid)) return false;
    raw.push(snapshot as unknown as RawQueueItem);
    return true;
  });
}

export const appendQueue = appendQueueItem;

export function updateQueueItem(clientUuid: string, patch: InspectionQueuePatch, scope: InspectionScope): Promise<boolean> {
  const snapshot = { ...patch };
  return mutateQueue((raw, items) => {
    if (!validScope(scope)) return false;
    const index = items.findIndex((item) => item.client_uuid === clientUuid && matches(item, scope));
    if (index < 0 || ['client_uuid', 'owner_id', 'site_id'].some((key) => key in snapshot)) return false;
    raw[index] = { ...raw[index], ...snapshot, client_uuid: clientUuid };
    normalizeQueueItem(raw[index]);
    return true;
  });
}

export function removeQueueItem(clientUuid: string, scope: InspectionScope): Promise<boolean> {
  return mutateQueue((raw, items) => {
    if (!validScope(scope)) return false;
    const index = items.findIndex((item) => item.client_uuid === clientUuid && matches(item, scope));
    if (index < 0) return false;
    raw.splice(index, 1);
    return true;
  });
}

export function claimQueueItem(clientUuid: string, scope: InspectionScope, options?: { verifiedTaskSiteId?: number }): Promise<boolean> {
  return mutateQueue((raw, items) => {
    if (!validScope(scope)) return false;
    const index = items.findIndex((item) => item.client_uuid === clientUuid && item.owner_id === undefined);
    if (index < 0) return false;
    const item = items[index];
    if (item.site_id !== scope.siteId && !(item.site_id === 0 && options?.verifiedTaskSiteId === scope.siteId)) return false;
    raw[index] = { ...raw[index], client_uuid: clientUuid, owner_id: scope.userId, site_id: scope.siteId };
    return true;
  });
}

/** @deprecated 整队列快照不能安全表达删除/更新。请使用按 client_uuid 的异步原子 API。 */
export function writeQueue(items: InspectionQueueItem[]): boolean {
  void items;
  console.warn('writeQueue 已停用，请使用 appendQueueItem/updateQueueItem/removeQueueItem');
  return false;
}

function partitionKey(kind: 'cache' | 'draft', scope: InspectionScope, taskId?: number): string {
  if (!validScope(scope) || (taskId !== undefined && !validId(taskId))) throw new InspectionStorageError('用户、水库或任务范围无效');
  return `ros_inspection_${kind}_v2:${scope.userId}:${scope.siteId}${taskId === undefined ? '' : `:${taskId}`}`;
}

function readObject(key: string): RawQueueItem | null {
  try {
    const source = localStorage.getItem(key);
    if (source === null) return null;
    const parsed: unknown = JSON.parse(source);
    if (!isObject(parsed)) throw new Error('invalid object');
    return parsed;
  } catch {
    throw new InspectionStorageError('离线存储格式损坏或不可访问，原始数据已保留');
  }
}

export function readCache(scope?: InspectionScope): InspectionCache | null {
  if (!validScope(scope)) return null;
  const parsed = readObject(partitionKey('cache', scope));
  if (parsed && (['tasks', 'routes', 'points', 'hazards'].some((key) => parsed[key] !== undefined && !Array.isArray(parsed[key])) ||
      (parsed.recordsByTask !== undefined && (!isObject(parsed.recordsByTask) || Object.values(parsed.recordsByTask).some((value) => !Array.isArray(value)))))) {
    throw new InspectionStorageError('离线缓存格式损坏，原始数据已保留');
  }
  return parsed as InspectionCache | null;
}

export function writeCache(patch: InspectionCache, scope?: InspectionScope): boolean {
  if (!validScope(scope)) return false;
  try {
    const current = readCache(scope) || {};
    const savedAt = new Date().toISOString();
    const savedAtByKey = { ...current.savedAtByKey };
    for (const key of ['tasks', 'routes', 'points', 'hazards'] as const) {
      if (patch[key] !== undefined) savedAtByKey[key] = savedAt;
    }
    for (const taskId of Object.keys(patch.recordsByTask || {})) savedAtByKey[`recordsByTask:${taskId}`] = savedAt;
    const next: InspectionCache = {
      ...current,
      ...patch,
      recordsByTask: { ...(current.recordsByTask || {}), ...(patch.recordsByTask || {}) },
      savedAt,
      savedAtByKey,
    };
    localStorage.setItem(partitionKey('cache', scope), JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

function validDraft(value: RawQueueItem): boolean {
  return isObject(value.fields) && typeof value.client_uuid === 'string' && Boolean(value.client_uuid.trim()) &&
    Number.isInteger(value.step) && Number(value.step) >= 0 &&
    (value.photo_data === undefined || typeof value.photo_data === 'string') &&
    (value.photo_url === undefined || typeof value.photo_url === 'string') &&
    (value.location === undefined || value.location === null ||
      (isObject(value.location) && typeof value.location.lon === 'number' && Number.isFinite(value.location.lon) &&
       typeof value.location.lat === 'number' && Number.isFinite(value.location.lat)));
}

export function readDraft(scope: InspectionScope, taskId: number): InspectionDraft | null {
  const parsed = readObject(partitionKey('draft', scope, taskId));
  if (parsed && !validDraft(parsed)) throw new InspectionStorageError('离线草稿格式损坏，原始数据已保留');
  return parsed as unknown as InspectionDraft | null;
}

export function writeDraft(scope: InspectionScope, taskId: number, draft: InspectionDraft): boolean;
export function writeDraft(draft: InspectionDraft & { task_id: number }, scope: InspectionScope): boolean;
export function writeDraft(first: InspectionScope | (InspectionDraft & { task_id: number }), second: number | InspectionScope, third?: InspectionDraft): boolean {
  const scope = typeof second === 'number' ? first as InspectionScope : second;
  const taskId = typeof second === 'number' ? second : (first as InspectionDraft).task_id!;
  const draft = typeof second === 'number' ? third! : first as InspectionDraft;
  try {
    if (!draft || !validDraft(draft as unknown as RawQueueItem)) return false;
    readDraft(scope, taskId); // 不静默覆盖已有损坏草稿。
    localStorage.setItem(partitionKey('draft', scope, taskId), JSON.stringify({ ...draft, task_id: taskId, savedAt: new Date().toISOString() }));
    return true;
  } catch { return false; }
}

export function removeDraft(scope: InspectionScope, taskId: number): boolean {
  try {
    localStorage.removeItem(partitionKey('draft', scope, taskId));
    return true;
  } catch { return false; }
}

export const deleteDraft = removeDraft;

export function readFileAsDataUrl(file: File): Promise<string> {
  const raw = () => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取照片失败'));
    reader.readAsDataURL(file);
  });
  if (!file.type.startsWith('image/') || file.size <= 800 * 1024) return raw();
  // 压缩是为了把离线队列塞进 localStorage，但 canvas 会丢掉 EXIF，而拍摄时间
  // 和 GPS 正是防作弊判断的依据，所以压缩后要把原始 APP1 段搬回去。
  const originalBytes = new Promise<Uint8Array>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const buffer = reader.result;
      resolve(buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : new Uint8Array(0));
    };
    reader.onerror = () => resolve(new Uint8Array(0));
    reader.readAsArrayBuffer(file);
  });
  return new Promise<string>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      void (async () => {
        try {
          const maxSide = 1600;
          const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(image.width * scale));
          canvas.height = Math.max(1, Math.round(image.height * scale));
          const context = canvas.getContext('2d');
          if (!context) throw new Error('无法压缩照片');
          context.fillStyle = '#fff';
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          const compressed = canvas.toDataURL('image/jpeg', 0.8);
          const exif = extractExifSegment(await originalBytes);
          if (!exif) {
            resolve(compressed);
            return;
          }
          const merged = injectExifSegment(dataUrlToBytes(compressed), exif);
          resolve(merged.length > 2 ? bytesToJpegDataUrl(merged) : compressed);
        } catch (error) {
          reject(error);
        } finally {
          URL.revokeObjectURL(url);
        }
      })();
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('读取照片失败'));
    };
    image.src = url;
  });
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const [meta, data] = dataUrl.split(',');
  const mime = (meta.match(/data:([^;]+)/) || [])[1] || 'image/jpeg';
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}

export function getCurrentLocation(): Promise<GeoPoint | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => resolve(null), 2600);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        clearTimeout(timer);
        resolve({
          lon: position.coords.longitude,
          lat: position.coords.latitude,
          accuracy: position.coords.accuracy,
        });
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: 2500, maximumAge: 60000 },
    );
  });
}

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const value =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(value)));
}

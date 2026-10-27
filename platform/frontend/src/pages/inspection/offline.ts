import type {
  Hazard,
  InspectionPoint,
  InspectionRecord,
  InspectionRoute,
  InspectionTask,
} from '../../types/api';

export const INSPECTION_QUEUE_KEY = 'ros_inspection_queue_v1';
export const INSPECTION_CACHE_KEY = 'ros_inspection_cache_v1';

export interface InspectionQueueItem {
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

type RawQueueItem = Record<string, unknown>;

function normalizeQueueItem(raw: RawQueueItem): InspectionQueueItem | null {
  const payload = (raw.payload && typeof raw.payload === 'object' ? raw.payload : {}) as RawQueueItem;
  const taskId = asPositiveInt(raw.task_id ?? raw.taskId);
  const pointId = asPositiveInt(raw.point_id ?? payload.point_id);
  if (taskId === null || pointId === null) return null;
  const status = String(raw.status ?? payload.status ?? 'normal');
  return {
    client_uuid: String(raw.client_uuid ?? payload.client_uuid ?? uuid()),
    site_id: asPositiveInt(raw.site_id ?? payload.site_id) ?? 0,
    task_id: taskId,
    point_id: pointId,
    point_name: String(raw.point_name ?? payload.point_name ?? ''),
    status: status === 'abnormal' ? 'abnormal' : 'normal',
    note: String(raw.note ?? payload.note ?? ''),
    lon: asNumberOrNull(raw.lon ?? payload.lon),
    lat: asNumberOrNull(raw.lat ?? payload.lat),
    photo_url: String(raw.photo_url ?? payload.photo_url ?? ''),
    photo_data: typeof raw.photo_data === 'string' ? raw.photo_data : undefined,
    create_hazard: raw.create_hazard === true || payload.create_hazard === true,
    recorded_at: String(raw.recorded_at ?? payload.recorded_at ?? new Date().toISOString()),
    attempts: Number(raw.attempts ?? 0) || 0,
    last_error: typeof raw.last_error === 'string' ? raw.last_error : undefined,
  };
}

export function readQueue(): InspectionQueueItem[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(INSPECTION_QUEUE_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    const normalized = parsed
      .filter((item): item is RawQueueItem => Boolean(item) && typeof item === 'object')
      .map(normalizeQueueItem)
      .filter((item): item is InspectionQueueItem => item !== null);
    // 兼容旧 SPA 与早期 React 队列格式，顺便补齐 client_uuid，避免重试时重复入库。
    writeQueue(normalized);
    return normalized;
  } catch {
    return [];
  }
}

export function writeQueue(items: InspectionQueueItem[]): boolean {
  try {
    localStorage.setItem(INSPECTION_QUEUE_KEY, JSON.stringify(items));
    return true;
  } catch (error) {
    console.warn('离线巡检队列写入失败（可能超出 localStorage 配额）', error);
    return false;
  }
}

export function readCache(): InspectionCache | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(INSPECTION_CACHE_KEY) || 'null');
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as InspectionCache;
  } catch {
    return null;
  }
}

export function writeCache(patch: InspectionCache): void {
  try {
    const current = readCache() || {};
    const next: InspectionCache = {
      ...current,
      ...patch,
      recordsByTask: { ...(current.recordsByTask || {}), ...(patch.recordsByTask || {}) },
      savedAt: new Date().toISOString(),
    };
    localStorage.setItem(INSPECTION_CACHE_KEY, JSON.stringify(next));
  } catch {
    // 缓存失败不影响在线流程
  }
}

export function readFileAsDataUrl(file: File): Promise<string> {
  const raw = () => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取照片失败'));
    reader.readAsDataURL(file);
  });
  if (!file.type.startsWith('image/') || file.size <= 800 * 1024) return raw();
  return new Promise<string>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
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
        resolve(canvas.toDataURL('image/jpeg', 0.8));
      } catch (error) {
        reject(error);
      } finally {
        URL.revokeObjectURL(url);
      }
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

export class ApiError extends Error {
  status: number;
  detail?: unknown;

  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

// 访问令牌只放内存，页面刷新后用 HttpOnly 刷新 Cookie 换新令牌。
let accessToken: string | null = null;
let refreshPromise: Promise<string | null> | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

async function requestToken(): Promise<string | null> {
  try {
    const response = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' });
    if (response.status === 401 || response.status === 403) {
      document.cookie = 'ros_session=; Max-Age=0; path=/';
      return null;
    }
    if (!response.ok) return null;
    const data = (await response.json()) as { access_token?: string };
    if (!data.access_token) return null;
    accessToken = data.access_token;
    return accessToken;
  } catch {
    return null;
  }
}

export async function ensureSession(): Promise<string | null> {
  if (accessToken) return accessToken;
  if (!refreshPromise) {
    refreshPromise = requestToken().finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

async function send(path: string, options: RequestInit, token: string | null): Promise<Response> {
  const headers = new Headers(options.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  return fetch(path, { ...options, headers, credentials: 'same-origin' });
}

/** 读取错误响应体：body 流只能读一次，先取原文再尝试 JSON 解析。 */
async function readErrorDetail(response: Response): Promise<unknown> {
  const raw = await response.text();
  if (!raw) return undefined;
  try { return JSON.parse(raw); } catch { return raw; }
}

function detailMessage(detail: unknown, status: number): string {
  return typeof detail === 'object' && detail && 'detail' in detail
    ? String((detail as { detail?: unknown }).detail)
    : `请求失败（${status}）`;
}

export async function api<T>(path: string, options: RequestInit = {}, allowRetry = true): Promise<T> {
  let response = await send(path, options, accessToken);
  if (response.status === 401 && allowRetry && !path.startsWith('/api/auth/')) {
    const fresh = await ensureSession();
    if (fresh) {
      response = await send(path, options, fresh);
    } else {
      accessToken = null;
      window.dispatchEvent(new Event('ros:unauthorized'));
    }
  }
  if (!response.ok) {
    const detail = await readErrorDetail(response);
    const message = detailMessage(detail, response.status);
    if (response.status === 401) {
      accessToken = null;
      window.dispatchEvent(new Event('ros:unauthorized'));
    }
    throw new ApiError(response.status, message, detail);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export function jsonBody(value: unknown): BodyInit {
  return JSON.stringify(value);
}

export type SseEvent = { event: string; data: Record<string, unknown> };

function parseSseChunk(buffer: string): { events: SseEvent[]; rest: string } {
  const events: SseEvent[] = [];
  let rest = buffer;
  for (;;) {
    const boundary = rest.indexOf('\n\n');
    if (boundary === -1) break;
    const block = rest.slice(0, boundary);
    rest = rest.slice(boundary + 2);
    let name = 'message';
    let dataLine = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event: ')) name = line.slice(7).trim();
      else if (line.startsWith('data: ')) dataLine += line.slice(6);
    }
    if (!dataLine) continue;
    try {
      events.push({ event: name, data: JSON.parse(dataLine) as Record<string, unknown> });
    } catch {
      // 忽略不完整数据块
    }
  }
  return { events, rest };
}

/** POST SSE 流式请求：逐事件回调，支持 401 刷新重试与中止。 */
export async function streamSse(
  path: string,
  body: unknown,
  onEvent: (event: SseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  let response = await send(path, { method: 'POST', body: jsonBody(body), signal }, accessToken);
  if (response.status === 401) {
    const fresh = await ensureSession();
    if (fresh) response = await send(path, { method: 'POST', body: jsonBody(body), signal }, fresh);
  }
  if (!response.ok || !response.body) {
    const detail = await readErrorDetail(response);
    throw new ApiError(response.status, detailMessage(detail, response.status));
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const { events, rest } = parseSseChunk(buffer);
    buffer = rest;
    for (const item of events) onEvent(item);
  }
  const tail = parseSseChunk(buffer + '\n\n');
  for (const item of tail.events) onEvent(item);
}

/** 读取服务端生成的 HTML（报表/简报），带 401 刷新重试。 */
export async function apiText(path: string): Promise<string> {
  let response = await send(path, {}, accessToken);
  if (response.status === 401) {
    const fresh = await ensureSession();
    if (fresh) response = await send(path, {}, fresh);
  }
  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw new ApiError(response.status, detailMessage(detail, response.status));
  }
  return response.text();
}

export async function download(path: string, filename: string): Promise<void> {
  let response = await send(path, {}, accessToken);
  if (response.status === 401) {
    const fresh = await ensureSession();
    if (fresh) response = await send(path, {}, fresh);
  }
  if (!response.ok) throw new ApiError(response.status, '下载失败');
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function exportCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>): void {
  const escape = (value: string | number | null | undefined) => {
    const text = value === null || value === undefined ? '' : String(value);
    return `"${text.replaceAll('"', '""')}"`;
  };
  const content = [headers, ...rows].map((row) => row.map(escape).join(',')).join('\r\n');
  const blob = new Blob([`\ufeff${content}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

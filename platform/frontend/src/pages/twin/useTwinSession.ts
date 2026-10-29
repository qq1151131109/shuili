import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';

export type TwinStatus = 'token' | 'loading' | 'ready' | 'timeout' | 'error';
export type TwinToken = { token: string; expires_in: number };
export type TwinState = {
  mode?: 'platform' | 'demo';
  siteId?: number | null;
  siteName?: string;
  selected?: string;
  updatedAt?: string;
  cruise?: boolean;
  error?: string;
};

const CONNECT_TIMEOUT_MS = 15_000;
const RENEW_INTERVAL_MS = 240_000;
const RENEW_RETRY_MS = 15_000;

export const TWIN_STATUS_LABEL: Record<TwinStatus, string> = {
  token: '获取授权中',
  loading: '连接场景中',
  ready: '三维已连接',
  timeout: '连接超时',
  error: '授权不可用',
};

export const TWIN_STATUS_COLOR: Record<TwinStatus, string> = {
  token: 'processing',
  loading: 'processing',
  ready: 'success',
  timeout: 'warning',
  error: 'error',
};

/**
 * 平台内嵌页与全屏大屏共用的三维会话：scoped token 获取/续期、ros:auth 握手、就绪与过期状态。
 * 访问令牌与孪生令牌只保存在内存，不写入 URL、localStorage 或日志。
 */
export function useTwinSession(siteId: number, initialStation: string | null) {
  const initialRef = useRef(initialStation);
  initialRef.current = initialStation;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const tokenRef = useRef('');
  const readyRef = useRef(false);
  const [mounted, setMounted] = useState(false);
  const [status, setStatus] = useState<TwinStatus>('token');
  const [error, setError] = useState('');
  const [renewError, setRenewError] = useState('');
  const [documentLoaded, setDocumentLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [twinState, setTwinState] = useState<TwinState>({});

  const postToFrame = useCallback((message: Record<string, unknown>) => {
    frameRef.current?.contentWindow?.postMessage(message, window.location.origin);
  }, []);

  const sendFocus = useCallback((stationId: string | null) => {
    if (!stationId) return;
    postToFrame({ type: 'ros:focus', stationId });
  }, [postToFrame]);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    let renewal: ReturnType<typeof setTimeout>;
    let expiration: ReturnType<typeof setTimeout>;
    let timeout: ReturnType<typeof setTimeout>;
    readyRef.current = false;
    tokenRef.current = '';
    setMounted(false);
    setStatus('token');
    setError('');
    setRenewError('');
    setDocumentLoaded(false);
    setTwinState({});

    const post = (message: Record<string, unknown>) => {
      frameRef.current?.contentWindow?.postMessage(message, window.location.origin);
    };
    function authorize() {
      if (!tokenRef.current) return;
      post({ type: 'ros:auth', platformUrl: window.location.origin, token: tokenRef.current, siteId });
    }
    function focusInitial() {
      if (initialRef.current) post({ type: 'ros:focus', stationId: initialRef.current });
    }
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'ros:twin-ready') {
        readyRef.current = true;
        clearTimeout(timeout);
        authorize();
        focusInitial();
        setStatus('ready');
        return;
      }
      if (data.type === 'ros:twin-state') {
        const next = data as TwinState;
        setTwinState(next);
        if (next.mode === 'platform' || next.mode === 'demo') {
          readyRef.current = true;
          clearTimeout(timeout);
          setStatus('ready');
        }
      }
    }
    async function renew(initial = false) {
      try {
        const result = await api<TwinToken>(`/api/auth/twin-token?site_id=${siteId}`, { signal: controller.signal });
        if (!alive) return;
        tokenRef.current = result.token;
        setRenewError('');
        clearTimeout(expiration);
        expiration = setTimeout(() => {
          if (!alive) return;
          tokenRef.current = '';
          setMounted(false);
          setError('三维授权已到期，请重新连接。');
          setStatus('error');
        }, (result.expires_in || 300) * 1000);
        if (initial) {
          setMounted(true);
          setStatus('loading');
          timeout = setTimeout(() => { if (alive && !readyRef.current) setStatus('timeout'); }, CONNECT_TIMEOUT_MS);
        } else {
          authorize();
        }
        renewal = setTimeout(() => { void renew(); }, RENEW_INTERVAL_MS);
      } catch (reason) {
        if (!alive || controller.signal.aborted) return;
        const detail = reason instanceof Error ? reason.message : '无法获取三维授权';
        if (initial) { setError(detail); setStatus('error'); }
        else { setRenewError('授权续期暂时失败，将在有效期内重试。'); renewal = setTimeout(() => { void renew(); }, RENEW_RETRY_MS); }
      }
    }
    window.addEventListener('message', onMessage);
    void renew(true);
    return () => {
      alive = false;
      controller.abort();
      tokenRef.current = '';
      window.removeEventListener('message', onMessage);
      clearTimeout(renewal);
      clearTimeout(expiration);
      clearTimeout(timeout);
    };
  }, [siteId, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  // iframe 重载后父窗口要重新授权，否则三维会停在等待态。
  const onFrameLoad = useCallback(() => {
    setDocumentLoaded(true);
    if (!tokenRef.current) return;
    postToFrame({ type: 'ros:auth', platformUrl: window.location.origin, token: tokenRef.current, siteId });
    sendFocus(initialRef.current);
  }, [postToFrame, sendFocus, siteId]);

  return { frameRef, mounted, status, error, renewError, documentLoaded, twinState, attempt, retry, postToFrame, sendFocus, onFrameLoad };
}

import { ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Empty, Result, Space, Spin, Tag, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';

const TWIN_ORIGIN = 'http://127.0.0.1:8100';
const TWIN_URL = `${TWIN_ORIGIN}/#/plugins/reservoir/reservoir`;
type TwinStatus = 'token' | 'loading' | 'ready' | 'timeout' | 'error';
type TwinToken = { token: string; expires_in: number };

function TwinSession({ siteId }: { siteId: number }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const tokenRef = useRef('');
  const readyRef = useRef(false);
  const [mounted, setMounted] = useState(false);
  const [status, setStatus] = useState<TwinStatus>('token');
  const [error, setError] = useState('');
  const [renewError, setRenewError] = useState('');
  const [documentLoaded, setDocumentLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);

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

    function authorize() {
      if (!tokenRef.current) return;
      frameRef.current?.contentWindow?.postMessage({ type: 'ros:auth', platformUrl: window.location.origin, token: tokenRef.current, siteId }, TWIN_ORIGIN);
    }
    function onMessage(event: MessageEvent) {
      if (event.origin !== TWIN_ORIGIN || event.source !== frameRef.current?.contentWindow || event.data?.type !== 'ros:twin-ready') return;
      readyRef.current = true;
      clearTimeout(timeout);
      authorize();
      setStatus('ready');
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
          timeout = setTimeout(() => { if (alive && !readyRef.current) setStatus('timeout'); }, 15000);
        } else {
          authorize();
        }
        renewal = setTimeout(() => { void renew(); }, 240000);
      } catch (reason) {
        if (!alive || controller.signal.aborted) return;
        const detail = reason instanceof Error ? reason.message : '无法获取三维授权';
        if (initial) { setError(detail); setStatus('error'); }
        else { setRenewError('授权续期暂时失败，将在有效期内重试。'); renewal = setTimeout(() => { void renew(); }, 15000); }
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

  return <>
    <Space wrap className="twin-status-line"><Tag color={status === 'ready' ? 'success' : status === 'error' ? 'error' : status === 'timeout' ? 'warning' : 'processing'}>{status === 'ready' ? '三维应用已就绪' : status === 'timeout' ? '连接超时' : status === 'error' ? '授权不可用' : status === 'token' ? '获取授权中' : documentLoaded ? '等待场景初始化' : '正在连接场景'}</Tag><Button icon={<ReloadOutlined />} onClick={() => setAttempt((value) => value + 1)}>重新连接</Button></Space>
    {renewError && <Alert type="warning" showIcon message={renewError} />}
    <Card bodyStyle={{ padding: 0 }} className="twin-card"><div className="twin-stage">
      {mounted && <iframe key={`${siteId}-${attempt}`} ref={frameRef} title="水库数字孪生" src={TWIN_URL} className="twin-frame" onLoad={() => {
        setDocumentLoaded(true);
        if (tokenRef.current) frameRef.current?.contentWindow?.postMessage({ type: 'ros:auth', platformUrl: window.location.origin, token: tokenRef.current, siteId }, TWIN_ORIGIN);
      }} />}
      {(status === 'token' || status === 'loading') && <div className="twin-state twin-overlay"><Spin /><Typography.Text>{status === 'token' ? '正在获取当前水库的三维授权…' : '正在等待三维应用就绪…'}</Typography.Text></div>}
      {status === 'timeout' && <div className="twin-overlay"><Result status="warning" title="三维场景尚未就绪" subTitle="15 秒内未收到场景就绪信号，请确认本机三维服务已启动。" extra={<Button type="primary" onClick={() => setAttempt((value) => value + 1)}>重新连接</Button>} /></div>}
      {status === 'error' && <Result status="error" title="数字孪生授权不可用" subTitle={error} />}
    </div></Card>
  </>;
}

export function TwinPage() {
  const { siteId } = useSite();
  return <div className="page-wrap"><PageHeader title="数字孪生" description="平台读数与三维示意场景" /><Alert className="twin-boundary" type="info" showIcon message="三维场景为程序化示意" description="地形、坝体和水尺不代表真实测绘成果。场景就绪不代表现场设备在线；业务读数以平台 API 为准。" />{siteId ? <TwinSession key={siteId} siteId={siteId} /> : <Card><Empty description="请先选择有权限的水库" /></Card>}<Typography.Paragraph className="boundary-note" type="secondary">当前连接本机三维服务；移动端建议横屏查看。</Typography.Paragraph></div>;
}

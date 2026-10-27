import { Alert, Card, Spin, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';

const TWIN_ORIGIN = 'http://127.0.0.1:8100';
const TWIN_URL = `${TWIN_ORIGIN}/#/plugins/reservoir/reservoir`;

export function TwinPage() {
  const { siteId } = useSite();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [token, setToken] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    setToken(''); setError(''); setLoading(true);
    if (!siteId) return () => { cancelled = true; };
    api<{ token: string }>(`/api/auth/twin-token?site_id=${siteId}`).then((result) => { if (!cancelled) { setToken(result.token); setLoading(false); } }).catch((reason) => { if (!cancelled) { setError(reason instanceof Error ? reason.message : '三维授权获取失败'); setLoading(false); } });
    return () => { cancelled = true; };
  }, [siteId]);
  useEffect(() => {
    function sendAuth(event?: MessageEvent) {
      const frame = frameRef.current;
      if (!frame || !token || !siteId || (event && (event.origin !== TWIN_ORIGIN || event.source !== frame.contentWindow || event.data?.type !== 'ros:twin-ready'))) return;
      frame.contentWindow?.postMessage({ type: 'ros:auth', platformUrl: window.location.origin, token, siteId }, TWIN_ORIGIN);
    }
    window.addEventListener('message', sendAuth);
    const timer = window.setInterval(() => sendAuth(), 240000);
    return () => { window.removeEventListener('message', sendAuth); window.clearInterval(timer); };
  }, [siteId, token]);
  return <div className="page-wrap"><PageHeader title="数字孪生" description="平台实时数据 · 三维场景为示意" /><Card bodyStyle={{ padding: 0 }}>{loading ? <div style={{ minHeight: 520, display: 'grid', placeItems: 'center' }}><Spin tip="正在获取三维授权…" /></div> : error ? <Alert type="error" showIcon message="数字孪生授权失败" description={error} /> : <iframe ref={frameRef} title="水库数字孪生" src={TWIN_URL} className="twin-frame" onLoad={() => { const frame = frameRef.current; if (frame && token) frame.contentWindow?.postMessage({ type: 'ros:auth', platformUrl: window.location.origin, token, siteId }, TWIN_ORIGIN); }} />}</Card><Alert className="section-row" type="info" showIcon message="数据边界" description="平台读数来自 API；三维地形、坝体和水尺为程序化示意，不是真实测绘成果。" /><Typography.Text type="secondary">三维授权为当前水库的短期 scoped token，切换水库后会重新获取。</Typography.Text></div>;
}

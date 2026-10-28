import { AimOutlined, CompassOutlined, DownOutlined, ExportOutlined, FullscreenExitOutlined, FullscreenOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Dropdown, Empty, Result, Select, Space, Spin, Tag, Tooltip, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import { normalizeTwinStation, TWIN_STATION_OPTIONS } from './stationMap';

const TWIN_PATH = '/twin-app/';
type TwinStatus = 'token' | 'loading' | 'ready' | 'timeout' | 'error';
type TwinToken = { token: string; expires_in: number };
type TwinMeta = { twin_app?: boolean };
type TwinState = {
  mode?: 'platform' | 'demo';
  siteId?: number | null;
  siteName?: string;
  selected?: string;
  updatedAt?: string;
  cruise?: boolean;
  error?: string;
};

const VIEW_OPTIONS = [
  { value: 'overview', label: '总览' },
  { value: 'level', label: '上游水尺' },
  { value: 'tailwater', label: '下游水尺' },
];

const STATUS_LABEL: Record<TwinStatus, string> = {
  token: '获取授权中',
  loading: '连接场景中',
  ready: '三维已连接',
  timeout: '连接超时',
  error: '授权不可用',
};

const STATUS_COLOR: Record<TwinStatus, string> = {
  token: 'processing',
  loading: 'processing',
  ready: 'success',
  timeout: 'warning',
  error: 'error',
};

function TwinSession({ siteId }: { siteId: number }) {
  const { site } = useSite();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialStation = normalizeTwinStation(searchParams.get('station'));
  const initialRef = useRef(initialStation);
  initialRef.current = initialStation;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const tokenRef = useRef('');
  const readyRef = useRef(false);
  const [mounted, setMounted] = useState(false);
  const [status, setStatus] = useState<TwinStatus>('token');
  const [error, setError] = useState('');
  const [renewError, setRenewError] = useState('');
  const [documentLoaded, setDocumentLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [twinState, setTwinState] = useState<TwinState>({});
  const [selectedId, setSelectedId] = useState<string | null>(initialStation);
  const [fullscreen, setFullscreen] = useState(false);
  const [viewOpen, setViewOpen] = useState(false);

  function postToFrame(message: Record<string, unknown>) {
    frameRef.current?.contentWindow?.postMessage(message, window.location.origin);
  }

  function sendFocus(stationId: string | null) {
    if (!stationId) return;
    postToFrame({ type: 'ros:focus', stationId });
  }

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
        if (typeof next.selected === 'string') setSelectedId(next.selected || null);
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

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const ready = status === 'ready';

  useEffect(() => {
    if (!initialStation) return;
    const timer = setTimeout(() => {
      frameRef.current?.contentWindow?.postMessage({ type: 'ros:focus', stationId: initialStation }, window.location.origin);
    }, 900);
    return () => clearTimeout(timer);
  }, [initialStation, siteId, attempt, ready]);

  function setStation(value: string | null) {
    setSelectedId(value || null);
    const next = new URLSearchParams(searchParams);
    if (value) next.set('station', value);
    else next.delete('station');
    setSearchParams(next, { replace: true });
    sendFocus(value || null);
  }

  function postView(view: string) {
    postToFrame({ type: 'ros:view', view });
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await stageRef.current?.requestFullscreen();
    } catch {
      /* 浏览器拒绝全屏时保持当前视图 */
    }
  }

  const modeLabel = twinState.mode === 'platform' ? '平台实时' : twinState.mode === 'demo' ? '演示数据' : '连接中';
  const modeColor = twinState.mode === 'platform' ? 'success' : twinState.mode === 'demo' ? 'warning' : 'default';

  return (
    <>
      <PageHeader
        title="数字孪生"
        extra={
          <Space wrap size={8}>
            <Tag color={STATUS_COLOR[status]}>{STATUS_LABEL[status]}</Tag>
            <Tag color={modeColor}>{modeLabel}</Tag>
            <Typography.Text strong>{site?.name || twinState.siteName || '当前水库'}</Typography.Text>
            {twinState.updatedAt && <Typography.Text type="secondary">数据 {twinState.updatedAt}</Typography.Text>}
          </Space>
        }
      />
      <div className="twin-toolbar">
        <Space wrap size={8}>
          <span className="twin-station-picker">
            <Typography.Text type="secondary">定位测点</Typography.Text>
            <Select
              size="small"
              allowClear
              value={selectedId ?? undefined}
              placeholder="选择测点"
              options={TWIN_STATION_OPTIONS.map((item) => ({ value: item.id, label: item.label }))}
              onChange={(value) => setStation(value ?? null)}
              style={{ width: 124 }}
            />
          </span>
          <Dropdown
            trigger={['click']}
            open={viewOpen}
            onOpenChange={setViewOpen}
            menu={{
              items: VIEW_OPTIONS.map((item) => ({ key: item.value, label: item.label })),
              onClick: ({ key }) => {
                setViewOpen(false);
                postView(key);
              },
            }}
          >
            <Button>场景视角 <DownOutlined /></Button>
          </Dropdown>
          <Button icon={<CompassOutlined />} type={twinState.cruise ? 'primary' : 'default'} onClick={() => postView('cruise')}>{twinState.cruise ? '停止巡航' : '场景巡航'}</Button>
          <Button icon={<AimOutlined />} onClick={() => postView('reset')}>复位</Button>
          {status !== 'ready' && <Button icon={<ReloadOutlined />} onClick={() => setAttempt((value) => value + 1)}>重新连接</Button>}
          <Button icon={fullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />} onClick={() => void toggleFullscreen()}>{fullscreen ? '退出全屏' : '全屏'}</Button>
          <Button icon={<ExportOutlined />} href={`${TWIN_PATH}?site_id=${siteId}`} target="_blank" rel="noreferrer">新窗口</Button>
        </Space>
      </div>
      {renewError && <Alert type="warning" showIcon message={renewError} />}
      {status === 'ready' && twinState.mode === 'demo' && (
        <Alert type="warning" showIcon message="三维场景尚未进入平台实时模式，当前显示演示数据" />
      )}
      {twinState.error && (
        <Alert type="warning" showIcon message={`三维取数：${twinState.error}`} />
      )}
      <Card bodyStyle={{ padding: 0 }} className="twin-card">
        <div className="twin-stage" ref={stageRef}>
          {mounted && (
            <iframe
              key={`${siteId}-${attempt}`}
              ref={frameRef}
              title="水库数字孪生"
              src={`${TWIN_PATH}?embed=1`}
              className="twin-frame"
              allow="fullscreen"
              onLoad={() => {
                setDocumentLoaded(true);
                if (tokenRef.current) {
                  postToFrame({ type: 'ros:auth', platformUrl: window.location.origin, token: tokenRef.current, siteId });
                  sendFocus(initialRef.current);
                }
              }}
            />
          )}
          {(status === 'token' || status === 'loading') && (
            <div className="twin-state twin-overlay">
              <Spin />
              <Typography.Text>
                {status === 'token' ? '正在获取当前水库的三维授权…' : documentLoaded ? '正在等待场景初始化…' : '正在连接场景…'}
              </Typography.Text>
            </div>
          )}
          {status === 'timeout' && (
            <div className="twin-overlay">
              <Result
                status="warning"
                title="三维场景尚未就绪"
                subTitle="15 秒内未收到场景就绪信号。请确认平台已包含 /twin-app/ 三维产物，必要时重新运行 make twin。"
                extra={<Button type="primary" onClick={() => setAttempt((value) => value + 1)}>重新连接</Button>}
              />
            </div>
          )}
          {status === 'error' && <div className="twin-overlay"><Result status="error" title="数字孪生授权不可用" subTitle={error} /></div>}
          {fullscreen && (
            <Tooltip title="退出全屏">
              <Button className="twin-fullscreen-exit" icon={<FullscreenExitOutlined />} onClick={() => void toggleFullscreen()}>退出全屏</Button>
            </Tooltip>
          )}
        </div>
      </Card>
      <Typography.Text type="secondary" className="twin-disclaimer">
        三维场景为程序化示意，读数来自平台 API；未映射测点明确标注“示意”，不用于调度决策。
      </Typography.Text>
    </>
  );
}

export function TwinPage() {
  const { siteId } = useSite();
  const meta = useQuery({ queryKey: ['app-meta'], queryFn: () => api<TwinMeta>('/api/meta'), staleTime: 300_000 });
  return (
    <div className="page-wrap twin-page">
      {siteId && !meta.isLoading && meta.data?.twin_app !== false ? (
        <TwinSession key={siteId} siteId={siteId} />
      ) : (
        <>
          <PageHeader title="数字孪生" description="平台实时数据与三维场景" />
          {!siteId ? (
            <Card><Empty description="请先选择有权限的水库" /></Card>
          ) : meta.isLoading ? (
            <Card><div className="twin-state"><Spin /></div></Card>
          ) : (
            <Card>
              <Result
                status="warning"
                title="三维场景未部署"
                subTitle="当前平台包中没有三维产物。运行 make twin 构建三维场景后刷新本页；未部署时不会用演示数据冒充实时场景。"
              />
            </Card>
          )}
        </>
      )}
    </div>
  );
}

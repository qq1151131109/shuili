import { ArrowLeftOutlined, ExportOutlined, FullscreenExitOutlined, FullscreenOutlined, ReloadOutlined } from '@ant-design/icons';
import { Button, Empty, Result, Select, Spin, Tag, Tooltip, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { normalizeTwinStation, TWIN_STATION_OPTIONS } from './stationMap';
import { TWIN_STATUS_COLOR, TWIN_STATUS_LABEL, useTwinSession } from './useTwinSession';

const TWIN_PATH = '/twin-app/';
type TwinMeta = { twin_app?: boolean };

function TwinScreenShell({ onExit, children }: { onExit: () => void; children: ReactNode }) {
  return (
    <div className="twin-screen">
      <header className="twin-screen-bar">
        <Button type="text" size="small" className="twin-screen-back" icon={<ArrowLeftOutlined />} onClick={onExit}>返回后台</Button>
        <span className="twin-screen-title">数字孪生大屏</span>
      </header>
      <div className="twin-screen-stage twin-screen-fallback">{children}</div>
    </div>
  );
}

function TwinScreenSession({ siteId }: { siteId: number }) {
  const { site, sites, setSiteId } = useSite();
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialStation = normalizeTwinStation(searchParams.get('station'));
  const stageRef = useRef<HTMLDivElement>(null);
  const { frameRef, mounted, status, error, renewError, documentLoaded, twinState, attempt, retry, sendFocus, onFrameLoad } = useTwinSession(siteId, initialStation);
  const [selectedId, setSelectedId] = useState<string | null>(initialStation);
  const [fullscreen, setFullscreen] = useState(false);

  // 从后台任意页进入时退回原页；直接打开大屏链接时回后台首页，避免退出后停在空白历史。
  const exit = useCallback(() => {
    if (location.key && location.key !== 'default' && window.history.length > 1) navigate(-1);
    else navigate(user?.role === 'inspector' ? '/inspection' : '/overview', { replace: true });
  }, [location.key, navigate, user?.role]);

  useEffect(() => {
    const onKeydown = (event: KeyboardEvent) => {
      // 原生全屏由浏览器 Esc 处理，这里只负责退出大屏页。
      if (event.key === 'Escape' && !document.fullscreenElement) exit();
    };
    window.addEventListener('keydown', onKeydown);
    return () => window.removeEventListener('keydown', onKeydown);
  }, [exit]);

  // 焦点在三维画布上时 Esc 落在 iframe 内，由三维应用转发出来。
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (data?.type === 'ros:exit-screen') exit();
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [exit, frameRef]);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  useEffect(() => {
    if (!initialStation) return;
    const timer = setTimeout(() => sendFocus(initialStation), 900);
    return () => clearTimeout(timer);
  }, [initialStation, siteId, attempt, sendFocus]);

  useEffect(() => {
    if (typeof twinState.selected === 'string') setSelectedId(twinState.selected || null);
  }, [twinState.selected]);

  function setStation(value: string | null) {
    setSelectedId(value || null);
    const next = new URLSearchParams(searchParams);
    if (value) next.set('station', value);
    else next.delete('station');
    setSearchParams(next, { replace: true });
    sendFocus(value || null);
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
    <div className="twin-screen">
      <header className="twin-screen-bar">
        <div className="twin-screen-left">
          <Button type="text" size="small" className="twin-screen-back" icon={<ArrowLeftOutlined />} onClick={exit}>返回后台</Button>
          <span className="twin-screen-title">{site?.name || twinState.siteName || '当前水库'}<em>数字孪生</em></span>
          <Tag color={TWIN_STATUS_COLOR[status]}>{TWIN_STATUS_LABEL[status]}</Tag>
          <Tag color={modeColor}>{modeLabel}</Tag>
          {twinState.updatedAt && <span className="twin-screen-meta">数据 {twinState.updatedAt}</span>}
        </div>
        <div className="twin-screen-right">
          <Select
            size="small"
            aria-label="切换水库"
            value={siteId}
            options={sites.map((item) => ({ value: item.id, label: item.name }))}
            onChange={setSiteId}
            style={{ width: 140 }}
          />
          <Select
            size="small"
            allowClear
            aria-label="定位测点"
            placeholder="定位测点"
            value={selectedId ?? undefined}
            options={TWIN_STATION_OPTIONS.map((item) => ({ value: item.id, label: item.label }))}
            onChange={(value) => setStation(value ?? null)}
            style={{ width: 118 }}
          />
          {status !== 'ready' && <Button size="small" icon={<ReloadOutlined />} onClick={retry}>重新连接</Button>}
          <Tooltip title={fullscreen ? '退出全屏（Esc）' : '隐藏大屏标题栏'}>
            <Button size="small" icon={fullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />} onClick={() => void toggleFullscreen()} />
          </Tooltip>
          <Tooltip title="在新窗口打开，可用于第二块屏">
            <Button size="small" icon={<ExportOutlined />} href={`${TWIN_PATH}?site_id=${siteId}`} target="_blank" rel="noreferrer" />
          </Tooltip>
        </div>
      </header>
      {renewError && <div className="twin-screen-alert">{renewError}</div>}
      <div className="twin-screen-stage" ref={stageRef}>
        {mounted && (
          <iframe
            key={`${siteId}-${attempt}`}
            ref={frameRef}
            title="水库数字孪生"
            src={TWIN_PATH}
            className="twin-screen-frame"
            allow="fullscreen"
            onLoad={onFrameLoad}
          />
        )}
        {(status === 'token' || status === 'loading') && (
          <div className="twin-overlay">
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
              extra={<Button type="primary" onClick={retry}>重新连接</Button>}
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
    </div>
  );
}

export function TwinScreenPage() {
  const { siteId } = useSite();
  const navigate = useNavigate();
  const meta = useQuery({ queryKey: ['app-meta'], queryFn: () => api<TwinMeta>('/api/meta'), staleTime: 300_000 });
  const back = () => navigate('/overview');

  if (!siteId) {
    return <TwinScreenShell onExit={back}><Empty description="请先选择有权限的水库" /></TwinScreenShell>;
  }
  if (!meta.isLoading && meta.data?.twin_app === false) {
    return (
      <TwinScreenShell onExit={back}>
        <Result
          status="warning"
          title="三维场景未部署"
          subTitle="当前平台包中没有三维产物。运行 make twin 构建三维场景后再进入大屏；未部署时不会用演示数据冒充实时场景。"
          extra={<Button type="primary" onClick={back}>返回后台</Button>}
        />
      </TwinScreenShell>
    );
  }
  if (meta.isLoading) {
    return <TwinScreenShell onExit={back}><Spin /></TwinScreenShell>;
  }
  return <TwinScreenSession key={siteId} siteId={siteId} />;
}

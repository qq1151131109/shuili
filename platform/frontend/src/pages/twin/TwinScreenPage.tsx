import { ReloadOutlined } from '@ant-design/icons';
import { Button, Empty, Result, Spin } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, lazy, Suspense, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import { consoleHomePath } from '../../auth/homeRoute';
import { useSite } from '../../sites/SiteProvider';
import type { Role } from '../../types/api';
import { normalizeTwinStation } from './stationMap';
import { useTwinSession } from './useTwinSession';

const TWIN_PATH = '/twin-app/';
// 整屏大屏没有控制台外壳，助手抽屉在这里按需加载，避免首屏带入 @ant-design/x。
const AssistantDrawer = lazy(() => import('../../assistant/AssistantDrawer').then((m) => ({ default: m.AssistantDrawer })));
type TwinMeta = { twin_app?: boolean };

/**
 * 退出大屏的落点：进来时带了 back（控制台入口/内嵌页大屏模式）就回那一页，
 * 登录后默认落在这里则回控制台首页。不能用 history.length 猜：
 * 浏览器历史里常有站外条目，navigate(-1) 会直接跳出应用。
 */
function backTarget(state: unknown, role: Role | undefined): string {
  const back = (state as { back?: unknown } | null)?.back;
  return typeof back === 'string' && back.startsWith('/') ? back : consoleHomePath(role);
}

/** 整屏三维：除了加载/失败覆盖层，不再渲染任何控制台外壳。 */
function TwinScreenShell({ onExit, children }: { onExit: () => void; children: ReactNode }) {
  return (
    <div className="twin-screen">
      <div className="twin-screen-fallback">
        {children}
        <Button className="twin-screen-back" onClick={onExit}>返回后台</Button>
      </div>
    </div>
  );
}

function TwinScreenSession({ siteId }: { siteId: number }) {
  const { user } = useAuth();
  const { setSiteId } = useSite();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const initialStation = normalizeTwinStation(searchParams.get('station'));
  const { frameRef, mounted, status, error, documentLoaded, attempt, retry, sendFocus, onFrameLoad } = useTwinSession(siteId, initialStation);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantContext, setAssistantContext] = useState('');

  // 进来时带了 back 就回那一页；登录默认落在这里则回控制台首页。
  const exit = useCallback(() => {
    navigate(backTarget(location.state, user?.role), { replace: true });
  }, [location.state, navigate, user?.role]);

  useEffect(() => {
    const onKeydown = (event: KeyboardEvent) => {
      // 原生全屏由浏览器 Esc 处理，这里只负责退出大屏页。
      if (event.key === 'Escape' && !document.fullscreenElement) exit();
    };
    window.addEventListener('keydown', onKeydown);
    return () => window.removeEventListener('keydown', onKeydown);
  }, [exit]);

  // 焦点在三维画布上时 Esc 落在 iframe 内，由三维应用转发出来；「返回后台」也走这条消息。
  // 场景里的水库切换也走同一条通道，换库后 iframe 按新 siteId 重新挂载并授权。
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (data?.type === 'ros:exit-screen') exit();
      const next = Number(data?.siteId);
      if (data?.type === 'ros:request-site' && Number.isFinite(next)) setSiteId(next);
      if (data?.type === 'ros:open-assistant') {
        setAssistantContext(String(data.context || ''));
        setAssistantOpen(true);
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [exit, frameRef, setSiteId]);

  useEffect(() => {
    if (!initialStation) return;
    const timer = setTimeout(() => sendFocus(initialStation), 900);
    return () => clearTimeout(timer);
  }, [initialStation, siteId, attempt, sendFocus]);

  return (
    <div className="twin-screen">
      {mounted && (
        <iframe
          key={`${siteId}-${attempt}`}
          ref={frameRef}
          title="水库数字孪生"
          src={`${TWIN_PATH}?screen=1`}
          className="twin-screen-frame"
          allow="fullscreen"
          onLoad={onFrameLoad}
        />
      )}
      {(status === 'token' || status === 'loading') && (
        <div className="twin-screen-overlay">
          <Spin />
          <span>{status === 'token' ? '正在获取当前水库的三维授权…' : documentLoaded ? '正在等待场景初始化…' : '正在连接场景…'}</span>
        </div>
      )}
      {status === 'timeout' && (
        <div className="twin-screen-overlay">
          <Result
            status="warning"
            title="三维场景尚未就绪"
            subTitle="15 秒内未收到场景就绪信号。请确认平台已包含 /twin-app/ 三维产物，必要时重新运行 make twin。"
            extra={<Button type="primary" icon={<ReloadOutlined />} onClick={retry}>重新连接</Button>}
          />
          <Button className="twin-screen-back" onClick={exit}>返回后台</Button>
        </div>
      )}
      {status === 'error' && (
        <div className="twin-screen-overlay">
          <Result status="error" title="数字孪生授权不可用" subTitle={error} />
          <Button className="twin-screen-back" onClick={exit}>返回后台</Button>
        </div>
      )}
      {assistantOpen && (
        <Suspense fallback={null}>
          <AssistantDrawer open={assistantOpen} onClose={() => setAssistantOpen(false)} context={assistantContext} />
        </Suspense>
      )}
    </div>
  );
}

export function TwinScreenPage() {
  const { user } = useAuth();
  const { siteId } = useSite();
  const navigate = useNavigate();
  const location = useLocation();
  const meta = useQuery({ queryKey: ['app-meta'], queryFn: () => api<TwinMeta>('/api/meta'), staleTime: 300_000 });
  const back = () => navigate(backTarget(location.state, user?.role), { replace: true });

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
        />
      </TwinScreenShell>
    );
  }
  if (meta.isLoading) return <TwinScreenShell onExit={back}><Spin /></TwinScreenShell>;
  return <TwinScreenSession key={siteId} siteId={siteId} />;
}

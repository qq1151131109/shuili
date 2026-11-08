import { AimOutlined, CompassOutlined, DesktopOutlined, DownOutlined, ExportOutlined, FullscreenExitOutlined, FullscreenOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Dropdown, Empty, Result, Select, Space, Spin, Tag, Tooltip, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import { useSite } from '../../sites/SiteProvider';
import { normalizeTwinStation, TWIN_STATION_OPTIONS } from './stationMap';
import { TWIN_STATUS_COLOR, TWIN_STATUS_LABEL, useTwinSession } from './useTwinSession';

const TWIN_PATH = '/twin-app/';
type TwinMeta = { twin_app?: boolean; cesium_preview?: boolean };

const VIEW_OPTIONS = [
  { value: 'overview', label: '总览' },
  { value: 'level', label: '上游水尺' },
  { value: 'tailwater', label: '下游水尺' },
];

function TwinSession({ siteId, cesiumPreview }: { siteId: number; cesiumPreview: boolean }) {
  const { site, setSiteId } = useSite();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialStation = normalizeTwinStation(searchParams.get('station'));
  const stageRef = useRef<HTMLDivElement>(null);
  const { frameRef, mounted, status, error, renewError, documentLoaded, twinState, attempt, retry, postToFrame, sendFocus, onFrameLoad } = useTwinSession(siteId, initialStation);
  const [selectedId, setSelectedId] = useState<string | null>(initialStation);
  const [fullscreen, setFullscreen] = useState(false);
  const [viewOpen, setViewOpen] = useState(false);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // 三维里切换水库：由场景发消息，父页面换库后 iframe 会按新 siteId 重新挂载并授权。
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as { type?: string; siteId?: unknown; context?: string } | null;
      const next = Number(data?.siteId);
      if (data?.type === 'ros:request-site' && Number.isFinite(next)) setSiteId(next);
      if (data?.type === 'ros:open-assistant') {
        window.dispatchEvent(new CustomEvent('ros:open-assistant', { detail: { context: String(data.context || '') } }));
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [frameRef, setSiteId]);

  const ready = status === 'ready';

  useEffect(() => {
    if (!initialStation) return;
    const timer = setTimeout(() => sendFocus(initialStation), 900);
    return () => clearTimeout(timer);
  }, [initialStation, siteId, attempt, ready, sendFocus]);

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

  function postView(view: string) {
    postToFrame({ type: 'ros:view', view });
  }

  function openScreen(layer?: 'real') {
    // 大屏沿用当前定位测点，深链在两种入口之间保持一致；退出大屏要回到这个内嵌页。
    const params = new URLSearchParams();
    if (selectedId) params.set('station', selectedId);
    if (layer) params.set('layer', layer);
    const query = params.toString();
    navigate(`/twin-screen${query ? `?${query}` : ''}`, { state: { back: `${location.pathname}${location.search}` } });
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
      <div className="twin-toolbar">
        <Space wrap size={8}>
          <Tag color={TWIN_STATUS_COLOR[status]}>{TWIN_STATUS_LABEL[status]}</Tag>
          <Tag color={modeColor}>{modeLabel}</Tag>
          <Typography.Text strong>{site?.name || twinState.siteName || '当前水库'}</Typography.Text>
          {twinState.updatedAt && <Typography.Text type="secondary">数据 {twinState.updatedAt}</Typography.Text>}
        </Space>
        <Space wrap size={8}>
          <Tooltip title="全屏三维大屏，可从大屏返回后台">
            <Button type="primary" icon={<DesktopOutlined />} onClick={() => openScreen()}>大屏模式</Button>
          </Tooltip>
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
          {status !== 'ready' && <Button icon={<ReloadOutlined />} onClick={retry}>重新连接</Button>}
          <Button icon={fullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />} onClick={() => void toggleFullscreen()}>{fullscreen ? '退出全屏' : '全屏'}</Button>
          {cesiumPreview && <Button onClick={() => openScreen('real')}>实景模型</Button>}
          {cesiumPreview && <Button href="/cesium-preview/" target="_blank" rel="noreferrer">合成场景样例</Button>}
          <Button href="/aukerman-preview/" target="_blank" rel="noreferrer">小水库实景</Button>
          <Button href="/detroit-preview/" target="_blank" rel="noreferrer">底特律大坝实景</Button>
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
              onLoad={onFrameLoad}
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
        <TwinSession key={siteId} siteId={siteId} cesiumPreview={meta.data?.cesium_preview === true} />
      ) : (
        <>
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

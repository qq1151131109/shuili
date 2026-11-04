import { AppstoreOutlined, AuditOutlined, BookOutlined, CloudOutlined, ClusterOutlined, DashboardOutlined, DeploymentUnitOutlined, KeyOutlined, LineChartOutlined, LogoutOutlined, MenuFoldOutlined, MenuUnfoldOutlined, RobotOutlined, SafetyCertificateOutlined, SettingOutlined, ThunderboltOutlined, ToolOutlined, UserOutlined } from '@ant-design/icons';
import { Alert, Avatar, Button, Dropdown, Layout, Menu, Select, Space, Tag, Tooltip, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { ChangePasswordModal } from '../auth/ChangePasswordModal';
import { useSite } from '../sites/SiteProvider';
import { TableScrollHint } from '../components/TableScrollHint';

// @ant-design/x 体积较大（gzip ~400KB），首次打开抽屉时才加载，避免进入首屏。
const AssistantDrawer = lazy(() => import('../assistant/AssistantDrawer').then((m) => ({ default: m.AssistantDrawer })));

const { Content, Sider } = Layout;

type NavItem = { path: string; name: string; icon?: ReactNode; roles?: string[]; wip?: boolean };
type NavGroup = { name: string; key: string; icon: ReactNode; subtitle?: string; children: NavItem[] };

// 分组按防汛决策主线排布（值班→感知→预报→调度→处置），骨架页统一收进「建设中」，路由一律不动。
const groups: NavGroup[] = [
  { name: '值班台', key: 'duty', icon: <DashboardOutlined />, subtitle: '今天做什么', children: [
    { path: '/overview', name: '总览' }, { path: '/alarms', name: '实时预警' }, { path: '/duty', name: '值班交接' }, { path: '/duty/briefing', name: '值班一页纸' }, { path: '/inspection', name: '巡检' },
  ]},
  { name: '水情感知', key: 'monitoring', icon: <CloudOutlined />, subtitle: '现在的状态', children: [
    { path: '/monitoring/rain', name: '水情监测' }, { path: '/monitoring/safety', name: '大坝安全' }, { path: '/monitoring/gate', name: '闸门运行' },
    { path: '/video-gauge', name: '视频水位复核' }, { path: '/monitoring/weather', name: '气象信息' },
  ]},
  { name: '预报预警', key: 'forecast', icon: <LineChartOutlined />, subtitle: '未来会怎样', children: [
    { path: '/forecast', name: '水情预报' }, { path: '/forecast/capacity', name: '纳雨能力' },
    { path: '/forecast/inversion', name: '正反演分析' }, { path: '/forecast/watch', name: '监测预报预警' },
    { path: '/forecast/dambreak', name: '溃坝影响' },
  ]},
  { name: '调度运用', key: 'dispatch', icon: <ThunderboltOutlined />, subtitle: '怎么办', children: [
    { path: '/dispatch', name: '防汛调度' }, { path: '/supply', name: '兴利调度' },
  ]},
  { name: '安全与应急', key: 'safety', icon: <SafetyCertificateOutlined />, subtitle: '坝况与突发', children: [
    { path: '/emergency', name: '应急响应' }, { path: '/safety-archive', name: '大坝安全档案' },
    { path: '/dangerous', name: '病险水库' }, { path: '/decommission', name: '降等报废' },
    { path: '/risk', name: '风险防控' }, { path: '/dike', name: '堤防运管' },
    { path: '/monitoring/termite', name: '白蚁危害监测' }, { path: '/monitoring/intrusion', name: '入侵检测告警' },
  ]},
  { name: '管护运维', key: 'devices', icon: <ClusterOutlined />, subtitle: '设备与养护', children: [
    { path: '/devices/config', name: '设备配置' }, { path: '/operations', name: '运维工单' }, { path: '/devices', name: '设备监控' }, { path: '/devices/stations', name: '测站与接入' }, { path: '/devices/video', name: '视频通道' },
    { path: '/monitoring/quality', name: '数据质量' },
  ]},
  { name: '档案报表', key: 'archive', icon: <BookOutlined />, subtitle: '台账沉淀', children: [
    { path: '/profile', name: '一库一档' },
    { path: '/management', name: '管理台账' }, { path: '/reports', name: '报表中心' }, { path: '/knowledge', name: '知识库' },
  ]},
  { name: '督查考核', key: 'supervision', icon: <AuditOutlined />, subtitle: '对上口径', children: [
    { path: '/assessment', name: '考核评价' }, { path: '/supervision', name: '运行管理督查' },
    { path: '/matrix', name: '运行管理矩阵' }, { path: '/registry', name: '水库名录' },
  ]},
  { name: '态势展现', key: 'visual', icon: <AppstoreOutlined />, subtitle: '一屏总揽', children: [
    { path: '/gis', name: '一张图' }, { path: '/twin', name: '数字孪生' }, { path: '/multi-site', name: '多库总览' },
  ]},
  { name: '系统管理', key: 'system', icon: <SettingOutlined />, children: [
    { path: '/settings', name: '系统设置', roles: ['admin', 'manager'] },
    { path: '/ai-extensions', name: 'Agent 扩展', roles: ['admin'] },
    { path: '/users', name: '用户管理', roles: ['admin'] },
    { path: '/audit', name: '操作日志', roles: ['admin'] },
    { path: '/system', name: '系统状态' },
  ]},
];

export function AppLayout({ pathname, onNavigate, children }: { pathname: string; onNavigate: (path: string, options?: { state?: unknown }) => void; children: ReactNode }) {
  const { user, logout, offline } = useAuth();
  const { sites, siteId, setSiteId, error: sitesError } = useSite();
  const meta = useQuery({ queryKey: ['app-meta'], queryFn: () => api<{ demo_data?: boolean; twin_app?: boolean }>('/api/meta'), staleTime: 300_000 });
  const [collapsed, setCollapsed] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantMounted, setAssistantMounted] = useState(false);
  const [assistantContext, setAssistantContext] = useState('');
  const headerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (assistantOpen) setAssistantMounted(true);
  }, [assistantOpen]);
  // 三维内嵌页在场景里点“问数”时带上当前测点与时间帧，打开同一个助手抽屉。
  useEffect(() => {
    function onOpen(event: Event) {
      const detail = (event as CustomEvent<{ context?: string }>).detail;
      setAssistantContext(detail?.context || '');
      setAssistantOpen(true);
    }
    window.addEventListener('ros:open-assistant', onOpen);
    return () => window.removeEventListener('ros:open-assistant', onOpen);
  }, []);
  useEffect(() => {
    if (!headerRef.current) return;
    const observer = new ResizeObserver(([entry]) => {
      document.documentElement.style.setProperty('--console-header-height', `${Math.ceil(entry.target.getBoundingClientRect().height)}px`);
    });
    observer.observe(headerRef.current);
    return () => { observer.disconnect(); document.documentElement.style.removeProperty('--console-header-height'); };
  }, []);
  useEffect(() => {
    // Sider 的 breakpoint 在部分 WebView/初次以移动视口加载时不会主动收起，显式兜底。
    const query = window.matchMedia('(max-width: 991px)');
    const apply = (matches: boolean) => { if (matches) setCollapsed(true); };
    apply(query.matches);
    const listener = (event: MediaQueryListEvent) => apply(event.matches);
    query.addEventListener('change', listener);
    return () => query.removeEventListener('change', listener);
  }, []);
  useEffect(() => {
    const onKeydown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setAssistantOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeydown);
    return () => window.removeEventListener('keydown', onKeydown);
  }, []);
  const role = user?.role || 'viewer';
  const visibleGroups = groups
    .map((group) => ({ ...group, children: group.children.filter((item) => !item.roles || item.roles.includes(role)) }))
    .filter((group) => group.children.length > 0);
  const currentItem = visibleGroups
    .flatMap((group) => group.children.map((item) => ({ ...item, group: group.name })))
    .find((item) => item.path === pathname);
  const currentGroupKey = visibleGroups.find((group) => group.children.some((item) => item.path === pathname))?.key;
  const [openKeys, setOpenKeys] = useState<string[]>(() => currentGroupKey ? [currentGroupKey] : []);
  useEffect(() => {
    if (!currentGroupKey) return;
    setOpenKeys((keys) => keys.includes(currentGroupKey) ? keys : [...keys, currentGroupKey]);
  }, [currentGroupKey]);
  const pageTitle = currentItem ? `${currentItem.name} · 水库管理平台` : '水库管理平台';
  useEffect(() => { document.title = pageTitle; }, [pageTitle]);
  const menuItems = [
    { key: 'password', icon: <KeyOutlined />, label: '修改密码', onClick: () => setPasswordOpen(true) },
    ...(role === 'admin' ? [{ key: 'users', icon: <UserOutlined />, label: '用户管理', onClick: () => onNavigate('/users') }] : []),
    { key: 'system', icon: <SettingOutlined />, label: '系统状态', onClick: () => onNavigate('/system') },
    { type: 'divider' as const },
    { key: 'logout', icon: <LogoutOutlined />, label: '退出登录', onClick: () => void logout() },
  ];
  return <>
    <Layout className="console-shell">
      <Sider
        className="console-sider"
        theme="dark"
        width={220}
        collapsedWidth={0}
        collapsible
        collapsed={collapsed}
        trigger={null}
        breakpoint="lg"
        onBreakpoint={(broken) => setCollapsed(broken)}
        style={{ background: '#102f41' }}
      >
        <button type="button" className="console-brand" onClick={() => onNavigate('/overview')} aria-label="返回总览">
          <span className="layout-logo">水</span>
          <span className="console-brand-name">水库管理平台</span>
        </button>
        <Menu
          mode="inline"
          theme="dark"
          selectedKeys={[pathname]}
          openKeys={openKeys}
          onOpenChange={(keys) => setOpenKeys(keys as string[])}
          items={visibleGroups.map((group) => ({
            key: group.key,
            icon: group.icon,
            label: group.subtitle ? <span className="nav-group-label">{group.name}<em>{group.subtitle}</em></span> : group.name,
            children: group.children.map((item) => ({
              key: item.path,
              label: item.wip ? <span className="nav-item-wip">{item.name}<em>规划</em></span> : item.name,
              icon: item.icon,
            })),
          }))}
          onClick={({ key }) => onNavigate(key)}
          style={{ borderInlineEnd: 0, paddingTop: 8 }}
        />
      </Sider>
      <Layout>
        <div ref={headerRef} className="console-header"><Space><Button type="text" icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />} onClick={() => setCollapsed(!collapsed)} />{currentItem ? <span className="console-crumb" aria-label="当前位置"><span>{currentItem.group}</span><span className="sep">/</span><b>{currentItem.name}</b></span> : <Typography.Title level={4} style={{ margin: 0 }}>水库管理平台</Typography.Title>}{meta.data?.demo_data && <Tag color="orange" title="当前为演示数据，请勿作为真实水情使用">演示数据</Tag>}{offline && <Tag color="red" data-testid="offline-badge" title="当前离线：用的是本地缓存的登录状态，业务数据全部取不到；巡检记录会先进离线队列">离线</Tag>}</Space><Space>
          {meta.isSuccess && meta.data?.twin_app !== false && (
            <Tooltip title={siteId ? '全屏三维大屏：Esc 或场景 HUD 头的「返回后台」退出' : '请先选择水库'}>
              <Button className="twin-entry-btn" icon={<DeploymentUnitOutlined />} disabled={!siteId} onClick={() => onNavigate('/twin-screen', { state: { back: pathname } })} data-testid="twin-entry">数字孪生</Button>
            </Tooltip>
          )}
          <Tooltip title="Agent 助手（Ctrl/⌘ + K）">
            <Button type="text" className="assistant-entry-btn" icon={<RobotOutlined />} onClick={() => setAssistantOpen(true)} aria-label="打开 Agent 助手">Agent 助手</Button>
          </Tooltip>
          <Select aria-label="选择水库" value={siteId ?? undefined} placeholder="选择水库" options={sites.map((site) => ({ value: site.id, label: site.name }))} onChange={setSiteId} style={{ minWidth: 150 }} />
          <Dropdown menu={{ items: menuItems }}><Button type="text"><Avatar size="small" style={{ background: '#0f6b87' }}>{user?.full_name?.slice(0, 1) || '水'}</Avatar> <span className="console-user-name">{user?.full_name || user?.username}</span></Button></Dropdown>
        </Space></div>
        <Content className="console-content">
          <TableScrollHint />
          {sitesError && (
            <Alert
              className="section-row"
              type="error"
              showIcon
              message="水库列表加载失败"
              description={`${sitesError}。当前页面不会显示任何水库数据，请检查网络或后端服务后刷新。`}
            />
          )}
          {children}
        </Content>
      </Layout>
    </Layout>
    <ChangePasswordModal open={passwordOpen} onClose={() => setPasswordOpen(false)} />
    {assistantMounted && (
      <Suspense fallback={null}>
        <AssistantDrawer open={assistantOpen} onClose={() => setAssistantOpen(false)} context={assistantContext} />
      </Suspense>
    )}
  </>;
}

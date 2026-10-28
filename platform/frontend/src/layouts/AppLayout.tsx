import { ApartmentOutlined, AppstoreOutlined, AuditOutlined, BookOutlined, CloudOutlined, ClusterOutlined, DashboardOutlined, EnvironmentOutlined, ExperimentOutlined, KeyOutlined, LineChartOutlined, LogoutOutlined, MenuFoldOutlined, MenuUnfoldOutlined, RiseOutlined, RobotOutlined, SafetyCertificateOutlined, SettingOutlined, ThunderboltOutlined, UserOutlined, VideoCameraOutlined } from '@ant-design/icons';
import { Avatar, Button, Dropdown, Layout, Menu, Select, Space, Tag, Tooltip, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { ChangePasswordModal } from '../auth/ChangePasswordModal';
import { useSite } from '../sites/SiteProvider';

// @ant-design/x 体积较大（gzip ~400KB），首次打开抽屉时才加载，避免进入首屏。
const AssistantDrawer = lazy(() => import('../assistant/AssistantDrawer').then((m) => ({ default: m.AssistantDrawer })));

const { Content, Sider } = Layout;

type NavItem = { path: string; name: string; icon?: ReactNode; roles?: string[] };
type NavGroup = { name: string; key: string; icon: ReactNode; children: NavItem[] };

const groups: NavGroup[] = [
  { name: '值班台', key: 'duty', icon: <DashboardOutlined />, children: [
    { path: '/overview', name: '总览' }, { path: '/alarms', name: '预警' }, { path: '/duty', name: '值班交接' }, { path: '/duty/briefing', name: '值班一页纸' }, { path: '/inspection', name: '巡检' }, { path: '/inspection/setup', name: '巡检配置', roles: ['admin', 'manager'] },
  ]},
  { name: '监测感知', key: 'monitoring', icon: <CloudOutlined />, children: [
    { path: '/monitoring/rain', name: '水情监测' }, { path: '/monitoring/gate', name: '工情监测' }, { path: '/monitoring/safety', name: '安全监测' },
    { path: '/video-gauge', name: '视频识别复核', icon: <VideoCameraOutlined /> }, { path: '/monitoring/weather', name: '气象监测' },
    { path: '/monitoring/termite', name: '白蚁危害监测' }, { path: '/monitoring/intrusion', name: '入侵检测告警' },
  ]},
  { name: '预报预警', key: 'forecast', icon: <LineChartOutlined />, children: [
    { path: '/forecast', name: '水情预报' }, { path: '/forecast/capacity', name: '纳雨能力' },
    { path: '/forecast/watch', name: '监测预报预警' }, { path: '/forecast/inversion', name: '正反演分析' }, { path: '/forecast/dambreak', name: '溃坝影响' },
  ]},
  { name: '调度运用', key: 'dispatch', icon: <ThunderboltOutlined />, children: [
    { path: '/dispatch', name: '调度工作台' }, { path: '/supply', name: '兴利调度', icon: <RiseOutlined /> },
  ]},
  { name: '安全应急', key: 'safety', icon: <SafetyCertificateOutlined />, children: [
    { path: '/emergency', name: '应急响应' }, { path: '/appraisal', name: '安全鉴定' }, { path: '/dangerous', name: '病险水库' }, { path: '/reinforcement', name: '除险加固' },
    { path: '/decommission', name: '降等报废' }, { path: '/risk', name: '风险防控' }, { path: '/dike', name: '堤防运管' },
  ]},
  { name: '监督考核', key: 'supervision', icon: <AuditOutlined />, children: [
    { path: '/supervision', name: '运行管理督查' }, { path: '/assessment', name: '考核评价' }, { path: '/matrix', name: '运行管理矩阵' },
  ]},
  { name: '档案与资料', key: 'archive', icon: <BookOutlined />, children: [
    { path: '/profile', name: '一库一档' }, { path: '/registry', name: '水库名录' }, { path: '/capacity', name: '库容曲线' },
    { path: '/management', name: '管理台账' }, { path: '/reports', name: '报表' }, { path: '/knowledge', name: '知识库' },
  ]},
  { name: '设备与管护', key: 'devices', icon: <ClusterOutlined />, children: [
    { path: '/devices', name: '设备运行监控' }, { path: '/devices/stations', name: '测站管理' }, { path: '/devices/video', name: '视频通道' },
    { path: '/devices/ingest', name: '数据接入' }, { path: '/monitoring/quality', name: '数据质量' }, { path: '/operations', name: '管护运维' },
  ]},
  { name: '综合展现', key: 'visual', icon: <AppstoreOutlined />, children: [
    { path: '/multi-site', name: '多库总览', icon: <ApartmentOutlined /> }, { path: '/gis', name: '一张图', icon: <EnvironmentOutlined /> }, { path: '/twin', name: '数字孪生', icon: <ExperimentOutlined /> },
  ]},
  { name: '系统管理', key: 'system', icon: <SettingOutlined />, children: [
    { path: '/settings', name: '系统设置', roles: ['admin', 'manager'] },
    { path: '/ai-extensions', name: 'Agent 扩展', roles: ['admin'] },
    { path: '/users', name: '用户管理', icon: <UserOutlined />, roles: ['admin'] },
    { path: '/audit', name: '操作日志', roles: ['admin'] },
    { path: '/system', name: '系统状态' },
  ]},
];

export function AppLayout({ pathname, onNavigate, children }: { pathname: string; onNavigate: (path: string) => void; children: ReactNode }) {
  const { user, logout } = useAuth();
  const { sites, siteId, setSiteId } = useSite();
  const meta = useQuery({ queryKey: ['app-meta'], queryFn: () => api<{ demo_data?: boolean }>('/api/meta'), staleTime: 300_000 });
  const [collapsed, setCollapsed] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantMounted, setAssistantMounted] = useState(false);
  const headerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (assistantOpen) setAssistantMounted(true);
  }, [assistantOpen]);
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
            label: group.name,
            children: group.children.map((item) => ({ key: item.path, label: item.name, icon: item.icon })),
          }))}
          onClick={({ key }) => onNavigate(key)}
          style={{ borderInlineEnd: 0, paddingTop: 8 }}
        />
      </Sider>
      <Layout>
        <div ref={headerRef} className="console-header"><Space><Button type="text" icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />} onClick={() => setCollapsed(!collapsed)} />{currentItem ? <span className="console-crumb" aria-label="当前位置"><span>{currentItem.group}</span><span className="sep">/</span><b>{currentItem.name}</b></span> : <Typography.Title level={4} style={{ margin: 0 }}>水库管理平台</Typography.Title>}{meta.data?.demo_data && <Tag color="orange" title="当前为演示数据，请勿作为真实水情使用">演示数据</Tag>}</Space><Space>
          <Tooltip title="Agent 助手（Ctrl/⌘ + K）">
            <Button type="text" className="assistant-entry-btn" icon={<RobotOutlined />} onClick={() => setAssistantOpen(true)} aria-label="打开 Agent 助手">Agent 助手</Button>
          </Tooltip>
          <Select aria-label="选择水库" value={siteId ?? undefined} placeholder="选择水库" options={sites.map((site) => ({ value: site.id, label: site.name }))} onChange={setSiteId} style={{ minWidth: 150 }} />
          <Dropdown menu={{ items: menuItems }}><Button type="text"><Avatar size="small" style={{ background: '#0f6b87' }}>{user?.full_name?.slice(0, 1) || '水'}</Avatar> {user?.full_name || user?.username}</Button></Dropdown>
        </Space></div>
        <Content className="console-content">{children}</Content>
      </Layout>
    </Layout>
    <ChangePasswordModal open={passwordOpen} onClose={() => setPasswordOpen(false)} />
    {assistantMounted && (
      <Suspense fallback={null}>
        <AssistantDrawer open={assistantOpen} onClose={() => setAssistantOpen(false)} />
      </Suspense>
    )}
  </>;
}

import { AppstoreOutlined, BellOutlined, BookOutlined, DashboardOutlined, EnvironmentOutlined, ExperimentOutlined, FileTextOutlined, LogoutOutlined, MenuFoldOutlined, MenuUnfoldOutlined, SettingOutlined, ToolOutlined } from '@ant-design/icons';
import { Avatar, Button, Dropdown, Layout, Select, Space, Typography } from 'antd';
import { ProLayout } from '@ant-design/pro-components';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { useSite } from '../sites/SiteProvider';

const { Content } = Layout;

const groups = [
  { name: '运行监测', key: 'monitoring', icon: <DashboardOutlined />, children: [
    { path: '/overview', name: '总览' }, { path: '/monitoring/rain', name: '雨水情' }, { path: '/monitoring/safety', name: '安全监测' }, { path: '/gis', name: '一张图', icon: <EnvironmentOutlined /> }, { path: '/twin', name: '数字孪生', icon: <ExperimentOutlined /> },
  ]},
  { name: '风险与处置', key: 'risk', icon: <BellOutlined />, children: [
    { path: '/alarms', name: '预警' }, { path: '/inspection', name: '巡检' }, { path: '/risk', name: '风险防控' }, { path: '/forecast', name: '预报预演' },
  ]},
  { name: '工程与管护', key: 'engineering', icon: <ToolOutlined />, children: [
    { path: '/matrix', name: '运行管理矩阵' }, { path: '/dike', name: '堤防运管' }, { path: '/operations', name: '管护运维' },
  ]},
  { name: '资料与协同', key: 'collaboration', icon: <BookOutlined />, children: [
    { path: '/knowledge', name: '知识库' }, { path: '/management', name: '管理台账' }, { path: '/assistant', name: 'AI 助手' }, { path: '/reports', name: '报表' },
  ]},
];

export function AppLayout({ pathname, onNavigate, children }: { pathname: string; onNavigate: (path: string) => void; children: ReactNode }) {
  const { user, logout } = useAuth();
  const { sites, siteId, setSiteId } = useSite();
  const [collapsed, setCollapsed] = useState(false);
  const headerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!headerRef.current) return;
    const observer = new ResizeObserver(([entry]) => {
      document.documentElement.style.setProperty('--console-header-height', `${Math.ceil(entry.target.getBoundingClientRect().height)}px`);
    });
    observer.observe(headerRef.current);
    return () => { observer.disconnect(); document.documentElement.style.removeProperty('--console-header-height'); };
  }, []);
  return <ProLayout
    title=""
    logo={false}
    navTheme="light"
    layout="mix"
    fixSiderbar
    collapsed={collapsed}
    onCollapse={setCollapsed}
    route={{ routes: groups as never }}
    location={{ pathname }}
    menuItemRender={(item, dom) => <a href={`#${item.path}`} onClick={(event) => { event.preventDefault(); if (item.path) onNavigate(item.path); }}>{dom}</a>}
    headerRender={() => <div ref={headerRef} className="console-header"><Space><Button type="text" icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />} onClick={() => setCollapsed(!collapsed)} /><div><Typography.Title level={4} style={{ margin: 0 }}>水库运行安全平台</Typography.Title><Typography.Text type="secondary">Reservoir OS · 现代化运行管理矩阵</Typography.Text></div></Space><Space>
      <Select aria-label="选择水库" value={siteId ?? undefined} placeholder="选择水库" options={sites.map((site) => ({ value: site.id, label: site.name }))} onChange={setSiteId} style={{ minWidth: 150 }} />
      <Dropdown menu={{ items: [{ key: 'logout', icon: <LogoutOutlined />, label: '退出登录', onClick: () => void logout() }] }}><Button type="text"><Avatar size="small" style={{ background: '#0f6b87' }}>{user?.full_name?.slice(0, 1) || '水'}</Avatar> {user?.full_name || user?.username}</Button></Dropdown>
    </Space></div>}
    contentStyle={{ margin: 0, padding: 0 }}
  >
    <Content className="console-content">{children}</Content>
  </ProLayout>;
}

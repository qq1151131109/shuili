import { AppstoreOutlined, BookOutlined, DashboardOutlined, EnvironmentOutlined, ExperimentOutlined, KeyOutlined, LogoutOutlined, MenuFoldOutlined, MenuUnfoldOutlined, SettingOutlined, ToolOutlined, UserOutlined } from '@ant-design/icons';
import { Avatar, Button, Dropdown, Layout, Select, Space, Tag, Typography } from 'antd';
import { ProLayout } from '@ant-design/pro-components';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { ChangePasswordModal } from '../auth/ChangePasswordModal';
import { useSite } from '../sites/SiteProvider';

const { Content } = Layout;

type NavItem = { path: string; name: string; icon?: ReactNode; roles?: string[] };
type NavGroup = { name: string; key: string; icon: ReactNode; children: NavItem[] };

const groups: NavGroup[] = [
  { name: '值班台', key: 'duty', icon: <DashboardOutlined />, children: [
    { path: '/overview', name: '总览' }, { path: '/alarms', name: '预警' }, { path: '/inspection', name: '巡检' }, { path: '/inspection/setup', name: '巡检配置', roles: ['admin', 'manager'] },
  ]},
  { name: '工程对象', key: 'engineering-objects', icon: <AppstoreOutlined />, children: [
    { path: '/profile', name: '工程档案' }, { path: '/gis', name: '一张图', icon: <EnvironmentOutlined /> }, { path: '/twin', name: '数字孪生', icon: <ExperimentOutlined /> }, { path: '/monitoring/rain', name: '雨水情' }, { path: '/monitoring/safety', name: '安全监测' },
  ]},
  { name: '运行管理', key: 'operations', icon: <ToolOutlined />, children: [
    { path: '/risk', name: '风险防控' }, { path: '/dike', name: '堤防运管' }, { path: '/operations', name: '管护运维' }, { path: '/matrix', name: '运行管理矩阵' }, { path: '/forecast', name: '预报预演' },
  ]},
  { name: '资料协同', key: 'collaboration', icon: <BookOutlined />, children: [
    { path: '/reports', name: '报表' }, { path: '/management', name: '管理台账' }, { path: '/knowledge', name: '知识库' }, { path: '/assistant', name: 'AI 助手' },
  ]},
  { name: '系统管理', key: 'system', icon: <SettingOutlined />, children: [
    { path: '/settings', name: '系统设置', roles: ['admin', 'manager'] },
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
  const headerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!headerRef.current) return;
    const observer = new ResizeObserver(([entry]) => {
      document.documentElement.style.setProperty('--console-header-height', `${Math.ceil(entry.target.getBoundingClientRect().height)}px`);
    });
    observer.observe(headerRef.current);
    return () => { observer.disconnect(); document.documentElement.style.removeProperty('--console-header-height'); };
  }, []);
  const role = user?.role || 'viewer';
  const visibleGroups = groups
    .map((group) => ({ ...group, children: group.children.filter((item) => !item.roles || item.roles.includes(role)) }))
    .filter((group) => group.children.length > 0);
  const menuItems = [
    { key: 'password', icon: <KeyOutlined />, label: '修改密码', onClick: () => setPasswordOpen(true) },
    ...(role === 'admin' ? [{ key: 'users', icon: <UserOutlined />, label: '用户管理', onClick: () => onNavigate('/users') }] : []),
    { key: 'system', icon: <SettingOutlined />, label: '系统状态', onClick: () => onNavigate('/system') },
    { type: 'divider' as const },
    { key: 'logout', icon: <LogoutOutlined />, label: '退出登录', onClick: () => void logout() },
  ];
  return <>
    <ProLayout
      title=""
      logo={false}
      navTheme="light"
      layout="mix"
      fixSiderbar
      collapsed={collapsed}
      onCollapse={setCollapsed}
      route={{ routes: visibleGroups as never }}
      location={{ pathname }}
      menuItemRender={(item, dom) => <a href={`#${item.path}`} onClick={(event) => { event.preventDefault(); if (item.path) onNavigate(item.path); }}>{dom}</a>}
      headerRender={() => <div ref={headerRef} className="console-header"><Space><Button type="text" icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />} onClick={() => setCollapsed(!collapsed)} /><div><Typography.Title level={4} style={{ margin: 0 }}>水库管理平台</Typography.Title></div>{meta.data?.demo_data && <Tag color="orange" title="当前为演示数据，请勿作为真实水情使用">演示数据</Tag>}</Space><Space>
        <Select aria-label="选择水库" value={siteId ?? undefined} placeholder="选择水库" options={sites.map((site) => ({ value: site.id, label: site.name }))} onChange={setSiteId} style={{ minWidth: 150 }} />
        <Dropdown menu={{ items: menuItems }}><Button type="text"><Avatar size="small" style={{ background: '#0f6b87' }}>{user?.full_name?.slice(0, 1) || '水'}</Avatar> {user?.full_name || user?.username}</Button></Dropdown>
      </Space></div>}
      contentStyle={{ margin: 0, padding: 0 }}
    >
      <Content className="console-content">{children}</Content>
    </ProLayout>
    <ChangePasswordModal open={passwordOpen} onClose={() => setPasswordOpen(false)} />
  </>;
}

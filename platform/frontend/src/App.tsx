import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { LoginPage } from './auth/LoginPage';
import { useAuth } from './auth/AuthProvider';
import { useSite } from './sites/SiteProvider';
import { AppLayout } from './layouts/AppLayout';
import { OverviewPage } from './pages/overview/OverviewPage';
import { AlarmsPage } from './pages/alarms/AlarmsPage';
import { MonitoringPage } from './pages/monitoring/MonitoringPage';
import { KnowledgePage } from './pages/knowledge/KnowledgePage';
import { PageHeader } from './components/PageChrome';

function ProtectedRoutes() {
  const { user, loading } = useAuth();
  const { loading: sitesLoading } = useSite();
  const navigate = useNavigate();
  const location = useLocation();
  if (loading || sitesLoading) return <div className="boot-screen">正在恢复平台会话…</div>;
  if (!user) return <LoginPage />;
  return <AppLayout pathname={location.pathname} onNavigate={navigate}><Routes>
    <Route path="/" element={<Navigate to="/overview" replace />} />
    <Route path="/overview" element={<OverviewPage />} />
    <Route path="/alarms" element={<AlarmsPage />} />
    <Route path="/monitoring/rain" element={<MonitoringPage kind="rain" />} />
    <Route path="/monitoring/safety" element={<MonitoringPage kind="safety" />} />
    <Route path="/knowledge" element={<KnowledgePage />} />
    <Route path="*" element={<PageHeader title="模块迁移中" description="该业务模块将按迁移计划接入 React 控制台，旧平台入口仍可使用。" />} />
  </Routes></AppLayout>;
}

export function App() { return <Routes><Route path="*" element={<ProtectedRoutes />} /></Routes>; }

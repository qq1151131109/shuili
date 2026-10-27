import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Result } from 'antd';
import { LoginPage } from './auth/LoginPage';
import { useAuth } from './auth/AuthProvider';
import { useSite } from './sites/SiteProvider';
import { AppLayout } from './layouts/AppLayout';
import { OverviewPage } from './pages/overview/OverviewPage';
import { AlarmsPage } from './pages/alarms/AlarmsPage';
import { MonitoringPage } from './pages/monitoring/MonitoringPage';
import { KnowledgePage } from './pages/knowledge/KnowledgePage';
import { MatrixPage } from './pages/remaining/RemainingPages';
import { AssistantPage } from './pages/assistant/AssistantPage';
import { ManagementPage } from './pages/management/ManagementPage';
import { ForecastPage } from './pages/forecast/ForecastPage';
import { GisPage } from './pages/gis/GisPage';
import { TwinPage } from './pages/twin/TwinPage';
import { OperationsPage } from './pages/operations/OperationsPage';
import { ReportsPage } from './pages/reports/ReportsPage';
import { RiskPage } from './pages/risk/RiskPage';
import { DikePage } from './pages/dike/DikePage';
import { InspectionPage } from './pages/inspection/InspectionPage';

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
    <Route path="/matrix" element={<MatrixPage />} />
    <Route path="/risk" element={<RiskPage />} />
    <Route path="/dike" element={<DikePage />} />
    <Route path="/operations" element={<OperationsPage />} />
    <Route path="/forecast" element={<ForecastPage />} />
    <Route path="/management" element={<ManagementPage />} />
    <Route path="/assistant" element={<AssistantPage />} />
    <Route path="/reports" element={<ReportsPage />} />
    <Route path="/gis" element={<GisPage />} />
    <Route path="/twin" element={<TwinPage />} />
    <Route path="/inspection" element={<InspectionPage />} />
    <Route path="*" element={<Result status="404" title="页面不存在" subTitle="请从左侧导航选择已接入的业务模块。" />} />
  </Routes></AppLayout>;
}

export function App() { return <Routes><Route path="*" element={<ProtectedRoutes />} /></Routes>; }

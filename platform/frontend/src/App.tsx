import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Result } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { api } from './api/client';
import { LoginPage } from './auth/LoginPage';
import { useAuth } from './auth/AuthProvider';
import { consoleHomePath } from './auth/homeRoute';
import { useSite } from './sites/SiteProvider';
import { AppLayout } from './layouts/AppLayout';
import { ErrorBoundary } from './components/ErrorBoundary';

const OverviewPage = lazy(() => import('./pages/overview/OverviewPage').then((m) => ({ default: m.OverviewPage })));
const AlarmsPage = lazy(() => import('./pages/alarms/AlarmsPage').then((m) => ({ default: m.AlarmsPage })));
const MonitoringPage = lazy(() => import('./pages/monitoring/MonitoringPage').then((m) => ({ default: m.MonitoringPage })));
const KnowledgePage = lazy(() => import('./pages/knowledge/KnowledgePage').then((m) => ({ default: m.KnowledgePage })));
const MatrixPage = lazy(() => import('./pages/matrix/MatrixPage').then((m) => ({ default: m.MatrixPage })));
const ManagementPage = lazy(() => import('./pages/management/ManagementPage').then((m) => ({ default: m.ManagementPage })));
const ForecastPage = lazy(() => import('./pages/forecast/ForecastPage').then((m) => ({ default: m.ForecastPage })));
const GisPage = lazy(() => import('./pages/gis/GisPage').then((m) => ({ default: m.GisPage })));
const TwinPage = lazy(() => import('./pages/twin/TwinPage').then((m) => ({ default: m.TwinPage })));
const TwinScreenPage = lazy(() => import('./pages/twin/TwinScreenPage').then((m) => ({ default: m.TwinScreenPage })));
const VideoGaugePage = lazy(() => import('./pages/video-gauge/VideoGaugePage').then((m) => ({ default: m.VideoGaugePage })));
const OperationsPage = lazy(() => import('./pages/operations/OperationsPage').then((m) => ({ default: m.OperationsPage })));
const EngineeringProfilePage = lazy(() => import('./pages/profile/EngineeringProfilePage').then((m) => ({ default: m.EngineeringProfilePage })));
const MeetingPage = lazy(() => import('./pages/meeting/MeetingPage').then((m) => ({ default: m.MeetingPage })));
const ReportsPage = lazy(() => import('./pages/reports/ReportsPage').then((m) => ({ default: m.ReportsPage })));
const RiskPage = lazy(() => import('./pages/risk/RiskPage').then((m) => ({ default: m.RiskPage })));
const DikePage = lazy(() => import('./pages/dike/DikePage').then((m) => ({ default: m.DikePage })));
const InspectionPage = lazy(() => import('./pages/inspection/InspectionPage').then((m) => ({ default: m.InspectionPage })));
const InspectionSetupPage = lazy(() => import('./pages/inspection/InspectionSetupPage').then((m) => ({ default: m.InspectionSetupPage })));
const SettingsPage = lazy(() => import('./pages/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const ExtensionCenterPage = lazy(() => import('./pages/aiextensions/ExtensionCenterPage').then((m) => ({ default: m.ExtensionCenterPage })));
const UsersPage = lazy(() => import('./pages/admin/UsersPage').then((m) => ({ default: m.UsersPage })));
const AuditPage = lazy(() => import('./pages/admin/AuditPage').then((m) => ({ default: m.AuditPage })));
const SystemPage = lazy(() => import('./pages/system/SystemPage').then((m) => ({ default: m.SystemPage })));
const GatePage = lazy(() => import('./pages/monitoring/ExtensionsPage').then((m) => ({ default: m.GatePage })));
const WeatherPage = lazy(() => import('./pages/monitoring/ExtensionsPage').then((m) => ({ default: m.WeatherPage })));
const TermitePage = lazy(() => import('./pages/termite/TermitePage').then((m) => ({ default: m.TermitePage })));
const IntrusionPage = lazy(() => import('./pages/intrusion/IntrusionPage').then((m) => ({ default: m.IntrusionPage })));
const QualityPage = lazy(() => import('./pages/monitoring/ExtensionsPage').then((m) => ({ default: m.QualityPage })));
const RegistryPage = lazy(() => import('./pages/registry/RegistryPages').then((m) => ({ default: m.RegistryPage })));
const SafetyArchivePage = lazy(() => import('./pages/registry/RegistryPages').then((m) => ({ default: m.SafetyArchivePage })));
const DangerousPage = lazy(() => import('./pages/dam-condition/DamConditionPages').then((m) => ({ default: m.DangerousPage })));
const DecommissionPage = lazy(() => import('./pages/dam-condition/DamConditionPages').then((m) => ({ default: m.DecommissionPage })));
const SupervisionPage = lazy(() => import('./pages/supervision/SupervisionPage').then((m) => ({ default: m.SupervisionPage })));
const AssessmentPage = lazy(() => import('./pages/assessment/AssessmentPage').then((m) => ({ default: m.AssessmentPage })));
const DevicesPage = lazy(() => import('./pages/devices/DevicesPages').then((m) => ({ default: m.DevicesPage })));
const StationsIngestPage = lazy(() => import('./pages/devices/DevicesPages').then((m) => ({ default: m.StationsIngestPage })));
const DeviceConfigPage = lazy(() => import('./pages/devices/DeviceConfigPage').then((m) => ({ default: m.DeviceConfigPage })));
const ReportingPage = lazy(() => import('./pages/devices/DevicesPages').then((m) => ({ default: m.ReportingPage })));
const RejectedPage = lazy(() => import('./pages/devices/DevicesPages').then((m) => ({ default: m.RejectedPage })));
const VideoChannelsPage = lazy(() => import('./pages/devices/DevicesPages').then((m) => ({ default: m.VideoChannelsPage })));
const BriefingPage = lazy(() => import('./pages/forecast/BriefingPage').then((m) => ({ default: m.BriefingPage })));
const RainCapacityPage = lazy(() => import('./pages/forecast/ForecastExtensions').then((m) => ({ default: m.RainCapacityPage })));
const ForecastWatchPage = lazy(() => import('./pages/forecast/ForecastExtensions').then((m) => ({ default: m.ForecastWatchPage })));
const InversionPage = lazy(() => import('./pages/forecast/ForecastExtensions').then((m) => ({ default: m.InversionPage })));
const DamBreakPage = lazy(() => import('./pages/dambreak/DamBreakPage').then((m) => ({ default: m.DamBreakPage })));
const DispatchPage = lazy(() => import('./pages/dispatch/DispatchPage').then((m) => ({ default: m.DispatchPage })));
const DutyPage = lazy(() => import('./pages/duty/DutyPage').then((m) => ({ default: m.DutyPage })));
const EmergencyPage = lazy(() => import('./pages/emergency/EmergencyPage').then((m) => ({ default: m.EmergencyPage })));
const SupplyPage = lazy(() => import('./pages/supply/SupplyPage').then((m) => ({ default: m.SupplyPage })));
const PortfolioPage = lazy(() => import('./pages/portfolio/PortfolioPage').then((m) => ({ default: m.PortfolioPage })));
type AppMeta = { twin_app?: boolean };

/**
 * 登录后的默认入口是三维大屏。没有可用水库或本包没带 /twin-app/ 产物时回控制台首页，
 * 免得默认入口落在一个点不动就会死住的提示页上。
 */
function LandingRedirect() {
  const { user } = useAuth();
  const { siteId } = useSite();
  const meta = useQuery({ queryKey: ['app-meta'], queryFn: () => api<AppMeta>('/api/meta'), staleTime: 300_000 });
  if (meta.isLoading) return <div className="boot-screen">正在进入三维大屏…</div>;
  // meta 拉取失败时按「无孪生产物」处理：默认入口直接回控制台，不要落在大屏 15 秒超时页
  const canUseTwin = Boolean(siteId) && meta.isSuccess && meta.data?.twin_app !== false;
  return <Navigate to={canUseTwin ? '/twin-screen' : consoleHomePath(user?.role)} replace />;
}

function ProtectedRoutes() {
  const { user, loading } = useAuth();
  const { loading: sitesLoading } = useSite();
  const navigate = useNavigate();
  const location = useLocation();
  if (loading || sitesLoading) return <div className="boot-screen">正在恢复平台会话…</div>;
  if (!user) return <LoginPage />;
  // `/` 是登录后的默认入口，默认进全屏三维；控制台从大屏的「返回后台」或控制台路由进。
  if (location.pathname === '/') return <LandingRedirect />;
  if (location.pathname === '/meeting') return <ErrorBoundary><Suspense fallback={<div className="boot-screen">正在加载会商视图…</div>}><MeetingPage /></Suspense></ErrorBoundary>;
  // 数字孪生大屏脱离控制台外壳：整屏只有三维画面，返回后台在场景自带的 HUD 头里。
  if (location.pathname === '/twin-screen') return <ErrorBoundary><Suspense fallback={<div className="boot-screen">正在加载三维大屏…</div>}><TwinScreenPage /></Suspense></ErrorBoundary>;
  return (
    <AppLayout pathname={location.pathname} onNavigate={navigate}>
      <ErrorBoundary>
        <Suspense fallback={<div className="boot-screen">正在加载模块…</div>}>
          <Routes>
            <Route path="/overview" element={<OverviewPage />} />
            <Route path="/alarms" element={<AlarmsPage />} />
            <Route path="/duty" element={<DutyPage />} />
            <Route path="/emergency" element={<EmergencyPage />} />
            <Route path="/monitoring/rain" element={<MonitoringPage kind="rain" />} />
            <Route path="/monitoring/safety" element={<MonitoringPage kind="safety" />} />
            <Route path="/monitoring/gate" element={<GatePage />} />
            <Route path="/monitoring/termite" element={<TermitePage />} />
            <Route path="/monitoring/intrusion" element={<IntrusionPage />} />
            <Route path="/monitoring/weather" element={<WeatherPage />} />
            <Route path="/monitoring/quality" element={<QualityPage />} />
            <Route path="/registry" element={<RegistryPage />} />
            <Route path="/capacity" element={<EngineeringProfilePage initialTab="capacity" />} />
            <Route path="/appraisal" element={<SafetyArchivePage tab="appraisal" />} />
            <Route path="/dangerous" element={<DangerousPage />} />
            <Route path="/reinforcement" element={<SafetyArchivePage tab="reinforcement" />} />
            <Route path="/safety-archive" element={<SafetyArchivePage />} />
            <Route path="/decommission" element={<DecommissionPage />} />
            <Route path="/supervision" element={<SupervisionPage />} />
            <Route path="/assessment" element={<AssessmentPage />} />
            <Route path="/devices" element={<DevicesPage />} />
            <Route path="/devices/config" element={<DeviceConfigPage />} />
            <Route path="/devices/stations" element={<StationsIngestPage tab="stations" />} />
            <Route path="/devices/reporting" element={<ReportingPage />} />
            <Route path="/devices/rejected" element={<RejectedPage />} />
            <Route path="/devices/video" element={<VideoChannelsPage />} />
            <Route path="/devices/ingest" element={<StationsIngestPage tab="ingest" />} />
            <Route path="/forecast/briefing" element={<BriefingPage />} />
            <Route path="/duty/briefing" element={<BriefingPage />} />
            <Route path="/forecast/capacity" element={<RainCapacityPage />} />
            <Route path="/forecast/watch" element={<ForecastWatchPage />} />
            <Route path="/forecast/inversion" element={<InversionPage />} />
            <Route path="/forecast/dambreak" element={<DamBreakPage />} />
            <Route path="/dispatch" element={<DispatchPage />} />
            <Route path="/supply" element={<SupplyPage />} />
            <Route path="/multi-site" element={<PortfolioPage />} />
            <Route path="/knowledge" element={<KnowledgePage />} />
            <Route path="/matrix" element={<MatrixPage />} />
            <Route path="/risk" element={<RiskPage />} />
            <Route path="/dike" element={<DikePage />} />
            <Route path="/operations" element={<OperationsPage />} />
            <Route path="/profile" element={<EngineeringProfilePage />} />
            <Route path="/forecast" element={<ForecastPage />} />
            <Route path="/management" element={<ManagementPage />} />
            <Route path="/reports" element={<ReportsPage />} />
            <Route path="/gis" element={<GisPage />} />
            <Route path="/twin" element={<TwinPage />} />
            <Route path="/video-gauge" element={<VideoGaugePage />} />
            <Route path="/inspection" element={<InspectionPage />} />
            <Route path="/inspection/setup" element={<InspectionSetupPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/ai-extensions" element={<ExtensionCenterPage />} />
            <Route path="/users" element={<UsersPage />} />
            <Route path="/audit" element={<AuditPage />} />
            <Route path="/system" element={<SystemPage />} />
            <Route path="*" element={<Result status="404" title="页面不存在" subTitle="请从左侧导航选择已接入的业务模块。" />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </AppLayout>
  );
}

export function App() {
  return <Routes><Route path="*" element={<ProtectedRoutes />} /></Routes>;
}

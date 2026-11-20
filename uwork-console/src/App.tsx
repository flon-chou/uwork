// 路由表（platform.md §1.2 信息架构占位）：登录页 + 布局内各业务页（Task 4~15 填充）。

import {Navigate, Route, Routes} from 'react-router';
import AdminLayout from './layout/AdminLayout';
import Login from './pages/Login';
import PlaceholderPage from './pages/PlaceholderPage';
import CapabilitiesPage from './pages/catalog/CapabilitiesPage';
import ExpertsPage from './pages/expert/ExpertsPage';
import ChannelsPage from './pages/model/ChannelsPage';
import OverlayPage from './pages/model/OverlayPage';
import PricesPage from './pages/model/PricesPage';
import TimeBandsPage from './pages/model/TimeBandsPage';
import PlansPage from './pages/plan/PlansPage';
import TrialPlanPage from './pages/plan/TrialPlanPage';
import AuthConfigPage from './pages/authconfig/AuthConfigPage';
import EmailConfigPage from './pages/platform/EmailConfigPage';
import ExpertImportPage from './pages/migration/ExpertImportPage';
import OrgMigrationPage from './pages/migration/OrgMigrationPage';
import ReconcilePage from './pages/reconcile/ReconcilePage';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login onSuccess={() => window.location.assign('/')} />} />
      <Route element={<AdminLayout />}>
        <Route path="/catalog" element={<CapabilitiesPage />} />
        <Route path="/experts" element={<ExpertsPage />} />
        <Route path="/model/channels" element={<ChannelsPage />} />
        <Route path="/model/overlays" element={<OverlayPage />} />
        <Route path="/model/prices" element={<PricesPage />} />
        <Route path="/model/time-bands" element={<TimeBandsPage />} />
        <Route path="/plan" element={<PlansPage />} />
        <Route path="/plan/trial" element={<TrialPlanPage />} />
        <Route path="/auth-config" element={<AuthConfigPage />} />
        <Route
          path="/accounts"
          element={<PlaceholderPage title="运营账号管理" note="US-PLT-18（P1），阶段 3 不实施。" />}
        />
        <Route path="/platform/email" element={<EmailConfigPage />} />
        <Route
          path="/orgs"
          element={<PlaceholderPage title="组织视图" note="组织域阶段 4 落地（US-ENT）。" />}
        />
        <Route path="/orgs/migration" element={<OrgMigrationPage />} />
        <Route path="/migration/experts" element={<ExpertImportPage />} />
        <Route
          path="/audit"
          element={
            <PlaceholderPage
              title="审计与报表"
              note="US-PLT-15（P1）不实施；对账看板（US-PLT-16 运营半边）在 /reconcile。"
            />
          }
        />
        <Route path="/reconcile" element={<ReconcilePage />} />
        <Route path="/" element={<Navigate to="/catalog" replace />} />
      </Route>
      <Route path="*" element={<Navigate to="/catalog" replace />} />
    </Routes>
  );
}

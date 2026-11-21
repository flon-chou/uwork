// 路由表（console-ui.md §2/§5.2）：登录页 + 布局壳内平台运营域各业务页（按域 React.lazy 分包）
// + 概览域首页（/ 重定向）。企业管理域路由阶段4登记后接入（§5.2 企业 IA）。

import {Spin, theme} from 'antd';
import {Suspense, lazy} from 'react';
import {Navigate, Route, Routes} from 'react-router';
import AdminLayout from './layout/AdminLayout';
import Login from './domains/platform/Login';

function SuspenseFallback() {
  const {token} = theme.useToken();
  return (
    <div style={{display: 'flex', justifyContent: 'center', paddingTop: token.marginXXL}}>
      <Spin />
    </div>
  );
}

const CapabilitiesPage = lazy(() => import('./domains/platform/catalog/CapabilitiesPage'));
const ExpertsPage = lazy(() => import('./domains/platform/expert/ExpertsPage'));
const ChannelsPage = lazy(() => import('./domains/platform/model/ChannelsPage'));
const OverlayPage = lazy(() => import('./domains/platform/model/OverlayPage'));
const PricesPage = lazy(() => import('./domains/platform/model/PricesPage'));
const TimeBandsPage = lazy(() => import('./domains/platform/model/TimeBandsPage'));
const PlansPage = lazy(() => import('./domains/platform/plan/PlansPage'));
const TrialPlanPage = lazy(() => import('./domains/platform/plan/TrialPlanPage'));
const AuthConfigPage = lazy(() => import('./domains/platform/authconfig/AuthConfigPage'));
const EmailConfigPage = lazy(() => import('./domains/platform/platform/EmailConfigPage'));
const ExpertImportPage = lazy(() => import('./domains/platform/migration/ExpertImportPage'));
const OrgMigrationPage = lazy(() => import('./domains/platform/migration/OrgMigrationPage'));
const ReconcilePage = lazy(() => import('./domains/platform/reconcile/ReconcilePage'));
const OverviewPage = lazy(() => import('./domains/platform/overview/OverviewPage'));
const PlaceholderPage = lazy(() => import('./domains/platform/PlaceholderPage'));

export default function App() {
  return (
    <Suspense fallback={<SuspenseFallback />}>
      <Routes>
        <Route path="/login" element={<Login onSuccess={() => window.location.assign('/overview')} />} />
        <Route element={<AdminLayout />}>
          <Route path="/overview" element={<OverviewPage />} />
          <Route path="/catalog" element={<CapabilitiesPage />} />
          <Route path="/experts" element={<ExpertsPage />} />
          <Route path="/model/channels" element={<ChannelsPage />} />
          <Route path="/model/overlays" element={<OverlayPage />} />
          <Route path="/model/prices" element={<PricesPage />} />
          <Route path="/model/time-bands" element={<TimeBandsPage />} />
          <Route path="/plan" element={<PlansPage />} />
          <Route path="/plan/trial" element={<TrialPlanPage />} />
          <Route path="/auth-config" element={<AuthConfigPage />} />
          <Route path="/accounts" element={<PlaceholderPage title="运营账号管理" note="运营账号管理为后续迭代计划项，本阶段不实施。" />} />
          <Route path="/platform/email" element={<EmailConfigPage />} />
          <Route path="/orgs" element={<PlaceholderPage title="组织视图" note="组织域功能按阶段 4 计划落地（企业域）。" />} />
          <Route path="/orgs/migration" element={<OrgMigrationPage />} />
          <Route path="/migration/experts" element={<ExpertImportPage />} />
          <Route path="/audit" element={<PlaceholderPage title="审计与报表" note="审计报表为后续迭代计划项；对账看板在 /reconcile。" />} />
          <Route path="/reconcile" element={<ReconcilePage />} />
          <Route path="/" element={<Navigate to="/overview" replace />} />
        </Route>
        <Route path="*" element={<Navigate to="/overview" replace />} />
      </Routes>
    </Suspense>
  );
}

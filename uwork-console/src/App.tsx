// 路由表（console-ui.md §2/§5.2 双入口）：企业入口 /login（公共登录方式）与运营入口 /ops/login
//（运营登录端点）各自登录；布局壳内运营页统一挂 /ops 前缀、企业页维持 /ent*（按域 React.lazy 分包）。
// 旧无前缀运营路由删除不留兼容；/ 与未匹配路径按已持有的域令牌回落（EntryRedirect）。

import {Spin, theme} from 'antd';
import {Suspense, lazy} from 'react';
import {Navigate, Route, Routes} from 'react-router';
import {accessToken} from './api/http';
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
const IneffectivenessPage = lazy(
  () => import('./domains/platform/ineffectiveness/IneffectivenessPage'),
);
const OverviewPage = lazy(() => import('./domains/platform/overview/OverviewPage'));
const AccountsPage = lazy(() => import('./domains/platform/accounts/AccountsPage'));
const PlaceholderPage = lazy(() => import('./domains/platform/PlaceholderPage'));
// 企业管理域（console-ui §5.2 四组；阶段 4 T12）
const EnterpriseWorkspacePage = lazy(() => import('./domains/enterprise/workspace/WorkspacePage'));
const EnterpriseMembersPage = lazy(() => import('./domains/enterprise/members/MembersPage'));
const EnterpriseQuotaPage = lazy(() => import('./domains/enterprise/quota/QuotaPage'));
const EnterprisePolicyPage = lazy(() => import('./domains/enterprise/policy/PolicyPage'));
const EnterpriseSpacesPage = lazy(() => import('./domains/enterprise/spaces/SpacesPage'));
const EnterprisePlanPage = lazy(() => import('./domains/enterprise/plan/OrgPlanPage'));

/** 根路径与未匹配路径的回落：有运营域令牌→运营概览，否则有企业域令牌→企业工作台，否则企业入口登录页。 */
export function EntryRedirect() {
  if (accessToken('ops')) {
    return <Navigate to="/ops/overview" replace />;
  }
  if (accessToken('user')) {
    return <Navigate to="/ent" replace />;
  }
  return <Navigate to="/login" replace />;
}

export default function App() {
  return (
    <Suspense fallback={<SuspenseFallback />}>
      <Routes>
        <Route
          path="/login"
          element={<Login variant="enterprise" onSuccess={() => window.location.assign('/ent')} />}
        />
        <Route
          path="/ops/login"
          element={<Login variant="ops" onSuccess={() => window.location.assign('/ops/overview')} />}
        />
        <Route element={<AdminLayout />}>
          <Route path="/ops" element={<Navigate to="/ops/overview" replace />} />
          <Route path="/ops/overview" element={<OverviewPage />} />
          <Route path="/ops/catalog" element={<CapabilitiesPage />} />
          <Route path="/ops/experts" element={<ExpertsPage />} />
          <Route path="/ops/model/channels" element={<ChannelsPage />} />
          <Route path="/ops/model/overlays" element={<OverlayPage />} />
          <Route path="/ops/model/prices" element={<PricesPage />} />
          <Route path="/ops/model/time-bands" element={<TimeBandsPage />} />
          <Route path="/ops/plan" element={<PlansPage />} />
          <Route path="/ops/plan/trial" element={<TrialPlanPage />} />
          <Route path="/ops/auth-config" element={<AuthConfigPage />} />
          <Route path="/ops/accounts" element={<AccountsPage />} />
          <Route path="/ops/platform/email" element={<EmailConfigPage />} />
          <Route path="/ops/orgs/migration" element={<OrgMigrationPage />} />
          <Route path="/ops/migration/experts" element={<ExpertImportPage />} />
          <Route path="/ops/audit" element={<PlaceholderPage title="审计与报表" note="审计报表为后续迭代计划项；对账看板在 /ops/reconcile。" />} />
          <Route path="/ops/reconcile" element={<ReconcilePage />} />
          <Route path="/ops/ineffectiveness" element={<IneffectivenessPage />} />
          <Route path="/ent" element={<EnterpriseWorkspacePage />} />
          <Route path="/ent/members" element={<EnterpriseMembersPage />} />
          <Route path="/ent/quota" element={<EnterpriseQuotaPage />} />
          <Route path="/ent/policy" element={<EnterprisePolicyPage />} />
          <Route path="/ent/spaces" element={<EnterpriseSpacesPage />} />
          <Route path="/ent/plan" element={<EnterprisePlanPage />} />
        </Route>
        <Route path="/" element={<EntryRedirect />} />
        <Route path="*" element={<EntryRedirect />} />
      </Routes>
    </Suspense>
  );
}

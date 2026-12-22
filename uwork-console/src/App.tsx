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

const CapabilityMarketPage = lazy(() => import('./domains/platform/capability/CapabilityMarketPage'));
const CapabilityCategoryPage = lazy(
  () => import('./domains/platform/capability/CapabilityCategoryPage'),
);
// 技能在线编辑器（§7.4：草稿文件树＋Monaco 编辑/预览＋revert＋发布闸）
const SkillEditorPage = lazy(
  () => import('./domains/platform/capability/SkillEditorPage'),
);
const ExpertsPage = lazy(() => import('./domains/platform/expert/ExpertsPage'));
const ChannelsPage = lazy(() => import('./domains/platform/model/ChannelsPage'));
const ModelsPage = lazy(() => import('./domains/platform/model/ModelsPage'));
const PlansPage = lazy(() => import('./domains/platform/plan/PlansPage'));
const SystemSettingsPage = lazy(() => import('./domains/platform/settings/SystemSettingsPage'));
const AuthConfigPage = lazy(() => import('./domains/platform/authconfig/AuthConfigPage'));
const EmailConfigPage = lazy(() => import('./domains/platform/platform/EmailConfigPage'));
const BillingSettingsPage = lazy(
  () => import('./domains/platform/settings/BillingSettingsPage'),
);
const ModelDefaultsPage = lazy(
  () => import('./domains/platform/settings/ModelDefaultsPage'),
);
const ExpertImportPage = lazy(() => import('./domains/platform/migration/ExpertImportPage'));
const OrgMigrationPage = lazy(() => import('./domains/platform/migration/OrgMigrationPage'));
const ReconcilePage = lazy(() => import('./domains/platform/reconcile/ReconcilePage'));
const IneffectivenessPage = lazy(
  () => import('./domains/platform/ineffectiveness/IneffectivenessPage'),
);
const OverviewPage = lazy(() => import('./domains/platform/overview/OverviewPage'));
const AccountsPage = lazy(() => import('./domains/platform/accounts/AccountsPage'));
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
          <Route path="/ops/capability-market" element={<CapabilityMarketPage />} />
          <Route path="/ops/capability-market/skills/:id/edit" element={<SkillEditorPage />} />
          <Route path="/ops/capability-categories" element={<CapabilityCategoryPage />} />
          <Route path="/ops/experts" element={<ExpertsPage />} />
          <Route path="/ops/model/channels" element={<ChannelsPage />} />
          <Route path="/ops/models" element={<ModelsPage />} />
          <Route path="/ops/plan" element={<PlansPage />} />
          <Route path="/ops/settings" element={<SystemSettingsPage />}>
            <Route index element={<Navigate to="/ops/settings/auth" replace />} />
            <Route path="auth" element={<AuthConfigPage />} />
            <Route path="mail" element={<EmailConfigPage />} />
            <Route path="billing" element={<BillingSettingsPage />} />
            <Route path="model-defaults" element={<ModelDefaultsPage />} />
            <Route path="*" element={<Navigate to="/ops/settings/auth" replace />} />
          </Route>
          <Route path="/ops/accounts" element={<AccountsPage />} />
          <Route path="/ops/orgs/migration" element={<OrgMigrationPage />} />
          <Route path="/ops/migration/experts" element={<ExpertImportPage />} />
          <Route path="/ops/reconcile" element={<ReconcilePage />} />
          <Route path="/ops/ineffectiveness" element={<IneffectivenessPage />} />
          <Route path="/ops/*" element={<EntryRedirect />} />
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

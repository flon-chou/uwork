// 路由表（platform.md §1.2 信息架构占位）：登录页 + 布局内各业务页（Task 4~15 填充）。

import {Navigate, Route, Routes} from 'react-router';
import AdminLayout from './layout/AdminLayout';
import Login from './pages/Login';
import PlaceholderPage from './pages/PlaceholderPage';
import CapabilitiesPage from './pages/catalog/CapabilitiesPage';
import ExpertsPage from './pages/expert/ExpertsPage';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login onSuccess={() => window.location.assign('/')} />} />
      <Route element={<AdminLayout />}>
        <Route path="/catalog" element={<CapabilitiesPage />} />
        <Route path="/experts" element={<ExpertsPage />} />
        <Route path="/model/channels" element={<PlaceholderPage title="渠道管理" />} />
        <Route path="/model/overlays" element={<PlaceholderPage title="能力与默认档" />} />
        <Route path="/model/prices" element={<PlaceholderPage title="价格与倍率" />} />
        <Route path="/model/time-bands" element={<PlaceholderPage title="分时计价" />} />
        <Route path="/plan" element={<PlaceholderPage title="套餐与版本" />} />
        <Route path="/auth-config" element={<PlaceholderPage title="登录与注册配置" />} />
        <Route
          path="/accounts"
          element={<PlaceholderPage title="运营账号管理" note="US-PLT-18（P1），阶段 3 不实施。" />}
        />
        <Route path="/platform/email" element={<PlaceholderPage title="邮件服务配置" />} />
        <Route
          path="/orgs"
          element={<PlaceholderPage title="组织视图" note="组织域阶段 4 落地（US-ENT）。" />}
        />
        <Route path="/orgs/migration" element={<PlaceholderPage title="组织迁入工具" />} />
        <Route path="/migration/experts" element={<PlaceholderPage title="旧智能体定义导入" />} />
        <Route
          path="/audit"
          element={<PlaceholderPage title="审计与报表" note="US-PLT-15（P1），阶段 3 不实施。" />}
        />
        <Route path="/" element={<Navigate to="/catalog" replace />} />
      </Route>
      <Route path="*" element={<Navigate to="/catalog" replace />} />
    </Routes>
  );
}

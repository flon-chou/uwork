// 协同配置路由壳（console-ui.md §5.7）：侧栏单入口，页内 Tab 状态以 URL 为真源。

import {Tabs} from 'antd';
import {Navigate, Route, Routes, useLocation, useNavigate} from 'react-router';
import PageHeader from '@/components/PageHeader';
import AuthConfigPage from '@/domains/platform/authconfig/AuthConfigPage';
import EmailConfigPage from '@/domains/platform/platform/EmailConfigPage';

const TAB_ITEMS = [
  {key: 'auth', label: '登录与注册'},
  {key: 'mail', label: '邮件服务'},
];

export default function CollaborationConfigPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const activeTab = /\/mail\/?$/.test(location.pathname) ? 'mail' : 'auth';

  return (
    <>
      <PageHeader
        title="协同配置"
        description="平台级登录注册与邮件服务配置；两类配置独立保存、独立生效"
      />
      <Tabs
        activeKey={activeTab}
        onChange={key => navigate(`/ops/collaboration/${key}`)}
        items={TAB_ITEMS}
      />
      <Routes>
        <Route index element={<Navigate to="auth" replace />} />
        <Route path="auth" element={<AuthConfigPage />} />
        <Route path="mail" element={<EmailConfigPage />} />
        <Route path="*" element={<Navigate to="/ops/collaboration/auth" replace />} />
      </Routes>
    </>
  );
}

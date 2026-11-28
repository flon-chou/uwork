// 系统配置路由壳（console-ui.md §5.7）：单一 h1，桌面二级导航，窄屏 Segmented，URL 为状态真源。

import {Button, Flex, Grid, Segmented, theme} from 'antd';
import {Navigate, Route, Routes, useLocation, useNavigate} from 'react-router';
import PageHeader from '@/components/PageHeader';
import AuthConfigPage from '@/domains/platform/authconfig/AuthConfigPage';
import EmailConfigPage from '@/domains/platform/platform/EmailConfigPage';

const NAV_ITEMS = [
  {key: 'auth', label: '登录与注册'},
  {key: 'mail', label: '邮件服务'},
] as const;

export default function CollaborationConfigPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const {token} = theme.useToken();
  const screens = Grid.useBreakpoint();
  const compact = !screens.md;
  const activeKey = /\/mail\/?$/.test(location.pathname) ? 'mail' : 'auth';
  const content = (
    <Routes>
      <Route index element={<Navigate to="auth" replace />} />
      <Route path="auth" element={<AuthConfigPage />} />
      <Route path="mail" element={<EmailConfigPage />} />
      <Route path="*" element={<Navigate to="/ops/collaboration/auth" replace />} />
    </Routes>
  );

  return (
    <>
      <PageHeader title="系统配置" />
      {compact ? (
        <>
          <Segmented
            aria-label="系统配置移动导航"
            value={activeKey}
            onChange={key => navigate(`/ops/collaboration/${key}`)}
            options={NAV_ITEMS.map(item => ({label: item.label, value: item.key}))}
            style={{marginBottom: token.marginLG}}
          />
          {content}
        </>
      ) : (
        <Flex gap={token.marginLG} align="flex-start">
          <nav aria-label="系统配置导航" style={{flex: 'none', inlineSize: 200}}>
            <Flex vertical gap={token.marginXS}>
              {NAV_ITEMS.map(item => (
                <Button
                  key={item.key}
                  type={activeKey === item.key ? 'link' : 'text'}
                  aria-current={activeKey === item.key ? 'page' : undefined}
                  onClick={() => navigate(`/ops/collaboration/${item.key}`)}>
                  {item.label}
                </Button>
              ))}
            </Flex>
          </nav>
          <div style={{flex: 1, minWidth: 0}}>{content}</div>
        </Flex>
      )}
    </>
  );
}

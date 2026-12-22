import {Col, Grid, Menu, Row, Segmented, theme} from 'antd';
import {Outlet, useLocation, useNavigate} from 'react-router';
import PageHeader from '@/components/PageHeader';
import {useThemeMode} from '@/theme/ThemeProvider';

const SECTIONS = [
  {label: '登录与注册', path: '/ops/settings/auth'},
  {label: '邮件服务', path: '/ops/settings/mail'},
  {label: '计费设置', path: '/ops/settings/billing'},
  {label: '默认模型', path: '/ops/settings/model-defaults'},
] as const;

export default function SystemSettingsPage() {
  const {token} = theme.useToken();
  const screens = Grid.useBreakpoint();
  const compact = !screens.md;
  const location = useLocation();
  const navigate = useNavigate();
  const currentPath = location.pathname.replace(/\/+$/, '') || '/';
  // 深色分节导航用 dark token 选中对（O7）：明度由 ThemeProvider 统一解析
  const {resolved} = useThemeMode();

  return (
    <div>
      <PageHeader title="系统设置" description="登录注册与平台服务的配置" />
      <Row gutter={[token.marginLG, token.marginLG]} wrap={compact}>
        <Col
          xs={compact ? 24 : undefined}
          flex={compact ? undefined : '0 0 200px'}
          style={compact ? undefined : {maxWidth: 200}}>
          {compact ? (
            <Segmented
              aria-label="系统设置移动导航"
              value={currentPath}
              onChange={path => navigate(path)}
              options={SECTIONS.map(section => ({label: section.label, value: section.path}))}
              style={{width: '100%'}}
            />
          ) : (
            <nav aria-label="系统设置分节" style={{position: 'sticky', top: 0, width: '100%'}}>
              <Menu
                mode="inline"
                theme={resolved === 'dark' ? 'dark' : 'light'}
                selectedKeys={[currentPath]}
                onClick={({key}) => navigate(key)}
                items={SECTIONS.map(section => ({key: section.path, label: section.label}))}
              />
            </nav>
          )}
        </Col>
        <Col xs={compact ? 24 : undefined} flex="auto" style={{minWidth: 0}}>
          <Outlet />
        </Col>
      </Row>
    </div>
  );
}

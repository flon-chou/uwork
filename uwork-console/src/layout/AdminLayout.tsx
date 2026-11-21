// 管理端布局壳（console-ui.md §5）：浅色 Sider 240＋品牌区＋当前域分组菜单（6 组 IA＋图标，
// label 清 US 编号/P1）＋Header（折叠触发＋面包屑＋主题切换＋用户区）。
// 域切换器仅多域角色可见（企业管理域阶段4落地，当前单域不渲染，§5.1）。
// 前端路由守卫：仅无 token 跳登录（呈现层；越权兜底靠后端鉴权，§2）。

import {
  ApiOutlined,
  AppstoreOutlined,
  AuditOutlined,
  BankOutlined,
  BookOutlined,
  ClockCircleOutlined,
  DashboardOutlined,
  DesktopOutlined,
  ExportOutlined,
  InboxOutlined,
  ImportOutlined,
  LogoutOutlined,
  MailOutlined,
  MoonOutlined,
  ReconciliationOutlined,
  SafetyOutlined,
  StarOutlined,
  SunOutlined,
  SwapOutlined,
  TeamOutlined,
  UserOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import {Avatar, Breadcrumb, Dropdown, Flex, Layout, Menu, Segmented, Switch, theme} from 'antd';
import type {ItemType} from 'antd/es/menu/interface';
import {useMemo} from 'react';
import type {ReactElement} from 'react';
import {Outlet, useLocation, useNavigate} from 'react-router';
import {accessToken, clearToken} from '../api/http';
import {useThemeMode} from '../theme/ThemeProvider';

/** 平台运营域菜单 IA（§5.2：6 组产品逻辑；group label 无 US 编号/P1 标记）。 */
export const PLATFORM_NAV: Array<{group: string; icon: ReactElement; children: Array<{label: string; path: string; icon: ReactElement}>}> = [
  {
    group: '概览',
    icon: <DashboardOutlined />,
    children: [{label: '运营概览', path: '/overview', icon: <DashboardOutlined />}],
  },
  {
    group: '市场供给',
    icon: <AppstoreOutlined />,
    children: [
      {label: '制品目录', path: '/catalog', icon: <InboxOutlined />},
      {label: '专家定义', path: '/experts', icon: <BookOutlined />},
    ],
  },
  {
    group: '模型与计价',
    icon: <ApiOutlined />,
    children: [
      {label: '模型渠道', path: '/model/channels', icon: <ApiOutlined />},
      {label: '能力与默认档', path: '/model/overlays', icon: <StarOutlined />},
      {label: '价格与倍率', path: '/model/prices', icon: <WalletOutlined />},
      {label: '分时计价', path: '/model/time-bands', icon: <ClockCircleOutlined />},
      {label: '套餐与版本', path: '/plan', icon: <BankOutlined />},
      {label: '体验套餐', path: '/plan/trial', icon: <StarOutlined />},
    ],
  },
  {
    group: '账号与访问',
    icon: <SafetyOutlined />,
    children: [
      {label: '登录注册配置', path: '/auth-config', icon: <SafetyOutlined />},
      {label: '运营账号管理', path: '/accounts', icon: <UserOutlined />},
      {label: '邮件服务', path: '/platform/email', icon: <MailOutlined />},
    ],
  },
  {
    group: '治理与账务',
    icon: <AuditOutlined />,
    children: [
      {label: '审计与报表', path: '/audit', icon: <AuditOutlined />},
      {label: '对账看板', path: '/reconcile', icon: <ReconciliationOutlined />},
    ],
  },
  {
    group: '迁移工具',
    icon: <SwapOutlined />,
    children: [
      {label: '旧智能体定义导入', path: '/migration/experts', icon: <ImportOutlined />},
      {label: '组织迁入', path: '/orgs/migration', icon: <TeamOutlined />},
    ],
  },
];

function menuItems(): ItemType[] {
  return PLATFORM_NAV.map(group => ({
    key: group.group,
    icon: group.icon,
    label: group.group,
    children: group.children.map(item => ({
      key: item.path,
      icon: item.icon,
      label: item.label,
    })),
  }));
}

/** 面包屑（域 / 分组 / 页，§5.3）。 */
function breadcrumbTrail(pathname: string): Array<{title: string}> {
  for (const group of PLATFORM_NAV) {
    const hit = group.children.find(item => item.path === pathname);
    if (hit) {
      return [{title: '平台运营'}, {title: group.group}, {title: hit.label}];
    }
  }
  return [{title: '平台运营'}];
}

export default function AdminLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const {mode, resolved, setMode} = useThemeMode();
  const {token} = theme.useToken();

  // 前端路由守卫：无 token 跳登录（非安全边界；会话语义见 T02）
  if (!accessToken()) {
    window.location.assign('/login');
    return null;
  }

  const selectedKeys = useMemo(() => [location.pathname], [location.pathname]);
  const defaultOpen = PLATFORM_NAV.filter(group =>
    group.children.some(item => item.path === location.pathname),
  ).map(group => group.group);

  const themeMenu = {
    items: [
      {key: 'light', icon: <SunOutlined />, label: '浅色'},
      {key: 'dark', icon: <MoonOutlined />, label: '深色'},
      {key: 'system', icon: <DesktopOutlined />, label: '跟随系统'},
    ],
    selectedKeys: [mode],
    onClick: ({key}: {key: string}) => setMode(key as 'light' | 'dark' | 'system'),
  };

  const userMenu = {
    items: [{key: 'logout', icon: <ExportOutlined />, label: '退出登录'}],
    onClick: () => {
      clearToken();
      window.location.assign('/login');
    },
  };

  return (
    <Layout style={{minHeight: '100vh'}}>
      <Layout.Sider width={240} collapsible collapsedWidth={64} theme="light" style={{borderRightWidth: 1, borderRightStyle: 'solid', borderRightColor: token.colorBorderSecondary}}>
        <div style={{padding: token.paddingSM, display: 'flex', alignItems: 'center', gap: token.marginXS}}>
          <span
            style={{
              width: 28,
              height: 28,
              borderRadius: token.borderRadiusSM,
              background: token.colorPrimary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: token.colorTextLightSolid,
              fontWeight: token.fontWeightStrong,
            }}>
            U
          </span>
          <span style={{fontWeight: token.fontWeightStrong, fontSize: token.fontSizeLG}}>UWork 控制台</span>
        </div>
        {/* 域切换器：仅多域角色可见；企业管理域阶段4落地后按 §5.1 渲染 Segmented */}
        <div style={{paddingInline: token.paddingSM, paddingBottom: token.marginSM}}>
          <Segmented
            block
            value="平台运营"
            options={['平台运营']}
            onChange={() => {
              /* 单域锁定：阶段4企业域接入后启用切换 */
            }}
          />
        </div>
        <Menu
          mode="inline"
          items={menuItems()}
          selectedKeys={selectedKeys}
          defaultOpenKeys={defaultOpen}
          onClick={({key}) => navigate(key)}
          style={{borderInlineEnd: 'none'}}
        />
      </Layout.Sider>
      <Layout>
        <Layout.Header
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            paddingInline: token.paddingLG,
            borderBottomWidth: 1,
            borderBottomStyle: 'solid',
            borderBottomColor: token.colorBorderSecondary,
          }}>
          <Breadcrumb items={breadcrumbTrail(location.pathname)} />
          <Flex align="center" gap={token.margin}>
            <Switch
              checkedChildren={<MoonOutlined />}
              unCheckedChildren={<SunOutlined />}
              checked={resolved === 'dark'}
              onChange={checked => setMode(checked ? 'dark' : 'light')}
              aria-label="主题切换（下拉可选跟随系统）"
            />
            <Dropdown menu={themeMenu} placement="bottomRight">
              <span style={{cursor: 'pointer'}}>
                {resolved === 'dark' ? <MoonOutlined /> : <SunOutlined />} 主题
              </span>
            </Dropdown>
            <Dropdown menu={userMenu} placement="bottomRight">
              <Flex align="center" gap={8} style={{cursor: 'pointer'}}>
                <Avatar size="small" icon={<UserOutlined />} />
                <span>平台运营</span>
              </Flex>
            </Dropdown>
          </Flex>
        </Layout.Header>
        <Layout.Content style={{padding: token.paddingLG}}>
          <Outlet />
        </Layout.Content>
      </Layout>
    </Layout>
  );
}

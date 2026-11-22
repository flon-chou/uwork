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
import {useQuery} from '@tanstack/react-query';
import {useEffect, useMemo} from 'react';
import type {ReactElement} from 'react';
import {Outlet, useLocation, useNavigate} from 'react-router';
import {accessToken, ApiRequestError, clearToken, request} from '../api/http';
import {useThemeMode} from '../theme/ThemeProvider';

/** 企业管理域菜单 IA（§5.2：4 组；组织用量与审计不展示——US-ENT-12 P1；
 * member 仅见工作台与空间目录，管理组须 owner/admin）。 */
export const ENTERPRISE_NAV: Array<{group: string; icon: ReactElement; children: Array<{label: string; path: string; icon: ReactElement}>}> = [
  {
    group: '工作台',
    icon: <DashboardOutlined />,
    children: [{label: '组织工作台', path: '/ent', icon: <DashboardOutlined />}],
  },
  {
    group: '成员与额度',
    icon: <TeamOutlined />,
    children: [
      {label: '成员与邀请', path: '/ent/members', icon: <TeamOutlined />},
      {label: '额度管理', path: '/ent/quota', icon: <WalletOutlined />},
    ],
  },
  {
    group: '治理',
    icon: <SafetyOutlined />,
    children: [
      {label: '组织策略', path: '/ent/policy', icon: <SafetyOutlined />},
      {label: '组织空间', path: '/ent/spaces', icon: <BookOutlined />},
    ],
  },
  {
    group: '套餐与用量',
    icon: <BankOutlined />,
    children: [{label: '组织套餐', path: '/ent/plan', icon: <BankOutlined />}],
  },
];

/** 企业域角色门控：member 隐藏管理与套餐组（P-9；入口隐藏＋后端兜底）。 */
export function enterpriseNavForRole(role: string | null | undefined) {
  if (role === 'owner' || role === 'admin') {
    return ENTERPRISE_NAV;
  }
  return ENTERPRISE_NAV.filter(
    group => group.group === '工作台' || group.children.some(c => c.path === '/ent/spaces'),
  ).map(group => ({
    ...group,
    children: group.children.filter(c => c.path === '/ent' || c.path === '/ent/spaces'),
  }));
}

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
      {label: '模型不生效率', path: '/ineffectiveness', icon: <ApiOutlined />},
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

function menuItems(nav: typeof PLATFORM_NAV): ItemType[] {
  return nav.map(group => ({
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
function breadcrumbTrail(pathname: string, nav: typeof PLATFORM_NAV, domain: string): Array<{title: string}> {
  for (const group of nav) {
    const hit = group.children.find(item => item.path === pathname);
    if (hit) {
      return [{title: domain}, {title: group.group}, {title: hit.label}];
    }
  }
  return [{title: domain}];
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

  // 企业域归属/角色（§5.1 域切换：所有账号可见企业管理入口——无归属走开通向导，US-ENT-15）
  const myOrg = useQuery({
    queryKey: ['me-organization'],
    queryFn: () => request<{organization: {id: string} | null; role: string | null}>('/api/v1/me/organization'),
    retry: false,
  });
  // §5.1 域可见性（整改 F-24）：operator＝多域显切换器；单域账号锁定企业管理域——
  // 探测一次 operator 专属端点（403＝非 operator），服务端 403 仍是权限边界，前端门控仅管可见性
  const operatorProbe = useQuery({
    queryKey: ['operator-probe'],
    queryFn: () => request('/api/v1/admin/audit-events?page=0&size=1'),
    retry: false,
  });
  const probeError = operatorProbe.error;
  const lockedByProbe = probeError instanceof ApiRequestError && probeError.problem.status === 403;
  const isOperator =
    operatorProbe.isSuccess || (probeError !== undefined && !lockedByProbe);
  const inEnterprise = location.pathname.startsWith('/ent');
  useEffect(() => {
    if (lockedByProbe && !inEnterprise) {
      navigate('/ent', {replace: true});
    }
  }, [lockedByProbe, inEnterprise, navigate]);
  const domain = inEnterprise ? '企业管理' : '平台运营';
  const nav = inEnterprise
    ? enterpriseNavForRole(myOrg.data?.role)
    : PLATFORM_NAV;

  const selectedKeys = useMemo(() => [location.pathname], [location.pathname]);
  const defaultOpen = nav.filter(group =>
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
        {/* 域切换器（§5.1）：仅多域角色（operator）可见；单域账号锁定企业管理域、不显切换器 */}
        <div style={{paddingInline: token.paddingSM, paddingBottom: token.marginSM}}>
          {isOperator ? (
            <Segmented
              block
              value={domain}
              options={['平台运营', '企业管理']}
              onChange={value => {
                navigate(value === '企业管理' ? '/ent' : '/overview');
              }}
            />
          ) : (
            <Segmented block value="企业管理" options={['企业管理']} disabled />
          )}
        </div>
        <Menu
          mode="inline"
          items={menuItems(nav)}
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
          <Breadcrumb items={breadcrumbTrail(location.pathname, nav, domain)} />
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

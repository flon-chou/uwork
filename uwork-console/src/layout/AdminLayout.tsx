// 管理端布局壳（console-ui.md §5）：浅色 Sider 240＋品牌区＋入口域扁平分组菜单（分组仅标签）
// ＋Header（面包屑＋主题下拉＋用户区）。
// 视觉整改（2026-12-01，参考 WorkDeck 工作台）：品牌区独立成块并加底分隔线；菜单项行高与
// 选中色带全幅铺满侧栏；顶栏只留面包屑与右侧图标区，折叠触发改为骑在侧栏右边框的圆形按钮。
// 双入口（console-ui.md §2；软件设计 §7.10）：布局壳按入口域只渲染所属域菜单——运营入口（/ops*）
// 只渲染平台运营组，企业入口（/ent*）只渲染企业管理组；不设域切换器（两域无互链）。
// 前端路由守卫：当前入口域无令牌即回对应入口登录页（持另一域令牌访问亦同；呈现层，
// 越权兜底靠后端鉴权，§2）。

import {
  ApiOutlined,
  AppstoreOutlined,
  AuditOutlined,
  BankOutlined,
  BookOutlined,
  DashboardOutlined,
  DesktopOutlined,
  ExportOutlined,
  ImportOutlined,
  KeyOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  MoonOutlined,
  ReconciliationOutlined,
  SafetyOutlined,
  SettingOutlined,
  StarOutlined,
  SunOutlined,
  TagsOutlined,
  TeamOutlined,
  UserOutlined,
  WalletOutlined,
} from '@ant-design/icons';
import {Avatar, Breadcrumb, Button, Dropdown, Flex, Layout, Menu, theme} from 'antd';
import type {ItemType} from 'antd/es/menu/interface';
import {useQuery} from '@tanstack/react-query';
import {useMemo, useState} from 'react';
import type {ReactElement} from 'react';
import {Outlet, useLocation, useNavigate} from 'react-router';
import {accessToken, clearToken, currentDomain, loginPath, request} from '../api/http';
import ChangePasswordModal from '../components/ChangePasswordModal';
import {useThemeMode} from '../theme/ThemeProvider';

/** 顶栏高度：折叠触发按钮与 Header 对齐的基准值。 */
const HEADER_HEIGHT = 64;
/** 圆形折叠按钮直径（骑在侧栏右边框上，半径即外溢量）。 */
const TOGGLE_SIZE = 28;

export type NavNode = {
  group: string | null;
  icon: ReactElement;
  /** label＝菜单短称；title＝完整名（面包屑/H1 用，O11 命名漂移收敛） */
  children: Array<{label: string; title?: string; path: string; icon: ReactElement}>;
};

/** 企业管理域菜单 IA（§5.2：4 组；组织用量与审计不展示——US-ENT-12 P1；
 * member 仅见工作台与空间目录，管理组须 owner/admin）。 */
export const ENTERPRISE_NAV: NavNode[] = [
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

/** 平台运营域菜单 IA（§5.2：运营概览为顶级项，其余按供给／模型／运营／系统四组）。 */
export const PLATFORM_NAV: NavNode[] = [
  {
    group: null,
    icon: <DashboardOutlined />,
    children: [{label: '运营概览', path: '/ops/overview', icon: <DashboardOutlined />}],
  },
  {
    group: '供给',
    icon: <AppstoreOutlined />,
    children: [
      {label: '能力市场', path: '/ops/capability-market', icon: <AppstoreOutlined />},
      {label: '能力类别', path: '/ops/capability-categories', icon: <TagsOutlined />},
      {label: '专家定义', path: '/ops/experts', icon: <BookOutlined />},
    ],
  },
  {
    group: '模型',
    icon: <ApiOutlined />,
    children: [
      {label: '模型渠道', path: '/ops/model/channels', icon: <ApiOutlined />},
      {label: '模型配置', path: '/ops/models', icon: <StarOutlined />},
      {label: '套餐管理', path: '/ops/plan', icon: <BankOutlined />},
    ],
  },
  {
    group: '运营',
    icon: <AuditOutlined />,
    children: [
      {label: '运营账号', title: '运营账号管理', path: '/ops/accounts', icon: <UserOutlined />},
      {label: '对账看板', path: '/ops/reconcile', icon: <ReconciliationOutlined />},
      {label: '模型不生效率', path: '/ops/ineffectiveness', icon: <ApiOutlined />},
    ],
  },
  {
    group: '系统',
    icon: <SafetyOutlined />,
    children: [
      {label: '系统设置', path: '/ops/settings', icon: <SettingOutlined />},
      {label: '智能体定义导入', path: '/ops/migration/experts', icon: <ImportOutlined />},
      {label: '组织迁入', path: '/ops/orgs/migration', icon: <TeamOutlined />},
    ],
  },
];

export function flatMenuItems(nav: readonly NavNode[]): ItemType[] {
  return nav.flatMap<ItemType>(node => [
    ...(node.group === null
      ? []
      : [{key: `group-${node.group}`, type: 'group' as const, label: node.group}]),
    ...node.children.map(item => ({
      key: item.path,
      icon: item.icon,
      label: item.label,
    })),
  ]);
}

/** 菜单选中与面包屑共用最长前缀匹配，确保单入口下的子路由归属不丢失。 */
function matchNavPath(pathname: string, nav: readonly NavNode[]) {
  return nav
    .flatMap(group => group.children.map(item => ({group, item})))
    .filter(({item}) => pathname === item.path || pathname.startsWith(`${item.path}/`))
    .sort((left, right) => right.item.path.length - left.item.path.length)[0];
}

/** 面包屑（域 / 分组 / 页，§5.3）。 */
export function breadcrumbTrail(
  pathname: string,
  nav: readonly NavNode[],
  domain: string,
): Array<{title: string}> {
  const hit = matchNavPath(pathname, nav);
  if (!hit) {
    return [{title: domain}];
  }
  const normalizedPath = pathname.replace(/\/+$/, '');
  const pageTitle =
    normalizedPath === '/ops/settings/auth'
      ? '登录与注册'
      : normalizedPath === '/ops/settings/mail'
        ? '邮件服务'
        : normalizedPath === '/ops/settings/billing'
          ? '计费设置'
          : normalizedPath === '/ops/settings/model-defaults'
            ? '默认模型'
            : hit.item.title ?? hit.item.label;
  return [
    {title: domain},
    ...(hit.group.group ? [{title: hit.group.group}] : []),
    {title: pageTitle},
  ];
}

export default function AdminLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const {mode, resolved, setMode} = useThemeMode();
  const {token} = theme.useToken();

  // 入口域由 URL 决定（/ops 前缀＝运营入口，其余＝企业入口），与 HTTP 封装的令牌域同口径
  const domain = currentDomain(location.pathname);
  const inOps = domain === 'ops';

  // 企业域归属/角色（管理组须 owner/admin；无归属走开通向导，US-ENT-15）——仅企业入口查询
  const myOrg = useQuery({
    queryKey: ['me-organization'],
    queryFn: () => request<{organization: {id: string} | null; role: string | null}>('/api/v1/me/organization'),
    retry: false,
    enabled: !inOps,
  });
  const domainLabel = inOps ? '平台运营' : '企业管理';
  const nav = inOps ? PLATFORM_NAV : enterpriseNavForRole(myOrg.data?.role);

  const selectedKeys = useMemo(() => {
    const selected = matchNavPath(location.pathname, nav);
    return [selected?.item.path ?? location.pathname];
  }, [nav, location.pathname]);
  // 运营入口用户菜单的「修改密码」弹层（console-ui.md §5.3；企业入口不提供）
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [siderCollapsed, setSiderCollapsed] = useState(false);

  // 前端路由守卫：当前入口域无令牌 → 回对应入口登录页（另一域令牌不认；会话语义见 T02）
  if (!accessToken(domain)) {
    window.location.assign(loginPath(domain));
    return null;
  }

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
    items: [
      ...(inOps ? [{key: 'password', icon: <KeyOutlined />, label: '修改密码'}] : []),
      {key: 'logout', icon: <ExportOutlined />, label: '退出登录'},
    ],
    onClick: ({key}: {key: string}) => {
      if (key === 'password') {
        setPasswordOpen(true);
        return;
      }
      clearToken(domain);
      window.location.assign(loginPath(domain));
    },
  };

  return (
    <Layout data-testid="admin-layout" style={{height: '100dvh', overflow: 'hidden'}}>
      {inOps && <ChangePasswordModal open={passwordOpen} onCancel={() => setPasswordOpen(false)} />}
      <Layout.Sider
        aria-label="管理端侧栏"
        width={240}
        collapsible
        collapsedWidth={64}
        collapsed={siderCollapsed}
        breakpoint="lg"
        onCollapse={setSiderCollapsed}
        trigger={null}
        theme={resolved}
        style={{
          display: 'flex',
          flexDirection: 'column',
          height: '100dvh',
          overflow: 'hidden',
          borderRightWidth: 1,
          borderRightStyle: 'solid',
          borderRightColor: token.colorBorderSecondary,
        }}>
        <div
          style={{
            flex: 'none',
            height: HEADER_HEIGHT,
            paddingInline: siderCollapsed ? 0 : token.paddingMD,
            display: 'flex',
            alignItems: 'center',
            justifyContent: siderCollapsed ? 'center' : 'flex-start',
            gap: token.marginSM,
            borderBottomWidth: 1,
            borderBottomStyle: 'solid',
            borderBottomColor: token.colorBorderSecondary,
          }}>
          <span
            style={{
              width: 30,
              height: 30,
              borderRadius: token.borderRadiusLG,
              background: token.colorPrimary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: token.colorTextLightSolid,
              fontWeight: token.fontWeightStrong,
              fontSize: token.fontSizeLG,
              flex: 'none',
            }}>
            U
          </span>
          {!siderCollapsed && (
            <span
              style={{
                fontWeight: token.fontWeightStrong,
                fontSize: token.fontSizeHeading4,
                color: token.colorText,
                whiteSpace: 'nowrap',
              }}>
              UWork 控制台
            </span>
          )}
        </div>
        {/* 入口域单一菜单（§5.1）：运营入口只渲染平台运营组，企业入口只渲染企业管理组；无域切换器 */}
        <nav
          aria-label="主导航"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            overscrollBehavior: 'contain',
            scrollbarGutter: 'stable',
          }}>
          <Menu
            mode="inline"
            items={siderCollapsed ? flatMenuItems(nav).filter(item => item !== null && item.type !== 'group') : flatMenuItems(nav)}
            selectedKeys={selectedKeys}
            onClick={({key}) => navigate(key)}
            style={{borderInlineEnd: 'none', paddingBlock: token.paddingMD}}
            styles={{
              item: {
                height: 44,
                lineHeight: '44px',
                paddingInline: token.paddingMD,
                marginInline: 0,
                width: '100%',
                borderRadius: 0,
                fontSize: token.fontSize + 1,
              },
              itemIcon: {minWidth: 16, fontSize: 16, marginInlineEnd: token.marginSM},
            }}
          />
        </nav>
      </Layout.Sider>
      <Layout style={{minWidth: 0, flex: 1, position: 'relative'}}>
        <Layout.Header
          aria-label="管理端顶栏"
          style={{
            flex: 'none',
            height: HEADER_HEIGHT,
            lineHeight: `${HEADER_HEIGHT}px`,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            paddingInline: token.paddingLG,
            borderBottomWidth: 1,
            borderBottomStyle: 'solid',
            borderBottomColor: token.colorBorderSecondary,
          }}>
          <Breadcrumb aria-label="面包屑" items={breadcrumbTrail(location.pathname, nav, domainLabel)} />
          <Flex align="center" gap={token.margin}>
            <Dropdown menu={themeMenu} placement="bottomRight">
              {/* 单一图标下拉（§5.3）：不再并排 Switch，避免同一能力两套入口 */}
              <Button
                type="text"
                shape="circle"
                icon={resolved === 'dark' ? <MoonOutlined /> : <SunOutlined />}
                aria-label="主题切换"
              />
            </Dropdown>
            <Dropdown menu={userMenu} placement="bottomRight">
              <Button
                type="text"
                icon={
                  <Avatar
                    size={28}
                    style={{background: token.colorPrimary, color: token.colorTextLightSolid}}
                    icon={<UserOutlined />}
                  />
                }>
                {domainLabel}
              </Button>
            </Dropdown>
          </Flex>
        </Layout.Header>
        {/* 折叠触发：骑在侧栏右边框上的圆形按钮（对齐参考工作台），置于顶栏之下 */}
        <Button
          aria-label={siderCollapsed ? '展开侧栏' : '收起侧栏'}
          aria-expanded={!siderCollapsed}
          shape="circle"
          icon={siderCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
          onClick={() => setSiderCollapsed(prev => !prev)}
          style={{
            position: 'absolute',
            top: HEADER_HEIGHT + token.marginSM,
            left: -(TOGGLE_SIZE / 2),
            zIndex: 12,
            width: TOGGLE_SIZE,
            height: TOGGLE_SIZE,
            minWidth: TOGGLE_SIZE,
            padding: 0,
            // 深色下 colorPrimary 落在容器上对比不足，图标取 colorPrimaryText（浅 7.7:1 / 深 6.9:1）
            color: token.colorPrimaryText,
            background: token.colorBgContainer,
            borderColor: token.colorBorder,
            boxShadow: token.boxShadowTertiary,
          }}
        />
        <Layout.Content
          aria-label="管理端主内容"
          style={{
            flex: 1,
            minHeight: 0,
            overflow: 'auto',
            overscrollBehavior: 'contain',
            scrollbarGutter: 'stable',
            padding: token.paddingLG,
          }}>
          <Outlet />
        </Layout.Content>
      </Layout>
    </Layout>
  );
}

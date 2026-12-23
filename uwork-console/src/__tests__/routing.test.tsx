// 双入口路由与令牌域（console-ui.md §2/§5.1；运营端双入口计划 T5 组件测试）：
// 双入口分流、两域令牌分储互不串用（持错域令牌访问被引导至对应登录页）、入口域单一菜单
//（无域切换器）、/ 与未匹配路径按已持有的域令牌回落、旧无前缀运营路由不留兼容。
// 前端门控只是呈现层，服务端鉴权（角色＋会话域）仍是权限边界。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {cleanup, render, screen, waitFor, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import App, {EntryRedirect} from '../App';
import {accessToken, clearToken, currentDomain, storeToken} from '../api/http';
import AdminLayout, {
  ENTERPRISE_NAV,
  PLATFORM_NAV,
  breadcrumbTrail,
  flatMenuItems,
} from '../layout/AdminLayout';
import ThemeProvider from '../theme/ThemeProvider';

const OPS_TOKEN = 'console_ops_access_token';
const USER_TOKEN = 'console_access_token';

/** 固定当前路径并捕获整页跳转（jsdom 未实现导航，经桩断言目标）。 */
function stubLocation(pathname = '/') {
  const assign = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: {pathname, assign},
  });
  return assign;
}

/** 按真实视口宽度回答 AntD 的 min/max-width 媒体查询。 */
function setLayoutViewport(width: number) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => {
      const maxWidth = /max-width:\s*([\d.]+)px/.exec(query);
      const minWidth = /min-width:\s*([\d.]+)px/.exec(query);
      return {
        matches: maxWidth
          ? width <= Number(maxWidth[1])
          : minWidth
            ? width >= Number(minWidth[1])
            : false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      };
    }),
  });
}

/** 菜单项与面包屑会重复同一文案：只断言「存在／不存在」，不数个数。 */
function expectVisible(text: string) {
  expect(screen.queryAllByText(text).length, `应渲染「${text}」`).toBeGreaterThan(0);
}

function expectAbsent(text: string) {
  expect(screen.queryByText(text), `不应渲染「${text}」`).toBeNull();
}

/** 面包屑按真实导航语义断言完整层级，避免菜单或页标题的同名文本掩盖缺级。 */
function expectBreadcrumb(titles: string[]) {
  const breadcrumb = screen.getByRole('navigation', {name: '面包屑'});
  expect(within(breadcrumb).getAllByRole('listitem').map(item => item.textContent)).toEqual(titles);
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

/** 布局壳归属查询与系统配置子页有响应；其余一律 404 以暴露意外请求。 */
function stubFetch() {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.startsWith('/api/v1/me/organization')) {
      return Promise.resolve(
        jsonResponse(200, {organization: {id: 'org1', name: '测试组织', status: 'active', credit_code: null}, role: 'admin'}),
      );
    }
    if (path === '/api/v1/admin/auth-config') {
      return Promise.resolve(jsonResponse(200, {
        version: 1,
        login_methods: {email_password: true, phone_password: false, wechat: false},
        registration: {
          email: true,
          open_registration: true,
          email_domain_allowlist: [],
          human_verification: 'off',
        },
        login_page: {default_method: 'email_password', method_order: ['email_password']},
        updated_by: 'op-1',
      }));
    }
    if (path === '/api/v1/admin/mail-config/summary') {
      return Promise.resolve(jsonResponse(200, {configured: false}));
    }
    if (path === '/api/v1/admin/exchange-ratio') {
      return Promise.resolve(jsonResponse(200, {
        ratio: 1000,
        version: 1,
        updated_by: 'op-1',
        updated_at: '2026-12-22T00:00:00Z',
        affected: {
          models_to_republish: 0,
          models_pending_future: 0,
          derived_plans: 0,
          manual_plans: 0,
        },
      }));
    }
    if (path === '/api/v1/admin/usage-profile') {
      return Promise.resolve(jsonResponse(200, {
        input_weight: 0.6,
        output_weight: 0.4,
        cache_read_weight: 0,
        cache_write_weight: 0,
        version: 1,
        updated_by: 'system-seed',
        updated_at: '2026-12-22T00:00:00Z',
      }));
    }
    if (path === '/api/v1/admin/models') {
      return Promise.resolve(jsonResponse(200, []));
    }
    if (path === '/api/v1/admin/model-defaults') {
      return Promise.resolve(jsonResponse(200, {
        version: 0,
        memory_model_id: null,
        embedding_model_id: null,
        updated_at: null,
      }));
    }
    return Promise.resolve(jsonResponse(404, {detail: `unmocked ${path}`}));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderLayout(path: string, themeMode?: 'light' | 'dark') {
  if (themeMode) {
    window.localStorage.setItem('console_theme_mode', themeMode);
  }
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const content = (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AdminLayout />}>
            <Route path="/ops/overview" element={<div>ops-page-content</div>} />
            <Route path="/ops/accounts" element={<div>ops-page-content-accounts</div>} />
            <Route path="/ops/settings/mail" element={<div>ops-page-content-settings</div>} />
            <Route path="/ent" element={<div>ent-page-content</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  return render(themeMode ? <ThemeProvider>{content}</ThemeProvider> : content);
}

function CurrentPath() {
  const location = useLocation();
  return <output data-testid="current-path">{location.pathname}</output>;
}

function renderApp(path: string) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <CurrentPath />
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderOpsAt(path: string) {
  storeToken('tok-ops', 'ops');
  stubFetch();
  return renderApp(path);
}

/** 回落目标的探针路由（EntryRedirect 自身不含页面，以占位文本呈现落点）。 */
function renderEntryRedirect() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<EntryRedirect />} />
        <Route path="*" element={<EntryRedirect />} />
        <Route path="/ops/overview" element={<div>landed-ops-overview</div>} />
        <Route path="/ent" element={<div>landed-ent</div>} />
        <Route path="/login" element={<div>landed-login</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
  setLayoutViewport(1280);
  stubLocation('/');
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  stubLocation('/');
  window.localStorage.clear();
});

describe('菜单结构与面包屑', () => {
  it('平台运营菜单为 1 个顶级项加 4 组，顺序固定', () => {
    expect(PLATFORM_NAV.map(node => node.group)).toEqual([null, '供给', '模型', '运营', '系统']);
    expect(PLATFORM_NAV[4].children.map(item => item.label)).toEqual([
      '系统设置',
      '组织迁入',
    ]);
    // 旧智能体定义导入整链退役（US-PLT-13/14）：菜单与路由均不得回流
    expect(flatMenuItems(PLATFORM_NAV).some(item =>
      item && 'key' in item && String(item.key) === '/ops/migration/experts',
    )).toBe(false);
    const keys = flatMenuItems(PLATFORM_NAV).map(item =>
      item && 'key' in item ? String(item.key) : '',
    );
    expect(keys.slice(0, 5)).toEqual([
      '/ops/overview',
      'group-供给',
      '/ops/capability-market',
      '/ops/capability-categories',
      '/ops/experts',
    ]);
  });

  it('面包屑对顶级项不输出分组层', () => {
    expect(breadcrumbTrail('/ops/overview', PLATFORM_NAV, '平台运营')).toEqual([
      {title: '平台运营'},
      {title: '运营概览'},
    ]);
    expect(breadcrumbTrail('/ops/settings/mail', PLATFORM_NAV, '平台运营')).toEqual([
      {title: '平台运营'},
      {title: '系统'},
      {title: '邮件服务'},
    ]);
    expect(breadcrumbTrail('/ops/settings/billing', PLATFORM_NAV, '平台运营')).toEqual([
      {title: '平台运营'},
      {title: '系统'},
      {title: '计费设置'},
    ]);
    expect(breadcrumbTrail('/ops/settings/model-defaults', PLATFORM_NAV, '平台运营')).toEqual([
      {title: '平台运营'},
      {title: '系统'},
      {title: '默认模型'},
    ]);
  });
});

describe('双入口分流', () => {
  it('/login 为企业入口、/ops/login 为运营入口（两份登录页形态，无互链）', async () => {
    const view = renderApp('/login');
    expect(await screen.findByText('UWork 企业管理')).toBeInTheDocument();
    expect(screen.queryByText('UWork 平台运营')).toBeNull();
    view.unmount();
    cleanup();

    renderApp('/ops/login');
    expect(await screen.findByText('UWork 平台运营')).toBeInTheDocument();
    expect(screen.queryByText('UWork 企业管理')).toBeNull();
    // 入口域判定与路由一致
    expect(currentDomain('/ops/login')).toBe('ops');
    expect(currentDomain('/login')).toBe('user');
  });

  it('旧 /ops/catalog 不留兼容：落未匹配路径并按令牌回落', async () => {
    storeToken('tok-ops', 'ops');
    stubFetch();
    renderApp('/ops/catalog');
    await waitFor(() => expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/overview'));
    expect(screen.queryByText('制品目录')).toBeNull();
  });
});

describe('令牌域隔离与入口域门控', () => {
  it('企业令牌访问运营路由：被引导至运营入口登录页，不渲染运营内容', () => {
    storeToken('tok-user', 'user');
    const assign = stubLocation('/ops/overview');
    renderLayout('/ops/overview');
    expect(assign).toHaveBeenCalledWith('/ops/login');
    expect(screen.queryByText('ops-page-content')).toBeNull();
    // 企业域令牌原样保留（未被误清）
    expect(accessToken('user')).toBe('tok-user');
  });

  it('运营令牌访问企业路由：被引导至企业入口登录页', () => {
    storeToken('tok-ops', 'ops');
    const assign = stubLocation('/ent');
    renderLayout('/ent');
    expect(assign).toHaveBeenCalledWith('/login');
    expect(screen.queryByText('ent-page-content')).toBeNull();
  });

  it('无任何令牌访问运营路由：回运营入口登录页', () => {
    const assign = stubLocation('/ops/accounts');
    renderLayout('/ops/accounts');
    expect(assign).toHaveBeenCalledWith('/ops/login');
  });

  it('运营入口：只渲染平台运营菜单（含 /ops/accounts），不查企业归属，用户区显示「平台运营」', async () => {
    storeToken('tok-ops', 'ops');
    const fetchMock = stubFetch();
    renderLayout('/ops/accounts');
    expect(await screen.findByText('ops-page-content-accounts')).toBeInTheDocument();
    // 平台运营分组标题与菜单项均直接平铺；系统设置不再展开登录/邮件二级菜单
    ['供给', '模型', '运营', '系统', '运营账号管理', '系统设置'].forEach(expectVisible);
    ['概览', '市场供给', '模型与计价', '系统配置', '治理与账务', '迁移工具'].forEach(expectAbsent);
    expect(document.querySelector('.ant-menu-submenu')).toBeNull();
    expect(document.querySelector('.ant-menu-submenu-arrow')).toBeNull();
    // 企业管理 4 组标题均不出现；用户区显示入口域名
    ['工作台', '成员与额度', '套餐与用量', '企业管理'].forEach(expectAbsent);
    expectVisible('平台运营');
    // 运营入口不查询企业归属，也不发任何业务请求（页面内容为静态探针）
    expect(fetchMock).not.toHaveBeenCalled();
    // 无域切换器（两域无互链）
    expect(document.querySelector('.ant-segmented')).toBeNull();
  });

  it('固定视口外壳为侧栏、顶栏与主内容建立独立滚动边界', async () => {
    storeToken('tok-ops', 'ops');
    stubFetch();
    renderLayout('/ops/accounts');
    await screen.findByText('ops-page-content-accounts');

    expect(screen.getByTestId('admin-layout')).toHaveStyle({
      height: '100dvh',
      overflow: 'hidden',
    });
    expect(screen.getByLabelText('管理端侧栏')).toHaveStyle({
      height: '100dvh',
      overflow: 'hidden',
      width: '240px',
    });
    expect(screen.getByLabelText('管理端侧栏')).not.toHaveClass('ant-layout-sider-collapsed');
    expect(screen.getByText('UWork 控制台')).toBeInTheDocument();
    expect(screen.getByRole('navigation', {name: '主导航'})).toHaveStyle({
      overflowY: 'auto',
      overscrollBehavior: 'contain',
    });
    expect(screen.getByRole('banner', {name: '管理端顶栏'})).toBeInTheDocument();
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('main', {name: '管理端主内容'})).toHaveStyle({
      overflow: 'auto',
      overscrollBehavior: 'contain',
    });
  });

  it('lg 断点下侧栏自动折叠到 64px，品牌文字隐藏且菜单进入折叠态', async () => {
    setLayoutViewport(375);
    storeToken('tok-ops', 'ops');
    stubFetch();
    renderLayout('/ops/accounts');
    await screen.findByText('ops-page-content-accounts');

    const sider = screen.getByLabelText('管理端侧栏');
    await waitFor(() => expect(sider).toHaveClass('ant-layout-sider-collapsed'));
    expect(sider).toHaveStyle({width: '64px', minWidth: '64px', maxWidth: '64px'});
    expect(screen.queryByText('UWork 控制台')).toBeNull();
    expect(screen.getByRole('menu')).toHaveClass('ant-menu-inline-collapsed');
    expect(sider.querySelector('.ant-menu-item-group-title')).toBeNull();
  });

  it('系统设置子路由保持侧栏单入口选中，且不渲染二级菜单', async () => {
    storeToken('tok-ops', 'ops');
    stubFetch();
    renderLayout('/ops/settings/mail');

    expect(await screen.findByText('ops-page-content-settings')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', {name: /系统设置$/})).toHaveClass('ant-menu-item-selected');
    expect(document.querySelector('.ant-menu-submenu')).toBeNull();
    expect(document.querySelector('.ant-menu-submenu-arrow')).toBeNull();
  });

  it('深色主题下管理端侧栏使用深色菜单表面', async () => {
    storeToken('tok-ops', 'ops');
    stubFetch();
    renderLayout('/ops/accounts', 'dark');

    expect(await screen.findByText('ops-page-content-accounts')).toBeInTheDocument();
    expect(screen.getByLabelText('管理端侧栏')).toHaveClass('ant-layout-sider-dark');
  });

  it('企业入口：只渲染企业管理菜单，用户区显示「企业管理」', async () => {
    storeToken('tok-user', 'user');
    stubFetch(); // 企业归属查询（admin）——门控数据源
    renderLayout('/ent');
    expect(await screen.findByText('ent-page-content')).toBeInTheDocument();
    // 企业管理 4 组标题与菜单项均直接平铺（归属查询返回 admin 后渲染管理组）
    await waitFor(() => {
      ['工作台', '成员与额度', '治理', '套餐与用量', '组织工作台'].forEach(expectVisible);
    });
    expect(document.querySelector('.ant-menu-submenu')).toBeNull();
    expect(document.querySelector('.ant-menu-submenu-arrow')).toBeNull();
    // 平台运营分组标题均不出现
    ['概览', '市场供给', '模型与计价', '系统配置', '运营账号', '治理与账务', '迁移工具', '平台运营'].forEach(expectAbsent);
    expectVisible('企业管理');
    expect(document.querySelector('.ant-segmented')).toBeNull();
  });

  it('运营入口用户菜单含「修改密码」（打开改密弹层）与「退出登录」；企业入口不提供改密', async () => {
    storeToken('tok-ops', 'ops');
    stubFetch();
    renderLayout('/ops/overview');
    await screen.findByText('ops-page-content');
    // 用户区在 Header（面包屑亦含入口域名，取最后一处）
    const userArea = screen.getAllByText('平台运营').at(-1) as HTMLElement;
    await userEvent.hover(userArea);
    expect(await screen.findByText('修改密码')).toBeInTheDocument();
    expect(screen.getByText('退出登录')).toBeInTheDocument();
    await userEvent.click(screen.getByText('修改密码'));
    expect(await screen.findByText('确认修改')).toBeInTheDocument();

    cleanup();
    stubLocation('/');
    clearToken('ops');
    storeToken('tok-user', 'user');
    renderLayout('/ent');
    await screen.findByText('ent-page-content');
    await userEvent.hover(screen.getAllByText('企业管理').at(-1) as HTMLElement);
    expect(await screen.findByText('退出登录')).toBeInTheDocument();
    expect(screen.queryByText('修改密码')).toBeNull();
  });

  it('菜单 IA：运营组路由统一 /ops 前缀，企业组维持 /ent*，两组无交集', () => {
    const opsPaths = PLATFORM_NAV.flatMap(group => group.children.map(item => item.path));
    const entPaths = ENTERPRISE_NAV.flatMap(group => group.children.map(item => item.path));
    expect(opsPaths.length).toBeGreaterThan(0);
    expect(opsPaths.every(path => path.startsWith('/ops/'))).toBe(true);
    expect(entPaths.every(path => path.startsWith('/ent'))).toBe(true);
    expect(opsPaths).toContain('/ops/accounts');
    expect(opsPaths).toContain('/ops/overview');
    expect(opsPaths).toContain('/ops/settings');
    expect(opsPaths).not.toContain('/ops/collaboration');
    expect(opsPaths).toContain('/ops/models');
    const modelNav = PLATFORM_NAV.find(group =>
      group.children.some(item => item.path === '/ops/model/channels'),
    );
    expect(modelNav?.children.map(item => item.label)).toEqual(['模型渠道', '模型配置', '套餐管理']);
    expect(modelNav?.children.map(item => item.path)).toEqual([
      '/ops/model/channels',
      '/ops/models',
      '/ops/plan',
    ]);
    expect(opsPaths).not.toContain('/ops/model/overlays');
    expect(opsPaths).not.toContain('/ops/model/prices');
    expect(opsPaths).not.toContain('/ops/model/time-bands');
    expect(opsPaths).toContain('/ops/plan');
    expect(opsPaths).not.toContain('/ops/plan/trial');
    expect(PLATFORM_NAV.flatMap(group => group.children.map(item => item.label))).toContain('套餐管理');
    expect(PLATFORM_NAV.flatMap(group => group.children.map(item => item.label))).not.toContain('体验套餐');
    expect(opsPaths).not.toContain('/ops/auth-config');
    expect(opsPaths).not.toContain('/ops/platform/email');
    expect(opsPaths).not.toContain('/ops/audit');
    expect(opsPaths.filter(path => entPaths.includes(path))).toEqual([]);
  });
});

describe('模型配置路由', () => {
  it('/ops/models 注册模型配置页并恢复菜单与面包屑', async () => {
    storeToken('tok-ops', 'ops');
    stubFetch();
    renderApp('/ops/models');

    expect(await screen.findByRole('heading', {name: '模型配置'})).toBeInTheDocument();
    expect(screen.getByRole('menuitem', {name: /模型配置$/})).toHaveClass('ant-menu-item-selected');
    expectBreadcrumb(['平台运营', '模型', '模型配置']);
  });

  it.each(['/ops/model/overlays', '/ops/model/prices', '/ops/model/time-bands'])(
    '旧路径 %s 未注册并按未匹配路径回落',
    async path => {
      storeToken('tok-ops', 'ops');
      stubFetch();
      renderApp(path);

      expect(await screen.findByRole('heading', {name: '运营概览'})).toBeInTheDocument();
      expect(screen.queryByRole('heading', {name: '能力与默认档'})).toBeNull();
      expect(screen.queryByRole('heading', {name: '价格与倍率'})).toBeNull();
      expect(screen.queryByRole('heading', {name: '分时计价'})).toBeNull();
    },
  );
});

describe('套餐路由', () => {
  it('旧独立体验套餐路由按未匹配路径回落，不渲染体验页', async () => {
    storeToken('tok-ops', 'ops');
    stubFetch();
    renderApp('/ops/plan/trial');

    expect(await screen.findByRole('heading', {name: '运营概览'})).toBeInTheDocument();
    expect(screen.queryByRole('heading', {name: '体验套餐'})).toBeNull();
  });
});

describe('审计占位路由退役', () => {
  it('/ops/audit 未注册并按未匹配路径回落', async () => {
    storeToken('tok-ops', 'ops');
    stubFetch();
    renderApp('/ops/audit');
    expect(await screen.findByRole('heading', {name: '运营概览'})).toBeInTheDocument();
    expect(screen.queryByText('审计报表为后续迭代计划项')).not.toBeInTheDocument();
  });
});

describe('系统设置路由', () => {
  it('系统设置页有左侧分节，默认进入登录与注册', async () => {
    renderOpsAt('/ops/settings');

    expect(await screen.findByRole('heading', {name: '系统设置', level: 1})).toBeInTheDocument();
    await waitFor(
      () =>
        expect(screen.getByRole('menuitem', {name: '登录与注册'})).toHaveClass(
          'ant-menu-item-selected',
        ),
      {timeout: 5000},
    );
    expect(screen.getByRole('menuitem', {name: '邮件服务'})).toBeInTheDocument();
    expect(screen.getByRole('menuitem', {name: '计费设置'})).toBeInTheDocument();
    expect(screen.getByRole('menuitem', {name: '默认模型'})).toBeInTheDocument();
    expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/settings/auth');
  });

  it.each([
    {path: '/ops/settings/auth', tab: '登录与注册', heading: '登录方式', level: 3},
    {path: '/ops/settings/mail', tab: '邮件服务', heading: '服务商与连接', level: 3},
    {path: '/ops/settings/billing', tab: '计费设置', heading: '兑换比例', level: 3},
    {path: '/ops/settings/model-defaults', tab: '默认模型', heading: '默认模型', level: 3},
  ])('应用注册 $path，深层链接恢复 $tab 并显示页面面包屑', async ({path, tab, heading, level}) => {
    setLayoutViewport(375);
    storeToken('tok-ops', 'ops');
    stubFetch();
    renderApp(path);

    expect(await screen.findByRole('radio', {name: tab})).toBeChecked();
    expect(await screen.findByRole('heading', {name: heading, level})).toBeInTheDocument();
    expect(screen.getByRole('menuitem', {name: /系统设置$/})).toHaveClass('ant-menu-item-selected');
    expectBreadcrumb(['平台运营', '系统', tab]);
  });

  it.each(['/ops/collaboration', '/ops/collaboration/auth', '/ops/collaboration/mail'])(
    '旧路由 %s 未注册并按未匹配路径回落',
    async path => {
      storeToken('tok-ops', 'ops');
      stubFetch();
      renderApp(path);

      expect(await screen.findByRole('heading', {name: '运营概览'})).toBeInTheDocument();
      expect(screen.queryByRole('heading', {name: '系统配置'})).toBeNull();
      expect(screen.queryByRole('heading', {name: '系统设置'})).toBeNull();
    },
  );
});

describe('/ 与未匹配路径的回落（EntryRedirect）', () => {
  it('仅有运营域令牌 → 运营概览', () => {
    storeToken('tok-ops', 'ops');
    renderEntryRedirect();
    expect(screen.getByText('landed-ops-overview')).toBeInTheDocument();
  });

  it('仅有企业域令牌 → 企业工作台', () => {
    storeToken('tok-user', 'user');
    renderEntryRedirect();
    expect(screen.getByText('landed-ent')).toBeInTheDocument();
  });

  it('两域令牌并存 → 运营概览（运营域优先）', () => {
    storeToken('tok-ops', 'ops');
    storeToken('tok-user', 'user');
    renderEntryRedirect();
    expect(screen.getByText('landed-ops-overview')).toBeInTheDocument();
  });

  it('无令牌 → 企业入口登录页', () => {
    renderEntryRedirect();
    expect(screen.getByText('landed-login')).toBeInTheDocument();
  });

  it('清域后回落随令牌变化（分储互不影响）', () => {
    storeToken('tok-ops', 'ops');
    storeToken('tok-user', 'user');
    clearToken('ops');
    expect(window.localStorage.getItem(OPS_TOKEN)).toBeNull();
    expect(window.localStorage.getItem(USER_TOKEN)).toBe('tok-user');
    renderEntryRedirect();
    expect(screen.getByText('landed-ent')).toBeInTheDocument();
  });
});

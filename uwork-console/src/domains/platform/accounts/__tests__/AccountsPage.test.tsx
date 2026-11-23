// 运营账号管理页（US-PLT-18；console-ui.md §7.2；运营端双入口计划 T6 组件测试）：列表与邮箱前缀检索、
// 授权/回收/停用/恢复经 ConfirmChange 二次确认（影响面＋前后值）、负例错误码透传展示、
// 加载失败不静默。后端判据见 AdminAccountsIT。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import AccountsPage from '../AccountsPage';

const BASE = '/api/v1/admin/accounts';

const ROWS = [
  {
    id: 'accsuper001',
    primary_email: 'super@example.com',
    display_name: '首个运营',
    status: 'active',
    platform_role: 'operator',
    created_at: '2026-11-23T08:00:00Z',
  },
  {
    id: 'accalice001',
    primary_email: 'alice@example.com',
    display_name: 'alice',
    status: 'active',
    platform_role: 'none',
    created_at: '2026-11-22T08:00:00Z',
  },
  {
    id: 'acccarol001',
    primary_email: 'carol@example.com',
    display_name: 'carol',
    status: 'disabled',
    platform_role: 'none',
    created_at: '2026-11-21T08:00:00Z',
  },
];

interface Handler {
  method: string;
  url: string;
  status?: number;
  body: unknown;
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

/** 按（方法，URL 前缀）路由；未登记请求一律 404 以暴露意外调用。 */
function stubApi(handlers: Handler[] = [{method: 'GET', url: BASE, body: {items: ROWS}}]) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const hit = handlers.find(h => h.method === method && url.startsWith(h.url));
    return Promise.resolve(
      hit
        ? jsonResponse(hit.status ?? 200, hit.body)
        : jsonResponse(404, {detail: `unmocked ${method} ${url}`}),
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function callsOf(fetchMock: ReturnType<typeof stubApi>, method: string) {
  return fetchMock.mock.calls.filter(
    call => (call[1]?.method ?? 'GET') === method,
  ) as unknown as Array<[string, RequestInit]>;
}

function rowOf(email: string): HTMLElement {
  const row = screen.getByText(email).closest('tr');
  if (!row) {
    throw new Error(`未找到 ${email} 所在行`);
  }
  return row;
}

function renderPage() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <AccountsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('AccountsPage', () => {
  it('列表渲染邮箱/姓名/状态/平台角色，并按邮箱前缀检索', async () => {
    const fetchMock = stubApi();
    renderPage();
    expect(await screen.findByText('alice@example.com')).toBeInTheDocument();
    expect(screen.getByText('运营账号管理')).toBeInTheDocument();
    expect(screen.getByText('carol@example.com')).toBeInTheDocument();
    expect(within(rowOf('super@example.com')).getByText('平台运营')).toBeInTheDocument();
    expect(within(rowOf('alice@example.com')).getByText('普通账号')).toBeInTheDocument();
    expect(within(rowOf('alice@example.com')).getByText('正常')).toBeInTheDocument();
    expect(within(rowOf('carol@example.com')).getByText('已停用')).toBeInTheDocument();
    expect(callsOf(fetchMock, 'GET')[0][0]).toBe(BASE);

    await userEvent.type(screen.getByPlaceholderText('按邮箱前缀检索'), 'ALI');
    await userEvent.click(screen.getByRole('button', {name: '检 索'}));
    await waitFor(() => expect(callsOf(fetchMock, 'GET').length).toBeGreaterThan(1));
    expect(callsOf(fetchMock, 'GET').at(-1)?.[0]).toBe(`${BASE}?query=ALI`);
  });

  it('授权：二次确认展示影响面与前后值，确认后调授权端点、提示生效时机并刷新列表', async () => {
    const fetchMock = stubApi([
      {method: 'GET', url: BASE, body: {items: ROWS}},
      {method: 'POST', url: `${BASE}/accalice001/platform-role`, body: {...ROWS[1], platform_role: 'operator'}},
    ]);
    renderPage();
    await screen.findByText('alice@example.com');
    const getsBefore = callsOf(fetchMock, 'GET').length;

    await userEvent.click(within(rowOf('alice@example.com')).getByRole('button', {name: '授权为运营'}));
    expect(await screen.findByText('二次确认：授权为平台运营')).toBeInTheDocument();
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('该账号可经运营入口登录并访问管理端')).toBeInTheDocument();
    expect(dialog.getByText('普通账号')).toBeInTheDocument();
    expect(dialog.getByText('平台运营')).toBeInTheDocument();
    expect(callsOf(fetchMock, 'POST')).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', {name: '确认授权'}));
    expect(await screen.findByText(/已授权（即时生效/)).toBeInTheDocument();
    expect(callsOf(fetchMock, 'POST').map(call => call[0])).toEqual([`${BASE}/accalice001/platform-role`]);
    await waitFor(() => expect(callsOf(fetchMock, 'GET').length).toBe(getsBefore + 1));
    await waitFor(() => expect(screen.queryByText('二次确认：授权为平台运营')).toBeNull());
  });

  it('负例错误码透传：回收被拒时展示服务端文案与错误码，弹层保持可重试、列表不刷新', async () => {
    const fetchMock = stubApi([
      {method: 'GET', url: BASE, body: {items: ROWS}},
      {
        method: 'DELETE',
        url: `${BASE}/accsuper001/platform-role`,
        status: 403,
        body: {
          status: 403,
          code: 'OPERATOR_SELF_REVOCATION_FORBIDDEN',
          detail: '不能回收自身的运营角色（须由其他在任运营账号操作）',
        },
      },
    ]);
    renderPage();
    await screen.findByText('super@example.com');
    const getsBefore = callsOf(fetchMock, 'GET').length;

    await userEvent.click(within(rowOf('super@example.com')).getByRole('button', {name: '回收角色'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认回收'}));
    expect(
      await screen.findByText(
        '执行失败：不能回收自身的运营角色（须由其他在任运营账号操作）（OPERATOR_SELF_REVOCATION_FORBIDDEN）',
      ),
    ).toBeInTheDocument();
    // 失败不关闭弹层（可重试），也不误报成功
    expect(screen.getByText('二次确认：回收平台运营角色')).toBeInTheDocument();
    expect(screen.queryByText(/已回收/)).toBeNull();
    expect(callsOf(fetchMock, 'GET').length).toBe(getsBefore);
  });

  it('停用与恢复：按钮随状态变化，确认后调对应端点', async () => {
    const fetchMock = stubApi([
      {method: 'GET', url: BASE, body: {items: ROWS}},
      {method: 'POST', url: `${BASE}/acccarol001/restore`, body: {...ROWS[2], status: 'active'}},
      {method: 'POST', url: `${BASE}/accalice001/disable`, body: {...ROWS[1], status: 'disabled'}},
    ]);
    renderPage();
    await screen.findByText('alice@example.com');
    expect(within(rowOf('alice@example.com')).getByRole('button', {name: /停\s*用/})).toBeInTheDocument();
    expect(within(rowOf('carol@example.com')).getByRole('button', {name: /恢\s*复/})).toBeInTheDocument();

    await userEvent.click(within(rowOf('carol@example.com')).getByRole('button', {name: /恢\s*复/}));
    expect(await screen.findByText('二次确认：恢复账号')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认恢复'}));
    expect(await screen.findByText(/已恢复（即时生效/)).toBeInTheDocument();

    await userEvent.click(within(rowOf('alice@example.com')).getByRole('button', {name: /停\s*用/}));
    expect(await screen.findByText('二次确认：停用账号')).toBeInTheDocument();
    expect(
      within(screen.getByRole('dialog')).getByText('该账号全端登录与令牌刷新被拒，已有会话即时撤销'),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认停用'}));
    expect(await screen.findByText(/已停用（即时生效/)).toBeInTheDocument();
    expect(callsOf(fetchMock, 'POST').map(call => call[0])).toEqual([
      `${BASE}/acccarol001/restore`,
      `${BASE}/accalice001/disable`,
    ]);
  });

  it('列表加载失败不静默：展示服务端错误文案，不误显为空态', async () => {
    stubApi([
      {
        method: 'GET',
        url: BASE,
        status: 500,
        body: {status: 500, code: 'INTERNAL_ERROR', detail: '数据库暂不可用'},
      },
    ]);
    renderPage();
    expect(await screen.findByText('账号列表加载失败')).toBeInTheDocument();
    expect(screen.getByText('数据库暂不可用')).toBeInTheDocument();
    expect(screen.queryByText('暂无匹配账号')).toBeNull();
    expect(screen.getByRole('button', {name: '重 试'})).toBeInTheDocument();
  });
});

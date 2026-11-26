// 阶段 4 T12 界面判据：企业域角色门控、固定席位套餐、组织首购、订阅快照与支付轮询。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router';
import {fireEvent, render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import StatusTag, {classifyStatus} from '@/components/StatusTag';
import MembersPage from '../members/MembersPage';
import OrgPlanPage from '../plan/OrgPlanPage';
import {ENTERPRISE_NAV, enterpriseNavForRole} from '@/layout/AdminLayout';
import WorkspacePage from '../workspace/WorkspacePage';

vi.mock('antd', async importOriginal => {
  const actual = await importOriginal<typeof import('antd')>();
  return {...actual, QRCode: () => <div data-testid="qr-stub" />};
});

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

function stubJson(url: string, body: unknown, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const path = String(input);
      if (path.startsWith(url)) {
        return Promise.resolve(jsonResponse(status, body));
      }
      return Promise.resolve(jsonResponse(404, {detail: `unmocked ${path}`}));
    }),
  );
}

function renderPage(node: React.ReactElement) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/']}>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const ME_ADMIN = {organization: {id: 'org1', name: '测试组织', status: 'active', credit_code: null}, role: 'admin'};
const ME_MEMBER = {organization: {id: 'org1', name: '测试组织', status: 'active', credit_code: null}, role: 'member'};
const ME_NONE = {organization: null, role: null};
const ORG_PLAN = {
  plan_id: 'pl1',
  name: '组织 5 席',
  audience: 'organization',
  status: 'active',
  price: 100,
  currency: 'CNY',
  billing_cycle: 'monthly',
  credits_included: 1000,
  bonus_credits: 100,
  validity_days: 365,
  seat_count: 5,
  config_version: 4,
};
const SUBSCRIPTION = {
  id: 'sub1',
  status: 'active',
  plan_snapshot_id: 'snap1',
  plan_id: 'pl1',
  code: 'org-plan-code',
  name: '组织快照套餐',
  billing_cycle: 'monthly',
  price: 100,
  currency: 'CNY',
  credits_included: 1000,
  bonus_credits: 100,
  validity_days: 365,
  seat_count: 5,
  period_start: '2026-11-01T00:00:00Z',
  period_end: '2026-12-01T00:00:00Z',
  auto_renew: true,
  revision: 2,
};

beforeEach(() => {
  vi.unstubAllGlobals();
  localStorage.setItem('console_access_token', 'it-token');
});

describe('企业域角色门控（P-9）', () => {
  it('owner/admin 可见四组菜单；member 仅工作台与组织空间', () => {
    expect(ENTERPRISE_NAV.map(g => g.group)).toEqual(['工作台', '成员与额度', '治理', '套餐与用量']);
    const memberNav = enterpriseNavForRole('member');
    expect(memberNav.map(g => g.group)).toEqual(['工作台', '治理']);
    expect(memberNav.flatMap(g => g.children.map(c => c.path))).toEqual(['/ent', '/ent/spaces']);
    expect(ENTERPRISE_NAV.some(g => g.group === '组织用量')).toBe(false);
  });

  it('member 打开成员页提示需要 owner/admin（入口隐藏＋页面兜底）', async () => {
    stubJson('/api/v1/me/organization', ME_MEMBER);
    renderPage(<MembersPage />);
    await waitFor(() => expect(screen.getByText(/owner\/admin 权限/)).toBeTruthy());
  });
});

describe('工作台空态与开通向导（US-ENT-15）', () => {
  it('无归属空态只提供固定席位套餐选择，组织名必填才可进入支付步', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        String(input).startsWith('/api/v1/me/organization')
          ? Promise.resolve(jsonResponse(200, ME_NONE))
          : Promise.resolve(jsonResponse(200, [ORG_PLAN])),
      ),
    );
    renderPage(<WorkspacePage />);
    expect(await screen.findByText(/开通组织，与团队共享席位与积分/)).toBeTruthy();
    expect(screen.getAllByText('选择组织套餐').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    expect(screen.getByRole('button', {name: /下一步/})).toBeDisabled();
  });
});

describe('成员管理（US-ENT-05/17；二次确认文案）', () => {
  it('成员列表渲染＋移除确认含「在途任务将先完成结算」', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const path = String(input);
      if (path.startsWith('/api/v1/me/organization')) {
        return Promise.resolve(jsonResponse(200, ME_ADMIN));
      }
      if (path.startsWith('/api/v1/organizations/org1/members')) {
        return Promise.resolve(
          jsonResponse(200, {
            members: [
              {account_id: 'acc1', email: 'member@example.com', role: 'member', status: 'active', membership_version: 1, joined_at: null, left_at: null},
              {account_id: 'acc2', email: 'boss@example.com', role: 'owner', status: 'active', membership_version: 1, joined_at: null, left_at: null},
            ],
          }),
        );
      }
      return Promise.resolve(jsonResponse(404, {detail: `unmocked ${path}`}));
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<MembersPage />);
    expect(await screen.findByText('member@example.com')).toBeTruthy();
    expect(screen.getByText('owner 须经转让变更')).toBeTruthy();
    await userEvent.click(screen.getByText(/移\s*除/));
    expect(await screen.findByText(/在途任务将先完成结算/)).toBeTruthy();
  });
});

describe('组织套餐（US-ENT-16；订阅快照与支付轮询）', () => {
  it('展示快照权益，下单提交 plan_id/config_version 且不提交 seats', async () => {
    let orderStatus = 'created';
    let orderBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith('/api/v1/me/organization')) {
        return Promise.resolve(jsonResponse(200, ME_ADMIN));
      }
      if (path.startsWith('/api/v1/organizations/org1/subscription')) {
        return Promise.resolve(jsonResponse(200, SUBSCRIPTION));
      }
      if (path.startsWith('/api/v1/organizations/org1')) {
        return Promise.resolve(
          jsonResponse(200, {id: 'org1', name: '测试组织', credit_code: null, status: 'active', seats: {total: 5, active_used: 1, pending_invitations: 0}}),
        );
      }
      if (path.startsWith('/api/v1/public/plans')) {
        return Promise.resolve(jsonResponse(200, [ORG_PLAN]));
      }
      if (path === '/api/v1/orders' && init?.method === 'POST') {
        orderBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Promise.resolve(
          jsonResponse(200, {id: 'ord1', order_type: 'renewal', status: 'created', amount: '100.00', out_trade_no: 'UW1', code_url: 'fake://pay/UW1'}),
        );
      }
      if (path.startsWith('/api/v1/orders/')) {
        return Promise.resolve(jsonResponse(200, {id: 'ord1', order_type: 'renewal', status: orderStatus, amount: '100.00', out_trade_no: 'UW1', code_url: 'fake://pay/UW1'}));
      }
      return Promise.resolve(jsonResponse(404, {detail: `unmocked ${path}`}));
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<OrgPlanPage />);

    expect(await screen.findByText('snap1')).toBeTruthy();
    expect(screen.getByText('组织快照套餐（org-plan-code）')).toBeTruthy();
    expect(screen.getByText('365 天')).toBeTruthy();
    expect(screen.getByText(/CNY 100/)).toBeTruthy();
    expect(screen.getByText(/5 席 · 已用 1 · 待接受 0/)).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', {name: /续费\/升级/}));
    expect(await screen.findByText(/等待支付确认/)).toBeTruthy();
    expect(screen.getByTestId('qr-stub')).toBeTruthy();
    expect(orderBody).toEqual({plan_id: 'pl1', config_version: 4});

    orderStatus = 'payment_conflict';
    await waitFor(() => expect(screen.getByText(/人工处置/)).toBeTruthy(), {timeout: 6000});
  });

  it('下单配置冲突后刷新在售套餐并要求重新选择', async () => {
    let planReads = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith('/api/v1/me/organization')) {
        return Promise.resolve(jsonResponse(200, ME_ADMIN));
      }
      if (path.startsWith('/api/v1/organizations/org1/subscription')) {
        return Promise.resolve(jsonResponse(200, SUBSCRIPTION));
      }
      if (path.startsWith('/api/v1/organizations/org1')) {
        return Promise.resolve(
          jsonResponse(200, {id: 'org1', name: '测试组织', credit_code: null, status: 'active', seats: {total: 5, active_used: 1, pending_invitations: 0}}),
        );
      }
      if (path.startsWith('/api/v1/public/plans')) {
        planReads += 1;
        return Promise.resolve(jsonResponse(200, [{...ORG_PLAN, config_version: planReads > 1 ? 5 : 4}]));
      }
      if (path === '/api/v1/orders' && init?.method === 'POST') {
        return Promise.resolve(jsonResponse(409, {status: 409, code: 'PLAN_CONFIG_CHANGED', detail: '套餐配置已变化'}));
      }
      return Promise.resolve(jsonResponse(404, {detail: `unmocked ${path}`}));
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<OrgPlanPage />);
    expect(await screen.findByText('snap1')).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', {name: /续费\/升级/}));

    expect(await screen.findByText(/套餐配置已变化/)).toBeTruthy();
    await waitFor(() => expect(planReads).toBeGreaterThanOrEqual(2));
    expect(screen.queryByTestId('qr-stub')).toBeNull();
  }, 10000);
});

describe('写操作失败反馈（F-19；runOp 统一出口）', () => {
  it('席位已满创建邀请→页面出现 ORG_SEAT_FULL 问题体 detail 文案', async () => {
    const seatFullDetail = '席位已满：active 5 名成员已达有效席位上限，请先扩容或撤回待接受邀请';
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith('/api/v1/me/organization')) {
        return Promise.resolve(jsonResponse(200, ME_ADMIN));
      }
      if (path.startsWith('/api/v1/organizations/org1/members')) {
        return Promise.resolve(jsonResponse(200, {members: []}));
      }
      if (path === '/api/v1/organizations/org1/invitations' && init?.method === 'POST') {
        return Promise.resolve(
          jsonResponse(409, {
            type: 'https://uwork.example.com/errors/organization',
            title: '席位配额已满',
            status: 409,
            code: 'ORG_SEAT_FULL',
            detail: seatFullDetail,
          }),
        );
      }
      return Promise.resolve(jsonResponse(404, {detail: `unmocked ${path}`}));
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<MembersPage />);
    await userEvent.click(await screen.findByRole('tab', {name: /邀请管理/}));
    const input = document.querySelector<HTMLInputElement>('.ant-select-input, input[placeholder]');
    expect(input).toBeTruthy();
    fireEvent.change(input!, {target: {value: 'new@example.com'}});
    const send = screen.getByRole('button', {name: /发送\s*邀请/}) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    await userEvent.click(send);
    expect(await screen.findByText(seatFullDetail)).toBeTruthy();
  });
});

describe('单邀发送（T15；输入校验＋成功反馈＋失败 detail）', () => {
  it('空值/无 @ 禁发；发送成功提示并清空输入；失败展示问题体 detail', async () => {
    const seatFullDetail = '席位已满：active 5 名成员已达有效席位上限，请先扩容或撤回待接受邀请';
    let postCount = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith('/api/v1/me/organization')) {
        return Promise.resolve(jsonResponse(200, ME_ADMIN));
      }
      if (path.startsWith('/api/v1/organizations/org1/members')) {
        return Promise.resolve(jsonResponse(200, {members: []}));
      }
      if (path === '/api/v1/organizations/org1/invitations') {
        if (init?.method === 'POST') {
          postCount += 1;
          if (postCount === 1) {
            return Promise.resolve(
              jsonResponse(200, {
                id: 'inv1',
                invited_email: 'new@example.com',
                role: 'member',
                status: 'pending',
                expires_at: '2026-11-29T00:00:00Z',
                accepted_at: null,
              }),
            );
          }
          return Promise.resolve(
            jsonResponse(409, {status: 409, code: 'ORG_SEAT_FULL', detail: seatFullDetail}),
          );
        }
        return Promise.resolve(jsonResponse(200, {invitations: []}));
      }
      return Promise.resolve(jsonResponse(404, {detail: `unmocked ${path}`}));
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<MembersPage />);
    await userEvent.click(await screen.findByRole('tab', {name: /邀请管理/}));
    const input = (await screen.findByPlaceholderText(/被邀邮箱/)) as HTMLInputElement;
    const send = () => screen.getByRole('button', {name: /发送\s*邀请/}) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    await userEvent.type(input, 'not-an-email');
    expect(send().disabled).toBe(true);
    await userEvent.clear(input);
    await userEvent.type(input, 'new@example.com');
    expect(send().disabled).toBe(false);
    await userEvent.click(send());
    expect(await screen.findByText(/邀请已发送/)).toBeTruthy();
    await waitFor(() => expect(input.value).toBe(''));
    await userEvent.type(input, 'full@example.com');
    await userEvent.click(send());
    expect(await screen.findByText(seatFullDetail)).toBeTruthy();
  });
});

describe('StatusTag 注册表扩充', () => {
  it('expired/revoked/closed/archived 归终态弱化语义并回显中文标签', () => {
    render(
      <>
        <StatusTag status="expired" />
        <StatusTag status="revoked" />
        <StatusTag status="closed" />
        <StatusTag status="archived" />
      </>,
    );
    expect(screen.getByText('已过期')).toBeTruthy();
    expect(screen.getByText('已撤销')).toBeTruthy();
    expect(screen.getByText('已关闭')).toBeTruthy();
    expect(screen.getByText('已归档')).toBeTruthy();
    expect(classifyStatus('expired')).toBe('retired');
    expect(classifyStatus('revoked')).toBe('retired');
    expect(classifyStatus('closed')).toBe('retired');
    expect(classifyStatus('archived')).toBe('retired');
  });
});

describe('开通向导支付步（T15；共享 PaymentModal）', () => {
  it('下单提交当前套餐与组织信息，不提交席位；paid 收敛后建团完成', async () => {
    let orderStatus = 'created';
    let postOrders = 0;
    let orderBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith('/api/v1/me/organization')) {
        return Promise.resolve(jsonResponse(200, postOrders > 0 ? ME_ADMIN : ME_NONE));
      }
      if (path.startsWith('/api/v1/public/plans')) {
        return Promise.resolve(jsonResponse(200, [ORG_PLAN]));
      }
      if (path === '/api/v1/orders' && init?.method === 'POST') {
        postOrders += 1;
        orderBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return Promise.resolve(
          jsonResponse(200, {
            id: 'ord9',
            order_type: 'first',
            status: 'created',
            amount: '100.00',
            out_trade_no: 'UW9',
            code_url: 'weixin://wxpay/bizpayurl?pr=uwork-t15',
          }),
        );
      }
      if (path.startsWith('/api/v1/orders/ord9')) {
        return Promise.resolve(
          jsonResponse(200, {
            id: 'ord9',
            order_type: 'first',
            status: orderStatus,
            amount: '100.00',
            out_trade_no: 'UW9',
          }),
        );
      }
      return Promise.resolve(jsonResponse(404, {detail: `unmocked ${path}`}));
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<WorkspacePage />);
    await userEvent.click((await screen.findAllByRole('combobox'))[0]);
    await userEvent.click((await screen.findAllByText(/组织 5 席/))[0]);
    await userEvent.click(screen.getByRole('button', {name: /下一步/}));
    await userEvent.type(await screen.findByPlaceholderText(/组织名称/), '整测组织');
    await userEvent.type(await screen.findByPlaceholderText(/统一社会信用代码/), '91310000MA1EXAMPLE');
    await userEvent.click(screen.getByRole('button', {name: /去支付/}));
    await userEvent.click(screen.getByRole('button', {name: /生成订单并支付/}));
    expect(await screen.findByTestId('qr-stub')).toBeTruthy();
    expect(orderBody).toEqual({
      plan_id: 'pl1',
      config_version: 4,
      organization_name: '整测组织',
      credit_code: '91310000MA1EXAMPLE',
    });
    expect(orderBody).not.toHaveProperty('seats');

    await userEvent.click(screen.getByRole('button', {name: 'Close'}));
    const modalWrap = screen.getByTestId('qr-stub').closest('.ant-modal-wrap') as HTMLElement;
    await waitFor(() => expect(modalWrap.style.display).toBe('none'));
    expect(screen.getAllByText(/订单保留，可重新发起支付/).length).toBeGreaterThan(0);
    await userEvent.click(await screen.findByRole('button', {name: /生成订单并支付/}));
    expect(await screen.findByTestId('qr-stub')).toBeTruthy();
    orderStatus = 'paid';
    await waitFor(() => expect(screen.getByText(/建团完成/)).toBeTruthy(), {timeout: 6000});
    await screen.findByText(/我的角色/);
  });
});

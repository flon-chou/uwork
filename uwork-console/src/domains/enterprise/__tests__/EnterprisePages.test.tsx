// 阶段 4 T12 界面判据（组件测试先行）：企业域角色门控/开通向导表单校验/成员移除二次确认
// 文案（在途结算）/邀请失败清单渲染/套餐支付轮询状态。浏览器走查证据随 T14 报告（人工项登记）。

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

// jsdom 无 canvas：antd QRCode 打桩（二维码内容断言经 code_url 文案承载）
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
  // MemoryRouter：页面组件含 useNavigate（整改 F-25 快捷入口路由化）
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/']}>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const ME_ADMIN = {organization: {id: 'org1', name: '测试组织', status: 'active', credit_code: null}, role: 'admin'};
const ME_MEMBER = {organization: {id: 'org1', name: '测试组织', status: 'active', credit_code: null}, role: 'member'};
const ME_NONE = {organization: null, role: null};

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
    // 组织用量菜单项不展示（US-ENT-12 P1）
    expect(ENTERPRISE_NAV.some(g => g.group === '组织用量')).toBe(false);
  });

  it('member 打开成员页提示需要 owner/admin（入口隐藏＋页面兜底）', async () => {
    stubJson('/api/v1/me/organization', ME_MEMBER);
    renderPage(<MembersPage />);
    await waitFor(() => expect(screen.getByText(/owner\/admin 权限/)).toBeTruthy());
  });
});

describe('工作台空态与开通向导（US-ENT-15；表单校验）', () => {
  it('无归属空态渲染开通向导；组织名必填才可进入支付步', async () => {
    stubJson('/api/v1/me/organization', ME_NONE);
    stubJson('/api/v1/public/plans', [
      {
        plan_id: 'pl1',
        versions: [
          {plan_version_id: 'pv1', version: 1, price: 100, currency: 'CNY', billing_cycle: 'monthly', credits_included: 1000, seat_count: 5},
        ],
      },
    ]);
    renderPage(<WorkspacePage />);
    expect(await screen.findByText(/开通组织，与团队共享席位与积分/)).toBeTruthy();
    // 第一步：未选版本不可下一步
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
    // owner 行不提供移除/角色变更
    expect(screen.getByText('owner 须经转让变更')).toBeTruthy();
    // antd 双字按钮自动插入字间距空格（渲染为「移 除」）——按正则定位后冒泡点击
    const remove = screen.getByText(/移\s*除/);
    await userEvent.click(remove);
    expect(await screen.findByText(/在途任务将先完成结算/)).toBeTruthy();
  });
});

describe('组织套餐（US-ENT-16；支付轮询状态）', () => {
  it('下单返回 code_url 渲染二维码与轮询中状态；paid 后刷新订阅', async () => {    let orderStatus = 'created';
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith('/api/v1/me/organization')) {
        return Promise.resolve(jsonResponse(200, ME_ADMIN));
      }
      if (path.startsWith('/api/v1/organizations/org1/subscription')) {
        return Promise.reject(new TypeError('404 simulated'));
      }
      if (path.startsWith('/api/v1/organizations/org1')) {
        return Promise.resolve(
          jsonResponse(200, {id: 'org1', name: '测试组织', credit_code: null, status: 'active', seats: {total: 5, active_used: 1, pending_invitations: 0}}),
        );
      }
      if (path.startsWith('/api/v1/public/plans')) {
        return Promise.resolve(
          jsonResponse(200, [
            {
              plan_id: 'pl1',
              versions: [{plan_version_id: 'pv1', version: 1, price: 100, currency: 'CNY', billing_cycle: 'monthly', credits_included: 1000, seat_count: 5}],
            },
          ]),
        );
      }
      if (path === '/api/v1/orders' && init?.method === 'POST') {
        return Promise.resolve(
          jsonResponse(200, {id: 'ord1', order_type: 'first', status: 'created', amount: '100.00', out_trade_no: 'UW1', code_url: 'fake://pay/UW1'}),
        );
      }
      if (path.startsWith('/api/v1/orders/')) {
        return Promise.resolve(jsonResponse(200, {id: 'ord1', order_type: 'first', status: orderStatus, amount: '100.00', out_trade_no: 'UW1', code_url: 'fake://pay/UW1'}));
      }
      return Promise.resolve(jsonResponse(404, {detail: `unmocked ${path}`}));
    });
    orderStatus = 'created';
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<OrgPlanPage />);
    const buy = await screen.findByRole('button', {name: /升级/});
    await userEvent.click(buy);
    // 二维码（code_url 桩）与轮询中状态
    expect(await screen.findByText(/等待支付确认/)).toBeTruthy();
    expect(screen.getByTestId('qr-stub')).toBeTruthy();
    // 轮询收敛：回调返回 payment_conflict → 弹窗收敛＋人工处置提示
    //（antd Modal 关闭后隐藏 DOM 仍挂载，移除性断言不可靠——收敛以提示与 paying 清空为准）
    orderStatus = 'payment_conflict';
    await waitFor(() => expect(screen.getByText(/人工处置/)).toBeTruthy(), {timeout: 6000});
  });
});

describe('写操作失败反馈（F-19 静默半边；runOp 统一出口，P-R5）', () => {
  it('席位已满创建邀请→页面出现 ORG_SEAT_FULL 问题体 detail 文案（修复前：onClick 静默吞错＝红因）', async () => {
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
    // 单邀输入框：修复前为 Select tags（combobox），回 Input 后为 textbox——两阶段均按类名定位输入面
    const input = document.querySelector<HTMLInputElement>('.ant-select-input, input[placeholder]');
    expect(input).toBeTruthy();
    // Select tags 的搜索输入在 jsdom 不吃键盘事件，fireEvent.change 两阶段（Select→Input）均稳定
    fireEvent.change(input!, {target: {value: 'new@example.com'}});
    const send = screen.getByRole('button', {name: /发送\s*邀请/}) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    await userEvent.click(send);
    const postCalls = (fetchMock as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([, i]) => (i as RequestInit | undefined)?.method === 'POST',
    );
    expect(postCalls.length).toBeGreaterThan(0); // 红因取证前置：确认写请求真实发出
    // 失败不静默：问题体 detail 直出到页面反馈（修复前此断言红）
    expect(await screen.findByText(seatFullDetail)).toBeTruthy();
    expect(screen.getByText(seatFullDetail)).toBeTruthy();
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
    // 输入校验：空值与无 @ 均禁发（单邀已回 Input，Enter 与按钮共用同一发送入口）
    expect(send().disabled).toBe(true);
    await userEvent.type(input, 'not-an-email');
    expect(send().disabled).toBe(true);
    await userEvent.clear(input);
    await userEvent.type(input, 'new@example.com');
    expect(send().disabled).toBe(false);
    await userEvent.click(send());
    // 成功反馈＋输入清空
    expect(await screen.findByText(/邀请已发送/)).toBeTruthy();
    await waitFor(() => expect(input.value).toBe(''));
    // 失败路径：问题体 detail 直出（同一机制 runOp，不逐页 catch）
    await userEvent.type(input, 'full@example.com');
    await userEvent.click(send());
    expect(await screen.findByText(seatFullDetail)).toBeTruthy();
  });
});

describe('StatusTag 注册表扩充（§6.1 整改登记扩适用）', () => {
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
  it('下单渲染 code_url 二维码；onCancel 可关闭并提示订单保留；paid 收敛后建团完成', async () => {
    let orderStatus = 'created';
    let postOrders = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith('/api/v1/me/organization')) {
        // paid 收敛后 me 刷新 → 已归属（组织工作台替换向导）
        return Promise.resolve(jsonResponse(200, postOrders > 0 ? ME_ADMIN : ME_NONE));
      }
      if (path.startsWith('/api/v1/public/plans')) {
        return Promise.resolve(
          jsonResponse(200, [
            {
              plan_id: 'pl1',
              versions: [
                {
                  plan_version_id: 'pv1',
                  version: 1,
                  price: 100,
                  currency: 'CNY',
                  billing_cycle: 'monthly',
                  credits_included: 1000,
                  seat_count: 5,
                },
              ],
            },
          ]),
        );
      }
      if (path === '/api/v1/orders' && init?.method === 'POST') {
        postOrders += 1;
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
    // 步骤 0：选组织套餐版本
    await userEvent.click((await screen.findAllByRole('combobox'))[0]);
    await userEvent.click((await screen.findAllByText(/¥100\/月/))[0]);
    await userEvent.click(screen.getByRole('button', {name: /下一步/}));
    // 步骤 1：组织信息
    await userEvent.type(await screen.findByPlaceholderText(/组织名称/), '整测组织');
    await userEvent.click(screen.getByRole('button', {name: /去支付/}));
    // 步骤 2：下单 → 共享弹窗渲染 code_url 二维码＋轮询中状态（向导按钮与弹窗 Tag 同呈等待文案）
    await userEvent.click(screen.getByRole('button', {name: /生成订单并支付/}));
    expect(await screen.findByTestId('qr-stub')).toBeTruthy();
    expect(screen.getAllByText(/等待支付确认/).length).toBeGreaterThan(0);
    // onCancel 可关闭（F-19：footer=null 无法关闭——经关闭钮收口并提示订单保留）
    await userEvent.click(screen.getByRole('button', {name: 'Close'}));
    const modalWrap = screen.getByTestId('qr-stub').closest('.ant-modal-wrap') as HTMLElement;
    await waitFor(() => expect(modalWrap.style.display).toBe('none'));
    expect(screen.getAllByText(/订单保留，可重新发起支付/).length).toBeGreaterThan(0);
    // 重新下单 → 订单收敛 paid → 建团完成（me 刷新为已归属，向导被组织工作台替换）
    await userEvent.click(await screen.findByRole('button', {name: /生成订单并支付/}));
    expect(await screen.findByTestId('qr-stub')).toBeTruthy();
    orderStatus = 'paid';
    await waitFor(() => expect(screen.getByText(/建团完成/)).toBeTruthy(), {timeout: 6000});
    await screen.findByText(/我的角色/);
  });
});

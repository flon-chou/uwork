// US-PLT-11 界面：常量项开关禁用、影响预览展示、二次确认 diff。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import AuthConfigPage from '../AuthConfigPage';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const CONFIG = {
  version: 3,
  login_methods: {email_password: true, phone_password: false, wechat: true},
  registration: {
    email: true,
    open_registration: true,
    email_domain_allowlist: [],
    human_verification: 'off',
  },
  login_page: {default_method: 'email_password', method_order: ['email_password']},
  updated_by: 'op-123',
};

function renderPage() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <AuthConfigPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('AuthConfigPage', () => {
  it('系统配置登录子页只保留 h2 与配置分区，不渲染整页 Card', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, CONFIG)));
    const {container} = renderPage();

    expect(await screen.findByRole('heading', {name: '登录注册配置', level: 2})).toBeInTheDocument();
    expect(screen.queryByRole('heading', {level: 1})).toBeNull();
    expect(container.querySelector('.ant-card-body')).toBeNull();
  });

  it('九项配置归入状态摘要、登录方式、注册规则、登录页四个语义分区', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, CONFIG)));
    renderPage();
    await screen.findByText(/当前版本 v3/);

    const sections = [
      {
        name: '状态摘要',
        texts: [/当前版本 v3/, /最近变更操作人：op-123/],
      },
      {
        name: '登录方式',
        texts: ['邮箱+密码登录（常量，恒开）', '手机号+密码登录', '微信登录'],
      },
      {
        name: '注册规则',
        texts: [
          '邮箱注册（常量，恒开）',
          '开放注册总开关',
          '邮箱域名白名单（空＝不限）',
          '人机验证',
        ],
      },
      {
        name: '登录页',
        texts: ['登录页默认方式', '展示顺序'],
      },
    ];

    for (const section of sections) {
      const region = screen.getByRole('region', {name: section.name});
      expect(within(region).getByRole('heading', {name: section.name, level: 3})).toBeInTheDocument();
      for (const text of section.texts) {
        expect(within(region).getByText(text)).toBeInTheDocument();
      }
    }
  });

  it('展示版本与最近变更操作人；常量项开关禁用', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, CONFIG)));
    renderPage();
    expect(await screen.findByText(/当前版本 v3/)).toBeInTheDocument();
    expect(screen.getByText(/最近变更操作人：op-123/)).toBeInTheDocument();
    // 常量两项禁用
    const disabledSwitches = document.querySelectorAll('button.ant-switch-disabled');
    expect(disabledSwitches.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/邮箱\+密码登录（常量，恒开）/)).toBeInTheDocument();
    expect(screen.getByText(/邮箱注册（常量，恒开）/)).toBeInTheDocument();
  });

  it('影响预览展示受影响账号数并进入二次确认', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      const target = String(url);
      if (target.includes('impact-preview')) {
        return jsonResponse(200, {
          wechat_login_disabled: {
            description: '仅用微信登录且未设密码的账号（登录页引导「通过已验证邮箱设置密码」）',
            accounts: 7,
          },
        });
      }
      if (target.includes('auth-config')) {
        return jsonResponse(200, CONFIG);
      }
      return jsonResponse(200, CONFIG);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage();
    await screen.findByText(/当前版本 v3/);
    await userEvent.click(screen.getByRole('button', {name: '预览并发布'}));
    await waitFor(() =>
      expect(screen.getAllByText(/仅用微信登录且未设密码的账号/).length).toBeGreaterThan(0),
    );
    expect(screen.getByText(/7 个账号/)).toBeInTheDocument();
    expect(screen.getByText(/二次确认：发布登录配置/)).toBeInTheDocument();
    // 确认后 PUT
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/auth-config',
        expect.objectContaining({method: 'PUT'}),
      ),
    );
  });

  it('常量项置关被服务端拒绝时的错误呈现（AUTH_CONSTANT_REQUIRED）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        const target = String(url);
        if (String(target).includes('PUT')) {
          return jsonResponse(400, {
            status: 400,
            code: 'AUTH_CONSTANT_REQUIRED',
            detail: '邮箱/密码登录与邮箱注册为常量项，不可关闭（§7.2.3）',
          });
        }
        return jsonResponse(200, CONFIG);
      }),
    );
    renderPage();
    await screen.findByText(/当前版本 v3/);
    expect(screen.getByText(/常量项（邮箱\/密码登录、邮箱注册）不可关闭/)).toBeInTheDocument();
  });
});

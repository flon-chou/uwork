// US-PLT-11 界面：三段式布局、常量项禁用、影响预览与二次确认。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@/test/render';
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
  it('登录与注册页由摘要、三张设置卡片与保存条组成', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, CONFIG)));
    renderPage();

    expect(await screen.findByRole('heading', {name: '登录方式', level: 3})).toBeInTheDocument();
    expect(screen.getByText('已开启登录方式')).toBeInTheDocument();
    expect(screen.getByText('注册')).toBeInTheDocument();
    expect(screen.getByText('强制下线')).toBeInTheDocument();
    for (const title of ['注册规则', '登录页']) {
      expect(screen.getByRole('heading', {name: title, level: 3})).toBeInTheDocument();
    }
    expect(screen.getByText('所有更改已保存')).toBeInTheDocument();
    expect(screen.queryByRole('heading', {level: 1})).toBeNull();
  });

  it('展示版本与最近变更操作人，常量项开关禁用', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, CONFIG)));
    renderPage();

    expect(await screen.findByText(/当前版本 v3/)).toBeInTheDocument();
    expect(screen.getByText(/最近变更操作人：op-123/)).toBeInTheDocument();
    expect(
      screen.getByRole('switch', {name: '邮箱+密码登录（常量，恒开）'}),
    ).toBeDisabled();
    expect(screen.getByRole('switch', {name: '邮箱注册（常量，恒开）'})).toBeDisabled();
  });

  it('字段改动启用保存与重置，重置恢复最近加载值', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, CONFIG)));
    renderPage();
    const phoneLogin = await screen.findByRole('switch', {name: '手机号+密码登录'});
    expect(phoneLogin).not.toBeChecked();

    await userEvent.click(phoneLogin);

    expect(phoneLogin).toBeChecked();
    expect(screen.getByText('有未保存的更改')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '保存'})).toBeEnabled();
    await userEvent.click(screen.getByRole('button', {name: '重置'}));
    expect(phoneLogin).not.toBeChecked();
    expect(screen.getByText('所有更改已保存')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '保存'})).toBeDisabled();
  });

  it('保存前展示受影响账号数并进入二次确认', async () => {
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
      return jsonResponse(200, CONFIG);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage();
    await screen.findByText(/当前版本 v3/);
    await userEvent.click(screen.getByRole('switch', {name: '微信登录'}));
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() =>
      expect(screen.getAllByText(/仅用微信登录且未设密码的账号/).length).toBeGreaterThan(0),
    );
    expect(screen.getByText(/7 个账号/)).toBeInTheDocument();
    expect(screen.getByText(/二次确认：发布登录配置/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/auth-config',
        expect.objectContaining({method: 'PUT'}),
      ),
    );
    expect(await screen.findByText('所有更改已保存')).toBeInTheDocument();
  });

  it('常量项不可关闭的说明持续可见', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, CONFIG)));
    renderPage();

    expect(await screen.findByText(/常量项（邮箱\/密码登录、邮箱注册）不可关闭/)).toBeInTheDocument();
  });
});

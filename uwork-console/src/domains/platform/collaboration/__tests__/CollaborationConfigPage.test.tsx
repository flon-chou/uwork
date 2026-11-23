// 协同配置路由壳：深层链接恢复 Tab、根路由默认登录配置、切换 Tab 同步 URL。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import CollaborationConfigPage from '../CollaborationConfigPage';

const AUTH_CONFIG = {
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
};

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

function CurrentPath() {
  const location = useLocation();
  return <output data-testid="current-path">{location.pathname}</output>;
}

function renderPage(path: string) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <CurrentPath />
        <Routes>
          <Route path="/ops/collaboration/*" element={<CollaborationConfigPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === '/api/v1/admin/auth-config') {
        return jsonResponse(200, AUTH_CONFIG);
      }
      if (path === '/api/v1/admin/mail-config/summary') {
        return jsonResponse(200, {configured: false});
      }
      return jsonResponse(404, {detail: `unmocked ${path}`});
    }),
  );
});

describe('CollaborationConfigPage', () => {
  it('协同配置为单入口且邮件 Tab 可从深层链接恢复', async () => {
    renderPage('/ops/collaboration/mail');

    expect(await screen.findByRole('tab', {name: '邮件服务'})).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('tab', {name: '登录与注册'})).toHaveAttribute(
      'aria-selected',
      'false',
    );
    expect(await screen.findByRole('heading', {name: '邮件服务'})).toBeInTheDocument();
    expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/collaboration/mail');
  });

  it('根路由默认进入登录与注册 Tab', async () => {
    renderPage('/ops/collaboration');

    await waitFor(() =>
      expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/collaboration/auth'),
    );
    expect(screen.getByRole('tab', {name: '登录与注册'})).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('切换页内 Tab 时同步 URL 并渲染目标配置页', async () => {
    renderPage('/ops/collaboration/auth');
    expect(await screen.findByRole('heading', {name: '登录注册配置'})).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', {name: '邮件服务'}));

    await waitFor(() =>
      expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/collaboration/mail'),
    );
    expect(screen.getByRole('tab', {name: '邮件服务'})).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await screen.findByRole('heading', {name: '邮件服务'})).toBeInTheDocument();
  });

  it('未匹配子路径重定向到登录与注册 Tab，不留下空白内容区', async () => {
    renderPage('/ops/collaboration/unknown');

    await waitFor(() =>
      expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/collaboration/auth'),
    );
    expect(screen.getByRole('tab', {name: '登录与注册'})).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await screen.findByRole('heading', {name: '登录注册配置'})).toBeInTheDocument();
  });
});

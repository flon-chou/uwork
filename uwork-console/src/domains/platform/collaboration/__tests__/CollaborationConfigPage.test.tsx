// 系统配置路由壳：单一 h1、桌面二级导航、移动 Segmented、URL 深链与未知路径回退。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@/test/render';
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

function setViewport(desktop: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: desktop && query.includes('min-width: 768px'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })),
  });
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
  setViewport(true);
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
  it('系统配置只有一个 h1，桌面二级导航恢复邮件深链', async () => {
    renderPage('/ops/collaboration/mail');

    expect(await screen.findByRole('heading', {name: '系统配置', level: 1})).toBeInTheDocument();
    expect(screen.getAllByRole('heading', {level: 1})).toHaveLength(1);
    const navigation = screen.getByRole('navigation', {name: '系统配置导航'});
    expect(within(navigation).getByRole('button', {name: '邮件服务'})).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(await screen.findByRole('heading', {name: '邮件服务', level: 2})).toBeInTheDocument();
    expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/collaboration/mail');
  });

  it('根路由默认进入登录与注册', async () => {
    renderPage('/ops/collaboration');

    await waitFor(() =>
      expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/collaboration/auth'),
    );
    expect(screen.getByRole('button', {name: '登录与注册'})).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('切换桌面二级导航时同步 URL 并渲染目标配置页', async () => {
    renderPage('/ops/collaboration/auth');
    expect(await screen.findByRole('heading', {name: '登录注册配置', level: 2})).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', {name: '邮件服务'}));

    await waitFor(() =>
      expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/collaboration/mail'),
    );
    expect(await screen.findByRole('heading', {name: '邮件服务', level: 2})).toBeInTheDocument();
  });

  it('未匹配子路径重定向到登录与注册，不留下空白内容区', async () => {
    renderPage('/ops/collaboration/unknown');

    await waitFor(() =>
      expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/collaboration/auth'),
    );
    expect(await screen.findByRole('heading', {name: '登录注册配置', level: 2})).toBeInTheDocument();
  });

  it('窄屏使用顶部 Segmented 且不渲染桌面二级导航', async () => {
    setViewport(false);
    renderPage('/ops/collaboration/auth');

    const segmented = await screen.findByLabelText('系统配置移动导航');
    expect(segmented).toHaveClass('ant-segmented');
    expect(screen.queryByRole('navigation', {name: '系统配置导航'})).toBeNull();
    await userEvent.click(within(segmented).getByText('邮件服务'));
    await waitFor(() =>
      expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/collaboration/mail'),
    );
  });
});

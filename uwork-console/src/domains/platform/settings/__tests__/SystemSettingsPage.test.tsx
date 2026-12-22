import {render, screen, waitFor, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, Navigate, Route, Routes, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {SaveBar} from '../SaveBar';
import SystemSettingsPage from '../SystemSettingsPage';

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
  return render(
    <MemoryRouter initialEntries={[path]}>
      <CurrentPath />
      <Routes>
        <Route path="/ops/settings" element={<SystemSettingsPage />}>
          <Route index element={<Navigate to="/ops/settings/auth" replace />} />
          <Route path="auth" element={<div>登录与注册内容</div>} />
          <Route path="mail" element={<div>邮件服务内容</div>} />
          <Route path="billing" element={<div>计费设置内容</div>} />
          <Route path="model-defaults" element={<div>默认模型内容</div>} />
          <Route path="*" element={<Navigate to="/ops/settings/auth" replace />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  setViewport(true);
});

describe('SaveBar', () => {
  it('无改动时禁用保存与重置', () => {
    render(<SaveBar dirty={false} saving={false} onSave={() => {}} onReset={() => {}} />);

    expect(screen.getByRole('button', {name: '保存'})).toBeDisabled();
    expect(screen.getByRole('button', {name: '重置'})).toBeDisabled();
    expect(screen.getByText('所有更改已保存')).toBeInTheDocument();
  });
});

describe('SystemSettingsPage', () => {
  it('系统设置只有一个 h1，桌面分节恢复邮件深链', async () => {
    renderPage('/ops/settings/mail');

    expect(await screen.findByRole('heading', {name: '系统设置', level: 1})).toBeInTheDocument();
    expect(screen.getAllByRole('heading', {level: 1})).toHaveLength(1);
    const navigation = screen.getByRole('navigation', {name: '系统设置分节'});
    expect(within(navigation).getByRole('menuitem', {name: '邮件服务'})).toHaveClass(
      'ant-menu-item-selected',
    );
    expect(screen.getByText('邮件服务内容')).toBeInTheDocument();
    expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/settings/mail');
  });

  it('根路由默认进入登录与注册', async () => {
    renderPage('/ops/settings');

    await waitFor(() =>
      expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/settings/auth'),
    );
    expect(screen.getByRole('menuitem', {name: '登录与注册'})).toHaveClass(
      'ant-menu-item-selected',
    );
  });

  it('切换桌面分节时同步 URL 并渲染目标内容', async () => {
    renderPage('/ops/settings/auth');
    expect(await screen.findByText('登录与注册内容')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('menuitem', {name: '邮件服务'}));

    await waitFor(() =>
      expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/settings/mail'),
    );
    expect(screen.getByText('邮件服务内容')).toBeInTheDocument();
  });

  it('计费设置分节可深链直达并在分节导航中选中', async () => {
    renderPage('/ops/settings/billing');

    const navigation = await screen.findByRole('navigation', {name: '系统设置分节'});
    expect(within(navigation).getByRole('menuitem', {name: '计费设置'})).toHaveClass(
      'ant-menu-item-selected',
    );
    expect(screen.getByText('计费设置内容')).toBeInTheDocument();
    expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/settings/billing');
  });

  it('默认模型分节可深链直达并在分节导航中选中', async () => {
    renderPage('/ops/settings/model-defaults');

    const navigation = await screen.findByRole('navigation', {name: '系统设置分节'});
    expect(within(navigation).getByRole('menuitem', {name: '默认模型'})).toHaveClass(
      'ant-menu-item-selected',
    );
    expect(screen.getByText('默认模型内容')).toBeInTheDocument();
    expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/settings/model-defaults');
  });

  it('未匹配子路径重定向到登录与注册，不留下空白内容区', async () => {
    renderPage('/ops/settings/unknown');

    await waitFor(() =>
      expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/settings/auth'),
    );
    expect(screen.getByText('登录与注册内容')).toBeInTheDocument();
  });

  it('窄屏使用顶部 Segmented 且不渲染桌面分节导航', async () => {
    setViewport(false);
    renderPage('/ops/settings/auth');

    const segmented = await screen.findByLabelText('系统设置移动导航');
    expect(segmented).toHaveClass('ant-segmented');
    expect(screen.queryByRole('navigation', {name: '系统设置分节'})).toBeNull();
    await userEvent.click(within(segmented).getByText('邮件服务'));
    await waitFor(() =>
      expect(screen.getByTestId('current-path')).toHaveTextContent('/ops/settings/mail'),
    );
  });
});

// 能力类别管理页：状态走 StatusTag、下架走 ConfirmChange（影响面+diff）、编辑弹窗走市场表面。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {App as AntdApp} from 'antd';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  delistCategory,
  manageCategories,
  restoreCategory,
  type CapabilityCategory,
} from '@/api/capabilityCategories';
import CapabilityCategoryPage from '../CapabilityCategoryPage';

vi.mock('@/api/capabilityCategories', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/capabilityCategories')>()),
  manageCategories: vi.fn(),
  delistCategory: vi.fn(),
  restoreCategory: vi.fn(),
}));

const rows: CapabilityCategory[] = [
  {
    code: 'product-design',
    label: '产品设计',
    applies_to: ['skill', 'plugin'],
    sort_order: 1,
    status: 'published',
    reference_count: 3,
  },
  {
    code: 'legacy',
    label: '旧类',
    applies_to: ['connector'],
    sort_order: 2,
    status: 'unpublished',
    reference_count: 0,
  },
];

function renderPage() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <CapabilityCategoryPage />
      </AntdApp>
    </QueryClientProvider>,
  );
}

describe('CapabilityCategoryPage', () => {
  beforeEach(() => {
    vi.mocked(manageCategories).mockResolvedValue(rows);
    vi.mocked(delistCategory).mockResolvedValue({...rows[0]!, status: 'unpublished'});
    vi.mocked(restoreCategory).mockResolvedValue({...rows[1]!, status: 'published'});
  });

  it('状态列使用 StatusTag 胶囊；下架经 ConfirmChange 二次确认并提示生效口径', async () => {
    renderPage();
    expect(await screen.findByText('产品设计')).toBeInTheDocument();
    expect(screen.getByText('已启用').closest('.mk-chip--success')).not.toBeNull();
    expect(screen.getByText('已下架').closest('.mk-chip--muted')).not.toBeNull();

    await userEvent.click(screen.getByRole('button', {name: /下\s*架/}));
    expect(await screen.findByText('二次确认：下架类别 产品设计')).toBeInTheDocument();
    expect(screen.getByText(/当前被 3 个能力引用/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认下架'}));

    await waitFor(() => expect(delistCategory).toHaveBeenCalledWith('product-design'));
    expect(await screen.findByText(/类别已下架（存量能力仍显示类别名/)).toBeInTheDocument();
  });

  it('新建/编辑弹窗使用市场表面（data-mk-theme 作用域）', async () => {
    renderPage();
    await screen.findByText('产品设计');
    await userEvent.click(screen.getAllByRole('button', {name: /编\s*辑/})[0]!);
    expect(await screen.findByText('编辑类别')).toBeInTheDocument();
    await waitFor(() =>
      expect(document.querySelector('.ant-modal-root [data-mk-theme]')).not.toBeNull());
  });
});

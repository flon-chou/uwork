// 魔搭 MCP 导入（第二轮）：跨页多选不丢 env_keys（selected 持有条目对象）。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {App as AntdApp} from 'antd';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {importExternalMcp, searchExternalMcp, type ExternalMcpItem} from '@/api/catalog';
import ModelscopeMcpImportModal from '../ModelscopeMcpImportModal';

vi.mock('@/api/catalog', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/catalog')>()),
  searchExternalMcp: vi.fn(),
  importExternalMcp: vi.fn(async () => ({
    items: [],
  })),
  previewExternalMcp: vi.fn(async () => ({publisher: 'demo', readme: ''})),
  publishVersion: vi.fn(async () => ({})),
  fetchCapabilityIconObjectUrl: vi.fn(async () => null),
}));

vi.mock('@/components/capability/CategorySelect', () => ({
  default: () => <div>类别选择</div>,
}));

function item(publisher: string, displayName: string, envKeys: string[]): ExternalMcpItem {
  return {
    publisher,
    display_name: displayName,
    summary: `${displayName} 简介`,
    config_available: true,
    exists: false,
    env_keys: envKeys,
  };
}

function renderModal() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <ModelscopeMcpImportModal open onClose={vi.fn()} />
      </AntdApp>
    </QueryClientProvider>,
  );
}

describe('ModelscopeMcpImportModal（第二轮：跨页选择）', () => {
  beforeEach(() => {
    vi.mocked(searchExternalMcp).mockReset();
    vi.mocked(importExternalMcp).mockClear();
    vi.mocked(searchExternalMcp).mockImplementation(async (_keyword, page = 1) => {
      if (page === 1) {
        const items = [item('org/first', '第一项', ['FIRST_KEY'])];
        for (let index = 1; index < 30; index += 1) {
          items.push(item(`org/filler-${index}`, `填充项${index}`, []));
        }
        return {keyword: '', page: 1, total: 31, items};
      }
      return {
        keyword: '',
        page: 2,
        total: 31,
        items: [item('org/second', '第二项', ['SECOND_KEY'])],
      };
    });
  });

  it('未选择条目时导入按钮禁用并提示原因', async () => {
    renderModal();
    await screen.findByRole('checkbox', {name: '第一项'});
    const submit = screen.getByRole('button', {name: /导入或刷新所选/});
    expect(submit).toBeDisabled();
    await userEvent.hover(submit.parentElement!);
    expect(await screen.findByText('请先选择至少一个可导入条目')).toBeInTheDocument();
  });

  it('跨页多选后导入载荷保留各条 env_keys', async () => {
    renderModal();
    await userEvent.click(await screen.findByRole('checkbox', {name: '第一项'}));

    await userEvent.click(screen.getByText('2'));
    await userEvent.click(await screen.findByRole('checkbox', {name: '第二项'}));
    await userEvent.click(screen.getByRole('button', {name: /导入或刷新所选/}));

    await waitFor(() => expect(importExternalMcp).toHaveBeenCalled());
    const payload = vi.mocked(importExternalMcp).mock.calls[0][0];
    expect(payload).toEqual([
      {publisher: 'org/first', env_keys: ['FIRST_KEY']},
      {publisher: 'org/second', env_keys: ['SECOND_KEY']},
    ]);
  });
});

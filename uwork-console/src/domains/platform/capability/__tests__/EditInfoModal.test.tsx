// M10 回归：编辑信息保存不得清空已有图标（能力级 icon_key 回填并原样提交）。
// 后端投影（draft/files capability）在 M10 修复后携带 icon_key；前端把该值回填进弹窗，
// 保存时随 PUT info 提交（携带空串＝清除，故缺省即误清）。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {App as AntdApp} from 'antd';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {updateCapabilityInfo, type Capability} from '@/api/catalog';
import EditInfoModal from '../EditInfoModal';

vi.mock('@/api/catalog', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/catalog')>()),
  updateCapabilityInfo: vi.fn(async (id: string, body: Record<string, unknown>) => ({
    capability_id: id,
    kind: 'skill',
    publisher: 'uwork',
    display_name: String(body.display_name ?? ''),
    status: 'draft',
    icon_key: (body.icon_key as string | undefined) || null,
  })),
  fetchCapabilityIconObjectUrl: vi.fn(async () => null),
}));

vi.mock('@/api/capabilityCategories', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/capabilityCategories')>()),
  listCategories: vi.fn(async () => []),
}));

const capability: Capability = {
  capability_id: 'cap-skill-1',
  kind: 'skill',
  publisher: 'uwork',
  display_name: '演示技能',
  summary: '摘要',
  status: 'draft',
  category_code: null,
  icon_key: 'icon-keep',
};

function renderModal(onSaved = vi.fn()) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <EditInfoModal
          capability={capability}
          open
          onClose={vi.fn()}
          onSaved={onSaved}
        />
      </AntdApp>
    </QueryClientProvider>,
  );
  return onSaved;
}

describe('EditInfoModal（M10 图标保留）', () => {
  beforeEach(() => {
    vi.mocked(updateCapabilityInfo).mockClear();
  });

  it('已有 icon_key 原样回填并随保存提交（不清除）', async () => {
    const onSaved = renderModal();
    await screen.findByText('编辑信息');

    fireEvent.click(await screen.findByRole('button', {name: /保\s*存/}));

    await waitFor(() => expect(updateCapabilityInfo).toHaveBeenCalledWith(
      'cap-skill-1',
      expect.objectContaining({icon_key: 'icon-keep'}),
    ));
    expect(onSaved).toHaveBeenCalled();
  });

  it('能力无图标时保存提交空串（语义＝清除，不伪造图标）', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={client}>
        <AntdApp>
          <EditInfoModal
            capability={{...capability, icon_key: null}}
            open
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </AntdApp>
      </QueryClientProvider>,
    );
    await screen.findByText('编辑信息');

    fireEvent.click(await screen.findByRole('button', {name: /保\s*存/}));

    await waitFor(() => expect(updateCapabilityInfo).toHaveBeenCalledWith(
      'cap-skill-1',
      expect.objectContaining({icon_key: ''}),
    ));
  });
});
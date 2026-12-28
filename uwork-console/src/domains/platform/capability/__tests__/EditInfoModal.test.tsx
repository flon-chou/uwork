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
  name: 'skill-creator',
  display_name: '演示技能',
  summary: '摘要',
  summary_override: null,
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

  it('名称显示声明名且只读；展示名称可编辑；保存不提交 name 字段', async () => {
    renderModal();
    await screen.findByText('编辑信息');

    const declared = screen.getByLabelText('名称（声明名，不可修改）');
    expect(declared).toHaveValue('skill-creator');
    expect(declared).toBeDisabled();
    const display = screen.getByLabelText('展示名称');
    expect(display).toHaveValue('演示技能');
    expect(display).not.toBeDisabled();

    fireEvent.change(display, {target: {value: '技能创建'}});
    fireEvent.click(screen.getByRole('button', {name: /保\s*存/}));

    await waitFor(() => expect(updateCapabilityInfo).toHaveBeenCalledWith(
      'cap-skill-1',
      expect.objectContaining({
        display_name: '技能创建',
        // 描述未改动且无覆盖：提交空串（不把它派生值误写成覆盖而冻结自动刷新）
        summary: '',
        category_code: '',
        icon_key: 'icon-keep',
      }),
    ));
    const body = vi.mocked(updateCapabilityInfo).mock.calls[0][1];
    expect(body).not.toHaveProperty('name');
  });

  it('未改描述且存在覆盖：回传既有覆盖（保留，不清除）', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={client}>
        <AntdApp>
          <EditInfoModal
            capability={{...capability, summary: '运营覆盖', summary_override: '运营覆盖'}}
            open
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </AntdApp>
      </QueryClientProvider>,
    );
    await screen.findByText('编辑信息');

    fireEvent.click(screen.getByRole('button', {name: /保\s*存/}));

    await waitFor(() => expect(updateCapabilityInfo).toHaveBeenCalledWith(
      'cap-skill-1',
      expect.objectContaining({summary: '运营覆盖'}),
    ));
  });

  it('改动描述：提交新值写覆盖', async () => {
    renderModal();
    await screen.findByText('编辑信息');

    fireEvent.change(screen.getByLabelText('描述'), {target: {value: '新运营描述'}});
    fireEvent.click(screen.getByRole('button', {name: /保\s*存/}));

    await waitFor(() => expect(updateCapabilityInfo).toHaveBeenCalledWith(
      'cap-skill-1',
      expect.objectContaining({summary: '新运营描述'}),
    ));
  });

  it('描述 placeholder 说明清空后恢复自动描述', async () => {
    renderModal();
    await screen.findByText('编辑信息');
    expect(screen.getByLabelText('描述'))
      .toHaveAttribute('placeholder', '清空后恢复自动描述');
  });

  it('展示名称为空时提示且不提交', async () => {
    renderModal();
    await screen.findByText('编辑信息');

    fireEvent.change(screen.getByLabelText('展示名称'), {target: {value: '   '}});
    fireEvent.click(screen.getByRole('button', {name: /保\s*存/}));

    expect(await screen.findByText('展示名称不能为空')).toBeInTheDocument();
    expect(updateCapabilityInfo).not.toHaveBeenCalled();
  });

  it('存在运营覆盖时提供「恢复自动描述」，点击后提交空串清除覆盖', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={client}>
        <AntdApp>
          <EditInfoModal
            capability={{...capability, summary: '运营覆盖', summary_override: '运营覆盖'}}
            open
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </AntdApp>
      </QueryClientProvider>,
    );
    await screen.findByText('编辑信息');

    fireEvent.click(await screen.findByRole('button', {name: '恢复自动描述'}));
    fireEvent.click(screen.getByRole('button', {name: /保\s*存/}));

    await waitFor(() => expect(updateCapabilityInfo).toHaveBeenCalledWith(
      'cap-skill-1',
      expect.objectContaining({summary: ''}),
    ));
  });

  it('无运营覆盖时不显示「恢复自动描述」', async () => {
    renderModal();
    await screen.findByText('编辑信息');

    expect(screen.queryByRole('button', {name: '恢复自动描述'})).toBeNull();
  });

  it('父级重建 capability 对象引用时不重置正在编辑的表单', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    const {rerender} = render(
      <QueryClientProvider client={client}>
        <AntdApp>
          <EditInfoModal capability={capability} open onClose={vi.fn()} onSaved={vi.fn()} />
        </AntdApp>
      </QueryClientProvider>,
    );
    await screen.findByText('编辑信息');
    fireEvent.change(screen.getByLabelText('展示名称'), {target: {value: '正在编辑'}});

    rerender(
      <QueryClientProvider client={client}>
        <AntdApp>
          <EditInfoModal
            capability={{...capability}}
            open
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </AntdApp>
      </QueryClientProvider>,
    );

    expect(screen.getByLabelText('展示名称')).toHaveValue('正在编辑');
  });

  it('描述基线按 trim 比较：仅首尾空白差异不回写运营覆盖', async () => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={client}>
        <AntdApp>
          <EditInfoModal
            capability={{...capability, summary: '摘要 '}}
            open
            onClose={vi.fn()}
            onSaved={vi.fn()}
          />
        </AntdApp>
      </QueryClientProvider>,
    );
    await screen.findByText('编辑信息');

    fireEvent.change(screen.getByLabelText('描述'), {target: {value: '摘要'}});
    fireEvent.click(screen.getByRole('button', {name: /保\s*存/}));

    await waitFor(() => expect(updateCapabilityInfo).toHaveBeenCalledWith(
      'cap-skill-1',
      expect.objectContaining({summary: ''}),
    ));
  });

  it('恢复自动描述后取消不提交，描述保持原有效值', async () => {
    const onClose = vi.fn();
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={client}>
        <AntdApp>
          <EditInfoModal
            capability={{...capability, summary: '运营覆盖', summary_override: '运营覆盖'}}
            open
            onClose={onClose}
            onSaved={vi.fn()}
          />
        </AntdApp>
      </QueryClientProvider>,
    );
    await screen.findByText('编辑信息');

    fireEvent.click(await screen.findByRole('button', {name: '恢复自动描述'}));
    expect(screen.getByLabelText('描述')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', {name: /取\s*消/}));

    expect(onClose).toHaveBeenCalled();
    expect(updateCapabilityInfo).not.toHaveBeenCalled();
  });
});
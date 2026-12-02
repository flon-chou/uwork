// MCP 注册表单回归（R3）：F-03 JSON Bearer 导入、m1 图标保存不清分类/摘要、m2 切换认证/传输可提交。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {App as AntdApp} from 'antd';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {importManualMcp, updateCapabilityInfo, uploadCapabilityIcon} from '@/api/catalog';
import McpRegisterModal from '../McpRegisterModal';

vi.mock('@/api/catalog', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/catalog')>()),
  importManualMcp: vi.fn(async () => ({
    items: [{status: 'succeeded', capability_id: 'connabcdef12'}],
  })),
  updateCapabilityInfo: vi.fn(async () => ({})),
  uploadCapabilityIcon: vi.fn(async () => ({icon_key: 'icon-upload-1'})),
  fetchCapabilityIconObjectUrl: vi.fn(async () => null),
}));

// 分类控件替换为可点击按钮（Form.Item 注入 value/onChange）
vi.mock('@/components/capability/CategorySelect', () => ({
  default: ({onChange}: {onChange?: (code: string | null) => void}) => (
    <button type="button" onClick={() => onChange?.('data-ai')}>选择类别</button>
  ),
}));

function renderModal() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const utils = render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <McpRegisterModal open onClose={vi.fn()} />
      </AntdApp>
    </QueryClientProvider>,
  );
  return utils;
}

function fillHttpBasics() {
  fireEvent.change(screen.getByLabelText('名称'), {target: {value: '演示服务器'}});
  fireEvent.change(screen.getByLabelText('服务 URL'), {
    target: {value: 'https://mcp.example.com/mcp'},
  });
}

function submit() {
  fireEvent.click(screen.getByRole('button', {name: '注册为草稿'}));
}

describe('McpRegisterModal（R3）', () => {
  beforeEach(() => {
    vi.mocked(importManualMcp).mockClear();
    vi.mocked(updateCapabilityInfo).mockClear();
    vi.mocked(uploadCapabilityIcon).mockClear();
  });

  it('m2：切换 transport 清空残留键并可提交（none/空键集）', async () => {
    renderModal();
    // stdio 下加一个环境变量键
    // 图标按钮的可访问名含图标标签（如 "plus 添加凭证键"）
    await userEvent.click(screen.getByRole('button', {name: /添加凭证键/}));
    await userEvent.type(screen.getByLabelText('凭证键 1'), 'PARSER_TOKEN');
    expect(screen.getByLabelText('凭证键 1')).toHaveValue('PARSER_TOKEN');

    // 切到 http：键集清空、认证复位 none
    await userEvent.click(screen.getByRole('radio', {name: 'http'}));
    expect(screen.queryByLabelText('凭证键 1')).toBeNull();
    fillHttpBasics();
    submit();

    await waitFor(() => expect(importManualMcp).toHaveBeenCalled());
    const payload = vi.mocked(importManualMcp).mock.calls[0][0];
    expect(payload.transport).toBe('http');
    expect(payload.auth_type).toBe('none');
    expect(payload.credential_keys).toEqual([]);
  });

  it('m2：切换 Bearer/自定义头过滤键集且可提交；无认证清空', async () => {
    renderModal();
    await userEvent.click(screen.getByRole('radio', {name: 'http'}));
    await userEvent.click(screen.getByRole('radio', {name: 'Bearer'}));
    // Bearer：一键、键净化、header 名固定 Authorization（不展示名称输入）
    expect(screen.getByLabelText('凭证键 1')).toHaveValue('API_TOKEN');
    expect(screen.queryByLabelText('请求头名 1')).toBeNull();

    // 切自定义头：保留键并可填名称
    await userEvent.click(screen.getByRole('radio', {name: '自定义头'}));
    expect(screen.getByLabelText('凭证键 1')).toHaveValue('API_TOKEN');
    expect(screen.getByLabelText('请求头名 1')).toHaveValue('Authorization');

    // 无认证清空键集；回 Bearer 后提交
    await userEvent.click(screen.getByRole('radio', {name: '无认证'}));
    expect(screen.queryByLabelText('凭证键 1')).toBeNull();
    await userEvent.click(screen.getByRole('radio', {name: 'Bearer'}));
    expect(screen.getByLabelText('凭证键 1')).toHaveValue('API_TOKEN');
    fillHttpBasics();
    submit();
    await waitFor(() => expect(importManualMcp).toHaveBeenCalled());
    const payload = vi.mocked(importManualMcp).mock.calls[0][0];
    expect(payload.auth_type).toBe('bearer');
    expect(payload.credential_keys).toEqual([
      expect.objectContaining({key: 'API_TOKEN', name: 'Authorization'}),
    ]);
  });

  it('F-03：JSON 常见 Bearer headers 直接提交（键净化、header 固定、值丢弃）', async () => {
    renderModal();
    await userEvent.click(screen.getByRole('radio', {name: 'JSON 粘贴'}));
    fireEvent.change(screen.getByLabelText('JSON 配置'), {
      target: {
        value: JSON.stringify({
          url: 'https://mcp.example.com/mcp',
          headers: {Authorization: 'Bearer sk-live-very-secret'},
        }),
      },
    });
    fireEvent.change(screen.getByLabelText('名称（留空取 mcpServers 键名）'), {
      target: {value: 'JSON 服务器'},
    });
    submit();

    await waitFor(() => expect(importManualMcp).toHaveBeenCalled());
    const payload = vi.mocked(importManualMcp).mock.calls[0][0];
    expect(payload.auth_type).toBe('bearer');
    expect(payload.credential_keys).toEqual([
      expect.objectContaining({key: 'API_TOKEN', name: 'Authorization'}),
    ]);
    expect(JSON.stringify(payload)).not.toContain('sk-live-very-secret');
  });

  it('m1：图标写入回传分类与摘要（不因仅带 icon_key 而清除展示字段）', async () => {
    renderModal();
    fireEvent.change(screen.getByLabelText('名称'), {target: {value: '图标服务器'}});
    fireEvent.change(screen.getByLabelText('启动命令'), {target: {value: 'npx'}});
    await userEvent.click(screen.getByRole('button', {name: '选择类别'}));
    // Modal 渲染在 body 门户（不在 render 容器内）
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: {files: [new File([new Uint8Array([1, 2, 3])], 'logo.png', {type: 'image/png'})]},
    });
    await waitFor(() => expect(uploadCapabilityIcon).toHaveBeenCalled());
    submit();

    await waitFor(() => expect(updateCapabilityInfo).toHaveBeenCalled());
    expect(vi.mocked(updateCapabilityInfo).mock.calls[0]).toEqual([
      'connabcdef12',
      expect.objectContaining({
        display_name: '图标服务器',
        summary: '',
        category_code: 'data-ai',
        icon_key: 'icon-upload-1',
      }),
    ]);
  });
});
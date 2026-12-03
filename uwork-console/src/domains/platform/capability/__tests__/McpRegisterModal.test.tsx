// MCP 注册表单回归（R3）：F-03 JSON Bearer 导入、m1 图标保存不清分类/摘要、m2 切换认证/传输可提交。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {App as AntdApp} from 'antd';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  importManualMcp,
  listCapabilities,
  updateCapabilityInfo,
  uploadCapabilityIcon,
} from '@/api/catalog';
import McpRegisterModal from '../McpRegisterModal';

vi.mock('@/api/catalog', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/catalog')>()),
  importManualMcp: vi.fn(async () => ({
    items: [{status: 'succeeded', capability_id: 'connabcdef12'}],
  })),
  updateCapabilityInfo: vi.fn(async () => ({})),
  uploadCapabilityIcon: vi.fn(async () => ({icon_key: 'icon-upload-1'})),
  fetchCapabilityIconObjectUrl: vi.fn(async () => null),
  // m2：图标写入前查当前展示字段（服务端生成的摘要不得被空串覆盖）
  listCapabilities: vi.fn(async () => ({
    items: [{
      capability_id: 'connabcdef12',
      display_name: '图标服务器',
      summary: 'MCP 连接器（stdio）',
      category_code: 'data-ai',
    }],
    page: 0,
    size: 50,
    total: 1,
  })),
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

  it('m2：图标写入回传当前摘要/分类（不因空摘要清空服务端生成值）', async () => {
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
        summary: 'MCP 连接器（stdio）',
        category_code: 'data-ai',
        icon_key: 'icon-upload-1',
      }),
    ]);
  });

  /** m2 负例：现值查询失败（抛出）——跳过图标更新（不传空摘要）并明确告警。 */
  it('m2：现值查询失败跳过图标更新并告警', async () => {
    vi.mocked(listCapabilities).mockRejectedValueOnce(new Error('network down'));
    await renderWithIcon();
    submit();

    await waitFor(() => expect(importManualMcp).toHaveBeenCalled());
    expect(vi.mocked(updateCapabilityInfo)).not.toHaveBeenCalled();
    await screen.findByText(/图标未写入：未能读取当前展示信息/);
  });

  /** m2 负例：现值未命中（列表无该能力）——同样跳过并告警，不以空摘要覆盖。 */
  it('m2：现值未命中（null）跳过图标更新并告警', async () => {
    vi.mocked(listCapabilities).mockResolvedValueOnce({
      items: [], page: 0, size: 50, total: 0,
    });
    await renderWithIcon();
    submit();

    await waitFor(() => expect(importManualMcp).toHaveBeenCalled());
    expect(vi.mocked(updateCapabilityInfo)).not.toHaveBeenCalled();
    await screen.findByText(/图标未写入：未能读取当前展示信息/);
  });

  /** 填最小 stdio 表单并挂图标，等待上传完成（iconKey 就绪）。 */
  async function renderWithIcon(): Promise<void> {
    renderModal();
    fireEvent.change(screen.getByLabelText('名称'), {target: {value: '图标服务器'}});
    fireEvent.change(screen.getByLabelText('启动命令'), {target: {value: 'npx'}});
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: {files: [new File([new Uint8Array([1, 2, 3])], 'logo.png', {type: 'image/png'})]},
    });
    await waitFor(() => expect(uploadCapabilityIcon).toHaveBeenCalled());
  }

  it('B2：自定义头声明前缀随提交载荷下发', async () => {
    renderModal();
    await userEvent.click(screen.getByRole('radio', {name: 'http'}));
    await userEvent.click(screen.getByRole('radio', {name: '自定义头'}));
    await userEvent.type(screen.getByLabelText('凭证键 1'), 'API_TOKEN');
    await userEvent.type(screen.getByLabelText('请求头名 1'), 'X-Api-Key');
    await userEvent.type(screen.getByLabelText('前缀 1'), 'Token ');
    fillHttpBasics();
    submit();

    await waitFor(() => expect(importManualMcp).toHaveBeenCalled());
    const payload = vi.mocked(importManualMcp).mock.calls[0][0];
    expect(payload.auth_type).toBe('custom-header');
    expect(payload.credential_keys).toEqual([
      expect.objectContaining({key: 'API_TOKEN', name: 'X-Api-Key', prefix: 'Token '}),
    ]);
  });
});
// MCP 注册表单回归（R3/R4）：F-03 JSON Bearer 导入、图标随注册一次保存（保存时才上传注册）、
// m2 切换认证/传输可提交。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {App as AntdApp} from 'antd';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  importManualMcp,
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
    fireEvent.change(screen.getByLabelText('名称'), {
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

  it('JSON stdio 环境变量键按 header 同口径净化后提交', async () => {
    renderModal();
    await userEvent.click(screen.getByRole('radio', {name: 'JSON 粘贴'}));
    fireEvent.change(screen.getByLabelText('JSON 配置'), {
      target: {
        value: JSON.stringify({
          command: 'npx',
          args: ['-y', 'pkg'],
          env: {'api-key': 'secret-value', '123_TOKEN': 'secret-2'},
        }),
      },
    });
    fireEvent.change(screen.getByLabelText('名称'), {
      target: {value: 'JSON stdio 服务器'},
    });
    submit();

    await waitFor(() => expect(importManualMcp).toHaveBeenCalled());
    const payload = vi.mocked(importManualMcp).mock.calls[0][0];
    expect(payload.transport).toBe('stdio');
    expect(payload.auth_type).toBe('none');
    expect(payload.credential_keys).toEqual([
      expect.objectContaining({key: 'API_KEY', name: 'API_KEY'}),
      expect.objectContaining({key: 'K_123_TOKEN', name: 'K_123_TOKEN'}),
    ]);
    expect(JSON.stringify(payload)).not.toContain('secret-value');
  });

  it('R4：图标随注册一次保存（保存时才上传注册，不再二次 PUT）', async () => {
    renderModal();
    fireEvent.change(screen.getByLabelText('名称'), {target: {value: '图标服务器'}});
    fireEvent.change(screen.getByLabelText('启动命令'), {target: {value: 'npx'}});
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: {files: [new File([new Uint8Array([1, 2, 3])], 'logo.png', {type: 'image/png'})]},
    });
    // 选择文件只做本地预览，不上传
    expect(uploadCapabilityIcon).not.toHaveBeenCalled();

    submit();

    await waitFor(() => expect(importManualMcp).toHaveBeenCalled());
    expect(uploadCapabilityIcon).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(importManualMcp).mock.calls[0][0];
    expect(payload.icon_key).toBe('icon-upload-1');
    expect(vi.mocked(updateCapabilityInfo)).not.toHaveBeenCalled();
  });

  it('R4：图标上传失败停留表单且不创建连接器', async () => {
    vi.mocked(uploadCapabilityIcon).mockRejectedValueOnce(new Error('boom'));
    renderModal();
    fireEvent.change(screen.getByLabelText('名称'), {target: {value: '图标服务器'}});
    fireEvent.change(screen.getByLabelText('启动命令'), {target: {value: 'npx'}});
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: {files: [new File([new Uint8Array([1, 2, 3])], 'logo.png', {type: 'image/png'})]},
    });
    submit();

    await screen.findByText(/注册失败/);
    expect(vi.mocked(importManualMcp)).not.toHaveBeenCalled();
  });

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

  it('T3-1：描述随注册一次提交（maxLength 与编辑信息口径一致＝1000）', async () => {
    renderModal();
    const summaryInput = screen.getByLabelText('描述');
    expect(summaryInput).toHaveAttribute('maxlength', '1000');
    fireEvent.change(screen.getByLabelText('名称'), {target: {value: '描述服务器'}});
    fireEvent.change(screen.getByLabelText('启动命令'), {target: {value: 'npx'}});
    fireEvent.change(summaryInput, {target: {value: '  整理政务文稿的检索连接  '}});
    submit();

    await waitFor(() => expect(importManualMcp).toHaveBeenCalled());
    const payload = vi.mocked(importManualMcp).mock.calls[0][0];
    expect(payload).toMatchObject({summary: '整理政务文稿的检索连接'});
  });

  it('T3-1：描述留空不携带摘要字段（服务端落 null）', async () => {
    renderModal();
    fireEvent.change(screen.getByLabelText('名称'), {target: {value: '无描述服务器'}});
    fireEvent.change(screen.getByLabelText('启动命令'), {target: {value: 'npx'}});
    submit();

    await waitFor(() => expect(importManualMcp).toHaveBeenCalled());
    const payload = vi.mocked(importManualMcp).mock.calls[0][0];
    expect((payload as {summary?: string}).summary).toBeUndefined();
  });

  it('V38：名称（声明名）与展示名称分栏均可提交', async () => {
    renderModal();
    fireEvent.change(screen.getByLabelText('名称'), {target: {value: 'fetch'}});
    fireEvent.change(screen.getByLabelText('展示名称'), {target: {value: '抓取'}});
    fireEvent.change(screen.getByLabelText('启动命令'), {target: {value: 'npx'}});
    submit();

    await waitFor(() => expect(importManualMcp).toHaveBeenCalled());
    expect(vi.mocked(importManualMcp).mock.calls[0][0]).toMatchObject({
      name: 'fetch', display_name: '抓取',
    });
  });

  it('V38：展示名称留空时回退为名称', async () => {
    renderModal();
    fireEvent.change(screen.getByLabelText('名称'), {target: {value: 'fallback-name'}});
    fireEvent.change(screen.getByLabelText('启动命令'), {target: {value: 'npx'}});
    submit();

    await waitFor(() => expect(importManualMcp).toHaveBeenCalled());
    expect(vi.mocked(importManualMcp).mock.calls[0][0]).toMatchObject({
      name: 'fallback-name', display_name: 'fallback-name',
    });
  });
});

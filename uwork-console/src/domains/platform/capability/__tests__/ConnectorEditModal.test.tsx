// 连接器编辑：打开读最新版本 connector.json 回填、读失败错误态、transport 切换归一；元信息统一走 EditInfoModal。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {App as AntdApp} from 'antd';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  readVersionContent,
  updateCapabilityInfo,
  uploadVersion,
  type Capability,
} from '@/api/catalog';
import ConnectorEditModal, {composeConnectorJson, parseConnectorJsonContent} from '../ConnectorEditModal';

vi.mock('@/api/catalog', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/catalog')>()),
  readVersionContent: vi.fn(),
  uploadVersion: vi.fn(async () => ({version: '1.0.1', status: 'draft'})),
  updateCapabilityInfo: vi.fn(async (id: string, body: Record<string, unknown>) => ({
    capability_id: id,
    kind: 'connector',
    publisher: 'mcp',
    display_name: '演示连接器',
    summary: String(body.summary ?? ''),
    status: 'draft',
  })),
  uploadCapabilityIcon: vi.fn(async () => ({icon_key: 'icon-upload'})),
  fetchCapabilityIconObjectUrl: vi.fn(async () => null),
}));

const capability: Capability = {
  capability_id: 'cnabcdefghij',
  kind: 'connector',
  publisher: 'mcp',
  name: 'demo-connector',
  display_name: '演示连接器',
  summary: '派生摘要',
  summary_override: null,
  status: 'published',
  category_code: 'docs',
  icon_key: null,
  versions: [{
    id: 'v1',
    capability_id: 'cnabcdefghij',
    version: '1.0.0',
    archive_sha256: 'a'.repeat(64),
    archive_url: 'cnabcdefghij/1.0.0/a.zip',
    signature: 'sig',
    status: 'published',
    capability_json: {
      capability_id: 'cnabcdefghij',
      kind: 'connector',
      version: '1.0.0',
      display_name: '演示连接器',
      summary: '派生摘要',
    },
  }],
};

function versionContent(content: string) {
  return {
    capability_id: 'cnabcdefghij',
    version: '1.0.0',
    kind: 'connector' as const,
    entry_file: 'connector.json',
    content,
    size: content.length,
    truncated: false,
  };
}

function renderModal(onChanged = vi.fn(), item: Capability = capability) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <ConnectorEditModal
          capability={item}
          open
          onClose={vi.fn()}
          onChanged={onChanged}
        />
      </AntdApp>
    </QueryClientProvider>,
  );
  return onChanged;
}

describe('ConnectorEditModal（第二轮：回填与受控）', () => {
  beforeEach(() => {
    vi.mocked(readVersionContent).mockReset();
    vi.mocked(uploadVersion).mockClear();
    vi.mocked(updateCapabilityInfo).mockClear();
  });

  it('打开即读最新版本 connector.json 并回填 http 全字段', async () => {
    vi.mocked(readVersionContent).mockResolvedValue(versionContent(JSON.stringify({
      mcp_type: 'http',
      url: 'https://mcp.example.com/mcp',
      auth_type: 'custom-header',
      headers_key_refs: {'X-API-Key': 'uwork:connector:cnabcdefghij:API_KEY'},
      credential_keys: [{
        key: 'API_KEY',
        name: 'X-API-Key',
        prefix: 'Token ',
        description: '接口令牌',
        isRequired: true,
        isSecret: true,
      }],
    })));
    renderModal();

    await waitFor(() => expect(readVersionContent)
      .toHaveBeenCalledWith('cnabcdefghij', '1.0.0'));
    expect(await screen.findByLabelText('服务 URL')).toHaveValue('https://mcp.example.com/mcp');
    expect(screen.getByRole('radio', {name: 'http'})).toBeChecked();
    expect(screen.getByRole('radio', {name: '自定义头'})).toBeChecked();
    expect(screen.getByLabelText('凭证键 1')).toHaveValue('API_KEY');
    expect(screen.getByLabelText('请求头名 1')).toHaveValue('X-API-Key');
    expect(screen.getByLabelText('前缀 1')).toHaveValue('Token ');
    expect(screen.getByLabelText('用途说明 1')).toHaveValue('接口令牌');
    expect(screen.getByLabelText('新版本号')).toHaveValue('1.0.1');
  });

  it('stdio 回填启动命令、参数与环境变量键', async () => {
    vi.mocked(readVersionContent).mockResolvedValue(versionContent(JSON.stringify({
      mcp_type: 'stdio',
      command: 'npx',
      args: ['-y', '@scope/pkg'],
      auth_type: 'none',
      env_key_refs: {API_TOKEN: 'uwork:connector:cnabcdefghij:API_TOKEN'},
      credential_keys: [{
        key: 'API_TOKEN',
        name: 'API_TOKEN',
        description: '访问令牌',
        isRequired: true,
        isSecret: true,
      }],
    })));
    renderModal();

    expect(await screen.findByLabelText('启动命令')).toHaveValue('npx');
    expect(screen.getByLabelText('参数（空格分隔）')).toHaveValue('-y @scope/pkg');
    expect(screen.getByLabelText('凭证键 1')).toHaveValue('API_TOKEN');
    expect(screen.getByLabelText('用途说明 1')).toHaveValue('访问令牌');
  });

  it('最新版本内容读取失败展示错误态而非空表单，重试成功后回填', async () => {
    vi.mocked(readVersionContent)
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(versionContent(JSON.stringify({
        mcp_type: 'stdio',
        command: 'uvx',
        args: ['mcp-server'],
        auth_type: 'none',
        credential_keys: [],
      })));
    renderModal();

    expect(await screen.findByText('连接声明读取失败，请稍后重试')).toBeInTheDocument();
    expect(screen.queryByLabelText('启动命令')).toBeNull();
    expect(screen.getByRole('button', {name: /保存为草稿版本/})).toBeDisabled();

    fireEvent.click(screen.getByRole('button', {name: /重\s*试/}));
    expect(await screen.findByLabelText('启动命令')).toHaveValue('uvx');
  });

  it('无版本时展示错误态并禁用保存', async () => {
    renderModal(vi.fn(), {...capability, versions: []});

    expect(await screen.findByText('该连接器尚无版本，无法回填连接声明')).toBeInTheDocument();
    expect(readVersionContent).not.toHaveBeenCalled();
    expect(screen.getByRole('button', {name: /保存为草稿版本/})).toBeDisabled();
  });

  it('不承载元信息编辑（图标/分类/展示名统一 EditInfoModal），保存只上传声明版本', async () => {
    vi.mocked(readVersionContent).mockResolvedValue(versionContent(JSON.stringify({
      mcp_type: 'stdio',
      command: 'npx',
      args: ['-y', 'pkg'],
      auth_type: 'none',
      credential_keys: [],
    })));
    renderModal();
    await screen.findByLabelText('启动命令');

    expect(screen.queryByText('基本信息')).toBeNull();
    expect(screen.queryByText('分类')).toBeNull();
    expect(screen.queryByLabelText('名称（声明名，不可修改）')).toBeNull();
    expect(screen.queryByLabelText('展示名称')).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: /保存为草稿版本/}));

    await waitFor(() => expect(uploadVersion).toHaveBeenCalledWith(
      'cnabcdefghij',
      '1.0.1',
      expect.any(File),
    ));
    expect(updateCapabilityInfo).not.toHaveBeenCalled();
  });

  it('composeConnectorJson 写入显式 transport（stdio / streamable-http / sse）', () => {
    const stdio = composeConnectorJson('cnabcdefghij', {
      transport: 'stdio', command: 'npx', args: [], authType: 'none', credentialKeys: [],
    });
    expect(stdio.transport).toBe('stdio');
    expect(stdio.mcp_type).toBe('stdio');
    const streamable = composeConnectorJson('cnabcdefghij', {
      transport: 'http', httpTransport: 'streamable-http', url: 'https://x/mcp',
      args: [], authType: 'none', credentialKeys: [],
    });
    expect(streamable.mcp_type).toBe('http');
    expect(streamable.transport).toBe('streamable-http');
    const sse = composeConnectorJson('cnabcdefghij', {
      transport: 'http', httpTransport: 'sse', url: 'https://x/sse',
      args: [], authType: 'none', credentialKeys: [],
    });
    expect(sse.mcp_type).toBe('http');
    expect(sse.transport).toBe('sse');
  });

  it('parseConnectorJsonContent 回填 HTTP 传输（显式 sse 与 URL 后缀推断）', () => {
    const sse = parseConnectorJsonContent(JSON.stringify({
      mcp_type: 'http', transport: 'sse', url: 'https://x/sse',
    }));
    expect(sse.transport).toBe('http');
    expect(sse.httpTransport).toBe('sse');
    const streamable = parseConnectorJsonContent(JSON.stringify({
      mcp_type: 'http', transport: 'streamable-http', url: 'https://x/mcp',
    }));
    expect(streamable.httpTransport).toBe('streamable-http');
    const inferred = parseConnectorJsonContent(JSON.stringify({
      mcp_type: 'http', url: 'https://x/messages/',
    }));
    expect(inferred.httpTransport).toBe('sse');
  });

  it('http 连接可切换 HTTP 传输为 SSE 并按 sse 回填', async () => {
    vi.mocked(readVersionContent).mockResolvedValue(versionContent(JSON.stringify({
      mcp_type: 'http',
      transport: 'sse',
      url: 'https://mcp.example.com/sse',
      auth_type: 'none',
      credential_keys: [],
    })));
    renderModal();

    expect(await screen.findByRole('radio', {name: 'SSE'})).toBeChecked();
    expect(screen.getByText(/以 \/sse 或 \/messages\/ 结尾/)).toBeInTheDocument();
  });

  it('切换 transport 清空凭证键并复位认证方式', async () => {
    vi.mocked(readVersionContent).mockResolvedValue(versionContent(JSON.stringify({
      mcp_type: 'stdio',
      command: 'npx',
      args: [],
      auth_type: 'none',
      credential_keys: [{
        key: 'API_TOKEN', name: 'API_TOKEN', description: '', isRequired: true, isSecret: true,
      }],
    })));
    renderModal();
    expect(await screen.findByLabelText('凭证键 1')).toHaveValue('API_TOKEN');

    await userEvent.click(screen.getByRole('radio', {name: 'http'}));

    expect(screen.queryByLabelText('凭证键 1')).toBeNull();
    expect(screen.getByRole('radio', {name: '无认证'})).toBeChecked();
    expect(screen.getByLabelText('服务 URL')).toHaveValue('');
    expect(await screen.findByText('已切换传输形态，原有凭证键已清空，请重新登记'))
      .toBeInTheDocument();
  });
});

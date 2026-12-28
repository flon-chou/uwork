import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import ExternalMarketModal from '../ExternalMarketModal';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const SKILL_ITEMS = {
  source: 'skillhub',
  keyword: '',
  page: 1,
  total: 2,
  items: [
    {source: 'skillhub', external_id: 'demo-a', display_name: '演示A', publisher: 'uwork',
      version: '1.0.0', summary: 's', license: 'MIT', icon_key: 'skillhub', exists: false},
    {source: 'skillhub', external_id: 'demo-b', display_name: '演示B', publisher: 'uwork',
      version: '1.1.0', summary: 's', license: 'MIT', icon_key: 'skillhub', exists: true},
  ],
};

const MCP_ITEMS = {
  keyword: '',
  page: 1,
  total: 2,
  items: [
    {publisher: 'org/std-mcp', display_name: '标准MCP', summary: 's', license: 'MIT',
      icon_key: 'modelscope', env_keys: ['API_KEY'], tool_count: 2, config_available: true, exists: false},
    {publisher: 'org/hosted-mcp', display_name: '托管MCP', summary: 's', license: 'MIT',
      icon_key: 'modelscope', env_keys: [], tool_count: 1, config_available: false, exists: false},
  ],
};

function renderModal(mode: 'skills-skillhub' | 'skills-modelscope' | 'modelscope-mcp' | 'manual-mcp') {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <ExternalMarketModal mode={mode} open onClose={vi.fn()} />
    </QueryClientProvider>,
  );
}

describe('ExternalMarketModal', () => {
  it('技能目录多选后同步携带 Idempotency-Key 并逐项呈现结果', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/external/skills/search')) {
        return jsonResponse(200, SKILL_ITEMS);
      }
      if (url.includes('/external/skills/sync')) {
        return jsonResponse(200, {
          source: 'skillhub',
          items: [
            {external_id: 'demo-a', status: 'succeeded', result: 'created',
              capability_id: 'cap123456789', version: '1.0.0'},
            {external_id: 'demo-b', status: 'succeeded', result: 'refreshed',
              capability_id: 'cap987654321'},
          ],
        });
      }
      return jsonResponse(404, {status: 404});
    });
    vi.stubGlobal('fetch', fetchMock);
    renderModal('skills-skillhub');

    const checkboxA = await screen.findByRole('checkbox', {name: /演示A/});
    // D2：已导入条目可再次选择执行更新/刷新
    const checkboxB = await screen.findByRole('checkbox', {name: /演示B/});
    expect(checkboxB).not.toBeDisabled();
    await userEvent.click(checkboxA);
    await userEvent.click(checkboxB);
    // 三步流：browse→settings（批次分类）→同步
    await userEvent.click(screen.getByRole('button', {name: '下一步：导入设置'}));
    await userEvent.click(await screen.findByRole('button', {name: '同步或更新所选（草稿）'}));

    await waitFor(() => expect(screen.getByText('demo-a')).toBeInTheDocument());
    // Idempotency-Key 头存在
    const syncCall = fetchMock.mock.calls.find(
      ([url]) => String(url).includes('/external/skills/sync'));
    expect(syncCall).toBeDefined();
    const headers = new Headers((syncCall![1] as RequestInit).headers);
    expect(headers.get('Idempotency-Key')).toBeTruthy();
    // 逐项结果：已导入＋已刷新（D2 结果可见）
    expect(await screen.findByText('已导入')).toBeInTheDocument();
    expect(await screen.findByText('已刷新')).toBeInTheDocument();
    expect(screen.getByText(/cap123456789/)).toBeInTheDocument();
  });

  it('未选择条目时「下一步」禁用并提示原因', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, SKILL_ITEMS)));
    renderModal('skills-skillhub');

    await screen.findByRole('checkbox', {name: /演示A/});
    const next = screen.getByRole('button', {name: '下一步：导入设置'});
    expect(next).toBeDisabled();
    await userEvent.hover(next);
    expect(await screen.findByText('请先选择至少一个条目')).toBeInTheDocument();
  });

  it('魔搭 MCP 目录 hosted-only 禁选并给出原因', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/capability-categories')) {
        return jsonResponse(200, []);
      }
      return jsonResponse(200, MCP_ITEMS);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderModal('modelscope-mcp');

    const hosted = await screen.findByRole('checkbox', {name: /托管MCP/});
    expect(hosted).toBeDisabled();
    expect(screen.getByText(/仅托管：上游未提供本机启动配置，禁选/)).toBeInTheDocument();
    // EnvSchema 键渲染为待授权键名只读 chips（不收密钥值）
    expect(screen.getByText('待授权键名：')).toBeInTheDocument();
    expect(screen.getByText('API_KEY')).toBeInTheDocument();
    const standard = screen.getByRole('checkbox', {name: /标准MCP/});
    expect(standard).not.toBeDisabled();
  });

  it('行内预览展开返回 SKILL.md 原文（不新增 Drawer）', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/external/skills/preview')) {
        return jsonResponse(200, {source: 'skillhub', external_id: 'demo-a', display_name: '演示A',
          skill_md: '# DEMO-MARKDOWN', raw_source: {}});
      }
      return jsonResponse(200, SKILL_ITEMS);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderModal('skills-skillhub');

    await screen.findByRole('checkbox', {name: /演示A/});
    // 目录行元信息行的「详情」按钮展开净化预览面板（原「行内预览」入口合一）
    await userEvent.click(screen.getAllByRole('button', {name: '详情'})[0]);
    expect(await screen.findByText(/# DEMO-MARKDOWN/)).toBeInTheDocument();
    // 单层 Modal：无 Drawer 角色
    expect(screen.queryByRole('dialog', {name: /详情/})).toBeNull();
  });

  it('手动注册 MCP：stdio 表单只登记键名并携带 Idempotency-Key', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/import/mcp')) {
        return jsonResponse(200, {source: 'mcp', items: [
          {external_id: '', status: 'succeeded', capability_id: 'cap999999999', version: '1.0.0'}]});
      }
      return jsonResponse(404, {status: 404});
    });
    vi.stubGlobal('fetch', fetchMock);
    renderModal('manual-mcp');

    await screen.findByText('注册 MCP（草稿）');
    await userEvent.type(screen.getByLabelText('名称'), '本地MCP');
    await userEvent.type(screen.getByLabelText('启动命令'), 'npx');
    // 凭证键元数据编辑器（D9）：键名＋元数据，零凭证值
    await userEvent.click(screen.getByRole('button', {name: /添加凭证键/}));
    await userEvent.type(screen.getByLabelText('凭证键 1'), 'API_KEY');
    await userEvent.type(screen.getByLabelText('用途说明 1'), '解析令牌');
    await userEvent.click(screen.getByRole('button', {name: '注册为草稿'}));

    const call = fetchMock.mock.calls.find(([url]) => String(url).includes('/import/mcp'));
    const body = JSON.parse(String((call![1] as RequestInit).body));
    expect(body.transport).toBe('stdio');
    expect(body.auth_type).toBe('none');
    expect(body.credential_keys).toEqual([{
      key: 'API_KEY',
      name: 'API_KEY',
      description: '解析令牌',
      isRequired: true,
      isSecret: true,
    }]);
    // 请求只含键名：无凭证值字段
    expect(JSON.stringify(body)).not.toMatch(/api_value|secret_value|password/i);
    const headers = new Headers((call![1] as RequestInit).headers);
    expect(headers.get('Idempotency-Key')).toBeTruthy();
  });
});

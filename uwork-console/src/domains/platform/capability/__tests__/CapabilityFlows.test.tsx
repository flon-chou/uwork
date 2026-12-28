import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {describe, expect, it, vi} from 'vitest';
import type {Capability} from '@/api/catalog';
import CapabilityCreateModal from '../CapabilityCreateModal';
import CapabilityDetailDrawer from '../CapabilityDetailDrawer';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}</output>;
}

/** 详情抽屉需路由上下文（「编辑」进编辑器）与查询客户端（版本内容读）。 */
function renderDrawer(
  item: Capability,
  overrides: {onUpload?: (capability: Capability) => void} = {},
) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ops/capability-market']}>
        <LocationProbe />
        <CapabilityDetailDrawer
          capability={item}
          open
          onClose={vi.fn()}
          onChanged={vi.fn()}
          onUpload={overrides.onUpload ?? vi.fn()}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const capability: Capability = {
  capability_id: 'cap-skill',
  kind: 'skill',
  publisher: '平台',
  name: 'proofread-skill',
  display_name: '公文校对技能',
  summary: '检查公文格式与用语',
  status: 'published',
  versions: [{
    id: 'v1',
    capability_id: 'cap-skill',
    version: '1.0.0',
    archive_sha256: 'b'.repeat(64),
    archive_url: 'cap-skill/1.0.0/b.zip',
    signature: 'sig',
    status: 'published',
    published_at: '2026-11-30T00:00:00Z',
  }],
};

/** 技能版本内容（frontmatter 名称与展示名区分，避免与元数据区重名）。 */
const skillContent = {
  capability_id: 'cap-skill',
  version: '1.0.0',
  kind: 'skill',
  entry_file: 'SKILL.md',
  content: [
    '---',
    'name: 校对技能演示',
    'description: 校对正文',
    '---',
    '',
    '# 校对流程',
    '',
    '正文说明。',
  ].join('\n'),
  size: 128,
  truncated: false,
};

describe('能力创建与详情', () => {
  it('创建请求固定携带当前 Tab 类型', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {
      capability_id: 'cap-new',
      kind: 'connector',
      publisher: '平台',
      display_name: '档案系统连接器',
      status: 'draft',
    }));
    vi.stubGlobal('fetch', fetchMock);
    const onCreated = vi.fn();
    render(
      <CapabilityCreateModal
        kind="connector"
        open
        onClose={vi.fn()}
        onCreated={onCreated}
      />,
    );

    expect(screen.queryByLabelText('类型')).toBeNull();
    await userEvent.type(screen.getByLabelText('名称'), '档案系统连接器');
    await userEvent.type(screen.getByLabelText('发布者'), '平台');
    await userEvent.click(screen.getByRole('button', {name: /创\s*建/}));

    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    const [, init] = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toMatchObject({
      kind: 'connector',
      display_name: '档案系统连接器',
      publisher: '平台',
    });
  });

  it('创建失败时保持弹层并显示脱敏错误', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(400, {
      status: 400,
      code: 'CAPABILITY_MANIFEST_INVALID',
      detail: '名称不合法',
    })));
    const onCreated = vi.fn();
    render(
      <CapabilityCreateModal
        kind="plugin"
        open
        onClose={vi.fn()}
        onCreated={onCreated}
      />,
    );

    await userEvent.type(screen.getByLabelText('名称'), '测试插件');
    await userEvent.type(screen.getByLabelText('发布者'), '平台');
    await userEvent.click(screen.getByRole('button', {name: /创\s*建/}));

    expect(await screen.findByText(/名称不合法/)).toBeInTheDocument();
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('详情 Drawer 展示版本表与上传入口', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, skillContent)));
    const onUpload = vi.fn();
    renderDrawer(capability, {onUpload});

    expect(screen.getByText('公文校对技能')).toBeInTheDocument();
    // 名称（声明名）/展示名称/能力 ID 三行并存
    expect(screen.getByText('proofread-skill')).toBeInTheDocument();
    expect(screen.getByText('展示名称')).toBeInTheDocument();
    expect(screen.getByText('cap-skill')).toBeInTheDocument();
    expect(screen.getByText('1.0.0')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '上传新版'}));
    expect(onUpload).toHaveBeenCalledWith(capability);
  });

  it('来源展示复用卡片解析并使用 MarketChip（不出现裸 Tag 文案分歧）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, skillContent)));
    renderDrawer({...capability, source_type: 'manual'});

    const chip = (await screen.findByText('手动')).closest('.mk-chip');
    expect(chip).not.toBeNull();
    expect(chip?.className).toContain('mk-chip--neutral');
    expect(screen.queryByText('手动创建')).toBeNull();
  });

  it('技能详情 footer 提供「编辑」并进入对应能力编辑器（T0-1）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, skillContent)));
    renderDrawer(capability);

    // antd 双汉字按钮自动插入空格，按词形匹配
    await userEvent.click(screen.getByRole('button', {name: /^编\s*辑$/}));
    expect(screen.getByTestId('location').textContent)
      .toBe('/ops/capability-market/skills/cap-skill/edit');
  });

  it('已下架技能详情「编辑」禁用并说明原因（T0-1）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, skillContent)));
    renderDrawer({...capability, status: 'retired'});

    const edit = screen.getByRole('button', {name: /^编\s*辑$/});
    expect(edit).toBeDisabled();
    await userEvent.hover(edit);
    expect(await screen.findByText('该技能已下架，不能编辑或发布草稿')).toBeInTheDocument();
  });

  it('连接器详情 footer 提供「编辑连接」并打开既有编辑弹窗（T0-1）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [])));
    renderDrawer({...capability, capability_id: 'cap-connector', kind: 'connector',
      display_name: '档案系统连接器'});

    await userEvent.click(screen.getByRole('button', {name: '编辑连接'}));
    expect(await screen.findByText('编辑连接 · 档案系统连接器')).toBeInTheDocument();
  });

  it('已下架连接器禁用编辑连接与上传新版，编辑信息保留', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [])));
    const onUpload = vi.fn();
    renderDrawer({
      ...capability,
      capability_id: 'cap-connector',
      kind: 'connector',
      status: 'retired',
      display_name: '档案系统连接器',
    }, {onUpload});

    expect(screen.getByRole('button', {name: '上传新版'})).toBeDisabled();
    const editConnector = screen.getByRole('button', {name: '编辑连接'});
    expect(editConnector).toBeDisabled();
    expect(screen.getByRole('button', {name: '编辑信息'})).toBeEnabled();
    await userEvent.hover(editConnector);
    expect(await screen.findByText('该连接器已下架，不能编辑连接')).toBeInTheDocument();
    expect(onUpload).not.toHaveBeenCalled();
  });

  it('已下架插件禁用上传新版，编辑信息保留', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [])));
    renderDrawer({
      ...capability,
      capability_id: 'cap-plugin',
      kind: 'plugin',
      status: 'retired',
      display_name: '档案整理插件',
    });

    expect(screen.getByRole('button', {name: '上传新版'})).toBeDisabled();
    expect(screen.getByRole('button', {name: '编辑信息'})).toBeEnabled();
  });
});

describe('详情抽屉内容预览（T1-3）', () => {
  it('技能渲染 SKILL.md：frontmatter 元信息卡与正文（复用 MarketMarkdown）', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, skillContent));
    vi.stubGlobal('fetch', fetchMock);
    renderDrawer(capability);

    // 默认预览当前发布版本
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities/cap-skill/versions/1.0.0/content',
      expect.anything(),
    ));
    expect(await screen.findByRole('heading', {level: 1, name: '校对流程'}))
      .toBeInTheDocument();
    const meta = screen.getByLabelText('元信息');
    expect(within(meta).getByText('校对技能演示')).toBeInTheDocument();
    expect(within(meta).getByText('校对正文')).toBeInTheDocument();
    expect(screen.getByText(/SKILL\.md · 128 B/)).toBeInTheDocument();
    expect(screen.queryByText('已截断')).toBeNull();
  });

  it('连接器展示连接配置与凭证键清单，不出现任何凭证值（T1-3）', async () => {
    const connectorContent = {
      capability_id: 'cap-connector',
      version: '1.0.0',
      kind: 'connector',
      entry_file: 'connector.json',
      content: JSON.stringify({
        mcp_type: 'stdio',
        command: 'npx',
        args: ['-y', 'archive-mcp'],
        auth_type: 'custom-header',
        env_key_refs: {ARCHIVE_TOKEN: 'uwork:connector:cap-connector:ARCHIVE_TOKEN'},
        headers_key_refs: {},
        credential_keys: [{
          key: 'ARCHIVE_TOKEN',
          name: 'ARCHIVE_TOKEN',
          description: '档案系统访问令牌',
          isRequired: true,
          isSecret: true,
          prefix: null,
        }],
      }),
      size: 256,
      truncated: false,
    };
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, connectorContent)));
    renderDrawer({...capability, capability_id: 'cap-connector', kind: 'connector',
      display_name: '档案系统连接器'});

    expect(await screen.findByText('连接配置')).toBeInTheDocument();
    expect(screen.getByText('stdio')).toBeInTheDocument();
    expect(screen.getByText('npx -y archive-mcp')).toBeInTheDocument();
    expect(screen.getByText('自定义请求头')).toBeInTheDocument();
    expect(screen.getByText('凭证键清单')).toBeInTheDocument();
    for (const title of ['键名', '用途', '必填', '密钥', 'key_ref']) {
      expect(screen.getByText(title)).toBeInTheDocument();
    }
    expect(screen.getByText('档案系统访问令牌')).toBeInTheDocument();
    expect(screen.getByText('uwork:connector:cap-connector:ARCHIVE_TOKEN'))
      .toBeInTheDocument();
    // 只读呈现：内容区无任何输入控件，凭证值无处落表
    const region = screen.getByLabelText('版本内容');
    expect(within(region).queryAllByRole('textbox')).toHaveLength(0);
    expect(within(region).queryAllByRole('button')).toHaveLength(0);
  });

  it('插件展示 plugin.json 声明的组件清单（T1-3）', async () => {
    const pluginContent = {
      capability_id: 'cap-plugin',
      version: '1.0.0',
      kind: 'plugin',
      entry_file: 'plugin.json',
      content: JSON.stringify({
        skills: [{
          capability_id: 'skaaaaaaaaaaa',
          version: '1.2.0',
          path: 'skills/checker',
          compat_range: '>=1.0.0',
        }],
        connectors: [{
          capability_id: 'cnbbbbbbbbbbb',
          version: '0.9.0',
          path: 'connectors/archive',
          compat_range: '>=0.5.0',
        }],
      }),
      size: 320,
      truncated: false,
    };
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, pluginContent)));
    renderDrawer({...capability, capability_id: 'cap-plugin', kind: 'plugin',
      display_name: '档案插件'});

    expect(await screen.findByText('skaaaaaaaaaaa')).toBeInTheDocument();
    expect(screen.getByText('cnbbbbbbbbbbb')).toBeInTheDocument();
    expect(screen.getByText('skills/checker')).toBeInTheDocument();
    expect(screen.getByText('connectors/archive')).toBeInTheDocument();
    expect(screen.getByText('技能')).toBeInTheDocument();
    expect(screen.getByText('连接器')).toBeInTheDocument();
    expect(screen.getByText('>=1.0.0')).toBeInTheDocument();
  });

  it('读取失败显示错误与重试，重试成功不白屏（T1-3）', async () => {
    let failed = false;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => {
      if (!failed) {
        failed = true;
        return jsonResponse(404, {status: 404, code: 'CAPABILITY_NOT_FOUND'});
      }
      return jsonResponse(200, skillContent);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderDrawer(capability);

    expect(await screen.findByText('能力或版本不存在（或未发布）')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: /^重\s*试$/}));
    expect(await screen.findByRole('heading', {level: 1, name: '校对流程'}))
      .toBeInTheDocument();
    const contentCalls = fetchMock.mock.calls
      .filter(([url]) => String(url).includes('/content'));
    expect(contentCalls).toHaveLength(2);
  });

  it('截断内容有「已截断」提示与入口文件信息（T1-3）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, {
      ...skillContent,
      size: 512000,
      truncated: true,
    })));
    renderDrawer(capability);

    const truncated = await screen.findByText('已截断');
    expect(truncated.closest('.mk-chip--warning')).not.toBeNull();
    expect(screen.getByText('仅显示前 256KB')).toBeInTheDocument();
    expect(screen.getByText(/SKILL\.md · 500\.0 KB/)).toBeInTheDocument();
  });

  it('切换版本预览对应版本内容，默认选中当前发布版本（T1-3）', async () => {
    const draftContent = {
      ...skillContent,
      version: '1.1.0',
      content: '# 第二版正文',
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/versions/1.1.0/content')) {
        return jsonResponse(200, draftContent);
      }
      return jsonResponse(200, skillContent);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderDrawer({
      ...capability,
      versions: [
        {
          ...capability.versions![0]!,
          id: 'v2',
          version: '1.1.0',
          status: 'draft',
          published_at: null,
        },
        capability.versions![0]!,
      ],
    });

    // 默认取发布版本 1.0.0
    expect(await screen.findByRole('heading', {level: 1, name: '校对流程'}))
      .toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox'));
    await userEvent.click(await screen.findByText('1.1.0（草稿）'));

    expect(await screen.findByRole('heading', {level: 1, name: '第二版正文'}))
      .toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities/cap-skill/versions/1.1.0/content',
      expect.anything(),
    ));
  });

  it('无版本时显示空态，不发起内容读取（T1-3）', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    renderDrawer({...capability, status: 'draft', versions: []});

    expect(screen.getByText('尚无版本，发布后即可预览内容')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

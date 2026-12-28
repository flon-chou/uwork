import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter, useLocation} from 'react-router';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import CapabilityPanel from '../CapabilityPanel';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
}

function renderPanel(kind: 'plugin' | 'skill' | 'connector', entry = '/ops/capability-market') {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <CapabilityPanel kind={kind} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('CapabilityPanel', () => {
  it('新建方式按 kind 分流：技能 2x2 四卡，连接器含禁用入口', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {items: [], page: 0, size: 20, total: 0}));
    vi.stubGlobal('fetch', fetchMock);
    renderPanel('skill');

    await userEvent.click(await screen.findByRole('button', {name: /新建技能/}));
    expect(await screen.findByText('从空白创建')).toBeInTheDocument();
    expect(screen.getByText('导入已有 Skill')).toBeInTheDocument();
    expect(screen.getByText('SkillHub 同步')).toBeInTheDocument();
    expect(screen.getByText('魔搭同步')).toBeInTheDocument();

    // 连接器：注册 MCP/从魔搭导入可用；OpenAPI 与 SkillHub 导入禁用（暂不可用 Tag 拦截点击）
    renderPanel('connector');
    await userEvent.click(await screen.findByRole('button', {name: /新建连接器/}));
    expect(await screen.findByText('注册 MCP')).toBeInTheDocument();
    expect(screen.getByText('从魔搭导入')).toBeInTheDocument();
    const openapi = screen.getByRole('button', {name: /OpenAPI 导入/});
    expect(openapi).toBeDisabled();
    const skillhub = screen.getByRole('button', {name: /从 SkillHub 导入/});
    expect(skillhub).toBeDisabled();
    expect(screen.getAllByText('暂不可用')).toHaveLength(2);
  });

  it('空白创建技能：展示名称 Form.Item 必填且 label 与输入框关联', async () => {
    const fetchMock = vi.fn(async (
      _input: RequestInfo | URL,
      _init?: RequestInit,
    ) => jsonResponse(200, {items: [], page: 0, size: 20, total: 0}));
    vi.stubGlobal('fetch', fetchMock);
    renderPanel('skill');

    await userEvent.click(await screen.findByRole('button', {name: /新建技能/}));
    await userEvent.click(await screen.findByRole('button', {name: /从空白创建/}));
    const input = await screen.findByLabelText('展示名称');
    expect(input.id).toBe('blank-skill-display-name');
    expect(document.querySelector('label[for="blank-skill-display-name"]')?.textContent)
      .toContain('展示名称');
    expect(document.querySelector('.ant-form-item-required')).not.toBeNull();

    await userEvent.click(screen.getByRole('button', {name: '创建并进入编辑器'}));
    expect(await screen.findByText('请输入展示名称')).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST'))
      .toBe(false);
  });

  it('技能 Tab 固定请求 kind=skill 且不渲染类型筛选', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {items: [], page: 0, size: 20, total: 0}));
    vi.stubGlobal('fetch', fetchMock);
    renderPanel('skill');

    expect(await screen.findByRole('button', {name: /新建技能/})).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities?kind=skill',
      expect.objectContaining({method: 'GET'}),
    );
    expect(screen.queryByText('类型')).toBeNull();
  });

  it('状态筛选写入 URL 并重新请求', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {items: [], page: 0, size: 20, total: 0}));
    vi.stubGlobal('fetch', fetchMock);
    renderPanel('connector');

    await screen.findByRole('button', {name: /新建连接器/});
    await userEvent.click(screen.getByText('已发布'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities?kind=connector&status=published',
      expect.objectContaining({method: 'GET'}),
    ));
    expect(screen.getByTestId('location')).toHaveTextContent('status=published');
  });

  it('查询失败与空数据分开呈现', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(500, {
      status: 500,
      code: 'INTERNAL_ERROR',
      detail: '内部错误原文不得展示',
    })));
    renderPanel('plugin');

    expect(await screen.findByText(/插件列表加载失败/)).toBeInTheDocument();
    expect(screen.queryByText(/暂无插件/)).toBeNull();
    expect(screen.queryByText('内部错误原文不得展示')).toBeNull();
  });

  it('加载态展示 4 枚骨架卡（aria-busy）', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    renderPanel('plugin');

    expect(document.querySelectorAll('.mk-skeleton-card')).toHaveLength(4);
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it('空态（D2）：保留新建卡，空目录/筛选无结果收为栅格内一行弱提示', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, {items: [], page: 0, size: 20, total: 0})));
    const {unmount} = renderPanel('plugin');

    // 空目录：一行弱提示（role=status）；新建卡仍在；不再有整行空态/刷新钮
    const hint = await screen.findByText(/暂无插件/);
    expect(hint.closest('[role="status"]')).not.toBeNull();
    expect(screen.getByRole('button', {name: /新建插件/})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /刷\s*新/})).toBeNull();
    unmount();

    renderPanel('plugin', '/ops/capability-market?pl_status=draft');
    expect(await screen.findByText(/无匹配的插件/)).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '清除筛选'})).toBeInTheDocument();
  });

  it('4xx 错误不给重试按钮（仅网络/5xx 可重试）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(400, {
      status: 400,
      code: 'BAD_REQUEST',
      detail: '筛选参数非法',
    })));
    renderPanel('plugin');

    expect(await screen.findByText(/筛选参数非法/)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /重\s*试/})).toBeNull();
  });

  it('列表卡片整卡点击打开详情抽屉，卡片本身无直接操作按钮', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('capability-categories')) return jsonResponse(200, []);
      return jsonResponse(200, {
        items: [{
          capability_id: 'cap-p1',
          kind: 'plugin',
          publisher: '平台',
          name: 'archive-plugin',
          display_name: '档案整理插件',
          summary: '组合文档解析与归档技能',
          status: 'draft',
          source_type: 'manual',
          versions: [],
        }],
        page: 0,
        size: 20,
        total: 1,
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPanel('plugin');

    const card = await screen.findByRole('button', {name: '查看插件详情：档案整理插件'});
    expect(screen.queryByRole('button', {name: /上传新版|更多操作|编辑连接/})).toBeNull();
    await userEvent.click(card);
    expect(await screen.findByText('插件详情 · 档案整理插件')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '编辑信息'})).toBeInTheDocument();
  });

  it('工具栏：圆角搜索框 + 来源/状态分段；排序仅技能 Tab', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, {items: [], page: 0, size: 20, total: 0})));
    const {container, unmount} = renderPanel('plugin');

    await screen.findByText(/暂无插件/);
    expect(container.querySelector('.mk-search.ant-input-affix-wrapper')).not.toBeNull();
    expect(container.querySelectorAll('.mk-seg')).toHaveLength(2);
    unmount();

    const skill = renderPanel('skill');
    await screen.findByText(/暂无技能/);
    expect(skill.container.querySelectorAll('.mk-seg')).toHaveLength(3);
    expect(screen.getByRole('radiogroup', {name: '排序'})).toBeInTheDocument();
  });
});

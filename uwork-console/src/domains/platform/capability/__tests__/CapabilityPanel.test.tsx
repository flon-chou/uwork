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
  it('新建方式按 kind 分流：技能含 SkillHub/魔搭目录，连接器 OpenAPI 禁用', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {items: [], page: 0, size: 20, total: 0}));
    vi.stubGlobal('fetch', fetchMock);
    renderPanel('skill');

    await userEvent.click(await screen.findByRole('button', {name: /新建技能/}));
    expect(await screen.findByText('从 SkillHub 目录同步')).toBeInTheDocument();
    expect(screen.getByText('从魔搭目录同步')).toBeInTheDocument();

    // 连接器：chooser 含魔搭 MCP/手动 MCP，OpenAPI 禁用不可点击
    renderPanel('connector');
    await userEvent.click(await screen.findByRole('button', {name: /新建连接器/}));
    expect(await screen.findByText('从魔搭 MCP 广场导入')).toBeInTheDocument();
    expect(screen.getByText('手动注册 MCP')).toBeInTheDocument();
    const openapi = screen.getByRole('button', {name: /从 OpenAPI 创建/});
    expect(openapi).toBeDisabled();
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
    expect(screen.queryByText('暂无插件')).toBeNull();
    expect(screen.queryByText('内部错误原文不得展示')).toBeNull();
  });
});

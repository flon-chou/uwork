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

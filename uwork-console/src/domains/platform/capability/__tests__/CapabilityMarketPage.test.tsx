import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter, useLocation} from 'react-router';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import CapabilityMarketPage from '../CapabilityMarketPage';

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.search}</output>;
}

function emptyListResponse() {
  return new Response(
    JSON.stringify({items: [], page: 0, size: 20, total: 0}),
    {status: 200, headers: {'Content-Type': 'application/json'}},
  );
}

function renderMarket(entry: string) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <CapabilityMarketPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('CapabilityMarketPage', () => {
  it('三类 Tab 均带类型图标', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => emptyListResponse()));
    const {container} = renderMarket('/ops/capability-market');

    const tablist = await screen.findByRole('tablist');
    expect(tablist.querySelectorAll('.ant-tabs-tab-btn svg')).toHaveLength(3);
    // 市场根节点承载暗色 token 双声明与全高布局
    expect(container.querySelector('.mk-page')?.getAttribute('data-mk-theme')).toBe('light');
    expect(container.querySelector('.mk-tabs')).not.toBeNull();
  });

  it('URL tab=skills 决定默认 Tab 与固定 kind 请求', async () => {
    const fetchMock = vi.fn(async () => emptyListResponse());
    vi.stubGlobal('fetch', fetchMock);
    renderMarket('/ops/capability-market?tab=skills');

    expect(await screen.findByRole('button', {name: /新建技能/})).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities?kind=skill',
      expect.objectContaining({method: 'GET'}),
    );
  });

  it('切换 Tab 更新 URL 并重置旧筛选', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => emptyListResponse()));
    renderMarket('/ops/capability-market?tab=plugins&status=draft&page=2');

    await screen.findByRole('button', {name: /新建插件/});
    await userEvent.click(screen.getByRole('tab', {name: '连接器'}));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('tab=connectors'));
    expect(screen.getByTestId('location')).not.toHaveTextContent('status=draft');
    expect(screen.getByTestId('location')).not.toHaveTextContent('page=2');
  });

  it('非法 tab 回落到插件', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => emptyListResponse()));
    renderMarket('/ops/capability-market?tab=unknown');

    expect(await screen.findByRole('button', {name: /新建插件/})).toBeInTheDocument();
  });
});

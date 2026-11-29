// US-PLT-12 界面：看板三列差异、重发上限提示、Q-7 延后说明呈现。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import OrgMigrationPage from '../OrgMigrationPage';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const DASHBOARD = {
  organization: {id: 'org1', name: '旧企业客户甲', status: 'active'},
  summary: {listed: 3, joined: 1, pending: 2, seats: 10},
  board: [
    {invitation_id: 'i1', invited_email: 'joined@example.com', status: 'accepted', joined: true, resend_count: 0},
    {invitation_id: 'i2', invited_email: 'p1@example.com', status: 'pending', joined: false, resend_count: 3},
    {invitation_id: 'i3', invited_email: 'p2@example.com', status: 'pending', joined: false, resend_count: 1},
  ],
  migration_completed: false,
};

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('OrgMigrationPage', () => {
  function renderOrgMigration() {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    return render(
      <QueryClientProvider client={client}>
        <OrgMigrationPage />
      </QueryClientProvider>,
    );
  }

  it('组织 ID 输入不触发请求，显式查询只发一次', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, DASHBOARD));
    vi.stubGlobal('fetch', fetchMock);
    renderOrgMigration();
    await userEvent.type(screen.getByPlaceholderText('组织 ID'), 'orgmissing00001');
    const migrationCalls = () =>
      (fetchMock.mock.calls as unknown as Array<[string]>).filter(([url]) =>
        String(url).includes('/org-migrations/'),
      );
    expect(migrationCalls()).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', {name: '查看看板'}));
    await waitFor(() => expect(migrationCalls()).toHaveLength(1));
  });

  it('404 显示行内错误并保留重试与清空', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(404, {
        type: 'about:blank',
        title: '未找到',
        status: 404,
        code: 'ORG_NOT_FOUND',
        detail: '组织不存在',
        trace_id: 'trace-1',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderOrgMigration();
    await userEvent.type(screen.getByPlaceholderText('组织 ID'), 'orgmissing00001');
    await userEvent.click(screen.getByRole('button', {name: '查看看板'}));
    expect(await screen.findByText(/组织不存在/)).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '重试'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '清空'})).toBeInTheDocument();
  });

  it('看板三列差异渲染；重发达上限标红提示；当前可用与暂不可用能力说明', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, DASHBOARD));
    vi.stubGlobal('fetch', fetchMock);
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    render(
      <QueryClientProvider client={client}>
        <OrgMigrationPage />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/本页提供迁入核验看板、重发/)).toBeInTheDocument();
    expect(screen.getByText(/CSV 批量邀请暂不可用/)).toBeInTheDocument();
    expect(screen.queryByText(/Q-7/)).not.toBeInTheDocument();
    expect(screen.getByText(/不迁移旧组织体与用户数据/)).toBeInTheDocument();
    await userEvent.type(screen.getByPlaceholderText('组织 ID'), 'org1');
    await userEvent.click(screen.getByText('查看看板'));
    await waitFor(() => expect(screen.getByText('核验看板 · 旧企业客户甲')).toBeInTheDocument());
    expect(screen.getAllByText('名单').length).toBeGreaterThan(0);
    expect(screen.getAllByText('已加入').length).toBeGreaterThan(0);
    expect(screen.getAllByText('席位').length).toBeGreaterThan(0);
    expect(screen.getByText('p1@example.com')).toBeInTheDocument();
    expect(screen.getByText('3（已达上限，回告客户负责人）')).toBeInTheDocument();
  });
});

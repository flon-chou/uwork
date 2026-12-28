import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {Capability} from '@/api/catalog';
import CapabilityDetailDrawer from '../CapabilityDetailDrawer';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const capability: Capability = {
  capability_id: 'cap-skill',
  kind: 'skill',
  publisher: '平台',
  name: 'proofread-skill',
  display_name: '公文校对技能',
  summary: '检查公文格式与用语',
  status: 'published',
  source_type: 'manual',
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

const skillContent = {
  capability_id: 'cap-skill',
  version: '1.0.0',
  kind: 'skill',
  entry_file: 'SKILL.md',
  content: '# 校对流程\n\n正文说明。',
  size: 128,
  truncated: false,
};

function renderDrawer(
  item: Capability,
  handlers: {onUpload?: (capability: Capability) => void; onChanged?: () => void} = {},
) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const result = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ops/capability-market']}>
        <CapabilityDetailDrawer
          capability={item}
          open
          onClose={vi.fn()}
          onChanged={handlers.onChanged ?? vi.fn()}
          onUpload={handlers.onUpload ?? vi.fn()}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return result;
}

function mockContentFetch(extra?: (url: string, init?: RequestInit) => Response | null) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const handled = extra?.(url, init);
    if (handled) return handled;
    if (url.includes('/content')) return jsonResponse(200, skillContent);
    return jsonResponse(200, {});
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('CapabilityDetailDrawer 操作条（唯一操作 hub）', () => {
  it('插件不渲染「编辑」内容按钮，上传新版为唯一内容更新入口', async () => {
    mockContentFetch();
    const onUpload = vi.fn();
    renderDrawer(
      {
        ...capability,
        capability_id: 'cap-plugin',
        kind: 'plugin',
        name: 'archive-plugin',
        display_name: '档案整理插件',
        versions: [],
      },
      {onUpload},
    );

    expect(screen.queryByRole('button', {name: /^编\s*辑$/})).toBeNull();
    expect(screen.getByRole('button', {name: '编辑信息'})).toBeEnabled();
    await userEvent.click(screen.getByRole('button', {name: '上传新版'}));
    expect(onUpload).toHaveBeenCalledWith(expect.objectContaining({capability_id: 'cap-plugin'}));
  });

  it('草稿版本经抽屉底部「发布」二次确认后发布并刷新', async () => {
    const fetchMock = mockContentFetch((url, init) => {
      if (url.endsWith('/versions/1.0.0/publish') && init?.method === 'POST') {
        return jsonResponse(200, {...capability.versions![0]!, status: 'published'});
      }
      return null;
    });
    const onChanged = vi.fn();
    renderDrawer(
      {
        ...capability,
        status: 'draft',
        versions: [{...capability.versions![0]!, status: 'draft', published_at: null}],
      },
      {onChanged},
    );

    await userEvent.click(screen.getByRole('button', {name: /^发\s*布$/}));
    expect(screen.getByText('二次确认：发布版本 1.0.0')).toBeInTheDocument();
    expect(screen.getByText('发布后市场可见、客户端可安装该版本')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities/cap-skill/versions/1.0.0/publish',
      expect.objectContaining({method: 'POST'}),
    ));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('已下架技能草稿「发布」禁用并说明原因', async () => {
    mockContentFetch();
    renderDrawer({
      ...capability,
      status: 'retired',
      versions: [{...capability.versions![0]!, status: 'draft', published_at: null}],
    });

    const publish = screen.getByRole('button', {name: /^发\s*布$/});
    expect(publish).toBeDisabled();
    await userEvent.hover(publish);
    expect(await screen.findByText('该技能已下架，不能发布草稿')).toBeInTheDocument();
  });

  it('已发布能力「删除」禁用并说明须先下架', async () => {
    mockContentFetch();
    renderDrawer(capability);

    const remove = screen.getByRole('button', {name: /^删\s*除$/});
    expect(remove).toBeDisabled();
    await userEvent.hover(remove);
    expect(await screen.findByText('含已发布版本，须先下架再删除')).toBeInTheDocument();
  });

  it('已下架能力可经抽屉二次确认删除并刷新', async () => {
    const fetchMock = mockContentFetch((url, init) => {
      if (url === '/api/v1/admin/capabilities/cap-skill' && init?.method === 'DELETE') {
        return jsonResponse(200, {capability_id: 'cap-skill', deleted: true, versions_deleted: 1});
      }
      return null;
    });
    const onChanged = vi.fn();
    renderDrawer({...capability, status: 'retired'}, {onChanged});

    await userEvent.click(screen.getByRole('button', {name: /^删\s*除$/}));
    expect(await screen.findByText(/删除后不可恢复/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认删除'}));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities/cap-skill',
      expect.objectContaining({method: 'DELETE'}),
    ));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('编辑信息打开统一 EditInfoModal，名称只读', async () => {
    mockContentFetch();
    renderDrawer(capability);

    await userEvent.click(screen.getByRole('button', {name: '编辑信息'}));
    const declared = await screen.findByLabelText('名称（声明名，不可修改）');
    expect(declared).toHaveValue('proofread-skill');
    expect(declared).toBeDisabled();
    expect(screen.getByLabelText('展示名称')).toHaveValue('公文校对技能');
  });

  it('第三方来源的「从上游刷新」在抽屉内可用并触发同步', async () => {
    const fetchMock = mockContentFetch((url, init) => {
      if (url === '/api/v1/admin/capabilities/external/skills/sync' && init?.method === 'POST') {
        return jsonResponse(200, {
          source: 'skillhub',
          items: [{external_id: 'ext-1', status: 'succeeded', result: 'refreshed'}],
        });
      }
      return null;
    });
    const onChanged = vi.fn();
    renderDrawer(
      {...capability, source_type: 'skillhub', source_external_id: 'ext-1'},
      {onChanged},
    );

    await userEvent.click(screen.getByRole('button', {name: '从上游刷新'}));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/capabilities/external/skills/sync',
      expect.objectContaining({method: 'POST'}),
    ));
    expect(await screen.findByText('上游无新版本，已刷新元信息')).toBeInTheDocument();
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('无第三方上游时不显示「从上游刷新」', () => {
    mockContentFetch();
    renderDrawer(capability);
    expect(screen.queryByRole('button', {name: '从上游刷新'})).toBeNull();
  });

  it('已下架能力「从上游刷新」禁用并说明原因', async () => {
    mockContentFetch();
    renderDrawer({
      ...capability,
      status: 'retired',
      source_type: 'skillhub',
      source_external_id: 'ext-1',
    });

    const refresh = screen.getByRole('button', {name: '从上游刷新'});
    expect(refresh).toBeDisabled();
    await userEvent.hover(refresh);
    expect(await screen.findByText('该能力已下架，不能从上游刷新')).toBeInTheDocument();
  });
});

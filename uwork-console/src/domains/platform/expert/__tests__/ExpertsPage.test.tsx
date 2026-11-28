// US-PLT-04 界面：五分页签编辑与必填校验；版本 diff 渲染；发布 ConfirmChange（人设内存态下发说明）；
// 对外文案禁语断言（§4.8：不出现「绝对安全／无法提取／加密不可破解」）。
// T13 页面-3：列表保持摘要职责（无 versions 字段——组件夹具不自行添加接口没有的字段）；
// 版本读取经已登记详情 GET /api/v1/admin/experts/{id}；编辑新版本预填最新版定义。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {Expert} from '@/api/expert';
import DefinitionEditor from '../DefinitionEditor';
import ExpertsPage from '../ExpertsPage';
import VersionHistory from '../VersionHistory';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

/** 列表响应形状＝真实 server expertSummaryView（无 versions 字段）。 */
const EXPERT_SUMMARY: Expert = {
  expert_id: 'exp1',
  kind: 'expert',
  display_name: '政务文档整理',
  summary: 'summary',
  publisher: 'uwork',
  status: 'published',
};

/** 详情响应形状＝detailAdminView（完整定义正文＋版本历史摘要）。 */
const EXPERT_DETAIL: Expert = {
  ...EXPERT_SUMMARY,
  versions: [
    {
      expert_id: 'exp1',
      definition_version: 1,
      definition_hash: 'a'.repeat(64),
      status: 'retired',
      published_at: '2026-11-01T00:00:00Z',
      persona: '旧版人设正文',
      bindings: [{capability_id: 'c1', kind: 'skill'}],
      permissions: ['fs.read'],
      authorization_requirements: [],
      team_config: null,
    },
    {
      expert_id: 'exp1',
      definition_version: 2,
      definition_hash: 'b'.repeat(64),
      status: 'draft',
      published_at: null,
      persona: '新版人设正文（调整语气）',
      bindings: [{capability_id: 'c1', kind: 'skill'}, {capability_id: 'c2', kind: 'connector'}],
      permissions: ['fs.read', 'fs.write'],
      authorization_requirements: [],
      team_config: null,
    },
  ],
};

function renderWithClient(node: React.ReactElement) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

/** 详情 GET 打桩：/api/v1/admin/experts/exp1 → 详情；其余 → 列表摘要。 */
function stubDetailFetch(detail: Expert) {
  return vi.fn(async (url: unknown, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'GET' && String(url).startsWith('/api/v1/admin/experts/exp1')) {
      return jsonResponse(200, detail);
    }
    return jsonResponse(200, {items: [EXPERT_SUMMARY], total: 1});
  });
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('DefinitionEditor 分页签与必填校验', () => {
  it('五分页签渲染：人设/绑定/权限/授权要求/团队', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, {})));
    renderWithClient(
      <DefinitionEditor open expert={null} onCancel={() => {}} onDone={() => {}} />,
    );
    for (const label of ['人设', '绑定', '权限', '授权要求', '团队']) {
      expect(await screen.findByRole('tab', {name: new RegExp(label)})).toBeInTheDocument();
    }
    // 必填校验：空提交提示
    await userEvent.click(screen.getByText('创建草稿'));
    await waitFor(() => expect(screen.getByText('请输入名称')).toBeInTheDocument());
    expect(screen.getByText('请输入人设正文')).toBeInTheDocument();
  });

  it('填必填项后创建调用 POST /api/v1/admin/experts', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {expert_id: 'exp9'}));
    vi.stubGlobal('fetch', fetchMock);
    renderWithClient(
      <DefinitionEditor open expert={null} onCancel={() => {}} onDone={() => {}} />,
    );
    await userEvent.type(screen.getByLabelText('名称'), '新专家');
    await userEvent.type(screen.getByLabelText('发布者'), 'uwork');
    await userEvent.type(screen.getByLabelText(/人设正文/), '人设内容');
    await userEvent.click(screen.getByText('创建草稿'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/admin/experts');
    expect(init.method).toBe('POST');
    expect(String(init.body)).toContain('人设内容');
  });

  // T13 页面-3 组件半边：编辑新版本先经详情 GET 读最新版定义并预填，再 PUT definitions。
  it('编辑模式经详情 GET 预填最新版定义，保存为新版本草稿（PUT definitions）', async () => {
    const fetchMock = stubDetailFetch(EXPERT_DETAIL);
    vi.stubGlobal('fetch', fetchMock);
    renderWithClient(
      <DefinitionEditor open expert={EXPERT_SUMMARY} onCancel={() => {}} onDone={() => {}} />,
    );
    // 详情读取发生在编辑前（目标 ID 来自详情读取，§4.9）
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/experts/exp1',
        expect.objectContaining({method: 'GET'}),
      ),
    );
    // 预填＝最新 definition_version（v2）
    await waitFor(() =>
      expect(screen.getByLabelText(/人设正文/)).toHaveValue('新版人设正文（调整语气）'),
    );
    await userEvent.click(screen.getByRole('tab', {name: '绑定'}));
    expect(screen.getByLabelText(/绑定清单/)).toHaveValue('[{"capability_id":"c1","kind":"skill"},{"capability_id":"c2","kind":"connector"}]');
    // 保存为新版本草稿
    await userEvent.click(screen.getByText('保存为新版本草稿'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [putUrl, putInit] = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[1] as [
      string,
      RequestInit,
    ];
    expect(putUrl).toBe('/api/v1/admin/experts/exp1/definitions');
    expect(putInit.method).toBe('PUT');
    expect(String(putInit.body)).toContain('新版人设正文（调整语气）');
  });
});

describe('VersionHistory 版本 diff 与发布确认', () => {
  it('版本经详情 GET 读取（列表摘要无 versions），渲染版本行并展示两版本 diff（仅变更字段）', async () => {
    const fetchMock = stubDetailFetch(EXPERT_DETAIL);
    vi.stubGlobal('fetch', fetchMock);
    renderWithClient(
      <VersionHistory expert={EXPERT_SUMMARY} open onClose={() => {}} onChanged={() => {}} />,
    );
    expect(await screen.findByText('版本历史 · 政务文档整理')).toBeInTheDocument();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/experts/exp1',
        expect.objectContaining({method: 'GET'}),
      ),
    );
    expect(screen.getByText('definition_version')).toBeInTheDocument();
    // 选基准 v1 → 目标 v2（每步关闭下拉避免选项重复命中）
    const selects = screen.getAllByRole('combobox');
    await userEvent.click(selects[0]);
    await userEvent.click((await screen.findAllByTitle('v1'))[0]);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getAllByRole('combobox')[1]);
    await userEvent.click((await screen.findAllByTitle('v2')).at(-1)!);
    await waitFor(() => expect(screen.getByText('persona')).toBeInTheDocument());
    expect(screen.getByText(/旧版人设正文/)).toBeInTheDocument();
    expect(screen.getByText(/新版人设正文/)).toBeInTheDocument();
    expect(screen.getByText('permissions')).toBeInTheDocument();
  });

  it('发布 ConfirmChange 含「人设仅经鉴权 detail 内存态下发」影响说明', async () => {
    const fetchMock = stubDetailFetch(EXPERT_DETAIL);
    vi.stubGlobal('fetch', fetchMock);
    renderWithClient(
      <VersionHistory expert={EXPERT_SUMMARY} open onClose={() => {}} onChanged={() => {}} />,
    );
    await screen.findByText('definition_version');
    await userEvent.click(screen.getByText('发布'));
    expect(screen.getByText(/发布 definition_version 2/)).toBeInTheDocument();
    expect(screen.getByText(/人设仅经鉴权 detail 接口内存态下发/)).toBeInTheDocument();
    expect(screen.getByText(/同 definition_version 不可重复发布/)).toBeInTheDocument();
    const publishCallsBefore = (fetchMock as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([, i]) => (i as RequestInit | undefined)?.method === 'POST',
    ).length;
    expect(publishCallsBefore).toBe(0);
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/experts/exp1/versions/2/publish',
        expect.objectContaining({method: 'POST'}),
      ),
    );
  });
});

describe('ExpertsPage 列表与入口', () => {
  it('列表保持摘要职责：不渲染版本数列；新版本/版本历史入口可达', async () => {
    vi.stubGlobal('fetch', stubDetailFetch(EXPERT_DETAIL));
    const {container} = renderWithClient(<ExpertsPage />);
    expect(await screen.findByText('政务文档整理')).toBeInTheDocument();
    // 摘要列表不出现「版本数」列（versions 由详情 GET 提供）
    expect(screen.queryByText('版本数')).toBeNull();
    expect(screen.getByText('新版本')).toBeInTheDocument();
    expect(screen.getByText('版本历史')).toBeInTheDocument();
    // 打开版本历史触发详情 GET
    await userEvent.click(screen.getByText('版本历史'));
    await waitFor(() =>
      expect(container.ownerDocument.body.textContent).toContain('版本历史 · 政务文档整理'),
    );
  });
});

describe('对外文案禁语断言', () => {
  it('专家页面任何渲染路径不出现「绝对安全／无法提取／加密不可破解」', async () => {
    vi.stubGlobal('fetch', stubDetailFetch(EXPERT_DETAIL));
    const {container} = renderWithClient(<ExpertsPage />);
    await screen.findByText('政务文档整理');
    const text = container.textContent ?? '';
    expect(text).not.toContain('绝对安全');
    expect(text).not.toContain('无法提取');
    expect(text).not.toContain('加密不可破解');
    // 编辑器披露口径同样不含禁语
    const editor = renderWithClient(
      <DefinitionEditor open expert={EXPERT_SUMMARY} onCancel={() => {}} onDone={() => {}} />,
    );
    await waitFor(() =>
      expect(editor.getByLabelText(/人设正文/)).toHaveValue('新版人设正文（调整语气）'),
    );
    const editorText = document.body.textContent ?? '';
    expect(editorText).not.toContain('绝对安全');
    expect(editorText).not.toContain('无法提取');
    expect(editorText).not.toContain('加密不可破解');
    expect(editorText).not.toContain('§4.8');
    expect(editorText).toContain('人设与指令在会话时从云端读取，不在本地磁盘留存；平台无法承诺内容不可被提取。');
    expect(editorText).toContain('不在本地磁盘留存');
    expect(editor.queryByText('绑定清单 JSON')).not.toBeInTheDocument();
  });
});

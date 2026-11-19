// US-PLT-04 界面：五分页签编辑与必填校验；版本 diff 渲染；发布 ConfirmChange（人设内存态下发说明）；
// 对外文案禁语断言（§4.8：不出现「绝对安全／无法提取／加密不可破解」）。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {Expert} from '../../../api/expert';
import DefinitionEditor from '../DefinitionEditor';
import ExpertsPage from '../ExpertsPage';
import VersionHistory from '../VersionHistory';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const EXPERT: Expert = {
  expert_id: 'exp1',
  kind: 'expert',
  display_name: '政务文档整理',
  summary: 'summary',
  publisher: 'uwork',
  status: 'published',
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

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('DefinitionEditor 分页签与必填校验', () => {
  it('五分页签渲染：人设/绑定/权限/授权要求/团队', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <DefinitionEditor open expert={null} onCancel={() => {}} onDone={() => {}} />,
    );
    for (const label of ['人设', '绑定', '权限', '授权要求', '团队']) {
      expect(await screen.findByRole('tab', {name: new RegExp(label)})).toBeInTheDocument();
    }
    // 必填校验：空提交提示
    await userEvent.click(screen.getByText('创建草稿'));
    await waitFor(() => expect(screen.getByText('请输入名称')).toBeInTheDocument());
    expect(screen.getByText('请输入人设正文')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('填必填项后创建调用 POST /api/v1/admin/experts', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {expert_id: 'exp9'}));
    vi.stubGlobal('fetch', fetchMock);
    render(<DefinitionEditor open expert={null} onCancel={() => {}} onDone={() => {}} />);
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
});

describe('VersionHistory 版本 diff 与发布确认', () => {
  it('渲染版本行并展示两版本 diff（仅变更字段）', async () => {
    render(<VersionHistory expert={EXPERT} onChanged={() => {}} />);
    expect(await screen.findByText('版本历史 · 政务文档整理')).toBeInTheDocument();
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
    const fetchMock = vi.fn(async () => jsonResponse(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    render(<VersionHistory expert={EXPERT} onChanged={() => {}} />);
    await screen.findByText('definition_version');
    await userEvent.click(screen.getByText('发布'));
    expect(screen.getByText(/发布 definition_version 2/)).toBeInTheDocument();
    expect(screen.getByText(/人设仅经鉴权 detail 接口内存态下发/)).toBeInTheDocument();
    expect(screen.getByText(/同 definition_version 不可重复发布/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/experts/exp1/versions/2/publish',
      expect.objectContaining({method: 'POST'}),
    );
  });
});

describe('对外文案禁语断言（§4.8 三禁语）', () => {
  it('专家页面任何渲染路径不出现「绝对安全／无法提取／加密不可破解」', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(200, {items: [EXPERT], total: 1})),
    );
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    const {container} = render(
      <QueryClientProvider client={client}>
        <ExpertsPage />
      </QueryClientProvider>,
    );
    await screen.findByText('政务文档整理');
    const text = container.textContent ?? '';
    expect(text).not.toContain('绝对安全');
    expect(text).not.toContain('无法提取');
    expect(text).not.toContain('加密不可破解');
    // 编辑器披露口径同样不含禁语
    const editor = render(
      <DefinitionEditor open expert={EXPERT} onCancel={() => {}} onDone={() => {}} />,
    );
    const editorText = document.body.textContent ?? '';
    expect(editorText).not.toContain('绝对安全');
    expect(editorText).not.toContain('无法提取');
    expect(editorText).not.toContain('加密不可破解');
    expect(editorText).toContain('不在本地磁盘留存');
  });
});

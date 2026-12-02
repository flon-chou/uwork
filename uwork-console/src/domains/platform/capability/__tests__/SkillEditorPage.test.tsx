import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter, Route, Routes} from 'react-router';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  createSkillDraftFile,
  deleteSkillDraftFile,
  getSkillDraft,
  readSkillDraftFile,
  uploadSkillDraftFile,
} from '@/api/catalog';
import SkillEditorPage from '../SkillEditorPage';

vi.mock('@/api/catalog', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/catalog')>()),
  getSkillDraft: vi.fn(async () => ({
    capability: {
      capability_id: 'cap-skill-1',
      kind: 'skill',
      publisher: 'uwork',
      display_name: '演示技能',
      summary: '摘要',
      status: 'draft',
      category_code: null,
    },
    has_draft: true,
    base_version: null,
    files: [
      {path: 'SKILL.md', size: 20},
      {path: 'scripts/run.py', size: 3},
    ],
  })),
  readSkillDraftFile: vi.fn(async (_id: string, path: string) => ({
    path,
    content: path === 'SKILL.md' ? '---\nname: 演示技能\n---\n' : 'print(1)',
  })),
  saveSkillDraftFile: vi.fn(async (_id: string, path: string) => ({path, size: 1})),
  createSkillDraftFile: vi.fn(async (_id: string, path: string) => ({path, size: 0})),
  deleteSkillDraftFile: vi.fn(async () => ({files: []})),
  uploadSkillDraftFile: vi.fn(async (_id: string, path: string) => ({
    path,
    size: 3,
    sha256: 'a'.repeat(64),
  })),
}));

function renderEditor() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ops/capability-market/skills/cap-skill-1/edit']}>
        <Routes>
          <Route
            path="/ops/capability-market/skills/:id/edit"
            element={<SkillEditorPage />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('SkillEditorPage（B-3：文件管理＋动作条 D6/D7）', () => {
  beforeEach(() => {
    vi.mocked(createSkillDraftFile).mockClear();
    vi.mocked(deleteSkillDraftFile).mockClear();
    vi.mocked(uploadSkillDraftFile).mockClear();
  });

  it('动作条单落点（D6）：保存/发布仅底部一处，顶栏无保存/发布与改名铅笔', async () => {
    renderEditor();

    await waitFor(() => expect(getSkillDraft).toHaveBeenCalled());
    await screen.findByText('演示技能');
    // AntD 按钮可访问名含图标标签（如 "save 保存草稿"），用包含式匹配
    expect(screen.getAllByRole('button', {name: /保存草稿/})).toHaveLength(1);
    expect(screen.getAllByRole('button', {name: /发布/})).toHaveLength(1);
    // 顶栏改名并入编辑信息：无 title 内联编辑入口（AntD Typography editable 的铅笔按钮）
    expect(document.querySelector('.ant-typography-edit')).toBeNull();
  });

  it('文件树提供新建文件/新建文件夹/上传文件/上传文件夹入口', async () => {
    renderEditor();

    expect(await screen.findByLabelText('新建文件')).toBeInTheDocument();
    expect(screen.getByLabelText('新建文件夹')).toBeInTheDocument();
    expect(screen.getByLabelText('上传文件')).toBeInTheDocument();
    expect(screen.getByLabelText('上传文件夹')).toBeInTheDocument();
  });

  it('新建文件经既有 POST 落草稿工作区', async () => {
    renderEditor();

    await userEvent.click(await screen.findByLabelText('新建文件'));
    await userEvent.type(screen.getByLabelText('路径'), 'references/notes.md');
    await userEvent.click(screen.getByRole('button', {name: '创建文件'}));

    await waitFor(() => expect(createSkillDraftFile)
      .toHaveBeenCalledWith('cap-skill-1', 'references/notes.md', ''));
  });

  it('上传单文件经 multipart 端点（字节通道）', async () => {
    const {container} = renderEditor();

    await screen.findByLabelText('上传文件');
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([1, 2, 3])], 'logo.png', {type: 'image/png'});
    await userEvent.upload(input, file);

    await waitFor(() => expect(uploadSkillDraftFile)
      .toHaveBeenCalledWith('cap-skill-1', 'logo.png', expect.any(File)));
  });

  it('删除当前文件（SKILL.md 不提供删除入口）', async () => {
    renderEditor();

    // 默认选中 SKILL.md：无删除按钮
    expect(await screen.findByText('frontmatter 为名称/描述事实源')).toBeInTheDocument();
    expect(screen.queryByLabelText('删除当前文件')).toBeNull();

    await userEvent.click(screen.getByText('run.py'));
    await userEvent.click(await screen.findByLabelText('删除当前文件'));

    await waitFor(() => expect(deleteSkillDraftFile)
      .toHaveBeenCalledWith('cap-skill-1', 'scripts/run.py'));
  });
});
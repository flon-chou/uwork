import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter, Route, Routes} from 'react-router';
import {fireEvent, render, screen, waitFor, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  createSkillDraftFile,
  deleteSkillDraftFile,
  getSkillDraft,
  readSkillDraftFile,
  updateCapabilityInfo,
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
      name: 'skill-creator',
      display_name: '演示技能',
      summary: '摘要',
      summary_override: null,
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
  // M10：编辑信息保存（mock 记录调用体，断言 icon_key 不被清空）
  updateCapabilityInfo: vi.fn(async (id: string, body: Record<string, unknown>) => ({
    capability_id: id,
    kind: 'skill',
    publisher: 'uwork',
    display_name: String(body.display_name ?? ''),
    summary: String(body.summary ?? ''),
    status: 'draft',
    icon_key: (body.icon_key as string | undefined) ?? null,
  })),
  // 图标读取面（jsdom 无网络；图标选择器按空资产渲染，类型默认兜底）
  fetchCapabilityIconObjectUrl: vi.fn(async () => null),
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

  it('M10：编辑信息回填并保留已有 icon_key（保存不清除图标）', async () => {
    vi.mocked(getSkillDraft).mockResolvedValueOnce({
      capability: {
        capability_id: 'cap-skill-1',
        kind: 'skill',
        publisher: 'uwork',
        name: 'skill-creator',
        display_name: '演示技能',
        summary: '摘要',
        summary_override: null,
        status: 'draft',
        category_code: null,
        icon_key: 'icon-keep',
      },
      has_draft: true,
      base_version: null,
      files: [{path: 'SKILL.md', size: 20}],
    });
    renderEditor();

    fireEvent.click(await screen.findByLabelText('编辑信息'));
    // 编辑信息弹窗「名称」显示声明名（非随机能力 ID）
    expect(await screen.findByLabelText('名称（声明名，不可修改）')).toHaveValue('skill-creator');
    // AntD 按钮双汉字自动插空格（"保 存"）；弹层动画在重负载下 >1s，放宽等待
    fireEvent.click(await screen.findByRole('button', {name: /^保\s*存$/}, {timeout: 4000}));

    await waitFor(() => expect(updateCapabilityInfo).toHaveBeenCalledWith(
      'cap-skill-1',
      expect.objectContaining({icon_key: 'icon-keep'}),
    ));
    expect(vi.mocked(updateCapabilityInfo).mock.calls[0][1]).not.toHaveProperty('name');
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

describe('SkillEditorPage（T2：Markdown 渲染与单工作面）', () => {
  /** 切到预览并等待正文加载（文件内容异步读取）。 */
  async function openPreview() {
    await screen.findByText('frontmatter 为名称/描述事实源');
    fireEvent.click(await screen.findByRole('radio', {name: '预览'}));
  }

  it('预览支持表格、嵌套任务列表与斜体，链接仅放行安全地址', async () => {
    const source = [
      '---',
      'name: 表格演示',
      'description: 元信息卡描述',
      'tags: [工具, 演示]',
      '---',
      '',
      '# 用法',
      '',
      '| 列A | 列B |',
      '| --- | --- |',
      '| 甲 | 乙 |',
      '',
      '- [x] 已完成',
      '  - [ ] 子任务',
      '',
      '*斜体* 与 [站内](/ops/docs) 与 [外链](https://example.com/docs) 与 [危险](javascript:void-0)',
    ].join('\n');
    vi.mocked(readSkillDraftFile).mockResolvedValueOnce({path: 'SKILL.md', content: source});

    const {container} = renderEditor();
    await openPreview();

    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.getByText('列A')).toBeInTheDocument();
    expect(screen.getByText('甲')).toBeInTheDocument();
    expect(container.querySelector('.mk-md em')).toHaveTextContent('斜体');
    expect(container.querySelectorAll('.mk-md input[type="checkbox"]')).toHaveLength(2);
    expect(container.querySelector('.mk-md .contains-task-list .contains-task-list'))
      .not.toBeNull();
    expect(screen.getByText('站内').closest('a')).toHaveAttribute('href', '/ops/docs');
    expect(screen.getByText('外链').closest('a')).toHaveAttribute(
      'href', 'https://example.com/docs');
    // 非 http(s)/站内/锚点协议降级为纯文本，不产生可点击锚点
    expect(screen.getByText('危险').closest('a')).toBeNull();
    expect(container.querySelector('.mk-md a[href^="javascript"]')).toBeNull();
  });

  it('frontmatter 分离为元信息卡，正文不再混入分页线与键值段落', async () => {
    const source = [
      '---',
      'name: 演示',
      'description: 描述文本',
      'tags: [甲, 乙]',
      '---',
      '',
      '## 正文标题',
      '',
      '正文段落。',
    ].join('\n');
    vi.mocked(readSkillDraftFile).mockResolvedValueOnce({path: 'SKILL.md', content: source});

    const {container} = renderEditor();
    await openPreview();

    const meta = await screen.findByLabelText('元信息');
    expect(within(meta).getByText('名称')).toBeInTheDocument();
    expect(within(meta).getByText('演示')).toBeInTheDocument();
    expect(within(meta).getByText('描述')).toBeInTheDocument();
    expect(within(meta).getByText('描述文本')).toBeInTheDocument();
    expect(within(meta).getByText('甲')).toBeInTheDocument();
    expect(within(meta).getByText('乙')).toBeInTheDocument();
    // 正文不再出现 frontmatter 的 --- 分页线
    expect(container.querySelector('.mk-md hr')).toBeNull();
    expect(screen.getByRole('heading', {level: 2, name: '正文标题'})).toBeInTheDocument();
    expect(screen.getByText('正文段落。')).toBeInTheDocument();
  });

  it('原文 HTML 按文本展示，不执行不注入', async () => {
    const source = '# 安全\n\n<script>alert(1)</script>\n\n<b>不是粗体</b>';
    vi.mocked(readSkillDraftFile).mockResolvedValueOnce({path: 'SKILL.md', content: source});

    const {container} = renderEditor();
    await openPreview();

    const preview = await screen.findByRole('heading', {level: 1, name: '安全'});
    expect(preview).toBeInTheDocument();
    const body = container.querySelector('.mk-md') as HTMLElement;
    expect(body.textContent).toContain('<script>alert(1)</script>');
    expect(body.textContent).toContain('<b>不是粗体</b>');
    expect(container.querySelector('.mk-md script')).toBeNull();
    expect(container.querySelector('.mk-md b')).toBeNull();
  });

  it('单工作面：唯一容器、唯一返回入口与唯一状态位，文件树可折叠', async () => {
    const {container} = renderEditor();
    await screen.findByText('演示技能');

    expect(container.querySelectorAll('.mk-editor-shell')).toHaveLength(1);
    const shell = container.querySelector('.mk-editor-shell') as HTMLElement;
    expect(shell.querySelector('.mk-editor-topbar')).not.toBeNull();
    expect(shell.querySelector('.mk-editor-body')).not.toBeNull();
    expect(shell.querySelector('.mk-editor-tree')).not.toBeNull();
    expect(shell.querySelector('.mk-editor-main')).not.toBeNull();
    expect(shell.querySelector('.mk-editor-footer')).not.toBeNull();
    // 返回入口唯一（顶栏箭头），底栏不再重复
    expect(screen.getAllByLabelText('返回市场')).toHaveLength(1);
    expect(screen.queryByRole('button', {name: '返回'})).toBeNull();
    // 状态位唯一（底栏左侧）
    expect(container.querySelectorAll('.mk-editor-status')).toHaveLength(1);
    expect(screen.getAllByText('已保存；草稿保存后可发布版本')).toHaveLength(1);

    await userEvent.click(screen.getByLabelText('折叠文件树'));
    await waitFor(() => expect(screen.queryByLabelText('工作区文件')).toBeNull());
    await userEvent.click(screen.getByLabelText('展开文件树'));
    expect(await screen.findByLabelText('工作区文件')).toBeInTheDocument();
  });
});
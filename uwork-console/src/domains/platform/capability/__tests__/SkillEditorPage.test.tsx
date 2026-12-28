import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {fireEvent, render, screen, waitFor, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  createSkillDraftFile,
  deleteSkillDraftFile,
  getSkillDraft,
  readSkillDraftFile,
  readVersionContent,
  revertSkillDraft,
  saveSkillDraftFile,
  updateCapabilityInfo,
  uploadSkillDraftFile,
} from '@/api/catalog';
import SkillEditorPage from '../SkillEditorPage';

vi.mock('@/components/SimpleCodeEditor', () => ({
  default: ({value, onChange}: {value: string; onChange?: (next: string) => void}) => (
    <textarea
      aria-label="代码内容"
      value={value}
      onChange={event => onChange?.(event.target.value)}
    />
  ),
}));

const skillMdContent = '---\nname: 演示技能\n---\n';
const publishedVersionContent = {
  capability_id: 'cap-skill-1',
  version: '1.2.0',
  kind: 'skill' as const,
  entry_file: 'SKILL.md',
  content: '---\nname: 已发布技能\ndescription: 已发布说明\n---\n\n# 已发布正文\n',
  size: 80,
  truncated: false,
};
const defaultDraftData = {
  capability: {
    capability_id: 'cap-skill-1',
    kind: 'skill' as const,
    publisher: 'uwork',
    name: 'skill-creator',
    display_name: '演示技能',
    summary: '摘要',
    summary_override: null,
    status: 'draft' as const,
    category_code: null,
  },
  has_draft: true,
  base_version: null,
  files: [
    {path: 'SKILL.md', size: 20},
    {path: 'scripts/run.py', size: 3},
  ],
};
const publishedDraftData = {
  capability: {
    capability_id: 'cap-skill-1',
    kind: 'skill' as const,
    publisher: 'uwork',
    name: 'published-skill',
    display_name: '已发布技能',
    summary: '已发布说明',
    summary_override: null,
    status: 'published' as const,
    category_code: null,
    icon_key: null,
  },
  has_draft: false,
  base_version: null,
  files: [],
  published_version: '1.2.0',
  published_files: [
    {path: 'SKILL.md', size: 80},
    {path: 'scripts/run.py', size: 10},
  ],
};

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
    content: path === 'SKILL.md' ? skillMdContent : 'print(1)',
  })),
  saveSkillDraftFile: vi.fn(async (_id: string, path: string) => ({path, size: 1})),
  createSkillDraftFile: vi.fn(async (_id: string, path: string) => ({path, size: 0})),
  deleteSkillDraftFile: vi.fn(async () => ({files: []})),
  uploadSkillDraftFile: vi.fn(async (_id: string, path: string) => ({
    path,
    size: 3,
    sha256: 'a'.repeat(64),
  })),
  readVersionContent: vi.fn(async () => publishedVersionContent),
  revertSkillDraft: vi.fn(async (capabilityId: string) => ({
    capability_id: capabilityId,
    status: 'draft' as const,
    base_version: '1.2.0',
    has_draft: true,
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

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
}

function renderEditor() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const result = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ops/capability-market/skills/cap-skill-1/edit']}>
        <LocationProbe />
        <Routes>
          <Route
            path="/ops/capability-market/skills/:id/edit"
            element={<SkillEditorPage />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {client, ...result};
}

function resetCatalogMocks() {
  vi.mocked(getSkillDraft).mockReset();
  vi.mocked(getSkillDraft).mockResolvedValue(defaultDraftData);
  vi.mocked(readSkillDraftFile).mockReset();
  vi.mocked(readSkillDraftFile).mockImplementation(async (_id, path) => ({
    path,
    content: path === 'SKILL.md' ? skillMdContent : 'print(1)',
  }));
  vi.mocked(saveSkillDraftFile).mockReset();
  vi.mocked(saveSkillDraftFile).mockImplementation(async (_id, path) => ({path, size: 1}));
  vi.mocked(createSkillDraftFile).mockReset();
  vi.mocked(createSkillDraftFile).mockImplementation(async (_id, path) => ({path, size: 0}));
  vi.mocked(deleteSkillDraftFile).mockReset();
  vi.mocked(deleteSkillDraftFile).mockResolvedValue({files: []});
  vi.mocked(uploadSkillDraftFile).mockReset();
  vi.mocked(uploadSkillDraftFile).mockImplementation(async (_id, path) => ({
    path,
    size: 3,
    sha256: 'a'.repeat(64),
  }));
  vi.mocked(readVersionContent).mockReset();
  vi.mocked(readVersionContent).mockResolvedValue(publishedVersionContent);
  vi.mocked(revertSkillDraft).mockReset();
  vi.mocked(revertSkillDraft).mockImplementation(async capabilityId => ({
    capability_id: capabilityId,
    status: 'draft',
    base_version: '1.2.0',
    has_draft: true,
  }));
  vi.mocked(updateCapabilityInfo).mockClear();
}

describe('SkillEditorPage（B-3：文件管理＋动作条 D6/D7）', () => {
  beforeEach(resetCatalogMocks);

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

  it('返回市场保留技能 Tab（?tab=skills）', async () => {
    renderEditor();
    await screen.findByText('演示技能');
    await userEvent.click(screen.getByLabelText('返回市场'));
    await waitFor(() => expect(screen.getByTestId('location').textContent)
      .toBe('/ops/capability-market?tab=skills'));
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
  beforeEach(resetCatalogMocks);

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
describe('SkillEditorPage（第二轮：已发布只读视图与编辑态保护）', () => {
  beforeEach(resetCatalogMocks);

  it('已下架但有草稿时发布禁用并提示原因', async () => {
    vi.mocked(getSkillDraft).mockResolvedValueOnce({
      ...defaultDraftData,
      capability: {...defaultDraftData.capability, status: 'retired' as const},
    });
    renderEditor();

    await screen.findByText('演示技能');
    const publish = screen.getByRole('button', {name: /发\s*布/});
    expect(publish).toBeDisabled();
    expect(screen.getByText('已下架，不可发布')).toBeInTheDocument();
    await userEvent.hover(publish);
    expect(await screen.findByText('该技能已下架，不能发布草稿')).toBeInTheDocument();
  });

  it('published 无草稿展示最新已发布版本只读文件树与预览，保存/发布禁用并提示原因', async () => {
    vi.mocked(getSkillDraft).mockResolvedValueOnce(publishedDraftData);
    renderEditor();

    // 无手动「生成草稿基线」横幅；顶栏「编辑」按钮自动生成基线
    expect(screen.queryByText(/编辑前须从最新已发布版本生成草稿基线/)).toBeNull();
    expect(await screen.findByRole('button', {name: '编辑'})).toBeInTheDocument();
    expect(await screen.findByLabelText('已发布版本文件')).toBeInTheDocument();
    expect(await screen.findByText('run.py')).toBeInTheDocument();
    expect(await screen.findByRole('heading', {name: '已发布正文'})).toBeInTheDocument();
    expect(readVersionContent).toHaveBeenCalledWith('cap-skill-1', '1.2.0');
    expect(screen.getByRole('button', {name: /保存草稿/})).toBeDisabled();
    expect(screen.getByRole('button', {name: /发布/})).toBeDisabled();
    expect(screen.getByText(/点击「编辑」自动生成草稿基线后可编辑并发布/)).toBeInTheDocument();
  });

  it('published 版本内容读取失败展示错误态并可重试', async () => {
    vi.mocked(getSkillDraft).mockResolvedValueOnce(publishedDraftData);
    vi.mocked(readVersionContent).mockRejectedValueOnce(new Error('network'));
    renderEditor();

    expect(await screen.findByText('已发布版本内容读取失败，请稍后重试')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: /重\s*试/})).toBeInTheDocument();
  });

  it('点击「编辑」自动生成草稿基线并切换为可编辑工作区', async () => {
    vi.mocked(getSkillDraft).mockResolvedValueOnce(publishedDraftData);
    renderEditor();

    await userEvent.click(await screen.findByRole('button', {name: '编辑'}));

    await waitFor(() => expect(revertSkillDraft).toHaveBeenCalledWith('cap-skill-1'));
    expect(await screen.findByLabelText('工作区文件')).toBeInTheDocument();
    expect(await screen.findByText('frontmatter 为名称/描述事实源')).toBeInTheDocument();
  });

  it('保存成功后更新文件查询缓存，切走再切回不显示旧内容', async () => {
    const {client} = renderEditor();
    const textarea = await screen.findByLabelText('代码内容');
    await waitFor(() => expect(textarea).toHaveValue(skillMdContent));

    fireEvent.change(textarea, {target: {value: '---\nname: 新技能\n---\n'}});
    fireEvent.click(screen.getByRole('button', {name: /保存草稿/}));

    await waitFor(() => expect(saveSkillDraftFile).toHaveBeenCalledWith(
      'cap-skill-1', 'SKILL.md', '---\nname: 新技能\n---\n'));
    await waitFor(() => expect(
      client.getQueryData(['skill-draft-file', 'cap-skill-1', 'SKILL.md']),
    ).toEqual({path: 'SKILL.md', content: '---\nname: 新技能\n---\n'}));
  });

  it('文件加载期间禁用保存草稿', async () => {
    vi.mocked(readSkillDraftFile).mockImplementation((_id, path) => {
      if (path === 'scripts/run.py') {
        return new Promise(() => {});
      }
      return Promise.resolve({path, content: skillMdContent});
    });
    const {client} = renderEditor();
    const textarea = await screen.findByLabelText('代码内容');
    await waitFor(() => expect(textarea).toHaveValue(skillMdContent));
    fireEvent.change(textarea, {target: {value: 'changed'}});

    await userEvent.click(screen.getByText('run.py'));
    fireEvent.click(await screen.findByRole('button', {name: '丢弃并切换'}));

    await waitFor(() => expect(
      client.getQueryState(['skill-draft-file', 'cap-skill-1', 'scripts/run.py'])?.fetchStatus,
    ).toBe('fetching'));
    expect(screen.getByRole('button', {name: /保存草稿/})).toBeDisabled();
  });

  it('新建文件后存在未保存修改时先经脏确认再切换', async () => {
    renderEditor();
    const textarea = await screen.findByLabelText('代码内容');
    await waitFor(() => expect(textarea).toHaveValue(skillMdContent));
    fireEvent.change(textarea, {target: {value: 'dirty'}});

    await userEvent.click(screen.getByLabelText('新建文件'));
    await userEvent.type(screen.getByLabelText('路径'), 'references/notes.md');
    await userEvent.click(screen.getByRole('button', {name: '创建文件'}));

    await waitFor(() => expect(createSkillDraftFile).toHaveBeenCalledWith(
      'cap-skill-1', 'references/notes.md', ''));
    expect((await screen.findAllByText('存在未保存的修改')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', {name: /取\s*消/}));
    expect(screen.getByLabelText('代码内容')).toHaveValue('dirty');
  });

  it('删除当前文件存在未保存修改时先确认再删除', async () => {
    renderEditor();
    await screen.findByLabelText('代码内容');
    await userEvent.click(screen.getByText('run.py'));
    const textarea = await screen.findByLabelText('代码内容');
    await waitFor(() => expect(textarea).toHaveValue('print(1)'));
    fireEvent.change(textarea, {target: {value: 'print(2)'}});

    await userEvent.click(screen.getByLabelText('删除当前文件'));

    expect((await screen.findAllByText('存在未保存的修改')).length).toBeGreaterThan(0);
    expect(deleteSkillDraftFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: '丢弃并删除'}));
    await waitFor(() => expect(deleteSkillDraftFile)
      .toHaveBeenCalledWith('cap-skill-1', 'scripts/run.py'));
  });

  it('上传文件存在未保存修改时经脏确认再切换', async () => {
    const {container} = renderEditor();
    const textarea = await screen.findByLabelText('代码内容');
    await waitFor(() => expect(textarea).toHaveValue(skillMdContent));
    fireEvent.change(textarea, {target: {value: 'dirty'}});

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(input, new File([new Uint8Array([1, 2, 3])], 'logo.png'));
    await waitFor(() => expect(uploadSkillDraftFile).toHaveBeenCalled());

    expect((await screen.findAllByText('存在未保存的修改')).length).toBeGreaterThan(0);
  });
});

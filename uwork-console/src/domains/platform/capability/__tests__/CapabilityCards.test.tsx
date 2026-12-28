import {render, screen} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import type {Capability} from '@/api/catalog';
import {CapabilityCard, CapabilityNewCard} from '../CapabilityCards';

const capability: Capability = {
  capability_id: 'cap-plugin',
  kind: 'plugin',
  publisher: '平台',
  name: 'archive-plugin',
  display_name: '档案整理插件',
  summary: '组合文档解析与归档技能',
  status: 'published',
  source_type: 'manual',
  versions: [{
    id: 'v1',
    capability_id: 'cap-plugin',
    version: '1.2.0',
    archive_sha256: 'a'.repeat(64),
    archive_url: 'cap-plugin/1.2.0/a.zip',
    signature: 'sig',
    status: 'published',
    published_at: '2026-11-30T00:00:00Z',
  }],
};

function renderCard(item: Capability, onOpen = vi.fn()) {
  render(<CapabilityCard capability={item} onOpen={onOpen} />);
  return onOpen;
}

describe('CapabilityCards（只开抽屉）', () => {
  it('整卡是唯一可点击入口，点击标题/描述均打开详情抽屉', async () => {
    const onOpen = renderCard(capability);

    const card = screen.getByRole('button', {name: '查看插件详情：档案整理插件'});
    expect(card.tagName).toBe('ARTICLE');
    await userEvent.click(screen.getByText('档案整理插件'));
    expect(onOpen).toHaveBeenCalledWith(capability);
    await userEvent.click(screen.getByText('组合文档解析与归档技能'));
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('键盘 Enter/Space 可打开详情抽屉', async () => {
    const onOpen = renderCard(capability);
    const card = screen.getByRole('button', {name: '查看插件详情：档案整理插件'});

    card.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard(' ');
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('卡片不再渲染编辑/发布/上传/下架/更多操作等直接操作按钮', () => {
    renderCard({
      ...capability,
      kind: 'skill',
      status: 'published',
      versions: [{
        ...capability.versions![0]!,
        version: '1.3.0',
        status: 'draft',
        published_at: null,
      }],
    });

    for (const name of [/^编\s*辑$/, /^发\s*布$/, /上传新版/, /编辑连接/, /更多操作/, /删除能力/, /下\s*架/, /从上游刷新/]) {
      expect(screen.queryByRole('button', {name})).toBeNull();
    }
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('保留图标/名称/标签/摘要/元信息展示', () => {
    const {container} = render(<CapabilityCard capability={capability} onOpen={vi.fn()} />);

    expect(container.querySelector('.mk-card .mk-card-head .mk-icon-tile')).not.toBeNull();
    const title = screen.getByText('档案整理插件');
    expect(title.classList.contains('mk-card-title')).toBe(true);
    expect(title.closest('article')).not.toBeNull();
    expect(container.querySelector('.mk-card-chips')?.children.length).toBeGreaterThanOrEqual(4);
    expect(container.querySelector('.mk-card-desc')?.className).toContain('mk-card-desc');
    expect(container.querySelector('.mk-card-foot .mk-card-meta')).not.toBeNull();
    expect(screen.getByText('v1.2.0')).toBeInTheDocument();
    expect(screen.getByText('组合文档解析与归档技能')).toBeInTheDocument();
    expect(screen.getByText('插件')).toBeInTheDocument();
    expect(screen.getByText('手动')).toBeInTheDocument();
    expect(screen.getByText('已发布')).toBeInTheDocument();
    expect(screen.getByText('平台 · 制品 aaaaaaaa · v1.2.0')).toBeInTheDocument();
  });

  it('卡片渲染 36px 图标砖：无 icon_key 时回退类型默认图标（禁文字图标，UI-15）', () => {
    renderCard(capability);

    const tile = document.querySelector('.mk-icon-tile');
    expect(tile).not.toBeNull();
    expect(tile!.querySelector('img')).toBeNull();
    expect(tile!.textContent).toBe('');
    expect(tile!.querySelector('svg[data-capability-icon]')).not.toBeNull();
  });

  it('需授权标签仅连接器渲染（读 requires_credential）', () => {
    renderCard({...capability, kind: 'connector', requires_credential: true});
    expect(screen.getByText('需授权')).toBeInTheDocument();

    renderCard({...capability, kind: 'skill', requires_credential: true});
    expect(screen.getAllByText('需授权')).toHaveLength(1);
  });

  it('新建卡使用固定类型文案', async () => {
    const onClick = vi.fn();
    render(<CapabilityNewCard kind="connector" onClick={onClick} />);

    expect(screen.getByText('导入 OpenAPI、注册 MCP 或从魔搭导入')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: /新建连接器/}));
    expect(onClick).toHaveBeenCalledOnce();
  });
});

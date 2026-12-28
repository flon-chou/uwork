import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {Capability} from '@/api/catalog';
import {deleteCapability} from '@/api/catalog';
import {CapabilityCard, CapabilityNewCard} from '../CapabilityCards';

vi.mock('@/api/catalog', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/catalog')>()),
  deleteCapability: vi.fn(async () => ({
    capability_id: 'cap-plugin',
    deleted: true,
    versions_deleted: 1,
  })),
}));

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

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}</output>;
}

function renderCard(
  item: Capability,
  handlers: {onOpen?: () => void; onUpload?: () => void; onChanged?: () => void} = {},
) {
  return render(
    <MemoryRouter initialEntries={['/ops/capability-market']}>
      <LocationProbe />
      <CapabilityCard
        capability={item}
        onOpen={handlers.onOpen ?? vi.fn()}
        onUpload={handlers.onUpload ?? vi.fn()}
        onChanged={handlers.onChanged ?? vi.fn()}
      />
    </MemoryRouter>,
  );
}

describe('CapabilityCards 删除入口（D3）', () => {
  beforeEach(() => vi.mocked(deleteCapability).mockClear());

  it('已下架卡片经「···」二次确认删除并刷新', async () => {
    const onChanged = vi.fn();
    renderCard({...capability, status: 'retired'}, {onChanged});

    await userEvent.click(screen.getByLabelText('更多操作'));
    await userEvent.click(await screen.findByText('删除能力'));
    expect(await screen.findByText(/删除后不可恢复/)).not.toBeNull();
    await userEvent.click(screen.getByText('确认删除'));

    await waitFor(() => expect(deleteCapability).toHaveBeenCalledWith('cap-plugin'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('已发布卡片删除入口禁用并说明须先下架', async () => {
    renderCard(capability);

    await userEvent.click(screen.getByLabelText('更多操作'));
    const item = await screen.findByText('删除能力');
    expect(item.closest('.ant-dropdown-menu-item')?.className)
      .toContain('ant-dropdown-menu-item-disabled');
  });
});

describe('CapabilityCards', () => {
  it('卡片渲染 36px 图标砖：无 icon_key 时回退类型默认图标（禁文字图标，UI-15）', () => {
    renderCard(capability);

    const tile = document.querySelector('.mk-icon-tile');
    expect(tile).not.toBeNull();
    // 资产读取面无资产时回退类型默认图标：不出现远程 <img>、无首字符文字
    expect(tile!.querySelector('img')).toBeNull();
    expect(tile!.textContent).toBe('');
    expect(tile!.querySelector('svg[data-capability-icon]')).not.toBeNull();
  });

  it('卡片层次＝图标砖→标题按钮→标签行→两行描述→元信息/操作', () => {
    const {container} = renderCard(capability);

    expect(container.querySelector('.mk-card .mk-card-head .mk-icon-tile')).not.toBeNull();
    const title = screen.getByText('档案整理插件');
    expect(title.tagName).toBe('BUTTON');
    expect(title.classList.contains('mk-card-title')).toBe(true);
    expect(container.querySelector('.mk-card-chips')?.children.length).toBeGreaterThanOrEqual(4);
    expect(container.querySelector('.mk-card-desc')?.className).toContain('mk-card-desc');
    expect(container.querySelector('.mk-card-foot .mk-card-meta')).not.toBeNull();
  });

  it('标题点击进入 Drawer（卡片本体不做整卡点击按钮）', async () => {
    const onOpen = vi.fn();
    renderCard(capability, {onOpen});

    await userEvent.click(screen.getByText('档案整理插件'));
    expect(onOpen).toHaveBeenCalledWith(capability);
  });

  it('卡片使用 article 语义并展示类型/来源/状态/版本/摘要', () => {
    renderCard(capability);

    expect(screen.getByText('档案整理插件').closest('article')).not.toBeNull();
    expect(screen.getByText('v1.2.0')).toBeInTheDocument();
    expect(screen.getByText('组合文档解析与归档技能')).toBeInTheDocument();
    expect(screen.getByText('插件')).toBeInTheDocument();
    expect(screen.getByText('手动')).toBeInTheDocument();
    expect(screen.getByText('已发布')).toBeInTheDocument();
  });

  it('foot 展示发布者·制品摘要（sha256 前 8 位）·版本', () => {
    renderCard(capability);

    expect(screen.getByText('平台 · 制品 aaaaaaaa · v1.2.0')).toBeInTheDocument();
  });

  it('上传新版只触发上传', async () => {
    const onOpen = vi.fn();
    const onUpload = vi.fn();
    renderCard(capability, {onOpen, onUpload});

    await userEvent.click(screen.getByRole('button', {name: '上传新版'}));
    expect(onUpload).toHaveBeenCalledWith(capability);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('需授权标签仅连接器渲染（读 requires_credential）', () => {
    renderCard({...capability, kind: 'connector', requires_credential: true});
    expect(screen.getByText('需授权')).toBeInTheDocument();

    renderCard({...capability, kind: 'skill', requires_credential: true});
    expect(screen.getAllByText('需授权')).toHaveLength(1);
  });

  it('连接器卡片 foot 提供编辑连接入口（其他类型不渲染）', () => {
    renderCard({...capability, kind: 'connector'});
    expect(screen.getByRole('button', {name: '编辑连接'})).toBeInTheDocument();

    renderCard({...capability, kind: 'skill'});
    // 两张卡同屏时仅连接器卡有「编辑连接」
    expect(screen.getAllByRole('button', {name: '编辑连接'})).toHaveLength(1);
  });

  it('技能卡片 foot 提供「编辑」入口，点击进入对应能力编辑器（T0-1）', async () => {
    renderCard({...capability, kind: 'skill'});

    await userEvent.click(screen.getByRole('button', {name: '编辑'}));
    expect(screen.getByTestId('location').textContent)
      .toBe('/ops/capability-market/skills/cap-plugin/edit');
  });

  it('连接器卡片不渲染技能「编辑」入口（T0-1）', () => {
    renderCard({...capability, kind: 'connector'});
    expect(screen.queryByRole('button', {name: '编辑'})).toBeNull();
  });

  it('已下架技能「编辑」入口禁用并说明原因（T0-1）', async () => {
    renderCard({...capability, kind: 'skill', status: 'retired'});

    const edit = screen.getByRole('button', {name: '编辑'});
    expect(edit).toBeDisabled();
    await userEvent.hover(edit);
    expect(await screen.findByText('该技能已下架，不能编辑或发布草稿')).toBeInTheDocument();
  });

  it('已下架连接器禁用编辑连接与上传新版', () => {
    renderCard({...capability, kind: 'connector', status: 'retired'});

    expect(screen.getByRole('button', {name: '编辑连接'})).toBeDisabled();
    expect(screen.getByRole('button', {name: '上传新版'})).toBeDisabled();
  });

  it('已下架能力草稿「发布」禁用并说明原因', async () => {
    renderCard({
      ...capability,
      status: 'retired',
      versions: [{
        id: 'v2',
        capability_id: 'cap-plugin',
        version: '1.3.0',
        archive_sha256: 'c'.repeat(64),
        archive_url: 'cap-plugin/1.3.0/c.zip',
        signature: 'sig',
        status: 'draft',
        published_at: null,
      }],
    });
    const publish = screen.getByRole('button', {name: /发\s*布/});
    expect(publish).toBeDisabled();
    await userEvent.hover(publish);
    expect(await screen.findByText('该插件已下架，不能发布草稿')).toBeInTheDocument();
  });

  it('新建卡使用固定类型文案', async () => {
    const onClick = vi.fn();
    render(<CapabilityNewCard kind="connector" onClick={onClick} />);

    expect(screen.getByText('导入 OpenAPI、注册 MCP 或从魔搭导入')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: /新建连接器/}));
    expect(onClick).toHaveBeenCalledOnce();
  });
});
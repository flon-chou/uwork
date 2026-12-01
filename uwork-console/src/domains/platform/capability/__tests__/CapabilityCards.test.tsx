import {render, screen} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import type {Capability} from '@/api/catalog';
import {CapabilityCard, CapabilityNewCard} from '../CapabilityCards';

const capability: Capability = {
  capability_id: 'cap-plugin',
  kind: 'plugin',
  publisher: '平台',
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

function renderCard(item: Capability, handlers: {onOpen?: () => void; onUpload?: () => void} = {}) {
  return render(
    <CapabilityCard
      capability={item}
      onOpen={handlers.onOpen ?? vi.fn()}
      onUpload={handlers.onUpload ?? vi.fn()}
      onChanged={vi.fn()}
    />,
  );
}

describe('CapabilityCards', () => {
  it('卡片渲染能力图标：无 icon_key 时按类型回退默认图标', () => {
    renderCard(capability);

    const icon = document.querySelector('.capability-icon');
    expect(icon).not.toBeNull();
    // 注册表无资产时回退类型图标（svg），不出现远程 <img>
    expect(icon!.querySelector('img')).toBeNull();
    expect(icon!.querySelector('svg')).not.toBeNull();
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

  it('foot 展示制品摘要（sha256 前 8 位）', () => {
    renderCard(capability);

    expect(screen.getByText('制品 aaaaaaaa…')).toBeInTheDocument();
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

  it('新建卡使用固定类型文案', async () => {
    const onClick = vi.fn();
    render(<CapabilityNewCard kind="connector" onClick={onClick} />);

    expect(screen.getByText('导入 OpenAPI、注册 MCP 或从魔搭导入')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: /新建连接器/}));
    expect(onClick).toHaveBeenCalledOnce();
  });
});
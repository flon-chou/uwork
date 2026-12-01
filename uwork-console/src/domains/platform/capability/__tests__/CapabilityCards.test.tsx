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

describe('CapabilityCards', () => {
  it('卡片渲染能力图标：无 icon_key 时按类型回退默认图标', () => {
    render(<CapabilityCard capability={capability} onOpen={vi.fn()} onUpload={vi.fn()} />);

    const icon = document.querySelector('.capability-icon');
    expect(icon).not.toBeNull();
    // 注册表无资产时回退类型图标（svg），不出现远程 <img>
    expect(icon!.querySelector('img')).toBeNull();
    expect(icon!.querySelector('svg')).not.toBeNull();
  });

  it('标题与详情按钮进入同一 Drawer（标题可点）', async () => {
    const onOpen = vi.fn();
    render(<CapabilityCard capability={capability} onOpen={onOpen} onUpload={vi.fn()} />);

    await userEvent.click(screen.getByText('档案整理插件'));
    expect(onOpen).toHaveBeenCalledWith(capability);
  });

  it('卡片使用 article 语义并展示真实版本与摘要', () => {
    render(<CapabilityCard capability={capability} onOpen={vi.fn()} onUpload={vi.fn()} />);

    expect(screen.getByText('档案整理插件').closest('article')).not.toBeNull();
    expect(screen.getByText('v1.2.0')).toBeInTheDocument();
    expect(screen.getByText('组合文档解析与归档技能')).toBeInTheDocument();
  });

  it('详情按钮打开对应能力', async () => {
    const onOpen = vi.fn();
    render(<CapabilityCard capability={capability} onOpen={onOpen} onUpload={vi.fn()} />);

    await userEvent.click(screen.getByRole('button', {name: '详情'}));
    expect(onOpen).toHaveBeenCalledWith(capability);
  });

  it('上传按钮只触发上传', async () => {
    const onOpen = vi.fn();
    const onUpload = vi.fn();
    render(<CapabilityCard capability={capability} onOpen={onOpen} onUpload={onUpload} />);

    await userEvent.click(screen.getByRole('button', {name: '上传新版本'}));
    expect(onUpload).toHaveBeenCalledWith(capability);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('新建卡使用固定类型文案', async () => {
    const onClick = vi.fn();
    render(<CapabilityNewCard kind="connector" onClick={onClick} />);

    await userEvent.click(screen.getByRole('button', {name: /新建连接器/}));
    expect(onClick).toHaveBeenCalledOnce();
  });
});

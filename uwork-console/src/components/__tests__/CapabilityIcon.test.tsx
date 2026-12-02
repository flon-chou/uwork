import {fireEvent, render, screen, waitFor} from '@/test/render';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import CapabilityIcon from '../CapabilityIcon';
import MarketIconTile from '../market/MarketIconTile';
import {resetCapabilityIconCache} from '../capabilityIconRegistry';

const fetchIcon = vi.fn<(iconKey: string) => Promise<string>>();

vi.mock('@/api/catalog', () => ({
  fetchCapabilityIconObjectUrl: (iconKey: string) => fetchIcon(iconKey),
}));

describe('CapabilityIcon（单源，A-3/UI-15）', () => {
  beforeEach(() => {
    fetchIcon.mockReset();
    resetCapabilityIconCache();
  });

  it.each([
    ['plugin', 'anticon-appstore'],
    ['skill', 'anticon-thunderbolt'],
    ['connector', 'anticon-api'],
  ] as const)('%s 无图标时使用对应类型默认图标（无文字）', (kind, iconClass) => {
    const {container} = render(<CapabilityIcon kind={kind} />);

    expect(container.querySelector(`.${iconClass}`)).not.toBeNull();
    expect(container.querySelector('.capability-icon')).toHaveAttribute('aria-hidden', 'true');
    expect(container.textContent).toBe('');
  });

  it('能力级 icon_key 经资产读取面加载渲染', async () => {
    fetchIcon.mockResolvedValue('blob:cap-icon');
    render(<CapabilityIcon kind="plugin" iconKey="icon-abc" />);

    await waitFor(() => expect(screen.getByAltText('')).toHaveAttribute('src', 'blob:cap-icon'));
    expect(fetchIcon).toHaveBeenCalledTimes(1);
    expect(fetchIcon).toHaveBeenCalledWith('icon-abc');
  });

  it('解析顺序：能力级 → 版本 icon_key（能力级失败回退版本）', async () => {
    fetchIcon.mockImplementation(async (key) => {
      if (key === 'version-icon') return 'blob:version';
      throw new Error('404');
    });
    render(<CapabilityIcon kind="skill" iconKey="cap-icon" versionIconKey="version-icon" />);

    await waitFor(() => expect(screen.getByAltText('')).toHaveAttribute('src', 'blob:version'));
    expect(fetchIcon).toHaveBeenNthCalledWith(1, 'cap-icon');
    expect(fetchIcon).toHaveBeenNthCalledWith(2, 'version-icon');
  });

  it('能力级/版本级缺失时尝试品牌键，品牌无资产回退类型默认', async () => {
    fetchIcon.mockRejectedValue(new Error('404'));
    const {container} = render(<CapabilityIcon kind="connector" sourceType="skillhub" />);

    await waitFor(() => expect(container.querySelector('.anticon-api')).not.toBeNull());
    expect(fetchIcon).toHaveBeenCalledWith('skillhub');
    expect(container.querySelector('img')).toBeNull();
  });

  it('品牌图片加载失败后回退到类型默认图标', async () => {
    fetchIcon.mockResolvedValue('blob:brand');
    const {container} = render(<CapabilityIcon kind="connector" iconKey="brand" />);
    await waitFor(() => expect(screen.getByAltText('')).toHaveAttribute('src', 'blob:brand'));

    fireEvent.error(screen.getByAltText(''));
    expect(container.querySelector('.anticon-api')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('同键复用缓存，不重复请求', async () => {
    fetchIcon.mockResolvedValue('blob:shared');
    const {container, rerender} = render(<CapabilityIcon kind="plugin" iconKey="icon-same" />);
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull());
    rerender(<CapabilityIcon kind="plugin" iconKey="icon-same" />);
    await waitFor(() => expect(container.querySelector('img')).not.toBeNull());

    expect(fetchIcon).toHaveBeenCalledTimes(1);
  });

  it('默认尺寸为 40px，支持显式尺寸', () => {
    const {container, rerender} = render(<CapabilityIcon kind="plugin" />);
    const icon = container.querySelector('.capability-icon') as HTMLElement;
    expect(icon.style.width).toBe('40px');
    expect(icon.style.height).toBe('40px');
    rerender(<CapabilityIcon kind="plugin" size={32} />);
    const resized = container.querySelector('.capability-icon') as HTMLElement;
    expect(resized.style.width).toBe('32px');
    expect(resized.style.height).toBe('32px');
  });

  it('MarketIconTile 为 CapabilityIcon 过渡别名：无资产时渲染类型图标而非文字', () => {
    fetchIcon.mockRejectedValue(new Error('404'));
    const {container} = render(<MarketIconTile iconKey={null} name="演示技能" />);

    expect(container.querySelector('.anticon-appstore')).not.toBeNull();
    expect(container.textContent).toBe('');
  });
});

import {fireEvent, render, screen} from '@/test/render';
import {describe, expect, it, vi} from 'vitest';
import CapabilityIcon from '../CapabilityIcon';

vi.mock('../capabilityIconRegistry', () => ({
  capabilityIconRegistry: {brand: '/capability-icons/brand.svg'},
}));

describe('CapabilityIcon', () => {
  it.each([
    ['plugin', 'anticon-appstore'],
    ['skill', 'anticon-thunderbolt'],
    ['connector', 'anticon-api'],
  ] as const)('%s 使用对应类型默认图标', (kind, iconClass) => {
    const {container} = render(<CapabilityIcon kind={kind} />);

    expect(container.querySelector(`.${iconClass}`)).not.toBeNull();
    expect(container.querySelector('.capability-icon')).toHaveAttribute('aria-hidden', 'true');
  });

  it('已登记的 iconKey 渲染本地品牌图片', () => {
    render(<CapabilityIcon kind="plugin" iconKey="brand" />);

    expect(screen.getByAltText('')).toHaveAttribute('src', '/capability-icons/brand.svg');
  });

  it('品牌图片加载失败后回退到类型默认图标', () => {
    const {container} = render(<CapabilityIcon kind="connector" iconKey="brand" />);
    fireEvent.error(screen.getByAltText(''));

    expect(container.querySelector('.anticon-api')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('未登记的 iconKey 回退到类型默认图标', () => {
    const {container} = render(<CapabilityIcon kind="skill" iconKey="not-registered" />);

    expect(container.querySelector('.anticon-thunderbolt')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('默认尺寸为 40px，支持显式尺寸', () => {
    const {container, rerender} = render(<CapabilityIcon kind="plugin" />);
    const icon = container.querySelector('.capability-icon') as HTMLElement;

    expect(icon.style.width).toBe('40px');
    expect(icon.style.height).toBe('40px');
    rerender(<CapabilityIcon kind="plugin" size={32} />);
    const resizedIcon = container.querySelector('.capability-icon') as HTMLElement;
    expect(resizedIcon.style.width).toBe('32px');
    expect(resizedIcon.style.height).toBe('32px');
  });

  it('装饰图标不进入无障碍树', () => {
    render(<CapabilityIcon kind="connector" />);

    expect(screen.queryByRole('img')).toBeNull();
  });
});

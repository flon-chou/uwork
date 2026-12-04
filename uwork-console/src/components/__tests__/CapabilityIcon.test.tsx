import {fireEvent, render, screen, waitFor} from '@/test/render';
import {existsSync} from 'node:fs';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import ThemeProvider from '@/theme/ThemeProvider';
import CapabilityIcon from '../CapabilityIcon';
import {resetCapabilityIconCache} from '../capabilityIconRegistry';

const fetchIcon = vi.fn<(iconKey: string) => Promise<string | null>>();

vi.mock('@/api/catalog', () => ({
  fetchCapabilityIconObjectUrl: (iconKey: string) => fetchIcon(iconKey),
}));

describe('CapabilityIcon（单源，A-3/UI-15）', () => {
  beforeEach(() => {
    fetchIcon.mockReset();
    fetchIcon.mockResolvedValue(null);
    resetCapabilityIconCache();
  });

  it.each([
    ['plugin', 'plugin'],
    ['skill', 'skill'],
    ['connector', 'mcp'],
  ] as const)('%s 无图标时使用对应类型默认 SVG（无文字）', (kind, iconType) => {
    const {container} = render(<CapabilityIcon kind={kind} />);

    expect(container.querySelector(`svg[data-capability-icon="${iconType}"]`)).not.toBeNull();
    expect(container.querySelector('.capability-icon')).toHaveAttribute('aria-hidden', 'true');
    // 默认 SVG 才用软底砖（两态口径 2026-12-04 F2）
    expect(container.querySelector('.capability-icon')).toHaveClass('capability-icon--default');
    expect(container.textContent).toBe('');
  });

  it('连接器按 source_type 区分 MCP / OpenAPI 默认图标（2026-12-04 D3）', () => {
    const {container, rerender} = render(<CapabilityIcon kind="connector" />);
    expect(container.querySelector('svg[data-capability-icon="mcp"]')).not.toBeNull();

    rerender(<CapabilityIcon kind="connector" sourceType="modelscope" />);
    expect(container.querySelector('svg[data-capability-icon="mcp"]')).not.toBeNull();

    rerender(<CapabilityIcon kind="connector" sourceType="openapi" />);
    expect(container.querySelector('svg[data-capability-icon="openapi"]')).not.toBeNull();
    expect(container.querySelector('svg[data-capability-icon="mcp"]')).toBeNull();
  });

  it('能力级 icon_key 经资产读取面加载渲染（资产态无软底砖）', async () => {
    fetchIcon.mockResolvedValue('blob:cap-icon');
    const {container} = render(<CapabilityIcon kind="plugin" iconKey="icon-abc" />);

    await waitFor(() => expect(screen.getByAltText('')).toHaveAttribute('src', 'blob:cap-icon'));
    expect(fetchIcon).toHaveBeenCalledTimes(1);
    expect(fetchIcon).toHaveBeenCalledWith('icon-abc');
    // 资产图标直渲：无背景框/内边距标记（2026-12-04 F2）
    expect(container.querySelector('.capability-icon')).toHaveClass('capability-icon--asset');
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

    await waitFor(() =>
      expect(container.querySelector('svg[data-capability-icon="mcp"]')).not.toBeNull());
    expect(fetchIcon).toHaveBeenCalledWith('skillhub');
    expect(container.querySelector('img')).toBeNull();
  });

  it('品牌图片加载失败后回退到类型默认图标', async () => {
    fetchIcon.mockResolvedValue('blob:brand');
    const {container} = render(<CapabilityIcon kind="connector" iconKey="brand" />);
    await waitFor(() => expect(screen.getByAltText('')).toHaveAttribute('src', 'blob:brand'));

    fireEvent.error(screen.getByAltText(''));
    expect(container.querySelector('svg[data-capability-icon="mcp"]')).not.toBeNull();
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

  it('O-2：暗色默认图标砖前景取浅色 colorText（非 colorPrimary）', () => {
    globalThis.localStorage?.setItem('console_theme_mode', 'dark');
    try {
      const {container} = render(
        <ThemeProvider>
          <CapabilityIcon kind="plugin" />
        </ThemeProvider>,
      );
      const tile = container.querySelector('.capability-icon') as HTMLElement;
      // 暗色 colorText = #E6E9EF（与 Tab/客户端同档浅色前景）
      expect(tile.style.color).toBe('rgb(230, 233, 239)');
    } finally {
      globalThis.localStorage?.removeItem('console_theme_mode');
    }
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

  it('MarketIconTile 已删除：图标砖收敛为 CapabilityIcon 单源（无平行兜底）', () => {
    // UI-15 检索断言：旧图标砖文件不存在（消费方一律经 CapabilityIcon）
    const legacy = new URL('../market/MarketIconTile.tsx', import.meta.url);
    expect(existsSync(legacy)).toBe(false);
  });
});

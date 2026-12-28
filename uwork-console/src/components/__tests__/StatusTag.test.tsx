// M4：StatusTag 携带 data-mk-theme 作用域标记；暗色 --mk-* 变量由 AntD cssVar 自动切换。

import {render, screen} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {ReactElement} from 'react';

const theme = vi.hoisted(() => ({resolved: 'light' as 'light' | 'dark'}));

vi.mock('@/theme/ThemeProvider', () => ({
  useThemeMode: () => ({mode: 'system', resolved: theme.resolved, setMode: () => {}}),
}));

import StatusTag from '../StatusTag';

function renderTag(element: ReactElement) {
  return render(element);
}

describe('StatusTag 主题作用域（M4）', () => {
  beforeEach(() => {
    theme.resolved = 'light';
  });

  it('暗色主题下标签保留 data-mk-theme=dark 标记', () => {
    theme.resolved = 'dark';
    renderTag(<StatusTag status="published" />);
    const tag = screen.getByText('已发布').closest('.ant-tag') as HTMLElement;
    expect(tag).not.toBeNull();
    expect(tag.getAttribute('data-mk-theme')).toBe('dark');
    expect(tag.className).toContain('mk-chip--success');
  });

  it('浅色主题下标签保留 data-mk-theme=light 标记；状态语义与 tone 覆盖保持', () => {
    renderTag(<>
      <StatusTag status="published" />
      <StatusTag status="pending" tone="neutral" label="自定义" />
    </>);
    const published = screen.getByText('已发布').closest('.ant-tag') as HTMLElement;
    expect(published.getAttribute('data-mk-theme')).toBe('light');
    const overridden = screen.getByText('自定义').closest('.ant-tag') as HTMLElement;
    expect(overridden.className).toContain('mk-chip--neutral');
    expect(overridden.getAttribute('data-mk-theme')).toBe('light');
  });
});
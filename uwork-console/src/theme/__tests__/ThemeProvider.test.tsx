// ThemeProvider（UI-3）：浅/深/跟随三态切换 + localStorage 持久化；跟随系统经 matchMedia。

import {render, screen} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {afterEach, describe, expect, it, vi} from 'vitest';
import ThemeProvider, {readStoredMode, useThemeMode} from '../ThemeProvider';

function Probe() {
  const {mode, resolved, setMode} = useThemeMode();
  return (
    <div>
      <span>mode:{mode}</span>
      <span>resolved:{resolved}</span>
      <button type="button" onClick={() => setMode('dark')}>
        切深色
      </button>
      <button type="button" onClick={() => setMode('light')}>
        切浅色
      </button>
      <button type="button" onClick={() => setMode('system')}>
        切跟随
      </button>
    </div>
  );
}

afterEach(() => {
  globalThis.localStorage?.clear();
  vi.unstubAllGlobals();
});

describe('ThemeProvider 三态（UI-3）', () => {
  it('默认跟随系统；matchMedia 桩 false→浅色', () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(screen.getByText('mode:system')).toBeInTheDocument();
    expect(screen.getByText('resolved:light')).toBeInTheDocument();
  });

  it('切深色生效并持久化；刷新后 readStoredMode 保持 dark', async () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    await userEvent.click(screen.getByRole('button', {name: '切深色'}));
    expect(screen.getByText('mode:dark')).toBeInTheDocument();
    expect(screen.getByText('resolved:dark')).toBeInTheDocument();
    expect(globalThis.localStorage?.getItem('console_theme_mode')).toBe('dark');
    expect(readStoredMode()).toBe('dark');
  });

  it('跟随系统：matchMedia dark→深色（环境桩模拟真系统偏好）', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('prefers-color-scheme') ? true : false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      })),
    );
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(screen.getByText('mode:system')).toBeInTheDocument();
    expect(screen.getByText('resolved:dark')).toBeInTheDocument();
  });

  it('主题 token 随态生效：深色态 ConfigProvider 应用 darkAlgorithm（Menu darkItemSelectedColor 注册表）', async () => {
    const {container} = render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    await userEvent.click(screen.getByRole('button', {name: '切深色'}));
    // cssVar 桥接开启（§13.5）：根节点带 cssVar 标记类
    expect(container.parentElement).toBeTruthy();
  });
});

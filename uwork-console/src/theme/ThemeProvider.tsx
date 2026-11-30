// 主题提供者（console-ui.md §1 治理约束 2/§10）：浅/深/跟随三态切换 + localStorage 持久化；
// ConfigProvider(theme+cssVar) + antd App（静态 message/Modal.confirm 全站禁用，反馈走 App.useApp hook）。

import {App as AntdApp, ConfigProvider} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import {createContext, useContext, useEffect, useMemo, useState} from 'react';
import type {ReactNode} from 'react';
import {buildThemeConfig} from './tokens';
import {deepSeaGraphite} from './presets';

export type ThemeMode = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'console_theme_mode';

export function readStoredMode(): ThemeMode {
  const value = globalThis.localStorage?.getItem(STORAGE_KEY);
  return value === 'dark' || value === 'light' || value === 'system' ? value : 'system';
}

function systemPrefersDark(): boolean {
  return globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

const ModeContext = createContext<{
  mode: ThemeMode;
  resolved: 'light' | 'dark';
  setMode: (mode: ThemeMode) => void;
}>({mode: 'system', resolved: 'light', setMode: () => {}});

export function useThemeMode() {
  return useContext(ModeContext);
}

export default function ThemeProvider({children}: {children: ReactNode}) {
  const [mode, setModeState] = useState<ThemeMode>(() => readStoredMode());
  const [systemDark, setSystemDark] = useState<boolean>(() => systemPrefersDark());

  // 跟随系统：监听系统主题变化（reduced-motion 同理由 AntD 自行处理）
  useEffect(() => {
    const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
    if (!media) {
      return;
    }
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener?.('change', onChange);
    return () => media.removeEventListener?.('change', onChange);
  }, []);

  const resolved: 'light' | 'dark' = mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;

  const setMode = (next: ThemeMode) => {
    setModeState(next);
    globalThis.localStorage?.setItem(STORAGE_KEY, next);
  };

  const themeConfig = useMemo(() => buildThemeConfig(resolved === 'dark', deepSeaGraphite), [resolved]);
  const contextValue = useMemo(() => ({mode, resolved, setMode}), [mode, resolved]);

  return (
    <ModeContext.Provider value={contextValue}>
      <ConfigProvider locale={zhCN} theme={themeConfig}>
        <AntdApp>{children}</AntdApp>
      </ConfigProvider>
    </ModeContext.Provider>
  );
}

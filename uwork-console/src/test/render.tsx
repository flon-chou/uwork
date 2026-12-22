// 测试渲染助手：为页面组件提供 antd App 上下文（UI-13 反馈走 App.useApp hook，
// 组件外无 App 上下文时 message 方法抛错——与生产 main.tsx ThemeProvider(App) 同构）。

import {App as AntdApp} from 'antd';
import {render as rtlRender} from '@testing-library/react';
import type {RenderOptions, RenderResult} from '@testing-library/react';
import type {ReactElement} from 'react';

export function render(ui: ReactElement, options?: RenderOptions): RenderResult {
  // 测试内关闭 message 自动消失：默认 3 秒真实计时器在并行负载下会在断言前销毁提示（清理由 setup afterEach 负责）
  return rtlRender(<AntdApp message={{duration: 0}}>{ui}</AntdApp>, options);
}

export * from '@testing-library/react';

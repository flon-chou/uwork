import { XProvider } from "@ant-design/x";
// X 的 zhCN 只含 X 组件字段；XProvider 会同时把它传给 antd，需与 antd 文案合并，避免分页等回退英文。
import zhCN from "@ant-design/x/es/locale/zh_CN";
import antdZhCN from "antd/locale/zh_CN";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import AppRouter from "./AppRouter";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { installRendererErrorReporting } from "./diagnostics";
// US-CLI-70 主题库：外观解析（token 单源；即时生效持久化，无需重启）
import { useAppearanceFontSize, useResolvedAppearance } from "./appearanceStore";
import { themeForAppearance } from "./theme";
import { applyRootAppearance, applyRootFontSize } from "./theme/rootSync";
import { installQueryLifecycle } from "./queries/core";
import "./index.css";
import "./theme/tokens.css";
import "./theme/recipes.css";
import "./components/ui/ui.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});
installQueryLifecycle(queryClient);

/** 主题门面：根唯一 XProvider（Task 13 收敛）；算法与 token 全部由 theme.ts 单源驱动。
    根属性同步收口在 theme/rootSync.ts（brightness/theme/color-scheme＋壁纸态标记，
    切回默认主题移除壁纸变量）；主题切换零布局位移。 */
export function RootProviders({ children }: { children: ReactNode }) {
  const resolved = useResolvedAppearance();
  const fontSize = useAppearanceFontSize();
  useEffect(() => {
    applyRootAppearance(resolved);
  }, [resolved]);
  useEffect(() => {
    applyRootFontSize(fontSize);
  }, [fontSize]);
  return (
    // 所有弹窗默认居中（声明式 Modal 与 App.useApp().modal 共用根级配置）
    <XProvider
      locale={{ ...antdZhCN, ...zhCN }}
      theme={themeForAppearance(resolved)}
      modal={{ centered: true }}
    >
      {/* 根级 antd App 容器：设置页等未局部包裹处经 App.useApp() 取主题化 message/modal */}
      <AntdApp component={false}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </AntdApp>
    </XProvider>
  );
}

function ThemedApp() {
  return (
    <RootProviders>
      <AppRouter>
        <AppErrorBoundary><App /></AppErrorBoundary>
      </AppRouter>
    </RootProviders>
  );
}

const rootElement = document.getElementById("root");
if (rootElement !== null) createRoot(rootElement).render(<ThemedApp />);

installRendererErrorReporting();

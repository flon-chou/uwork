import { XProvider } from "@ant-design/x";
// X 的 zhCN 文案（不能用 antd zhCN 代替；XProvider 内部同时下发 antd locale/theme）。
import zhCN from "@ant-design/x/es/locale/zh_CN";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import AppRouter from "./AppRouter";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
// T-d07：外观三选一（token 单源；即时生效持久化，无需重启）
import { useEffectiveAppearance } from "./appearanceStore";
import { themeForAppearance } from "./theme";
import { installQueryLifecycle } from "./queries/core";
import "./index.css";
import "./theme/tokens.css";
import "./theme/recipes.css";
import "./components/ui/ui.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});
installQueryLifecycle(queryClient);

/** 主题门面：根唯一 XProvider（Task 13 收敛）；算法与 token 全部由 theme.ts 单源驱动；CSS 轴同步挂 data 属性。 */
function ThemedApp() {
  const appearance = useEffectiveAppearance();
  useEffect(() => {
    document.documentElement.dataset.uwBrightness = appearance;
    document.documentElement.style.colorScheme = appearance;
  }, [appearance]);
  return (
    <XProvider locale={zhCN} theme={themeForAppearance(appearance)}>
      <QueryClientProvider client={queryClient}>
        <AppRouter>
          <AppErrorBoundary><App /></AppErrorBoundary>
        </AppRouter>
      </QueryClientProvider>
    </XProvider>
  );
}

createRoot(document.getElementById("root")!).render(<ThemedApp />);
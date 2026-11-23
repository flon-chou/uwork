import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
// T-d07：外观三选一（token 单源；即时生效持久化，无需重启）
import { useEffectiveAppearance } from "./appearanceStore";
import { useThemeId } from "./themeStore";
import { themeForAppearance } from "./theme";
import "./index.css";
import "./theme/tokens.css";
import "./theme/skins/dai.css";
import "./theme/recipes.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

/** 主题门面：ConfigProvider 算法与 token 全部由 theme.ts 单源驱动；CSS 轴同步挂 data 属性。 */
function ThemedApp() {
  const appearance = useEffectiveAppearance();
  const skinId = useThemeId();
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.uwBrightness = appearance;
    root.dataset.uwTheme = skinId;
  }, [appearance, skinId]);
  return (
    <ConfigProvider locale={zhCN} theme={themeForAppearance(appearance, skinId)}>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </ConfigProvider>
  );
}

createRoot(document.getElementById("root")!).render(<ThemedApp />);
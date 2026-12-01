import { XProvider } from "@ant-design/x";
// X 的 zhCN 文案（不能用 antd zhCN 代替；XProvider 内部同时下发 antd locale/theme）。
import zhCN from "@ant-design/x/es/locale/zh_CN";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import AppRouter from "./AppRouter";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
// US-CLI-70 主题库：外观解析（token 单源；即时生效持久化，无需重启）
import { useResolvedAppearance } from "./appearanceStore";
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

/** 主题门面：根唯一 XProvider（Task 13 收敛）；算法与 token 全部由 theme.ts 单源驱动。
    根属性同步：data-uw-brightness / data-uw-theme / color-scheme ＋壁纸态
    --uw-theme-wallpaper 与 data-uw-wallpaper 标记（切回默认主题一并移除，空态遮罩随标记
    门控——默认主题零壁纸痕迹）；主题切换零布局位移。 */
function ThemedApp() {
  const resolved = useResolvedAppearance();
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.uwBrightness = resolved.brightness;
    root.dataset.uwTheme = resolved.themeId;
    root.style.colorScheme = resolved.brightness;
    if (resolved.wallpaper === null) {
      root.style.removeProperty("--uw-theme-wallpaper");
      delete root.dataset.uwWallpaper;
    } else {
      root.style.setProperty("--uw-theme-wallpaper", `url("${resolved.wallpaper}")`);
      root.dataset.uwWallpaper = "on";
    }
  }, [resolved]);
  return (
    <XProvider locale={zhCN} theme={themeForAppearance(resolved)}>
      <QueryClientProvider client={queryClient}>
        <AppRouter>
          <AppErrorBoundary><App /></AppErrorBoundary>
        </AppRouter>
      </QueryClientProvider>
    </XProvider>
  );
}

createRoot(document.getElementById("root")!).render(<ThemedApp />);

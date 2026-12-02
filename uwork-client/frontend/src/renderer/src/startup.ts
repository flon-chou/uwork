/** 启动层生命周期：初始化完成后淡出并移除，不参与任何业务启动逻辑。 */
export const STARTUP_MIN_VISIBLE_MS = 400;
export const STARTUP_FADE_MS = 160;

/**
 * 关闭文档内联启动层。
 * 最短展示时间从首个渲染帧起算（HTML 先落解析时间兜底），避免快速启动时一闪而过；
 * 重复调用与启动层缺失均为无操作，调用方无需额外保存状态。
 */
export function dismissStartupScreen(): void {
  if (typeof document === "undefined") return;
  const screen = document.getElementById("startup");
  if (screen === null || screen.dataset.startupState !== undefined) return;

  screen.dataset.startupState = "waiting";
  const startedAt = Number(document.documentElement.dataset.startupStartedAt);
  const elapsedMs = Number.isFinite(startedAt) ? Math.max(0, performance.now() - startedAt) : 0;
  const remainingMs = Math.max(0, STARTUP_MIN_VISIBLE_MS - elapsedMs);

  window.setTimeout(() => {
    screen.dataset.startupState = "leaving";
    screen.setAttribute("aria-hidden", "true");
    window.setTimeout(() => screen.remove(), STARTUP_FADE_MS);
  }, remainingMs);
}

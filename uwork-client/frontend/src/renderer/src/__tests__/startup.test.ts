import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dismissStartupScreen,
  STARTUP_FADE_MS,
  STARTUP_MIN_VISIBLE_MS,
} from "../startup";

const indexHtml = readFileSync(path.resolve(__dirname, "../../index.html"), "utf8");
const themeTokens = readFileSync(path.resolve(__dirname, "../theme/tokens.css"), "utf8");

function mountStartup(startedAt = performance.now()): HTMLElement {
  document.documentElement.dataset.startupStartedAt = String(startedAt);
  document.body.innerHTML = '<div id="startup" role="status"><div>UWork</div></div>';
  return document.getElementById("startup") as HTMLElement;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  document.body.replaceChildren();
  delete document.documentElement.dataset.startupStartedAt;
});

describe("客户端启动层", () => {
  it("启动层内联在入口文档且先于应用根节点，覆盖 bundle 到达前的空白期", () => {
    expect(indexHtml).toContain('id="startup"');
    expect(indexHtml).toContain("startupStartedAt");
    expect(indexHtml).toContain("requestAnimationFrame");
    expect(indexHtml.indexOf('id="startup"')).toBeLessThan(indexHtml.indexOf('id="root"'));
    expect(indexHtml).toContain("正在准备你的工作台");
    expect(indexHtml).not.toContain("正在加载应用与恢复登录状态");
  });

  it("加载页有明确进度反馈，并覆盖窄屏、矮窗与减少动态效果", () => {
    expect(indexHtml).toContain('role="progressbar"');
    expect(indexHtml).toContain("@media (max-width: 520px)");
    expect(indexHtml).toContain("@media (max-height: 560px)");
    expect(indexHtml).toContain("@media (prefers-reduced-motion: reduce)");
    expect(indexHtml).toContain("startup-progress");
  });

  it("进度动画采用单一恒速合成层，避免分段缓动和额外扫光层", () => {
    expect(indexHtml).toContain("translate3d(-110%, 0, 0)");
    expect(indexHtml).toContain("translate3d(310%, 0, 0)");
    expect(indexHtml).toContain("animation: startup-progress 1.35s linear infinite");
    expect(indexHtml).toContain("will-change: transform");
    expect(indexHtml).toContain("startup-enter 400ms cubic-bezier(0.16, 1, 0.3, 1) backwards");
    expect(indexHtml).not.toContain("startup-sheen");
    expect(indexHtml).not.toContain("55% { transform");
  });

  it("启动背景接收壁纸主题种子，并与主题令牌保持同色", () => {
    expect(indexHtml).toContain('q.get("uwTheme")');
    for (const theme of ["forest-mist", "sea-sunset", "mountain-breeze", "night-galaxy"]) {
      expect(indexHtml).toContain(`:root[data-uw-theme="${theme}"]`);
      const block = themeTokens.match(
        new RegExp(`\\[data-uw-theme="${theme}"\\]\\s*\\{([\\s\\S]*?)\\}`),
      )?.[1];
      const accent = block?.match(/--uw-action-primary:\s*(#[0-9a-f]+)/i)?.[1];
      expect(accent).toBeDefined();
      expect(indexHtml).toContain(`--startup-accent: ${accent?.toUpperCase()}`);
    }
    expect(indexHtml).toContain("--startup-bg: #F2E8E3");
    expect(indexHtml).toContain("--startup-bg: #171B26");
  });

  it("启动层默认亮暗主色与主题令牌同色", () => {
    for (const brightness of ["light", "dark"] as const) {
      const block = themeTokens.match(
        new RegExp(`\\[data-uw-brightness="${brightness}"\\]\\s*\\{([\\s\\S]*?)\\}`),
      )?.[1];
      const accent = block?.match(/--uw-action-primary:\s*(#[0-9a-f]+)/i)?.[1];
      expect(accent).toBeDefined();
      expect(indexHtml).toContain(`--startup-accent: ${accent?.toUpperCase()}`);
    }
  });

  it("快速初始化时等待最短展示时间，再淡出并移除，避免闪烁", () => {
    const screen = mountStartup();

    dismissStartupScreen();
    expect(screen).toBeInTheDocument();
    expect(screen).toHaveAttribute("data-startup-state", "waiting");

    vi.advanceTimersByTime(STARTUP_MIN_VISIBLE_MS - 1);
    expect(screen).toHaveAttribute("data-startup-state", "waiting");

    vi.advanceTimersByTime(1);
    expect(screen).toHaveAttribute("data-startup-state", "leaving");
    expect(screen).toHaveAttribute("aria-hidden", "true");

    vi.advanceTimersByTime(STARTUP_FADE_MS - 1);
    expect(screen).toBeInTheDocument();
    vi.advanceTimersByTime(1);
    expect(screen).not.toBeInTheDocument();
  });

  it("初始化已超过最短展示时间时不再额外等待", () => {
    const screen = mountStartup(performance.now() - STARTUP_MIN_VISIBLE_MS - 100);

    dismissStartupScreen();
    vi.advanceTimersByTime(0);

    expect(screen).toHaveAttribute("data-startup-state", "leaving");
    vi.advanceTimersByTime(STARTUP_FADE_MS);
    expect(screen).not.toBeInTheDocument();
  });

  it("重复关闭调用不会重播动画或重复计时", () => {
    const screen = mountStartup();

    dismissStartupScreen();
    dismissStartupScreen();
    vi.advanceTimersByTime(STARTUP_MIN_VISIBLE_MS);
    dismissStartupScreen();

    expect(screen).toHaveAttribute("data-startup-state", "leaving");
    vi.advanceTimersByTime(STARTUP_FADE_MS);
    expect(screen).not.toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("启动层缺失时安全返回，不影响应用初始化", () => {
    document.body.replaceChildren();
    expect(() => dismissStartupScreen()).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });
});

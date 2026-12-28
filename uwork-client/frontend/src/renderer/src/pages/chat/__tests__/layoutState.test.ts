import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  chatBodyClassOf,
  chatLayoutClassOf,
  chatLayoutStateOf,
  horizontalOverflowOf,
} from "../layoutState";

describe("布局状态枚举（阶段 6）", () => {
  it.each([
    [null, 0, "empty"],
    [null, 1, "session"],
    [null, 3, "session"],
    ["s-1", 0, "session"],
    ["s-1", 2, "session"],
  ])("sessionId=%s messages=%s → %s", (sessionId, count, expected) => {
    expect(chatLayoutStateOf(sessionId, count)).toBe(expected);
  });

  it("草稿有消息按会话态选择 class，不落空态/草稿定宽布局", () => {
    const state = chatLayoutStateOf(null, 2);
    expect(chatLayoutClassOf(state)).toContain("uw-chat-layout-session");
    expect(chatLayoutClassOf(state)).not.toContain("uw-chat-empty-page");
    expect(chatBodyClassOf(state)).toBe("uw-chat-body uw-chat-body-session");
    expect(chatBodyClassOf(state)).not.toContain("empty");
    expect(chatBodyClassOf(state)).not.toContain("draft");
  });

  it("空态选择空态 class", () => {
    const state = chatLayoutStateOf(null, 0);
    expect(chatLayoutClassOf(state)).toContain("uw-chat-empty-page");
    expect(chatLayoutClassOf(state)).toContain("uw-chat-layout-empty");
    expect(chatBodyClassOf(state)).toBe("uw-chat-body uw-chat-body-empty");
  });

  it("CSS 锁：空态才允许定宽 main，会话态 main 弹性且阅读列最小宽按容器封顶", () => {
    const css = readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");
    expect(css).not.toContain("uw-chat-body-draft");
    const block = (selector: string): string => {
      const start = css.indexOf(`${selector} {`);
      expect(start).toBeGreaterThanOrEqual(0);
      return css.slice(start, css.indexOf("}", start));
    };
    const emptyMain = block(".uw-chat-body-empty .uw-chat-main");
    expect(emptyMain).toContain("flex: none");
    expect(emptyMain).toContain("width: 100%");
    const sessionMain = block(".uw-chat-body-session .uw-chat-main");
    expect(sessionMain).toContain("flex: 1 1 0");
    expect(sessionMain).toContain("min-width: 0");
    expect(sessionMain).not.toContain("width: 100%");
    expect(block(".uw-chat-col")).toContain("min-width: min(480px, 100%)");
    const monitor = block(".uw-monitor");
    expect(monitor).toContain("width: 260px");
    expect(monitor).toContain("flex: none");
    expect(monitor).toContain(
      "margin-right: calc(var(--uw-space-4) - var(--uw-chat-inline) - var(--uw-space-3))",
    );
    // 停靠区展开时监控浮卡不占布局列（继承的内联右负边距须归零）；停靠区宽度上限预留主卡最小宽（520）。
    const floatingMonitor = block('.uw-app-dock[data-dock="open"] .uw-monitor');
    expect(floatingMonitor).toContain("position: absolute");
    expect(floatingMonitor).toContain("margin-right: 0");
    const shell = readFileSync(`${process.cwd()}/src/renderer/src/components/shell.css`, "utf8");
    const shellBlock = (selector: string): string => {
      const start = shell.indexOf(`${selector} {`);
      expect(start).toBeGreaterThanOrEqual(0);
      return shell.slice(start, shell.indexOf("}", start));
    };
    expect(shellBlock(".uw-main")).toContain("min-width: 520px");
    const dock = /\.uw-dock-surface \{[^}]*min-width: 420px[^}]*\}/.exec(css)?.[0] ?? "";
    expect(dock).not.toBe("");
    expect(dock).toContain("min-width: 420px");
    expect(dock).toContain("max-width: min(70vw, calc(100vw - 232px - 520px - 16px))");
  });

  it("横向溢出口径：scrollWidth 超出 clientWidth 才非零", () => {
    expect(horizontalOverflowOf({ scrollWidth: 1000, clientWidth: 1000 })).toBe(0);
    expect(horizontalOverflowOf({ scrollWidth: 999, clientWidth: 1000 })).toBe(0);
    expect(horizontalOverflowOf({ scrollWidth: 1276, clientWidth: 1000 })).toBe(276);
  });
});

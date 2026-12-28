// Task 13 红测（计划 §15 Step1；设计 §15/§18）：XMarkdown 安全配置——
// raw HTML 一律转义＋危险链接协议阻断（显式点击经 main chat:openExternal）；
// 无尾部光标、终块完整（hasNextChunk=false 时刷新为最终内容）。
// 根唯一 XProvider 的主题单源断言在 Appearance.test.tsx，不在本文件重复。

import { XMarkdown } from "@ant-design/x-markdown";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { markdownConfig, markdownPreviewConfig, markdownStreaming } from "../markdownConfig";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("XMarkdown 安全配置（Task 13）", () => {
  it("escapes raw html and blocks unsafe link protocols", () => {
    render(<XMarkdown {...markdownConfig} content={
      '<img src=x onerror="window.pwned=1"> [bad](javascript:alert(1))'
    } />);

    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText(/onerror/)).toBeInTheDocument();
    expect(screen.getByText("bad").closest("a")).toBeNull();
  });

  it("uses no tail cursor and final chunk is complete", () => {
    const { container, rerender } = render(
      <XMarkdown {...markdownConfig} content="hello" streaming={{
        hasNextChunk: true, typewriter: true, tail: false,
      }} />,
    );
    expect(container.querySelector(".x-markdown-tail")).toBeNull();

    rerender(<XMarkdown {...markdownConfig} content="hello world" streaming={{
      hasNextChunk: false, typewriter: true, tail: false,
    }} />);
    expect(screen.getByText("hello world")).toBeInTheDocument();
  });

  it("安全默认值：escapeRawHtml 无关闭入口、openLinksInNewTab、gfm、组件映射稳定", () => {
    expect(markdownConfig.escapeRawHtml).toBe(true);
    expect(markdownConfig.openLinksInNewTab).toBe(true);
    expect(markdownConfig.config).toEqual({ gfm: true });
    expect(markdownConfig.components?.a).toBeDefined();
    expect(markdownConfig.components?.img).toBeDefined();
    expect(markdownConfig.components?.th).toBeDefined();
    expect(markdownConfig.components?.code).toBeDefined();
  });

  it("安全链接显式点击经 chat:openExternal；危险协议不成锚点", async () => {
    const openExternal = vi.fn().mockResolvedValue({ status: 200, body: { ok: true } });
    vi.stubGlobal("uwork", { chat: { openExternal } });
    const user = userEvent.setup();
    render(<XMarkdown {...markdownConfig} content={
      "[ok](https://example.com) [mail](mailto:a@b.c) [x](ftp://example.com)"
    } />);
    await user.click(screen.getByText("ok"));
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith("https://example.com");
    expect(screen.getByText("x").closest("a")).toBeNull();
  });

  it("中键 auxclick 同样阻止默认新窗并经 chat:openExternal（修复域 D1）", () => {
    const openExternal = vi.fn().mockResolvedValue({ status: 200, body: { ok: true } });
    vi.stubGlobal("uwork", { chat: { openExternal } });
    render(<XMarkdown {...markdownConfig} content={"[ok](https://example.com)"} />);
    const anchor = screen.getByText("ok").closest("a");
    expect(anchor).not.toBeNull();
    // 中键点击走 auxclick（不触发 onClick）：默认行为＝开新窗并继承 preload 全桥。
    // dispatchEvent 返回 false ＝ preventDefault 被调用＝默认新窗导航被阻止。
    const canceled = !anchor!.dispatchEvent(
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
    );
    expect(canceled).toBe(true);
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith("https://example.com");
  });

  it("远程 markdown 图片默认不渲染", () => {
    render(<XMarkdown {...markdownConfig} content={"![配图](https://example.com/x.png)"} />);
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText(/图片/)).toBeInTheDocument();
  });

  it("未知语言围栏代码纯文本；GFM 表头 scope=col", () => {
    render(<XMarkdown {...markdownConfig} content={
      "```obscurelang\nconst x = 1\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |"
    } />);
    const code = document.querySelector("code");
    expect(code?.textContent).toContain("const x = 1");
    expect(document.querySelector("pre")?.className).toContain("uw-chat-md-code");
    expect(document.querySelector(".token")).toBeNull();
    const th = document.querySelector("th");
    expect(th?.getAttribute("scope")).toBe("col");
  });

  it("文档预览配置：围栏代码统一纯文本 pre，不挂硬编码浅色的高亮器", () => {
    render(<XMarkdown {...markdownPreviewConfig} content={"```markdown\n# title\n```"} />);
    const pre = document.querySelector("pre");
    expect(pre?.className).toContain("uw-chat-md-code");
    expect(pre?.textContent).toContain("# title");
    expect(document.querySelector(".ant-codeHighlighter")).toBeNull();
  });

  it("markdownStreaming 由块状态派生 hasNextChunk；终态/无流关打字机且永不带尾光标", () => {
    expect(markdownStreaming(false)).toEqual({ hasNextChunk: false, typewriter: false, tail: false });
    const streaming = markdownStreaming(true);
    expect(streaming.hasNextChunk).toBe(true);
    expect(streaming.tail).toBe(false);
  });
});

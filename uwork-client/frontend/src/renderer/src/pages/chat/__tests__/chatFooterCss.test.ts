/** 助手 footer 复制显隐与间距（阶段 A1）：chat.css 契约。 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");

describe("助手 footer 复制显隐与间距（阶段 A1）", () => {
  it("助手复制按钮不再以 hover/focus 才显（与结束时间一样常显）", () => {
    expect(css).not.toMatch(/\.uw-chat-assistant-footer\s+\.uw-chat-user-action\s*\{[^}]*opacity:\s*0/s);
    expect(css).not.toMatch(/\.uw-chat-assistant-footer:hover\s+\.uw-chat-user-action/s);
    expect(css).not.toMatch(/\.uw-chat-assistant-footer:focus-within\s+\.uw-chat-user-action/s);
  });

  it("用户气泡操作仍为 hover/焦点显现", () => {
    expect(css).toMatch(/\.uw-chat-user-actions\s*\{[^}]*opacity:\s*0/s);
    expect(css).toMatch(/\.uw-chat-user-bubble:hover\s+\.uw-chat-user-actions/s);
    expect(css).toMatch(/\.uw-chat-user-bubble:focus-within\s+\.uw-chat-user-actions/s);
  });

  it("footer 与正文间距 8px token，且清掉 Bubble footer 槽默认 margin", () => {
    expect(css).toMatch(/\.uw-chat-assistant-footer\s*\{[^}]*margin-top:\s*var\(--uw-space-2\)/s);
    expect(css).toMatch(/\.uw-chat-assistant-bubble\s+\.ant-bubble-footer\s*\{[^}]*margin-block-start:\s*0/s);
  });
});


describe("运行态 footer 行内活动指示（D4）", () => {
  it("活动指示位于 footer 行（复制同位）且无独立行容器样式", () => {
    expect(css).toMatch(/\.uw-chat-footer-row\s*\{[^}]*display:\s*flex/s);
    expect(css).toMatch(/\.uw-chat-activity\s*\{[^}]*color:\s*var\(--uw-text-secondary\)/s);
    expect(css).not.toMatch(/\.uw-chat-assistant-footer\s*>\s*\.uw-chat-activity\s*\{/s);
  });
});

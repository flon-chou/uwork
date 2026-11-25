import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  `${process.cwd()}/src/renderer/src/components/shell.css`, "utf8",
);

describe("会话列表样式", () => {
  it("分组列表不缩进，时间默认隐藏且悬停或聚焦时显示", () => {
    expect(css).toMatch(
      /\.uw-tree \.ant-conversations-group-collapsible-list\s*\{\s*padding-inline-start:\s*0;/,
    );
    expect(css).toMatch(/\.uw-session-meta\s*\{\s*(?:(?!display:)[^}])*display:\s*none;/s);
    expect(css).toMatch(
      /\.uw-tree \.ant-conversations-item:hover \.uw-session-meta,\s*\.uw-tree \.ant-conversations-item:focus-within \.uw-session-meta\s*\{\s*display:\s*inline-flex;/,
    );
  });
});

import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { SessionDetails } from "../SessionDetails";
import type { SidebarSessionView } from "../../api";

const session: SidebarSessionView = {
  session_id: "s1", agent_id: "a1", name: "完整的会话标题", updated_at: "2026-11-24T07:05:00Z",
  status: "running", model: "model-a",
};

describe("SessionDetails", () => {
  it("悬停显示卡式字段", async () => {
    render(<SessionDetails session={session} spaceName="公文整理"><button>标题</button></SessionDetails>);
    await userEvent.hover(screen.getByRole("button", { name: "标题" }));
    expect(await screen.findByText("完整的会话标题")).toBeInTheDocument();
    // 绝对时间挂在 <time> 的 title 上，版面只显示相对时间
    expect(screen.getByTitle(/2026-11-24/)).toBeInTheDocument();
    // 模型不展示（会话模型会变，展示即失真）
    expect(screen.queryByText("model-a")).not.toBeInTheDocument();
    expect(screen.getByText("运行中")).toBeInTheDocument();
    expect(screen.getByText("公文整理")).toBeInTheDocument();
  });

  it("键盘聚焦也可打开", async () => {
    render(<SessionDetails session={session}><button>标题</button></SessionDetails>);
    screen.getByRole("button", { name: "标题" }).focus();
    expect(await screen.findByText("完整的会话标题")).toBeInTheDocument();
  });

  it("未归属空间回退默认空间名", async () => {
    render(<SessionDetails session={session}><button>标题</button></SessionDetails>);
    await userEvent.hover(screen.getByRole("button", { name: "标题" }));
    expect(await screen.findByText("任务默认工作空间")).toBeInTheDocument();
  });
});

describe("悬浮卡样式契约（2026-12 走查：小一级文字/两行截断/浮层阴影）", () => {
  const shellCss = () => readFileSync(`${process.cwd()}/src/renderer/src/components/shell.css`, "utf8");

  it("标题两行截断；浮层阴影走 --uw-shadow-lg", () => {
    const css = shellCss();
    expect(css).toMatch(/\.uw-session-card-title\s*\{[^}]*-webkit-line-clamp:\s*2/s);
    // 白底圆角盒是 .ant-popover-container；阴影挂其内层透明盒会被白盒遮出灰边（「两层」缺陷）
    expect(css).toMatch(/\.uw-session-popover \.ant-popover-container\s*\{[^}]*box-shadow:\s*var\(--uw-shadow-lg\)/s);
  });
});

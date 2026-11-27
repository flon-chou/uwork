import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppErrorBoundary } from "../AppErrorBoundary";

function Broken(): React.ReactNode {
  throw new Error("render failed");
}

describe("AppErrorBoundary", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("根级错误提供兜底说明与两个恢复动作", async () => {
    render(<AppErrorBoundary><Broken /></AppErrorBoundary>);
    expect(screen.getByText("界面暂时无法显示")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新载入界面" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返回新会话" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新载入界面" })).toBeEnabled();
  });

  it("主卡级错误不吞掉外壳", () => {
    render(
      <div>
        <aside>侧栏仍可用</aside>
        <AppErrorBoundary level="card"><Broken /></AppErrorBoundary>
      </div>,
    );
    expect(screen.getByText("侧栏仍可用")).toBeInTheDocument();
    expect(screen.getByText("对话暂时无法显示")).toBeInTheDocument();
  });
});

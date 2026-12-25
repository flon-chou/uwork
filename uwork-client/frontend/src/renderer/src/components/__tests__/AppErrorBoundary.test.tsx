import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppErrorBoundary, navigateReturnPath } from "../AppErrorBoundary";
import { installRendererErrorReporting } from "../../diagnostics";
import type { RendererErrorReport } from "../../../../shared/renderer-error";

function Broken({ error }: { error?: Error }): React.ReactNode {
  throw error ?? new Error("render failed");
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

  it("设置页卡片级兜底文案与聊天页区分", () => {
    render(
      <AppErrorBoundary level="card" scope="settings"><Broken /></AppErrorBoundary>,
    );
    expect(screen.getByText("设置页暂时无法显示")).toBeInTheDocument();
    expect(screen.getByText(/请切换其他设置页或重新载入界面/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返回设置首页" })).toBeInTheDocument();
    expect(screen.queryByText("对话暂时无法显示")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "返回新会话" })).not.toBeInTheDocument();
  });

  it("非聊天非设置页使用中性兜底文案，不出现对话用语", () => {
    render(
      <AppErrorBoundary level="card" scope="page"><Broken /></AppErrorBoundary>,
    );
    expect(screen.getByText("页面暂时无法显示")).toBeInTheDocument();
    expect(screen.getByText(/请切换其他页面或重新载入界面/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返回首页" })).toBeInTheDocument();
    expect(screen.queryByText(/对话|会话/)).not.toBeInTheDocument();
  });
});

describe("错误兜底返回跳转", () => {
  it("file: 协议（安装版 HashRouter）下改 hash 路由", () => {
    const location = { protocol: "file:", hash: "", assign: vi.fn() };
    navigateReturnPath("/settings/general", location);
    expect(location.hash).toBe("#/settings/general");
    expect(location.assign).not.toHaveBeenCalled();
  });

  it("http(s) 下保持绝对路径跳转", () => {
    const location = { protocol: "https:", hash: "", assign: vi.fn() };
    navigateReturnPath("/chat", location);
    expect(location.assign).toHaveBeenCalledWith("/chat");
    expect(location.hash).toBe("");
  });
});

describe("渲染层错误摘要上报", () => {
  const report = vi.fn(async (_payload: RendererErrorReport) => {});

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    report.mockClear();
    (window as unknown as { uwork?: unknown }).uwork = {
      diagnostics: { reportRendererError: report },
    };
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    delete (window as unknown as { uwork?: unknown }).uwork;
    window.history.replaceState({}, "", "/");
  });

  it("错误边界触发一次上报，payload 只含错误名/首帧/路由且无 message/stack", async () => {
    render(<AppErrorBoundary><Broken error={new TypeError("marker-secret")} /></AppErrorBoundary>);
    await waitFor(() => expect(report).toHaveBeenCalledTimes(1));
    const payload = report.mock.calls[0][0];
    expect(payload.error_name).toBe("TypeError");
    expect(payload.route).toBe("/");
    expect(typeof payload.frame === "string" || payload.frame === null).toBe(true);
    expect(Object.keys(payload).sort()).toEqual(["error_name", "frame", "route"]);
    expect(JSON.stringify(payload)).not.toContain("marker-secret");
  });

  it("卡片级错误边界同样上报一次", async () => {
    render(
      <AppErrorBoundary level="card">
        <Broken error={new RangeError("marker-secret")} />
      </AppErrorBoundary>,
    );
    await waitFor(() => expect(report).toHaveBeenCalledTimes(1));
    expect(report.mock.calls[0][0]).toMatchObject({ error_name: "RangeError", route: "/" });
    expect(JSON.stringify(report.mock.calls[0][0])).not.toContain("marker-secret");
  });

  it("window error 与 unhandledrejection 经同一方法上报，路由只取去查询串模板", () => {
    window.history.replaceState({}, "", "/chat/session-1?token=secret#frag");
    const dispose = installRendererErrorReporting();
    try {
      window.dispatchEvent(new ErrorEvent("error", { error: new TypeError("marker-secret") }));
      const rejection = new Event("unhandledrejection") as Event & { reason?: unknown };
      rejection.reason = new RangeError("marker-secret");
      window.dispatchEvent(rejection);

      expect(report).toHaveBeenCalledTimes(2);
      const first = report.mock.calls[0][0];
      const second = report.mock.calls[1][0];
      expect(first.error_name).toBe("TypeError");
      expect(second.error_name).toBe("RangeError");
      expect(first.route).toBe("/chat");
      expect(second.route).toBe("/chat");
      expect(JSON.stringify([first, second])).not.toContain("secret");
    } finally {
      dispose();
    }
  });
});

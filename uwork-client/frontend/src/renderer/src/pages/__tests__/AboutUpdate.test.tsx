// T-d08（US-CLI-56）：设置页「关于与更新」段组件测试——stable 通道展示、
// 手动检查发现新版本仅提示（版本说明＋手动下载入口）、下载完成经用户确认安装
// （退出安装确认弹窗）。更新策略层（Fake 更新源）测试见 src/main/__tests__/updater.test.ts。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Settings } from "../Settings";

function stubUpdater(checkResult: Record<string, unknown>, downloadResult: Record<string, unknown>) {
  const installConfirmed = vi.fn().mockResolvedValue({ status: "confirmed" });
  vi.stubGlobal("uwork", {
    settings: {
      getAppearance: () => Promise.resolve({ mode: "system" }),
      setAppearance: () => Promise.resolve({ mode: "system" }),
    },
    updater: {
      status: () => Promise.resolve({ version: "0.1.0", channel: "stable" }),
      checkNow: () => Promise.resolve(checkResult),
      download: () => Promise.resolve(downloadResult),
      installConfirmed,
      onEvent: () => () => {},
    },
  });
  return installConfirmed;
}

function renderSettings() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Settings section="about" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("关于与更新段（T-d08）", () => {
  it("展示当前版本与 stable 通道（MVP 唯一通道）", async () => {
    stubUpdater({ status: "up-to-date" }, {});
    renderSettings();
    expect(await screen.findByText("当前版本")).toBeInTheDocument();
    expect(await screen.findByText(/0\.1\.0 · 更新通道 stable/)).toBeInTheDocument();
  });

  it("updater:status 的 last 为 null 时不崩溃（仅空值判空修复）", async () => {
    vi.stubGlobal("uwork", {
      settings: {
        getAppearance: () => Promise.resolve({ mode: "system" }),
        setAppearance: () => Promise.resolve({ mode: "system" }),
      },
      updater: {
        status: () => Promise.resolve({ version: "0.1.0", channel: "stable", last: null }),
        checkNow: () => Promise.resolve({ status: "up-to-date" }),
        download: () => Promise.resolve({ status: "rejected", reason: "无更新源" }),
        installConfirmed: () => Promise.resolve({ status: "no-pending" }),
        onEvent: () => () => {},
      },
    });
    renderSettings();
    expect(await screen.findByText(/0\.1\.0 · 更新通道 stable/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /检查更新/ })).toBeInTheDocument();
  });

  it("手动检查发现新版本：仅提示（版本说明＋下载入口），不自动下载", async () => {
    const user = userEvent.setup();
    stubUpdater({ status: "available", version: "0.2.0", notes: "修复若干问题" }, {});
    renderSettings();
    await user.click(await screen.findByRole("button", { name: /检查更新/ }));
    expect(await screen.findByTestId("update-available")).toBeInTheDocument();
    expect(screen.getByText("发现新版本 0.2.0")).toBeInTheDocument();
    expect(screen.getByText("修复若干问题")).toBeInTheDocument();
    // 手动下载入口存在（发现不自动下载）
    expect(screen.getByRole("button", { name: /下载更新/ })).toBeInTheDocument();
  });

  it("下载完成：用户确认「退出并安装」后才触发安装", async () => {
    const user = userEvent.setup();
    const installConfirmed = stubUpdater(
      { status: "available", version: "0.2.0", notes: "" },
      { status: "ready", version: "0.2.0" },
    );
    renderSettings();
    await user.click(await screen.findByRole("button", { name: /检查更新/ }));
    await user.click(await screen.findByRole("button", { name: /下载更新/ }));
    expect(await screen.findByTestId("update-ready")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /安装更新/ }));
    expect(await screen.findByText("确认安装更新")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /退出并安装/ }));
    expect(installConfirmed).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ status: "up-to-date" }, "已是最新版本"],
    [{ status: "silent-skip" }, "暂未配置更新源"],
  ])("检查结果 %# 有明确界面", async (result, text) => {
    const user = userEvent.setup();
    stubUpdater(result, {});
    renderSettings();
    await user.click(await screen.findByRole("button", { name: /检查更新/ }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it("下载被拒显示原因", async () => {
    const user = userEvent.setup();
    stubUpdater({ status: "available", version: "0.2.0" }, { status: "rejected", reason: "签名校验失败" });
    renderSettings();
    await user.click(await screen.findByRole("button", { name: /检查更新/ }));
    await user.click(await screen.findByRole("button", { name: /下载更新/ }));
    expect(await screen.findByText(/签名校验失败/)).toBeInTheDocument();
  });
});

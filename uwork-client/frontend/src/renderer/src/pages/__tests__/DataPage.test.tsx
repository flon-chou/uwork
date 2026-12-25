import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Settings } from "../Settings";

afterEach(() => vi.unstubAllGlobals());

function renderSettings(section: "appearance" | "models" | "data" | "about") {
  vi.stubGlobal("uwork", { updater: { status: () => Promise.resolve({ version: "0.1.0", channel: "stable" }), onEvent: () => () => {} } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter><Settings section={section} /></MemoryRouter></QueryClientProvider>);
}

describe("设置容器", () => {
  it.each(["appearance", "models", "data", "about"] as const)("%s 使用统一自适应容器", (section) => {
    const { container } = renderSettings(section);
    expect(container.querySelector(".uw-settings-inner")).not.toBeNull();
  });

  it("本地数据页标题不重复", () => {
    renderSettings("data");
    expect(screen.getAllByRole("heading", { name: "本地数据" })).toHaveLength(1);
  });

  it("清理确认弹窗为危险确认且默认焦点在取消；失败显示产品文案不直出异常原文", async () => {
    const clear = vi.fn().mockRejectedValue(new Error("EACCES /raw/internal/path"));
    vi.stubGlobal("uwork", {
      updater: { status: () => Promise.resolve({ version: "0.1.0", channel: "stable" }), onEvent: () => () => {} },
      localData: {
        get: vi.fn(async () => ({
          categories: [
            { kind: "cache", label: "应用缓存", bytes: 1024, files: 1, directories: 0, clearable: true, skipped: 0 },
            { kind: "account", label: "当前账号本地数据", bytes: 0, files: 0, directories: 0, clearable: false, skipped: 0 },
          ],
          account: { account_id: "acct-1", active: true },
        })),
        clear,
        getClear: vi.fn(async () => null),
        continueClear: vi.fn(),
        stopClear: vi.fn(),
      },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter><Settings section="data" /></MemoryRouter>
      </QueryClientProvider>,
    );

    await userEvent.click(await screen.findByRole("button", { name: /清\s*理/ }));
    const dialog = await screen.findByRole("dialog", { name: "确认清理" });
    const confirm = within(dialog).getByRole("button", { name: /确认清理/ });
    expect(confirm).toHaveClass("ant-btn-dangerous");
    expect(within(dialog).getByRole("button", { name: /取\s*消/ })).toHaveFocus();
    await userEvent.click(confirm);
    await waitFor(() => expect(clear).toHaveBeenCalledWith({ kind: "cache", confirmed: true }));
    expect(await screen.findByText("清理失败，请稍后重试")).toBeInTheDocument();
    expect(screen.queryByText(/EACCES|\/raw\/internal\/path/)).toBeNull();
  });
});

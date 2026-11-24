import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MigrationHint } from "../MigrationHint";

function renderHint(legacy: boolean, dismissed = false) {
  const dismissHint = vi.fn().mockResolvedValue({ dismissed: true });
  vi.stubGlobal("uwork", {
    migration: {
      hint: () => Promise.resolve({ legacy_detected: legacy, hint_dismissed: dismissed }),
      dismissHint,
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { ...render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<MigrationHint />} />
          <Route path="/migration" element={<div>迁移向导</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ), dismissHint };
}

afterEach(() => vi.unstubAllGlobals());

describe("MigrationHint", () => {
  it("检测到旧数据且未跳过时显示引导，可前往导入", async () => {
    renderHint(true);
    expect(await screen.findByText("检测到旧版本数据")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "前往导入" }));
    expect(await screen.findByText("迁移向导")).toBeInTheDocument();
  });

  it("跳过后本设备所有账号不再显示", async () => {
    const { dismissHint } = renderHint(true);
    await userEvent.click(await screen.findByRole("button", { name: "不再提示" }));
    await waitFor(() => expect(dismissHint).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText("检测到旧版本数据")).toBeNull());
  });

  it("无旧数据或已跳过时不渲染", async () => {
    const view = renderHint(false);
    expect(screen.queryByText("检测到旧版本数据")).toBeNull();
    view.unmount();
    renderHint(true, true);
    expect(screen.queryByText("检测到旧版本数据")).toBeNull();
  });
});

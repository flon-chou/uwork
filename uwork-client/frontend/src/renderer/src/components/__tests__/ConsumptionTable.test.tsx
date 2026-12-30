// 结算轮用量分页（US-CLI-204）：URL 状态、过滤回首页、越界回有效页、本机标题批量关联与失败保留费用。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConsumptionTable } from "../ConsumptionTable";
import { authStore } from "../../authStore";
import type { AuthCallResult } from "../../api";

const ok = (body: unknown) => Promise.resolve({ status: 200, body: body as AuthCallResult["body"] });

function roundItem(replyId: string, overrides: Record<string, unknown> = {}) {
  return {
    reply_id: replyId, session_id: "sess-1", round_kind: "chat", status: "closed",
    execution_state: "terminal", occurred_at: "2026-12-10T02:00:00Z",
    opened_at: "2026-12-10T02:00:00Z", settled_at: "2026-12-10T02:00:00Z",
    finished_reason: "completed", stop_reason: null,
    settled_credits: "10.0000", platform_covered_credits: "2.0000",
    models: ["model-a"], precision_summary: "final", ...overrides,
  };
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="search">{location.search}</div>;
}

function renderTable(rounds: ReturnType<typeof vi.fn>, lookup = vi.fn(), route = "/settings/billing?view=usage") {
  authStore.set({ accountId: "acct-a", email: "a@example.com" });
  vi.stubGlobal("uwork", {
    billing: { rounds },
    chat: { lookupSessions: lookup },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <ConsumptionTable />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => { vi.unstubAllGlobals(); authStore.set(null); });

describe("ConsumptionTable", () => {
  it("渲染主/辅助轮、金额/平台承担/精度与任务链接；一次批量 lookup 标题", async () => {
    const rounds = vi.fn().mockResolvedValue(ok({
      page: 0, size: 20, total: 2,
      items: [
        roundItem("rep-1", { models: ["model-a", "model-b"], precision_summary: "mixed", platform_covered_credits: "2.5" }),
        roundItem("rep-2", { session_id: "sess-missing", round_kind: "auxiliary", models: [], precision_summary: "unknown" }),
      ],
    }));
    const lookup = vi.fn().mockResolvedValue({
      status: 200, body: { sessions: [{ session_id: "sess-1", agent_id: "agent-1", title: "政务纪要" }] },
    });
    renderTable(rounds, lookup);
    const row = await screen.findByTestId("round-row-rep-1");
    expect(rounds).toHaveBeenCalledWith(expect.objectContaining({ page: 0, size: 5 }));
    expect(await within(row).findByRole("link", { name: "政务纪要" })).toHaveAttribute("href", "/chat/sess-1/agent-1");
    expect(within(row).getByText("主轮")).toBeInTheDocument();
    expect(within(row).getByText("混合精度")).toBeInTheDocument();
    expect(within(row).getByText("10")).toBeInTheDocument();
    expect(within(row).getByText("3")).toBeInTheDocument(); // ceil(2.5)
    const auxRow = await screen.findByTestId("round-row-rep-2");
    expect(within(auxRow).getByText("辅助轮")).toBeInTheDocument();
    expect(within(auxRow).getByText("精度未知")).toBeInTheDocument();
    expect(within(auxRow).getByText("该会话不在本机")).toBeInTheDocument();
    await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
    expect(lookup).toHaveBeenCalledWith(["sess-1", "sess-missing"]);
  });

  it("筛选写入 URL 并回到第一页；日期结束日转为下一日零点并带时区", async () => {
    const user = userEvent.setup();
    const rounds = vi.fn().mockResolvedValue(ok({ page: 0, size: 20, total: 0, items: [] }));
    const lookup = vi.fn();
    renderTable(rounds, lookup, "/settings/billing?view=usage&page=3&size=50");
    await waitFor(() => expect(rounds).toHaveBeenCalledWith(expect.objectContaining({ page: 2, size: 50 })));
    await user.type(screen.getByLabelText("模型筛选"), "deepseek");
    await waitFor(() => expect(rounds).toHaveBeenLastCalledWith(expect.objectContaining({
      page: 0, size: 50, model_id: "deepseek",
    })));
    expect(screen.getByTestId("search").textContent).toContain("page=1");
    expect(screen.getByTestId("search").textContent).toContain("model=deepseek");
    const fromInput = screen.getByLabelText("开始日期");
    await user.clear(fromInput);
    await user.type(fromInput, "2026-12-01");
    await user.keyboard("{Enter}");
    const toInput = screen.getByLabelText("结束日期");
    await user.clear(toInput);
    await user.type(toInput, "2026-12-10");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(rounds).toHaveBeenLastCalledWith(expect.objectContaining({
      from: new Date(2026, 11, 1, 0, 0, 0, 0).toISOString(),
      to: new Date(2026, 11, 11, 0, 0, 0, 0).toISOString(),
    })));
  });

  it("超大页码刷新后回最后有效页", async () => {
    const rounds = vi.fn().mockResolvedValue(ok({
      page: 0, size: 20, total: 30, items: [roundItem("rep-1")],
    }));
    renderTable(rounds, vi.fn(), "/settings/billing?view=usage&page=9&size=20");
    await waitFor(() => expect(screen.getByTestId("search").textContent).toContain("page=2"));
    await waitFor(() => expect(rounds).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 })));
  });

  it("lookup 失败只保留费用与重试，不拿其他缓存替代", async () => {
    const rounds = vi.fn().mockResolvedValue(ok({
      page: 0, size: 20, total: 1, items: [roundItem("rep-1")],
    }));
    const lookup = vi.fn().mockResolvedValue({ status: 502, body: { detail: "会话查询失败" } });
    renderTable(rounds, lookup);
    const row = await screen.findByTestId("round-row-rep-1");
    expect(rounds).toHaveBeenCalledWith(expect.objectContaining({ page: 0, size: 5 }));
    expect(within(row).getByText("10")).toBeInTheDocument();
    expect(await screen.findByTestId("lookup-error")).toBeInTheDocument();
    expect(within(row).queryByRole("link")).toBeNull();
  });

  it("读取失败显示重试，不用旧页数据冒充", async () => {
    const rounds = vi.fn()
      .mockResolvedValueOnce(ok({ page: 0, size: 20, total: 40, items: [roundItem("rep-1")] }))
      .mockResolvedValueOnce({ status: 500, body: { detail: "boom" } });
    const user = userEvent.setup();
    renderTable(rounds, vi.fn().mockResolvedValue({ status: 200, body: { sessions: [] } }));
    await screen.findByTestId("round-row-rep-1");
    // 触发下一次页面查询失败：切页
    const pageTwo = screen.getByTitle("2");
    await user.click(pageTwo.querySelector("a, button") ?? pageTwo);
    await waitFor(() => expect(rounds).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("轮次用量读取失败")).toBeInTheDocument();
    expect(screen.queryByTestId("round-row-rep-1")).toBeNull();
  });
});

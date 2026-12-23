import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import Organization from "../Organization";

function renderOrg(me: unknown) {
  vi.stubGlobal("uwork", { org: {
    me: () => Promise.resolve(me),
    detail: vi.fn(),
    spaces: vi.fn(),
  } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><Organization /></MemoryRouter></QueryClientProvider>);
}

afterEach(() => vi.unstubAllGlobals());

describe("Organization 页面状态", () => {
  it("组织信息 500 显式失败并提供重试，不伪装为无组织", async () => {
    renderOrg({ status: 500, body: { detail: "服务异常" } });
    expect(await screen.findByText("组织信息读取失败")).toBeInTheDocument();
    expect(screen.queryByText("当前账号未加入组织")).toBeNull();
    await screen.findByRole("button", { name: /重\s*试/ });
  });

  it("无组织显示明确空态而非空白", async () => {
    renderOrg({ status: 200, body: {} });
    expect(await screen.findByText(/当前账号未加入组织/)).toBeInTheDocument();
  });

  it("授权模型取目录与组织清单交集，不含写死占位名", async () => {
    vi.stubGlobal("uwork", {
      org: {
        me: () => Promise.resolve({ status: 200, body: { organization: { id: "org-a", name: "某局", status: "active" }, role: "member", allowed_model_ids: ["model-b", "model-rerank"] } }),
        detail: () => Promise.resolve({ status: 200, body: { seats: { total: 10, active_used: 2, pending_invitations: 0 }, models: ["model-a", "model-b", "model-rerank"] } }),
        spaces: () => Promise.resolve({ status: 200, body: { spaces: [] } }),
        leave: vi.fn(),
      },
      settings: { models: () => Promise.resolve({ overlay_available: true, models: [
        { model_id: "model-a", label: "模型 A", is_available: true, icon_url: null },
        { model_id: "model-b", label: "模型 B", is_available: true, icon_url: "https://cloud.test/model-icons/deepseek.svg" },
        { model_id: "model-rerank", label: "重排模型", is_available: true, icon_url: null, capabilities: ["rerank"] },
      ] }) },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter><Organization /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText("模型 B")).toBeInTheDocument();
    expect(screen.getByText("模型 B").closest(".ant-tag")?.querySelector("img")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
    expect(screen.queryByText("model-a")).toBeNull();
    expect(screen.queryByText("model-c")).toBeNull();
    expect(screen.queryByText("重排模型")).toBeNull();
  });

  it("退出组织先确认", async () => {
    const leave = vi.fn().mockResolvedValue({ status: 200, body: {} });
    vi.stubGlobal("uwork", {
      org: {
        me: () => Promise.resolve({ status: 200, body: { organization: { id: "org-a", name: "某局", status: "active" }, role: "member" } }),
        detail: () => Promise.resolve({ status: 200, body: {} }), spaces: () => Promise.resolve({ status: 200, body: { spaces: [] } }), leave,
      },
      settings: { models: () => Promise.resolve({ overlay_available: true, models: [] }) },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter><Organization /></MemoryRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "退出组织" }));
    expect(await screen.findByText("确认退出组织")).toBeInTheDocument();
    expect(leave).not.toHaveBeenCalled();
  });
});

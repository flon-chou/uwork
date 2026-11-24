import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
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
});

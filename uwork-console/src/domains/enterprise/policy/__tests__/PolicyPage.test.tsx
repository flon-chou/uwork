import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { render, screen, waitFor } from "@/test/render";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PolicyPage from "../PolicyPage";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => vi.unstubAllGlobals());

describe("PolicyPage 用户文案", () => {
  it("不展示未启用预留位或内部编号", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/v1/me/organization") {
        return jsonResponse(200, { organization: { id: "org1", name: "测试组织", status: "active" }, role: "admin" });
      }
      if (path === "/api/v1/organizations/org1") {
        return jsonResponse(200, { id: "org1", name: "测试组织", status: "active", seats: { total: 5, active_used: 1, pending_invitations: 0 } });
      }
      if (path === "/api/v1/organizations/org1/policy") {
        return jsonResponse(200, { allowed_model_ids: [], custom_capability_disabled: false, max_concurrent_runs: null });
      }
      return jsonResponse(404, { detail: `unmocked ${path}` });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter><PolicyPage /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("button", { name: "保存策略" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/D-13/)).not.toBeInTheDocument());
    expect(screen.queryByText(/预留位/)).not.toBeInTheDocument();
  });
});

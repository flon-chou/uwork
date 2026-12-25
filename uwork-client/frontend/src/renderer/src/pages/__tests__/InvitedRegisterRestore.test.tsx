import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import InvitedRegister from "../InvitedRegister";
import { authStore } from "../../authStore";

function renderInvite() {
  const restore = vi.fn();
  const accept = vi.fn().mockResolvedValue({ status: 200, body: {} });
  vi.stubGlobal("uwork", {
    auth: { restore },
    invite: { accept, registerInvited: vi.fn() },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <MemoryRouter initialEntries={["/invite"]}>
          <Routes>
            <Route path="/invite" element={<InvitedRegister token="invite-a" />} />
            <Route path="/organization" element={<div>组织页</div>} />
          </Routes>
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
  return { restore, accept };
}

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
  authStore.setRestoreStatus("idle");
});

describe("邀请页统一恢复状态", () => {
  it("unavailable 时显示重试提示，不显示注册表单且不自行恢复", () => {
    authStore.setRestoreStatus("unavailable");
    const { restore } = renderInvite();
    expect(screen.getByText("暂时没能恢复登录")).toBeInTheDocument();
    expect(screen.queryByLabelText("设置密码")).toBeNull();
    expect(restore).not.toHaveBeenCalled();
  });

  it("已恢复账号直接接受邀请，不调用 auth.restore", async () => {
    authStore.set({ accountId: "account-a", email: "a@example.com" });
    authStore.setRestoreStatus("restored");
    const { restore, accept } = renderInvite();
    await screen.findByText("接受组织邀请");
    await vi.waitFor(() => expect(accept).toHaveBeenCalledWith("invite-a"));
    expect(await screen.findByText("组织页")).toBeInTheDocument();
    expect(restore).not.toHaveBeenCalled();
  });
});

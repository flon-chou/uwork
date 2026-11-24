import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountMenu } from "../AccountMenu";
import { authStore } from "../../authStore";

function renderMenu(hasOrg = true) {
  const logout = vi.fn().mockResolvedValue({ logged_out: true, remote_confirmed: true });
  vi.stubGlobal("uwork", {
    auth: { logout },
    app: { dataRoot: () => Promise.resolve("/tmp/uwork-data") },
    settings: {
      getAppearance: () => Promise.resolve({ mode: "system" }),
      setAppearance: vi.fn().mockResolvedValue({ mode: "dark" }),
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AccountMenu email="user@example.com" accountId="account-a" hasOrg={hasOrg} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { logout };
}

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
});

describe("AccountMenu", () => {
  it("展示账号、数据根、组织与设置入口", async () => {
    renderMenu();
    await userEvent.click(await screen.findByRole("button", { name: "账户菜单" }));
    expect((await screen.findAllByText("user@example.com")).length).toBeGreaterThan(0);
    expect(await screen.findByText(/\/tmp\/uwork-data/)).toBeInTheDocument();
    expect(screen.getByText("我的组织")).toBeInTheDocument();
    expect(screen.getByText("设置")).toBeInTheDocument();
  });

  it("无组织时不显示我的组织", async () => {
    renderMenu(false);
    await userEvent.click(await screen.findByRole("button", { name: "账户菜单" }));
    expect((await screen.findAllByText("user@example.com")).length).toBeGreaterThan(0);
    expect(screen.queryByText("我的组织")).toBeNull();
  });

  it("退出登录必须二次确认", async () => {
    const { logout } = renderMenu();
    await userEvent.click(await screen.findByRole("button", { name: "账户菜单" }));
    await userEvent.click(await screen.findByText("退出登录"));
    expect(await screen.findByText("确认退出登录")).toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /退\s*出/ }));
    await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
    expect(authStore.get()).toBeNull();
  });

  it("外观入口使用明度单轴并持久化", async () => {
    renderMenu();
    await userEvent.click(await screen.findByRole("button", { name: "账户菜单" }));
    await userEvent.click(await screen.findByText("外观"));
    expect(await screen.findByRole("radio", { name: "深色外观" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "深色外观" }));
    await waitFor(() => expect(window.uwork.settings.setAppearance).toHaveBeenCalledWith("dark"));
  });
});

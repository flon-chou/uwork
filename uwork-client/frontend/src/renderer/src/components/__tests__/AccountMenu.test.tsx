import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountMenu } from "../AccountMenu";
import { authStore } from "../../authStore";
import { appearanceStore } from "../../appearanceStore";

interface MenuOptions {
  email?: string;
  displayName?: string;
  hasOrg?: boolean;
  memoryOnly?: boolean;
}

function renderMenu({ email = "user@example.com", displayName, hasOrg = true, memoryOnly = false }: MenuOptions = {}) {
  const logout = vi.fn().mockResolvedValue({ logged_out: true, remote_confirmed: true });
  const setAppearance = vi.fn().mockResolvedValue({ mode: "dark" });
  vi.stubGlobal("uwork", {
    auth: { logout },
    settings: {
      getAppearance: () => Promise.resolve({ mode: "system" }),
      setAppearance,
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AccountMenu email={email} displayName={displayName} hasOrg={hasOrg} memoryOnly={memoryOnly} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, logout, setAppearance };
}

async function openMenu() {
  await userEvent.click(await screen.findByRole("button", { name: "账户菜单" }));
  const info = document.querySelector(".uw-account-info");
  if (info === null) throw new Error("账户浮窗未渲染");
  return within(info as HTMLElement);
}

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
  appearanceStore.set("system");
});

describe("AccountMenu", () => {
  it("浮窗只显示用户名、邮箱、外观三档、我的组织与退出登录", async () => {
    renderMenu({ displayName: "冯工", hasOrg: true });
    const info = await openMenu();
    expect(info.getByText("冯工")).toBeInTheDocument();
    expect(info.getByText("user@example.com")).toBeInTheDocument();
    expect(info.queryByText(/账号 ID/)).toBeNull();
    expect(info.queryByText(/数据根/)).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "我的能力" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "设置" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "我的组织" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "退出登录" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /浅\s*色/ })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /深\s*色/ })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "跟随系统" })).toBeInTheDocument();
  });

  it("触发行显示用户名，缺省回落邮箱", () => {
    const named = renderMenu({ displayName: "冯工" });
    expect(named.container.querySelector(".uw-account-name")).toHaveTextContent("冯工");
    named.unmount();
    const fallback = renderMenu({ email: "a@b.c" });
    expect(fallback.container.querySelector(".uw-account-name")).toHaveTextContent("a@b.c");
  });

  it("外观三档即时切换并持久化", async () => {
    const { setAppearance } = renderMenu({ displayName: "冯工" });
    await openMenu();
    const dark = screen.getByRole("radio", { name: /深\s*色/ });
    const label = dark.closest("label");
    if (label === null) throw new Error("深色外观缺少可见标签");
    await userEvent.click(label);
    expect(appearanceStore.get()).toBe("dark");
    await waitFor(() => expect(setAppearance).toHaveBeenCalledWith("dark"));
  });

  it("无组织时不显示我的组织", async () => {
    renderMenu({ hasOrg: false });
    await openMenu();
    expect(screen.queryByRole("menuitem", { name: "我的组织" })).toBeNull();
  });

  it("退出登录必须二次确认", async () => {
    const { logout } = renderMenu();
    await openMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: "退出登录" }));
    expect(await screen.findByText("确认退出登录")).toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /退\s*出/ }));
    await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
    expect(authStore.get()).toBeNull();
  });

  it("仅本次登录时保留弱化提示", async () => {
    renderMenu({ memoryOnly: true });
    const info = await openMenu();
    expect(info.getByText("仅本次登录有效，退出后需重新登录。")).toBeInTheDocument();
  });
});

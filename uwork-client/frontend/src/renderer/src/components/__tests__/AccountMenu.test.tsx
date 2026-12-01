import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountMenu } from "../AccountMenu";
import { authStore } from "../../authStore";
import { appearanceStore } from "../../appearanceStore";

/** 路由探针：断言菜单入口跳转（套餐升级/使用统计等深链）。 */
function LocationProbe() {
  const location = useLocation();
  return <span data-testid="loc">{location.pathname}</span>;
}

interface MenuOptions {
  email?: string;
  displayName?: string;
  hasOrg?: boolean;
  memoryOnly?: boolean;
}

function renderMenu({ email = "user@example.com", displayName, hasOrg = true, memoryOnly = false }: MenuOptions = {}) {
  const logout = vi.fn().mockResolvedValue({ logged_out: true, remote_confirmed: true });
  const setAppearance = vi.fn().mockResolvedValue({ selection: "dark", recovered: false });
  vi.stubGlobal("uwork", {
    auth: { logout },
    settings: {
      getAppearance: () => Promise.resolve({ selection: "system" as const }),
      setAppearance,
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/"]}>
        <AccountMenu email={email} displayName={displayName} hasOrg={hasOrg} memoryOnly={memoryOnly} />
        <Routes>
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, logout, setAppearance };
}

async function openMenu() {
  await userEvent.click(await screen.findByRole("button", { name: "账户菜单" }));
  const identity = document.querySelector<HTMLElement>(".uw-account-identity");
  if (identity === null) throw new Error("账户浮窗未渲染");
  return { identity, info: within(identity) };
}

/** 外观子菜单悬停展开（workdeck 同款子菜单交互） */
async function openAppearanceSubmenu() {
  await userEvent.hover(screen.getByText("外观"));
  return {
    light: await screen.findByRole("menuitem", { name: "浅色" }),
    dark: await screen.findByRole("menuitem", { name: "深色" }),
    system: await screen.findByRole("menuitem", { name: "跟随系统" }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
  appearanceStore.set("system");
});

describe("AccountMenu", () => {
  it("浮窗头块显示头像、用户名、邮箱，快捷入口与外观子菜单、退出登录分组齐备", async () => {
    renderMenu({ displayName: "冯工", hasOrg: true });
    const { identity, info } = await openMenu();
    expect(identity.querySelector(".uw-account-identity-avatar")).toHaveTextContent("冯");
    expect(info.getByText("冯工")).toBeInTheDocument();
    expect(info.getByText("user@example.com")).toBeInTheDocument();
    expect(info.queryByText(/账号 ID/)).toBeNull();
    expect(info.queryByText(/数据根/)).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "我的能力" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "设置" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "套餐升级" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "使用统计" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "我的组织" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "退出登录" })).toBeInTheDocument();
    await openAppearanceSubmenu();
  });

  it("更新日志为置灰占位项不可点击", async () => {
    renderMenu({ displayName: "冯工" });
    await openMenu();
    const changelog = screen.getByRole("menuitem", { name: "更新日志" });
    expect(changelog).toHaveAttribute("aria-disabled", "true");
    expect(changelog).toHaveClass("ant-dropdown-menu-item-disabled");
  });

  it("菜单顺序按语义分组：应用偏好→计费→账号→信息占位→退出", async () => {
    renderMenu({ displayName: "冯工", hasOrg: true });
    await openMenu();
    // 根菜单直接子项排除身份组与分割线，剩余行序即菜单行序（主题选择收进外观子菜单，无顶级入口）
    const names = [...document.querySelectorAll(".ant-dropdown-menu > li")]
      .filter((el) => !el.classList.contains("ant-dropdown-menu-item-divider")
        && !el.classList.contains("ant-dropdown-menu-item-group"))
      .map((el) => el.textContent?.trim());
    expect(names).toEqual(["设置", "外观", "套餐升级", "使用统计", "我的组织", "更新日志", "退出登录"]);
  });

  it("外观子菜单「主题」行开主题弹窗（复用画廊），无顶级主题库入口", async () => {
    renderMenu({ displayName: "冯工" });
    await openMenu();
    expect(screen.queryByRole("menuitem", { name: "主题库…" })).toBeNull();
    await openAppearanceSubmenu();
    await userEvent.click(screen.getByRole("menuitem", { name: /主题/ }));
    const dialog = await screen.findByRole("dialog", { name: "主题" });
    expect(within(dialog).getByRole("radiogroup", { name: "壁纸主题" })).toBeInTheDocument();
  });

  it("触发行显示用户名，缺省回落邮箱", () => {
    const named = renderMenu({ displayName: "冯工" });
    expect(named.container.querySelector(".uw-account-name")).toHaveTextContent("冯工");
    named.unmount();
    const fallback = renderMenu({ email: "a@b.c" });
    expect(fallback.container.querySelector(".uw-account-name")).toHaveTextContent("a@b.c");
  });

  it("外观子菜单三档即时切换并持久化", async () => {
    const { setAppearance } = renderMenu({ displayName: "冯工" });
    await openMenu();
    const { dark } = await openAppearanceSubmenu();
    await userEvent.click(dark);
    expect(appearanceStore.get()).toBe("dark");
    await waitFor(() => expect(setAppearance).toHaveBeenCalledWith("dark"));
  });

  it("外观子菜单勾选态标当前档；壁纸主题下三个默认快捷项都不显勾选", async () => {
    appearanceStore.set("dark");
    renderMenu({ displayName: "冯工" });
    await openMenu();
    const { dark, light } = await openAppearanceSubmenu();
    // 勾选图标两档都渲染，非当前档以 uw-check-dim 隐去占位（workdeck 同款手法）
    const dimmed = (item: HTMLElement) => item.querySelector(".anticon-check")?.classList.contains("uw-check-dim") ?? false;
    expect(dimmed(dark)).toBe(false);
    expect(dimmed(light)).toBe(true);
  });

  it("当前为壁纸主题时，浅色/深色/跟随系统三快捷项均不显勾选", async () => {
    appearanceStore.set("sea-sunset");
    renderMenu({ displayName: "冯工" });
    await openMenu();
    const { dark, light, system } = await openAppearanceSubmenu();
    const dimmed = (item: HTMLElement) => item.querySelector(".anticon-check")?.classList.contains("uw-check-dim") ?? false;
    for (const item of [dark, light, system]) {
      expect(dimmed(item), item.textContent ?? "").toBe(true);
    }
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

  it("仅本次登录时头块保留弱化提示", async () => {
    renderMenu({ memoryOnly: true });
    const { info } = await openMenu();
    expect(info.getByText("仅本次登录有效，退出后需重新登录。")).toBeInTheDocument();
  });
});

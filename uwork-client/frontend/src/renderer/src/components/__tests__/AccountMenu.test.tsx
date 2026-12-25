import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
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
  setFontSize?: ReturnType<typeof vi.fn>;
  logout?: ReturnType<typeof vi.fn>;
}

function renderMenu({
  email = "user@example.com", displayName, hasOrg = true, memoryOnly = false, setFontSize, logout: logoutMock,
}: MenuOptions = {}) {
  const logout = logoutMock ?? vi.fn().mockResolvedValue({ logged_out: true, remote_confirmed: true });
  const setAppearance = vi.fn().mockResolvedValue({ selection: "dark", recovered: false });
  const saveFontSize = setFontSize ?? vi.fn().mockResolvedValue({ font_size: "large" });
  vi.stubGlobal("uwork", {
    auth: { logout },
    settings: {
      getAppearance: () => Promise.resolve({ selection: "system" as const }),
      setAppearance,
      setFontSize: saveFontSize,
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <MemoryRouter initialEntries={["/"]}>
          <AccountMenu email={email} displayName={displayName} hasOrg={hasOrg} memoryOnly={memoryOnly} />
          <Routes>
            <Route path="*" element={<LocationProbe />} />
          </Routes>
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
  return { ...view, client, logout, setAppearance, setFontSize: saveFontSize };
}

async function openMenu() {
  await userEvent.click(await screen.findByRole("button", { name: "账户菜单" }));
  const identity = document.querySelector<HTMLElement>(".uw-account-identity");
  if (identity === null) throw new Error("账户浮窗未渲染");
  return { identity, info: within(identity) };
}

/** 展开外观二级子菜单（vertical 菜单的子菜单靠悬停展开，带 100ms 打开延迟）。 */
async function openAppearanceMenu() {
  await userEvent.hover(screen.getByRole("menuitem", { name: /^外观/ }));
  return screen.findByRole("menuitem", { name: /语言/ });
}

/** 主题行开主题弹窗（复用画廊）。 */
async function openThemeDialog() {
  await openAppearanceMenu();
  await userEvent.click(screen.getByRole("menuitem", { name: /^主题/ }));
  return screen.findByRole("dialog", { name: "主题" });
}

/** 展开字号三级子菜单。 */
async function openFontSizeMenu() {
  await openAppearanceMenu();
  await userEvent.hover(screen.getByRole("menuitem", { name: /字体大小/ }));
  return screen.findByRole("menuitem", { name: /^大/ });
}

/** 档位行的勾选图标（未选中档带隐藏类占位）。 */
function checkOf(item: HTMLElement): Element | null {
  return item.querySelector(".uw-menu-check");
}

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
  appearanceStore.set("system");
  appearanceStore.setFontSize("standard");
});

describe("AccountMenu", () => {
  it("浮窗头块显示头像、用户名、邮箱，快捷入口与外观行、退出登录分组齐备", async () => {
    renderMenu({ displayName: "冯工", hasOrg: true });
    const { identity, info } = await openMenu();
    const avatar = identity.querySelector(".uw-account-identity-avatar");
    expect(avatar).not.toBeNull();
    expect(avatar).toHaveTextContent("");
    expect(avatar?.querySelector("svg")).not.toBeNull();
    expect(document.querySelector(".uw-avatar")?.querySelector("svg")).not.toBeNull();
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
    expect(screen.getByRole("menuitem", { name: /^外观/ })).toBeInTheDocument();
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

  it("外观子菜单三行齐备：语言置灰、主题、字体大小", async () => {
    renderMenu({ displayName: "冯工" });
    await openMenu();
    await openAppearanceMenu();
    const language = screen.getByRole("menuitem", { name: /语言/ });
    expect(language).toHaveAttribute("aria-disabled", "true");
    expect(language).toHaveClass("ant-dropdown-menu-item-disabled");
    expect(language).toHaveTextContent("简体中文");
    expect(screen.getByRole("menuitem", { name: /^主题/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /字体大小/ })).toBeInTheDocument();
    // 子菜单弹层不是父面板后代：定宽作用域类必须挂到该层弹层根，漏挂会退回内容驱动宽度
    expect(document.querySelector(".ant-dropdown-menu-submenu-popup.uw-account-appearance")).not.toBeNull();
  });

  it("语言行置灰占位并以 Tooltip 说明即将上线", async () => {
    renderMenu({ displayName: "冯工" });
    await openMenu();
    await openAppearanceMenu();
    const language = screen.getByRole("menuitem", { name: /语言/ });
    const row = language.querySelector<HTMLElement>(".uw-menu-dim-row");
    expect(row).not.toBeNull();
    await userEvent.hover(row as HTMLElement);
    expect(await screen.findByText("即将上线")).toBeInTheDocument();
  });

  it("主题行右显当前主题名，点击开主题弹窗", async () => {
    appearanceStore.set("sea-sunset");
    renderMenu({ displayName: "冯工" });
    await openMenu();
    await openAppearanceMenu();
    const themeRow = screen.getByRole("menuitem", { name: /^主题/ });
    expect(themeRow).toHaveTextContent("海边落日");
    await userEvent.click(themeRow);
    const dialog = await screen.findByRole("dialog", { name: "主题" });
    expect(within(dialog).getByRole("radiogroup", { name: "壁纸" })).toBeInTheDocument();
    expect(within(dialog).getByRole("radiogroup", { name: "基础" })).toBeInTheDocument();
    expect(within(dialog).getByRole("radio", { name: "海边落日主题" })).toHaveAttribute("aria-checked", "true");
  });

  it("字号三级：三档带像素提示，当前档勾选", async () => {
    appearanceStore.setFontSize("standard");
    renderMenu({ displayName: "冯工" });
    await openMenu();
    await openFontSizeMenu();
    const small = screen.getByRole("menuitem", { name: /^小/ });
    const standard = screen.getByRole("menuitem", { name: /^标准/ });
    const large = screen.getByRole("menuitem", { name: /^大/ });
    expect(within(small).getByText("13px")).toBeInTheDocument();
    expect(within(standard).getByText("14px")).toBeInTheDocument();
    expect(within(large).getByText("16px")).toBeInTheDocument();
    expect(checkOf(standard)?.classList.contains("uw-menu-check-off")).toBe(false);
    expect(checkOf(small)?.classList.contains("uw-menu-check-off")).toBe(true);
    expect(checkOf(large)?.classList.contains("uw-menu-check-off")).toBe(true);
    expect(standard).toHaveAttribute("data-uw-current", "on");
    expect(small).not.toHaveAttribute("data-uw-current");
    // 三级弹层另挂作用域类（与二级各自定宽）
    expect(document.querySelector(".ant-dropdown-menu-submenu-popup.uw-account-font-size")).not.toBeNull();
  });

  it("字号行右显当前档；选档即生效并持久化", async () => {
    const { setFontSize } = renderMenu({ displayName: "冯工" });
    await openMenu();
    await openAppearanceMenu();
    expect(screen.getByRole("menuitem", { name: /字体大小/ })).toHaveTextContent("标准");
    await openFontSizeMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: /^大/ }));
    expect(appearanceStore.getFontSize()).toBe("large");
    await waitFor(() => expect(setFontSize).toHaveBeenCalledWith("large"));
    // 关闭重开：字号行右值跟随当前档
    await userEvent.click(screen.getByRole("button", { name: "账户菜单" }));
    await openAppearanceMenu();
    expect(screen.getByRole("menuitem", { name: /字体大小/ })).toHaveTextContent("大");
  });

  it("字号保存失败回滚到原档并提示", async () => {
    renderMenu({
      displayName: "冯工",
      setFontSize: vi.fn().mockRejectedValue(new Error("磁盘写入失败")),
    });
    await openMenu();
    await openFontSizeMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: /^大/ }));
    expect(appearanceStore.getFontSize()).toBe("standard");
    expect(await screen.findByText("字体大小保存失败，请稍后重试")).toBeInTheDocument();
  });

  it("触发行显示用户名，缺省回落邮箱", () => {
    const named = renderMenu({ displayName: "冯工" });
    expect(named.container.querySelector(".uw-account-name")).toHaveTextContent("冯工");
    named.unmount();
    const fallback = renderMenu({ email: "a@b.c" });
    expect(fallback.container.querySelector(".uw-account-name")).toHaveTextContent("a@b.c");
  });

  it("弹窗内基础卡即时切换并持久化", async () => {
    const { setAppearance } = renderMenu({ displayName: "冯工" });
    await openMenu();
    const dialog = await openThemeDialog();
    await userEvent.click(within(dialog).getByRole("radio", { name: "深色主题" }));
    expect(appearanceStore.get()).toBe("dark");
    await waitFor(() => expect(setAppearance).toHaveBeenCalledWith("dark"));
  });

  it("弹窗内选中卡标当前档；壁纸主题下基础三卡均不选中", async () => {
    appearanceStore.set("dark");
    renderMenu({ displayName: "冯工" });
    await openMenu();
    const dialog = await openThemeDialog();
    expect(within(dialog).getByRole("radio", { name: "深色主题" })).toHaveAttribute("aria-checked", "true");
    expect(within(dialog).getByRole("radio", { name: "浅色主题" })).toHaveAttribute("aria-checked", "false");
  });

  it("当前为壁纸主题时，浅色/深色/跟随系统三卡均不选中", async () => {
    appearanceStore.set("sea-sunset");
    renderMenu({ displayName: "冯工" });
    await openMenu();
    const dialog = await openThemeDialog();
    for (const name of ["浅色主题", "深色主题", "跟随系统主题"]) {
      expect(within(dialog).getByRole("radio", { name })).toHaveAttribute("aria-checked", "false");
    }
    expect(within(dialog).getByRole("radio", { name: "海边落日主题" })).toHaveAttribute("aria-checked", "true");
  });

  it("无组织时不显示我的组织", async () => {
    renderMenu({ hasOrg: false });
    await openMenu();
    expect(screen.queryByRole("menuitem", { name: "我的组织" })).toBeNull();
  });

  it("退出登录必须二次确认，成功后清会话并以 replace 跳转登录页", async () => {
    authStore.set({ accountId: "account-a", email: "user@example.com" });
    const { logout } = renderMenu();
    await openMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: "退出登录" }));
    const dialog = await screen.findByRole("dialog", { name: "确认退出登录" });
    expect(within(dialog).getByRole("button", { name: /退\s*出/ })).toHaveClass("ant-btn-dangerous");
    expect(within(dialog).getByRole("button", { name: /取\s*消/ })).toHaveFocus();
    expect(logout).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: /退\s*出/ }));
    await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
    expect(authStore.get()).toBeNull();
    expect(screen.getByTestId("loc")).toHaveTextContent("/login");
  });

  it("退出请求未完成时重复点击只执行一次", async () => {
    let finish!: (value: { logged_out: boolean; remote_confirmed: boolean }) => void;
    const logout = vi.fn(() => new Promise<{ logged_out: boolean; remote_confirmed: boolean }>(
      (resolve) => { finish = resolve; },
    ));
    renderMenu({ logout });
    await openMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: "退出登录" }));
    const confirm = await screen.findByRole("button", { name: /退\s*出/ });

    await userEvent.dblClick(confirm);

    expect(logout).toHaveBeenCalledTimes(1);
    finish({ logged_out: true, remote_confirmed: true });
  });

  it("退出失败保留当前登录态并允许重试", async () => {
    authStore.set({ accountId: "account-a", email: "user@example.com" });
    renderMenu({ logout: vi.fn().mockRejectedValue(new Error("disk denied")) });
    await openMenu();
    await userEvent.click(screen.getByRole("menuitem", { name: "退出登录" }));
    await userEvent.click(await screen.findByRole("button", { name: /退\s*出/ }));

    expect(await screen.findByText("退出失败，请稍后重试")).toBeInTheDocument();
    expect(authStore.get()?.accountId).toBe("account-a");
    expect(screen.getByText("确认退出登录")).toBeInTheDocument();
    expect(screen.getByTestId("loc")).toHaveTextContent(/^\/$/);
  });

  it("仅本次登录时头块保留弱化提示", async () => {
    renderMenu({ memoryOnly: true });
    const { info } = await openMenu();
    expect(info.getByText("仅本次登录有效，退出后需重新登录。")).toBeInTheDocument();
  });
});

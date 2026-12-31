// 专家市场页：市场列表、已安装徽标跳转我的能力、安装 IPC；不承担已安装管理动作。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import Experts from "../pages/Experts";
import type { AuthCallResult } from "../api";

const ok = (body: Record<string, unknown>): Promise<AuthCallResult> =>
  Promise.resolve({ status: 200, body });

const installCalls: string[] = [];

const uworkStub = {
  auth: {
    getAuthConfig: () => ok({}),
    requestCode: () => ok({}),
    register: () => ok({}),
    login: () => ok({}),
    restore: () => Promise.resolve({ account: null }),
    logout: () => Promise.resolve({ logged_out: true, remote_confirmed: true }),
    reset: () => ok({}),
    resetConfirm: () => ok({}),
  },
  app: { dataRoot: () => Promise.resolve("/tmp/uwork") },
  invite: {
    registerInvited: () => ok({}),
    accept: () => ok({}),
    onToken: () => () => {},
  },
  org: {
    me: () => ok({}),
    detail: () => ok({}),
    spaces: () => ok({}),
    createSpace: () => ok({}),
    leave: () => ok({}),
  },
  capabilities: {
    market: () => ok({}),
    installed: () => ok({}),
    install: () => ok({}),
    uninstall: () => ok({}),
  },
  experts: {
    market: () =>
      ok({ items: [
        { expert_id: "expertaaaa222", name: "公文专家", summary: "整理公文", definition_version: 3 },
        { expert_id: "expertbbbb333", name: "会议纪要专家", summary: "整理纪要", definition_version: 2 },
      ] }),
    installed: () =>
      ok({ experts: [{
        expert_id: "expertaaaa222", name: "公文专家", summary: "整理公文",
        definition_version: 3, status: "installed",
        bindings: [{ kind: "skill", capability_id: "skillaaaa222" }],
        authorization_statuses: [{ capability_id: "connaaaaa222", state: "pending" }],
      }] }),
    install: (expertId: string) => {
      installCalls.push(expertId);
      return ok({ expert_id: expertId, status: "installed",
                 authorization_statuses: [], backfilled: [] });
    },
    uninstall: () => ok({}),
    versionCheck: () => ok({ changes: [{ changed: true }] }),
  },
} as unknown as Window["uwork"];

function CurrentPath() {
  const location = useLocation();
  return <output data-testid="current-path">{location.pathname}{location.search}</output>;
}

function renderPage(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AntdApp>
          <CurrentPath />
          <Experts />
        </AntdApp>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Experts 专家市场页", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    installCalls.length = 0;
  });

  it("市场保留已安装徽标，但不渲染已安装区块或管理动作", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderPage();
    expect(await screen.findByText("公文专家")).toBeInTheDocument();
    const title = screen.getAllByTestId("card-title-button")[0];
    expect(title.closest(".ant-card-head-title")).toContainElement(title);
    const installedChip = screen.getByTestId("installed-expertaaaa222");
    expect(installedChip).toHaveTextContent("已安装");
    expect(installedChip).toHaveClass("uw-market-chip", "uw-market-chip-success");
    expect(installedChip).toHaveAttribute("href", "/settings/experts");
    expect(installedChip.closest("button")).toBeNull();
    // 已安装卡片只保留单一已安装态，不重复渲染禁用安装钮
    expect(screen.getAllByText("已安装")).toHaveLength(1);
    expect(within(screen.getByText("公文专家").closest(".ant-card") as HTMLElement)
      .queryByRole("button", { name: /安\s*装/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "已安装" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /停\s*用/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /移\s*除/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "检查定义更新" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "我的专家" })).toHaveAttribute("href", "/settings/experts");
  });

  it("已安装态点击跳转我的专家设置页，不打开详情弹窗", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderPage();
    fireEvent.click(await screen.findByTestId("installed-expertaaaa222"));
    expect(screen.getByTestId("current-path")).toHaveTextContent("/settings/experts");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("市场安装动作经 IPC", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderPage();
    expect(await screen.findByText("安装专家，快速复用专业能力。")).toBeInTheDocument();
    const card = (await screen.findByText("会议纪要专家")).closest(".ant-card") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: /安\s*装/ }));
    await waitFor(() => expect(installCalls).toEqual(["expertbbbb333"]));
  });

  it("市场为空时展示居中空态，无安装按钮", async () => {
    vi.stubGlobal("uwork", {
      ...uworkStub,
      experts: {
        ...uworkStub.experts,
        market: vi.fn(async () => ok({ items: [] })),
      },
    });
    renderPage();
    expect(await screen.findByText("暂无专家")).toBeInTheDocument();
    expect(screen.getByText("专家上架后会显示在这里")).toBeInTheDocument();
    expect(document.querySelector(".uw-page-fill .uw-page-content .uw-empty-state")).not.toBeNull();
    expect(document.querySelector(".uw-empty-state .uw-empty-art")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /安\s*装/ })).not.toBeInTheDocument();
  });

  it("安装 IPC 拒绝时给出错误提示且不产生未处理拒绝", async () => {
    vi.stubGlobal("uwork", {
      ...uworkStub,
      experts: {
        ...uworkStub.experts,
        install: vi.fn().mockRejectedValue(new Error("ipc down")),
      },
    });
    renderPage();
    const card = (await screen.findByText("会议纪要专家")).closest(".ant-card") as HTMLElement;
    fireEvent.click(within(card).getByRole("button", { name: /安\s*装/ }));
    expect(await screen.findByText("安装失败，请稍后重试")).toBeInTheDocument();
  });
});

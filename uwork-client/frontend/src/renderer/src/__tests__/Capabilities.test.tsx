// 能力市场页：类别筛选、四要素、已安装徽标跳转我的能力、组织授权与安装 IPC。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import Capabilities from "../pages/Capabilities";
import type { AuthCallResult } from "../api";

const ok = (body: Record<string, unknown>): Promise<AuthCallResult> =>
  Promise.resolve({ status: 200, body });

const marketItem = (id: string, kind: string, name: string) => ({
  capability_id: id,
  kind,
  publisher: "政务整理组",
  display_name: name,
  summary: "按著录规则整理扫描件",
  versions: [{ version: "1.2.0", archive_sha256: "a".repeat(64), published_at: null }],
});

const marketCalls: string[] = [];
const installCalls: { capability_id: string; version: string }[] = [];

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
    me: () =>
      ok({
        organization: { id: "orgaaaaa2222", name: "某局", status: "active" },
        role: "member",
        allowed_capability_ids: ["skillaaaa222", "pluginaa2222"],
      }),
    detail: () => ok({}),
    spaces: () => ok({}),
    createSpace: () => ok({}),
    leave: () => ok({}),
  },
  experts: {
    market: () => ok({}),
    installed: () => ok({}),
    install: () => ok({}),
    uninstall: () => ok({}),
    versionCheck: () => ok({}),
  },
  capabilities: {
    market: (kind: string) => {
      marketCalls.push(kind);
      const items =
        kind === "skill"
          ? [marketItem("skillaaaa222", "skill", "公文著录技能"),
             marketItem("skillbbbb333", "skill", "会议纪要技能")]
          : kind === "connector"
            ? [marketItem("connaaaaa222", "connector", "文档解析连接器")]
            : [marketItem("pluginaa2222", "plugin", "政务场景包")];
      return ok({ items });
    },
    installed: () =>
      ok({
        capabilities: [
          { capability_id: "skillaaaa222", kind: "skill", version: "1.2.0",
            origin: "marketplace", status: "installed",
            directory: "/data/capabilities/skills/skillaaaa222" },
        ],
      }),
    install: (item: { capability_id: string; version: string }) => {
      installCalls.push(item);
      return ok({ capability_id: item.capability_id, status: "installed" });
    },
    uninstall: () => ok({}),
  },
} as unknown as Window["uwork"];

function CurrentPath() {
  const location = useLocation();
  return <output data-testid="current-path">{location.pathname}{location.search}</output>;
}

function renderCapabilities(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <CurrentPath />
        <Capabilities />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Capabilities 市场页", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    marketCalls.length = 0;
    installCalls.length = 0;
  });

  it("默认插件类别，切换技能/连接器按 kind 拉取", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    expect(await screen.findByText("政务场景包")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "搜索能力" })).toBeInTheDocument();
    expect(marketCalls).toContain("plugin");
    fireEvent.click(screen.getByRole("radio", { name: /技\s*能/ }));
    expect(await screen.findByText("公文著录技能")).toBeInTheDocument();
    expect(marketCalls).toContain("skill");
    fireEvent.click(screen.getByRole("radio", { name: /连\s*接\s*器/ }));
    expect(await screen.findByText("文档解析连接器")).toBeInTheDocument();
    expect(marketCalls).toContain("connector");
  });

  it("市场不再提供已安装 Tab 或卸载动作", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    await screen.findByText("政务场景包");
    expect(screen.queryByRole("tab", { name: /已\s*安\s*装/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /已\s*安\s*装/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /卸\s*载/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "我的能力" })).toHaveAttribute("href", "/settings/capabilities");
  });

  it("卡片解剖：名称/摘要/发布者与版本元信息/类型 chip", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    await screen.findByText("政务场景包");
    const card = screen.getByTestId("market-card");
    const title = screen.getByTestId("card-title-button");
    expect(card).toContainElement(title);
    expect(screen.getByText("按著录规则整理扫描件")).toBeInTheDocument();
    expect(screen.getByText("发布者：政务整理组 · v1.2.0")).toBeInTheDocument();
    expect(screen.getByText("v1.2.0")).toBeInTheDocument();
    expect(card).toHaveTextContent("插件");
  });

  it("已安装徽标点击跳转我的能力，不在市场内打开管理详情", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    fireEvent.click(screen.getByRole("radio", { name: /技\s*能/ }));
    await screen.findByText("会议纪要技能");
    fireEvent.click(screen.getByTestId("installed-skillaaaa222"));
    expect(screen.getByTestId("current-path")).toHaveTextContent("/settings/capabilities");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("BV-5：组织白名单外组织未授权且安装禁用，白名单内可安装", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    fireEvent.click(screen.getByRole("radio", { name: /技\s*能/ }));
    await screen.findByText("会议纪要技能");
    expect(screen.getAllByText("组织未授权").length).toBeGreaterThan(0);
    expect(screen.getByText("安装需组织管理员授权")).toBeInTheDocument();
    const installButtons = screen.getAllByRole("button", { name: /安\s*装|已\s*安\s*装/ });
    expect(installButtons.some((button) => button.hasAttribute("disabled"))).toBe(true);
    expect(screen.getAllByText("已安装").length).toBeGreaterThan(0);
  });

  it("安装动作经 IPC 编排（主进程下载＋内核安装）", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    await screen.findByText("政务场景包");
    const installButton = screen.getByRole("button", { name: /安\s*装/ });
    expect(installButton).not.toBeDisabled();
    fireEvent.click(installButton);
    await waitFor(() => expect(installCalls).toHaveLength(1));
    expect(installCalls[0]).toEqual({
      capability_id: "pluginaa2222",
      version: "1.2.0",
      archive_sha256: "a".repeat(64),
    });
  });
});

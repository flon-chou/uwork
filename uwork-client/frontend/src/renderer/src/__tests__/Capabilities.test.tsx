// T-b03 能力市场页组件测试（Q-4 vitest 基建；BV-5 判据）：
// 三 Tab 切换（kind 查询参数）、四要素渲染（名称/摘要/发布者/版本）、
// 已安装徽标（点击弹安装详情）、组织白名单外「组织未授权」＋安装按钮禁用并说明、
// 安装动作经 IPC 编排（下载＋内核安装在主进程，渲染层只触发）。

import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {fireEvent, render, screen, waitFor} from "@testing-library/react";
import {MemoryRouter} from "react-router";
import {afterEach, describe, expect, it, vi} from "vitest";
import Capabilities from "../pages/Capabilities";
import type {AuthCallResult} from "../api";

const ok = (body: Record<string, unknown>): Promise<AuthCallResult> =>
  Promise.resolve({status: 200, body});

const marketItem = (id: string, kind: string, name: string) => ({
  capability_id: id,
  kind,
  publisher: "政务整理组",
  display_name: name,
  summary: "按著录规则整理扫描件",
  versions: [{version: "1.2.0", archive_sha256: "a".repeat(64), published_at: null}],
});

const marketCalls: string[] = [];
const installCalls: {capability_id: string; version: string}[] = [];

const uworkStub = {
  auth: {
    getAuthConfig: () => ok({}),
    requestCode: () => ok({}),
    register: () => ok({}),
    login: () => ok({}),
    restore: () => Promise.resolve({account: null}),
    logout: () => Promise.resolve({logged_out: true, remote_confirmed: true}),
    reset: () => ok({}),
    resetConfirm: () => ok({}),
  },
  app: {dataRoot: () => Promise.resolve("/tmp/uwork")},
  invite: {
    registerInvited: () => ok({}),
    accept: () => ok({}),
    onToken: () => () => {},
  },
  migration: {
    scan: () => ok({}),
    import: () => ok({}),
  },
  org: {
    me: () =>
      ok({
        organization: {id: "orgaaaaa2222", name: "某局", status: "active"},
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
      return ok({items});
    },
    installed: () =>
      ok({
        capabilities: [
          {capability_id: "skillaaaa222", kind: "skill", version: "1.2.0",
           origin: "marketplace", status: "installed",
           directory: "/data/capabilities/skills/skillaaaa222"},
        ],
      }),
    install: (item: {capability_id: string; version: string}) => {
      installCalls.push(item);
      return ok({capability_id: item.capability_id, status: "installed"});
    },
    uninstall: () => ok({}),
  },
} as unknown as Window["uwork"];

function renderPage(): void {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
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

  it("默认插件 Tab，切换技能/连接器按 kind 拉取（§3.17 ?kind=）", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderPage();
    expect(await screen.findByText("政务场景包")).toBeInTheDocument();
    expect(marketCalls).toContain("plugin");
    fireEvent.click(screen.getByRole("tab", {name: /技\s*能/}));
    expect(await screen.findByText("公文著录技能")).toBeInTheDocument();
    expect(marketCalls).toContain("skill");
    fireEvent.click(screen.getByRole("tab", {name: /连\s*接\s*器/}));
    expect(await screen.findByText("文档解析连接器")).toBeInTheDocument();
    expect(marketCalls).toContain("connector");
  });

  it("卡片四要素渲染：名称/摘要/发布者/版本", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderPage();
    await screen.findByText("政务场景包");
    expect(screen.getByText("按著录规则整理扫描件")).toBeInTheDocument();
    expect(screen.getByText("发布者：政务整理组")).toBeInTheDocument();
    expect(screen.getByText("版本：1.2.0")).toBeInTheDocument();
  });

  it("已安装徽标：点击弹出安装详情（跳转已装管理面入口）", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderPage();
    fireEvent.click(screen.getByRole("tab", {name: /技\s*能/}));
    await screen.findByText("会议纪要技能");
    const badge = screen.getByTestId("installed-skillaaaa222");
    expect(screen.getAllByText("已安装").length).toBeGreaterThan(0);
    fireEvent.click(badge);
    expect(await screen.findByText("来源：能力市场")).toBeInTheDocument();
    expect(screen.getAllByText("版本：1.2.0").length).toBeGreaterThan(0);
  });

  it("BV-5：组织白名单外「组织未授权」＋安装按钮禁用并说明；白名单内可安装", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderPage();
    fireEvent.click(screen.getByRole("tab", {name: /技\s*能/}));
    await screen.findByText("会议纪要技能");
    // 白名单外：skillbbbb333
    expect(screen.getAllByText("组织未授权").length).toBeGreaterThan(0);
    expect(screen.getByText("安装需组织管理员授权")).toBeInTheDocument();
    const installButtons = screen.getAllByRole("button", {name: /安\s*装|已\s*安\s*装/});
    // 未授权项的安装按钮禁用；已装项显示已安装态（不再可装）
    expect(installButtons.some((button) => button.hasAttribute("disabled"))).toBe(true);
    expect(screen.getAllByText("已安装").length).toBeGreaterThan(0);
  });

  it("已安装清单读取失败时显示失败与重试，不伪装成空态", async () => {
    vi.stubGlobal("uwork", {
      ...uworkStub,
      capabilities: {
        ...uworkStub.capabilities,
        installed: () => Promise.resolve({ status: 503, body: { detail: "内核不可达" } }),
      },
    });
    renderPage();
    fireEvent.click(screen.getByRole("tab", {name: /已\s*安\s*装/}));
    expect(await screen.findByRole("alert")).toHaveTextContent("本地能力清单读取失败");
    expect(screen.queryByText("暂无内容")).not.toBeInTheDocument();
  });

  it("安装动作经 IPC 编排（主进程下载＋内核安装）", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderPage();
    await screen.findByText("政务场景包");
    const installButton = screen.getByRole("button", {name: /安\s*装/});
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

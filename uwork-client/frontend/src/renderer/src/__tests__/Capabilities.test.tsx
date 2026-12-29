// 能力市场发现页（2026-12-25 版式整改轮）：
// 三类型 Tab、Hero 与页面级动作、分类 chips 筛选、分区行列表与「查看更多」、
// 行内动作矩阵（安装／更新／已安装／组织未授权）、安装 IPC 编排。
// 说明：「最新上架」与分类分区存在条目重叠（参考版式同），断言按出现次数取多元素查询。

import { readFileSync } from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import Capabilities from "../pages/Capabilities";
import type { AuthCallResult } from "../api";

const ok = (body: Record<string, unknown>): Promise<AuthCallResult> =>
  Promise.resolve({ status: 200, body });

const marketItem = (id: string, kind: string, name: string, extra: Record<string, unknown> = {}) => ({
  capability_id: id,
  kind,
  publisher: "政务整理组",
  display_name: name,
  summary: "按著录规则整理扫描件",
  versions: [{ version: "1.2.0", archive_sha256: "a".repeat(64), published_at: null }],
  ...extra,
});

const categories = [
  { code: "product-design", label: "产品设计", sort_order: 1 },
  { code: "engineering", label: "技术工程", sort_order: 2 },
];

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
    acceptInvited: () => ok({}),
    onToken: () => () => {},
  },
  org: {
    me: () =>
      ok({
        organization: { id: "orgaaaaa2222", name: "某局", status: "active" },
        role: "member",
        allowed_capability_ids: ["skillaaaa222", "pluginaa2222", "skillcccc444"],
      }),
    detail: () => ok({}),
    spaces: () => ok({}),
    createSpace: () => ok({}),
    leaveSpace: () => ok({}),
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
          ? [
            marketItem("skillaaaa222", "skill", "公文著录技能", { category_code: "product-design" }),
            marketItem("skillbbbb333", "skill", "会议纪要技能", { category_code: "product-design" }),
            marketItem("skillcccc444", "skill", "档案归整技能", { category_code: "engineering" }),
          ]
          : kind === "connector"
            ? [marketItem("connaaaaa222", "connector", "文档解析连接器")]
            : [marketItem("pluginaa2222", "plugin", "政务场景包")];
      return ok({ items });
    },
    marketCategories: (kind: string) =>
      ok({ categories: kind === "connector" ? [] : categories }),
    installed: () =>
      ok({
        capabilities: [
          { capability_id: "skillaaaa222", kind: "skill", version: "1.0.0",
            origin: "marketplace", status: "installed",
            directory: "/data/capabilities/skills/skillaaaa222" },
        ],
      }),
    install: (item: { capability_id: string; version: string }) => {
      installCalls.push(item);
      return ok({ capability_id: item.capability_id, status: "installed" });
    },
    custom: () => ok({ capability_id: "connaaaaa222" }),
    uninstall: () => ok({}),
    setEnabled: () => ok({}),
    iconDataUrl: () => Promise.resolve(null),
    secrets: {
      list: () => ok({ connectors: [] }),
      set: () => ok({}),
      revoke: () => ok({}),
    },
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

describe("能力市场发现页", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    marketCalls.length = 0;
    installCalls.length = 0;
  });

  it("默认插件类别，切换技能/连接器按 kind 拉取并切换添加动作", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    expect((await screen.findAllByText("政务场景包")).length).toBeGreaterThan(0);
    expect(marketCalls).toContain("plugin");
    expect(screen.getByRole("heading", { level: 1, name: "能力市场" })).toBeInTheDocument();
    expect(screen.getByText("插件 · 技能 · 连接器")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "我的能力" })).toHaveAttribute(
      "href",
      "/settings/capabilities",
    );
    expect(screen.getByRole("button", { name: /添\s*加插件/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "技能" }));
    expect((await screen.findAllByText("公文著录技能")).length).toBeGreaterThan(0);
    expect(marketCalls).toContain("skill");
    expect(screen.getByRole("tab", { name: "技能" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: /添\s*加技能/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "连接器" }));
    expect((await screen.findAllByText("文档解析连接器")).length).toBeGreaterThan(0);
    expect(marketCalls).toContain("connector");
    expect(screen.getByRole("button", { name: /添\s*加连接器/ })).toBeInTheDocument();
  });

  it("页面不做营销横幅与页脚说明句（与其余页同形制）", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    await screen.findAllByText("政务场景包");
    expect(screen.queryByText(/发现 UWork/)).not.toBeInTheDocument();
    expect(screen.queryByText(/能力来自能力市场/)).not.toBeInTheDocument();
  });

  it("添加动作按 kind 分流：插件/技能深链导入并预选 kind", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    await screen.findAllByText("政务场景包");
    fireEvent.click(screen.getByRole("button", { name: /添\s*加插件/ }));
    expect(screen.getByTestId("current-path"))
      .toHaveTextContent("/settings/capabilities?import=1&kind=plugin");

    fireEvent.click(screen.getByRole("tab", { name: "技能" }));
    await screen.findAllByText("公文著录技能");
    fireEvent.click(screen.getByRole("button", { name: /添\s*加技能/ }));
    expect(screen.getByTestId("current-path"))
      .toHaveTextContent("/settings/capabilities?import=1&kind=skill");
  });

  it("连接器添加动作打开手动 MCP 注册表单", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    fireEvent.click(screen.getByRole("tab", { name: "连接器" }));
    await screen.findAllByText("文档解析连接器");
    fireEvent.click(screen.getByRole("button", { name: /添\s*加连接器/ }));
    expect(await screen.findByRole("dialog", { name: "注册连接器" })).toBeInTheDocument();
    expect(screen.getByLabelText("展示名称")).toBeInTheDocument();
  });

  it("分类 chips 按分类筛选分区", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    fireEvent.click(screen.getByRole("tab", { name: "技能" }));
    await screen.findAllByText("公文著录技能");
    expect(screen.getByRole("button", { name: "产品设计" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "技术工程" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "技术工程" }));
    expect((await screen.findAllByText("档案归整技能")).length).toBeGreaterThan(0);
    expect(screen.queryByText("公文著录技能")).not.toBeInTheDocument();
  });

  it("已安装条目显示已安装标记；落后版本给更新动作并走安装 IPC", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    fireEvent.click(screen.getByRole("tab", { name: "技能" }));
    await screen.findAllByText("公文著录技能");
    expect(screen.getAllByText("已安装").length).toBeGreaterThan(0);
    const updateButton = screen.getAllByRole("button", { name: /更\s*新/ })[0];
    expect(updateButton).toBeInTheDocument();
    expect(updateButton).toHaveClass("ant-btn-sm", "ant-btn-text");
    fireEvent.click(updateButton);
    await waitFor(() => expect(installCalls).toHaveLength(1));
    expect(installCalls[0]).toEqual({
      capability_id: "skillaaaa222",
      version: "1.2.0",
      archive_sha256: "a".repeat(64),
    });
  });

  it("组织未授权：安装禁用", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    fireEvent.click(screen.getByRole("tab", { name: "技能" }));
    await screen.findAllByText("会议纪要技能");
    const installButtons = screen.getAllByRole("button", { name: /^安\s*装$/ });
    expect(installButtons.length).toBeGreaterThan(0);
    expect(installButtons.some((button) => button.hasAttribute("disabled"))).toBe(true);
    // 卡片安装按钮统一行内小尺寸＋下载图标（禁用态同样）
    for (const button of installButtons) {
      expect(button).toHaveClass("ant-btn-sm", "ant-btn-text");
      expect(button.querySelector(".anticon-download")).not.toBeNull();
    }
  });

  it("搜索按名称与说明过滤并给清除动作", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    fireEvent.click(screen.getByRole("tab", { name: "技能" }));
    await screen.findAllByText("公文著录技能");
    fireEvent.change(screen.getByRole("textbox", { name: "搜索能力" }), {
      target: { value: "档案归整" },
    });
    expect((await screen.findAllByText("档案归整技能")).length).toBeGreaterThan(0);
    expect(screen.queryByText("公文著录技能")).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "搜索能力" }), {
      target: { value: "不存在的名称" },
    });
    expect(await screen.findByText("没有匹配的能力")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
    expect((await screen.findAllByText("公文著录技能")).length).toBeGreaterThan(0);
  });

  it("插件/连接器空分类（分类字典为空）时条目收敛未分类平铺，不单列最新上架", async () => {
    vi.stubGlobal("uwork", {
      ...uworkStub,
      capabilities: {
        ...uworkStub.capabilities,
        market: (kind: string) => {
          marketCalls.push(kind);
          return ok({
            items: [marketItem("connaaaaa222", "connector", "文档解析连接器", {
              category_code: "legacy-category",
            })],
          });
        },
        marketCategories: () => ok({ categories: [] }),
      },
    } as unknown as Window["uwork"]);
    renderCapabilities();
    fireEvent.click(screen.getByRole("tab", { name: "连接器" }));
    expect((await screen.findAllByText("文档解析连接器")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { name: "最新上架" })).not.toBeInTheDocument();
    expect(screen.queryByText("未分类")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "按分类筛选" })).not.toBeInTheDocument();
  });

  it("类型 Tab 等宽（固定宽 token 单源）且分区 token 有定义", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    await screen.findAllByText("政务场景包");
    expect(screen.getAllByRole("tab")).toHaveLength(3);
    const recipes = readFileSync(
      path.join(process.cwd(), "src/renderer/src/theme/recipes.css"),
      "utf8",
    );
    const tokens = readFileSync(
      path.join(process.cwd(), "src/renderer/src/theme/tokens.css"),
      "utf8",
    );
    expect(tokens).toMatch(/--uw-market-tab-width:\s*\d+px;/);
    expect(recipes).toMatch(
      /\.uw-market-tab\s*\{[^}]*width:\s*var\(--uw-market-tab-width\)/s,
    );
    expect(tokens).toMatch(/--uw-space-5:\s*\d+px;/);
  });

  it("分区条数超过默认条数时给「查看更多」展开", async () => {
    const many = Array.from({ length: 8 }, (_, index) =>
      marketItem(`skillbulk00${index}`, "skill", `批量技能${index}`));
    vi.stubGlobal("uwork", {
      ...uworkStub,
      capabilities: {
        ...uworkStub.capabilities,
        market: () => ok({ items: many }),
      },
    } as unknown as Window["uwork"]);
    renderCapabilities();
    fireEvent.click(screen.getByRole("tab", { name: "技能" }));
    await screen.findAllByText("批量技能0");
    expect(screen.getAllByText(/批量技能/)).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "查看更多" }));
    expect(screen.getAllByText(/批量技能/)).toHaveLength(8);
  });
});
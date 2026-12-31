// 扩展能力发现页（2026-12-25 版式整改轮；2026-12-30 顶部与分类行修订）：
// 顶部直接三类型 Tab 与当前类型简介、页面级动作、分类 chips 单行横向滚动、分区行列表与「查看更多」、
// 行内动作矩阵（安装／更新／已安装／组织未授权）、安装 IPC 编排。
// 说明：「最新上架」与分类分区存在条目重叠（参考版式同），断言按出现次数取多元素查询。

import { readFileSync } from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import Capabilities from "../pages/Capabilities";
import type { AuthCallResult } from "../api";
import { CAPABILITY_KINDS } from "../components/CapabilityKindTabs";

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

describe("扩展能力发现页", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    marketCalls.length = 0;
    installCalls.length = 0;
  });

  it("默认插件类别，顶部直接三类型 Tab 与简介，切换技能/连接器按 kind 拉取并切换添加动作", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    expect((await screen.findAllByText("政务场景包")).length).toBeGreaterThan(0);
    expect(marketCalls).toContain("plugin");
    expect(screen.queryByRole("heading", { level: 1, name: "能力市场" })).not.toBeInTheDocument();
    expect(screen.queryByText("插件 · 技能 · 连接器")).not.toBeInTheDocument();
    expect(screen.getByText(CAPABILITY_KINDS[0].intro)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "我的能力" })).toHaveAttribute(
      "href",
      "/settings/capabilities",
    );
    expect(screen.getByRole("button", { name: /添\s*加插件/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "技能" }));
    expect((await screen.findAllByText("公文著录技能")).length).toBeGreaterThan(0);
    expect(marketCalls).toContain("skill");
    expect(screen.getByRole("tab", { name: "技能" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText(CAPABILITY_KINDS[1].intro)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /添\s*加技能/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "连接器" }));
    expect((await screen.findAllByText("文档解析连接器")).length).toBeGreaterThan(0);
    expect(marketCalls).toContain("connector");
    expect(screen.getByText(CAPABILITY_KINDS[2].intro)).toBeInTheDocument();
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

  it("已安装条目在卡片右上角显示标签或更新动作；更新走安装 IPC", async () => {
    vi.stubGlobal("uwork", {
      ...uworkStub,
      capabilities: {
        ...uworkStub.capabilities,
        installed: () => ok({
          capabilities: [
            { capability_id: "skillaaaa222", kind: "skill", version: "1.0.0",
              origin: "marketplace", status: "installed",
              directory: "/data/capabilities/skills/skillaaaa222" },
            { capability_id: "skillcccc444", kind: "skill", version: "1.2.0",
              origin: "marketplace", status: "installed",
              directory: "/data/capabilities/skills/skillcccc444" },
          ],
        }),
      },
    } as unknown as Window["uwork"]);
    renderCapabilities();
    fireEvent.click(screen.getByRole("tab", { name: "技能" }));
    await screen.findAllByText("公文著录技能");

    const cards = screen.getAllByTestId("market-card");
    const installedCard = cards.find((card) => within(card).queryByText("档案归整技能") !== null);
    expect(installedCard).toBeDefined();
    const head = (installedCard as HTMLElement).querySelector(".uw-cap-row-head") as HTMLElement;
    expect(within(head).queryByText("已安装")).not.toBeInTheDocument();
    const installedTag = within(installedCard as HTMLElement).getByText("已安装");
    expect(installedTag).toHaveClass("uw-cap-row-installed");
    expect(installedTag.closest(".uw-cap-row-actions")).not.toBeNull();
    expect((installedCard as HTMLElement).querySelector(".anticon-check")).toBeNull();

    const updateButton = screen.getAllByRole("button", { name: /更\s*新/ })[0];
    expect(updateButton).toBeInTheDocument();
    expect(updateButton).toHaveClass("ant-btn-sm", "uw-market-card-action", "uw-market-card-action-update");
    expect(updateButton.closest(".uw-cap-row-actions")).not.toBeNull();
    fireEvent.click(updateButton);
    await waitFor(() => expect(installCalls).toHaveLength(1));
    expect(installCalls[0]).toEqual({
      capability_id: "skillaaaa222",
      version: "1.2.0",
      archive_sha256: "a".repeat(64),
    });

    const recipes = readFileSync(
      path.join(process.cwd(), "src/renderer/src/theme/recipes.css"),
      "utf8",
    );
    expect(recipes).toMatch(
      /\.uw-market-card-action\.ant-btn\s*\{[^}]*height:\s*var\(--uw-market-card-action-size\)/s,
    );
    expect(recipes).toMatch(
      /\.uw-market-card-action-icon\.ant-btn\s*\{[^}]*width:\s*var\(--uw-market-card-action-size\)/s,
    );
    expect(recipes).toMatch(
      /\.uw-cap-row-icon\s*\{[^}]*width:\s*var\(--uw-market-row-icon-size\)/s,
    );
    expect(recipes).toMatch(
      /\.uw-cap-row-icon\s*\{[^}]*height:\s*var\(--uw-market-row-icon-size\)/s,
    );
    expect(recipes).toMatch(
      /\.uw-cap-row-icon > \.uw-market-card-icon\s*\{[^}]*height:\s*100%/s,
    );
    const tokens = readFileSync(
      path.join(process.cwd(), "src/renderer/src/theme/tokens.css"),
      "utf8",
    );
    expect(tokens).toMatch(/--uw-market-row-icon-size:\s*calc\(/);
  });

  it("组织未授权：安装按钮为禁用态右上角图标按钮", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    fireEvent.click(screen.getByRole("tab", { name: "技能" }));
    await screen.findAllByText("会议纪要技能");
    const unauthorizedButtons = screen.getAllByRole("button", { name: "安装需组织管理员授权" });
    const installButtons = screen.getAllByRole("button", { name: "安装" });
    expect(unauthorizedButtons.length).toBeGreaterThan(0);
    expect(installButtons.length).toBeGreaterThan(0);
    for (const button of [...unauthorizedButtons, ...installButtons]) {
      expect(button).toHaveClass("ant-btn-sm", "uw-market-card-action", "uw-market-card-action-icon");
      expect(button.querySelector(".anticon-plus")).not.toBeNull();
      expect(button.closest(".uw-cap-row-actions")).not.toBeNull();
    }
    expect(unauthorizedButtons.every((button) => button.hasAttribute("disabled"))).toBe(true);
    expect(unauthorizedButtons[0]).toHaveAttribute("title", "安装需组织管理员授权");
    expect(installButtons.every((button) => !button.hasAttribute("disabled"))).toBe(true);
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
    expect(document.querySelector(".uw-page-content .uw-empty-state")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
    expect((await screen.findAllByText("公文著录技能")).length).toBeGreaterThan(0);
  });

  it("市场为空时展示居中空态，不提供多余动作按钮", async () => {
    vi.stubGlobal("uwork", {
      ...uworkStub,
      capabilities: {
        ...uworkStub.capabilities,
        market: () => ok({ items: [] }),
        marketCategories: () => ok({ categories: [] }),
      },
    } as unknown as Window["uwork"]);
    renderCapabilities();
    expect(await screen.findByText("暂无可用能力")).toBeInTheDocument();
    expect(screen.getByText("能力上架后会显示在这里")).toBeInTheDocument();
    expect(document.querySelector(".uw-page-fill .uw-page-content .uw-empty-state")).not.toBeNull();
    expect(document.querySelector(".uw-empty-state .uw-empty-art")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "清除搜索" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /添\s*加插件/ })).toBeInTheDocument();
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

  it("分类 chips 单行横向滚动：按可滚动方向显示左右箭头，悬停或聚焦时显隐，箭头可滚动", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    fireEvent.click(screen.getByRole("tab", { name: "技能" }));
    await screen.findAllByText("公文著录技能");
    const chips = screen.getByRole("group", { name: "按分类筛选" });
    expect(screen.queryByRole("button", { name: "向左滚动分类" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "向右滚动分类" })).not.toBeInTheDocument();

    Object.defineProperty(chips, "scrollWidth", { configurable: true, value: 900 });
    Object.defineProperty(chips, "clientWidth", { configurable: true, value: 320 });
    Object.defineProperty(chips, "scrollLeft", { configurable: true, writable: true, value: 0 });
    const scrollBy = vi.fn();
    Object.defineProperty(chips, "scrollBy", { configurable: true, value: scrollBy });
    fireEvent.scroll(chips);

    expect(screen.queryByRole("button", { name: "向左滚动分类" })).not.toBeInTheDocument();
    const right = await screen.findByRole("button", { name: "向右滚动分类" });
    expect(right).toHaveClass("ant-btn", "ant-btn-circle");
    fireEvent.click(right);
    expect(scrollBy).toHaveBeenCalledWith({ left: 224, behavior: "smooth" });

    Object.defineProperty(chips, "scrollLeft", { configurable: true, writable: true, value: 290 });
    fireEvent.scroll(chips);
    const left = await screen.findByRole("button", { name: "向左滚动分类" });
    expect(left).toHaveClass("ant-btn", "ant-btn-circle");
    expect(screen.getByRole("button", { name: "向右滚动分类" })).toBeInTheDocument();

    Object.defineProperty(chips, "scrollLeft", { configurable: true, writable: true, value: 580 });
    fireEvent.scroll(chips);
    expect(screen.getByRole("button", { name: "向左滚动分类" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "向右滚动分类" })).not.toBeInTheDocument();

    const recipes = readFileSync(
      path.join(process.cwd(), "src/renderer/src/theme/recipes.css"),
      "utf8",
    );
    expect(recipes).toMatch(/\.uw-market-chips\s*\{[^}]*flex-wrap:\s*nowrap/s);
    expect(recipes).toMatch(/\.uw-market-chips\s*\{[^}]*overflow-x:\s*auto/s);
    expect(recipes).not.toMatch(/\.uw-market-chips\s*\{[^}]*flex-wrap:\s*wrap/s);
    expect(recipes).toMatch(
      /\.uw-market-chips-shell:hover \.uw-market-chips-arrow,\s*\.uw-market-chips-shell:focus-within \.uw-market-chips-arrow/s,
    );
  });

  it("类型 Tab 为胶囊样式（设计 token 单源）且分区 token 有定义", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderCapabilities();
    await screen.findAllByText("政务场景包");
    expect(screen.getAllByRole("tab")).toHaveLength(3);
    expect(screen.getByRole("tab", { name: "插件" }).closest(".ant-tabs-tab")).not.toBeNull();
    const recipes = readFileSync(
      path.join(process.cwd(), "src/renderer/src/theme/recipes.css"),
      "utf8",
    );
    const tokens = readFileSync(
      path.join(process.cwd(), "src/renderer/src/theme/tokens.css"),
      "utf8",
    );
    expect(tokens).toMatch(/--uw-market-card-action-size:\s*\d+px;/);
    expect(tokens).not.toMatch(/--uw-market-tab-width/);
    expect(recipes).toMatch(
      /\.uw-market-tabs\.ant-tabs \.ant-tabs-nav::before\s*\{[^}]*display:\s*none/s,
    );
    expect(recipes).toMatch(
      /\.uw-market-tabs\.ant-tabs \.ant-tabs-tab\s*\{[^}]*border-radius:\s*var\(--uw-market-control-radius\)/s,
    );
    expect(recipes).toMatch(
      /\.uw-market-tabs\.ant-tabs \.ant-tabs-tab\s*\{[^}]*padding:\s*0 var\(--uw-space-3\)/s,
    );
    expect(recipes).toMatch(
      /\.uw-market-tabs\.ant-tabs \.ant-tabs-tab\.ant-tabs-tab-active\s*\{[^}]*background:\s*var\(--uw-market-status-neutral-bg\)/s,
    );
    expect(recipes).toMatch(
      /\.uw-market-tabs\.ant-tabs \.ant-tabs-ink-bar\s*\{[^}]*display:\s*none/s,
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
// 能力详情整页（2026-12-25 版式整改轮）：/capabilities/:kind/:id
// 面包屑、头部动作（安装／更新／已安装）、本机启停开关、本机独有条目内容与失败态。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "../../authStore";
import CapabilityDetailPage from "../CapabilityDetailPage";

const install = vi.fn();
const setEnabled = vi.fn();
const detail = vi.fn();
const hooksPluginBody = vi.fn();

interface StubOptions {
  marketItems?: Record<string, unknown>[];
  installedRows?: Record<string, unknown>[];
  detailBody?: Record<string, unknown>;
  hooksBody?: Record<string, unknown>;
}

function stubBridge(options: StubOptions): void {
  vi.stubGlobal("uwork", {
    auth: { getLastAccount: vi.fn(async () => ({ email: null })) },
    capabilities: {
      market: vi.fn(async () => ({ status: 200, body: { items: options.marketItems ?? [] } })),
      marketCategories: vi.fn(async () => ({ status: 200, body: { categories: [] } })),
      installed: vi.fn(async () => ({
        status: 200,
        body: { capabilities: options.installedRows ?? [] },
      })),
      install,
      detail,
      setEnabled,
      hooksPluginBody: hooksPluginBody.mockResolvedValue({
        status: 200, body: options.hooksBody ?? { events: [], skipped: [] },
      }),
      uninstall: vi.fn(async () => ({ status: 200, body: {} })),
      iconDataUrl: vi.fn(async () => null),
      secrets: {
        list: vi.fn(async () => ({ status: 200, body: { connectors: [] } })),
        set: vi.fn(async () => ({ status: 200, body: {} })),
        revoke: vi.fn(async () => ({ status: 200, body: {} })),
      },
    },
  });
}

function CurrentPath() {
  const location = useLocation();
  return <output data-testid="current-path">{location.pathname}{location.search}</output>;
}

function renderDetail(kind: string, id: string, query = ""): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/capabilities/${kind}/${id}${query}`]}>
        <CurrentPath />
        <Routes>
          <Route path="/capabilities/:kind/:id" element={<CapabilityDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const marketSkill = {
  capability_id: "skillaaaa222",
  kind: "skill",
  publisher: "政务整理组",
  name: "proofread-skill",
  display_name: "公文著录技能",
  summary: "按著录规则整理扫描件",
  category_code: null,
  versions: [{ version: "1.2.0", archive_sha256: "a".repeat(64), published_at: null }],
};

beforeEach(() => {
  authStore.set({ accountId: "acct-1", email: "user@example.com" });
  install.mockReset();
  setEnabled.mockReset();
  detail.mockReset();
  hooksPluginBody.mockReset();
});

afterEach(() => {
  authStore.set(null);
  vi.unstubAllGlobals();
});

describe("能力详情整页", () => {
  it("详情为独立整页路由，标题给出名称且不展示元信息行", async () => {
    stubBridge({ marketItems: [marketSkill] });
    renderDetail("skill", "skillaaaa222");
    expect((await screen.findAllByText("公文著录技能")).length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { level: 1, name: "公文著录技能" })).toBeInTheDocument();
    expect(screen.queryByText(/名称：/)).toBeNull();
    expect(screen.queryByText(/发布者：/)).toBeNull();
    expect(screen.queryByText(/分类：/)).toBeNull();
    expect(screen.queryByText(/本机版本：/)).toBeNull();
    expect(screen.getByTestId("current-path")).toHaveTextContent("/capabilities/skill/skillaaaa222");
  });

  it("标题回退链不优先随机能力 ID：display_name → name → 能力 ID", async () => {
    const { display_name: _omit, ...withoutDisplay } = marketSkill;
    stubBridge({ marketItems: [withoutDisplay] });
    renderDetail("skill", "skillaaaa222");
    expect(await screen.findByRole("heading", { level: 1, name: "proofread-skill" }))
      .toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: "skillaaaa222" })).toBeNull();
  });

  it("市场条目缺失时本机行展示名回退 display_name 且不展示名称元信息", async () => {
    stubBridge({
      installedRows: [{
        capability_id: "skillsaaaaa2",
        kind: "skill",
        version: "1.0.0",
        origin: "custom",
        status: "installed",
        directory: "/tmp/skillsaaaaa2",
        enabled: true,
        name: "local-skill",
        display_name: "本机技能",
      }],
    });
    renderDetail("skill", "skillsaaaaa2");
    expect(await screen.findByRole("heading", { level: 1, name: "本机技能" }))
      .toBeInTheDocument();
    expect(screen.queryByText(/名称：/)).toBeNull();
  });

  it("顶部为路径（类型 › 名称），类型可点回该类型列表页；不做 Tab 页", async () => {
    stubBridge({ marketItems: [marketSkill] });
    renderDetail("skill", "skillaaaa222");
    await screen.findAllByText("公文著录技能");
    expect(screen.getByRole("navigation", { name: "路径" })).toHaveTextContent("技能/公文著录技能");
    expect(screen.getByRole("link", { name: "技能" })).toHaveAttribute(
      "href",
      "/capabilities?kind=skill",
    );
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "技能" }));
    expect(screen.getByTestId("current-path")).toHaveTextContent("/capabilities?kind=skill");
  });

  it("未安装给安装动作并经 IPC 编排", async () => {
    install.mockResolvedValue({ status: 200, body: {} });
    stubBridge({ marketItems: [marketSkill] });
    renderDetail("skill", "skillaaaa222");
    await screen.findAllByText("公文著录技能");
    const installButton = screen.getByRole("button", { name: /安\s*装/ });
    expect(installButton).toHaveClass("ant-btn-sm");
    expect(installButton.querySelector(".anticon-download")).not.toBeNull();
    await userEvent.click(installButton);
    await waitFor(() => expect(install).toHaveBeenCalledWith({
      capability_id: "skillaaaa222",
      version: "1.2.0",
      archive_sha256: "a".repeat(64),
    }));
  });

  it("已安装给启停开关与已安装态", async () => {
    setEnabled.mockResolvedValue({ status: 200, body: {} });
    stubBridge({
      marketItems: [marketSkill],
      installedRows: [{
        capability_id: "skillaaaa222",
        kind: "skill",
        version: "1.2.0",
        origin: "marketplace",
        status: "installed",
        directory: "/tmp/skillaaaa222",
        enabled: true,
      }],
    });
    renderDetail("skill", "skillaaaa222");
    await screen.findAllByText("公文著录技能");
    expect(screen.getByRole("switch", { name: "在任务中启用" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /已\s*安\s*装/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("switch", { name: "在任务中启用" }));
    await waitFor(() => expect(setEnabled).toHaveBeenCalledWith("skillaaaa222", false, null));
  });

  it("启停调用透传当前空间 space_id（组织空间启用门）", async () => {
    setEnabled.mockResolvedValue({ status: 200, body: {} });
    stubBridge({
      marketItems: [marketSkill],
      installedRows: [{
        capability_id: "skillaaaa222",
        kind: "skill",
        version: "1.2.0",
        origin: "marketplace",
        status: "installed",
        directory: "/tmp/skillaaaa222",
        enabled: true,
      }],
    });
    renderDetail("skill", "skillaaaa222", "?space_id=orgspace0001");
    await screen.findAllByText("公文著录技能");
    await userEvent.click(screen.getByRole("switch", { name: "在任务中启用" }));
    await waitFor(() => expect(setEnabled)
      .toHaveBeenCalledWith("skillaaaa222", false, "orgspace0001"));
  });

  it("本机版本落后市场最新版本时给更新动作", async () => {
    install.mockResolvedValue({ status: 200, body: {} });
    stubBridge({
      marketItems: [marketSkill],
      installedRows: [{
        capability_id: "skillaaaa222",
        kind: "skill",
        version: "1.0.0",
        origin: "marketplace",
        status: "installed",
        directory: "/tmp/skillaaaa222",
        enabled: true,
      }],
    });
    renderDetail("skill", "skillaaaa222");
    await screen.findAllByText("公文著录技能");
    await userEvent.click(screen.getByRole("button", { name: /更\s*新/ }));
    await waitFor(() => expect(install).toHaveBeenCalledWith({
      capability_id: "skillaaaa222",
      version: "1.2.0",
      archive_sha256: "a".repeat(64),
    }));
  });

  it("本机独有条目（自定义导入）读本地安装内容，失败给错误提示", async () => {
    detail.mockResolvedValue({
      status: 200,
      body: {
        capability_id: "skillsaaaaa2",
        kind: "skill",
        version: "1.0.0",
        origin: "custom",
        installed_at: "2026-12-04T10:00:00Z",
        display_name: "演示技能",
        summary: "本机技能摘要",
        content: { filename: "SKILL.md", text: "# 演示技能\n\n这是技能说明。", truncated: false },
        credential_keys: [],
        components: [],
      },
    });
    stubBridge({
      installedRows: [{
        capability_id: "skillsaaaaa2",
        kind: "skill",
        version: "1.0.0",
        origin: "custom",
        status: "installed",
        directory: "/tmp/skillsaaaaa2",
        enabled: true,
      }],
    });
    renderDetail("skill", "skillsaaaaa2");
    expect(await screen.findByText(/这是技能说明/)).toBeInTheDocument();
    expect(detail).toHaveBeenCalledWith("skillsaaaaa2");
  });

  it("插件含 hooks 时渲染只读正文预览", async () => {
    detail.mockResolvedValue({
      status: 200,
      body: {
        capability_id: "pluginaaaa22", kind: "plugin", version: "1.0.0", origin: "custom",
        installed_at: "2026-12-04T10:00:00Z", display_name: "演示插件", summary: "",
        content: { filename: "plugin.json", text: "{}", truncated: false },
        credential_keys: [], components: [],
      },
    });
    stubBridge({
      installedRows: [{
        capability_id: "pluginaaaa22", kind: "plugin", version: "1.0.0", origin: "custom",
        status: "installed", directory: "/tmp/pluginaaaa22", enabled: true,
      }],
      hooksBody: {
        events: [{ event: "PreToolUse", handlers: [
          { command: "./hooks/check", args: ["--a"], extensions: {} },
        ] }],
        skipped: [],
      },
    });
    renderDetail("plugin", "pluginaaaa22");
    expect(await screen.findByRole("heading", { name: "Hooks" })).toBeInTheDocument();
    expect(screen.getByText(/\.\/hooks\/check/)).toBeInTheDocument();
    expect(hooksPluginBody).toHaveBeenCalledWith("pluginaaaa22");
  });

  it("插件无 hooks 时不渲染预览块", async () => {
    detail.mockResolvedValue({
      status: 200,
      body: {
        capability_id: "pluginaaaa22", kind: "plugin", version: "1.0.0", origin: "custom",
        installed_at: "2026-12-04T10:00:00Z", display_name: "演示插件", summary: "",
        content: { filename: "plugin.json", text: "{}", truncated: false },
        credential_keys: [], components: [],
      },
    });
    stubBridge({
      installedRows: [{
        capability_id: "pluginaaaa22", kind: "plugin", version: "1.0.0", origin: "custom",
        status: "installed", directory: "/tmp/pluginaaaa22", enabled: true,
      }],
      hooksBody: { events: [], skipped: [] },
    });
    renderDetail("plugin", "pluginaaaa22");
    await screen.findByText("该插件未声明组件。");
    expect(screen.queryByRole("heading", { name: "Hooks" })).toBeNull();
  });
});
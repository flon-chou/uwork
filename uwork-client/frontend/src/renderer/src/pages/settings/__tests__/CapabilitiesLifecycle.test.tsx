// 能力生命周期 UI（B2）：卸载去向展示、孤儿清理、详情绑定组件与回滚入口。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { MemoryRouter, Route, Routes } from "react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "../../../authStore";
import CapabilityDetailPage from "../../CapabilityDetailPage";
import { CapabilitiesPage, uninstallOutcome } from "../CapabilitiesPage";

const uninstall = vi.fn();
const orphans = vi.fn();
const cleanupOrphans = vi.fn();
const detail = vi.fn();
const rollback = vi.fn();
const listSecrets = vi.fn();

const pluginRow = {
  capability_id: "pluginbbbb22",
  kind: "plugin",
  version: "1.0.0",
  origin: "custom",
  status: "installed",
  directory: "/tmp/pluginbbbb22",
  display_name: "演示插件",
  enabled: true,
  references: [],
};

function stubBridge(rows: unknown[] = [pluginRow]) {
  vi.stubGlobal("uwork", {
    auth: { getLastAccount: vi.fn(async () => ({ email: null })) },
    capabilities: {
      market: vi.fn(async () => ({ status: 200, body: { items: [] } })),
      marketCategories: vi.fn(async () => ({ status: 200, body: { categories: [] } })),
      installed: vi.fn(async () => ({ status: 200, body: { capabilities: rows } })),
      install: vi.fn(async () => ({ status: 200, body: {} })),
      uninstall,
      orphans,
      cleanupOrphans,
      rollback,
      detail,
      setEnabled: vi.fn(async () => ({ status: 200, body: {} })),
      iconDataUrl: vi.fn(async () => null),
      secrets: {
        list: listSecrets,
        set: vi.fn(async () => ({ status: 200, body: {} })),
        revoke: vi.fn(async () => ({ status: 200, body: {} })),
      },
    },
  });
  listSecrets.mockResolvedValue({ status: 200, body: { connectors: [] } });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AntdApp>
          <CapabilitiesPage />
        </AntdApp>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderDetail() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/capabilities/plugin/pluginbbbb22"]}>
        <AntdApp>
          <Routes>
            <Route path="/capabilities/:kind/:id" element={<CapabilityDetailPage />} />
          </Routes>
        </AntdApp>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const detailBody = {
  capability_id: "pluginbbbb22",
  kind: "plugin",
  version: "1.1.0",
  origin: "custom",
  installed_at: "2026-12-28T00:00:00Z",
  name: "demo-plugin",
  display_name: "演示插件",
  summary: "",
  content: { filename: "plugin.json", text: "{}", truncated: false },
  credential_keys: [],
  components: [
    {
      capability_id: "skillaaaa222",
      kind: "skill",
      version: "1.1.0",
      name: "greet",
      display_name: "问候技能",
      path: "skills/greet",
      binding: false,
    },
    {
      capability_id: "",
      kind: "command",
      version: "1.1.0",
      name: "status",
      display_name: "状态命令",
      path: "com.uwork/commands/status.md",
      binding: true,
    },
  ],
  versions: ["1.1.0", "1.0.0"],
};

beforeEach(() => {
  authStore.set({ accountId: "acct-1", email: "user@example.com" });
  uninstall.mockReset();
  orphans.mockReset();
  cleanupOrphans.mockReset();
  detail.mockReset();
  rollback.mockReset();
  listSecrets.mockReset();
});

afterEach(() => {
  authStore.set(null);
  vi.unstubAllGlobals();
});

describe("能力生命周期 UI", () => {
  it("点击空页签不回弹（首次数据到达后不再按空计数强制切回）", async () => {
    stubBridge([
      pluginRow,
      { ...pluginRow, capability_id: "skillaaaa222", kind: "skill", display_name: "演示技能" },
    ]);
    renderPage();
    expect(await screen.findByText("演示插件")).toBeInTheDocument();
    await userEvent.click(screen.getByText("连接器 0"));
    expect(await screen.findByText("暂无内容")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByText("演示插件")).toBeNull();
    expect(screen.getByText("暂无内容")).toBeInTheDocument();
  });

  it("uninstallOutcome 读取 kept/orphaned 去向字段", () => {
    expect(uninstallOutcome({
      kept_components: ["skillaaaa222", 3],
      orphaned_components: ["connector0001"],
    })).toEqual({ kept: ["skillaaaa222"], orphaned: ["connector0001"] });
  });

  it("卸载成功展示 kept/orphaned 组件去向", async () => {
    uninstall.mockResolvedValue({
      status: 200,
      body: {
        status: "uninstalled",
        kept_components: ["skillaaaa222"],
        orphaned_components: ["connector0001"],
      },
    });
    stubBridge();
    renderPage();
    await userEvent.click(await screen.findByLabelText("操作 演示插件"));
    await userEvent.click(await screen.findByText("卸载"));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: /卸\s*载/ }));

    await waitFor(() => expect(uninstall).toHaveBeenCalledWith("pluginbbbb22"));
    expect((await screen.findAllByText(/卸载完成 · 组件去向/)).length).toBeGreaterThan(0);
    expect(screen.getByText(/保留组件.*skillaaaa222/)).toBeInTheDocument();
    expect(screen.getByText(/孤儿组件.*connector0001/)).toBeInTheDocument();
  });

  it("孤儿清理弹窗列清单与磁盘占用，确认后调用 cleanupOrphans", async () => {
    orphans.mockResolvedValue({
      status: 200,
      body: {
        orphans: [
          {
            capability_id: "orphanaaaa01", kind: "skill", version: "1.0.0",
            origin: "plugin_component", size_bytes: 2048, scope: "device",
          },
          {
            capability_id: "orphanbbbb02", kind: "connector", version: "2.0.0",
            origin: "plugin_component", size_bytes: 1024 * 1024, scope: "account",
          },
        ],
      },
    });
    cleanupOrphans.mockResolvedValue({ status: 200, body: { cleaned: [] } });
    stubBridge();
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "清理孤儿" }));
    expect(await screen.findByText(/orphanaaaa01/)).toBeInTheDocument();
    expect(screen.getByText(/orphanbbbb02/)).toBeInTheDocument();
    expect(screen.getByText(/2\.0 KB/)).toBeInTheDocument();
    expect(screen.getAllByText(/1\.0 MB/).length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole("button", { name: /清理所选/ }));
    const dialogs = await screen.findAllByRole("dialog");
    await userEvent.click(within(dialogs[dialogs.length - 1]).getByRole("button", { name: /清\s*理/ }));

    await waitFor(() => expect(cleanupOrphans).toHaveBeenCalledWith({
      capability_ids: ["orphanbbbb02"],
      confirmed: true,
      scope: "account",
    }));
    expect(cleanupOrphans).toHaveBeenCalledWith({
      capability_ids: ["orphanaaaa01"],
      confirmed: true,
      scope: "device",
    });
  });

  it("详情页组件展示显示名、提取件可跳转、绑定件带去向徽标且不可跳", async () => {
    detail.mockResolvedValue({ status: 200, body: detailBody });
    stubBridge();
    renderDetail();
    expect(await screen.findByText("问候技能")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "问候技能" })).toHaveAttribute(
      "href", "/capabilities/skill/skillaaaa222");
    expect(screen.getByText("状态命令")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "状态命令" })).toBeNull();
    expect(screen.getByText("共享提取")).toBeInTheDocument();
    expect(screen.getByText("插件绑定")).toBeInTheDocument();
  });

  it("详情页版本历史可回滚到旧版本", async () => {
    rollback.mockResolvedValue({ status: 200, body: { version: "1.1.1" } });
    detail.mockResolvedValue({ status: 200, body: detailBody });
    stubBridge();
    renderDetail();
    expect(await screen.findByText("v1.0.0")).toBeInTheDocument();
    expect(screen.getByText("当前版本")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "回滚到此版" }));
    const dialogs = await screen.findAllByRole("dialog");
    await userEvent.click(within(dialogs[dialogs.length - 1]).getByRole("button", { name: /回\s*滚/ }));
    await waitFor(() => expect(rollback).toHaveBeenCalledWith("pluginbbbb22", "1.0.0"));
  });
});

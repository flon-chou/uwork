// 我的能力（设置中心）· 行式列表与详情入口（2026-12-25 版式整改轮）：
// 详情跳市场详情整页；可更新标记与更新动作；D11 展示元数据分层合并（市场行云端值覆盖、
// custom 行本地值、云端不可达回退）。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { MemoryRouter, useLocation } from "react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "../../../authStore";
import { CapabilitiesPage, mergeDisplayMeta } from "../CapabilitiesPage";

const install = vi.fn();
const listSecrets = vi.fn();

interface RowInput {
  capability_id: string;
  kind: "plugin" | "skill" | "connector";
  origin?: string;
  display_name?: string;
  summary?: string;
  version?: string;
}

function row(input: RowInput): Record<string, unknown> {
  return {
    version: "1.0.0",
    origin: "custom",
    status: "installed",
    directory: `/tmp/${input.capability_id}`,
    enabled: true,
    installed_at: "2026-12-04T10:00:00Z",
    references: [],
    ...input,
  };
}

function stubBridge(options: {
  installedRows: Record<string, unknown>[];
  marketItems?: (kind: string) => { status: number; body: Record<string, unknown> };
  secretsRows?: unknown[];
}) {
  vi.stubGlobal("uwork", {
    auth: { getLastAccount: vi.fn(async () => ({ email: null })) },
    capabilities: {
      market: vi.fn(async (kind: string) =>
        options.marketItems?.(kind) ?? { status: 200, body: { items: [] } }),
      marketCategories: vi.fn(async () => ({ status: 200, body: { categories: [] } })),
      installed: vi.fn(async () => ({ status: 200, body: { capabilities: options.installedRows } })),
      detail: vi.fn(async () => ({ status: 200, body: {} })),
      install,
      uninstall: vi.fn(async () => ({ status: 200, body: {} })),
      setEnabled: vi.fn(async () => ({ status: 200, body: {} })),
      iconDataUrl: vi.fn(async () => null),
      secrets: {
        list: listSecrets,
        set: vi.fn(async () => ({ status: 200, body: {} })),
        revoke: vi.fn(async () => ({ status: 200, body: {} })),
      },
    },
  });
  listSecrets.mockResolvedValue({ status: 200, body: { connectors: options.secretsRows ?? [] } });
}

function CurrentPath() {
  const location = useLocation();
  return <output data-testid="current-path">{location.pathname}</output>;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CurrentPath />
        <AntdApp>
          <CapabilitiesPage />
        </AntdApp>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const skillRow = row({
  capability_id: "skillsaaaaa2",
  kind: "skill",
  display_name: "演示技能",
  summary: "本机技能摘要",
});

describe("我的能力 · 详情入口与可更新标记", () => {
  beforeEach(() => {
    authStore.set({ accountId: "acct-1", email: "user@example.com" });
    install.mockReset();
    listSecrets.mockReset();
  });

  afterEach(() => {
    authStore.set(null);
    vi.unstubAllGlobals();
  });

  it("详情跳市场详情整页（不在设置页内开抽屉）", async () => {
    stubBridge({ installedRows: [skillRow] });
    renderPage();
    await userEvent.click(await screen.findByLabelText("操作 演示技能"));
    await userEvent.click(await screen.findByText("详情"));
    expect(screen.getByTestId("current-path")).toHaveTextContent("/capabilities/skill/skillsaaaaa2");
  });

  it("本机版本落后市场最新版本：给可更新标记与更新动作", async () => {
    install.mockResolvedValue({ status: 200, body: {} });
    stubBridge({
      installedRows: [skillRow],
      marketItems: () => ({
        status: 200,
        body: {
          items: [{
            capability_id: "skillsaaaaa2",
            kind: "skill",
            publisher: "政务整理组",
            display_name: "演示技能",
            summary: "云端摘要",
            versions: [{ version: "2.0.0", archive_sha256: "b".repeat(64), published_at: null }],
          }],
        },
      }),
    });
    renderPage();
    expect(await screen.findByText("可更新")).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("操作 演示技能"));
    await userEvent.click(await screen.findByText("更新"));
    await waitFor(() => expect(install).toHaveBeenCalledWith({
      capability_id: "skillsaaaaa2",
      version: "2.0.0",
      archive_sha256: "b".repeat(64),
    }));
  });

  it("市场来源行用云端运营维护值覆盖本地名称/摘要", async () => {
    const marketRow = row({
      capability_id: "pluginbbbb22",
      kind: "plugin",
      origin: "marketplace",
      display_name: "本地名称",
      summary: "本机摘要",
    });
    stubBridge({
      installedRows: [marketRow],
      marketItems: () => ({
        status: 200,
        body: {
          items: [{
            capability_id: "pluginbbbb22",
            kind: "plugin",
            publisher: "platform",
            display_name: "云端名称",
            summary: "云端摘要",
            versions: [],
          }],
        },
      }),
    });
    renderPage();

    expect(await screen.findByText("云端名称")).toBeInTheDocument();
    expect(screen.getByText(/云端摘要/)).toBeInTheDocument();
    expect(screen.queryByText("本地名称")).not.toBeInTheDocument();
  });

  it("custom 行与云端不可达时回退本地值，不报错不白屏", async () => {
    const customRow = row({
      capability_id: "plugincccc22",
      kind: "plugin",
      origin: "custom",
      display_name: "本地名称",
      summary: "本机摘要",
    });
    stubBridge({
      installedRows: [customRow],
      marketItems: () => ({ status: 500, body: {} }),
    });
    renderPage();

    expect(await screen.findByText("本地名称")).toBeInTheDocument();
    expect(screen.getByText(/本机摘要/)).toBeInTheDocument();
  });

  it("mergeDisplayMeta：非市场来源不消费云端值", () => {
    const cloud = {
      capability_id: "x",
      kind: "plugin",
      publisher: "p",
      display_name: "云端名称",
      summary: "云端摘要",
      versions: [],
    };
    expect(mergeDisplayMeta({ origin: "custom", display_name: "本地" }, cloud))
      .toEqual({ displayName: "本地", summary: "" });
    expect(mergeDisplayMeta({ origin: "marketplace", display_name: "本地" }, undefined))
      .toEqual({ displayName: "本地", summary: "" });
  });
});
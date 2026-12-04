// 我的能力·已安装详情（C7；T1-5）：
// 三类详情（技能全文/连接器凭证键态/插件组件）、截断提示、失败重试；
// D11 展示元数据分层合并（市场行云端值覆盖、custom 行本地值、云端不可达回退）。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { MemoryRouter } from "react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "../../../authStore";
import { CapabilitiesPage, mergeDisplayMeta } from "../CapabilitiesPage";

const detail = vi.fn();
const listSecrets = vi.fn();
const market = vi.fn();
const installed = vi.fn();

interface RowInput {
  capability_id: string;
  kind: "plugin" | "skill" | "connector";
  origin?: string;
  display_name?: string;
  summary?: string;
  installed_at?: string;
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

function detailPayload(input: RowInput & {
  content?: { filename: string; text: string; truncated: boolean };
  credential_keys?: unknown[];
  components?: unknown[];
}): Record<string, unknown> {
  return {
    capability_id: input.capability_id,
    kind: input.kind,
    version: "1.0.0",
    origin: input.origin ?? "custom",
    installed_at: "2026-12-04T10:00:00Z",
    display_name: input.display_name ?? "",
    summary: input.summary ?? "",
    content: input.content ?? { filename: "SKILL.md", text: "", truncated: false },
    credential_keys: input.credential_keys ?? [],
    components: input.components ?? [],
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
      installed: vi.fn(async () => ({ status: 200, body: { capabilities: options.installedRows } })),
      detail,
      install: vi.fn(async () => ({ status: 200, body: {} })),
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

async function openDetailOf(name: string) {
  await userEvent.click(await screen.findByLabelText(`操作 ${name}`));
  await userEvent.click(await screen.findByText("详情"));
}

const skillRow = row({
  capability_id: "skillsaaaaa2",
  kind: "skill",
  display_name: "演示技能",
  summary: "本机技能摘要",
});

describe("我的能力 · 已安装详情（C7/T1-5）", () => {
  beforeEach(() => {
    authStore.set({ accountId: "acct-1", email: "user@example.com" });
    detail.mockReset();
    listSecrets.mockReset();
    market.mockReset();
    installed.mockReset();
  });

  afterEach(() => {
    authStore.set(null);
  });

  it("技能详情展示名称/摘要/事实与 SKILL.md 全文", async () => {
    stubBridge({ installedRows: [skillRow] });
    detail.mockResolvedValue({
      status: 200,
      body: detailPayload({
        ...skillRow,
        capability_id: "skillsaaaaa2",
        kind: "skill",
        content: { filename: "SKILL.md", text: "# 演示技能\n\n这是技能说明。", truncated: false },
      }),
    });
    renderPage();

    await openDetailOf("演示技能");
    expect((await screen.findAllByText("演示技能")).length).toBeGreaterThan(0);
    expect(await screen.findByText("这是技能说明。")).toBeInTheDocument();
    expect(screen.getByText("v1.0.0")).toBeInTheDocument();
    expect(screen.getByText("自定义")).toBeInTheDocument();
    expect(screen.getByText("2026-12-04 10:00:00")).toBeInTheDocument();
    expect(detail).toHaveBeenCalledWith("skillsaaaaa2");
  });

  it("技能内容超上限时展示已截断提示", async () => {
    stubBridge({ installedRows: [skillRow] });
    detail.mockResolvedValue({
      status: 200,
      body: detailPayload({
        ...skillRow,
        capability_id: "skillsaaaaa2",
        kind: "skill",
        content: { filename: "SKILL.md", text: "# 演示技能", truncated: true },
      }),
    });
    renderPage();

    await openDetailOf("演示技能");
    expect(await screen.findByText(/已截断展示/)).toBeInTheDocument();
  });

  it("连接器详情只展示键名/用途/配置状态，不含凭证值", async () => {
    const connectorRow = row({
      capability_id: "connector0002",
      kind: "connector",
      display_name: "文档解析 MCP",
    });
    stubBridge({
      installedRows: [connectorRow],
      secretsRows: [{
        capability_id: "connector0002",
        mcp_type: "http",
        injectable: true,
        keys: [{
          key: "TOKEN",
          name: "Authorization",
          description: "访问令牌",
          key_ref: "uwork:connector:connector0002:TOKEN",
          target: "header",
          status: "configured",
          updated_at: null,
        }],
      }],
    });
    detail.mockResolvedValue({
      status: 200,
      body: detailPayload({
        capability_id: "connector0002",
        kind: "connector",
        display_name: "文档解析 MCP",
        content: { filename: "connector.json", text: "{}", truncated: false },
        credential_keys: [{
          key: "TOKEN",
          name: "Authorization",
          key_ref: "uwork:connector:connector0002:TOKEN",
          target: "header",
          description: "访问令牌",
          is_required: true,
          is_secret: true,
        }],
      }),
    });
    const { container } = renderPage();

    await openDetailOf("文档解析 MCP");
    expect(await screen.findByText("Authorization")).toBeInTheDocument();
    expect(screen.getByText(/访问令牌/)).toBeInTheDocument();
    expect(await screen.findByText("已授权")).toBeInTheDocument();
    expect(container.innerHTML).not.toMatch(/secret-value|sk-/);
  });

  it("插件详情列出声明组件", async () => {
    const pluginRow = row({
      capability_id: "pluginaaaa22",
      kind: "plugin",
      display_name: "办公插件",
    });
    stubBridge({ installedRows: [pluginRow] });
    detail.mockResolvedValue({
      status: 200,
      body: detailPayload({
        capability_id: "pluginaaaa22",
        kind: "plugin",
        display_name: "办公插件",
        content: { filename: "plugin.json", text: "{}", truncated: false },
        components: [
          { capability_id: "skillsaaaaa2", kind: "skill", version: "1.0.0" },
          { capability_id: "connector0002", kind: "connector", version: "2.0.0" },
        ],
      }),
    });
    renderPage();

    await openDetailOf("办公插件");
    expect(await screen.findByText(/技能 skillsaaaaa2 · v1\.0\.0/)).toBeInTheDocument();
    expect(screen.getByText(/连接器 connector0002 · v2\.0\.0/)).toBeInTheDocument();
  });

  it("详情读取失败显示错误与重试，重试后恢复", async () => {
    stubBridge({ installedRows: [skillRow] });
    detail
      .mockResolvedValueOnce({ status: 409, body: { detail: { code: "CAPABILITY_REFERENCE_UNAVAILABLE" } } })
      .mockResolvedValueOnce({
        status: 200,
        body: detailPayload({
          ...skillRow,
          capability_id: "skillsaaaaa2",
          kind: "skill",
          content: { filename: "SKILL.md", text: "恢复后的内容", truncated: false },
        }),
      });
    renderPage();

    await openDetailOf("演示技能");
    expect(await screen.findByText("内容读取失败，请重试。")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    expect(await screen.findByText("恢复后的内容")).toBeInTheDocument();
  });
});

describe("D11 展示元数据分层合并（列表与详情同口径）", () => {
  beforeEach(() => {
    authStore.set({ accountId: "acct-1", email: "user@example.com" });
    detail.mockReset();
    listSecrets.mockReset();
  });

  afterEach(() => {
    authStore.set(null);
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
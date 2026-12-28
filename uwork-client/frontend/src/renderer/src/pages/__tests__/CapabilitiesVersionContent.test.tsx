// 市场详情整页 · 内容预览（T1-6/C2）：技能全文渲染与截断提示、版本切换预览、
// 连接器/插件入口结构化（键名/key_ref、组件清单，零凭证值）、无版本空态与失败重试。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CapabilityDetailPage from "../CapabilityDetailPage";
import type { AuthCallResult } from "../../api";

const versionContent = vi.fn();

function contentPayload(input: {
  capability_id: string;
  version: string;
  kind: string;
  entry_file: string;
  content: string;
  truncated?: boolean;
}): Record<string, unknown> {
  return {
    ...input,
    size: input.content.length,
    truncated: input.truncated ?? false,
  };
}

function marketItem(input: {
  capability_id: string;
  kind: string;
  display_name: string;
  versions: { version: string; archive_sha256: string }[];
}): Record<string, unknown> {
  return {
    capability_id: input.capability_id,
    kind: input.kind,
    publisher: "发布者",
    display_name: input.display_name,
    summary: null,
    icon_key: null,
    versions: input.versions.map((version) => ({ ...version, published_at: null })),
  };
}

function stubBridge(items: Record<string, unknown>[]): void {
  vi.stubGlobal("uwork", {
    capabilities: {
      market: vi.fn(async () => ({ status: 200, body: { items } })),
      marketCategories: vi.fn(async () => ({ status: 200, body: { categories: [] } })),
      installed: vi.fn(async () => ({ status: 200, body: { capabilities: [] } })),
      versionContent,
      install: vi.fn(async () => ({ status: 200, body: {} })),
      uninstall: vi.fn(async () => ({ status: 200, body: {} })),
      setEnabled: vi.fn(async () => ({ status: 200, body: {} })),
      iconDataUrl: vi.fn(async () => null),
      secrets: {
        list: vi.fn(async () => ({ status: 200, body: { connectors: [] } })),
        set: vi.fn(async () => ({ status: 200, body: {} })),
        revoke: vi.fn(async () => ({ status: 200, body: {} })),
      },
    },
    org: { me: vi.fn(async () => ({ status: 200, body: {} })) },
  });
}

function renderDetail(kind: string, id: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/capabilities/${kind}/${id}`]}>
        <Routes>
          <Route path="/capabilities/:kind/:id" element={<CapabilityDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const ok = (body: Record<string, unknown>): Promise<AuthCallResult> =>
  Promise.resolve({ status: 200, body });

const skillItem = marketItem({
  capability_id: "skillaaaaa01",
  kind: "skill",
  display_name: "公文著录技能",
  versions: [
    { version: "1.2.0", archive_sha256: "a".repeat(64) },
    { version: "1.0.0", archive_sha256: "b".repeat(64) },
  ],
});

beforeEach(() => {
  versionContent.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("市场详情内容预览（T1-6/C2）", () => {
  it("技能详情默认预览最新版本全文，超限展示已截断提示", async () => {
    versionContent.mockImplementation(async (id: string, version: string) =>
      ok(contentPayload({
        capability_id: id,
        version,
        kind: "skill",
        entry_file: "SKILL.md",
        content: "# 公文著录\n\n第一步：核对版记。",
        truncated: true,
      })));
    stubBridge([skillItem]);
    renderDetail("skill", "skillaaaaa01");

    expect(await screen.findByText(/第一步：核对版记/)).toBeInTheDocument();
    expect(versionContent).toHaveBeenCalledWith("skillaaaaa01", "1.2.0");
    expect(screen.getByText(/已截断展示/)).toBeInTheDocument();
  });

  it("技能内容剥离 YAML frontmatter 后渲染正文", async () => {
    versionContent.mockResolvedValue(ok(contentPayload({
      capability_id: "skillaaaaa01",
      version: "1.2.0",
      kind: "skill",
      entry_file: "SKILL.md",
      content: "---\nname: proofread\ndescription: SHOULD_NOT_RENDER\n---\n\n# 公文著录\n\n正文段落。",
    })));
    stubBridge([skillItem]);
    const { container } = renderDetail("skill", "skillaaaaa01");

    expect(await screen.findByText("正文段落。")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "公文著录" })).toBeInTheDocument();
    expect(container.textContent).not.toContain("SHOULD_NOT_RENDER");
    expect(container.textContent).not.toContain("name: proofread");
  });

  it("版本切换可预览该版本内容", async () => {
    versionContent.mockImplementation(async (id: string, version: string) =>
      ok(contentPayload({
        capability_id: id,
        version,
        kind: "skill",
        entry_file: "SKILL.md",
        content: version === "1.2.0" ? "新版本内容" : "旧版本内容",
      })));
    stubBridge([skillItem]);
    renderDetail("skill", "skillaaaaa01");

    expect(await screen.findByText(/新版本内容/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "v1.0.0" }));
    expect(await screen.findByText(/旧版本内容/)).toBeInTheDocument();
    expect(versionContent).toHaveBeenCalledWith("skillaaaaa01", "1.0.0");
  });

  it("连接器详情结构化展示键名与 key_ref，不渲染原始 JSON（零凭证值）", async () => {
    const connectorJson = JSON.stringify({
      mcp_type: "stdio",
      command: "npx",
      args: ["-y", "doc-parse"],
      env_key_refs: { TOKEN: "uwork:connector:connaaaaaa01:TOKEN" },
      credential_keys: [{
        key: "TOKEN",
        name: "TOKEN",
        description: "服务令牌",
        isRequired: true,
        isSecret: true,
        prefix: "",
      }],
    });
    versionContent.mockResolvedValue(ok(contentPayload({
      capability_id: "connaaaaaa01",
      version: "2.0.0",
      kind: "connector",
      entry_file: "connector.json",
      content: connectorJson,
    })));
    stubBridge([marketItem({
      capability_id: "connaaaaaa01",
      kind: "connector",
      display_name: "文档解析连接器",
      versions: [{ version: "2.0.0", archive_sha256: "c".repeat(64) }],
    })]);
    const { container } = renderDetail("connector", "connaaaaaa01");

    expect(await screen.findByText("TOKEN")).toBeInTheDocument();
    expect(screen.getByText("服务令牌")).toBeInTheDocument();
    expect(screen.getByText("uwork:connector:connaaaaaa01:TOKEN")).toBeInTheDocument();
    expect(container.innerHTML).not.toMatch(/"command"/);
  });

  it("插件详情结构化展示组件清单", async () => {
    const pluginJson = JSON.stringify({
      skills: [{
        capability_id: "skillsaaaaa01",
        version: "1.0.0",
        path: "skills/archive",
        compat_range: ">=1",
      }],
      connectors: [{
        capability_id: "connaaaaaa01",
        version: "2.0.0",
        path: "connectors/office",
        compat_range: ">=1",
      }],
    });
    versionContent.mockResolvedValue(ok(contentPayload({
      capability_id: "pluginaaaaa01",
      version: "1.0.0",
      kind: "plugin",
      entry_file: "plugin.json",
      content: pluginJson,
    })));
    stubBridge([marketItem({
      capability_id: "pluginaaaaa01",
      kind: "plugin",
      display_name: "办公插件",
      versions: [{ version: "1.0.0", archive_sha256: "d".repeat(64) }],
    })]);
    renderDetail("plugin", "pluginaaaaa01");

    expect(await screen.findByText("skillsaaaaa01")).toBeInTheDocument();
    expect(screen.getByText("connaaaaaa01")).toBeInTheDocument();
    expect(screen.getByText("skills/archive")).toBeInTheDocument();
    expect(screen.getByText("connectors/office")).toBeInTheDocument();
  });

  it("无已发布版本时内容区为空态，不请求内容", async () => {
    stubBridge([marketItem({
      capability_id: "pluginaaaaa02",
      kind: "plugin",
      display_name: "空版本插件",
      versions: [],
    })]);
    renderDetail("plugin", "pluginaaaaa02");

    expect(await screen.findByText("该能力暂无可预览的内容。")).toBeInTheDocument();
    expect(versionContent).not.toHaveBeenCalled();
  });

  it("内容读取失败显示错误与重试，重试后恢复", async () => {
    versionContent
      .mockResolvedValueOnce({ status: 500, body: {} })
      .mockResolvedValueOnce(ok(contentPayload({
        capability_id: "skillaaaaa01",
        version: "1.2.0",
        kind: "skill",
        entry_file: "SKILL.md",
        content: "恢复后的技能内容",
      })));
    stubBridge([skillItem]);
    renderDetail("skill", "skillaaaaa01");

    expect(await screen.findByText("内容读取失败，请重试。")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    expect(await screen.findByText(/恢复后的技能内容/)).toBeInTheDocument();
  });
});
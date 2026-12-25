// 我的能力·连接器授权（C2-3；§3.10 D12／US-CLI-36/41）：
// 行内授权三态与授权入口；弹窗只展示键名/用途/状态/更新时间、永不回显值；
// 卸载确认展示引用影响面（App.useApp modal，禁静态 Modal.confirm）。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { MemoryRouter } from "react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "../../../authStore";
import { CapabilitiesPage, uninstallImpact } from "../CapabilitiesPage";
import ConnectorAuthorizationModal from "../ConnectorAuthorizationModal";

const listSecrets = vi.fn();
const setSecret = vi.fn();
const revokeSecret = vi.fn();
const uninstall = vi.fn();

const connectorRow = {
  capability_id: "connector0001",
  kind: "connector",
  version: "1.0.0",
  origin: "manual",
  status: "installed",
  directory: "/tmp/connector0001",
  display_name: "文档解析 MCP",
  enabled: true,
  references: [{ kind: "plugin", ref_id: "pluginaa2222" }],
};

function stubBridge(secretsRows: unknown[], installedRows: unknown[] = [connectorRow]) {
  vi.stubGlobal("uwork", {
    auth: { getLastAccount: vi.fn(async () => ({ email: null })) },
    capabilities: {
      market: vi.fn(async () => ({ status: 200, body: { items: [] } })),
      installed: vi.fn(async () => ({ status: 200, body: { capabilities: installedRows } })),
      install: vi.fn(async () => ({ status: 200, body: {} })),
      uninstall,
      setEnabled: vi.fn(async () => ({ status: 200, body: {} })),
      secrets: { list: listSecrets, set: setSecret, revoke: revokeSecret },
    },
  });
  listSecrets.mockResolvedValue({ status: 200, body: { connectors: secretsRows } });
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

const secretsRow = {
  capability_id: "connector0001",
  mcp_type: "http",
  injectable: true,
  keys: [
    {
      key: "API_KEY",
      name: "X-API-Key",
      description: "组织访问密钥",
      key_ref: "uwork:connector:connector0001:API_KEY",
      target: "header",
      status: "missing",
      updated_at: null,
    },
    {
      key: "AUTH_TOKEN",
      name: "Authorization",
      description: "访问令牌",
      key_ref: "uwork:connector:connector0001:AUTH_TOKEN",
      target: "header",
      status: "configured",
      updated_at: "2026-12-02T10:00:00Z",
    },
  ],
};

describe("我的能力 · 连接器授权（C2-3）", () => {
  beforeEach(() => {
    authStore.set({ accountId: "acct-1", email: "user@example.com" });
    listSecrets.mockReset();
    setSecret.mockReset();
    revokeSecret.mockReset();
    uninstall.mockReset();
  });

  afterEach(() => {
    authStore.set(null);
  });

  it("连接器行展示授权三态（待授权）并给授权入口", async () => {
    stubBridge([secretsRow]);
    renderPage();

    expect(await screen.findByText(/待授权/)).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("操作 文档解析 MCP"));
    expect(await screen.findByText("授权")).toBeInTheDocument();
  });

  it("授权弹窗只展示键名/用途/状态/更新时间，永不回显值", async () => {
    stubBridge([secretsRow]);
    const { container } = renderPage();

    await userEvent.click(await screen.findByLabelText("操作 文档解析 MCP"));
    await userEvent.click(await screen.findByText("授权"));

    expect(await screen.findByText("X-API-Key")).toBeInTheDocument();
    expect(screen.getByText(/组织访问密钥/)).toBeInTheDocument();
    expect(screen.getByText(/已授权/)).toBeInTheDocument();
    expect(screen.getByText(/更新于 2026-12-02 10:00:00/)).toBeInTheDocument();
    // 值输入框恒为空（零回显），DOM 无凭证值
    const input = screen.getByLabelText("凭证值 X-API-Key") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(container.innerHTML).not.toMatch(/sk-|secret-value/);
  });

  it("录入凭证经安全存储 IPC 保存并清空输入", async () => {
    setSecret.mockResolvedValue({
      status: 200,
      body: { status: "configured", updated_at: "2026-12-02T11:00:00Z", pushed: true },
    });
    stubBridge([secretsRow]);
    renderPage();

    await userEvent.click(await screen.findByLabelText("操作 文档解析 MCP"));
    await userEvent.click(await screen.findByText("授权"));
    const input = await screen.findByLabelText("凭证值 X-API-Key");
    await userEvent.type(input, "plain-secret-value");
    // AntD 两字按钮自动插入空格（授 权），按包含式匹配
    await userEvent.click(screen.getByRole("button", { name: /授\s*权/ }));

    await waitFor(() => expect(setSecret).toHaveBeenCalledWith({
      capability_id: "connector0001",
      key_ref: "uwork:connector:connector0001:API_KEY",
      value: "plain-secret-value",
    }));
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(""));
  });

  it("撤销授权回到待授权", async () => {
    revokeSecret.mockResolvedValue({ status: 200, body: { status: "missing", pushed: true } });
    stubBridge([secretsRow]);
    renderPage();

    await userEvent.click(await screen.findByLabelText("操作 文档解析 MCP"));
    await userEvent.click(await screen.findByText("授权"));
    await userEvent.click(await screen.findByRole("button", { name: /撤\s*销/ }));
    // DangerButton 二次确认（撤销不可恢复）
    await userEvent.click(await screen.findByRole("button", { name: /确\s*认/ }));

    await waitFor(() => expect(revokeSecret).toHaveBeenCalledWith({
      capability_id: "connector0001",
      key_ref: "uwork:connector:connector0001:AUTH_TOKEN",
    }));
  });

  it("M6：撤销成功但内核未同步——提示本机已撤销/内核待重试", async () => {
    revokeSecret.mockResolvedValue({ status: 200, body: { status: "missing", pushed: false } });
    stubBridge([secretsRow]);
    renderPage();

    await userEvent.click(await screen.findByLabelText("操作 文档解析 MCP"));
    await userEvent.click(await screen.findByText("授权"));
    await userEvent.click(await screen.findByRole("button", { name: /撤\s*销/ }));
    await userEvent.click(await screen.findByRole("button", { name: /确\s*认/ }));

    expect(await screen.findByText(/已在本机撤销；内核同步待重试/)).toBeInTheDocument();
  });

  it("M6：列表带待同步标记时弹窗给出补推提示", async () => {
    stubBridge([secretsRow]);
    listSecrets.mockResolvedValue({
      status: 200,
      body: { connectors: [secretsRow], kernel_sync_pending: true },
    });
    renderPage();

    await userEvent.click(await screen.findByLabelText("操作 文档解析 MCP"));
    await userEvent.click(await screen.findByText("授权"));

    expect(await screen.findByText(/尚未同步到内核/)).toBeInTheDocument();
  });

  const noKeyRow = {
    capability_id: "connector0001",
    mcp_type: "http",
    injectable: true,
    keys: [],
  };

  it("无凭证键连接器不显示授权入口", async () => {
    stubBridge([noKeyRow]);
    renderPage();

    await userEvent.click(await screen.findByLabelText("操作 文档解析 MCP"));
    expect(await screen.findByText("详情")).toBeInTheDocument();
    expect(screen.queryByText("授权")).not.toBeInTheDocument();
  });

  it("声明加载中保留授权入口（不误隐藏）", async () => {
    stubBridge([secretsRow]);
    let resolveList: (value: unknown) => void = () => {};
    listSecrets.mockReset();
    listSecrets.mockReturnValue(new Promise((resolve) => { resolveList = resolve; }));
    renderPage();

    await userEvent.click(await screen.findByLabelText("操作 文档解析 MCP"));
    expect(await screen.findByText("授权")).toBeInTheDocument();
    await act(async () => {
      resolveList({ status: 200, body: { connectors: [secretsRow] } });
    });
  });

  it("声明加载失败（503）保留授权入口并在弹窗给出既有错误提示", async () => {
    stubBridge([]);
    listSecrets.mockResolvedValue({ status: 503, body: { detail: "内核连接器声明面不可用" } });
    renderPage();

    await userEvent.click(await screen.findByLabelText("操作 文档解析 MCP"));
    await userEvent.click(await screen.findByText("授权"));
    expect(await screen.findByText("内核连接器声明面不可用，请稍后重试")).toBeInTheDocument();
    expect(screen.queryByText(/无需凭证授权/)).not.toBeInTheDocument();
  });

  it("声明已加载但行缺失时保留授权入口，弹窗提示声明缺失（不伪装无需授权）", async () => {
    stubBridge([]);
    renderPage();

    await userEvent.click(await screen.findByLabelText("操作 文档解析 MCP"));
    await userEvent.click(await screen.findByText("授权"));
    expect(await screen.findByText(/未找到该连接器的凭证声明/)).toBeInTheDocument();
    expect(screen.queryByText(/无需凭证授权/)).not.toBeInTheDocument();
  });

  it("无凭证键连接器授权弹窗展示无需授权空态，不提示未授权不装配", async () => {
    stubBridge([noKeyRow]);
    render(
      <AntdApp>
        <ConnectorAuthorizationModal
          capabilityId="connector0001"
          displayName="文档解析 MCP"
          open
          onClose={() => {}}
          onChanged={() => {}}
        />
      </AntdApp>,
    );

    expect(await screen.findByText("该连接器无需凭证授权，可直接使用。")).toBeInTheDocument();
    expect(screen.queryByText(/未授权时连接器不装配/)).not.toBeInTheDocument();
  });

  it("授权弹窗空值提交给出 warning 提示且不调用保存", async () => {
    stubBridge([secretsRow]);
    renderPage();

    await userEvent.click(await screen.findByLabelText("操作 文档解析 MCP"));
    await userEvent.click(await screen.findByText("授权"));
    await screen.findByText("X-API-Key");
    await userEvent.click(screen.getByRole("button", { name: /授\s*权/ }));
    expect(await screen.findByText("请输入凭证值")).toBeInTheDocument();
    expect(setSecret).not.toHaveBeenCalled();
  });

  it("卸载确认展示引用影响面（不触碰客户端已登录态以外的实体）", async () => {
    stubBridge([secretsRow]);
    renderPage();

    await userEvent.click(await screen.findByLabelText("操作 文档解析 MCP"));
    await userEvent.click(await screen.findByText("卸载"));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/被插件 pluginaa2222 引用/)).toBeInTheDocument();
    expect(within(dialog).getByText(/按未安装\/已失效收敛/)).toBeInTheDocument();
  });

  it("影响面文案：无引用时明确未发现", () => {
    expect(uninstallImpact([{ kind: "direct", ref_id: "acct" }])).toContain("未发现插件/专家引用");
  });
});
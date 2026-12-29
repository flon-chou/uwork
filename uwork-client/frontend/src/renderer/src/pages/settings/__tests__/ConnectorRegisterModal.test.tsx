// 连接器手动 MCP 注册表单（§3.12.1 界面创建；§3.18 custom form）：
// 表单/JSON 粘贴双模式——stdio 收命令/参数与环境变量凭证键名，http 收 URL 与请求头凭证键名；
// JSON 归一为内核 stdio/http 口径并丢弃 env/headers 值；凭证只收键名零值（值走钥匙串）。

import { App as AntdApp } from "antd";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ConnectorRegisterModal from "../ConnectorRegisterModal";

const custom = vi.fn();
const onRegistered = vi.fn();
const onClose = vi.fn();

function stubBridge(): void {
  vi.stubGlobal("uwork", {
    capabilities: { custom },
  });
}

function renderModal() {
  return render(
    <AntdApp>
      <ConnectorRegisterModal open onClose={onClose} onRegistered={onRegistered} />
    </AntdApp>,
  );
}

async function clickSegmented(name: string): Promise<void> {
  const radio = screen.getByRole("radio", { name });
  const label = radio.closest("label");
  if (label === null) throw new Error(`分段缺少可见标签：${name}`);
  await userEvent.click(label);
}

describe("连接器手动注册表单（ConnectorRegisterModal）", () => {
  beforeEach(() => {
    custom.mockReset();
    custom.mockResolvedValue({ status: 200, body: { capability_id: "connaaaaa222" } });
    onRegistered.mockReset();
    onClose.mockReset();
    stubBridge();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("stdio 表单：必填校验、参数分词、凭证只收键名并提交", async () => {
    renderModal();
    expect(screen.getByRole("dialog", { name: "注册连接器" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /注\s*册/ }));
    expect(await screen.findByText("请输入展示名称")).toBeInTheDocument();
    expect(await screen.findByText("请输入启动命令")).toBeInTheDocument();
    expect(custom).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText("展示名称"), "文档解析");
    await userEvent.type(screen.getByLabelText("启动命令"), "npx");
    await userEvent.type(screen.getByLabelText("参数"), "-y @demo/mcp");
    await userEvent.click(screen.getByRole("button", { name: /添加凭证键/ }));
    await userEvent.type(screen.getByLabelText("环境变量凭证键 1"), "API_KEY");

    await userEvent.click(screen.getByRole("button", { name: /注\s*册/ }));
    await waitFor(() => expect(custom).toHaveBeenCalledTimes(1));
    const input = custom.mock.calls[0][0];
    expect(input).toEqual({
      kind: "connector",
      display_name: "文档解析",
      mcp_type: "stdio",
      command: "npx",
      args: ["-y", "@demo/mcp"],
      env_keys: ["API_KEY"],
    });
    expect(JSON.stringify(input)).not.toContain("sk-");
    await waitFor(() => expect(onRegistered).toHaveBeenCalled());
    expect(onClose).toHaveBeenCalled();
    expect(await screen.findByText("已注册连接器")).toBeInTheDocument();
  });

  it("http 表单：校验 URL、不出现环境变量凭证键、提交仅 URL", async () => {
    renderModal();
    await clickSegmented("http");
    expect(screen.queryByText(/添加凭证键/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /注\s*册/ }));
    expect(await screen.findByText("请输入 http/https URL")).toBeInTheDocument();
    expect(custom).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText("展示名称"), "远程解析");
    await userEvent.type(screen.getByLabelText("服务 URL"), "https://parse.internal/mcp");
    await userEvent.click(screen.getByRole("button", { name: /注\s*册/ }));
    await waitFor(() => expect(custom).toHaveBeenCalledTimes(1));
    expect(custom.mock.calls[0][0]).toEqual({
      kind: "connector",
      display_name: "远程解析",
      mcp_type: "http",
      url: "https://parse.internal/mcp",
    });
  });

  it("http 表单：请求头凭证键只收键名并提交", async () => {
    renderModal();
    await clickSegmented("http");
    await userEvent.type(screen.getByLabelText("展示名称"), "远程解析");
    await userEvent.type(screen.getByLabelText("服务 URL"), "https://parse.internal/mcp");
    await userEvent.click(screen.getByRole("button", { name: /添加请求头凭证键/ }));
    await userEvent.type(screen.getByLabelText("请求头凭证键 1"), "Authorization");
    await userEvent.click(screen.getByRole("button", { name: /注\s*册/ }));
    await waitFor(() => expect(custom).toHaveBeenCalledTimes(1));
    expect(custom.mock.calls[0][0]).toEqual({
      kind: "connector",
      display_name: "远程解析",
      mcp_type: "http",
      url: "https://parse.internal/mcp",
      header_keys: ["Authorization"],
    });
  });

  it("http 表单：请求头名非法在前端校验拒绝", async () => {
    renderModal();
    await clickSegmented("http");
    await userEvent.type(screen.getByLabelText("展示名称"), "远程解析");
    await userEvent.type(screen.getByLabelText("服务 URL"), "https://parse.internal/mcp");
    await userEvent.click(screen.getByRole("button", { name: /添加请求头凭证键/ }));
    await userEvent.type(screen.getByLabelText("请求头凭证键 1"), "bad header");
    await userEvent.click(screen.getByRole("button", { name: /注\s*册/ }));
    expect(await screen.findByText(/请求头名非法/)).toBeInTheDocument();
    expect(custom).not.toHaveBeenCalled();
  });

  it("JSON 粘贴：mcpServers 归一 stdio、env 只取键名丢弃值、键名回填展示名", async () => {
    renderModal();
    await clickSegmented("JSON 粘贴");
    fireEvent.change(screen.getByLabelText("JSON 配置"), {
      target: {
        value: '{"mcpServers":{"demo-server":{"command":"npx","args":["-y","@demo/mcp"],"env":{"API_TOKEN":"sk-top-secret"}}}}',
      },
    });
    await userEvent.click(screen.getByRole("button", { name: /注\s*册/ }));
    await waitFor(() => expect(custom).toHaveBeenCalledTimes(1));
    const input = custom.mock.calls[0][0];
    expect(input).toEqual({
      kind: "connector",
      display_name: "demo-server",
      mcp_type: "stdio",
      command: "npx",
      args: ["-y", "@demo/mcp"],
      env_keys: ["API_TOKEN"],
    });
    expect(JSON.stringify(input)).not.toContain("sk-top-secret");
  });

  it("JSON 粘贴：url 归一 http、请求头只取键名丢弃值", async () => {
    renderModal();
    await clickSegmented("JSON 粘贴");
    await userEvent.type(screen.getByLabelText("展示名称"), "远程解析");
    fireEvent.change(screen.getByLabelText("JSON 配置"), {
      target: {
        value: '{"url":"https://parse.internal/mcp","headers":{"Authorization":"Bearer sk-remote-secret","X-Api-Key":"sk-second-secret"}}',
      },
    });
    await userEvent.click(screen.getByRole("button", { name: /注\s*册/ }));
    await waitFor(() => expect(custom).toHaveBeenCalledTimes(1));
    const input = custom.mock.calls[0][0];
    expect(input).toEqual({
      kind: "connector",
      display_name: "远程解析",
      mcp_type: "http",
      url: "https://parse.internal/mcp",
      header_keys: ["Authorization", "X-Api-Key"],
    });
    expect(JSON.stringify(input)).not.toContain("sk-remote-secret");
    expect(JSON.stringify(input)).not.toContain("sk-second-secret");
    expect(screen.queryByText(/已忽略请求头凭证/)).not.toBeInTheDocument();
  });

  it("JSON 切回表单：http 请求头键名回填表单", async () => {
    renderModal();
    await clickSegmented("JSON 粘贴");
    fireEvent.change(screen.getByLabelText("JSON 配置"), {
      target: {
        value: '{"url":"https://parse.internal/mcp","headers":{"Authorization":"Bearer sk-remote-secret"}}',
      },
    });
    await clickSegmented("表单填写");
    expect(await screen.findByLabelText("请求头凭证键 1")).toHaveValue("Authorization");
    expect(screen.getByLabelText("服务 URL")).toHaveValue("https://parse.internal/mcp");
  });

  it("JSON 非法不提交并给出原因", async () => {
    renderModal();
    await clickSegmented("JSON 粘贴");
    fireEvent.change(screen.getByLabelText("JSON 配置"), { target: { value: "{bad" } });
    await userEvent.click(screen.getByRole("button", { name: /注\s*册/ }));
    expect(await screen.findByText(/不是合法 JSON/)).toBeInTheDocument();
    expect(custom).not.toHaveBeenCalled();
  });

  it("凭证键命名非法在前端校验拒绝", async () => {
    renderModal();
    await userEvent.type(screen.getByLabelText("展示名称"), "文档解析");
    await userEvent.type(screen.getByLabelText("启动命令"), "npx");
    await userEvent.click(screen.getByRole("button", { name: /添加凭证键/ }));
    await userEvent.type(screen.getByLabelText("环境变量凭证键 1"), "api_key");
    await userEvent.click(screen.getByRole("button", { name: /注\s*册/ }));
    expect(await screen.findByText(/凭证键须匹配/)).toBeInTheDocument();
    expect(custom).not.toHaveBeenCalled();
  });
});

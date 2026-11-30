import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Chat } from "../Chat";
import { authStore } from "../../authStore";
import { useChatDraft } from "../../useChatDraft";

type EventListener = (sessionId: string, event: Record<string, unknown>) => void;

const model = (id: string, available = true) => ({
  model_id: id, model_class: "openai_chat", label: id,
  provider: "deepseek", icon_url: "https://cloud.test/model-icons/deepseek.svg", status: "active",
  context_size: 100000, output_size: 10000, supports_thinking: false,
  thinking_forced: false, budget_only: false, is_available: available,
  unavailable_reason: available ? null : "模型下线", display_group: null,
  sort_order: 0, default_level: "off", default_window_tokens: 102400,
  level_map: {}, price: null,
  slider_bounds: null, level_labels: {}, has_official_card: true,
});

function stubChat() {
  const listeners: EventListener[] = [];
  const open = vi.fn().mockResolvedValue({ ok: true });
  const close = vi.fn().mockResolvedValue({ ok: true });
  const history = vi.fn().mockResolvedValue({ status: 200, body: {
    messages: [], event_cursor: "cursor-1", is_running: false, has_more: false,
    model_id: "m-a",
  } });
  const send = vi.fn().mockResolvedValue({ status: 200,
    session_id: "s-new", agent_id: "agent-new", bind_status: 200, body: {},
  });
  const interrupt = vi.fn().mockResolvedValue({ status: 200, body: { settled: true } });
  const setModel = vi.fn().mockResolvedValue({ status: 200, body: {
    status: "applied", effective: { model: "m-b" },
  } });
  const modelConfig = vi.fn().mockResolvedValue({ status: 200, body: {
    config: { type: "uwork_gateway_credential", credential_id: "cred-1", model: "m-b", parameters: {} },
  } });
  const getLastModel = vi.fn().mockResolvedValue({ model_id: null });
  const setLastModel = vi.fn().mockResolvedValue({ ok: true });
  const models = vi.fn().mockResolvedValue({
    overlay_available: true, models: [model("m-a"), model("m-b")],
  });
  const listSpaces = vi.fn().mockResolvedValue({ status: 200, body: { spaces: [] } });
  const listSessions = vi.fn().mockResolvedValue({ status: 200, by_session: [], spaces: [] });
  const folders = vi.fn().mockResolvedValue({ status: 200, body: { folders: [] } });
  vi.stubGlobal("uwork", {
    chat: {
      prepareDraft: vi.fn().mockImplementation(async (options?: { spaceId?: string; modelId?: string }) => ({ status: 200, ...options })),
      open, close, history, send, interrupt, setModel, modelConfig, listSessions,
      onEvent: (listener: EventListener) => {
        listeners.push(listener);
        return () => {};
      },
    },
    settings: {
      models, getLastModel, setLastModel,
    },
    org: { me: vi.fn().mockResolvedValue({ status: 200, body: { organization: null } }) },
    customModels: {
      providers: vi.fn().mockResolvedValue({ status: 200, body: { providers: [{
        provider: "deepseek",
        label: "DeepSeek",
        protocol: "openai",
        base_url: "https://api.deepseek.com",
        key_url: "https://platform.deepseek.com/api_keys",
        icon_url: "https://cloud.test/model-icons/deepseek.svg",
      }] } }),
    },
    workspace: { list: listSpaces, folders },
    billing: { ledger: vi.fn().mockResolvedValue({ status: 200, body: { page: 0, size: 20, total: 0, items: [] } }) },
  });
  const emit = (sessionId: string, event: Record<string, unknown>) => {
    for (const listener of listeners) listener(sessionId, event);
  };
  return { open, close, history, send, interrupt, setModel, modelConfig, getLastModel, setLastModel, models, listSpaces, listSessions, folders, emit };
}

function renderChat(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { ...render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/chat"]}>
        <Routes>
          <Route path="/chat" element={ui} />
          <Route path="/chat/:sessionId/:agentId" element={<div>会话已建立</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ), queryClient: client };
}

describe("Chat 会话工作台", () => {
  beforeEach(() => authStore.set({ accountId: "account-a", email: "a@example.com" }));
  afterEach(() => {
    authStore.set(null);
    vi.unstubAllGlobals();
  });

  it("新会话空态使用 Welcome 与 Prompts，输入框可用", async () => {
    stubChat();
    renderChat(<Chat sessionId={null} agentId={null} />);
    expect(screen.getByLabelText("新会话空态")).toBeInTheDocument();
    expect(screen.getByText("预置问题")).toBeInTheDocument();
    expect(await screen.findByPlaceholderText("输入内容")).toBeEnabled();
  });

  it("挂载先读历史并以游标开流，卸载关闭", async () => {
    const stub = stubChat();
    const { unmount } = renderChat(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    await waitFor(() => expect(stub.history).toHaveBeenCalledWith({
      sessionId: "s-chat-1", agentId: "agent-1",
    }));
    await waitFor(() => expect(stub.open).toHaveBeenCalledWith("s-chat-1", "agent-1", "cursor-1"));
    unmount();
    expect(stub.close).toHaveBeenCalledWith("s-chat-1");
  });

  it("已有会话标题栏显示侧栏中的真实所属空间", async () => {
    const stub = stubChat();
    stub.listSpaces.mockResolvedValue({ status: 200, body: { spaces: [{
      id: "sp-1", name: "公文整理", kind: "normal", status: "active",
      owner_type: "account", owner_id: "account-a", icon: "doc", color: "seal",
      updated_at: "2026-11-24T09:30:00Z",
    }] } });
    stub.listSessions.mockResolvedValue({ status: 200, by_session: [], spaces: [{
      space_id: "sp-1", name: "公文整理", icon: "doc", color: "seal", sessions: [{
        session_id: "s-chat-1", agent_id: "agent-1", name: "会议纪要整理",
        updated_at: "2026-11-24T09:30:00Z", status: "idle", model: "m-a",
      }],
    }] });
    renderChat(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    const head = await screen.findByText("会议纪要整理");
    expect(head.closest(".uw-chat-head")).toHaveTextContent("m-a · 公文整理");
    expect(head.closest(".uw-chat-head")?.querySelector("img")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    );
    expect(screen.queryByText(/按会话默认空间/)).not.toBeInTheDocument();
  });

  it("自定义模型标题栏按供应商预设展示品牌图标", async () => {
    const stub = stubChat();
    stub.models.mockResolvedValue({
      overlay_available: true,
      models: [{...model("custom:m1"), source: "custom", provider: "deepseek", icon_url: null}],
    });
    stub.listSessions.mockResolvedValue({ status: 200, by_session: [{
      session_id: "s-chat-1", agent_id: "agent-1", name: "自定义模型会话",
      updated_at: "2026-11-24T09:30:00Z", status: "idle", model: "custom:m1",
    }], spaces: [] });
    renderChat(<Chat sessionId="s-chat-1" agentId="agent-1" />);

    const head = await screen.findByText("自定义模型会话");
    await waitFor(() => expect(head.closest(".uw-chat-head")?.querySelector("img")).toHaveAttribute(
      "src",
      "https://cloud.test/model-icons/deepseek.svg",
    ));
  });

  it("无空间会话的标题栏回退名使用任务默认工作空间", async () => {
    const stub = stubChat();
    stub.listSessions.mockResolvedValue({ status: 200, by_session: [{
      session_id: "s-chat-1", agent_id: "agent-1", name: "会议纪要整理",
      updated_at: "2026-11-24T09:30:00Z", status: "idle", model: "m-a",
    }], spaces: [] });
    renderChat(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    const head = await screen.findByText("会议纪要整理");
    expect(head.closest(".uw-chat-head")).toHaveTextContent("m-a · 任务默认工作空间");
    expect(screen.queryByText(/按会话默认空间/)).not.toBeInTheDocument();
  });

  it("真实 REPLY_START/TEXT_BLOCK_DELTA/REPLY_END 形状驱动流式与终态", async () => {
    const stub = stubChat();
    renderChat(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    await waitFor(() => expect(stub.open).toHaveBeenCalled());
    act(() => {
      stub.emit("s-chat-1", { type: "REPLY_START", reply_id: "r1" });
      stub.emit("s-chat-1", { type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "正在生成" });
      stub.emit("s-chat-1", { type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "回复" });
    });
    expect((await screen.findAllByText("正在生成回复")).length).toBeGreaterThan(0);
    act(() => stub.emit("s-chat-1", { type: "REPLY_END", reply_id: "r1", finished_reason: "completed" }));
    expect(screen.queryByText("正在生成回复")).toBeInTheDocument();
  });

  it("REPLY_START 与 REPLY_END 都会刷新侧栏会话状态", async () => {
    const stub = stubChat();
    const { queryClient } = renderChat(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    queryClient.setQueryData(["account", "account-a", "sidebar"], { status: 200, by_session: [], spaces: [] });
    await waitFor(() => expect(stub.open).toHaveBeenCalled());
    act(() => stub.emit("s-chat-1", { type: "REPLY_START", reply_id: "r1" }));
    await waitFor(() => expect(queryClient.getQueryState(["account", "account-a", "sidebar"])?.isInvalidated).toBe(true));
    queryClient.setQueryData(["account", "account-a", "sidebar"], { status: 200, by_session: [], spaces: [] });
    act(() => stub.emit("s-chat-1", { type: "REPLY_END", reply_id: "r1", finished_reason: "completed" }));
    await waitFor(() => expect(queryClient.getQueryState(["account", "account-a", "sidebar"])?.isInvalidated).toBe(true));
  });

  it("REQUIRE_USER_CONFIRM 只显示暂停态与停止，不提供确认按钮", async () => {
    const stub = stubChat();
    renderChat(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    await waitFor(() => expect(stub.open).toHaveBeenCalled());
    act(() => {
      stub.emit("s-chat-1", { type: "REPLY_START", reply_id: "r1" });
      stub.emit("s-chat-1", { type: "REQUIRE_USER_CONFIRM", reply_id: "r1" });
    });
    expect(await screen.findByText("等待工具确认")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "允许" })).toBeNull();
    expect(screen.queryByRole("button", { name: "拒绝" })).toBeNull();
  });

  it("加载更早消息使用 before，且不覆盖最新流游标", async () => {
    const stub = stubChat();
    stub.history
      .mockResolvedValueOnce({ status: 200, body: {
        messages: [{ id: "m2", role: "user", content: "新消息" }],
        event_cursor: "cursor-1", is_running: false, has_more: true,
      } })
      .mockResolvedValueOnce({ status: 200, body: {
        messages: [{ id: "m1", role: "user", content: "更早消息" }],
        event_cursor: null, is_running: false, has_more: false,
      } });
    renderChat(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    expect(await screen.findByText("新消息")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "加载更早消息" }));
    expect(await screen.findByText("更早消息")).toBeInTheDocument();
    expect(stub.history).toHaveBeenLastCalledWith({ sessionId: "s-chat-1", agentId: "agent-1", before: "m2" });
    expect(stub.open).toHaveBeenCalledTimes(1);
    expect(stub.open).toHaveBeenCalledWith("s-chat-1", "agent-1", "cursor-1");
  });

  it("预置问题只填入输入框，不直接发送", async () => {
    const stub = stubChat();
    renderChat(<Chat sessionId={null} agentId={null} />);
    fireEvent.click(await screen.findByText("把这份通知改写为正式公文口径"));
    expect(screen.getByPlaceholderText("输入内容")).toHaveValue("把这份通知改写为正式公文口径");
    expect(stub.send).not.toHaveBeenCalled();
  });

  it("无可用模型时 Enter 不发送并显示内联原因", async () => {
    const stub = stubChat();
    stub.models.mockResolvedValue({ overlay_available: true, models: [] });
    renderChat(<Chat sessionId={null} agentId={null} />);
    expect(await screen.findByRole("button", { name: "暂无可用模型" })).toBeDisabled();
    const input = screen.getByPlaceholderText("输入内容");
    fireEvent.change(input, { target: { value: "首条消息" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(stub.send).not.toHaveBeenCalled();
    expect(await screen.findByText("暂无可用模型，暂时无法发送。")).toBeInTheDocument();
  });

  it("云端目录不可达时官方卡也不可选且不能发送", async () => {
    const stub = stubChat();
    stub.models.mockResolvedValue({ overlay_available: false, models: [model("m-a")] });
    renderChat(<Chat sessionId={null} agentId={null} />);
    expect(await screen.findByRole("button", { name: "模型目录暂不可达" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
    const input = screen.getByPlaceholderText("输入内容");
    fireEvent.change(input, { target: { value: "测试" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(stub.send).not.toHaveBeenCalled();
    expect(await screen.findByText("模型目录暂不可达，请检查网络后重试。")).toBeInTheDocument();
  });

  it("模型目录查询失败时官方卡也不可选且不能发送", async () => {
    const stub = stubChat();
    stub.models.mockRejectedValue(new Error("offline"));
    renderChat(<Chat sessionId={null} agentId={null} />);
    expect(await screen.findByRole("button", { name: "模型目录暂不可达" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
    const input = screen.getByPlaceholderText("输入内容");
    fireEvent.change(input, { target: { value: "测试" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(stub.send).not.toHaveBeenCalled();
    expect(await screen.findByText("模型目录暂不可达，请检查网络后重试。")).toBeInTheDocument();
  });

  it("选择工作空间后首轮发送携带 spaceId", async () => {
    const stub = stubChat();
    stub.listSpaces.mockResolvedValue({ status: 200, body: {
      spaces: [{
        id: "sp-1", name: "公文整理", kind: "normal", status: "active",
        owner_type: "account", owner_id: "account-a", icon: "doc", color: "seal",
        updated_at: "2026-11-24T09:30:00Z",
      }],
    } });
    stub.folders.mockResolvedValue({ status: 200, body: {
      folders: [{ id: "f1", real_path: "/Users/u/公文", is_primary: true, available: true }],
    } });
    renderChat(<Chat sessionId={null} agentId={null} />);
    await userEvent.click(await screen.findByRole("button", { name: "工作空间" }));
    await userEvent.click(await screen.findByRole("option", { name: /公文整理/ }));
    const input = screen.getByPlaceholderText("输入内容");
    await waitFor(() => expect(document.querySelector(".uw-composer-toolbar")).toHaveTextContent("m-a"));
    fireEvent.change(input, { target: { value: "首条消息" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(stub.send).toHaveBeenCalledTimes(1));
    expect(stub.send.mock.calls[0][0]).toMatchObject({ spaceId: "sp-1", modelId: "m-a" });
  });

  it("空间列表失败显示失败与重试，不伪装成空列表", async () => {
    const stub = stubChat();
    stub.listSpaces.mockResolvedValue({ status: 503, body: { detail: "内核不可达" } });
    renderChat(<Chat sessionId={null} agentId={null} />);
    await userEvent.click(await screen.findByRole("button", { name: "工作空间" }));
    const dialog = await screen.findByRole("dialog", { name: "选择工作空间" });
    expect(within(dialog).getByText("工作空间加载失败")).toBeInTheDocument();
    expect(within(dialog).queryByText("没有匹配的工作空间")).toBeNull();
    expect(within(dialog).getByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
  });

  it("文件夹查询失败时空间禁用但提示状态未知", async () => {
    const stub = stubChat();
    stub.listSpaces.mockResolvedValue({ status: 200, body: {
      spaces: [{
        id: "sp-1", name: "公文整理", kind: "normal", status: "active",
        owner_type: "account", owner_id: "account-a", icon: "doc", color: "seal",
        updated_at: "2026-11-24T09:30:00Z",
      }],
    } });
    stub.folders.mockResolvedValue({ status: 503, body: { detail: "文件夹查询失败" } });
    renderChat(<Chat sessionId={null} agentId={null} />);
    await userEvent.click(await screen.findByRole("button", { name: "工作空间" }));
    const option = await screen.findByRole("option", { name: /公文整理/ });
    expect(option).toHaveAttribute("aria-disabled", "true");
    expect(option).toHaveAttribute("title", "文件夹状态暂不可用");
  });

  it("草稿发送携带 draftId 与模型，建立后进入会话路由", async () => {
    const stub = stubChat();
    renderChat(<Chat sessionId={null} agentId={null} />);
    const input = await screen.findByPlaceholderText("输入内容");
    await waitFor(() => expect(document.querySelector(".uw-composer-toolbar")).toHaveTextContent("m-a"));
    fireEvent.change(input, { target: { value: "首条消息" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(stub.send).toHaveBeenCalledTimes(1));
    expect(stub.send.mock.calls[0][0]).toMatchObject({
      text: "首条消息", modelId: "m-a", draftId: expect.any(String),
    });
    expect(await screen.findByText("会话已建立")).toBeInTheDocument();
  });

  it("创建失败保留输入并提供重试", async () => {
    const stub = stubChat();
    stub.send.mockResolvedValue({ status: 409, code: "CHAT_SEND_FAILED", detail: "创建失败", body: {} });
    renderChat(<Chat sessionId={null} agentId={null} />);
    const input = await screen.findByPlaceholderText("输入内容");
    await waitFor(() => expect(document.querySelector(".uw-composer-toolbar")).toHaveTextContent("m-a"));
    fireEvent.change(input, { target: { value: "保留这条消息" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
    expect(input).toHaveValue("保留这条消息");
    expect(stub.send).toHaveBeenCalledTimes(1);
  });

  it("发送结果未知时保留草稿且不自动重放", async () => {
    const stub = stubChat();
    stub.send.mockResolvedValue({ status: 409, code: "CHAT_RESULT_UNKNOWN", detail: "超时", body: {} });
    renderChat(<Chat sessionId={null} agentId={null} />);
    const input = await screen.findByPlaceholderText("输入内容");
    await waitFor(() => expect(document.querySelector(".uw-composer-toolbar")).toHaveTextContent("m-a"));
    fireEvent.change(input, { target: { value: "可能已发送" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText(/发送结果未知/)).toBeInTheDocument();
    expect(stub.send).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("会话已建立")).toBeNull();
  });

  it("工作空间入口把草稿空间与模型带入 /chat", async () => {
    stubChat();
    window.uwork.workspace.list = vi.fn().mockResolvedValue({ status: 200, body: {
      spaces: [{ id: "s1", name: "空间一", kind: "normal", status: "active", owner_type: "account", owner_id: "account-a" }],
    } });
    function DraftEntry() {
      const startDraft = useChatDraft();
      return <button onClick={() => void startDraft({ spaceId: "s1", modelId: "m-b" })}>进入空间草稿</button>;
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/settings/workspaces"]}>
          <Routes>
            <Route path="/settings/workspaces" element={<DraftEntry />} />
            <Route path="/chat" element={<Chat sessionId={null} agentId={null} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "进入空间草稿" }));
    expect(await screen.findByLabelText("新会话空态")).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector(".uw-chat-composer")).toHaveTextContent("空间一"));
    await waitFor(() => expect(document.querySelector(".uw-composer-toolbar")).toHaveTextContent("m-b"));
  });

  it("草稿期切换模型按账号保存，已建立会话切换失败不改本地值", async () => {
    const stub = stubChat();
    const view = renderChat(<Chat sessionId={null} agentId={null} />);
    await userEvent.click(await screen.findByRole("button", { name: "模型" }));
    const option = await screen.findByRole("option", { name: "m-b" });
    await userEvent.click(option);
    await waitFor(() => expect(stub.setLastModel).toHaveBeenCalledWith("m-b"));
    view.unmount();

    stub.setModel.mockResolvedValue({ status: 409, body: { status: "conflict" } });
    renderChat(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    await userEvent.click(await screen.findByRole("button", { name: "模型" }));
    const conflictOption = await screen.findByRole("option", { name: "m-b" });
    await userEvent.click(conflictOption);
    await waitFor(() => expect(stub.setModel).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("本轮不可切换，请结束后重试")).toBeInTheDocument();
    expect(stub.setModel).toHaveBeenCalledTimes(1);
  });
});

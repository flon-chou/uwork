// Task 12 测试迁移（计划 §14 Step6）：Chat 改 snapshot/send/setModel/onStream 新桥，
// 删除 prepareDraft/ensureSession/modelConfig 断言；用户外部提交 8858769 的断言意图
// （间距/占位提示类）已在其现状之上迁移，不回退。

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { contentText, type ContentPart } from "../../../../shared/chat-capabilities";
import { resetDraftMemory } from "../Chat";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamEnvelope } from "../../../../shared/chat-events";
import ChatWorkspace from "../chat/ChatWorkspace";
import { AttachmentPanelProvider, useAttachmentPanel } from "../../components/attachmentPanelStore";
import { authStore } from "../../authStore";

const model = (id: string, available = true) => ({
  model_id: id, model_class: "openai_chat", label: id,
  provider: "deepseek", icon_url: "https://cloud.test/model-icons/deepseek.svg", status: "active",
  context_size: 100000, output_size: 10000, supports_thinking: false,
  thinking_forced: false, is_available: available,
  unavailable_reason: available ? null : "模型下线", display_group: null,
  sort_order: 0, default_level: "off", default_window_tokens: 102400,
  level_map: {}, price: null,
  slider_bounds: null, has_official_card: true, model_purpose: "chat", billing_profile: "chat_token",
});

interface ChatHarness {
  chat: Record<string, ReturnType<typeof vi.fn>>;
  settings: Record<string, ReturnType<typeof vi.fn>>;
  workspace: Record<string, ReturnType<typeof vi.fn>>;
  emit: (envelope: StreamEnvelope) => void;
  listeners: Set<(envelope: StreamEnvelope) => void>;
}

function stubChat(overrides: {
  snapshot?: unknown; send?: unknown; history?: unknown; setModel?: unknown; setPermissionMode?: unknown;
  getRound?: unknown;
} = {}): ChatHarness {
  const listeners = new Set<(envelope: StreamEnvelope) => void>();
  const chat: Record<string, ReturnType<typeof vi.fn>> = {
    send: (overrides.send as ReturnType<typeof vi.fn>) ?? vi.fn().mockResolvedValue({
      status: 200, body: { status: "accepted", session_id: "s-new", agent_id: "agent-new" },
    }),
    snapshot: (overrides.snapshot as ReturnType<typeof vi.fn>) ?? vi.fn().mockResolvedValue({
      status: 404, body: { detail: "no session" },
    }),
    history: (overrides.history as ReturnType<typeof vi.fn>) ?? vi.fn().mockResolvedValue({
      status: 200, body: { messages: [], event_cursor: null, has_more: false },
    }),
    open: vi.fn().mockResolvedValue({ ok: true, stream_id: "st-1" }),
    attachReady: vi.fn().mockResolvedValue({ ok: true, count: 0 }),
    close: vi.fn().mockResolvedValue({ ok: true }),
    interrupt: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    getRound: (overrides.getRound as ReturnType<typeof vi.fn>) ?? vi.fn().mockResolvedValue({ status: 404, body: { detail: "none" } }),
    resume: vi.fn().mockResolvedValue({ status: 200, body: { status: "dispatched", reply_id: "r1" } }),
    answer: vi.fn().mockResolvedValue({ status: 200, body: { status: "dispatched", reply_id: "r1" } }),
    reconcile: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    pendingDispatches: vi.fn().mockResolvedValue({ status: 200, body: { dispatches: [] } }),
    getDispatch: vi.fn().mockResolvedValue({ status: 200, body: { status: "accepted" } }),
    setModel: (overrides.setModel as ReturnType<typeof vi.fn>) ?? vi.fn().mockResolvedValue({
      status: 200, body: { status: "applied", effective: { model: "m-b" } },
    }),
    setPermissionMode: (overrides.setPermissionMode as ReturnType<typeof vi.fn>) ?? vi.fn().mockResolvedValue({
      status: 200, body: { permission_mode: "accept_edits" },
    }),
    listSessions: vi.fn().mockResolvedValue({ status: 200, by_session: [], spaces: [] }),
    openExternal: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
    onStream: vi.fn((listener: (envelope: StreamEnvelope) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  const settings = {
    models: vi.fn().mockResolvedValue({ overlay_available: true, models: [model("m-a"), model("m-b")] }),
    preferences: vi.fn().mockResolvedValue({ status: 200, pref_version: 1, defaults: {}, overrides: {} }),
    getLastModel: vi.fn().mockResolvedValue({ model_id: null }),
    setLastModel: vi.fn().mockResolvedValue({ ok: true }),
    getLastPermissionMode: vi.fn().mockResolvedValue({ permission_mode: "accept_edits" }),
    setLastPermissionMode: vi.fn().mockResolvedValue({ ok: true }),
    getAppearance: vi.fn().mockResolvedValue({ selection: "system" }),
    setAppearance: vi.fn().mockResolvedValue({ selection: "system", recovered: false }),
  };
  const workspace = {
    list: vi.fn().mockResolvedValue({ status: 200, body: { spaces: [] } }),
    folders: vi.fn().mockResolvedValue({ status: 200, body: { folders: [] } }),
  };
  vi.stubGlobal("uwork", {
    chat,
    settings,
    workspace,
    attachments: {
      setOwner: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
      clearOwner: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
      cleanupOwner: vi.fn().mockResolvedValue({ status: 200, body: {} }),
      list: vi.fn().mockResolvedValue({ status: 200, body: { attachments: [] } }),
      pick: vi.fn().mockResolvedValue({ status: 200, canceled: false, attachments: [], directories: [] }),
      remove: vi.fn().mockResolvedValue({ status: 200, body: {} }),
      onChanged: vi.fn(() => () => {}),
    },
    org: { me: vi.fn().mockResolvedValue({ status: 200, body: { organization: null } }) },
    // 合并自 main（品牌图标轮）：标题栏品牌图标按 BYOK 供应商预设解析（icon_url）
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
    billing: {
      ledger: vi.fn().mockResolvedValue({ status: 200, body: { page: 0, size: 20, total: 0, items: [] } }),
      pricing: vi.fn().mockResolvedValue({
        status: 200,
        body: {
          rate_version: 1,
          generated_at: "2026-11-01T00:00:00Z",
          models: ["m-a", "m-b"].map((id, index) => ({
            model_id: id,
            provider: "deepseek",
            rate_version: 1,
            effective_from: "2026-11-01T00:00:00Z",
            effective_to: null,
            input_uncached_credits_per_mtok: "100",
            cache_read_credits_per_mtok: "10",
            cache_write_credits_per_mtok: "20",
            output_credits_per_mtok: "50",
            thinking_output_credits_per_mtok: null,
            min_charge_credits: "0",
            reference_multiplier: index === 0 ? 0.2 : 0.18,
            tiers: [],
            time_bands: [],
          })),
          upcoming: [],
        },
      }),
    },
    auth: { getLastAccount: vi.fn().mockResolvedValue({ email: null }) },
    app: { dataRoot: vi.fn().mockResolvedValue("/tmp/uwork") },
  });
  return { chat, settings, workspace, emit: (envelope) => listeners.forEach((listener) => listener(envelope)), listeners };
}

const SESSION_SNAPSHOT = {
  status: 200,
  body: {
    session_id: "s-chat-1", agent_id: "agent-1", editing: false, active_edit: null,
    lifecycle: "completed", event_cursor: "cursor-1", model_id: "m-a",
    permission_mode: "accept_edits",
    messages: [
      { message_id: "u-1", role: "user", client_message_id: "cmid-1",
        blocks: [{ type: "text", id: "b-1", markdown: "历史问题", stream_state: "done" }] },
      { message_id: "a-1", role: "assistant",
        blocks: [{ type: "text", id: "b-2", markdown: "历史回答正文", stream_state: "done" }] },
    ],
  },
};

function LocationProbe(): React.ReactNode {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

/** 面板状态探针：聊天页测试不挂应用壳，直接读取停靠区 store 收到的空间与已开文档。 */
function PanelProbe(): React.ReactNode {
  const { spaceId, workspace, browser } = useAttachmentPanel();
  return (
    <>
      <div data-testid="panel-probe">
        {`${spaceId ?? "none"}|${workspace.openFiles.map((file) => file.key).join(",")}`}
      </div>
      <div data-testid="browser-probe">
        {browser.pages.map((page) => page.url).join(",")}
      </div>
    </>
  );
}

function renderWorkspace(initialEntries: string[]): { queryClient: QueryClient; unmount: () => void } {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={initialEntries}>
        <AttachmentPanelProvider>
          <Routes>
            <Route path="/chat/*" element={<><ChatWorkspace /><LocationProbe /></>} />
            <Route path="/" element={<div>首页</div>} />
          </Routes>
          <PanelProbe />
        </AttachmentPanelProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { queryClient, unmount: () => utils.unmount() };
}

function envelope(sessionId: string, streamId: string, seq: number, event: StreamEnvelope["event"]): StreamEnvelope {
  return { stream_id: streamId, seq, event_id: `e-${seq}`, session_id: sessionId, event };
}

/** 会话内发送回显同一 session（内核单会话语义；否则跨会话迁移会让代际门丢信封）。 */
function sessionEchoSend(): ReturnType<typeof vi.fn> {
  return vi.fn().mockResolvedValue({
    status: 200, body: { status: "accepted", session_id: "s-chat-1", agent_id: "agent-1" },
  });
}

function lastCmid(stub: ChatHarness): string {
  const call = stub.chat.send.mock.calls.at(-1)?.[0] as { client_message_id?: string } | undefined;
  return call?.client_message_id ?? "";
}

/** 经输入区发送一条消息，返回本次 client_message_id（dispatch_started 挂接占位用）。 */
async function sendFirst(stub: ChatHarness, text: string): Promise<string> {
  const input = screen.getByRole("textbox");
  await waitFor(() => expect(document.querySelector(".uw-composer-toolbar")).toHaveTextContent("m-a"));
  await userEvent.type(input, text);
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(stub.chat.send).toHaveBeenCalledTimes(1));
  return lastCmid(stub);
}

beforeEach(() => {
  resetDraftMemory();
  authStore.set({ accountId: "account-a", email: "a@example.com" });
});

afterEach(() => {
  vi.useRealTimers();
  resetDraftMemory();
  authStore.set(null);
  vi.unstubAllGlobals();
});

describe("Chat 会话工作台（新桥）", () => {
  it("新会话空态：hero＋输入卡＋预置网格同簇，无会话标题行", async () => {
    stubChat();
    renderWorkspace(["/chat"]);
    expect(screen.getByLabelText("新会话空态")).toBeInTheDocument();
    expect(screen.getByText("试试这样开始")).toBeInTheDocument();
    expect(await screen.findByRole("textbox")).toBeEnabled();
    expect(document.querySelector(".uw-chat-empty-page")).not.toBeNull();
    // 七轮反馈 R7：空态不渲染会话标题行，窗口拖拽改由顶缘透明条承担
    expect(document.querySelector(".uw-chat-head")).toBeNull();
    expect(document.querySelector(".uw-chat-empty-drag.uw-drag")).not.toBeNull();
    // 同簇：hero→输入卡→预置网格同一居中列，且 DOM 序一致
    const stack = document.querySelector(".uw-chat-empty-stack");
    const hero = document.querySelector(".uw-chat-empty-hero");
    const composer = document.querySelector(".uw-composer-shell");
    const prompts = document.querySelector(".uw-chat-empty-prompts");
    expect(stack).not.toBeNull();
    expect(hero).not.toBeNull();
    expect(composer).not.toBeNull();
    expect(prompts).not.toBeNull();
    expect(stack!.contains(hero)).toBe(true);
    expect(stack!.contains(composer)).toBe(true);
    expect(stack!.contains(prompts)).toBe(true);
    expect(hero!.compareDocumentPosition(composer!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(composer!.compareDocumentPosition(prompts!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("进入会话经外部切换屏障：snapshot→消息落地→open/attachReady", async () => {
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT) });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.snapshot).toHaveBeenCalledWith("s-chat-1"));
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: "s-chat-1", agent_id: "agent-1", after: null }),
    ));
    expect(await screen.findByText("历史回答正文")).toBeInTheDocument();
    expect(stub.chat.attachReady).toHaveBeenCalledWith("st-1");
  });

  it("历史 LLM 消息 footer 显示轮记录的真实结束时间（不猜、不以页面时间代填）", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue({
        ...SESSION_SNAPSHOT,
        body: {
          ...SESSION_SNAPSHOT.body,
          messages: [
            SESSION_SNAPSHOT.body.messages[0],
            // 官方助手消息的 reply_id 即 message_id（快照/历史同一口径）
            { message_id: "r-old", role: "assistant",
              blocks: [{ type: "text", id: "b-2", markdown: "历史回答正文", stream_state: "done" }] },
          ],
          rounds: [{
            session_id: "s-chat-1", reply_id: "r-old", local_version: 3, run_state: "terminal",
            finished_reason: "completed", stop_reason: null, worked_ms: 0,
            segment_started_at: null, terminal_at: "2026-12-08T02:03:04+00:00", monitor: null,
          }],
        },
      }),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    expect(await screen.findByText("历史回答正文")).toBeInTheDocument();
    const endTime = await waitFor(() => {
      const node = document.querySelector(".uw-chat-end-time");
      expect(node).not.toBeNull();
      return node;
    });
    expect(endTime?.textContent).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(endTime?.textContent).not.toContain("未记录");
    void stub;
  });

  it("已有会话标题栏显示真实所属空间图标，不显示模型/空间/状态文字", async () => {
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT) });
    stub.workspace.list.mockResolvedValue({ status: 200, body: { spaces: [{
      id: "sp-1", name: "公文整理", kind: "normal", status: "active",
      owner_type: "account", owner_id: "account-a", icon: "doc", color: "seal",
      updated_at: "2026-11-24T09:30:00Z",
    }] } });
    stub.chat.listSessions.mockResolvedValue({ status: 200, by_session: [], spaces: [{
      space_id: "sp-1", name: "公文整理", icon: "doc", color: "seal", sessions: [{
        session_id: "s-chat-1", agent_id: "agent-1", name: "会议纪要整理",
        updated_at: "2026-11-24T09:30:00Z", status: "idle", model: "m-a",
      }],
    }] });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    const head = await screen.findByText("会议纪要整理");
    const bar = head.closest(".uw-chat-head") as HTMLElement;
    expect(bar.querySelector(".uw-ws-icon.uw-ws-color-seal")).not.toBeNull();
    expect(bar).toHaveTextContent("会议纪要整理");
    expect(bar.textContent).not.toContain("m-a");
    expect(bar.textContent).not.toContain("公文整理");
    expect(bar.textContent).not.toContain("空闲");
  });

  it("用户消息锚点位于主聊天区（任务监控面板左侧）", async () => {
    const twoTurns = {
      status: 200,
      body: {
        ...SESSION_SNAPSHOT.body,
        messages: [
          ...SESSION_SNAPSHOT.body.messages,
          { message_id: "u-2", role: "user", client_message_id: "cmid-2",
            blocks: [{ type: "text", id: "b-3", markdown: "第二个问题", stream_state: "done" }] },
          { message_id: "a-2", role: "assistant",
            blocks: [{ type: "text", id: "b-4", markdown: "第二个回答", stream_state: "done" }] },
        ],
      },
    };
    stubChat({ snapshot: vi.fn().mockResolvedValue(twoTurns) });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await screen.findByText("历史回答正文");
    const main = document.querySelector(".uw-chat-main");
    const anchors = document.querySelector(".uw-chat-anchors");
    expect(anchors).not.toBeNull();
    expect(anchors?.parentElement).toBe(main);
    const monitor = document.querySelector(".uw-monitor");
    expect(monitor).not.toBeNull();
    expect(monitor?.parentElement).toBe(document.querySelector(".uw-chat-body"));
    expect(main?.nextElementSibling).toBe(monitor);
  });

  it("任务监控网页来源点击在右侧停靠区内置浏览器打开", async () => {
    const website = {
      resource_id: "source_web", role: "source", origin: "web_fetch", entry_kind: "website",
      title: "wttr.in — Weather Report", url: "https://wttr.in/Guangzhou?lang=zh", evidence: [],
    };
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue({
        ...SESSION_SNAPSHOT,
        body: {
          ...SESSION_SNAPSHOT.body,
          rounds: [{
            session_id: "s-chat-1", reply_id: "r-old", local_version: 1, run_state: "terminal",
            finished_reason: "completed", stop_reason: null, worked_ms: 0,
            segment_started_at: null, terminal_at: "2026-12-28T01:00:05+00:00",
            monitor: {
              schema_version: 1, capability_references: [], capabilities: [],
              resources: [website], coverage: [],
            },
          }],
        },
      }),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    fireEvent.click(await screen.findByRole("button", { name: "打开网页 wttr.in — Weather Report" }));
    await waitFor(() => {
      expect(screen.getByTestId("browser-probe").textContent).toBe("https://wttr.in/Guangzhou?lang=zh");
    });
  });

  it("工作空间选择器只列自定义空间，不显示按会话默认空间", async () => {
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT) });
    stub.workspace.list.mockResolvedValue({ status: 200, body: { spaces: [
      { id: "sp-default-1", name: "202612260014-0", kind: "default", status: "active",
        owner_type: "account", owner_id: "account-a", icon: null, color: null,
        updated_at: "2026-12-26T00:14:00Z" },
      { id: "sp-normal-1", name: "公文整理", kind: "normal", status: "active",
        owner_type: "account", owner_id: "account-a", icon: "doc", color: "seal",
        updated_at: "2026-12-25T09:30:00Z" },
    ] } });
    stub.chat.listSessions.mockResolvedValue({ status: 200, by_session: [], spaces: [] });
    renderWorkspace(["/chat"]);
    fireEvent.click(await screen.findByRole("button", { name: "工作空间" }));
    const dialog = await screen.findByRole("dialog", { name: "选择工作空间" });
    expect(within(dialog).getByRole("option", { name: /不指定工作空间/ })).toBeInTheDocument();
    expect(within(dialog).getByRole("option", { name: /公文整理/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole("option", { name: /202612260014-0/ })).toBeNull();
  });

  it("无空间会话标题栏回退文件夹图标，不再显示默认空间文字", async () => {
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT) });
    stub.chat.listSessions.mockResolvedValue({ status: 200, by_session: [{
      session_id: "s-chat-1", agent_id: "agent-1", name: "会议纪要整理",
      updated_at: "2026-11-24T09:30:00Z", status: "idle", model: "m-a",
    }], spaces: [] });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    const head = await screen.findByText("会议纪要整理");
    const bar = head.closest(".uw-chat-head") as HTMLElement;
    expect(bar.querySelector(".uw-ws-icon .anticon-folder")).not.toBeNull();
    expect(bar.textContent).not.toContain("任务默认工作空间");
    expect(screen.queryByText(/按会话默认空间/)).not.toBeInTheDocument();
  });

  it("会话绑定默认空间时，停靠区工作区文件面板跟随该空间", async () => {
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT) });
    stub.chat.listSessions.mockResolvedValue({ status: 200, spaces: [], by_session: [{
      session_id: "s-chat-1", agent_id: "agent-1", name: "创建日报Skill",
      updated_at: "2026-12-11T12:01:00Z", status: "idle", model: "m-a", space_id: "sp-default-1",
    }] });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await screen.findByText("历史回答正文");
    await waitFor(() => expect(screen.getByTestId("panel-probe").textContent).toBe("sp-default-1|"));
  });

  it("点击产物文件：经附件校验取安全元数据后打开文档 tab", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue({
        ...SESSION_SNAPSHOT,
        body: {
          ...SESSION_SNAPSHOT.body,
          rounds: [{
            session_id: "s-chat-1", reply_id: "r-1", local_version: 3, run_state: "terminal",
            finished_reason: "completed", stop_reason: null, worked_ms: 0,
            segment_started_at: null, terminal_at: null,
            monitor: {
              schema_version: 1, capability_references: [], capabilities: [], coverage: [],
              resources: [{
                resource_id: "output_att-out", role: "output", origin: "tool_output",
                entry_kind: "file", attachment_id: "att-out", title: "SKILL.md", change: "write",
                evidence: [{ reply_id: "r-1", tool_call_id: "c-1", fact: "write", state: "succeeded" }],
              }],
            },
          }],
        },
      }),
    });
    const bridge = (window as unknown as {
      uwork: { attachments: Record<string, ReturnType<typeof vi.fn>> };
    }).uwork.attachments;
    bridge.validate = vi.fn().mockResolvedValue({
      status: 200,
      body: { attachment: { attachment_id: "att-out", name: "SKILL.md", size: 120, mime: "text/markdown", status: "ready" } },
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    fireEvent.click(await screen.findByRole("button", { name: "SKILL.md" }));
    await waitFor(() => expect(bridge.validate).toHaveBeenCalledWith("att-out"));
    await waitFor(() => expect(screen.getByTestId("panel-probe").textContent).toContain("attachment:att-out"));
    void stub;
  });

  it("真实信封 REPLY_START/TEXT_BLOCK_DELTA/REPLY_END 驱动流式与终态", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    const cmid = await sendFirst(stub, "给我一段总结");
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r1" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, { type: "REPLY_START", reply_id: "r1" }));
      stub.emit(envelope("s-chat-1", "st-1", 3, {
        type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "正在生成",
      }));
      stub.emit(envelope("s-chat-1", "st-1", 4, {
        type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "回复",
      }));
    });
    await screen.findAllByText(/正在生成回复/); // 气泡正文＋输入区状态双命中
    expect(screen.getByRole("button", { name: "打断当前轮" })).toBeInTheDocument();
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 5, {
        type: "REPLY_END", reply_id: "r1", finished_reason: "completed",
      }));
    });
    // 终态：停止钮退场（状态行随 running 失去；打字机余字异步收口，不作断言面）
    await waitFor(() => expect(screen.queryByRole("button", { name: "打断当前轮" })).toBeNull());
    expect(screen.queryByText("等待工具确认")).toBeNull();
    // 红线：无「消耗明细」链接
    expect(screen.queryByText(/消耗明细/)).toBeNull();
  });

  it("准入 unknown 终态「重新核对」消费既有轮读并按快照刷新，不重发决定", async () => {
    const getRound = vi.fn().mockResolvedValue({
      status: 200,
      body: {
        reply_id: "r-u", status: "closed", state_version: 1, execution_state: "terminal",
        run_state: "terminal", finished_reason: "error", stop_reason: "BILLING_PRECHECK_REQUIRED",
      },
    });
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
      getRound,
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    const cmid = await sendFirst(stub, "请处理准入");
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r-u" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, {
        type: "CUSTOM:chat_admission_unknown", reply_id: "r-u",
        value: { message: "准入网络不可达" },
      }));
    });
    expect(await screen.findByText("暂时无法确认准入，决定未提交。")).toBeInTheDocument();
    const snapshotCalls = stub.chat.snapshot.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "重新核对" }));
    await waitFor(() => expect(getRound).toHaveBeenCalledWith("s-chat-1", "r-u"));
    await waitFor(() => expect(stub.chat.snapshot.mock.calls.length).toBe(snapshotCalls + 1));
    expect(stub.chat.send).toHaveBeenCalledTimes(1);
    expect(stub.chat.resume).not.toHaveBeenCalled();
  });

  it("布局状态机：空态→草稿有消息按会话态布局并显示监控右栏", async () => {
    let release!: (value: { status: number; body: unknown }) => void;
    const send = vi.fn().mockImplementation(() => new Promise<{ status: number; body: unknown }>((resolve) => {
      release = resolve;
    }));
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT), send });
    renderWorkspace(["/chat"]);
    await waitFor(() => expect(document.querySelector(".uw-chat-layout-empty")).not.toBeNull());
    expect(document.querySelector(".uw-chat-body-empty")).not.toBeNull();
    expect(document.querySelector(".uw-chat-layout-session")).toBeNull();

    await sendFirst(stub, "草稿消息");
    await waitFor(() => expect(document.querySelector(".uw-chat-layout-session")).not.toBeNull());
    expect(document.querySelector(".uw-chat-empty-page")).toBeNull();
    expect(document.querySelector(".uw-chat-body-empty")).toBeNull();
    expect(document.querySelector(".uw-chat-body-session")).not.toBeNull();
    // 裁定 11：草稿有消息＝会话态，监控右栏可见（不因 sessionId=null 隐藏）
    expect(document.querySelector(".uw-monitor")).not.toBeNull();
    release({ status: 503, body: {} });
  });

  it("顶栏运行状态图标随生命周期显示与隐藏（aria-label 保留语义）", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await screen.findByText("历史回答正文");
    expect(screen.queryByRole("img", { name: "运行中" })).toBeNull(); // 空闲不渲染
    const cmid = await sendFirst(stub, "开始");
    // 发送回执 accepted 即判受理清空输入，不等 dispatch_started（轮 start 可能被装配拖慢）
    await waitFor(() => expect(screen.getByRole("textbox").textContent).toBe(""));
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r1" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, { type: "REPLY_START", reply_id: "r1" }));
    });
    expect(await screen.findByRole("img", { name: "运行中" })).toBeInTheDocument();
    act(() => stub.emit(envelope("s-chat-1", "st-1", 3, {
      type: "REPLY_END", reply_id: "r1", finished_reason: "completed",
    })));
    await waitFor(() => expect(screen.queryByRole("img", { name: "运行中" })).toBeNull());
  });

  it("发送即清空：不等受理回执，输入立即清空；slow dispatch 期间不残留", async () => {
    let release!: (value: { status: number; body: unknown }) => void;
    const send = vi.fn().mockImplementation(() => new Promise<{ status: number; body: unknown }>((resolve) => {
      release = resolve;
    }));
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT), send });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await screen.findByText("历史回答正文");
    const input = screen.getByRole("textbox");
    await userEvent.type(input, "你能干啥？");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    // 发送即清空（2026-12-24 裁定）：回执未落也已清空，失败不保留草稿
    await waitFor(() => expect(screen.getByRole("textbox").textContent).toBe(""));
    release({ status: 200, body: { status: "accepted", session_id: "s-chat-1", agent_id: "agent-1" } });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(screen.getByRole("textbox").textContent).toBe("");
    // 迟到的 dispatch_started 归并不复活草稿
    const cmid = (send.mock.calls[0][0] as { client_message_id: string }).client_message_id;
    act(() => stub.emit(envelope("s-chat-1", "st-1", 1, {
      type: "CUSTOM:chat_dispatch_started", value: { client_message_id: cmid, reply_id: "r1" },
    })));
    expect(screen.getByRole("textbox").textContent).toBe("");
  });

  it("发送即显生成反馈：draft 占位期顶栏状态图标与官方 Bubble loading 活动指示（四轮反馈：状态提示不在发送框）", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await screen.findByText("历史回答正文");
    const cmid = await sendFirst(stub, "开始生成");
    // 官方事件到达前：草稿占位（lifecycle=draft）已驱动顶栏「运行中」图标；
    // 首帧前无内容走官方 Bubble loading（loadingRender 承载唯一活动指示，点＋文案）；
    // 发送框不出现状态文字（uw-composer-status 已移除），内容内不再有三点脉冲
    expect(await screen.findByRole("img", { name: "运行中" })).toBeInTheDocument();
    expect(document.querySelector(".ant-bubble-loading")).not.toBeNull();
    expect(document.querySelector(".ant-bubble-loading .ant-bubble-body")).toBeNull();
    expect(document.querySelector(".uw-chat-assistant-loading .uw-chat-activity")?.textContent)
      .toContain("处理中");
    expect(document.querySelector(".uw-chat-assistant-footer .uw-chat-activity")).toBeNull();
    expect(document.querySelector(".uw-chat-typing")).toBeNull();
    expect(document.querySelector(".uw-composer-status")).toBeNull();
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r1" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, { type: "REPLY_START", reply_id: "r1" }));
      stub.emit(envelope("s-chat-1", "st-1", 3, {
        type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "已出字",
      }));
    });
    await screen.findByText("已出字");
    // 有内容后：loading 退出，活动指示回到消息末尾 footer 行内（按末帧事实切换文案）
    expect(document.querySelector(".ant-bubble-loading")).toBeNull();
    expect(document.querySelector(".uw-chat-assistant-loading")).toBeNull();
    expect(document.querySelector(".uw-chat-assistant-footer .uw-chat-activity")?.textContent)
      .toContain("正在生成回答");
    await waitFor(() => expect(document.querySelector(".uw-chat-typing")).toBeNull());
  });

  it("REPLY_START 与 REPLY_END 都会刷新侧栏会话状态", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    const { queryClient } = renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    await sendFirst(stub, "给我一段总结");
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const before = invalidateSpy.mock.calls.length;
    act(() => stub.emit(envelope("s-chat-1", "st-1", 1, {
      type: "CUSTOM:chat_dispatch_started",
      value: { client_message_id: lastCmid(stub), reply_id: "r1" },
    })));
    act(() => stub.emit(envelope("s-chat-1", "st-1", 2, { type: "REPLY_START", reply_id: "r1" })));
    await waitFor(() => expect(invalidateSpy.mock.calls.length).toBeGreaterThan(before));
    const midway = invalidateSpy.mock.calls.length;
    act(() => stub.emit(envelope("s-chat-1", "st-1", 3, { type: "REPLY_END", reply_id: "r1", finished_reason: "completed" })));
    await waitFor(() => expect(invalidateSpy.mock.calls.length).toBeGreaterThan(midway));
  });

  it("chat_permission_request 渲染权限卡与停止，无普通确认按钮", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    const cmid = await sendFirst(stub, "读一下纪要");
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r1" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, {
        type: "CUSTOM:chat_permission_request", reply_id: "r1",
        permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1",
        title: "读取文件", summary: "读取文件（已脱敏）", risk: "读取本地文件内容", scope: "当前会话工作区",
      }));
    });
    expect(await screen.findByText(/需要你的确认/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /允许一次 读取文件/ })).toBeInTheDocument();
    // 三轮反馈：权限卡位于发送框上方（发送框保留），消息流内不内嵌
    const slot = document.querySelector(".uw-chat-hitl-slot");
    expect(slot).not.toBeNull();
    expect(slot?.contains(screen.getByRole("region", { name: "权限确认" }))).toBe(true);
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    const composerRoot = document.querySelector(".uw-chat-composer") as HTMLElement;
    expect(slot!.compareDocumentPosition(composerRoot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 打断入口保留
    expect(screen.getAllByRole("button", { name: "打断当前轮" }).length).toBeGreaterThanOrEqual(1);
  });

  it("权限卡单卡决定即调用 chat.resume（单元素 decisions）", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    const cmid = await sendFirst(stub, "读一下纪要");
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r1" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, {
        type: "CUSTOM:chat_permission_request", reply_id: "r1",
        permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1",
        title: "读取文件", summary: "读取附件", risk: "低", scope: "本次",
      }));
    });
    // 单卡决定即独立 resume（无独立「提交决定」按钮）
    fireEvent.click(await screen.findByRole("button", { name: /允许一次/ }));
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(1));
    expect(stub.chat.resume).toHaveBeenCalledWith({
      session_id: "s-chat-1", agent_id: "agent-1", reply_id: "r1",
      decisions: [{ tool_call_id: "t1", request_digest: "d1", confirmed: true }],
    });
    expect(screen.queryByRole("button", { name: "提交决定" })).toBeNull();
    // 三轮反馈：resume 受理后该请求立即从卡片消失（不滞留「决定已派发」）
    await waitFor(() => expect(screen.queryByRole("region", { name: "权限确认" })).toBeNull());
  });

  it("同轮两条待决请求：逐卡决定即各自独立 resume（不整包等待）", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    const cmid = await sendFirst(stub, "读并写");
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r1" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, {
        type: "CUSTOM:chat_permission_request", reply_id: "r1",
        permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1",
        title: "读取文件", summary: "读取", risk: "低", scope: "本次",
      }));
      stub.emit(envelope("s-chat-1", "st-1", 3, {
        type: "CUSTOM:chat_permission_request", reply_id: "r1",
        permission_request_id: "p2", tool_call_id: "t2", request_digest: "d2",
        title: "写入结果", summary: "写入", risk: "中", scope: "本次",
      }));
    });
    // 第一张卡决定即提交（官方部分确认合法：只拒多余 id，未提交 ASKING 由官方再挂起）
    fireEvent.click(await screen.findByRole("button", { name: /允许一次 读取文件/ }));
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(1));
    expect(stub.chat.resume).toHaveBeenNthCalledWith(1, {
      session_id: "s-chat-1", agent_id: "agent-1", reply_id: "r1",
      decisions: [{ tool_call_id: "t1", request_digest: "d1", confirmed: true }],
    });
    // 第二张卡不受第一张在途影响，仍可独立决定
    fireEvent.click(await screen.findByRole("button", { name: /拒绝 写入结果/ }));
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(2));
    expect(stub.chat.resume).toHaveBeenNthCalledWith(2, expect.objectContaining({
      decisions: [{ tool_call_id: "t2", request_digest: "d2", confirmed: false }],
    }));
    // 两张卡均已受理：卡组退场
    await waitFor(() => expect(screen.queryByRole("region", { name: "权限确认" })).toBeNull());
  });

  it("失败回退按请求精确作用：已提交卡不因后续失败复活（防幽灵卡）", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    stub.chat.resume
      .mockResolvedValueOnce({ status: 200, body: { status: "dispatched", reply_id: "r1" } })
      .mockResolvedValueOnce({ status: 200, body: { status: "admission_unknown", reply_id: "r1", code: "CHAT_ADMISSION_UNKNOWN" } });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    const cmid = await sendFirst(stub, "读并写");
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r1" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, {
        type: "CUSTOM:chat_permission_request", reply_id: "r1",
        permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1",
        title: "读取文件", summary: "读取", risk: "低", scope: "本次",
      }));
      stub.emit(envelope("s-chat-1", "st-1", 3, {
        type: "CUSTOM:chat_permission_request", reply_id: "r1",
        permission_request_id: "p2", tool_call_id: "t2", request_digest: "d2",
        title: "写入结果", summary: "写入", risk: "中", scope: "本次",
      }));
    });
    fireEvent.click(await screen.findByRole("button", { name: /允许一次 读取文件/ }));
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(1));
    // 第一张卡受理后立即退场
    await waitFor(() => expect(screen.queryByText("读取文件")).toBeNull());
    fireEvent.click(await screen.findByRole("button", { name: /拒绝 写入结果/ }));
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(2));
    // 第二次失败只回退本次决定的请求：第一张卡不得以「幽灵」形态复活
    expect(await screen.findByText(/云端暂不可达/)).toBeInTheDocument();
    expect(screen.queryByText("读取文件")).toBeNull();
    const item = screen.getByText("写入结果").closest("article") as HTMLElement;
    expect(within(item).getByRole("button", { name: /拒绝 写入结果/ })).toBeEnabled();
  });

  it("用户消息有复制/重新编辑，助手消息无操作按钮", async () => {
    stubChat({ snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT) });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    expect(await screen.findByText("历史问题")).toBeInTheDocument();
    const copy = screen.getByRole("button", { name: "复制" });
    expect(copy.closest(".uw-chat-user-actions")).not.toBeNull(); // 气泡下方操作行
    expect(copy.querySelector(".anticon-copy")).not.toBeNull(); // icon 按钮（无文字）
    expect(screen.getByRole("button", { name: "重新编辑" }).querySelector(".anticon-edit")).not.toBeNull();
    const assistant = screen.getByText("历史回答正文").closest(".uw-chat-assistant-blocks");
    expect(assistant).not.toBeNull();
    expect(within(assistant as HTMLElement).queryByRole("button", { name: "复制" })).toBeNull();
  });

  /** 历史分页桩：按调用次序逐页返回「更早消息N」，前 limit 页仍有更多。 */
  function pagedHistory(limit: number): { history: ReturnType<typeof vi.fn>; calls: () => number } {
    let count = 0;
    const history = vi.fn().mockImplementation(async () => {
      count += 1;
      return { status: 200, body: {
        messages: [{ message_id: `m-e-${count}`, role: "user",
          blocks: [{ type: "text", id: `b-e-${count}`, markdown: `更早消息${count}`, stream_state: "done" }] }],
        has_more: count < limit,
      } };
    });
    return { history, calls: () => count };
  }

  it("触顶自动加载更早：移除手动按钮且分页不重开流", async () => {
    const page = pagedHistory(3);
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      history: page.history,
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await screen.findByText("历史回答正文");
    // U-1：不再提供「加载更早消息」按钮
    expect(screen.queryByRole("button", { name: "加载更早消息" })).toBeNull();
    // 触顶自动触发（jsdom 零几何即触顶条件）：第一页 before=u-1
    await waitFor(() => expect(stub.chat.history).toHaveBeenCalledTimes(1));
    expect(stub.chat.history).toHaveBeenCalledWith({ sessionId: "s-chat-1", before: "u-1" });
    // 滚动容器触顶（Bubble autoScroll 列反向坐标：负 scrollTop）驱动下一页
    const scrollBox = document.querySelector(".ant-bubble-list-scroll-box") as HTMLElement;
    expect(scrollBox).not.toBeNull();
    scrollBox.scrollTop = -800;
    fireEvent.scroll(scrollBox);
    await screen.findByText("更早消息2");
    expect(stub.chat.history).toHaveBeenCalledWith({ sessionId: "s-chat-1", before: "m-e-1" }); // 游标链推进
    expect(stub.chat.open).toHaveBeenCalledTimes(1); // 分页不重开流
    expect(screen.queryByRole("button", { name: "加载更早消息" })).toBeNull();
  });

  it("前插后按 scrollHeight 差值校正视口：相对位置不跳", async () => {
    const page = pagedHistory(2);
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      history: page.history,
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await screen.findByText("历史回答正文");
    await waitFor(() => expect(stub.chat.history).toHaveBeenCalledTimes(1));
    const scrollBox = document.querySelector(".ant-bubble-list-scroll-box") as HTMLElement;
    // 模拟滚动几何：每插入一页「更早消息」内容增高 500
    Object.defineProperty(scrollBox, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(scrollBox, "scrollHeight", {
      configurable: true,
      get: () => 2000 + 500 * ((scrollBox.textContent?.match(/更早消息/g) ?? []).length),
    });
    scrollBox.scrollTop = -4000; // 反向列坐标（入口页已插入 1 条，scrollHeight=2500）：topGap=-1900，触顶
    fireEvent.scroll(scrollBox);
    expect(await screen.findByText("更早消息2")).toBeInTheDocument(); // 触顶驱动第二页
    expect(page.calls()).toBe(2); // 入口探测 1 次＋触顶 1 次（旧游标重复触发被幂等前插去重）
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    // 锚定口径（浏览器实测）：列反向容器 scrollTop 距底坐标——前插后视口天然稳定，不回拨；
    // 常规坐标容器按 scrollHeight 差值（500）回补。
    const reversed = getComputedStyle(scrollBox).flexDirection === "column-reverse";
    await waitFor(() => expect(scrollBox.scrollTop).toBe(reversed ? -4000 : -3500));
    expect(page.calls()).toBe(2); // 校正/续读不产生重复分页
  });

  it("加载在途时触顶不重复发起", async () => {
    let release!: (value: { status: number; body: unknown }) => void;
    const pending = new Promise<{ status: number; body: unknown }>((resolve) => { release = resolve; });
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      history: vi.fn()
        .mockResolvedValueOnce({ status: 200, body: { messages: [], has_more: true } })
        .mockImplementationOnce(() => pending),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await screen.findByText("历史回答正文");
    await waitFor(() => expect(stub.chat.history).toHaveBeenCalledTimes(1));
    const scrollBox = document.querySelector(".ant-bubble-list-scroll-box") as HTMLElement;
    scrollBox.scrollTop = -800;
    fireEvent.scroll(scrollBox);
    await waitFor(() => expect(stub.chat.history).toHaveBeenCalledTimes(2));
    fireEvent.scroll(scrollBox);
    fireEvent.scroll(scrollBox);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(stub.chat.history).toHaveBeenCalledTimes(2); // 在途守卫：不重复发起
    release({ status: 200, body: { messages: [], has_more: false } });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  });

  it("附件按钮位于输入卡内左侧工具组（权限模式选择器同组）", async () => {
    const stub = stubChat();
    renderWorkspace(["/chat"]);
    const add = await screen.findByRole("button", { name: "添加附件" });
    expect(add.closest(".uw-composer-tools-left")).not.toBeNull(); // 卡内左组
    expect(add.closest(".uw-composer-shell")).not.toBeNull();
    expect(add.closest(".uw-composer-below")).toBeNull(); // 不再挂卡外工具行
    expect(screen.getByRole("button", { name: "权限模式" }).closest(".uw-composer-tools-left"))
      .toBe(add.closest(".uw-composer-tools-left"));
    const uwork = (window as unknown as { uwork: { attachments: { pick: ReturnType<typeof vi.fn> } } }).uwork;
    fireEvent.click(add);
    await waitFor(() => expect(uwork.attachments.pick).toHaveBeenCalledTimes(1));
    expect(stub.chat.send).not.toHaveBeenCalled();
  });

  it("输入区只承载选中附件：owner 清单不推断待发送，消息条仍呈现已发送附件", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue({
        status: 200,
        body: {
          ...SESSION_SNAPSHOT.body,
          messages: [
            {
              message_id: "u-1", role: "user", client_message_id: "cmid-1",
              blocks: [
                { type: "attachment", id: "att-1", attachment_id: "att-1", name: "纪要.docx", size: 2048, mime: "text/markdown", status: "attached" },
                { type: "text", id: "b-1", markdown: "请看纪要", stream_state: "done" },
              ],
            },
            SESSION_SNAPSHOT.body.messages[1],
          ],
        },
      }),
      send: sessionEchoSend(),
    });
    const uwork = (window as unknown as { uwork: { attachments: { list: ReturnType<typeof vi.fn> } } }).uwork;
    uwork.attachments.list.mockResolvedValue({
      status: 200,
      body: {
        attachments: [
          { attachment_id: "att-1", name: "纪要.docx", size: 2048, mime: "text/markdown", status: "attached" },
          { attachment_id: "att-2", name: "通知.pdf", size: 1024, mime: "application/pdf", status: "ready" },
        ],
      },
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    // 清单里的附件都不是本次选中：输入区不出现（不再按状态推断待发送）
    await waitFor(() => expect(document.querySelector(".uw-chat-user-attachments")?.textContent).toContain("纪要.docx"));
    expect(document.querySelector(".uw-attachment-composer")).toBeNull();
  });

  it("选中附件：登记成功即进输入区，移除调内核移除并出清单", async () => {
    stubChat();
    const uwork = (window as unknown as {
      uwork: { attachments: { pick: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> } };
    }).uwork;
    uwork.attachments.pick.mockResolvedValue({
      status: 200, canceled: false, directories: [],
      attachments: [{ attachment_id: "att-9", name: "新文件.pdf", size: 1024, mime: "application/pdf", status: "ready" }],
    });
    renderWorkspace(["/chat"]);
    fireEvent.click(await screen.findByRole("button", { name: "添加附件" }));
    const list = await waitFor(() => {
      const node = document.querySelector(".uw-attachment-composer");
      expect(node?.textContent).toContain("新文件.pdf");
      return node as HTMLElement;
    });
    fireEvent.click(list.querySelector('[class*="file-card-list-remove"]') as HTMLElement);
    await waitFor(() => expect(uwork.attachments.remove).toHaveBeenCalledWith("att-9"));
    await waitFor(() => expect(document.querySelector(".uw-attachment-composer")).toBeNull());
  });

  it("预置问题只填入输入框，不直接发送", async () => {
    const stub = stubChat();
    renderWorkspace(["/chat"]);
    fireEvent.click(await screen.findByText("把这份通知改写为正式公文口径"));
    expect(screen.getByRole("textbox")).toHaveTextContent("把这份通知改写为正式公文口径");
    expect(stub.chat.send).not.toHaveBeenCalled();
  });

  it("无可用模型时 Enter 不发送", async () => {
    const stub = stubChat();
    stub.settings.models.mockResolvedValue({ overlay_available: true, models: [] });
    renderWorkspace(["/chat"]);
    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(screen.getAllByRole("button", { name: "暂无可用模型" })[0]).toBeDisabled());
    await userEvent.type(input, "首条消息");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(stub.chat.send).not.toHaveBeenCalled();
    await screen.findAllByText(/暂无可用模型/); // 模型选择器＋输入区内联提示双命中
  });

  it("草稿首轮发送走内核新载荷并 replace 进入会话路由", async () => {
    const stub = stubChat();
    renderWorkspace(["/chat"]);
    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(document.querySelector(".uw-composer-toolbar")).toHaveTextContent("m-a"));
    await userEvent.type(input, "首条消息");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(stub.chat.send).toHaveBeenCalledTimes(1));
    const payload = stub.chat.send.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      owner_type: "draft",
      payload: { text: "首条消息", model_id: "m-a", permission_mode: "accept_edits" },
    });
    expect(typeof payload.client_message_id).toBe("string");
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/chat/s-new/agent-new"));
  });

  it("发送 unknown 不自动重发", async () => {
    const stub = stubChat({
      send: vi.fn().mockResolvedValue({
        status: 200, body: { status: "unknown", error_code: "CHAT_RESULT_UNKNOWN" },
      }),
    });
    renderWorkspace(["/chat"]);
    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(document.querySelector(".uw-composer-toolbar")).toHaveTextContent("m-a"));
    await userEvent.type(input, "可能已发送");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(stub.chat.send).toHaveBeenCalledTimes(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(stub.chat.send).toHaveBeenCalledTimes(1); // 不自动重发（§7.1）
    expect(screen.queryByTestId("location")).not.toHaveTextContent("/chat/s-new");
    expect(screen.getByRole("textbox").textContent).toBe(""); // 发送即清空，不保留草稿
    expect(await screen.findByText("发送结果未知")).toBeInTheDocument(); // 原因与「核对」由提示条承接
  });

  it("草稿失败：提示条「编辑后重发」回填输入框并按普通发送提交", async () => {
    const send = vi.fn()
      .mockResolvedValueOnce({ status: 422, body: { detail: "reference invalid" } })
      .mockResolvedValue({ status: 200, body: { status: "accepted", session_id: "s-new", agent_id: "agent-new" } });
    const stub = stubChat({ send });
    renderWorkspace(["/chat"]);
    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(document.querySelector(".uw-composer-toolbar")).toHaveTextContent("m-a"));
    await userEvent.type(input, "待重发内容");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await userEvent.click(await screen.findByRole("button", { name: "编辑后重发" }));
    // 草稿未开轮：没有可截断的会话历史，回填输入框进入普通编辑而非截断编辑模式
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveTextContent("待重发内容"));
    expect(screen.queryByText(/重新发送将覆盖/)).toBeNull();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    const second = send.mock.calls[1][0] as { owner_type: string; payload: { text: string } };
    expect(second.owner_type).toBe("draft");
    expect(second.payload.text).toBe("待重发内容");
  });

  it("草稿期切换模型按账号保存，不触达 setModel", async () => {
    const stub = stubChat();
    renderWorkspace(["/chat"]);
    await userEvent.click(await screen.findByRole("button", { name: "模型" }));
    await userEvent.click(await screen.findByRole("option", { name: "m-b" }));
    await waitFor(() => expect(stub.settings.setLastModel).toHaveBeenCalledWith("m-b"));
    expect(stub.chat.setModel).not.toHaveBeenCalled();
  });

  it("显示状态关闭的模型不出现在选择器，草稿默认模型跳过它", async () => {
    const stub = stubChat();
    stub.settings.preferences.mockResolvedValue({
      status: 200, pref_version: 1, defaults: {}, overrides: { "m-a": { display: false } },
    });
    renderWorkspace(["/chat"]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent("m-b"));
    await userEvent.click(screen.getByRole("button", { name: "模型" }));
    expect(screen.getByRole("option", { name: "m-b" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "m-a" })).toBeNull();
  });

  it("会话内模型切换走 chat.setModel 新形；冲突不改本地值", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      setModel: vi.fn().mockResolvedValue({ status: 409, body: { status: "conflict" } }),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await userEvent.click(await screen.findByRole("button", { name: "模型" }));
    await userEvent.click(await screen.findByRole("option", { name: "m-b" }));
    await waitFor(() => expect(stub.chat.setModel).toHaveBeenCalledTimes(1));
    expect(stub.chat.setModel).toHaveBeenCalledWith({ sessionId: "s-chat-1", model_id: "m-b" });
    expect(await screen.findByText("本轮不可切换，请结束后重试")).toBeInTheDocument();
    expect(stub.settings.setLastModel).not.toHaveBeenCalled();
  });

  it("会话内切换自定义模型后保留 custom 身份并可继续发送", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      setModel: vi.fn().mockResolvedValue({
        status: 200,
        body: { status: "applied", effective: { model: "upstream-model" } },
      }),
      send: sessionEchoSend(),
    });
    const custom = {
      ...model("byok:m1"),
      label: "我的自定义模型",
      source: "custom",
      provider: "custom",
      icon_url: null,
      purpose: "chat",
    };
    stub.settings.models.mockResolvedValue({
      overlay_available: true,
      models: [model("m-a"), model("m-b"), custom],
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await screen.findByText("历史回答正文");
    await userEvent.click(await screen.findByRole("button", { name: "模型" }));
    await userEvent.click(screen.getByRole("radio", { name: "自定义" }).closest("label") as HTMLElement);
    await userEvent.click(await screen.findByRole("option", { name: /我的自定义模型/ }));

    await waitFor(() => expect(stub.settings.setLastModel).toHaveBeenCalledWith("byok:m1"));
    const input = screen.getByRole("textbox");
    await userEvent.type(input, "继续发送");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(stub.chat.send).toHaveBeenCalledTimes(1));
    expect(stub.chat.send.mock.calls[0]?.[0]).toMatchObject({ payload: { model_id: "byok:m1" } });
    expect(screen.queryByText("暂无可用模型，暂时无法发送")).not.toBeInTheDocument();
  });

  it("草稿期切换权限模式按账号保存，不发请求", async () => {
    const stub = stubChat();
    renderWorkspace(["/chat"]);
    await userEvent.click(await screen.findByRole("button", { name: "权限模式" }));
    await userEvent.click(await screen.findByRole("option", { name: /每次询问/ }));
    await waitFor(() => expect(stub.settings.setLastPermissionMode).toHaveBeenCalledWith("default"));
    expect(stub.chat.setPermissionMode).not.toHaveBeenCalled();
  });

  it("会话内切换权限模式走 chat.setPermissionMode；409 提示轮次结束后可切换", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      setPermissionMode: vi.fn().mockResolvedValue({
        status: 409,
        body: {
          detail: {
            code: "CHAT_PERMISSION_MODE_CONFLICT",
            message: "轮次运行中，暂不能切换权限模式，轮次结束后再试",
          },
        },
      }),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await screen.findByText("历史回答正文");
    await userEvent.click(screen.getByRole("button", { name: "权限模式" }));
    await userEvent.click(await screen.findByRole("option", { name: /每次询问/ }));
    await waitFor(() => expect(stub.chat.setPermissionMode).toHaveBeenCalledWith({
      sessionId: "s-chat-1", permission_mode: "default",
    }));
    expect(await screen.findByText(/轮次结束后再试/)).toBeInTheDocument();
    expect(stub.settings.setLastPermissionMode).not.toHaveBeenCalled();
  });

  it("editing 快照显示正在恢复编辑并禁用发送", async () => {
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue({
      status: 200,
      body: {
        session_id: "s-chat-1", agent_id: "agent-1", editing: true,
        active_edit: { client_message_id: "c-9", target_message_id: "u-1", status: "dispatching" },
        lifecycle: "editing",
      },
    }) });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await screen.findAllByText(/正在恢复编辑/); // 标题状态＋弱化提示双命中
    await waitFor(() => expect(screen.getByRole("button", { name: "发送" })).toBeDisabled());
    expect(screen.queryByText("历史回答正文")).not.toBeInTheDocument(); // 部分历史不渲染
  });

  it("侧栏「新会话」收起当前会话回草稿（不预建会话）", async () => {
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT) });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function NavToChat(): React.ReactNode {
      const navigate = useNavigate();
      return <button onClick={() => navigate("/chat", { state: { newDraft: true } })}>去新会话</button>;
    }
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/chat/s-chat-1/agent-1"]}>
          <Routes>
            <Route path="/chat/*" element={<><ChatWorkspace /><NavToChat /></>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    // 侧栏「新会话」＝导航回 /chat；ChatWorkspace 收起会话（pending 守卫在 hook 内）
    fireEvent.click(screen.getByRole("button", { name: "去新会话" }));
    await waitFor(() => expect(stub.chat.close).toHaveBeenCalledWith(expect.objectContaining({ session_id: "s-chat-1", stream_id: "st-1" })));
    expect(await screen.findByLabelText("新会话空态")).toBeInTheDocument();
  });

  it("路由 state 的 draftText 进入草稿时预填输入框，不被草稿记忆覆盖", async () => {
    stubChat();
    // 先留下一个旧草稿到账号级草稿记忆，再模拟「在会话中创建」带入引导语
    const first = renderWorkspace(["/chat"]);
    const firstInput = await screen.findByRole("textbox");
    await userEvent.type(firstInput, "旧草稿");
    first.unmount();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[{
          pathname: "/chat",
          state: { newDraft: true, draftText: "我想创建一个定时任务。" },
        }]}>
          <AttachmentPanelProvider>
            <Routes>
              <Route path="/chat/*" element={<ChatWorkspace />} />
            </Routes>
          </AttachmentPanelProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(input).toHaveTextContent("我想创建一个定时任务。"));
    expect(input).not.toHaveTextContent("旧草稿");
  });

  it("W3 AskUser 按 call ID 回投：dispatched 临时收卡，载荷 results 无扁平 answers", async () => {
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT), send: sessionEchoSend() });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    const cmid = await sendFirst(stub, "请提问");
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r-ask" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, {
        type: "CUSTOM:chat_awaiting_external", reply_id: "r-ask",
        asks: [{ tool_call_id: "call-9", questions: [{
          question: "选哪个方案？", header: "方案", context: null,
          options: [{ label: "A (Recommended)", description: "方案A" },
            { label: "B", description: "方案B" }],
          multi_select: false,
        }] }],
      }));
    });
    fireEvent.click(await screen.findByRole("radio", { name: /B/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    await waitFor(() => expect(stub.chat.answer).toHaveBeenCalledWith({
      session_id: "s-chat-1", agent_id: "agent-1", reply_id: "r-ask",
      results: [{
        tool_call_id: "call-9",
        answers: [{ question: "选哪个方案？", selected: ["B"], other: null }],
      }],
    }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "等待回答" })).toBeNull());
  });

  it("W3 waiting_admission 未送达：卡保留原答；delivery_unknown 不锁卡（2026-12-09 裁定）", async () => {
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT), send: sessionEchoSend() });
    stub.chat.answer.mockResolvedValueOnce({
      status: 200, body: { status: "waiting_admission", reply_id: "r-ask" },
    }).mockResolvedValueOnce({
      status: 200, body: { status: "delivery_unknown", reply_id: "r-ask", code: "CHAT_RESULT_UNKNOWN" },
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    const cmid = await sendFirst(stub, "请提问");
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r-ask" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, {
        type: "CUSTOM:chat_awaiting_external", reply_id: "r-ask",
        asks: [{ tool_call_id: "call-9", questions: [{
          question: "选哪个方案？", header: "方案", context: null,
          options: [{ label: "A", description: "方案A" }, { label: "B", description: "方案B" }],
          multi_select: false,
        }] }],
      }));
    });
    fireEvent.click(await screen.findByRole("radio", { name: /B/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    expect(await screen.findByText(/等待可用名额/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /B/ })).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    expect(await screen.findByText(/暂时无法核对官方结果/)).toBeInTheDocument();
    // 裁定一：卡片不得永久只读，保留原答可改可重提
    expect(screen.getByRole("radio", { name: /A/ })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "提交回答" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "核对" })).toBeNull();
  });

  it("W1 受理即导航：快照延迟/未返回也进入会话，已发消息不丢", async () => {
    const never = new Promise<never>(() => {});
    const stub = stubChat({
      snapshot: vi.fn().mockReturnValue(never),
      send: vi.fn().mockResolvedValue({
        status: 200, body: { status: "accepted", session_id: "s-chat-1", agent_id: "agent-1" },
      }),
    });
    renderWorkspace(["/chat"]);
    await waitFor(() => expect(screen.getByRole("textbox")).toBeInTheDocument());
    await sendFirst(stub, "受理后仍在");
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent(
      "/chat/s-chat-1/agent-1",
    ));
    // 导航先于 snapshot/attach：本地已发消息仍在本会话 store 中
    expect(screen.getByText("受理后仍在")).toBeInTheDocument();
    expect(stub.chat.open).not.toHaveBeenCalled(); // attach 仍可异步等待
  });

  it("终态耗时来自 latest_round 轮记录（重启/切会话后仍可见）", async () => {
    const snapshot = {
      status: 200,
      body: {
        session_id: "s-chat-1", agent_id: "agent-1", editing: false, active_edit: null,
        lifecycle: "completed", event_cursor: "cursor-1", model_id: "m-a",
        messages: [
          { message_id: "u-1", role: "user",
            blocks: [{ type: "text", id: "b-1", markdown: "历史问题", stream_state: "done" }] },
          { message_id: "a-1", role: "assistant",
            blocks: [{ type: "text", id: "b-2", markdown: "历史回答正文", stream_state: "done" }] },
        ],
        latest_round: {
          session_id: "s-chat-1", reply_id: "a-1", local_version: 5, run_state: "terminal",
          finished_reason: "completed", stop_reason: null,
          worked_ms: 125_000, segment_started_at: null, monitor: null,
        },
      },
    };
    stubChat({ snapshot: vi.fn().mockResolvedValue(snapshot) });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    expect(await screen.findByText(/耗时 2分5秒/)).toBeInTheDocument();
  });

  it("回合头耗时只用已定格值：进行中累加值不显示", async () => {
    const snapshot = {
      status: 200,
      body: {
        session_id: "s-chat-1", agent_id: "agent-1", editing: false, active_edit: null,
        lifecycle: "completed", event_cursor: "cursor-1", model_id: "m-a",
        messages: [
          { message_id: "u-1", role: "user",
            blocks: [{ type: "text", id: "b-1", markdown: "历史问题", stream_state: "done" }] },
          { message_id: "a-1", role: "assistant",
            blocks: [{ type: "text", id: "b-2", markdown: "历史回答正文", stream_state: "done" }] },
        ],
        latest_round: {
          session_id: "s-chat-1", reply_id: "a-1", local_version: 5, run_state: "running",
          finished_reason: "", stop_reason: null,
          worked_ms: 4_200, segment_started_at: null, terminal_at: null, monitor: null,
        },
      },
    };
    stubChat({ snapshot: vi.fn().mockResolvedValue(snapshot) });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    expect(await screen.findByText("历史回答正文")).toBeInTheDocument();
    expect(screen.queryByText(/耗时/)).toBeNull();
  });

  it("回合头耗时的权威 0 仍显示（已定格）", async () => {
    const snapshot = {
      status: 200,
      body: {
        session_id: "s-chat-1", agent_id: "agent-1", editing: false, active_edit: null,
        lifecycle: "completed", event_cursor: "cursor-1", model_id: "m-a",
        messages: [
          { message_id: "u-1", role: "user",
            blocks: [{ type: "text", id: "b-1", markdown: "历史问题", stream_state: "done" }] },
          { message_id: "a-1", role: "assistant",
            blocks: [{ type: "text", id: "b-2", markdown: "历史回答正文", stream_state: "done" }] },
        ],
        latest_round: {
          session_id: "s-chat-1", reply_id: "a-1", local_version: 5, run_state: "terminal",
          finished_reason: "completed", stop_reason: null,
          worked_ms: 0, segment_started_at: null, terminal_at: null, monitor: null,
        },
      },
    };
    stubChat({ snapshot: vi.fn().mockResolvedValue(snapshot) });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    expect(await screen.findByText(/耗时 0秒/)).toBeInTheDocument();
  });

  it("离线态任务监控重试：走手动重连恢复 live 流", async () => {
    vi.useFakeTimers();
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT) });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    for (let i = 0; i < 20 && stub.chat.open.mock.calls.length === 0; i += 1) {
      await act(async () => { await Promise.resolve(); });
    }
    expect(stub.chat.open).toHaveBeenCalled();

    stub.chat.open.mockResolvedValue({ ok: false });
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "TRANSPORT_ERROR", message: "连接中断",
      }));
    });
    for (const delay of [1000, 2000, 5000, 30000, 30000]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("监控读取失败，已有内容保留")).toBeInTheDocument();

    stub.chat.open.mockResolvedValue({ ok: true, stream_id: "st-9" });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    for (let i = 0; i < 20; i += 1) {
      await act(async () => { await Promise.resolve(); });
    }
    expect(stub.chat.open).toHaveBeenLastCalledWith(
      expect.objectContaining({ session_id: "s-chat-1" }),
    );
    expect(screen.queryByText("监控读取失败，已有内容保留")).toBeNull();
  });
});

/** fix-f1 修复域：权限卡状态与快照 lifecycle（C-1/F1/F2 同根；红测先行）。 */
describe("fix-f1：权限卡按请求派生与快照 lifecycle", () => {
  /** 顶栏运行状态图标语义（2026-12-01 整改轮：状态改动画 icon，aria-label 承载语义；空闲不渲染）。 */
  const statusLabel = (): string | null =>
    document.querySelector(".uw-chat-head .uw-chat-status")?.getAttribute("aria-label") ?? null;

  /** 带指定顶层 lifecycle 的快照响应（正常视图：main projectSnapshotForRenderer 恒写顶层 lifecycle）。 */
  function snapshotWith(lifecycle: string) {
    return {
      status: 200,
      body: {
        session_id: "s-chat-1", agent_id: "agent-1", editing: false, active_edit: null,
        lifecycle, event_cursor: "cursor-1", model_id: "m-a",
        messages: [
          { message_id: "u-1", role: "user",
            blocks: [{ type: "text", id: "b-1", markdown: "历史问题", stream_state: "done" }] },
          { message_id: "a-1", role: "assistant",
            blocks: [{ type: "text", id: "b-2", markdown: "历史回答正文", stream_state: "done" }] },
        ],
      },
    };
  }

  /** 驱动到「权限请求 #1 待决」：发送→dispatch→chat_permission_request。 */
  async function driveToPendingPermission(
    stub: ChatHarness,
    request: { id: string; toolCallId: string; digest: string; title: string; seq: number },
  ): Promise<void> {
    const cmid = await sendFirst(stub, "读一下纪要");
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r1" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", request.seq, {
        type: "CUSTOM:chat_permission_request", reply_id: "r1",
        permission_request_id: request.id, tool_call_id: request.toolCallId,
        request_digest: request.digest,
        title: request.title, summary: `${request.title}（已脱敏）`, risk: "低", scope: "本次",
      }));
    });
  }

  it("F2：同一轮第二次权限请求立即可交互，头部随 lifecycle 等待/运行切换", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    await driveToPendingPermission(stub, { id: "pr-1", toolCallId: "t1", digest: "d1", title: "读取文件", seq: 2 });
    // 权限请求 #1 待决：头部为「等待工具确认」（修复前运行时 lifecycle 恒 running）
    await waitFor(() => expect(statusLabel()).toBe("等待工具确认"));
    fireEvent.click(await screen.findByRole("button", { name: /允许一次 读取文件/ }));
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(1));
    await act(async () => {}); // 冲刷 submitDecisions 的 resume Promise
    // 用户已提交（USER_CONFIRM_RESULT）：头部回到「运行中」（修复前 lifecycle 恒 running，不出现该窗口）
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 3, { type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: ["t1"] }));
    });
    await waitFor(() => expect(statusLabel()).toBe("运行中"));
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 4, {
        type: "CUSTOM:chat_permission_request", reply_id: "r1",
        permission_request_id: "pr-2", tool_call_id: "t2", request_digest: "d2",
        title: "写入结果文件", summary: "写入结果文件（已脱敏）", risk: "中", scope: "本次",
      }));
    });
    // 新权限请求 #2 到达：轮再次等待用户（头部回「等待工具确认」），但卡片必须立即可交互
    await waitFor(() => expect(statusLabel()).toBe("等待工具确认"));
    // 第二个权限请求立即可交互：按钮可用、无「决定已派发」
    const item2 = (await screen.findByText("写入结果文件")).closest("article") as HTMLElement;
    const allow2 = within(item2).getByRole("button", { name: /允许一次 写入结果文件/ });
    expect(allow2).toBeEnabled();
    expect(within(item2).queryByText(/决定已派发/)).toBeNull();
    fireEvent.click(allow2);
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(2));
    expect(stub.chat.resume).toHaveBeenLastCalledWith(expect.objectContaining({
      decisions: [{ tool_call_id: "t2", request_digest: "d2", confirmed: true }],
    }));
  });

  it("USER_CONFIRM_RESULT 时同轮另有未决权限块：lifecycle 保持等待工具确认（独立复核 P2-3）", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    await driveToPendingPermission(stub, { id: "pr-1", toolCallId: "t1", digest: "d1", title: "读取文件", seq: 2 });
    await waitFor(() => expect(statusLabel()).toBe("等待工具确认"));
    fireEvent.click(await screen.findByRole("button", { name: /允许一次 读取文件/ }));
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(1));
    await act(async () => {});
    // 提交后、官方确认广播前，又到达一个新的权限请求 #2（仍待决）
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 3, {
        type: "CUSTOM:chat_permission_request", reply_id: "r1",
        permission_request_id: "pr-2", tool_call_id: "t2", request_digest: "d2",
        title: "写入结果文件", summary: "写入结果文件（已脱敏）", risk: "中", scope: "本次",
      }));
    });
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 4, { type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: ["t1"] }));
    });
    // #2 仍待决：轮仍在等待用户，头部不得误报「运行中」
    await waitFor(() => expect(statusLabel()).toBe("等待工具确认"));
    expect(statusLabel()).not.toBe("运行中");
  });

  it("C-1：resume 体态 permission_conflict 提示权限请求已变化并按快照刷新确认项", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    stub.chat.resume.mockResolvedValue({
      status: 200, body: { status: "permission_conflict", reply_id: "r1", code: "CHAT_PERMISSION_CONFLICT" },
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    await driveToPendingPermission(stub, { id: "pr-1", toolCallId: "t1", digest: "d1", title: "读取文件", seq: 2 });
    fireEvent.click(await screen.findByRole("button", { name: /允许一次 读取文件/ }));
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/权限请求已变化/)).toBeInTheDocument();
    expect(screen.queryByText(/权限校验冲突/)).toBeNull();
    // 快照刷新后按权威确认项重建（旧快照无该请求 → 卡组退场，不滞留本地派发态）
    await waitFor(() => expect(screen.queryByRole("region", { name: "权限确认" })).toBeNull());
    // 未走 waiting_admission：无准入重试入口
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  });

  it("C-1：resume 体态 interrupted 时提示本轮已打断且不滞留已派发", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    stub.chat.resume.mockResolvedValue({ status: 200, body: { status: "interrupted", reply_id: "r1" } });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    await driveToPendingPermission(stub, { id: "pr-1", toolCallId: "t1", digest: "d1", title: "读取文件", seq: 2 });
    fireEvent.click(await screen.findByRole("button", { name: /允许一次 读取文件/ }));
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("本轮已打断")).toBeInTheDocument();
    const item = screen.getByText("读取文件").closest("article") as HTMLElement;
    expect(within(item).getByRole("button", { name: /允许一次 读取文件/ })).toBeEnabled();
    expect(within(item).queryByText(/决定已派发/)).toBeNull();
  });

  it("四轮反馈：USER_CONFIRM_RESULT 已翻 submitting 后 resume 失败，卡片回退可交互（不滞留已派发）", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    let releaseResume: ((value: unknown) => void) | null = null;
    stub.chat.resume.mockImplementation(() => new Promise((resolve) => {
      releaseResume = resolve;
    }));
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    await driveToPendingPermission(stub, { id: "pr-1", toolCallId: "t1", digest: "d1", title: "读取文件", seq: 2 });
    fireEvent.click(await screen.findByRole("button", { name: /允许一次 读取文件/ }));
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(1));
    // 内核先广播 USER_CONFIRM_RESULT（pending→submitting），再返回失败体态
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 3, { type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: ["t1"] }));
    });
    expect(await screen.findByText(/决定已派发/)).toBeInTheDocument();
    // 传输域失败：弱化提示，决定未下发、不占容量，卡在原地回退（不触发快照刷新）
    act(() => {
      releaseResume?.({ status: 200, body: { status: "admission_unknown", reply_id: "r1", code: "CHAT_ADMISSION_UNKNOWN" } });
    });
    expect(await screen.findByText(/云端暂不可达/)).toBeInTheDocument();
    // submitting 已回退 pending：决定按钮恢复可用
    const item = screen.getByText("读取文件").closest("article") as HTMLElement;
    expect(within(item).getByRole("button", { name: /允许一次 读取文件/ })).toBeEnabled();
  });

  it("四轮反馈：工具结果证据收口已决权限块并呈现进执行链（卡片退场）", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    await driveToPendingPermission(stub, { id: "pr-1", toolCallId: "t1", digest: "d1", title: "读取文件", seq: 2 });
    fireEvent.click(await screen.findByRole("button", { name: /允许一次 读取文件/ }));
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(1));
    // 工具结果到达（success 证据）：权限块 settle 为 allowed，执行链出现「已允许」弱行
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 3, {
        type: "CUSTOM:chat_tool_result_summary", reply_id: "r1", tool_call_id: "t1",
        state: "success", summary: "工具执行成功", result_text: "ok",
      }));
    });
    await waitFor(() => expect(screen.queryByRole("region", { name: "权限确认" })).toBeNull());
    await waitFor(() => {
      const rows = [...document.querySelectorAll('.uw-step-item[data-kind="permission"]')];
      expect(rows.some((row) => row.textContent?.includes("已允许"))).toBe(true);
    });
  });

  it("四轮反馈：轮终态后滞留 submitting 权限卡立即失效（不依赖结果事件送达）", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    await driveToPendingPermission(stub, { id: "pr-1", toolCallId: "t1", digest: "d1", title: "读取文件", seq: 2 });
    // 决定已派发（submitting）：真机实测轮完成时卡滞留该状态
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 3, { type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: ["t1"] }));
    });
    expect(await screen.findByText(/决定已派发/)).toBeInTheDocument();
    // 轮正常收口：卡必须立即消失（后端实证 11 个工具调用全部 finished，卡为滞留投影）
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 4, { type: "REPLY_END", reply_id: "r1", finished_reason: "completed" }));
    });
    await waitFor(() => expect(screen.queryByRole("region", { name: "权限确认" })).toBeNull());
  });

  it("F1：快照顶层 lifecycle=running 落到末条 assistant，头部运行中且输入区呈停止钮", async () => {
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(snapshotWith("running")) });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    expect(await screen.findByText("历史回答正文")).toBeInTheDocument();
    await waitFor(() => expect(statusLabel()).toBe("运行中"));
    // 照既有对 Composer 的断言方式：busy 态呈现打断钮
    expect(screen.getByRole("button", { name: "打断当前轮" })).toBeInTheDocument();
  });

  it("F1：快照顶层 lifecycle=awaiting_permission 头部等待工具确认", async () => {
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(snapshotWith("awaiting_permission")) });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    expect(await screen.findByText("历史回答正文")).toBeInTheDocument();
    await waitFor(() => expect(statusLabel()).toBe("等待工具确认"));
    expect(screen.getByRole("button", { name: "打断当前轮" })).toBeInTheDocument();
  });

  it("F1：快照顶层 lifecycle=completed 头部空闲且无打断钮", async () => {
    const stub = stubChat({ snapshot: vi.fn().mockResolvedValue(snapshotWith("completed")) });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    expect(await screen.findByText("历史回答正文")).toBeInTheDocument();
    await waitFor(() => expect(statusLabel()).toBeNull()); // 空闲：状态图标不渲染
    expect(screen.queryByRole("button", { name: "打断当前轮" })).toBeNull();
  });
});

describe("resume 按域分流（2026-12-06 契约）", () => {
  /** 驱动到「权限请求待决 → 决定提交」并返回该次 resume 的失败体态。 */
  async function driveFailedResume(body: Record<string, unknown>): Promise<ChatHarness> {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    stub.chat.resume.mockResolvedValue({ status: 200, body });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    const cmid = await sendFirst(stub, "读一下纪要");
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r1" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, {
        type: "CUSTOM:chat_permission_request", reply_id: "r1",
        permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1",
        title: "读取文件", summary: "读取", risk: "低", scope: "本次",
      }));
    });
    fireEvent.click(await screen.findByRole("button", { name: /允许一次 读取文件/ }));
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(1));
    await act(async () => {});
    return stub;
  }

  it("credential_invalid：登录态失效文案＋重登入口，决定卡片回退可交互", async () => {
    await driveFailedResume({ status: "credential_invalid", reply_id: "r1", code: "CHAT_CREDENTIAL_INVALID" });
    expect(await screen.findByText(/登录态已失效，请重新登录/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新登录" })).toBeInTheDocument();
    const item = screen.getByText("读取文件").closest("article") as HTMLElement;
    expect(within(item).getByRole("button", { name: /允许一次 读取文件/ })).toBeEnabled();
    expect(screen.queryByText(/权限校验冲突/)).toBeNull();
  });

  it("admission_unknown：弱化提示云端暂不可达，不显示权限文案", async () => {
    await driveFailedResume({ status: "admission_unknown", reply_id: "r1", code: "CHAT_ADMISSION_UNKNOWN" });
    expect(await screen.findByText(/云端暂不可达/)).toBeInTheDocument();
    expect(screen.queryByText(/权限校验冲突/)).toBeNull();
    // 决定未下发：卡留在原地，按钮恢复可重试
    const item = screen.getByText("读取文件").closest("article") as HTMLElement;
    expect(within(item).getByRole("button", { name: /允许一次 读取文件/ })).toBeEnabled();
  });

  it("round_terminal：提示本轮已结束并收口该轮（卡组退场）", async () => {
    await driveFailedResume({ status: "round_terminal", reply_id: "r1", code: "CHAT_ROUND_TERMINAL" });
    expect(await screen.findByText(/本轮已结束/)).toBeInTheDocument();
    expect(screen.queryByText(/权限校验冲突/)).toBeNull();
    await waitFor(() => expect(screen.queryByRole("region", { name: "权限确认" })).toBeNull());
  });

  it("permission_conflict：提示权限请求已变化并按快照刷新卡组", async () => {
    await driveFailedResume({ status: "permission_conflict", reply_id: "r1", code: "CHAT_PERMISSION_CONFLICT" });
    expect(await screen.findByText(/权限请求已变化/)).toBeInTheDocument();
    expect(screen.queryByText(/权限校验冲突/)).toBeNull();
    await waitFor(() => expect(screen.queryByRole("region", { name: "权限确认" })).toBeNull());
  });
});

describe("总是允许规则通道（2026-12-06 契约）", () => {
  it("live 权限请求携 suggested_rules：卡面出现「总是允许」，决定携规则经 resume 下发", async () => {
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    const cmid = await sendFirst(stub, "读一下纪要");
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r1" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, {
        type: "CUSTOM:chat_permission_request", reply_id: "r1",
        permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1",
        title: "读取文件", summary: "读取", risk: "低", scope: "本次",
        suggested_rules: [{ tool_name: "Read", rule_content: "/workspace/**", behavior: "allow", source: "suggested" }],
      }));
    });
    fireEvent.click(await screen.findByRole("button", { name: "总是允许 读取文件" }));
    await waitFor(() => expect(stub.chat.resume).toHaveBeenCalledTimes(1));
    // 回传即官方 PermissionRule 四字段（source 必填；内核只透传不造数）
    expect(stub.chat.resume).toHaveBeenCalledWith({
      session_id: "s-chat-1", agent_id: "agent-1", reply_id: "r1",
      decisions: [{
        tool_call_id: "t1", request_digest: "d1", confirmed: true,
        rules: [{ tool_name: "Read", rule_content: "/workspace/**", behavior: "allow", source: "suggested" }],
      }],
    });
  });
});

describe("修正轮回归（B-1/S-1/S-5）", () => {
  afterEach(() => {
    authStore.set(null);
    vi.unstubAllGlobals();
  });

  it("B-1 尾随空白消息：payload.text 与 content_parts 同源且可发送", async () => {
    const stub = stubChat();
    renderWorkspace(["/chat"]);
    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(document.querySelector(".uw-composer-toolbar")).toHaveTextContent("m-a"));
    await userEvent.type(input, "尾随空白 ");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(stub.chat.send).toHaveBeenCalledTimes(1));
    const payload = (stub.chat.send.mock.calls[0][0] as {
      payload: { text: string; content_parts?: ContentPart[] };
    }).payload;
    expect(payload.text).toBe("尾随空白");
    expect(contentText(payload.content_parts ?? [])).toBe(payload.text);
  });

  it("插件 hooks 拒绝发送：提示条透出拒绝原因", async () => {
    const send = vi.fn().mockResolvedValue({
      status: 403,
      body: { detail: { code: "HOOKS_REQUEST_DENIED", message: "禁止提交密钥" } },
    });
    stubChat({ send });
    renderWorkspace(["/chat"]);
    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(document.querySelector(".uw-composer-toolbar")).toHaveTextContent("m-a"));
    await userEvent.type(input, "测试拒绝");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("本次请求被拒绝：禁止提交密钥")).toBeInTheDocument();
  });

  it("S-1 先失败后成功：发送即清空且失败只留提示条，重发成功后回到空输入", async () => {
    const send = vi.fn()
      .mockResolvedValueOnce({ status: 422, body: { detail: "reference invalid" } })
      .mockResolvedValue({ status: 200, body: { status: "accepted", session_id: "s-new", agent_id: "agent-new" } });
    const stub = stubChat({ send });
    renderWorkspace(["/chat"]);
    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(document.querySelector(".uw-composer-toolbar")).toHaveTextContent("m-a"));
    await userEvent.type(input, "第一次");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    // 发送即清空；失败原因由输入框上方提示条承接，未开轮占位不渲染助手失败气泡
    await waitFor(() => expect(screen.getByRole("textbox").textContent).toBe(""));
    expect(await screen.findByText("消息发送失败，请重试。")).toBeInTheDocument();
    expect(document.querySelector(".uw-chat-assistant-blocks")).toBeNull();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    const retryInput = screen.getByRole("textbox");
    await userEvent.type(retryInput, "第二次");
    expect(screen.getByRole("button", { name: "发送" })).toBeEnabled();
    fireEvent.keyDown(retryInput, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    const cmid2 = (send.mock.calls[1][0] as { client_message_id: string }).client_message_id;
    act(() => {
      stub.emit(envelope("s-new", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started", value: { client_message_id: cmid2, reply_id: "r2" },
      }));
      stub.emit(envelope("s-new", "st-1", 2, { type: "REPLY_END", reply_id: "r2", finished_reason: "completed" }));
    });
    await waitFor(() => expect(screen.getByRole("textbox").textContent).toBe(""));
  });
});

describe("修正轮 2：D7 跨页草稿保留", () => {
  afterEach(() => {
    authStore.set(null);
    vi.unstubAllGlobals();
  });

  it("D7 跨页导航（卸载/回页）保留 owner 草稿，不落盘", async () => {
    authStore.set({ accountId: "account-a", email: "a@example.com" });
    stubChat();
    const first = renderWorkspace(["/chat"]);
    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(document.querySelector(".uw-composer-toolbar")).toHaveTextContent("m-a"));
    await userEvent.type(input, "跨页草稿");
    first.unmount();
    renderWorkspace(["/chat"]);
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveTextContent("跨页草稿"));
  });
});

describe("终态补读：terminal_at 后到时 footer 即时补齐（W7 真机走查缺口）", () => {
  it("REPLY_END 先于内核封账：首读 null、封账后可读，footer 须自行补齐而非等切走再回", async () => {
    const pendingBody = {
      session_id: "s-chat-1", reply_id: "r1", status: "closed", state_version: 1,
      local_version: 5, run_state: "terminal", finished_reason: "completed",
      terminal_at: null, monitor: null,
    };
    // 按 replyId 确定性应答：r1 前两次读（REPLY_END 补读＋轮询首拍）内核尚未封账，
    // 之后只有 terminal_at 后到——版本与计时都不变。
    const reads: Record<string, number> = {};
    const getRound = vi.fn(async (_sessionId: string, replyId: string) => {
      if (replyId !== "r1") return { status: 404, body: { detail: "none" } };
      const nth = (reads.r1 = (reads.r1 ?? 0) + 1);
      return {
        status: 200,
        body: nth <= 2 ? pendingBody : {
          ...pendingBody, local_version: 6, terminal_at: "2026-12-09T03:00:00+00:00",
        },
      };
    });
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
      getRound,
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    const cmid = await sendFirst(stub, "给我一段总结");
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r1" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, { type: "REPLY_START", reply_id: "r1" }));
      stub.emit(envelope("s-chat-1", "st-1", 3, {
        type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "回复正文",
      }));
      stub.emit(envelope("s-chat-1", "st-1", 4, {
        type: "REPLY_END", reply_id: "r1", finished_reason: "completed",
      }));
    });
    // 断言面＝本轮（r1）消息的 footer；快照里的历史消息无轮记录，不在本用例范围
    const footerOf = (): string | null => {
      const node = [...document.querySelectorAll(".uw-chat-end-time")].at(-1);
      return node?.textContent ?? null;
    };
    // 数据已可读：footer 必须自行补齐，不得要求用户切走再回
    await waitFor(() => expect(footerOf()).not.toContain("未记录"), { timeout: 8000 });
    expect(footerOf()).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    // 补读确实发生（REPLY_END 那次读到 null，真实值来自后续补读），不是碰巧首读就有
    expect(getRound.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("终态轮投影随流推送（结束时间不靠轮询）", () => {
  it("REPLY_END 后 chat_monitor_updated 携带终态事实即刻补齐 footer 结束时间", async () => {
    // 轮读始终停在未封账形态：证明 footer 的结束时间来自实时推送而非轮询回包
    const getRound = vi.fn(async () => ({
      status: 200,
      body: {
        session_id: "s-chat-1", reply_id: "r1", status: "open", state_version: 1,
        local_version: 5, run_state: "running", finished_reason: "",
        worked_ms: 0, segment_started_at: null, terminal_at: null, monitor: null,
      },
    }));
    const stub = stubChat({
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      send: sessionEchoSend(),
      getRound,
    });
    renderWorkspace(["/chat/s-chat-1/agent-1"]);
    await waitFor(() => expect(stub.chat.open).toHaveBeenCalled());
    const cmid = await sendFirst(stub, "给我一段总结");
    const footerOf = (): string | null => {
      const node = [...document.querySelectorAll(".uw-chat-end-time")].at(-1);
      return node?.textContent ?? null;
    };
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r1" },
      }));
      stub.emit(envelope("s-chat-1", "st-1", 2, { type: "REPLY_START", reply_id: "r1" }));
      stub.emit(envelope("s-chat-1", "st-1", 3, {
        type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "回复正文",
      }));
      stub.emit(envelope("s-chat-1", "st-1", 4, {
        type: "REPLY_END", reply_id: "r1", finished_reason: "completed",
      }));
    });
    await waitFor(() => expect(footerOf()).toBe("结束时间未记录"));
    act(() => {
      stub.emit(envelope("s-chat-1", "st-1", 5, {
        type: "CUSTOM:chat_monitor_updated",
        value: {
          session_id: "s-chat-1", reply_id: "r1", local_version: 6,
          run_state: "terminal", finished_reason: "completed", stop_reason: null,
          worked_ms: 42000, segment_started_at: null,
          terminal_at: "2026-12-25T07:30:54.967185+00:00", monitor: null,
        },
      }));
    });
    await waitFor(() => expect(footerOf()).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/));
  });
});

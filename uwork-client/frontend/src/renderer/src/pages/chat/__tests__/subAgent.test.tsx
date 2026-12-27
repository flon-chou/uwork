// 阶段 C6 定向测试：过程区子 Agent 卡片行、右栏「子 Agent」tab、成员过程流归并与子 Agent 人机回环。

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamEnvelope, StreamEvent } from "../../../../../shared/chat-events";
import { authStore } from "../../../authStore";
import {
  AttachmentPanelProvider, useAttachmentPanel, type AttachmentPanelStore,
} from "../../../components/attachmentPanelStore";
import { WorkspacePanel } from "../../../components/WorkspacePanel";
import ChatWorkspace from "../ChatWorkspace";
import {
  applyMessageEnvelope, applyStreamEnvelope, emptyStreamState,
} from "../UWorkChatProvider";
import { fromHistory } from "../fromHistory";
import type { ChatMessage } from "../UWorkChatProvider";
import {
  applySubAgentEnvelope, beginSubAgentSession, getSubAgentState, resetSubAgents,
  setSubAgentMeta, setSubAgentTeam, useSubAgentState,
} from "../subAgentStore";
import type { SubAgentEnvelope } from "../subAgentStore";
import { SubAgentPanel } from "../../../components/SubAgentPanel";
import { subAgentMemberViews, subAgentRoleLabel, subAgentStatusOf } from "../subAgentModel";

function envelopeOf(seq: number, event: StreamEnvelope["event"]): StreamEnvelope {
  return { stream_id: "stream-1", seq, event_id: `e-${seq}`, session_id: "s-leader", event };
}

function leaderState(): ReturnType<typeof emptyStreamState> {
  const message: ChatMessage = {
    schema_version: 1, message_id: "a-leader-1", reply_id: "a-leader-1", role: "assistant",
    lifecycle: "running", blocks: [{ type: "text", id: "b1", markdown: "已派发子 Agent", stream_state: "done" }],
    transport: "connected",
  };
  return { ...emptyStreamState(), messages: [{ id: message.message_id, message, status: "updating" }] };
}

describe("子 Agent 事件归并（不污染 Leader 消息模型）", () => {
  it("子 Agent 权限请求进入独立待决集合，不写入 Leader 消息、反复到达只 upsert", () => {
    const event: StreamEvent = {
      type: "CUSTOM:chat_permission_request", reply_id: "r-worker-1",
      tool_call_id: "tc-1", permission_request_id: "pr-1",
      title: "写入文件", summary: "写入文件（含目标参数 1 项，已脱敏）",
      risk: "写入本地文件", scope: "当前会话工作区", request_digest: "d-1", state: "pending",
      subagent: { session_id: "s-worker", agent_id: "a-worker", agent_name: "汇总员" },
    };
    const once = applyStreamEnvelope(leaderState(), envelopeOf(1, event));
    expect(once.messages).toHaveLength(1);
    expect(once.messages[0]?.message.message_id).toBe("a-leader-1");
    expect(once.subagentHitl.permissions).toHaveLength(1);
    expect(once.subagentHitl.permissions[0]?.reply_id).toBe("r-worker-1");
    expect(once.subagentHitl.permissions[0]?.block).toMatchObject({
      permission_request_id: "pr-1",
      state: "pending",
      source_subagent: { session_id: "s-worker", agent_id: "a-worker", agent_name: "汇总员" },
    });
    const twice = applyStreamEnvelope(once, envelopeOf(2, event));
    expect(twice.messages).toHaveLength(1);
    expect(twice.subagentHitl.permissions).toHaveLength(1);
  });

  it("子 Agent 问答请求进入待决集合；清除事件按 worker_session_id + reply_id 移卡", () => {
    const askEvent: StreamEvent = {
      type: "CUSTOM:chat_awaiting_external", reply_id: "r-worker-ask",
      asks: [{
        tool_call_id: "ask-tc-1",
        questions: [{
          question: "选哪个方案？", header: "方案", context: null,
          options: [{ label: "A", description: "方案A" }], multi_select: false,
        }],
      }],
      subagent: { session_id: "s-worker", agent_id: "a-worker", agent_name: "检索员" },
    };
    const asked = applyStreamEnvelope(leaderState(), envelopeOf(1, askEvent));
    expect(asked.messages).toHaveLength(1);
    expect(asked.subagentHitl.asks).toHaveLength(1);
    expect(asked.subagentHitl.asks[0]?.block).toMatchObject({
      tool_call_id: "ask-tc-1", state: "pending",
      source_subagent: { session_id: "s-worker", agent_id: "a-worker", agent_name: "检索员" },
    });
    const cleared = applyStreamEnvelope(asked, envelopeOf(2, {
      type: "CUSTOM:chat_subagent_hitl_cleared", worker_session_id: "s-worker", reply_id: "r-worker-ask",
    }));
    expect(cleared.subagentHitl.asks).toHaveLength(0);
    expect(cleared.messages).toHaveLength(1);
  });

  it("来源形状非法的带 subagent 事件丢弃，不回落成 Leader 消息", () => {
    const state = applyStreamEnvelope(leaderState(), envelopeOf(1, {
      type: "CUSTOM:chat_permission_request", reply_id: "r-worker-1",
      tool_call_id: "tc-1", permission_request_id: "pr-1",
      title: "写入文件", state: "pending", subagent: { session_id: "", agent_id: "a-worker" },
    }));
    expect(state.messages).toHaveLength(1);
    expect(state.subagentHitl.permissions).toHaveLength(0);
  });

  it("工具摘要事件保留 AgentCreate 的 name/role/task；快照历史同形", () => {
    const message: ChatMessage = {
      schema_version: 1, message_id: "r-1", reply_id: "r-1", role: "assistant",
      lifecycle: "running", blocks: [{
        type: "tool", id: "tc-1", tool_call_id: "tc-1", title: "子 Agent",
        summary: "子 Agent · 检索员 · Explore", state: "running",
      }], transport: "connected",
    };
    const merged = applyMessageEnvelope(message, envelopeOf(1, {
      type: "CUSTOM:chat_tool_summary", reply_id: "r-1", tool_call_id: "tc-1",
      title: "子 Agent", summary: "子 Agent · 检索员 · Explore", state: "running",
      subagent: { name: "检索员", role: "Explore", task: "请检索全部会议纪要。" },
    }));
    expect(merged.blocks[0]).toMatchObject({
      type: "tool", subagent: { name: "检索员", role: "Explore", task: "请检索全部会议纪要。" },
    });
    const page = fromHistory({
      lifecycle: "completed",
      messages: [{ message_id: "r-2", role: "assistant", blocks: [{
        type: "tool", id: "tc-2", tool_call_id: "tc-2", title: "子 Agent",
        summary: "子 Agent · 汇总员 · GeneralPurpose", state: "success",
        subagent: { name: "汇总员", role: "GeneralPurpose", task: "汇总并汇报。" },
      }] }],
    });
    expect(page.messages[0]?.message.blocks[0]).toMatchObject({
      type: "tool", subagent: { name: "汇总员", role: "GeneralPurpose", task: "汇总并汇报。" },
    });
  });
});

describe("子 Agent 状态与成员流归并", () => {
  beforeEach(() => { resetSubAgents(); });
  afterEach(() => { resetSubAgents(); });

  it("成员状态按官方显式事实直映：活跃取官方 status，idle 取最近回复 finished_reason", () => {
    expect(subAgentStatusOf({
      toolState: "success", memberStatus: "running", lastReplyFinishedReason: "error",
    })).toMatchObject({ label: "运行中", tone: "running" });
    expect(subAgentStatusOf({
      toolState: "success", memberStatus: "awaiting_permission",
    })).toMatchObject({ label: "等待确认", tone: "warning" });
    expect(subAgentStatusOf({
      toolState: "success", memberStatus: "awaiting_external_result",
    })).toMatchObject({ label: "等待回答", tone: "warning" });
    expect(subAgentStatusOf({
      toolState: "success", memberStatus: "idle", lastReplyFinishedReason: "error",
    })).toMatchObject({ label: "已失败", tone: "error" });
    expect(subAgentStatusOf({
      toolState: "success", memberStatus: "idle", lastReplyFinishedReason: "completed",
    })).toMatchObject({ label: "已完成", tone: "success" });
    expect(subAgentStatusOf({
      toolState: "success", memberStatus: "idle", lastReplyFinishedReason: "interrupted",
    })).toMatchObject({ label: "已中断", tone: "muted" });
    expect(subAgentStatusOf({
      toolState: "success", memberStatus: "idle", lastReplyFinishedReason: "exceed_max_iters",
    })).toMatchObject({ label: "已停止", tone: "muted" });
    expect(subAgentStatusOf({
      toolState: "success", memberStatus: "idle",
    })).toMatchObject({ label: "空闲", tone: "muted" });
  });

  it("团队快照直接呈现官方失败终态（idle + finished_reason error）", () => {
    beginSubAgentSession("s-leader");
    setSubAgentTeam({
      id: "team-1",
      leader: { agent_id: "a-leader", session_id: "s-leader", name: "工作台" },
      members: [{
        agent_id: "a-scout", session_id: "s-scout", name: "检索员", status: "idle",
        last_reply_finished_reason: "error", role: "created",
      }],
    });
    setSubAgentMeta({ 检索员: { name: "检索员", role: "Explore", task: "检索任务", toolState: "success" } });
    expect(subAgentMemberViews(getSubAgentState())[0]?.statusLabel).toBe("已失败");
  });

  it("成员流官方事件直接更新成员状态：等待、获准、运行与终态", () => {
    beginSubAgentSession("s-leader");
    setSubAgentTeam({
      id: "team-1",
      leader: { agent_id: "a-leader", session_id: "s-leader", name: "工作台" },
      members: [{
        agent_id: "a-scout", session_id: "s-scout", name: "检索员", status: "running",
        last_reply_finished_reason: "", role: "created",
      }],
    });
    setSubAgentMeta({ 检索员: { name: "检索员", role: "Explore", task: "检索任务", toolState: "success" } });
    applySubAgentEnvelope({
      leader_session_id: "s-leader", session_id: "s-scout",
      event: {
        type: "CUSTOM:chat_subagent_history", name: "chat_subagent_history", has_more: false,
        messages: [{
          message_id: "r-seed", role: "assistant",
          blocks: [{ type: "text", id: "b-seed", markdown: "历史完成", stream_state: "done" }],
        }],
      },
    });
    expect(subAgentMemberViews(getSubAgentState())[0]?.statusLabel).toBe("运行中");
    applySubAgentEnvelope({
      leader_session_id: "s-leader", session_id: "s-scout",
      event: { type: "REPLY_END", reply_id: "r-live", finished_reason: "error" },
    });
    expect(subAgentMemberViews(getSubAgentState())[0]?.statusLabel).toBe("已失败");
    applySubAgentEnvelope({
      leader_session_id: "s-leader", session_id: "s-scout",
      event: { type: "REPLY_START", reply_id: "r-next", block_id: "", name: "检索员", role: "assistant" },
    });
    expect(subAgentMemberViews(getSubAgentState())[0]?.statusLabel).toBe("运行中");
    applySubAgentEnvelope({
      leader_session_id: "s-leader", session_id: "s-scout",
      event: {
        type: "CUSTOM:chat_permission_request", name: "chat_permission_request",
        reply_id: "r-next", permission_request_id: "pr-1", tool_call_id: "tc-1", title: "写入文件",
      },
    });
    expect(subAgentMemberViews(getSubAgentState())[0]?.statusLabel).toBe("等待确认");
    applySubAgentEnvelope({
      leader_session_id: "s-leader", session_id: "s-scout",
      event: { type: "USER_CONFIRM_RESULT", reply_id: "r-next", tool_call_ids: ["tc-1"] },
    });
    expect(subAgentMemberViews(getSubAgentState())[0]?.statusLabel).toBe("运行中");
    applySubAgentEnvelope({
      leader_session_id: "s-leader", session_id: "s-scout",
      event: { type: "REPLY_END", reply_id: "r-next", finished_reason: "completed" },
    });
    expect(subAgentMemberViews(getSubAgentState())[0]?.statusLabel).toBe("已完成");
  });

  it("历史种子不影响成员状态；快照等待经获准切换为运行中", () => {
    beginSubAgentSession("s-leader");
    setSubAgentTeam({
      id: "team-1",
      leader: { agent_id: "a-leader", session_id: "s-leader", name: "工作台" },
      members: [{
        agent_id: "a-scout", session_id: "s-scout", name: "检索员", status: "awaiting_permission",
        last_reply_finished_reason: "error", role: "created",
      }],
    });
    setSubAgentMeta({ 检索员: { name: "检索员", role: "Explore", task: "检索任务", toolState: "success" } });
    applySubAgentEnvelope({
      leader_session_id: "s-leader", session_id: "s-scout",
      event: {
        type: "CUSTOM:chat_subagent_history", name: "chat_subagent_history", has_more: false,
        messages: [{
          message_id: "r-seed", role: "assistant",
          blocks: [{ type: "text", id: "b-seed", markdown: "历史完成", stream_state: "done" }],
        }],
      },
    });
    expect(subAgentMemberViews(getSubAgentState())[0]?.statusLabel).toBe("等待确认");
    applySubAgentEnvelope({
      leader_session_id: "s-leader", session_id: "s-scout",
      event: {
        type: "CUSTOM:chat_permission_request", name: "chat_permission_request",
        reply_id: "r-live", permission_request_id: "pr-1", tool_call_id: "tc-1", title: "写入文件",
      },
    });
    expect(subAgentMemberViews(getSubAgentState())[0]?.statusLabel).toBe("等待确认");
    applySubAgentEnvelope({
      leader_session_id: "s-leader", session_id: "s-scout",
      event: { type: "USER_CONFIRM_RESULT", reply_id: "r-live", tool_call_ids: ["tc-1"] },
    });
    expect(subAgentMemberViews(getSubAgentState())[0]?.statusLabel).toBe("运行中");
  });

  it("角色缺省按 GeneralPurpose；状态按真实信号推导，不伪造耗时", () => {
    expect(subAgentRoleLabel("Explore")).toBe("只读调研");
    expect(subAgentRoleLabel("GeneralPurpose")).toBe("通用");
    expect(subAgentRoleLabel("")).toBe("通用");
    expect(subAgentStatusOf({ toolState: "success", memberStatus: "running" })).toMatchObject({ label: "运行中" });
    expect(subAgentStatusOf({ toolState: "success", memberStatus: "idle" })).toMatchObject({ label: "空闲" });
    expect(subAgentStatusOf({ toolState: "error" })).toMatchObject({ label: "失败" });
  });

  it("种子信封初始化、实时事件增量归并；不可用态如实记录", () => {
    beginSubAgentSession("s-leader");
    setSubAgentTeam({
      id: "team-1",
      leader: { agent_id: "a-leader", session_id: "s-leader", name: "工作台" },
      members: [{ agent_id: "a-scout", session_id: "s-scout", name: "检索员", status: "running", role: "created" }],
    });
    setSubAgentMeta({ 检索员: { name: "检索员", role: "Explore", task: "检索任务", toolState: "success" } });
    const seed: SubAgentEnvelope = {
      leader_session_id: "s-leader", session_id: "s-scout",
      event: {
        type: "CUSTOM:chat_subagent_history", name: "chat_subagent_history", has_more: false,
        messages: [{
          message_id: "r-scout-1", role: "assistant",
          blocks: [
            { type: "tool", id: "st-1", tool_call_id: "st-1", title: "搜索内容", summary: "搜索内容 · 会议纪要", state: "success" },
            { type: "text", id: "s-text", markdown: "已检索 3 份材料", stream_state: "done" },
          ],
        }],
      },
    };
    applySubAgentEnvelope(seed);
    const seeded = getSubAgentState().streams["s-scout"];
    expect(seeded?.seeded).toBe(true);
    expect(seeded?.chat.messages[0]?.message.blocks).toHaveLength(2);
    applySubAgentEnvelope({
      leader_session_id: "s-leader", session_id: "s-scout",
      event: { type: "TEXT_BLOCK_DELTA", reply_id: "r-scout-1", block_id: "live-text", delta: "，补充结论" },
    });
    const merged = getSubAgentState().streams["s-scout"]?.chat.messages[0]?.message;
    expect(merged?.blocks.some((block) => block.type === "text" && block.markdown.includes("补充结论"))).toBe(true);
  });

  it("按 leader_session_id 过滤，切会话清空且不串事件", () => {
    beginSubAgentSession("s-a");
    applySubAgentEnvelope({
      leader_session_id: "s-b", session_id: "s-worker",
      event: { type: "CUSTOM:chat_subagent_unavailable", name: "chat_subagent_unavailable" },
    });
    expect(getSubAgentState().streams["s-worker"]).toBeUndefined();
    applySubAgentEnvelope({
      leader_session_id: "s-a", session_id: "s-worker",
      event: { type: "CUSTOM:chat_subagent_unavailable", name: "chat_subagent_unavailable" },
    });
    expect(getSubAgentState().streams["s-worker"]?.unavailable).toBe(true);
    beginSubAgentSession("s-b");
    expect(getSubAgentState().team).toBeNull();
    expect(getSubAgentState().streams).toEqual({});
    applySubAgentEnvelope({
      leader_session_id: "s-a", session_id: "s-worker",
      event: { type: "CUSTOM:chat_subagent_unavailable", name: "chat_subagent_unavailable" },
    });
    expect(getSubAgentState().streams["s-worker"]).toBeUndefined();
    resetSubAgents();
  });
});

// —— 全页集成挂具（真实 ChatWorkspace＋AttachmentPanelProvider＋WorkspacePanel）——

interface BridgeHarness {
  chat: Record<string, ReturnType<typeof vi.fn>>;
  emit: (envelope: StreamEnvelope) => void;
  emitSubagent: (envelope: SubAgentEnvelope) => void;
}

const model = (id: string) => ({
  model_id: id, model_class: "openai_chat", label: id,
  provider: "deepseek", icon_url: "", status: "active",
  context_size: 100000, output_size: 10000, supports_thinking: false,
  thinking_forced: false, is_available: true,
  unavailable_reason: null, display_group: null,
  sort_order: 0, default_level: "off", default_window_tokens: 102400,
  level_map: {}, price: null, slider_bounds: null, has_official_card: true,
});

function installBridge(): BridgeHarness {
  const listeners = new Set<(envelope: StreamEnvelope) => void>();
  const subagentListeners = new Set<(payload: SubAgentEnvelope) => void>();
  const chat = {
    send: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    snapshot: vi.fn().mockResolvedValue({ status: 404, body: { detail: "no session" } }),
    history: vi.fn().mockResolvedValue({ status: 200, body: { messages: [], event_cursor: null, has_more: false } }),
    open: vi.fn().mockImplementation(({ session_id }: { session_id: string }) =>
      Promise.resolve({ ok: true, stream_id: `st-${session_id}` })),
    attachReady: vi.fn().mockResolvedValue({ ok: true, count: 0 }),
    close: vi.fn().mockResolvedValue({ ok: true }),
    interrupt: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    getRound: vi.fn().mockResolvedValue({ status: 404, body: { detail: "none" } }),
    resume: vi.fn().mockResolvedValue({ status: 200, body: { status: "dispatched" } }),
    answer: vi.fn().mockResolvedValue({ status: 200, body: { status: "dispatched" } }),
    reconcile: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    pendingDispatches: vi.fn().mockResolvedValue({ status: 200, body: { dispatches: [] } }),
    getDispatch: vi.fn().mockResolvedValue({ status: 200, body: { status: "accepted" } }),
    setModel: vi.fn().mockResolvedValue({ status: 200, body: { status: "applied", effective: { model: "m-b" } } }),
    setPermissionMode: vi.fn().mockResolvedValue({ status: 200, body: { permission_mode: "accept_edits" } }),
    listSessions: vi.fn().mockResolvedValue({ status: 200, by_session: [], spaces: [] }),
    openExternal: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
    team: vi.fn().mockResolvedValue({ status: 200, body: { team: null } }),
    onStream: vi.fn((listener: (envelope: StreamEnvelope) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    onSubagentEvent: vi.fn((listener: (payload: SubAgentEnvelope) => void) => {
      subagentListeners.add(listener);
      return () => subagentListeners.delete(listener);
    }),
  };
  vi.stubGlobal("uwork", {
    chat,
    settings: {
      models: vi.fn().mockResolvedValue({ overlay_available: true, models: [model("m-a")] }),
      getLastModel: vi.fn().mockResolvedValue({ model_id: "m-a" }),
      setLastModel: vi.fn().mockResolvedValue({ ok: true }),
      getLastPermissionMode: vi.fn().mockResolvedValue({ permission_mode: "accept_edits" }),
      setLastPermissionMode: vi.fn().mockResolvedValue({ ok: true }),
    },
    workspace: {
      list: vi.fn().mockResolvedValue({ status: 200, body: { spaces: [] } }),
      folders: vi.fn().mockResolvedValue({ status: 200, body: { folders: [] } }),
    },
    attachments: {
      setOwner: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
      clearOwner: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
      cleanupOwner: vi.fn().mockResolvedValue({ status: 200, body: {} }),
      list: vi.fn().mockResolvedValue({ status: 200, body: { attachments: [] } }),
      listSpaceFiles: vi.fn().mockResolvedValue({ status: 200, body: { path: "", entries: [] } }),
      onChanged: vi.fn(() => () => {}),
    },
    org: { me: vi.fn().mockResolvedValue({ status: 200, body: { organization: null } }) },
    customModels: { providers: vi.fn().mockResolvedValue({ status: 200, body: { providers: [] } }) },
    billing: { ledger: vi.fn().mockResolvedValue({ status: 200, body: { page: 0, size: 20, total: 0, items: [] } }) },
    auth: { getLastAccount: vi.fn().mockResolvedValue({ email: null }) },
    app: { dataRoot: vi.fn().mockResolvedValue("/tmp/uwork") },
  });
  return {
    chat,
    emit: (envelope) => { listeners.forEach((listener) => listener(envelope)); },
    emitSubagent: (envelope) => { subagentListeners.forEach((listener) => listener(envelope)); },
  };
}

function SwitchButton({ to }: { to: string }) {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(to)}>switch-session</button>;
}

function renderChat(initialEntry: string): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <AttachmentPanelProvider>
          <Routes>
            <Route path="/chat/*" element={<ChatWorkspace />} />
          </Routes>
          <WorkspacePanel />
          <SwitchButton to="/chat/s-other/a-other" />
        </AttachmentPanelProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const TEAM_MEMBERS = [
  { agent_id: "a-scout", session_id: "s-scout", name: "检索员", status: "running", role: "created" },
  { agent_id: "a-writer", session_id: "s-writer", name: "汇总员", status: "idle", role: "created" },
];

const LEADER_SNAPSHOT = {
  status: 200,
  body: {
    session_id: "s-leader", agent_id: "a-leader", editing: false, active_edit: null,
    lifecycle: "running", event_cursor: "cur-leader", model_id: "m-a", permission_mode: "accept_edits",
    messages: [
      {
        message_id: "u-1", role: "user",
        blocks: [{ type: "text", id: "b-u1", markdown: "请建团队检索并汇总", stream_state: "done" }],
      },
      {
        message_id: "a-1", role: "assistant", lifecycle: "running",
        blocks: [
          {
            type: "tool", id: "t-team", tool_call_id: "t-team", title: "组建团队",
            summary: "TeamCreate（参数 1 项）", state: "success", result_summary: "工具执行成功",
            team_action: "create",
          },
          {
            type: "tool", id: "t-scout", tool_call_id: "t-scout", title: "子 Agent",
            summary: "子 Agent · 检索员 · Explore", state: "success", result_summary: "工具执行成功",
            subagent: { name: "检索员", role: "Explore", task: "请检索全部会议纪要与通知原文，并给出出处与结论。" },
          },
          {
            type: "tool", id: "t-writer", tool_call_id: "t-writer", title: "子 Agent",
            summary: "子 Agent · 汇总员 · GeneralPurpose", state: "success", result_summary: "工具执行成功",
            subagent: { name: "汇总员", role: "GeneralPurpose", task: "汇总检索结论并提交最终报告。" },
          },
          { type: "text", id: "b-a1", markdown: "已派发两位子 Agent。", stream_state: "done" },
        ],
      },
    ],
    checklist: [],
  },
};

async function waitAttached(harness: BridgeHarness, sessionId = "s-leader"): Promise<string> {
  await waitFor(() => expect(harness.chat.attachReady).toHaveBeenCalled());
  return `st-${sessionId}`;
}

function seedSubagentEvents(harness: BridgeHarness): void {
  harness.emitSubagent({
    leader_session_id: "s-leader", session_id: "s-scout",
    event: {
      type: "CUSTOM:chat_subagent_history", name: "chat_subagent_history", has_more: false,
      messages: [{
        message_id: "r-scout-1", role: "assistant",
        blocks: [
          {
            type: "tool", id: "st-1", tool_call_id: "st-1", title: "搜索内容",
            summary: "搜索内容 · 会议纪要", state: "success", result_summary: "工具执行成功",
          },
          { type: "text", id: "s-text", markdown: "已检索 3 份材料", stream_state: "done" },
        ],
      }],
    },
  });
  harness.emitSubagent({
    leader_session_id: "s-leader", session_id: "s-writer",
    event: {
      type: "CUSTOM:chat_subagent_history", name: "chat_subagent_history", has_more: false,
      messages: [{
        message_id: "r-writer-1", role: "assistant",
        blocks: [{ type: "text", id: "w-text", markdown: "汇总报告已提交", stream_state: "done" }],
      }],
    },
  });
}

beforeEach(() => {
  authStore.set({ accountId: "account-a", email: "a@example.com" });
  resetSubAgents();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetSubAgents();
  authStore.set(null);
});

describe("子 Agent 卡片行与右栏成员标签（全页）", () => {
  function cardsOf(name: string): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>(".uw-subagent-row")]
      .filter((node) => node.getAttribute("aria-label")?.includes(`查看子 Agent ${name} 详情`));
  }

  function cardOf(name: string): HTMLElement {
    const card = [...document.querySelectorAll<HTMLElement>(".uw-subagent-row")]
      .find((node) => node.getAttribute("aria-label")?.includes(`查看子 Agent ${name} 详情`));
    if (card === undefined) throw new Error(`未找到卡片：${name}`);
    return card;
  }

  function teamBody(members: Array<Record<string, string>>): Record<string, unknown> {
    return {
      status: 200,
      body: {
        team: {
          id: "team-1",
          leader: { agent_id: "a-leader", session_id: "s-leader", name: "工作台" },
          members,
        },
      },
    };
  }

  it("点击卡片按成员 session_id 开独立标签；未点击不出标签；已开激活、可关闭并激活相邻标签", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(LEADER_SNAPSHOT);
    harness.chat.team.mockResolvedValue(teamBody(TEAM_MEMBERS));
    renderChat("/chat/s-leader/a-leader");
    await waitAttached(harness);

    await waitFor(() => expect(cardOf("检索员")).toBeInTheDocument);
    const scoutCard = cardOf("检索员");
    expect(scoutCard).toHaveTextContent("运行中");
    expect(screen.queryByText(/请检索全部会议纪要与通知原文/)).toBeNull();
    const writerCard = cardOf("汇总员");
    expect(writerCard).toHaveTextContent("空闲");
    // 未点击的成员不出现标签
    expect(screen.queryByRole("tab", { name: "检索员" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "汇总员" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "子 Agent" })).toBeNull();

    // 点击检索员卡片：打开成员标签（标题＝成员名）并展示单个成员详情
    fireEvent.click(scoutCard);
    expect(screen.getByRole("tab", { name: "检索员" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText(/请检索全部会议纪要与通知原文/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "检索员" })).toBeInTheDocument();
    expect(screen.getAllByText("只读调研").length).toBeGreaterThan(0);

    // 种子初始化 + 实时事件增量归并
    act(() => { seedSubagentEvents(harness); });
    expect((await screen.findAllByText(/已检索 3 份材料/)).length).toBeGreaterThan(0);
    const scoutDetail = screen.getByRole("article", { name: "子 Agent 检索员" });
    fireEvent.click(within(scoutDetail).getByRole("button", { name: /已处理/ }));
    expect(within(scoutDetail).getByText("搜索内容")).toBeInTheDocument();
    act(() => {
      harness.emitSubagent({
        leader_session_id: "s-leader", session_id: "s-scout",
        event: { type: "TEXT_BLOCK_DELTA", reply_id: "r-scout-1", block_id: "live-text", delta: "，补充结论" },
      });
    });
    expect((await screen.findAllByText(/补充结论/)).length).toBeGreaterThan(0);

    // 点击汇总员卡片：新开独立标签并激活，检索员标签保留
    fireEvent.click(writerCard);
    expect(screen.getByRole("tab", { name: "汇总员" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "检索员" })).toHaveAttribute("aria-selected", "false");
    expect(await screen.findByText("汇总检索结论并提交最终报告。")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "汇总员" })).toBeInTheDocument();
    expect((await screen.findAllByText("汇总报告已提交")).length).toBeGreaterThan(0);

    // 不可用态如实显示
    act(() => {
      harness.emitSubagent({
        leader_session_id: "s-leader", session_id: "s-writer",
        event: { type: "CUSTOM:chat_subagent_unavailable", name: "chat_subagent_unavailable" },
      });
    });
    expect(await screen.findByText("子 Agent 详情暂不可用")).toBeInTheDocument();

    // 再次点击已开成员卡片：只激活既有标签，不新建重复标签
    fireEvent.click(scoutCard);
    expect(screen.getAllByRole("tab", { name: "检索员" })).toHaveLength(1);
    expect(screen.getByRole("tab", { name: "检索员" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText(/请检索全部会议纪要与通知原文/)).toBeInTheDocument();

    // 关闭当前检索员标签：按 neighborKey 激活原位置邻位（汇总员）
    fireEvent.click(screen.getByRole("button", { name: "关闭检索员" }));
    expect(screen.queryByRole("tab", { name: "检索员" })).toBeNull();
    expect(screen.getByRole("tab", { name: "汇总员" })).toHaveAttribute("aria-selected", "true");
    // 关闭全部成员标签后回落相邻顶层 tab（home）
    fireEvent.click(screen.getByRole("button", { name: "关闭汇总员" }));
    expect(screen.queryByRole("tab", { name: "汇总员" })).toBeNull();
    expect(screen.getByRole("tab", { name: "工作区文件" })).toHaveAttribute("aria-selected", "true");
  });

  it("任务监控两区：执行清单同源展示；点击成员行按 session_id 开标签；同名成员独立标签不共用", async () => {
    const harness = installBridge();
    const teamMembers = [
      { agent_id: "a-scout", session_id: "s-created", name: "检索员", status: "running", role: "created" },
      { agent_id: "a-invited", session_id: "s-invited", name: "检索员", status: "idle", role: "invited" },
    ];
    harness.chat.snapshot.mockResolvedValue({
      status: 200,
      body: {
        ...LEADER_SNAPSHOT.body,
        checklist: [{ id: "tc1", subject: "核对会议纪要", state: "in_progress", blocks: [], blocked_by: [] }],
      },
    });
    harness.chat.team.mockResolvedValue(teamBody(teamMembers));
    renderChat("/chat/s-leader/a-leader");
    await waitAttached(harness);
    await waitFor(() => expect(cardOf("检索员")).toBeInTheDocument);

    const monitor = await screen.findByRole("complementary", { name: "当前任务监控" });
    expect(within(monitor).getByRole("region", { name: "执行清单" })).toBeInTheDocument();
    expect(within(monitor).getByRole("listitem", { name: "进行中：核对会议纪要" })).toBeInTheDocument();
    expect(within(monitor).getByRole("region", { name: "子 Agent" })).toBeInTheDocument();
    const createdRow = within(monitor).getByRole("button", { name: /查看子 Agent 检索员 详情，只读调研，运行中/ });
    const invitedRow = within(monitor).getByRole("button", { name: /查看子 Agent 检索员 详情，通用，空闲/ });
    expect(createdRow).toBeInTheDocument();
    expect(invitedRow).toBeInTheDocument();

    // 点击创建成员行：打开 s-created 的标签与详情
    act(() => {
      harness.emitSubagent({
        leader_session_id: "s-leader", session_id: "s-created",
        event: {
          type: "CUSTOM:chat_subagent_history", name: "chat_subagent_history", has_more: false,
          messages: [{
            message_id: "r-created-1", role: "assistant",
            blocks: [{ type: "text", id: "c-text", markdown: "搜索内容已完成", stream_state: "done" }],
          }],
        },
      });
    });
    fireEvent.click(createdRow);
    expect(await screen.findByText("搜索内容已完成")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "检索员" })).toHaveAttribute("aria-selected", "true");
    // 打开成员标签会展开停靠区并自动收起监控（既有布局口径）：重新展开监控再点同名邀请成员行
    const reopen = screen.queryByRole("button", { name: "展开任务监控" });
    if (reopen !== null) fireEvent.click(reopen);
    const reopenedMonitor = await screen.findByRole("complementary", { name: "当前任务监控" });
    fireEvent.click(within(reopenedMonitor).getByRole("button", { name: /通用，空闲/ }));
    // 另开独立标签（标题同名但 session_id 身份不同），不共用
    expect(screen.getAllByRole("tab", { name: "检索员" })).toHaveLength(2);
    expect(screen.queryByText("搜索内容已完成")).toBeNull(); // 邀请成员无过程流：不是创建成员详情
    expect(screen.getByRole("heading", { name: "检索员" })).toBeInTheDocument();
    expect(screen.getAllByText("通用").length).toBeGreaterThan(0);

    // 卡片点击 AgentCreate 名称只解析到 created 成员：激活已开的 s-created 标签，不新增第三个
    fireEvent.click(cardOf("检索员"));
    expect(screen.getAllByRole("tab", { name: "检索员" })).toHaveLength(2);
    expect(await screen.findByText("搜索内容已完成")).toBeInTheDocument();

    // 关闭其中一个同名标签，另一个仍在
    fireEvent.click(screen.getAllByRole("button", { name: "关闭检索员" })[0]!);
    expect(screen.getAllByRole("tab", { name: "检索员" })).toHaveLength(1);
  });

  it("未解析点击不误选同名邀请成员：仅邀请成员同名时卡片开未找到标签，与邀请成员标签并存", async () => {
    const harness = installBridge();
    const invitedOnly = [
      { agent_id: "a-invited", session_id: "s-invited", name: "检索员", status: "idle", role: "invited" },
    ];
    harness.chat.snapshot.mockResolvedValue({
      status: 200,
      body: {
        ...LEADER_SNAPSHOT.body,
        messages: [LEADER_SNAPSHOT.body.messages[0], {
          message_id: "a-1", role: "assistant", lifecycle: "running",
          blocks: [{
            type: "tool", id: "t-team", tool_call_id: "t-team", title: "组建团队",
            summary: "TeamCreate（参数 1 项）", state: "success", team_action: "create",
          }, {
            type: "tool", id: "t-scout", tool_call_id: "t-scout", title: "子 Agent",
            summary: "子 Agent · 检索员 · Explore", state: "success", result_summary: "工具执行成功",
            subagent: { name: "检索员", role: "Explore", task: "请检索会议纪要。" },
          }],
        }],
      },
    });
    harness.chat.team.mockResolvedValue(teamBody(invitedOnly));
    renderChat("/chat/s-leader/a-leader");
    await waitAttached(harness);
    await waitFor(() => expect(cardOf("检索员")).toBeInTheDocument);

    const monitor = await screen.findByRole("complementary", { name: "当前任务监控" });
    await waitFor(() => expect(within(monitor).getByRole("button", { name: /通用，空闲/ })).toBeInTheDocument);
    fireEvent.click(within(monitor).getByRole("button", { name: /通用，空闲/ }));
    // 邀请成员标签已开（按 session_id 身份展示其详情）
    expect(screen.getByRole("tab", { name: "检索员" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("heading", { name: "检索员" })).toBeInTheDocument();
    expect(screen.queryByText("未找到子 Agent「检索员」")).toBeNull();

    // 点击 AgentCreate 卡片：无 created 成员可解析，另开未解析标签并如实提示，不复用邀请成员标签
    fireEvent.click(cardOf("检索员"));
    expect(screen.getAllByRole("tab", { name: "检索员" })).toHaveLength(2);
    expect(await screen.findByText("未找到子 Agent「检索员」")).toBeInTheDocument();
    // 团队详情再次刷新（仍无 created 成员）也不把未解析标签解析到同名邀请成员
    act(() => {
      harness.emit({
        stream_id: "st-s-leader", seq: 1, event_id: "e-1", session_id: "s-leader",
        event: { type: "CUSTOM:chat_team_updated" },
      });
    });
    expect(screen.getByText("未找到子 Agent「检索员」")).toBeInTheDocument();
    expect(screen.getAllByRole("tab", { name: "检索员" })).toHaveLength(2);
  });

  it("成员尚未出现时开未找到标签，团队详情到达后同一标签自动解析", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue({
      status: 200,
      body: {
        ...LEADER_SNAPSHOT.body,
        messages: [LEADER_SNAPSHOT.body.messages[0], {
          message_id: "a-1", role: "assistant", lifecycle: "running",
          blocks: [{
            type: "tool", id: "t-team", tool_call_id: "t-team", title: "组建团队",
            summary: "TeamCreate（参数 1 项）", state: "success", team_action: "create",
          }, {
            type: "tool", id: "t-ghost", tool_call_id: "t-ghost", title: "子 Agent",
            summary: "子 Agent · 幽灵 · GeneralPurpose", state: "success", result_summary: "工具执行成功",
            subagent: { name: "幽灵", role: "GeneralPurpose", task: "未成功的任务原文" },
          }],
        }],
      },
    });
    // 首次团队详情为空：卡片点击开未解析标签
    harness.chat.team.mockResolvedValueOnce(teamBody([]));
    renderChat("/chat/s-leader/a-leader");
    await waitAttached(harness);
    await waitFor(() => expect(cardOf("幽灵")).toBeInTheDocument);
    fireEvent.click(cardOf("幽灵"));
    expect(screen.getByRole("tab", { name: "幽灵" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("未找到子 Agent「幽灵」")).toBeInTheDocument();

    // 团队详情到达（同名 created 成员）：同一标签自动解析为 session_id 身份并显示详情
    harness.chat.team.mockResolvedValue(teamBody([
      { agent_id: "a-ghost", session_id: "s-ghost", name: "幽灵", status: "idle", role: "created" },
    ]));
    act(() => {
      harness.emit({
        stream_id: "st-s-leader", seq: 1, event_id: "e-1", session_id: "s-leader",
        event: { type: "CUSTOM:chat_team_updated" },
      });
    });
    expect(await screen.findByText("未成功的任务原文")).toBeInTheDocument();
    expect(screen.queryByText("未找到子 Agent「幽灵」")).toBeNull();
    expect(screen.getAllByRole("tab", { name: "幽灵" })).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "幽灵" })).toBeInTheDocument();
  });

  it("切会话清空成员数据与成员标签、不串旧会话事件", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockImplementation((sessionId: string) => Promise.resolve(
      sessionId === "s-leader"
        ? LEADER_SNAPSHOT
        : {
          status: 200,
          body: {
            session_id: "s-other", agent_id: "a-other", editing: false, active_edit: null,
            lifecycle: "completed", event_cursor: "cur-other", model_id: "m-a",
            messages: [{ message_id: "om-1", role: "assistant", blocks: [
              { type: "text", id: "ob-1", markdown: "另一会话", stream_state: "done" },
            ] }],
          },
        },
    ));
    harness.chat.team.mockImplementation((sessionId: string) => Promise.resolve({
      status: 200,
      body: {
        team: sessionId === "s-leader"
          ? { id: "team-1", leader: { agent_id: "a-leader", session_id: "s-leader", name: "工作台" }, members: TEAM_MEMBERS }
          : null,
      },
    }));
    renderChat("/chat/s-leader/a-leader");
    await waitAttached(harness);
    await waitFor(() => expect(cardOf("检索员")).toBeInTheDocument);
    fireEvent.click(cardOf("检索员"));
    act(() => { seedSubagentEvents(harness); });
    expect((await screen.findAllByText(/已检索 3 份材料/)).length).toBeGreaterThan(0);
    expect(screen.getByRole("tab", { name: "检索员" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "switch-session" }));
    await waitFor(() => expect(harness.chat.snapshot).toHaveBeenCalledWith("s-other"));
    expect(await screen.findByText("另一会话")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("tab", { name: "检索员" })).toBeNull());
    expect(screen.queryByText(/已检索 3 份材料/)).toBeNull();

    // 旧会话迟到的子 Agent 事件不得进入新会话
    act(() => {
      harness.emitSubagent({
        leader_session_id: "s-leader", session_id: "s-scout",
        event: { type: "CUSTOM:chat_subagent_unavailable", name: "chat_subagent_unavailable" },
      });
    });
    expect(getSubAgentState().streams).toEqual({});
    expect(screen.queryByText("子 Agent 详情暂不可用")).toBeNull();
  });

  it("同 Leader 换 team id 同名 created：旧代际卡片不解析到新团队成员，新卡按新团队解析", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue({
      status: 200,
      body: {
        ...LEADER_SNAPSHOT.body,
        messages: [LEADER_SNAPSHOT.body.messages[0], {
          message_id: "a-1", role: "assistant", lifecycle: "running",
          blocks: [
            {
              type: "tool", id: "t-team-1", tool_call_id: "t-team-1", title: "组建团队",
              summary: "TeamCreate（参数 1 项）", state: "success", team_action: "create",
            },
            {
              type: "tool", id: "t-old", tool_call_id: "t-old", title: "子 Agent",
              summary: "子 Agent · 检索员 · Explore", state: "success", result_summary: "工具执行成功",
              subagent: { name: "检索员", role: "Explore", task: "旧团队任务" },
            },
            {
              type: "tool", id: "t-delete", tool_call_id: "t-delete", title: "解散团队",
              summary: "TeamDelete（参数 1 项）", state: "success", team_action: "delete",
            },
            {
              type: "tool", id: "t-team-2", tool_call_id: "t-team-2", title: "组建团队",
              summary: "TeamCreate（参数 1 项）", state: "success", team_action: "create",
            },
            {
              type: "tool", id: "t-new", tool_call_id: "t-new", title: "子 Agent",
              summary: "子 Agent · 检索员 · Explore", state: "success", result_summary: "工具执行成功",
              subagent: { name: "检索员", role: "Explore", task: "新团队任务" },
            },
            { type: "text", id: "b-tail", markdown: "已重建团队", stream_state: "done" },
          ],
        }],
      },
    });
    harness.chat.team.mockResolvedValue(teamBody([
      { agent_id: "a-new", session_id: "s-new", name: "检索员", status: "running", role: "created" },
    ]));
    renderChat("/chat/s-leader/a-leader");
    await waitAttached(harness);
    await waitFor(() => expect(cardsOf("检索员")).toHaveLength(2));
    const [oldCard, newCard] = cardsOf("检索员");

    // 旧代际卡片（team-1 的 created）不得解析到新团队同名 created 成员
    fireEvent.click(oldCard!);
    expect(await screen.findByText("未找到子 Agent「检索员」")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "检索员" })).toBeNull();

    // 新代际卡片（当前活跃团队）按新团队 session_id 解析
    fireEvent.click(newCard!);
    expect(await screen.findByText("新团队任务")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "检索员" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab", { name: "检索员" })).toHaveLength(2);

    // 旧未解析标签保持未找到（不被改名/合并成新成员详情）
    fireEvent.click(screen.getAllByRole("tab", { name: "检索员" })[0]!);
    expect(await screen.findByText("未找到子 Agent「检索员」")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("tab", { name: "检索员" })[1]!);
    expect(await screen.findByText("新团队任务")).toBeInTheDocument();
  });

  it("创建失败的同名 AgentCreate 卡片不解析到已存在的同名 created 成员", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue({
      status: 200,
      body: {
        ...LEADER_SNAPSHOT.body,
        messages: [LEADER_SNAPSHOT.body.messages[0], {
          message_id: "a-1", role: "assistant", lifecycle: "running",
          blocks: [
            {
              type: "tool", id: "t-team", tool_call_id: "t-team", title: "组建团队",
              summary: "TeamCreate（参数 1 项）", state: "success", team_action: "create",
            },
            {
              type: "tool", id: "t-ok", tool_call_id: "t-ok", title: "子 Agent",
              summary: "子 Agent · 检索员 · Explore", state: "success", result_summary: "工具执行成功",
              subagent: { name: "检索员", role: "Explore", task: "成功任务" },
            },
            {
              type: "tool", id: "t-fail", tool_call_id: "t-fail", title: "子 Agent",
              summary: "子 Agent · 检索员 · Explore", state: "error", result_summary: "工具执行失败",
              subagent: { name: "检索员", role: "Explore", task: "失败任务" },
            },
            { type: "text", id: "b-tail", markdown: "失败重试提示", stream_state: "done" },
          ],
        }],
      },
    });
    harness.chat.team.mockResolvedValue(teamBody([
      { agent_id: "a-ok", session_id: "s-ok", name: "检索员", status: "idle", role: "created" },
    ]));
    renderChat("/chat/s-leader/a-leader");
    await waitAttached(harness);
    await waitFor(() => expect(cardsOf("检索员")).toHaveLength(2));
    const cards = cardsOf("检索员");
    const failedCard = cards.find((node) => node.getAttribute("aria-label")?.includes("失败"));
    const okCard = cards.find((node) => node.getAttribute("aria-label")?.includes("空闲"));
    expect(failedCard).toBeDefined();
    expect(okCard).toBeDefined();

    fireEvent.click(failedCard!);
    expect(await screen.findByText("未找到子 Agent「检索员」")).toBeInTheDocument();
    expect(screen.queryByText("成功任务")).toBeNull();

    fireEvent.click(okCard!);
    expect(await screen.findByText("成功任务")).toBeInTheDocument();
    expect(screen.queryByText("失败任务")).toBeNull();
    expect(screen.getByRole("heading", { name: "检索员" })).toBeInTheDocument();
  });

  it("已有两个同名邀请成员各自独立标签，互不覆盖", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(LEADER_SNAPSHOT);
    harness.chat.team.mockResolvedValue(teamBody([
      { agent_id: "a-i1", session_id: "s-i1", name: "检索员", status: "running", role: "invited" },
      { agent_id: "a-i2", session_id: "s-i2", name: "检索员", status: "idle", role: "invited" },
    ]));
    renderChat("/chat/s-leader/a-leader");
    await waitAttached(harness);
    const monitor = await screen.findByRole("complementary", { name: "当前任务监控" });
    await waitFor(() => expect(within(monitor).getAllByRole("button", { name: /查看子 Agent 检索员 详情/ })).toHaveLength(2));
    const rows = within(monitor).getAllByRole("button", { name: /查看子 Agent 检索员 详情/ });

    const detailText = (): string => document.querySelector(".uw-subagent-detail")?.textContent ?? "";
    fireEvent.click(rows.find((row) => row.getAttribute("aria-label")?.includes("运行中"))!);
    await waitFor(() => expect(detailText()).toContain("运行中"));
    expect(screen.getAllByRole("tab", { name: "检索员" })).toHaveLength(1);

    const reopen = screen.queryByRole("button", { name: "展开任务监控" });
    if (reopen !== null) fireEvent.click(reopen);
    const monitorAgain = await screen.findByRole("complementary", { name: "当前任务监控" });
    const secondRow = within(monitorAgain).getAllByRole("button", { name: /查看子 Agent 检索员 详情/ })
      .find((row) => row.getAttribute("aria-label")?.includes("空闲"));
    fireEvent.click(secondRow!);
    await waitFor(() => expect(detailText()).toContain("空闲"));
    expect(screen.getAllByRole("tab", { name: "检索员" })).toHaveLength(2);
    // 关闭当前（第二个）标签，第一个同名邀请成员标签仍独立存在
    fireEvent.click(screen.getAllByRole("button", { name: "关闭检索员" })[1]!);
    expect(screen.getAllByRole("tab", { name: "检索员" })).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "检索员" })).not.toBeNull();
  });

  it("旧 pending 标签按团队 id/代际证据绑定：团队重建同名 created 不解析，同团队刷新才解析", () => {
    let panel: AttachmentPanelStore | null = null;
    function Probe(): null {
      panel = useAttachmentPanel();
      return null;
    }
    render(
      <AttachmentPanelProvider>
        <Probe />
      </AttachmentPanelProvider>,
    );
    act(() => {
      panel!.openSubAgentTab({
        name: "检索员",
        evidence: { cardId: "t-old", teamId: "team-1", generation: 1, resolvable: true },
      });
    });
    expect(panel!.subAgentTabs).toHaveLength(1);
    // 换团队（新 team id 与新代际）+ 同名 created：不得解析
    act(() => {
      panel!.reconcileSubAgentTabs({
        id: "team-2",
        members: [{ session_id: "s-new", name: "检索员", role: "created" }],
      }, 2);
    });
    expect(panel!.subAgentTabs[0]?.sessionId).toBeNull();
    // 同一团队/代际刷新出现同名 created：正常解析
    act(() => {
      panel!.reconcileSubAgentTabs({
        id: "team-1",
        members: [{ session_id: "s-old", name: "检索员", role: "created" }],
      }, 1);
    });
    expect(panel!.subAgentTabs[0]?.sessionId).toBe("s-old");
  });
});

describe("子 Agent 人机回环（发送框上方卡槽）", () => {
  function hitlSnapshot(): Record<string, unknown> {
    return {
      status: 200,
      body: {
        session_id: "s-leader", agent_id: "a-leader", editing: false, active_edit: null,
        lifecycle: "awaiting_permission", event_cursor: "cur-leader", model_id: "m-a",
        permission_mode: "accept_edits",
        messages: [
          {
            message_id: "u-1", role: "user",
            blocks: [{ type: "text", id: "b-u1", markdown: "请处理", stream_state: "done" }],
          },
          {
            message_id: "a-1", role: "assistant", lifecycle: "awaiting_permission",
            blocks: [
              {
                type: "permission", id: "main-pr", tool_call_id: "main-tc",
                permission_request_id: "main-pr", title: "读取文件",
                summary: "读取文件（含目标参数 1 项，已脱敏）", risk: "读取本地文件内容",
                scope: "当前会话工作区", request_digest: "main-digest", state: "pending",
              },
              { type: "text", id: "b-a1", markdown: "等待确认", stream_state: "done" },
            ],
          },
        ],
      },
    };
  }

  function otherSnapshot(): Record<string, unknown> {
    return {
      status: 200,
      body: {
        session_id: "s-other", agent_id: "a-other", editing: false, active_edit: null,
        lifecycle: "waiting_admission", event_cursor: "cur-other", model_id: "m-a",
        permission_mode: "accept_edits",
        messages: [
          { message_id: "u-other", role: "user", blocks: [{ type: "text", id: "b-ou", markdown: "B 会话问题", stream_state: "done" }] },
          { message_id: "a-other", role: "assistant", lifecycle: "waiting_admission",
            blocks: [{ type: "text", id: "b-oa", markdown: "B 等待名额", stream_state: "done" }] },
        ],
      },
    };
  }

  function workerPermissionEvent(input: {
    replyId: string; toolCallId: string; requestId: string; title: string; digest: string;
    worker: { session_id: string; agent_id: string; agent_name: string };
  }): StreamEvent {
    return {
      type: "CUSTOM:chat_permission_request", reply_id: input.replyId,
      tool_call_id: input.toolCallId, permission_request_id: input.requestId,
      title: input.title, summary: `${input.title}（含目标参数 1 项，已脱敏）`,
      risk: "写入本地文件", scope: "当前会话工作区",
      request_digest: input.digest, state: "pending",
      subagent: input.worker,
    };
  }

  function subagentAskEvent(input: {
    replyId: string; toolCallId: string; question: string;
    worker: { session_id: string; agent_id: string; agent_name: string };
  }): StreamEvent {
    return {
      type: "CUSTOM:chat_awaiting_external", reply_id: input.replyId,
      asks: [{
        tool_call_id: input.toolCallId,
        questions: [{
          question: input.question, header: "方案", context: null,
          options: [{ label: "A", description: "方案A" }, { label: "B", description: "方案B" }],
          multi_select: false,
        }],
      }],
      subagent: input.worker,
    };
  }

  it("子 Agent 权限卡与主会话卡同槽、带来源标注；以 worker 身份 resume；清除事件移卡；主会话卡不受影响", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(hitlSnapshot());
    renderChat("/chat/s-leader/a-leader");
    const streamId = await waitAttached(harness);

    // 主会话待决卡可见（基线）
    expect(await screen.findByRole("article", { name: /权限请求 读取文件/ })).toBeInTheDocument();

    act(() => {
      harness.emit({
        stream_id: streamId, seq: 1, event_id: "e-1", session_id: "s-leader",
        event: {
          type: "CUSTOM:chat_permission_request", reply_id: "r-worker-1",
          tool_call_id: "worker-tc-1", permission_request_id: "worker-pr-1",
          title: "写入文件", summary: "写入文件（含目标参数 1 项，已脱敏）",
          risk: "写入本地文件", scope: "当前会话工作区",
          request_digest: "worker-digest-1", state: "pending",
          subagent: { session_id: "s-writer", agent_id: "a-writer", agent_name: "汇总员" },
        },
      });
    });
    expect(await screen.findByRole("article", { name: /权限请求 写入文件/ })).toBeInTheDocument();
    expect(screen.getByText(/子 Agent · 汇总员/)).toBeInTheDocument();
    // 不写入 Leader 消息：原「读取文件」卡仍在，未冒出 worker 回复气泡
    expect(screen.getByRole("article", { name: /权限请求 读取文件/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /查看子 Agent/ })).toBeNull();

    // worker 身份回投
    fireEvent.click(screen.getByRole("button", { name: "允许一次 写入文件" }));
    await waitFor(() => expect(harness.chat.resume).toHaveBeenCalledWith({
      session_id: "s-writer", agent_id: "a-writer", reply_id: "r-worker-1",
      decisions: [{ tool_call_id: "worker-tc-1", request_digest: "worker-digest-1", confirmed: true }],
    }));
    await waitFor(() => expect(screen.queryByRole("article", { name: /权限请求 写入文件/ })).toBeNull());
    expect(screen.getByRole("article", { name: /权限请求 读取文件/ })).toBeInTheDocument();

    // 主会话卡仍以 Leader 身份回投
    fireEvent.click(screen.getByRole("button", { name: "允许一次 读取文件" }));
    await waitFor(() => expect(harness.chat.resume).toHaveBeenLastCalledWith({
      session_id: "s-leader", agent_id: "a-leader", reply_id: "a-1",
      decisions: [{ tool_call_id: "main-tc", request_digest: "main-digest", confirmed: true }],
    }));

    // 清除事件移除对应待决卡
    act(() => {
      harness.emit({
        stream_id: streamId, seq: 2, event_id: "e-2", session_id: "s-leader",
        event: {
          type: "CUSTOM:chat_permission_request", reply_id: "r-worker-2",
          tool_call_id: "worker-tc-2", permission_request_id: "worker-pr-2",
          title: "执行命令", summary: "执行命令（含目标参数 1 项，已脱敏）",
          risk: "在受控工作区执行命令", scope: "当前会话工作区",
          request_digest: "worker-digest-2", state: "pending",
          subagent: { session_id: "s-writer", agent_id: "a-writer", agent_name: "汇总员" },
        },
      });
    });
    expect(await screen.findByRole("article", { name: /权限请求 执行命令/ })).toBeInTheDocument();
    act(() => {
      harness.emit({
        stream_id: streamId, seq: 3, event_id: "e-3", session_id: "s-leader",
        event: {
          type: "CUSTOM:chat_subagent_hitl_cleared",
          worker_session_id: "s-writer", reply_id: "r-worker-2",
        },
      });
    });
    await waitFor(() => expect(screen.queryByRole("article", { name: /权限请求 执行命令/ })).toBeNull());
  });

  it("失败回退保留子 Agent 权限卡可重试；子 Agent 问答卡以 worker 身份 answer 并由清除事件移卡", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(hitlSnapshot());
    harness.chat.resume
      .mockResolvedValueOnce({ status: 200, body: { status: "permission_conflict" } })
      .mockResolvedValueOnce({ status: 200, body: { status: "dispatched" } });
    renderChat("/chat/s-leader/a-leader");
    const streamId = await waitAttached(harness);

    act(() => {
      harness.emit({
        stream_id: streamId, seq: 1, event_id: "e-1", session_id: "s-leader",
        event: {
          type: "CUSTOM:chat_permission_request", reply_id: "r-worker-1",
          tool_call_id: "worker-tc-1", permission_request_id: "worker-pr-1",
          title: "写入文件", summary: "写入文件（含目标参数 1 项，已脱敏）",
          risk: "写入本地文件", scope: "当前会话工作区",
          request_digest: "worker-digest-1", state: "pending",
          subagent: { session_id: "s-writer", agent_id: "a-writer", agent_name: "汇总员" },
        },
      });
    });
    const allow = await screen.findByRole("button", { name: "允许一次 写入文件" });
    fireEvent.click(allow);
    await waitFor(() => expect(harness.chat.resume).toHaveBeenCalledTimes(1));
    // 失败回退：卡仍可交互
    await waitFor(() => expect(screen.getByRole("button", { name: "允许一次 写入文件" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "允许一次 写入文件" }));
    await waitFor(() => expect(harness.chat.resume).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("article", { name: /权限请求 写入文件/ })).toBeNull());

    // 子 Agent 问答卡：来源标注 + 一次一题 + worker 身份 answer
    act(() => {
      harness.emit({
        stream_id: streamId, seq: 2, event_id: "e-2", session_id: "s-leader",
        event: {
          type: "CUSTOM:chat_awaiting_external", reply_id: "r-worker-ask",
          asks: [{
            tool_call_id: "ask-tc-1",
            questions: [{
              question: "选哪个方案？", header: "方案", context: null,
              options: [{ label: "A", description: "方案A" }, { label: "B", description: "方案B" }],
              multi_select: false,
            }],
          }],
          subagent: { session_id: "s-writer", agent_id: "a-writer", agent_name: "汇总员" },
        },
      });
    });
    expect(await screen.findByText("选哪个方案？")).toBeInTheDocument();
    expect(screen.getByText(/子 Agent · 汇总员/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /B/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    await waitFor(() => expect(harness.chat.answer).toHaveBeenCalledWith({
      session_id: "s-writer", agent_id: "a-writer", reply_id: "r-worker-ask",
      results: [{
        tool_call_id: "ask-tc-1",
        answers: [{ question: "选哪个方案？", selected: ["B"], other: null }],
      }],
    }));
    await waitFor(() => expect(screen.queryByText("选哪个方案？")).toBeNull());
    // 清除事件对已提交卡幂等
    act(() => {
      harness.emit({
        stream_id: streamId, seq: 3, event_id: "e-3", session_id: "s-leader",
        event: {
          type: "CUSTOM:chat_subagent_hitl_cleared",
          worker_session_id: "s-writer", reply_id: "r-worker-ask",
        },
      });
    });
    expect(screen.queryByText("选哪个方案？")).toBeNull();
  });

  it("子 Agent 问答卡待答时由清除事件直接移除，主会话问答卡不受影响；问答卡出现时执行清单胶囊不卸载", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue({
      status: 200,
      body: {
        session_id: "s-leader", agent_id: "a-leader", editing: false, active_edit: null,
        lifecycle: "awaiting_external_result", event_cursor: "cur-leader", model_id: "m-a",
        messages: [{
          message_id: "a-1", role: "assistant", lifecycle: "awaiting_external_result",
          blocks: [{
            type: "ask", id: "main-ask", tool_call_id: "main-ask-tc", state: "pending",
            questions: [{
              question: "主会话问题？", header: "主问", context: null,
              options: [{ label: "是", description: "" }], multi_select: false,
            }],
          }],
        }],
        checklist: [{ id: "tc1", subject: "核对会议纪要", state: "in_progress", blocks: [], blocked_by: [] }],
      },
    });
    renderChat("/chat/s-leader/a-leader");
    const streamId = await waitAttached(harness);
    expect(await screen.findByText("主会话问题？")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看执行清单" })).toBeInTheDocument();
    act(() => {
      harness.emit({
        stream_id: streamId, seq: 1, event_id: "e-1", session_id: "s-leader",
        event: subagentAskEvent({
          replyId: "r-worker-ask-2", toolCallId: "ask-tc-2", question: "子 Agent 问题？",
          worker: { session_id: "s-writer", agent_id: "a-writer", agent_name: "汇总员" },
        }),
      });
    });
    expect(await screen.findByText("子 Agent 问题？")).toBeInTheDocument();
    expect(screen.getByText(/子 Agent · 汇总员/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看执行清单" })).toBeInTheDocument();
    act(() => {
      harness.emit({
        stream_id: streamId, seq: 2, event_id: "e-2", session_id: "s-leader",
        event: {
          type: "CUSTOM:chat_subagent_hitl_cleared",
          worker_session_id: "s-writer", reply_id: "r-worker-ask-2",
        },
      });
    });
    await waitFor(() => expect(screen.queryByText("子 Agent 问题？")).toBeNull());
    expect(screen.getByText("主会话问题？")).toBeInTheDocument();
  });

  it("子 Agent 权限卡等待名额：保留按该请求重试入口并复用同一组决定，重试中禁用，失败回退同主会话口径", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(hitlSnapshot());
    let releaseRetry!: (value: unknown) => void;
    harness.chat.resume
      .mockResolvedValueOnce({ status: 200, body: { status: "waiting_admission", reply_id: "r-worker-1" } })
      .mockImplementationOnce(() => new Promise((resolve) => { releaseRetry = resolve; }))
      .mockResolvedValueOnce({ status: 200, body: { status: "dispatched", reply_id: "r-worker-1" } });
    renderChat("/chat/s-leader/a-leader");
    const streamId = await waitAttached(harness);
    act(() => {
      harness.emit({
        stream_id: streamId, seq: 1, event_id: "e-1", session_id: "s-leader",
        event: workerPermissionEvent({
          replyId: "r-worker-1", toolCallId: "worker-tc-1", requestId: "worker-pr-1",
          title: "写入文件", digest: "worker-digest-1",
          worker: { session_id: "s-writer", agent_id: "a-writer", agent_name: "汇总员" },
        }),
      });
    });
    fireEvent.click(await screen.findByRole("button", { name: "允许一次 写入文件" }));
    await waitFor(() => expect(harness.chat.resume).toHaveBeenCalledTimes(1));
    // 等待名额：卡保持可见，决定按钮让位给按该请求的重试入口
    const card = (await screen.findByRole("article", { name: /权限请求 写入文件/ }));
    expect(within(card).queryByRole("button", { name: /允许一次/ })).toBeNull();
    const retry = within(card).getByRole("button", { name: "重试" });
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    await waitFor(() => expect(harness.chat.resume).toHaveBeenCalledTimes(2));
    expect(harness.chat.resume).toHaveBeenLastCalledWith({
      session_id: "s-writer", agent_id: "a-writer", reply_id: "r-worker-1",
      decisions: [{ tool_call_id: "worker-tc-1", request_digest: "worker-digest-1", confirmed: true }],
    });
    expect(within(card).getByRole("button", { name: "重试" })).toBeDisabled();
    // 失败回退：卡恢复可交互、提示与刷新口径同主会话
    act(() => {
      releaseRetry({ status: 200, body: { status: "permission_conflict", reply_id: "r-worker-1" } });
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "允许一次 写入文件" })).toBeEnabled());
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(await screen.findByText(/权限请求已变化/)).toBeInTheDocument();
    await waitFor(() => expect(harness.chat.snapshot.mock.calls.length).toBeGreaterThan(1));
    // 重新决定成功投递后移卡
    fireEvent.click(screen.getByRole("button", { name: "允许一次 写入文件" }));
    await waitFor(() => expect(harness.chat.resume).toHaveBeenCalledTimes(3));
    expect(harness.chat.resume).toHaveBeenLastCalledWith({
      session_id: "s-writer", agent_id: "a-writer", reply_id: "r-worker-1",
      decisions: [{ tool_call_id: "worker-tc-1", request_digest: "worker-digest-1", confirmed: true }],
    });
    await waitFor(() => expect(screen.queryByRole("article", { name: /权限请求 写入文件/ })).toBeNull());
  });

  it("权限决定按完整身份路由：两个子 Agent 同 tool_call_id 与 digest 时投给所点卡片对应 worker", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(hitlSnapshot());
    renderChat("/chat/s-leader/a-leader");
    const streamId = await waitAttached(harness);
    act(() => {
      harness.emit({
        stream_id: streamId, seq: 1, event_id: "e-1", session_id: "s-leader",
        event: workerPermissionEvent({
          replyId: "r-a", toolCallId: "shared-tc", requestId: "pr-a",
          title: "写入甲", digest: "shared-digest",
          worker: { session_id: "s-worker-a", agent_id: "a-worker-a", agent_name: "甲" },
        }),
      });
      harness.emit({
        stream_id: streamId, seq: 2, event_id: "e-2", session_id: "s-leader",
        event: workerPermissionEvent({
          replyId: "r-b", toolCallId: "shared-tc", requestId: "pr-b",
          title: "写入乙", digest: "shared-digest",
          worker: { session_id: "s-worker-b", agent_id: "a-worker-b", agent_name: "乙" },
        }),
      });
    });
    fireEvent.click(await screen.findByRole("button", { name: "允许一次 写入乙" }));
    await waitFor(() => expect(harness.chat.resume).toHaveBeenCalledTimes(1));
    expect(harness.chat.resume).toHaveBeenCalledWith({
      session_id: "s-worker-b", agent_id: "a-worker-b", reply_id: "r-b",
      decisions: [{ tool_call_id: "shared-tc", request_digest: "shared-digest", confirmed: true }],
    });
    await waitFor(() => expect(screen.queryByRole("article", { name: /权限请求 写入乙/ })).toBeNull());
    expect(screen.getByRole("article", { name: /权限请求 写入甲/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "允许一次 写入甲" }));
    await waitFor(() => expect(harness.chat.resume).toHaveBeenCalledTimes(2));
    expect(harness.chat.resume).toHaveBeenLastCalledWith({
      session_id: "s-worker-a", agent_id: "a-worker-a", reply_id: "r-a",
      decisions: [{ tool_call_id: "shared-tc", request_digest: "shared-digest", confirmed: true }],
    });
  });

  it("切会话竞态：A 的在途决定返回 waiting_admission 不向 B 写入准入重试入口", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockImplementation((sessionId: string) => Promise.resolve(
      sessionId === "s-leader" ? hitlSnapshot() : otherSnapshot(),
    ));
    let releaseResume!: (value: unknown) => void;
    harness.chat.resume.mockImplementation(() => new Promise((resolve) => { releaseResume = resolve; }));
    renderChat("/chat/s-leader/a-leader");
    await waitAttached(harness);
    fireEvent.click(await screen.findByRole("button", { name: "允许一次 读取文件" }));
    await waitFor(() => expect(harness.chat.resume).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "switch-session" }));
    await waitFor(() => expect(harness.chat.attachReady).toHaveBeenLastCalledWith("st-s-other"));
    expect(await screen.findByText("B 等待名额")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /重\s*试/ })).toBeNull();
    act(() => {
      releaseResume({ status: 200, body: { status: "waiting_admission", reply_id: "a-1" } });
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByRole("button", { name: /重\s*试/ })).toBeNull();
    expect(screen.queryByRole("article", { name: /权限请求 读取文件/ })).toBeNull();
  });

  it("切会话竞态：A 的问答失败结果不在 B 提示或刷新", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockImplementation((sessionId: string) => Promise.resolve(
      sessionId === "s-leader" ? hitlSnapshot() : otherSnapshot(),
    ));
    let releaseAnswer!: (value: unknown) => void;
    harness.chat.answer.mockImplementation(() => new Promise((resolve) => { releaseAnswer = resolve; }));
    renderChat("/chat/s-leader/a-leader");
    const streamId = await waitAttached(harness);
    act(() => {
      harness.emit({
        stream_id: streamId, seq: 1, event_id: "e-1", session_id: "s-leader",
        event: subagentAskEvent({
          replyId: "r-worker-ask", toolCallId: "ask-tc-1", question: "选哪个方案？",
          worker: { session_id: "s-writer", agent_id: "a-writer", agent_name: "汇总员" },
        }),
      });
    });
    fireEvent.click(await screen.findByRole("radio", { name: /B/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    await waitFor(() => expect(harness.chat.answer).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "switch-session" }));
    await waitFor(() => expect(harness.chat.attachReady).toHaveBeenLastCalledWith("st-s-other"));
    await screen.findByText("B 等待名额");
    const snapshotCalls = harness.chat.snapshot.mock.calls.length;
    act(() => {
      releaseAnswer({ status: 200, body: { status: "reported_failed", reply_id: "r-worker-ask" } });
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByText(/答案未送达/)).toBeNull();
    expect(harness.chat.snapshot.mock.calls.length).toBe(snapshotCalls);
    expect(screen.queryByText("选哪个方案？")).toBeNull();
  });

  it("切会话竞态：A 的问答送达标记不隐藏 B 的同类待答卡，也不触发 B 快照刷新", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockImplementation((sessionId: string) => Promise.resolve(
      sessionId === "s-leader" ? hitlSnapshot() : otherSnapshot(),
    ));
    let releaseAnswer!: (value: unknown) => void;
    harness.chat.answer.mockImplementation(() => new Promise((resolve) => { releaseAnswer = resolve; }));
    renderChat("/chat/s-leader/a-leader");
    const streamId = await waitAttached(harness);
    act(() => {
      harness.emit({
        stream_id: streamId, seq: 1, event_id: "e-1", session_id: "s-leader",
        event: subagentAskEvent({
          replyId: "r-worker-ask", toolCallId: "ask-tc-1", question: "选哪个方案？",
          worker: { session_id: "s-writer", agent_id: "a-writer", agent_name: "汇总员" },
        }),
      });
    });
    fireEvent.click(await screen.findByRole("radio", { name: /B/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    await waitFor(() => expect(harness.chat.answer).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "switch-session" }));
    await waitFor(() => expect(harness.chat.attachReady).toHaveBeenLastCalledWith("st-s-other"));
    await screen.findByText("B 等待名额");
    const snapshotCalls = harness.chat.snapshot.mock.calls.length;
    act(() => {
      releaseAnswer({ status: 200, body: { status: "dispatched", reply_id: "r-worker-ask" } });
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(harness.chat.snapshot.mock.calls.length).toBe(snapshotCalls);
    act(() => {
      harness.emit({
        stream_id: "st-s-other", seq: 1, event_id: "e-b1", session_id: "s-other",
        event: subagentAskEvent({
          replyId: "r-worker-ask", toolCallId: "ask-tc-1", question: "选哪个方案？",
          worker: { session_id: "s-writer", agent_id: "a-writer", agent_name: "汇总员" },
        }),
      });
    });
    expect(await screen.findByText("选哪个方案？")).toBeInTheDocument();
  });
});

// 面板独立渲染（避免进入首页空态时的组件级校验）
describe("SubAgentPanel 组件", () => {
  it("未解析临时标签如实提示未找到；已解析标签按 session_id 展示对应成员详情", () => {
    beginSubAgentSession("s-leader");
    setSubAgentTeam({
      id: "team-1",
      leader: { agent_id: "a-leader", session_id: "s-leader", name: "工作台" },
      members: [
        { agent_id: "a-1", session_id: "s-created", name: "检索员", status: "running", role: "created" },
        { agent_id: "a-2", session_id: "s-invited", name: "检索员", status: "idle", role: "invited" },
      ],
    });
    setSubAgentMeta({ 检索员: { name: "检索员", role: "Explore", task: "创建成员任务", toolState: "success" } });
    const { rerender } = render(
      <AttachmentPanelProvider>
        <SubAgentPanel tab={{ key: "subagent:name:检索员", sessionId: null, name: "检索员", pending: { cardId: "t-card", teamId: null, generation: null, resolvable: false } }} />
      </AttachmentPanelProvider>,
    );
    expect(screen.getByText("未找到子 Agent「检索员」")).toBeInTheDocument();
    rerender(
      <AttachmentPanelProvider>
        <SubAgentPanel tab={{ key: "subagent:s-created", sessionId: "s-created", name: "检索员", pending: null }} />
      </AttachmentPanelProvider>,
    );
    expect(screen.getByRole("heading", { name: "检索员" })).toBeInTheDocument();
    expect(screen.getByText("创建成员任务")).toBeInTheDocument();
    // 邀请成员同 session_id 身份：按身份解析到邀请成员（无实例化任务原文）
    rerender(
      <AttachmentPanelProvider>
        <SubAgentPanel tab={{ key: "subagent:s-invited", sessionId: "s-invited", name: "检索员", pending: null }} />
      </AttachmentPanelProvider>,
    );
    expect(screen.getByRole("heading", { name: "检索员" })).toBeInTheDocument();
    expect(screen.queryByText("创建成员任务")).toBeNull();
    expect(screen.getByText("空闲")).toBeInTheDocument();
  });
});

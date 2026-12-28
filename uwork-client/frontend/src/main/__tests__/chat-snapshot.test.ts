// 聊天窗口重设计 Task 10：快照/历史安全投影（计划 §12 Step1；设计 §5.4/§7.3）。
// 红测核心：工具输入摘要为截断披露（原始 input 结构不过 IPC）、结果正文全文回传（零字节截断）；
// 权限请求摘要维持脱敏；附件元数据不带 real_path。

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { projectHistoryForRenderer, projectSnapshotForRenderer } from "../chat-snapshot";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

const RAW_SNAPSHOT = {
  session_id: "sess-1",
  agent_id: "agent-1",
  event_cursor: "cursor-9",
  status: "idle",
  model_id: "model-a",
  title: "临时标题",
  title_source: "temp",
  reply_id: "m-assistant-1",
  editing: false,
  active_edit: null,
  current_round: null,
  attachments: [{
    attachment_id: "att-1", name: "通知.docx", size: 10, mime: "application/msword",
    status: "attached", real_path: "/Users/nobody/secret/通知.docx",
    device_id: "dev-1", file_identity: "identity-1",
  }],
  attachment_refs: [
    { attachment_id: "att-1", source_message_id: "m-user-1", source_block_id: "attref_att-1", client_message_id: "cm-1" },
  ],
  messages: [
    {
      id: "m-user-1", role: "user", metadata: { client_message_id: "cm-1" },
      content: [
        { type: "text", id: "b-text-1", text: "请整理通知" },
        { type: "text", id: "attref_att-1", text: "attref_att-1" },
      ],
    },
    {
      id: "m-assistant-1", role: "assistant", content: [
        { type: "thinking", id: "b-think-1", thinking: "思路" },
        {
          type: "tool_call", id: "t1", name: "Read", input: '{"file_path":"/tmp/a"}',
          state: "finished",
        },
        {
          type: "tool_result", id: "t1", name: "Read", output: "SECRET BODY",
          state: "success",
        },
        { type: "text", id: "b-text-2", text: "结论" },
      ],
    },
  ],
};

describe("snapshot 安全投影", () => {
  it("snapshot 工具块：输入截断披露、结果正文全文回传（零字节截断），原始 input 结构不投递", () => {
    const safe = projectSnapshotForRenderer({ ...RAW_SNAPSHOT });

    const serialized = JSON.stringify(safe);
    expect(serialized).not.toContain('"input"');
    expect(safe.title).toBe("临时标题");
    expect(safe.title_source).toBe("temp");
    const tool = safe.messages![1].blocks.find((block) => block.type === "tool");
    expect(tool).toMatchObject({
      state: "success",
      summary: "读取文件 · /tmp/a",
      result_summary: "工具执行成功",
      result_text: "SECRET BODY",
    });
  });

  it("latest_round 经安全投影并保留计时/停止原因", () => {
    const safe = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      latest_round: {
        session_id: "sess-1", reply_id: "m-assistant-1", local_version: 5,
        run_state: "terminal", finished_reason: "error", stop_reason: "error",
        worked_ms: 125_000, segment_started_at: null,
        monitor: {
          schema_version: 1, capability_references: [], capabilities: [],
          resources: [], coverage: [],
        },
      },
    });
    expect(safe.latest_round).toMatchObject({
      reply_id: "m-assistant-1", run_state: "terminal",
      finished_reason: "error", stop_reason: "error",
      worked_ms: 125_000, segment_started_at: null,
    });
  });

  it("current_round 同样经白名单投影，畸形即丢弃而非原样透传（S6）", () => {
    const safe = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      current_round: {
        // 缺 session_id / local_version：projectMonitorRound 返回 null。
        reply_id: "m-assistant-1",
        monitor: { secret_tool_input: "RAW SECRET" },
      },
    });
    expect(safe.current_round).toBeNull();
    expect(JSON.stringify(safe)).not.toContain("RAW SECRET");
  });

  it("畸形 latest_round 丢弃而非透传（与 rounds 丢弃口径一致）", () => {
    const safe = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      latest_round: {
        // 缺 session_id / local_version：projectMonitorRound 返回 null。
        reply_id: "m-assistant-1",
        monitor: { secret_tool_input: "RAW SECRET" },
      },
    });
    expect(safe.latest_round).toBeNull();
    expect(JSON.stringify(safe)).not.toContain("RAW SECRET");
  });

  it("工具块按 tool_call 原位输出（四轮反馈：统一尾插会让重开后执行链聚成一个组）", () => {
    const safe = projectSnapshotForRenderer({ ...RAW_SNAPSHOT });
    const kinds = safe.messages![1].blocks.map((block) => block.type);
    // 官方序：thinking → tool_call(+result) → text；工具块不得被追加到消息尾
    expect(kinds).toEqual(["thinking", "tool", "text"]);
  });

  it("附件元数据剥离 real_path/device_id/file_identity，附件块按 source block 关联", () => {
    const safe = projectSnapshotForRenderer({ ...RAW_SNAPSHOT });
    const serialized = JSON.stringify(safe);
    expect(serialized).not.toContain("/Users/nobody/secret");
    expect(serialized).not.toContain("file_identity");
    const attachmentBlock = safe.messages![0].blocks.find((block) => block.type === "attachment");
    expect(attachmentBlock).toMatchObject({ attachment_id: "att-1", name: "通知.docx" });
  });

  it("附件块以登记行为准：引用行缺失仍按 attref_ 块 ID 投影登记行元数据", () => {
    const safe = projectSnapshotForRenderer({ ...RAW_SNAPSHOT, attachment_refs: [] });
    const attachmentBlock = safe.messages![0].blocks.find((block) => block.type === "attachment");
    expect(attachmentBlock).toMatchObject({
      id: "attref_att-1", attachment_id: "att-1", name: "通知.docx", size: 10,
    });
  });

  it("登记行缺失的附件块不投影（无登记依据不投空壳附件卡）", () => {
    const safe = projectSnapshotForRenderer({ ...RAW_SNAPSHOT, attachments: [] });
    const kinds = safe.messages![0].blocks.map((block) => block.type);
    expect(kinds).toEqual(["text"]);
  });

  it("文本/思考块保留正文与 ID；用户消息带 client_message_id", () => {
    const safe = projectSnapshotForRenderer({ ...RAW_SNAPSHOT });
    expect(safe.messages![0]).toMatchObject({
      message_id: "m-user-1", role: "user", client_message_id: "cm-1",
    });
    expect(safe.messages![0].blocks).toContainEqual({
      type: "text", id: "b-text-1", markdown: "请整理通知", stream_state: "done",
    });
    expect(safe.messages![1].blocks).toContainEqual(expect.objectContaining({
      type: "thinking", id: "b-think-1",
    }));
  });

  it("ASKING 工具投影为 permission pending，携带同规则 request_digest", () => {
    const safe = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      status: "awaiting_permission",
      messages: [{
        id: "m-a2", role: "assistant",
        content: [{ type: "tool_call", id: "t2", name: "Write", input: '{"file_path":"/tmp/b"}', state: "asking" }],
      }],
    });
    const block = safe.messages![0].blocks[0];
    expect(block).toMatchObject({ type: "permission", tool_call_id: "t2", state: "pending", title: "写入文件" });
    expect(JSON.stringify(safe)).not.toContain("/tmp/b");
  });

  it("官方消息 finished_reason 透传给 renderer（错误终态弱化文字来源）", () => {
    const safe = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      messages: [{
        id: "m-failed", role: "assistant", finished_reason: "error",
        content: [{ type: "text", id: "b-1", text: "半截正文" }],
      }],
    });
    expect(safe.messages![0]).toMatchObject({ message_id: "m-failed", finished_reason: "error" });
  });

  it("官方 status 与 pending.run_state 合并映射 lifecycle", () => {
    expect(projectSnapshotForRenderer({
      ...RAW_SNAPSHOT, status: "awaiting_external_result", current_round: null,
    })).toMatchObject({ lifecycle: "awaiting_external_result" });
    expect(projectSnapshotForRenderer({
      ...RAW_SNAPSHOT, status: "running",
      current_round: { reply_id: "r1", state: "waiting_admission" },
    })).toMatchObject({ lifecycle: "waiting_admission" });
    expect(projectSnapshotForRenderer({
      ...RAW_SNAPSHOT, status: "idle",
      current_round: { reply_id: "r1", state: "admission_rejected" },
    })).toMatchObject({ lifecycle: "admission_rejected" });
    expect(projectSnapshotForRenderer({ ...RAW_SNAPSHOT })).toMatchObject({ lifecycle: "completed" });
  });

  it("editing 视图不渲染部分历史，保留 active_edit 安全元数据", () => {
    const safe = projectSnapshotForRenderer({
      session_id: "sess-1", agent_id: "agent-1", editing: true,
      active_edit: { client_message_id: "cm-9", target_message_id: "m-1", status: "dispatching" },
    });
    expect(safe).toMatchObject({ editing: true, lifecycle: "editing" });
    expect(safe).not.toHaveProperty("messages");
    expect(safe.active_edit).toEqual({
      client_message_id: "cm-9", target_message_id: "m-1", status: "dispatching",
    });
  });

  it("历史错误不回落空数组：失败状态原样透传", () => {
    const safe = projectSnapshotForRenderer({ status: 502, detail: { message: "官方历史读取失败" } });
    expect(safe).toMatchObject({ status: 502, detail: { message: "官方历史读取失败" } });
    expect(safe).not.toHaveProperty("messages");
  });

  it("显式投影 checklist 安全字段：剥离额外键与非法项（US-CLI-101）", () => {
    const safe = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      checklist: [
        {
          id: "t1", subject: "整理附件", state: "in_progress", blocks: ["t2"], blocked_by: [],
          description: "正文", metadata: { secret: "/secret" },
        },
        { id: "", subject: "非法", state: "pending" },
        { id: { bad: true }, subject: 123, state: "pending" },
        { id: "t2", subject: "生成目录", state: "completed", blocks: [], blocked_by: ["t1", 2] },
      ],
    });
    expect(safe.checklist).toEqual([
      { id: "t1", subject: "整理附件", state: "in_progress", blocks: ["t2"], blocked_by: [] },
      { id: "t2", subject: "生成目录", state: "completed", blocks: [], blocked_by: ["t1"] },
    ]);
    const serialized = JSON.stringify(safe);
    expect(serialized).not.toContain("/secret");
    expect(serialized).not.toContain("description");
  });

  it("checklist 缺失或形状非法为空数组；editing 视图不落清单", () => {
    expect(projectSnapshotForRenderer({ ...RAW_SNAPSHOT }).checklist).toEqual([]);
    expect(projectSnapshotForRenderer({ ...RAW_SNAPSHOT, checklist: { bad: true } }).checklist).toEqual([]);
    const editing = projectSnapshotForRenderer({
      session_id: "sess-1", agent_id: "agent-1", editing: true, active_edit: null,
      checklist: [{ id: "t1", subject: "整理附件", state: "pending", blocks: [], blocked_by: [] }],
    });
    expect(editing).not.toHaveProperty("checklist");
  });
});

describe("history 安全投影", () => {
  it("分页消息同规则（截断披露＋结果正文），保留 cursor 与 has_more", () => {
    const safe = projectHistoryForRenderer({
      messages: RAW_SNAPSHOT.messages,
      event_cursor: "cursor-8",
      has_more: true,
    });
    const serialized = JSON.stringify(safe);
    expect(serialized).toContain("读取文件 · /tmp/a");
    expect(serialized).toContain("SECRET BODY");
    expect(serialized).not.toContain('"input"');
    expect(safe).toMatchObject({ event_cursor: "cursor-8", has_more: true });
    expect(safe.messages).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// 五轮反馈：AskUser parked 调用 → ask 块（submitted 待答 / 有 result 已答）
// ---------------------------------------------------------------------------

const ASK_INPUT = JSON.stringify({
  questions: [
    {
      question: "选哪个方案？", header: "方案", context: null,
      options: [{ label: "A", description: "方案A" }, { label: "B", description: "方案B" }],
      multi_select: false,
    },
  ],
});

describe("AskUser ask 块投影（五轮反馈）", () => {
  it("submitted AskUser → ask 待答块（questions 白名单，无 preview/原始 input）", () => {
    const safe = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      messages: [{
        id: "m-ask", role: "assistant",
        content: [{ type: "tool_call", id: "t9", name: "AskUser", input: ASK_INPUT, state: "submitted" }],
      }],
    });
    const block = safe.messages![0].blocks[0];
    expect(block).toMatchObject({
      type: "ask", tool_call_id: "t9", state: "pending",
      questions: [{
        question: "选哪个方案？", header: "方案", context: null,
        options: [{ label: "A", description: "方案A" }, { label: "B", description: "方案B" }],
        multi_select: false,
      }],
    });
    expect(JSON.stringify(safe)).not.toContain("multiLineNoise");
    expect(JSON.stringify(safe)).not.toContain("ASK_INPUT");
  });

  it("AskUser call＋终态 tool_result → ask 已答块（凭 result 证据收口）", () => {
    const safe = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      messages: [{
        id: "m-ask", role: "assistant",
        content: [
          { type: "tool_call", id: "t9", name: "AskUser", input: ASK_INPUT, state: "finished" },
          { type: "tool_result", id: "t9", name: "AskUser", output: "选哪个方案？ → B", state: "success" },
        ],
      }],
    });
    expect(safe.messages![0].blocks[0]).toMatchObject({
      type: "ask", tool_call_id: "t9", state: "answered",
    });
  });

  it("只有 success 标已回答；error/denied/interrupted 保真且安全答案入回执", () => {
    for (const [state, expected] of [
      ["error", "error"], ["denied", "denied"], ["interrupted", "interrupted"],
    ] as const) {
      const safe = projectSnapshotForRenderer({
        ...RAW_SNAPSHOT,
        messages: [{
          id: "m-ask", role: "assistant",
          content: [
            { type: "tool_call", id: "t9", name: "AskUser", input: ASK_INPUT, state: "finished" },
            {
              type: "tool_result", id: "t9", name: "AskUser", output: "x", state,
              metadata: { answers: [{ question: "选哪个方案？", selected: [], other: "原始", secret: "drop" }] },
            },
          ],
        }],
      });
      const block = safe.messages![0].blocks[0];
      expect(block).toMatchObject({
        type: "ask", state: expected,
        answers: [{ question: "选哪个方案？", selected: [], other: "原始" }],
      });
      expect(JSON.stringify(block)).not.toContain("secret");
    }
  });

  it("submitted 非 AskUser 仍是 tool 块（running），不误判 ask", () => {
    const safe = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      messages: [{
        id: "m-ext", role: "assistant",
        content: [{ type: "tool_call", id: "t1", name: "client__browser", input: "{}", state: "submitted" }],
      }],
    });
    expect(safe.messages![0].blocks[0].type).toBe("tool");
  });
});

describe("AgentCreate 子 Agent 任务原文投影（US-CLI-100）", () => {
  it("tool 块携带 subagent（name/role/task），默认角色归一，其余输入键不外发", () => {
    const task = "请检索全部会议纪要与通知原文，并给出出处与结论。";
    const safe = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      messages: [{
        id: "m-agent", role: "assistant",
        content: [{
          type: "tool_call", id: "t-agent", name: "AgentCreate", state: "finished",
          input: JSON.stringify({
            name: "检索员", description: "负责检索", subagent_type: "Explore", prompt: task,
          }),
        }],
      }],
    });
    const block = safe.messages![0].blocks[0];
    expect(block).toMatchObject({
      type: "tool", title: "子 Agent", summary: "子 Agent · 检索员 · Explore",
      subagent: { name: "检索员", role: "Explore", task },
    });
    expect(JSON.stringify(block)).not.toContain("负责检索");

    const defaults = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      messages: [{
        id: "m-agent", role: "assistant",
        content: [{
          type: "tool_call", id: "t-agent2", name: "AgentCreate", state: "finished",
          input: JSON.stringify({ name: "汇总员", prompt: "汇总" }),
        }],
      }],
    });
    expect(defaults.messages![0].blocks[0]).toMatchObject({
      subagent: { name: "汇总员", role: "GeneralPurpose", task: "汇总" },
    });
  });
});


describe("团队工具结构化投影（§8.18 复审阻断 1）", () => {
  it("快照工具块携带 team_action（TeamCreate/TeamDelete），AgentCreate 不携带", () => {
    const safe = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      messages: [{
        id: "m-1", role: "assistant",
        content: [
          { type: "tool_call", id: "t-team", name: "TeamCreate", input: "{}", state: "finished" },
          { type: "tool_result", id: "t-team", name: "TeamCreate", output: "Team x created.", state: "success" },
          { type: "tool_call", id: "t-del", name: "TeamDelete", input: "{}", state: "finished" },
          { type: "tool_result", id: "t-del", name: "TeamDelete", output: "Team x dissolved.", state: "success" },
        ],
      }],
    });
    const blocks = safe.messages?.[0]?.blocks ?? [];
    const create = blocks.find((block) => block.id === "t-team");
    const remove = blocks.find((block) => block.id === "t-del");
    expect(create).toMatchObject({ type: "tool", team_action: "create", state: "success" });
    expect(remove).toMatchObject({ type: "tool", team_action: "delete", state: "success" });
  });
});

describe("畸形工具输入快照投影（复审收口）", () => {
  it("工具摘要与权限摘要不含原文；request_digest 为 SHA-256(UTF-8 原文) 且不回落 raw 前缀", () => {
    const raw = '{"file_path":"/tmp/secret.docx"';
    const safe = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      messages: [{
        id: "m-bad", role: "assistant",
        content: [
          { type: "tool_call", id: "t-bad", name: "Read", input: raw, state: "finished" },
          { type: "tool_call", id: "t-perm", name: "Write", input: raw, state: "asking" },
        ],
      }],
    });
    const blocks = safe.messages?.[0]?.blocks ?? [];
    const tool = blocks.find((block) => block.type === "tool");
    expect(tool).toMatchObject({ summary: "读取文件（参数无法解析）" });
    const permission = blocks.find((block) => block.type === "permission");
    expect(permission).toMatchObject({
      summary: "写入文件（参数已脱敏）",
      request_digest: sha256(raw),
      permission_request_id: sha256(`m-badt-perm${sha256(raw)}`),
    });
    const serialized = JSON.stringify(safe);
    expect(serialized).not.toContain("secret.docx");
    expect(serialized).not.toContain("raw:");
  });
});

describe("分支来源安全投影（US-CLI-215）", () => {
  it("branch_origin 只放行四个字符串字段，其余字段不外发", () => {
    const safe = projectSnapshotForRenderer({
      ...RAW_SNAPSHOT,
      branch_origin: {
        source_session_id: "s-src",
        source_agent_id: "agent-1",
        source_message_id: "a-2",
        source_title: "源任务",
        secret_path: "/Users/nobody/private",
      },
    });
    expect(safe.branch_origin).toEqual({
      source_session_id: "s-src",
      source_agent_id: "agent-1",
      source_message_id: "a-2",
      source_title: "源任务",
    });
    expect(JSON.stringify(safe)).not.toContain("private");
  });

  it("非分支快照不携带 branch_origin；畸形来源被丢弃", () => {
    const plain = projectSnapshotForRenderer(RAW_SNAPSHOT);
    expect(plain.branch_origin).toBeUndefined();
    const broken = projectSnapshotForRenderer({ ...RAW_SNAPSHOT, branch_origin: { source_session_id: 1 } });
    expect(broken.branch_origin).toBeUndefined();
  });
});

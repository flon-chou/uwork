// 聊天窗口重设计 Task 10：renderer 安全事件投影（计划 §12 Step1；设计 §5.4）。
// 红测核心：原始工具输入绝不过 IPC 边界；权限摘要/请求摘要与内核同规则。

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { StreamEvent } from "../../shared/chat-events";
import {
  createProjectionState,
  maskedToolInputSummary,
  projectRendererEvent,
  requestDigestOf,
  summarizeToolInput,
  toolTitle,
} from "../chat-event-projection";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

describe("官方会话更新信号", () => {
  it("session_updated 不再透传（阶段 5 状态推送接管标题，单一权威）", () => {
    expect(projectRendererEvent({
      type: "CUSTOM:session_updated", name: "session_updated", value: { secret: "drop" },
    }, createProjectionState())).toEqual([]);
  });
});

describe("轮次计时事件投影", () => {
  it("chat_monitor_updated 保留 worked_ms/segment_started_at/stop_reason", () => {
    const [projected] = projectRendererEvent({
      type: "CUSTOM:chat_monitor_updated",
      value: {
        session_id: "s1", reply_id: "r1", local_version: 2,
        started_at: "2026-12-07T09:59:00Z", run_state: "running",
        finished_reason: null, stop_reason: null,
        worked_ms: 4_200, segment_started_at: "2026-12-07T10:00:00Z",
        monitor: {
          schema_version: 1, capability_references: [], capabilities: [],
          resources: [], coverage: [],
        },
      },
    }, createProjectionState());
    expect(projected?.value).toMatchObject({
      reply_id: "r1", started_at: "2026-12-07T09:59:00Z", worked_ms: 4_200,
      segment_started_at: "2026-12-07T10:00:00Z", stop_reason: null,
    });
  });

  it("结束时间只取 terminal_at 事实：缺省为 null，不以其它时刻代填", () => {
    const value = {
      session_id: "s1", reply_id: "r1", local_version: 4, run_state: "terminal",
      finished_reason: "completed", stop_reason: null,
      worked_ms: 0, segment_started_at: null, terminal_at: "2026-12-08T02:03:04+00:00",
      monitor: { schema_version: 1, capability_references: [], capabilities: [], resources: [], coverage: [] },
    };
    const [projected] = projectRendererEvent({
      type: "CUSTOM:chat_monitor_updated", value,
    }, createProjectionState());
    expect(projected?.value).toMatchObject({ terminal_at: "2026-12-08T02:03:04+00:00" });

    const [running] = projectRendererEvent({
      type: "CUSTOM:chat_monitor_updated", value: { ...value, terminal_at: undefined },
    }, createProjectionState());
    expect(running?.value).toMatchObject({ terminal_at: null });
  });

  it("monitor.capabilities 降级条目保留 error_code 与 error_detail（面板告警数据源）", () => {
    const [projected] = projectRendererEvent({
      type: "CUSTOM:chat_monitor_updated",
      value: {
        session_id: "s1", reply_id: "r1", local_version: 3, run_state: "running",
        finished_reason: null, stop_reason: null, worked_ms: 0,
        segment_started_at: null, terminal_at: null,
        monitor: {
          schema_version: 1, capability_references: [], resources: [], coverage: [],
          capabilities: [{
            capability_id: "cccccccccccc", kind: "connector", display_name: "文档库",
            summary: "", icon_key: "", version: "", origin: "", publisher: "",
            selectable: false, components: [],
            assembly: "degraded", error_code: "CONNECTOR_DEGRADED", error_detail: "连接超时",
            tools: [], calls: [],
          }],
        },
      },
    }, createProjectionState());
    expect(projected?.value).toMatchObject({
      monitor: { capabilities: [{
        capability_id: "cccccccccccc", assembly: "degraded",
        error_code: "CONNECTOR_DEGRADED", error_detail: "连接超时",
      }] },
    });
  });

  it("monitor.resources 接受 knowledge_base 来源并保留 kb_id/document_id 白名单", () => {
    const base = {
      resource_id: "source_kb_abc", role: "source", origin: "knowledge_base",
      entry_kind: "file", title: "通知.md", kb_id: "kb-1", document_id: "doc-1",
      evidence: [{ reply_id: "r1", fact: "retrieved", state: "succeeded" }],
      snippet: "正文不外发",
    };
    const [projected] = projectRendererEvent({
      type: "CUSTOM:chat_monitor_updated",
      value: {
        session_id: "s1", reply_id: "r1", local_version: 3, run_state: "running",
        finished_reason: null, stop_reason: null, worked_ms: 0,
        segment_started_at: null, terminal_at: null,
        monitor: {
          schema_version: 1, capability_references: [], capabilities: [], coverage: [],
          resources: [
            base,
            { ...base, resource_id: "source_kb_bad", kb_id: 42 },
          ],
        },
      },
    }, createProjectionState());
    const resources = (projected?.value as {
      monitor: { resources: Array<Record<string, unknown>> };
    }).monitor.resources;
    expect(resources).toHaveLength(1);
    expect(resources[0]).toMatchObject({
      origin: "knowledge_base", entry_kind: "file", title: "通知.md",
      kb_id: "kb-1", document_id: "doc-1",
    });
    expect("snippet" in resources[0]).toBe(false);
  });
});

describe("连接器降级（轮内事件已移除）", () => {
  it("connector_degraded 不再透传：告警改由 monitor.capabilities 的 degraded 条目承载", () => {
    const projected = projectRendererEvent({
      type: "CUSTOM:connector_degraded",
      name: "connector_degraded",
      value: {
        session_id: "s1",
        reply_id: "r1",
        connectors: [{ capability_id: "cccccccccccc", name: "文档库", reason: "连接超时" }],
      },
    }, createProjectionState());
    expect(projected).toEqual([]);
  });
});

describe("原始工具载荷隔离", () => {
  it("raw tool input never crosses the renderer IPC boundary", () => {
    const state = createProjectionState();
    const projected = projectRendererEvent({
      type: "TOOL_CALL_DELTA", reply_id: "r1", tool_call_id: "t1",
      tool_call_name: "Read", delta: '{"file_path":"/tmp/secret.txt"}',
    }, state);

    expect(projected).toEqual([]);
    expect(JSON.stringify(projected)).not.toContain("/tmp/secret.txt");
  });

  it("TeamCreate/TeamDelete 工具摘要携带结构化 team_action，普通工具不携带", () => {
    const state = createProjectionState();
    projectRendererEvent({
      type: "TOOL_CALL_START", reply_id: "r1", tool_call_id: "t1", tool_call_name: "TeamCreate",
    }, state);
    const create = projectRendererEvent({ type: "TOOL_CALL_END", reply_id: "r1", tool_call_id: "t1" }, state);
    expect(create[0]).toMatchObject({ type: "CUSTOM:chat_tool_summary", team_action: "create" });
    projectRendererEvent({
      type: "TOOL_CALL_START", reply_id: "r1", tool_call_id: "t2", tool_call_name: "TeamDelete",
    }, state);
    const remove = projectRendererEvent({ type: "TOOL_CALL_END", reply_id: "r1", tool_call_id: "t2" }, state);
    expect(remove[0]).toMatchObject({ type: "CUSTOM:chat_tool_summary", team_action: "delete" });
    projectRendererEvent({
      type: "TOOL_CALL_START", reply_id: "r1", tool_call_id: "t3", tool_call_name: "Read",
    }, state);
    const plain = projectRendererEvent({ type: "TOOL_CALL_END", reply_id: "r1", tool_call_id: "t3" }, state);
    expect(plain[0]).not.toHaveProperty("team_action");
  });

  it("TOOL_CALL_END 发截断披露摘要，原始 input 键不出投影且即清", () => {
    const state = createProjectionState();
    projectRendererEvent({
      type: "TOOL_CALL_START", reply_id: "r1", tool_call_id: "t1", tool_call_name: "Read",
    }, state);
    projectRendererEvent({
      type: "TOOL_CALL_DELTA", reply_id: "r1", tool_call_id: "t1", delta: '{"file_path":"/tmp/a.txt"}',
    }, state);
    const projected = projectRendererEvent({ type: "TOOL_CALL_END", reply_id: "r1", tool_call_id: "t1" }, state);

    expect(projected).toHaveLength(1);
    expect(projected[0]).toMatchObject({
      type: "CUSTOM:chat_tool_summary", tool_call_id: "t1", title: "读取文件",
    });
    // 2026-12-01 整改轮：执行链摘要为截断披露（目标值可见，原始 input 结构不投递）
    expect(String(projected[0].summary)).toContain("读取文件 · /tmp/a.txt");
    expect(JSON.stringify(projected)).not.toContain('"input"');
    // 输入即清：再次 END 不再产出携带旧输入的摘要
    const again = projectRendererEvent({ type: "TOOL_CALL_END", reply_id: "r1", tool_call_id: "t1" }, state);
    expect(again).toHaveLength(1);
    expect(String(again[0].summary)).not.toContain("/tmp/a.txt");
  });

  it("TOOL_RESULT 文本增量逐帧投影，END 仍发全量摘要", () => {
    const state = createProjectionState();
    expect(projectRendererEvent({
      type: "TOOL_RESULT_TEXT_DELTA", reply_id: "r1", tool_call_id: "t1", delta: "命令输出第一行\n",
    }, state)).toEqual([{
      type: "CUSTOM:chat_tool_result_delta", name: "chat_tool_result_delta",
      reply_id: "r1", tool_call_id: "t1", delta: "命令输出第一行\n",
    }]);
    expect(projectRendererEvent({
      type: "TOOL_RESULT_TEXT_DELTA", reply_id: "r1", tool_call_id: "t1", delta: "第二行",
    }, state)).toEqual([{
      type: "CUSTOM:chat_tool_result_delta", name: "chat_tool_result_delta",
      reply_id: "r1", tool_call_id: "t1", delta: "第二行",
    }]);
    const projected = projectRendererEvent({
      type: "TOOL_RESULT_END", reply_id: "r1", tool_call_id: "t1", state: "success",
    }, state);
    expect(projected).toHaveLength(1);
    expect(projected[0]).toMatchObject({
      type: "CUSTOM:chat_tool_result_summary", tool_call_id: "t1", state: "success",
      result_text: "命令输出第一行\n第二行",
    });
    // 缓冲已清：再次 END 无正文
    const again = projectRendererEvent({
      type: "TOOL_RESULT_END", reply_id: "r1", tool_call_id: "t1", state: "success",
    }, state);
    expect(String(again[0].result_text)).toBe("");
  });

  it("结果摘要只描述结果状态，不承诺正文是否投递（正文由 result_text 承载）", () => {
    const projected = projectRendererEvent({
      type: "TOOL_RESULT_END", reply_id: "r1", tool_call_id: "t1", state: "success",
    }, createProjectionState());
    expect(projected[0].summary).toBe("工具执行成功");
  });

  it("AskUser 结果 END 携安全 answers 子集，任意 metadata 不外泄", () => {
    const [projected] = projectRendererEvent({
      type: "TOOL_RESULT_END", reply_id: "r1", tool_call_id: "t9", state: "success",
      metadata: {
        answers: [{ question: "选哪个方案？", selected: ["A"], other: null, secret: "drop" }],
        secret: "drop",
      },
    }, createProjectionState());
    expect(projected).toMatchObject({
      type: "CUSTOM:chat_tool_result_summary",
      answers: [{ question: "选哪个方案？", selected: ["A"], other: null }],
    });
    expect(JSON.stringify(projected)).not.toContain("drop");
  });

  it("EXTERNAL_EXECUTION_RESULT 只留 id/name/state 与 AskUser answers 白名单", () => {
    const [projected] = projectRendererEvent({
      type: "EXTERNAL_EXECUTION_RESULT", reply_id: "r1",
      execution_results: [{
        id: "t9", name: "AskUser", state: "success",
        output: "模型可读正文",
        metadata: { answers: [{ question: "选哪个方案？", selected: ["B"], other: null }], secret: "drop" },
      }],
    }, createProjectionState());
    expect(projected).toMatchObject({
      type: "EXTERNAL_EXECUTION_RESULT",
      execution_results: [{
        id: "t9", name: "AskUser", state: "success",
        answers: [{ question: "选哪个方案？", selected: ["B"], other: null }],
      }],
    });
    expect(JSON.stringify(projected)).not.toContain("模型可读正文");
    expect(JSON.stringify(projected)).not.toContain("drop");
  });

  it("结果正文全量累积回传（显示层视觉限高，零字节截断）", () => {
    const state = createProjectionState();
    const big = "x".repeat(9000);
    projectRendererEvent({
      type: "TOOL_RESULT_TEXT_DELTA", reply_id: "r1", tool_call_id: "t1", delta: big,
    }, state);
    const projected = projectRendererEvent({
      type: "TOOL_RESULT_END", reply_id: "r1", tool_call_id: "t1", state: "success",
    }, state);
    expect(String(projected[0].result_text)).toBe(big);
  });

  it("执行链摘要截断披露约 80 字符；权限摘要保持脱敏口径", () => {
    const longPath = `/workspace/${"很长的目录/".repeat(30)}文件.docx`;
    const disclosed = summarizeToolInput("Read", JSON.stringify({ file_path: longPath }));
    expect(disclosed.startsWith("读取文件 · ")).toBe(true);
    expect(disclosed.length).toBeLessThanOrEqual("读取文件 · ".length + 81);
    expect(disclosed).toContain("…");
    const masked = maskedToolInputSummary("Read", JSON.stringify({ file_path: longPath }));
    expect(masked).toBe("读取文件（含目标参数 1 项，已脱敏）");
    expect(masked).not.toContain("workspace");
    const body = summarizeToolInput("Write", JSON.stringify({ file_path: "a.txt", content: "正文内容".repeat(50) }));
    expect(body.startsWith("写入文件 · a.txt")).toBe(true);
  });
});

describe("REQUIRE_USER_CONFIRM → chat_permission_request", () => {
  const rawInput = '{"file_path":"/workspace/公文.docx"}';

  it("只发安全字段；request_digest 与内核同规则；原始输入不出投影", () => {
    const state = createProjectionState();
    const projected = projectRendererEvent({
      type: "REQUIRE_USER_CONFIRM", reply_id: "r1",
      tool_calls: [{ type: "tool_call", id: "t1", name: "Write", input: rawInput, state: "asking" }],
    }, state);

    expect(projected).toHaveLength(1);
    const digest = sha256(rawInput);
    expect(projected[0]).toMatchObject({
      type: "CUSTOM:chat_permission_request",
      reply_id: "r1",
      tool_call_id: "t1",
      permission_request_id: sha256(`r1t1${digest}`),
      title: "写入文件",
      request_digest: digest,
      // 官方 asking 归一为 pending：与快照投影同口径，权限卡状态过滤依赖该值
      state: "pending",
    });
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain("/workspace/公文.docx");
    expect(serialized).not.toContain('"input"');
    expect(serialized).not.toContain("tool_calls");
  });

  it("request_digest 一律为 SHA-256(UTF-8 原文) 十六进制，非法 JSON 也照哈希且不带原文/前缀", () => {
    expect(requestDigestOf("not-json{")).toBe(sha256("not-json{"));
    expect(requestDigestOf('{"a":1}')).toBe(sha256('{"a":1}'));
    expect(requestDigestOf('{"a":1}')).not.toBe(requestDigestOf('{ "a": 1 }'));
  });

  it("畸形工具参数摘要不回落原文：标题＋参数无法解析，AgentCreate 同口径", () => {
    const read = summarizeToolInput("Read", '{"file_path":"/tmp/secret.docx"');
    expect(read).toBe("读取文件（参数无法解析）");
    expect(read).not.toContain("secret");
    const agent = summarizeToolInput("AgentCreate", '{"name":"检索员","prompt":"机密任务"');
    expect(agent).toBe("子 Agent（参数无法解析）");
    expect(agent).not.toContain("机密");
  });

  it("TOOL_CALL_END 非法 JSON 摘要脱敏且不外泄原文", () => {
    const state = createProjectionState();
    projectRendererEvent({
      type: "TOOL_CALL_START", reply_id: "r1", tool_call_id: "t1", tool_call_name: "Write",
    }, state);
    projectRendererEvent({
      type: "TOOL_CALL_DELTA", reply_id: "r1", tool_call_id: "t1",
      delta: '{"file_path":"/tmp/secret.docx"',
    }, state);
    const [projected] = projectRendererEvent({
      type: "TOOL_CALL_END", reply_id: "r1", tool_call_id: "t1",
    }, state);
    expect(projected).toMatchObject({ title: "写入文件", summary: "写入文件（参数无法解析）" });
    expect(JSON.stringify(projected)).not.toContain("secret.docx");
  });

  it("REQUIRE_USER_CONFIRM 非法 JSON：request_digest 仍为原文哈希，摘要与投影不含原文", () => {
    const raw = '{"file_path":"/workspace/机密.docx"';
    const projected = projectRendererEvent({
      type: "REQUIRE_USER_CONFIRM", reply_id: "r1",
      tool_calls: [{ type: "tool_call", id: "t1", name: "Write", input: raw, state: "asking" }],
    }, createProjectionState());
    expect(projected[0]).toMatchObject({
      request_digest: sha256(raw),
      summary: "写入文件（参数已脱敏）",
    });
    expect(JSON.stringify(projected)).not.toContain("机密");
  });

  it("suggested_rules 透传官方四字段 {tool_name, rule_content, behavior, source}，扩展键剥除", () => {
    const state = createProjectionState();
    const projected = projectRendererEvent({
      type: "REQUIRE_USER_CONFIRM", reply_id: "r1",
      tool_calls: [{
        type: "tool_call", id: "t1", name: "Read", input: rawInput,
        suggested_rules: [
          { tool_name: "Read", rule_content: "/workspace/**", behavior: "allow", source: "suggested", extra: "x" },
        ],
      }],
    }, state);
    expect(projected).toHaveLength(1);
    // source 为规则来源标签（安全 provenance），随规则原样透传：回传即官方 PermissionRule，
    // 内核按官方边界校验、不臆造字段
    expect((projected[0] as Record<string, unknown>).suggested_rules).toEqual([
      { tool_name: "Read", rule_content: "/workspace/**", behavior: "allow", source: "suggested" },
    ]);
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain('"extra"');
    expect(serialized).not.toContain("/workspace/公文.docx"); // 原始工具输入仍不外发
  });

  it("缺 source 的建议规则视为非法项丢弃（回传必须构成完整官方规则）", () => {
    const projected = projectRendererEvent({
      type: "REQUIRE_USER_CONFIRM", reply_id: "r1",
      tool_calls: [{
        type: "tool_call", id: "t1", name: "Read", input: rawInput,
        suggested_rules: [{ tool_name: "Read", rule_content: "/w/**", behavior: "allow" }],
      }],
    }, createProjectionState());
    expect(projected[0]).not.toHaveProperty("suggested_rules");
  });

  it("无 suggested_rules 时不产出该字段（卡面维持两键）", () => {
    const projected = projectRendererEvent({
      type: "REQUIRE_USER_CONFIRM", reply_id: "r1",
      tool_calls: [{ type: "tool_call", id: "t1", name: "Read", input: rawInput }],
    }, createProjectionState());
    expect(projected[0]).not.toHaveProperty("suggested_rules");
  });

  it("未知工具标题使用安全工具名，不拼接路径", () => {
    const state = createProjectionState();
    const projected = projectRendererEvent({
      type: "REQUIRE_USER_CONFIRM", reply_id: "r1",
      tool_calls: [{ type: "tool_call", id: "t9", name: "mystery_tool", input: '{"x":"/etc/passwd"}' }],
    }, state);
    expect(projected[0]).toMatchObject({ title: "mystery_tool" });
    expect(JSON.stringify(projected)).not.toContain("/etc/passwd");
  });
});

describe("REQUIRE_EXTERNAL_EXECUTION 与确认回执", () => {
  it("外部执行只转发 reply_id，不转发 tool_calls", () => {
    const projected = projectRendererEvent({
      type: "REQUIRE_EXTERNAL_EXECUTION", reply_id: "r1",
      tool_calls: [{ type: "tool_call", id: "t1", name: "Bash", input: "{}" }],
    }, createProjectionState());
    expect(projected).toEqual([
      { type: "CUSTOM:chat_awaiting_external", name: "chat_awaiting_external", reply_id: "r1" },
    ]);
  });

  it("USER_CONFIRM_RESULT 只留 type/reply_id 与被确认的 tool_call id 列表，丢弃 confirm_results（工具快照/决定值）", () => {
    const projected = projectRendererEvent({
      type: "USER_CONFIRM_RESULT", reply_id: "r1",
      confirm_results: [
        { tool_call: { id: "t1", name: "Read", input: "{\"path\":\"/secret\"}" }, confirmed: true, rules: [] },
        { tool_call: { id: "t2", name: "Write", input: "{}" }, confirmed: false, rules: [] },
      ],
    }, createProjectionState());
    expect(projected).toEqual([{ type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: ["t1", "t2"] }]);
    expect(JSON.stringify(projected)).not.toContain("/secret");
    expect(JSON.stringify(projected)).not.toContain("confirm_results");
  });

  it("USER_CONFIRM_RESULT 缺 confirm_results 时 tool_call_ids 为空数组（renderer 不翻转任何权限块）", () => {
    const projected = projectRendererEvent(
      { type: "USER_CONFIRM_RESULT", reply_id: "r1" }, createProjectionState());
    expect(projected).toEqual([{ type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: [] }]);
  });
});

describe("工具中文标题映射", () => {
  it.each([
    ["Read", "读取文件"], ["Write", "写入文件"], ["Edit", "编辑文件"],
    ["Bash", "执行命令"], ["Grep", "搜索内容"], ["Glob", "查找文件"],
    ["read_attachment", "读取附件"],
    ["WebFetch", "抓取网页"],
  ])("%s → %s", (name, title) => {
    const state = createProjectionState();
    const projected = projectRendererEvent({
      type: "TOOL_CALL_END", reply_id: "r1", tool_call_id: "t1", tool_call_name: name,
    }, state);
    expect(projected[0]).toMatchObject({ type: "CUSTOM:chat_tool_summary", title });
  });
});

describe("检索命中来源事件（retrieval_hits）", () => {
  it("字段白名单投影：reply_id 提升到信封顶层、丢弃缺标识项、截断片段、剥离额外键", () => {
    const [event] = projectRendererEvent({
      type: "CUSTOM:retrieval_hits",
      name: "retrieval_hits",
      value: {
        reply_id: "r-1",
        hits: [
          {
            kb_id: "kb-1", kb_name: "甲库", document_id: "doc-1", filename: "通知.md",
            chunk_index: 0, total_chunks: 2, score: 0.9, snippet: "片".repeat(600),
            page: 3, secret: "leak",
          },
          { kb_id: "kb-1", document_id: "missing-filename" },
        ],
      },
    }, createProjectionState());
    expect(event?.type).toBe("CUSTOM:retrieval_hits");
    expect(event?.reply_id).toBe("r-1");
    expect((event?.value as Record<string, unknown>).reply_id).toBeUndefined();
    const hits = (event?.value as { hits: Array<Record<string, unknown>> }).hits;
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      kb_id: "kb-1", kb_name: "甲库", document_id: "doc-1", filename: "通知.md",
      chunk_index: 0, total_chunks: 2, score: 0.9, page: 3,
    });
    expect((hits[0].snippet as string).length).toBe(500);
    expect("secret" in hits[0]).toBe(false);
  });

  it("缺 reply_id 或空命中列表不转发事件", () => {
    expect(projectRendererEvent({
      type: "CUSTOM:retrieval_hits", name: "retrieval_hits",
      value: { hits: [{ kb_id: "kb-1", document_id: "doc-1", filename: "通知.md" }] },
    }, createProjectionState())).toEqual([]);
    expect(projectRendererEvent({
      type: "CUSTOM:retrieval_hits", name: "retrieval_hits",
      value: { reply_id: "r-1", hits: [] },
    }, createProjectionState())).toEqual([]);
  });
});

describe("CUSTOM 与 error 白名单", () => {
  it("dispatch_started 只留 client_message_id/reply_id", () => {
    const projected = projectRendererEvent({
      type: "CUSTOM", name: "chat_dispatch_started",
      value: { client_message_id: "cm-1", reply_id: "r1", secret: "x" },
    }, createProjectionState());
    expect(projected).toEqual([{
      type: "CUSTOM:chat_dispatch_started", name: "chat_dispatch_started",
      value: { client_message_id: "cm-1", reply_id: "r1" },
    }]);
  });

  it("安全 CUSTOM 白名单原样转发，未知 CUSTOM 丢弃", () => {
    const state = createProjectionState();
    expect(projectRendererEvent({
      type: "CUSTOM", name: "billing_stopped", value: { code: "B001", stop_reason: "insufficient" },
    }, state)).toHaveLength(1);
    expect(projectRendererEvent({
      type: "CUSTOM", name: "chat_admission_rejected",
      value: { reply_id: "r1", code: "CAPACITY", reason: "额度不足" },
    }, state)).toHaveLength(1);
    expect(projectRendererEvent({
      type: "CUSTOM", name: "chat_admission_unknown", value: { reply_id: "r1", reason: "网络未知" },
    }, state)).toHaveLength(1);
    expect(projectRendererEvent({ type: "CUSTOM", name: "mystery_payload", value: { raw: true } }, state))
      .toEqual([]);
  });

  it("error 只留 type/code/message，删 stack/cause", () => {
    const projected = projectRendererEvent({
      type: "error", code: "UPSTREAM_5XX", message: "上游错误",
      stack: "Error: at /usr/local/secret.js", cause: { url: "http://10.0.0.1" },
    }, createProjectionState());
    expect(projected).toEqual([{ type: "error", code: "UPSTREAM_5XX", message: "上游错误" }]);
    expect(JSON.stringify(projected)).not.toContain("secret.js");
  });

  it("生命周期与文本/思考事件安全字段转发", () => {
    const state = createProjectionState();
    expect(projectRendererEvent({
      type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "正文",
    }, state)).toEqual([{ type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "正文" }]);
    expect(projectRendererEvent({
      type: "REPLY_END", reply_id: "r1", finished_reason: "completed",
    }, state)).toEqual([{ type: "REPLY_END", reply_id: "r1", finished_reason: "completed" }]);
  });
});

// ---------------------------------------------------------------------------
// 五轮反馈：REQUIRE_EXTERNAL_EXECUTION 的 AskUser 安全载荷（显式白名单）
// ---------------------------------------------------------------------------

const ASK_RAW_INPUT = JSON.stringify({
  questions: [
    {
      question: "选哪个方案？", header: "方案", context: "对比两案",
      options: [
        { label: "A", description: "方案A", preview: "…原型…" },
        { label: "B", description: "方案B" },
      ],
      multi_select: false,
    },
    {
      question: "何时上线？", header: "时间", context: null,
      options: [{ label: "本周", description: "本周内" }, { label: "下周", description: "下周内" }],
      multi_select: true,
    },
  ],
});

describe("AskUser 问答载荷白名单（五轮反馈）", () => {
  it("AskUser tool_call 投影 asks 载荷：question/header/context/options{label,description}/multi_select；preview 与原始报文不进 renderer", () => {
    const projected = projectRendererEvent({
      type: "REQUIRE_EXTERNAL_EXECUTION", reply_id: "r1",
      tool_calls: [{ type: "tool_call", id: "t9", name: "AskUser", input: ASK_RAW_INPUT }],
    }, createProjectionState());
    expect(projected).toHaveLength(1);
    const event = projected[0] as Record<string, unknown>;
    expect(event.type).toBe("CUSTOM:chat_awaiting_external");
    expect(event.reply_id).toBe("r1");
    const asks = event.asks as Array<Record<string, unknown>>;
    expect(asks).toEqual([{
      tool_call_id: "t9",
      questions: [
        {
          question: "选哪个方案？", header: "方案", context: "对比两案",
          options: [{ label: "A", description: "方案A" }, { label: "B", description: "方案B" }],
          multi_select: false,
        },
        {
          question: "何时上线？", header: "时间", context: null,
          options: [{ label: "本周", description: "本周内" }, { label: "下周", description: "下周内" }],
          multi_select: true,
        },
      ],
    }]);
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain("preview");
    expect(serialized).not.toContain(ASK_RAW_INPUT);
  });

  it("非 AskUser 的 external 维持仅 reply_id；混合 tool_calls 只为 AskUser 出载荷", () => {
    const onlyBash = projectRendererEvent({
      type: "REQUIRE_EXTERNAL_EXECUTION", reply_id: "r1",
      tool_calls: [{ type: "tool_call", id: "t1", name: "client__browser", input: '{"url":"https://x"}' }],
    }, createProjectionState());
    expect(onlyBash).toEqual([
      { type: "CUSTOM:chat_awaiting_external", name: "chat_awaiting_external", reply_id: "r1" },
    ]);

    const mixed = projectRendererEvent({
      type: "REQUIRE_EXTERNAL_EXECUTION", reply_id: "r2",
      tool_calls: [
        { type: "tool_call", id: "t1", name: "client__browser", input: '{"url":"https://x"}' },
        { type: "tool_call", id: "t9", name: "AskUser", input: ASK_RAW_INPUT },
      ],
    }, createProjectionState());
    const event = mixed[0] as Record<string, unknown>;
    expect((event.asks as unknown[]).length).toBe(1);
    expect(JSON.stringify(mixed)).not.toContain("https://x");
  });
});

describe("供应商错误透传投影（§8.16.2）", () => {
  it("只投影白名单字段，凭据与任意附加键不外发", () => {
    const state = createProjectionState();
    const projected = projectRendererEvent({
      type: "CUSTOM:model_provider_error",
      name: "model_provider_error",
      reply_id: "r1",
      value: {
        reply_id: "r1", error_type: "invalid_request", provider_code: "2056",
        detail: "Token Plan 用量上限", suggestion: "check_request",
        api_key: "sk-must-not-leak",
      },
    }, state);
    expect(projected).toEqual([{
      type: "CUSTOM:model_provider_error",
      name: "model_provider_error",
      reply_id: "r1",
      value: {
        error_type: "invalid_request", provider_code: "2056",
        detail: "Token Plan 用量上限", suggestion: "check_request",
      },
    }]);
    expect(JSON.stringify(projected)).not.toContain("sk-must-not-leak");
  });

  it("未知错误类型丢弃，不外发原始载荷", () => {
    const state = createProjectionState();
    const projected = projectRendererEvent({
      type: "CUSTOM:model_provider_error", name: "model_provider_error", reply_id: "r1",
      value: { error_type: "made_up", detail: "x" },
    }, state);
    expect(projected).toEqual([]);
  });
});

describe("执行清单事件投影（US-CLI-101）", () => {
  const stateEvent = (tasks: unknown) => ({
    type: "CUSTOM:state_updated",
    name: "state_updated",
    value: {
      tasks_context: { tasks },
      permission_context: { mode: "accept_edits", allow_rules: { Bash: [] } },
    },
  });

  it("state_updated 只投影清单字段，权限上下文与 description/metadata 不进 renderer", () => {
    const events = projectRendererEvent({
      ...stateEvent([{
        id: "t1", subject: "整理附件", state: "in_progress",
        blocks: ["t2"], blocked_by: ["t0"], description: "正文",
        metadata: { path: "/secret" }, owner: "agent-1", created_at: "2026-12-12T00:00:00Z",
      }]),
    } as StreamEvent, createProjectionState());
    expect(events).toEqual([{
      type: "CUSTOM:chat_checklist_updated",
      name: "chat_checklist_updated",
      tasks: [{ id: "t1", subject: "整理附件", state: "in_progress", blocks: ["t2"], blocked_by: ["t0"] }],
    }]);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("permission_context");
    expect(serialized).not.toContain("accept_edits");
    expect(serialized).not.toContain("/secret");
    expect(serialized).not.toContain("description");
  });

  it("缺 tasks_context、tasks 非数组或载荷缺形时不产出事件（不清空已有清单）", () => {
    expect(projectRendererEvent({
      type: "CUSTOM:state_updated", value: { permission_context: {} },
    }, createProjectionState())).toEqual([]);
    expect(projectRendererEvent({
      type: "CUSTOM:state_updated", value: { tasks_context: { tasks: "not-array" } },
    }, createProjectionState())).toEqual([]);
    expect(projectRendererEvent({
      type: "CUSTOM:state_updated", value: {},
    }, createProjectionState())).toEqual([]);
    expect(projectRendererEvent({
      type: "CUSTOM:state_updated",
    }, createProjectionState())).toEqual([]);
  });

  it("合法空数组产出 tasks:[]（用于清空），非法项丢弃且不做字符串强转", () => {
    expect(projectRendererEvent(stateEvent([]), createProjectionState())).toEqual([{
      type: "CUSTOM:chat_checklist_updated",
      name: "chat_checklist_updated",
      tasks: [],
    }]);
    const events = projectRendererEvent(stateEvent([
      { id: "", subject: "", state: "" },
      { id: "t1", subject: "整理", state: "pending", blocks: "bad", blocked_by: ["x", 2, { y: 1 }] },
      { id: { secret: "x" }, subject: "对象", state: "pending" },
      { id: "t2", subject: 123, state: "pending" },
      { id: "t3", subject: "状态对象", state: { bad: true } },
    ]), createProjectionState());
    expect(events).toEqual([{
      type: "CUSTOM:chat_checklist_updated",
      name: "chat_checklist_updated",
      tasks: [{ id: "t1", subject: "整理", state: "pending", blocks: [], blocked_by: ["x"] }],
    }]);
  });

  it("裸 CUSTOM 帧同样走安全投影，不透传原始帧或 value；未注册的 chat_checklist_updated 仍丢弃", () => {
    const events = projectRendererEvent({
      type: "CUSTOM", name: "state_updated",
      value: {
        tasks_context: {
          tasks: [{ id: "t1", subject: "整理附件", state: "pending", blocks: [], blocked_by: [] }],
        },
        permission_context: { mode: "accept_edits" },
        secret: "drop",
      },
    }, createProjectionState());
    expect(events).toEqual([{
      type: "CUSTOM:chat_checklist_updated",
      name: "chat_checklist_updated",
      tasks: [{ id: "t1", subject: "整理附件", state: "pending", blocks: [], blocked_by: [] }],
    }]);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("drop");
    expect(serialized).not.toContain("permission_context");
    expect(projectRendererEvent({
      type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated",
      value: { secret: "raw" }, tasks: [{ id: "x" }],
    }, createProjectionState())).toEqual([]);
  });
});

describe("团队变更与子 Agent 事件投影（US-CLI-100）", () => {
  it("team_updated 放行为无载荷通知（归一与裸 CUSTOM 帧同口径）", () => {
    expect(projectRendererEvent({
      type: "CUSTOM:team_updated", value: { secret: "drop" },
    } as StreamEvent, createProjectionState())).toEqual([
      { type: "CUSTOM:chat_team_updated", name: "chat_team_updated" },
    ]);
    expect(projectRendererEvent({
      type: "CUSTOM", name: "team_updated", value: { secret: "drop" },
    } as StreamEvent, createProjectionState())).toEqual([
      { type: "CUSTOM:chat_team_updated", name: "chat_team_updated" },
    ]);
  });

  it("子 Agent 权限请求按主会话同款白名单投影并标注来源，原始工具输入不外发", () => {
    const rawInput = '{"file_path":"/workspace/子代理机密.docx"}';
    const events = projectRendererEvent({
      type: "CUSTOM:subagent_require_user_confirm",
      value: {
        worker_session_id: "s-worker",
        worker_agent_id: "a-worker",
        worker_agent_name: "检索员",
        reply_id: "r-worker",
        event_type: "require_user_confirm",
        created_at: "2026-12-18T00:00:00Z",
        event: {
          reply_id: "r-worker",
          tool_calls: [{ id: "c1", name: "Write", input: rawInput, state: "asking" }],
        },
      },
    } as StreamEvent, createProjectionState());
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "CUSTOM:chat_permission_request",
      name: "chat_permission_request",
      reply_id: "r-worker",
      tool_call_id: "c1",
      permission_request_id: sha256(`r-workerc1${sha256(rawInput)}`),
      title: "写入文件",
      state: "pending",
      request_digest: sha256(rawInput),
      subagent: { session_id: "s-worker", agent_id: "a-worker", agent_name: "检索员" },
    });
    expect(String(events[0].summary)).toContain("已脱敏");
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("子代理机密");
    expect(serialized).not.toContain("worker_session_id");
    expect(serialized).not.toContain("event_type");
  });

  it("子 Agent 问答请求投影为 asks 并标注来源", () => {
    const events = projectRendererEvent({
      type: "CUSTOM:subagent_require_user_confirm",
      value: {
        worker_session_id: "s-worker", worker_agent_id: "a-worker", worker_agent_name: "检索员",
        reply_id: "r-worker", event_type: "require_external_execution",
        event: {
          reply_id: "r-worker",
          tool_calls: [{
            id: "c2", name: "AskUser",
            input: JSON.stringify({
              questions: [{
                question: "范围？", header: "范围",
                options: [{ label: "全部", description: "" }], multi_select: false,
              }],
            }),
          }],
        },
      },
    } as StreamEvent, createProjectionState());
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "CUSTOM:chat_awaiting_external",
      name: "chat_awaiting_external",
      reply_id: "r-worker",
      asks: [{
        tool_call_id: "c2",
        questions: [{ question: "范围？", header: "范围" }],
      }],
      subagent: { session_id: "s-worker", agent_id: "a-worker", agent_name: "检索员" },
    });
  });

  it("子 Agent 人机回环结果事件清除对应卡片", () => {
    expect(projectRendererEvent({
      type: "CUSTOM:subagent_user_confirm_result",
      value: { worker_session_id: "s-worker", reply_id: "r-worker", secret: "drop" },
    } as StreamEvent, createProjectionState())).toEqual([
      {
        type: "CUSTOM:chat_subagent_hitl_cleared",
        name: "chat_subagent_hitl_cleared",
        worker_session_id: "s-worker",
        reply_id: "r-worker",
      },
    ]);
  });

  it("缺来源会话或 reply_id 的子 Agent 事件丢弃，不产出无来源卡片", () => {
    expect(projectRendererEvent({
      type: "CUSTOM:subagent_require_user_confirm",
      value: { reply_id: "r-worker", event_type: "require_user_confirm", event: { tool_calls: [] } },
    } as StreamEvent, createProjectionState())).toEqual([]);
    expect(projectRendererEvent({
      type: "CUSTOM:subagent_require_user_confirm",
      value: {
        worker_session_id: "s-worker", worker_agent_id: "a-worker", worker_agent_name: "检索员",
        event_type: "require_user_confirm",
        event: { reply_id: "", tool_calls: [{ id: "c1", name: "Write", input: "{}" }] },
      },
    } as StreamEvent, createProjectionState())).toEqual([]);
    expect(projectRendererEvent({
      type: "CUSTOM:subagent_user_confirm_result",
      value: { worker_session_id: "s-worker" },
    } as StreamEvent, createProjectionState())).toEqual([]);
  });

  it("团队工具补中文标题", () => {
    expect(toolTitle("AgentCreate")).toBe("子 Agent");
    expect(toolTitle("AgentInvite")).toBe("邀请成员");
    expect(toolTitle("TeamCreate")).toBe("组建团队");
    expect(toolTitle("TeamSay")).toBe("团队消息");
    expect(toolTitle("TeamDelete")).toBe("解散团队");
  });

  it("WebFetch 行摘要展示 URL 目标", () => {
    expect(toolTitle("WebFetch")).toBe("抓取网页");
    expect(
      summarizeToolInput("WebFetch", JSON.stringify({ url: "https://example.com/a" })),
    ).toBe("抓取网页 · https://example.com/a");
  });

  it("AgentCreate 结束投影携带结构化子 Agent 信息：任务原文进专用字段、默认角色归一 GeneralPurpose", () => {
    const state = createProjectionState();
    const task = "请检索全部会议纪要与通知原文，并给出出处与结论。";
    const input = JSON.stringify({
      name: "检索员", description: "负责检索", subagent_type: "Explore", prompt: task,
    });
    projectRendererEvent({
      type: "TOOL_CALL_START", reply_id: "r1", tool_call_id: "t1", tool_call_name: "AgentCreate",
    }, state);
    projectRendererEvent({
      type: "TOOL_CALL_DELTA", reply_id: "r1", tool_call_id: "t1", delta: input,
    }, state);
    const [projected] = projectRendererEvent({ type: "TOOL_CALL_END", reply_id: "r1", tool_call_id: "t1" }, state);
    expect(projected).toMatchObject({
      type: "CUSTOM:chat_tool_summary",
      title: "子 Agent",
      summary: "子 Agent · 检索员 · Explore",
      subagent: { name: "检索员", role: "Explore", task },
    });
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain("负责检索");
    expect(serialized).not.toContain('"input"');

    const defaults = createProjectionState();
    const defaultInput = JSON.stringify({ name: "汇总员", prompt: "汇总并汇报。" });
    projectRendererEvent({
      type: "TOOL_CALL_START", reply_id: "r1", tool_call_id: "t2", tool_call_name: "AgentCreate",
    }, defaults);
    projectRendererEvent({
      type: "TOOL_CALL_DELTA", reply_id: "r1", tool_call_id: "t2", delta: defaultInput,
    }, defaults);
    const [withDefault] = projectRendererEvent({ type: "TOOL_CALL_END", reply_id: "r1", tool_call_id: "t2" }, defaults);
    expect(withDefault?.subagent).toEqual({ name: "汇总员", role: "GeneralPurpose", task: "汇总并汇报。" });
  });

  it("AgentCreate 行摘要只给成员名与角色，不裸露任务 prompt 全文", () => {
    const prompt = "你要完成一个真实用户的日报请求，逐条核对附件并输出结论。".repeat(4);
    const summary = summarizeToolInput("AgentCreate", JSON.stringify({
      name: "检索员", description: "负责检索", subagent_type: "Explore", prompt,
    }));
    expect(summary).toBe("子 Agent · 检索员 · Explore");
    expect(summary).not.toContain("日报");
    expect(summary).not.toContain(prompt);
    expect(summarizeToolInput("AgentCreate", JSON.stringify({
      name: "汇总员", prompt,
    }))).toBe("子 Agent · 汇总员");
    expect(summarizeToolInput("AgentCreate", JSON.stringify({ prompt }))).toBe("子 Agent");
  });

  it("TeamCreate 行摘要取团队名；缺团队名时摘要即标题本身，不回落参数计数", () => {
    expect(summarizeToolInput("TeamCreate", JSON.stringify({
      name: "文档整理组", description: "负责整理",
    }))).toBe("组建团队 · 文档整理组");
    const longName = "团队".repeat(60);
    const truncated = summarizeToolInput("TeamCreate", JSON.stringify({ name: longName }));
    expect(truncated.startsWith("组建团队 · ")).toBe(true);
    expect(truncated.length).toBeLessThanOrEqual("组建团队 · ".length + 81);
    expect(truncated).toContain("…");
    expect(summarizeToolInput("TeamCreate", JSON.stringify({ description: "负责整理" })))
      .toBe("组建团队");
    expect(summarizeToolInput("TeamCreate", JSON.stringify({}))).toBe("组建团队");
    expect(summarizeToolInput("TeamCreate", "")).toBe("组建团队");
    // 其他工具的通用回退保持不变
    expect(summarizeToolInput("TeamSay", JSON.stringify({ message: "收到" })))
      .toBe("团队消息（参数 1 项）");
  });
});

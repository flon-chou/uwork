import type { CreateOrderInput, OrderView, PublicPlanView } from "../src/renderer/src/api";
import { authStore } from "../src/renderer/src/authStore";
import { normalizeStreamEvent } from "../src/shared/chat-events";
import type { StreamEnvelope, StreamEvent } from "../src/shared/chat-events";
import type { ChecklistItem } from "../src/shared/chat-checklist";
import type { SessionNotice, SessionStatusEvent, SessionStatusItem } from "../src/shared/session-status";
import type { SubscriptionView } from "../src/renderer/src/subscription";

// 视觉走查桩桥：种子数据驱动真实页面渲染（dev 专用，不进产品构建）
// chat 域为 T10~T12 新桥形状（真源＝src/preload/index.ts chat 域＋src/main/chat-snapshot.ts
// SafeSnapshot/SafeBlock＋src/shared/chat-events.ts StreamEnvelope）。

const ok = (body: unknown) => Promise.resolve({ status: 200, body });

/** chat 域 IPC 结果形（对齐 main 的 {status, body, code?, detail?}）。 */
type StubResult = { status: number; body: Record<string, unknown>; code?: string; detail?: string };

// —— 安全事件订阅：listener 收 StreamEnvelope（§6.3），返回退订函数 ——
type StreamListener = (envelope: StreamEnvelope) => void;
const chatListeners = new Set<StreamListener>();

// —— 安全块/消息形状（renderer 消费面＝chat-snapshot.ts SafeBlock/SafeMessage，ADR-022 自持）——
interface StubBlock {
  type: "text" | "thinking" | "tool" | "permission" | "ask";
  id: string;
  [key: string]: unknown;
}
interface StubMessage {
  message_id: string;
  role: string;
  blocks: StubBlock[];
  client_message_id?: string;
  lifecycle?: string;
  created_at?: string;
}
interface StubSession {
  id: string;
  agentId: string;
  name: string;
  modelId: string;
  status: "idle" | "running" | "awaiting_confirmation";
  messages: StubMessage[];
  /** 当前挂载代际（open 分配；close 置空＝代际门丢弃后续事件）。 */
  streamId: string | null;
  /** 当前代际 seq（自 1 单调递增；每次 open 重置）。 */
  seq: number;
  /** 会话权限档（2026-12-01 整改轮：快照回显与切换走查）。 */
  permissionMode: "default" | "accept_edits" | "bypass";
  /** 会话级执行清单（官方 state_updated 安全投影，快照同源；空数组不显示胶囊）。 */
  checklist: ChecklistItem[];
}

const textBlock = (id: string, markdown: string): StubBlock => ({ type: "text", id, markdown, stream_state: "done" });
const thinkingBlock = (id: string, text: string): StubBlock => ({ type: "thinking", id, text, stream_state: "done" });
const toolBlock = (
  id: string, title: string, summary: string, resultSummary?: string,
  extra?: { state?: string; result_text?: string; subagent?: unknown; team_action?: string },
): StubBlock => ({
  type: "tool", id, tool_call_id: id, title, summary,
  state: extra?.state ?? "success",
  ...(resultSummary !== undefined ? { result_summary: resultSummary } : {}),
  ...(extra?.result_text !== undefined ? { result_text: extra.result_text } : {}),
  ...(extra?.subagent !== undefined ? { subagent: extra.subagent } : {}),
  ...(extra?.team_action !== undefined ? { team_action: extra.team_action } : {}),
});
const agentCreateBlock = (id: string, name: string, role: string, task: string): StubBlock =>
  toolBlock(id, "子 Agent", `子 Agent · ${name} · ${role}`, "工具执行成功", {
    subagent: { name, role, task },
  });
const permissionBlock = (id: string, title: string, summary: string): StubBlock => ({
  type: "permission", id, tool_call_id: id, permission_request_id: `perm-${id}`,
  title, summary, risk: "medium", scope: "workspace", request_digest: `digest-${id}`,
  state: "pending",
});
const askBlock = (
  id: string, state: string,
  questions: Array<Record<string, unknown>>,
  answers?: Array<Record<string, unknown>>,
): StubBlock => ({
  type: "ask", id, tool_call_id: id, state, questions,
  ...(answers !== undefined ? { answers } : {}),
});
// 种子消息时间：操作行时间戳走查用（固定值便于截图核对）
const SEED_TIME = "2026-12-01T17:51:00";
const userMessage = (id: string, text: string): StubMessage => ({
  message_id: id, role: "user", created_at: SEED_TIME, blocks: [textBlock(`blk-${id}`, text)],
});
const assistantMessage = (id: string, blocks: StubBlock[], lifecycle = "completed"): StubMessage => ({
  message_id: id, role: "assistant", created_at: SEED_TIME, blocks, lifecycle,
});

/** 长文本滚动种子（验证阅读区滚动跟随与上翻不被拽回）。 */
const LONG_TEXT = "长文本用于验证阅读区滚动跟随与上翻不被拽回。".repeat(6);

// —— 种子会话注册表（公文整理 / 长文本 / 通知改写 / 等待工具确认）——
const sessions = new Map<string, StubSession>();

function seedSession(
  id: string, name: string, status: StubSession["status"], messages: StubMessage[],
): StubSession {
  const session: StubSession = {
    id, agentId: "agent-preview", name, modelId: "model-a", status,
    messages, streamId: null, seq: 0, permissionMode: "accept_edits", checklist: [],
  };
  sessions.set(id, session);
  return session;
}

// 公文整理会话：thinking＋工具＋markdown（粗体/标题/列表/引用＋python 代码块＋原始 HTML 转义目检）
seedSession("sess-gw", "省厅季度工作会议材料整理与待办跟踪", "idle", [
  userMessage("m1", "请整理这份会议纪要，并列出待办事项与责任处室。"),
  assistantMessage("m2", [
    thinkingBlock("th1", "先识别文种、责任主体与时间要求，再按公文口径改写。"),
    textBlock("b0", "先读取会议纪要原文，再按公文口径列要点。"),
    toolBlock("t1", "读取文件", "读取文件 · /公文/会议纪要.md", "工具执行成功", {
      result_text: "会议纪要（节选）\n\n- 综合处：本周五前完成政策口径核对。\n- 文档处：同步更新附件材料。\n- 办公室：下周完成归档入库。\n（示例输出，仅用于界面走查）",
    }),
    toolBlock("t2", "搜索内容", "搜索内容 · 历史档案目录", "工具执行失败", {
      state: "error",
      result_text: "目录不存在：/公文/历史档案\n请检查工作空间绑定后重试。（示例输出）",
    }),
    textBlock("b1", [
      "## 会议纪要整理结果",
      "",
      "1. **政策口径核对**：综合处本周五前完成。",
      "2. **材料修订**：文档处同步更新附件。",
      "3. **归档入库**：办公室下周完成归档。",
      "",
      "> 本回复仅用于界面走查，不代表真实模型输出。",
      "",
      "### 附：待办统计示例",
      "",
      "```python",
      "def count_todos(minutes: str) -> int:",
      '    """统计纪要中的待办条目数（走查样例）。"""',
      '    return sum(1 for line in minutes.splitlines() if line.startswith("- [ ]"))',
      "```",
      "",
      "### 转义目检",
      "",
      "下一段为原始 HTML 文本，应按纯文本显示而非渲染为图片：",
      "",
      '<img src=x onerror=alert(1)>',
    ].join("\n")),
  ]),
]);

// 长文本滚动会话：10 组问答长文本
const longMessages: StubMessage[] = Array.from({ length: 10 }, (_, index) => [
  userMessage(`u-${index}`, `请补充第 ${index + 1} 条材料的整理口径。`),
  assistantMessage(`a-${index}`, [textBlock(`blk-a-${index}`, [
    `### 材料 ${index + 1}`,
    "",
    "已按政务文档结构整理为“基本情况—主要问题—下一步安排”三段式。",
    "",
    "- 责任主体：综合处",
    "- 完成时限：本周五前",
    "- 需补充附件：原始记录与修订稿",
    "",
    LONG_TEXT,
  ].join("\n"))]),
]).flat();
seedSession("sess-long", "材料口径批量补充（长文本滚动）", "idle", longMessages.slice(-6));
/** sess-long 更早历史池（旧→新）：快照只给最近一屏，更早消息经 history 分页补齐（UI 修正轮 U-1 走查）。 */
const sessLongHistoryPool = longMessages.slice(0, -6);

// 通知口径改写会话
seedSession("sess-notice", "通知口径改写", "idle", [
  userMessage("n1", "把这段通知改写为正式公文口径：各位同事，周五前把材料交上来。"),
  assistantMessage("n2", [textBlock("blk-n2", [
    "## 改写结果",
    "",
    "**各处室、各直属单位：**",
    "",
    "请于本周五（17:00）前将相关材料报送文档处，逾期未报视为无补充意见。",
    "",
    "> 落款口径按《党政机关公文格式》执行。",
  ].join("\n"))]),
]);

// 等待工具确认会话：permission pending 块（PermissionCard＋resume 走查）
seedSession("sess-perm", "等待工具确认", "awaiting_confirmation", [
  userMessage("p1", "把整理结果写入 /公文/会议纪要_整理稿.md。"),
  assistantMessage("p2", [
    toolBlock("t-write", "写入文件", "写入 /公文/会议纪要_整理稿.md"),
    permissionBlock("t-write-perm", "写入工作空间文件", "目标路径 /公文/会议纪要_整理稿.md（覆盖写）"),
  ], "awaiting_permission"),
]);

// 执行清单会话（阶段 B 走查）：混合状态与真实阻塞关系、规划工具行应从过程区隐藏
const checklistMixed: ChecklistItem[] = [
  { id: "c1", subject: "通读会议纪要并标注责任处室", state: "completed", blocks: ["c2"], blocked_by: [] },
  { id: "c2", subject: "按公文口径整理待办事项（汇总各责任处室完成时限）", state: "in_progress", blocks: ["c3"], blocked_by: ["c1"] },
  { id: "c3", subject: "核对引用出处与附件一致性", state: "pending", blocks: ["c4"], blocked_by: ["c2"] },
  { id: "c4", subject: "生成最终整理稿并归档", state: "pending", blocks: [], blocked_by: ["c3"] },
];
const checklistMixedSession = seedSession("sess-check-mixed", "执行清单：混合状态与阻塞", "idle", [
  userMessage("cm1", "请按执行清单整理会议纪要。"),
  assistantMessage("cm2", [
    thinkingBlock("cm-th", "先拆解任务清单，再逐项推进。"),
    toolBlock("cm-task1", "TaskCreate", "TaskCreate · 参数 3 项", "工具执行成功"),
    toolBlock("cm-read", "读取文件", "读取文件 · /公文/会议纪要.md", "工具执行成功"),
    toolBlock("cm-task2", "TaskUpdate", "TaskUpdate · 参数 2 项", "工具执行成功"),
    textBlock("cm-tx", "清单已建立，正在整理待办事项。"),
  ]),
]);
checklistMixedSession.checklist = checklistMixed;

// 全部完成：无当前项
const checklistDoneSession = seedSession("sess-check-done", "执行清单：全部完成", "idle", [
  userMessage("cd1", "清单进度如何？"),
  assistantMessage("cd2", [textBlock("cd-tx", "全部清单项已完成。")]),
]);
checklistDoneSession.checklist = [
  { id: "d1", subject: "通读会议纪要", state: "completed", blocks: ["d2"], blocked_by: [] },
  { id: "d2", subject: "整理待办清单", state: "completed", blocks: ["d3"], blocked_by: ["d1"] },
  { id: "d3", subject: "生成最终整理稿", state: "completed", blocks: [], blocked_by: ["d2"] },
];

// 长清单与长标题：展开限高 320px 内滚、长标题换行可达
const checklistLong: ChecklistItem[] = Array.from({ length: 12 }, (_, index) => ({
  id: `l${index + 1}`,
  subject: index === 1
    ? "逐项核对全部未结项报告、分支合并状态、暂存文件与审计证据，确认保留范围与清理顺序".repeat(2)
    : `第 ${index + 1} 项：整理第 ${index + 1} 批材料并核对附件清单`,
  state: index < 3 ? "completed" : index === 3 ? "in_progress" : "pending",
  blocks: index < 11 ? [`l${index + 2}`] : [],
  blocked_by: index > 0 ? [`l${index}`] : [],
}));
const checklistLongSession = seedSession("sess-check-long", "执行清单：长清单与长标题", "idle", [
  userMessage("cl1", "请查看这份较长的执行清单。"),
  assistantMessage("cl2", [textBlock("cl-tx", "长清单用于验证展开限高内滚与长标题换行可达。")]),
]);
checklistLongSession.checklist = checklistLong;

// 统一折叠链会话（四轮反馈走查）：复刻真实多轮块序——思考/中间回复/工具（含权限回执）交织，
// 尾部文本游程＝最终回复平铺；终态链块折叠、展开按时序可见
seedSession("sess-chain", "广州未来7天天气预报", "idle", [
  userMessage("c1", "你好啊，查下广州未来7天的天气"),
  assistantMessage("c2", [
    thinkingBlock("c-th1", "The user asks about Guangzhou weather for the next 7 days."),
    textBlock("c-tx1", "我来查一下。先看看网络是否可用："),
    toolBlock("c-tc1", "执行命令", "执行命令 · curl -s https://api.open-meteo.com/v1/forecast", "工具执行成功"),
    toolBlock("c-tc2", "执行命令", "执行命令 · curl -s https://wttr.in/Guangzhou", "工具执行成功"),
    { ...permissionBlock("c-pm1", "执行命令", "执行命令（含目标参数 1 项，已脱敏）"), state: "allowed" },
    thinkingBlock("c-th2", "Both sources worked. Let me get the wttr.in daily data for cross-check."),
    textBlock("c-tx2", "两个数据源都拿到了。交叉核对一下 wttr.in 的逐日数据："),
    toolBlock("c-tc3", "执行命令", "执行命令 · cd /tmp && curl -s wttr.in", "工具执行失败", { state: "error" }),
    toolBlock("c-tc4", "执行命令", "执行命令 · curl -s --max-time 15 https://api.open-meteo.com", "工具执行成功"),
    textBlock("c-tx3", "数据齐了，三个数据源（Open-Meteo、wttr.in、中国天气网）交叉验证一致。"),
    textBlock("c-tx4", [
      "## 广州未来7天天气（12月1日-12月7日）",
      "",
      "**当前实况**（12/1 19:15 北京时间）：22.3°C，体感 24.6°C，湿度 75%。",
      "",
      "| 日期 | 天气 | 气温 | 降水概率 |",
      "|---|---|---|---|",
      "| 12/1 今天 | 多云 | 18～26°C | 6% |",
      "| 12/2 周三 | 多云 | 17～26°C | 0% |",
      "| 12/3 周四 | 多云 | 19～28°C | 0% |",
      "",
      "**几点提示**：周末转雨，记得带伞。",
    ].join("\n")),
  ]),
]);

// 问答回执会话（阶段 A 走查）：已答多问回执卡片（推荐原标签、自填另起、空答/缺答案、长文本限高内滚）
const longAskQuestion = "这是一个用于验证长问题完整可读与卡片限高滚动的问题：请逐项核对所有未结项报告、分支合并状态、暂存文件与审计证据，确认保留范围与清理顺序。".repeat(3);
const longAskAnswer = "已核对全部材料口径与附件清单，确认保留未结项报告并记录清理顺序。".repeat(4);
seedSession("sess-ask", "问答回执卡片（阶段 A 走查）", "idle", [
  userMessage("q1", "请确认日报 Skill 的素材来源与交付方式。"),
  assistantMessage("q2", [
    textBlock("q2-text", "确认到一个风险：两份调研报告只存在于 tmp，而对应的任务都还没结项；其余过程证据已结项，删除不丢提交。下面两个确认项用于走查问答回执卡片的阅读列宽度与排版，卡片应在单张描边卡片内按问题与答案相邻排布。"),
    askBlock("q2-ask", "answered", [
      { question: "tmp 怎么清？", header: "tmp 清理", context: null, options: [{ label: "只保留两份未结项报告（推荐）", description: "" }], multi_select: false },
      { question: "分支删除确认？", header: "分支删除", context: null, options: [{ label: "删除两个已合入分支（推荐）", description: "" }], multi_select: false },
    ], [
      { question: "tmp 怎么清？", selected: ["只保留两份未结项报告（推荐）"], other: null },
      { question: "分支删除确认？", selected: ["删除两个已合入分支（推荐）"], other: null },
    ]),
    textBlock("q2-tail", "已确认，开始清理。"),
  ]),
]);
seedSession("sess-ask-long", "问答回执长文本（阶段 A 走查）", "idle", [
  userMessage("ql1", "请确认长问题与多选、自填、空答和缺答案的呈现。"),
  assistantMessage("ql2", [
    askBlock("ql2-ask", "answered", [
      { question: longAskQuestion, header: "长问题", context: null, options: [], multi_select: true },
      { question: "范围？", header: "范围", context: null, options: [], multi_select: true },
      { question: "偏好？", header: "偏好", context: null, options: [], multi_select: false },
      { question: "缺少答案？", header: "缺少", context: null, options: [], multi_select: false },
    ], [
      { question: longAskQuestion, selected: [longAskAnswer], other: null },
      { question: "范围？", selected: ["A（推荐）", "B"], other: "补充说明" },
      { question: "偏好？", selected: [], other: null },
    ]),
    textBlock("ql2-tail", "完毕。"),
  ]),
]);

// 子 Agent 团队会话（阶段 C6 走查）：两个 AgentCreate（Explore 与 GeneralPurpose）、
// 成员历史种子与实时事件、一张子 Agent 权限卡；第三成员无 AgentCreate 且流不可用（不可用态走查）。
const TEAM_TASK_SCOUT = [
  "请检索全部会议纪要与通知原文，逐条核对责任处室与完成时限，并给出可追溯的出处与结论。",
  "输出要求：按发文日期排序；同一事项在多份材料中出现时合并为一条，并列出全部出处（文件名＋段落关键词）。",
  "对存在冲突的口径单独列出，说明冲突双方、原文措辞与建议取舍依据，不要自行裁定。",
  "只读调研：不改写任何文件、不执行有副作用的命令；检索完成后用 TeamSay 向 Leader 汇报结论、证据位置与未决事项。",
  "补充说明：若某份材料缺少完成时限或责任处室，保留原文并标记为「待确认」，不要推测填写；检索范围以当前工作区文件为准。",
  "交付格式：先给 2–3 条核心结论，再按处室归类待办，最后单列冲突口径与需人工确认的问题清单。",
].join("\n");
const TEAM_TASK_WRITER = "汇总检索结论并提交最终报告：先列出核心结论与证据位置，再按处室归类待办，最后单列未决事项与需人工确认的问题。";
const teamSession = seedSession("sess-team", "团队协作：检索员与汇总员（子 Agent）", "running", [
  userMessage("tm-u1", "请建团队检索会议纪要并汇总成报告。"),
  assistantMessage("tm-a1", [
    toolBlock("tm-team", "组建团队", "组建团队（参数 2 项）", "工具执行成功", { team_action: "create" }),
    agentCreateBlock("tm-scout", "检索员", "Explore", TEAM_TASK_SCOUT),
    agentCreateBlock("tm-writer", "汇总员", "GeneralPurpose", TEAM_TASK_WRITER),
    textBlock("tm-a1-text", "已委派两位子 Agent 并行处理：检索员只读调研，汇总员整理最终报告。"),
  ], "running"),
]);
teamSession.checklist = [
  { id: "tc1", subject: "检索会议纪要与通知原文", state: "in_progress", blocks: ["tc2"], blocked_by: [] },
  { id: "tc2", subject: "汇总检索结论并提交报告", state: "pending", blocks: [], blocked_by: ["tc1"] },
];
const previewTeams = new Map<string, {
  id: string;
  leader: { agent_id: string; session_id: string; name: string };
  members: Array<{
    agent_id: string; session_id: string; name: string; status: string;
    role: "created" | "invited" | "";
  }>;
}>();
previewTeams.set("sess-team", {
  id: "team-preview",
  leader: { agent_id: "agent-preview", session_id: "sess-team", name: "工作台" },
  members: [
    { agent_id: "a-scout", session_id: "s-scout", name: "检索员", status: "running", role: "created" },
    { agent_id: "a-writer", session_id: "s-writer", name: "汇总员", status: "awaiting_permission", role: "created" },
    { agent_id: "a-lost", session_id: "s-lost", name: "资料员", status: "idle", role: "invited" },
  ],
});

// —— 代际信封推送：seq 单调递增、stream_id 每次流固定、event_id 唯一 ——
let streamCounter = 0;

// —— 附属订阅事件（阶段 C6 走查）：成员历史种子＋实时事件；按 leader_session_id 投递 ——
interface PreviewSubagentEnvelope {
  leader_session_id: string;
  session_id: string;
  event: StreamEvent;
}
type SubagentListener = (payload: PreviewSubagentEnvelope) => void;
const subagentListeners = new Set<SubagentListener>();
function emitSubagent(leaderSessionId: string, memberSessionId: string, event: StreamEvent): void {
  const payload: PreviewSubagentEnvelope = {
    leader_session_id: leaderSessionId, session_id: memberSessionId, event,
  };
  subagentListeners.forEach((listener) => listener(payload));
}
let subagentPreviewTimers: number[] = [];
let previewPermissionAllowed = false;

/** 团队会话挂载后回放：成员历史种子、实时增量、不可用成员与一张子 Agent 权限卡。 */
function scheduleTeamPreview(session: StubSession): void {
  subagentPreviewTimers.forEach((timer) => window.clearTimeout(timer));
  subagentPreviewTimers = [];
  const at = (delay: number, run: () => void): void => {
    subagentPreviewTimers.push(window.setTimeout(run, delay));
  };
  at(180, () => {
    emitSubagent("sess-team", "s-scout", {
      type: "CUSTOM:chat_subagent_history", name: "chat_subagent_history", has_more: false,
      messages: [{
        message_id: "r-scout-1", role: "assistant",
        blocks: [
          thinkingBlock("rs-th", "先列出会议纪要目录，再逐篇检索责任处室与完成时限。"),
          toolBlock("rs-t1", "搜索内容", "搜索内容 · 会议纪要目录", "工具执行成功", {
            result_text: "命中 3 份材料：\n- 省厅季度工作会议纪要.md\n- 通知口径修订稿.md\n- 待办跟踪表.md",
          }),
          toolBlock("rs-t2", "读取文件", "读取文件 · 省厅季度工作会议纪要.md", "工具执行成功", {
            result_text: "会议纪要（节选）：综合处本周五前完成政策口径核对；文档处同步更新附件材料。",
          }),
          textBlock("rs-tx1", "已检索 3 份材料并核对出处，检索结论已通过 TeamSay 汇报。"),
        ],
      }],
    });
  });
  at(280, () => {
    emitSubagent("sess-team", "s-writer", {
      type: "CUSTOM:chat_subagent_history", name: "chat_subagent_history", has_more: false,
      messages: [{
        message_id: "r-writer-1", role: "assistant",
        blocks: [
          toolBlock("rw-t1", "读取文件", "读取文件 · 检索结论.md", "工具执行成功", {
            result_text: "检索结论：3 份纪要共 7 条待办，其中 2 条完成时限存在冲突。",
          }),
          textBlock("rw-tx1", "汇总报告（初稿）：已按处室归类 7 条待办，冲突口径单列待确认。"),
        ],
      }],
    });
  });
  at(360, () => {
    emitSubagent("sess-team", "s-lost", {
      type: "CUSTOM:chat_subagent_unavailable", name: "chat_subagent_unavailable",
    });
  });
  // 一张子 Agent 权限卡（汇总员请求写入最终报告）：出现在发送框上方卡槽，带来源标注
  if (!previewPermissionAllowed) {
    at(520, () => {
      emitFrame(session, {
        type: "CUSTOM", name: "chat_permission_request",
        reply_id: "r-writer-perm", tool_call_id: "perm-write-1",
        permission_request_id: "perm-sub-1", title: "写入文件",
        summary: "写入文件（含目标参数 1 项，已脱敏）", risk: "写入本地文件",
        scope: "当前会话工作区", request_digest: "sub-digest-1", state: "pending",
        subagent: { session_id: "s-writer", agent_id: "a-writer", agent_name: "汇总员" },
      });
    });
  }
  // 检索员后续轮实时增量（种子初始化后的事件归并）
  at(900, () => {
    emitSubagent("sess-team", "s-scout", { type: "REPLY_START", reply_id: "r-scout-2" });
  });
  at(1020, () => {
    emitSubagent("sess-team", "s-scout", {
      type: "TEXT_BLOCK_START", reply_id: "r-scout-2", block_id: "rs-live",
    });
  });
  at(1140, () => {
    emitSubagent("sess-team", "s-scout", {
      type: "TEXT_BLOCK_DELTA", reply_id: "r-scout-2", block_id: "rs-live",
      delta: "补充：按发文日期排序的出处清单已附在报告末尾，两条时限冲突已单列。",
    });
  });
  at(1260, () => {
    emitSubagent("sess-team", "s-scout", {
      type: "TEXT_BLOCK_END", reply_id: "r-scout-2", block_id: "rs-live",
    });
    emitSubagent("sess-team", "s-scout", {
      type: "REPLY_END", reply_id: "r-scout-2", finished_reason: "completed",
    });
  });
}

/** open~attachReady 之间的待发缓冲（对齐 main AttachBuffer 语义；上限 1000，超限丢最旧）。 */
interface BufferedFrame { frame: Record<string, unknown>; onEmit?: () => void }
const pendingFrames = new Map<string, BufferedFrame[]>();

function bufferFrame(sessionId: string, frame: Record<string, unknown>, onEmit?: () => void): void {
  const list = pendingFrames.get(sessionId) ?? [];
  list.push({ frame, onEmit });
  pendingFrames.set(sessionId, list.length > 1000 ? list.slice(list.length - 1000) : list);
}

function emitEnvelope(session: StubSession, event: StreamEvent): void {
  if (session.streamId === null) return; // 未挂载代际：对齐代际门丢弃
  session.seq += 1;
  const envelope: StreamEnvelope = {
    stream_id: session.streamId,
    seq: session.seq,
    event_id: `evt-${session.id}-${String(session.seq).padStart(4, "0")}`,
    session_id: session.id,
    event,
  };
  chatListeners.forEach((fn) => fn(envelope));
}

/** 原始帧 → normalizeStreamEvent 归一（与 main 投影入口同规则）→ 信封推送。 */
function emitFrame(session: StubSession, frame: Record<string, unknown>): void {
  const event = normalizeStreamEvent(frame);
  if (event !== null) emitEnvelope(session, event);
}

// —— 发送模拟流（REPLY_START→思考→工具→文本增量→REPLY_END，CUSTOM 事件可选）——

interface StubStream {
  session: StubSession;
  replyId: string;
  clientMessageId: string;
  blockId: string;
  /** 已累计正文（interrupt 收口时落为部分消息）。 */
  markdown: string;
  timers: number[];
  finished: boolean;
  /** 流式期间累积的块（interrupt 时并入消息）。 */
  extraBlocks: StubBlock[];
}

/** 会话级在途流（interrupt 收口用；key＝sessionId）。 */
const activeStreams = new Map<string, StubStream>();

function finalizeStream(sessionId: string, reason: "completed" | "interrupted"): void {
  const stream = activeStreams.get(sessionId);
  if (stream === undefined || stream.finished) return;
  stream.finished = true;
  stream.timers.forEach((timer) => window.clearTimeout(timer));
  pendingFrames.delete(sessionId); // 整段作废：缓冲一并清空
  const blocks: StubBlock[] = [...stream.extraBlocks];
  if (stream.markdown !== "") blocks.push(textBlock(stream.blockId, stream.markdown));
  if (blocks.length > 0) {
    stream.session.messages.push(assistantMessage(stream.replyId, blocks, reason === "interrupted" ? "interrupted" : "completed"));
  }
  stream.session.status = "idle";
  activeStreams.delete(sessionId);
  if (reason === "interrupted") {
    emitFrame(stream.session, { type: "REPLY_END", reply_id: stream.replyId, finished_reason: "interrupted" });
  }
}

/** 按正文长度切片增量（约 220ms 一片，走查时肉眼可见逐块渲染）。 */
function chunkMarkdown(markdown: string, size = 32): string[] {
  const chunks: string[] = [];
  for (let index = 0; index < markdown.length; index += size) chunks.push(markdown.slice(index, index + size));
  return chunks.length > 0 ? chunks : [""];
}

/** 场景回复正文（保留公文整理/通知改写两种语义；默认走公文整理含代码块与转义目检）。 */
function replyMarkdownFor(text: string): string {
  if (text.includes("通知") || text.includes("改写")) {
    return [
      "## 改写结果",
      "",
      "**各处室、各直属单位：**",
      "",
      "请于本周五（17:00）前将相关材料报送文档处，逾期未报视为无补充意见。",
      "",
      "> 本回复仅用于界面走查。",
    ].join("\n");
  }
  return [
    "已按公文口径整理完成：",
    "",
    "## 整理要点",
    "",
    "1. **待办事项**共 3 项，责任处室已标注。",
    "2. **通知正文**已改写为正式口径。",
    "",
    "> 本回复仅用于界面走查，不代表真实模型输出。",
    "",
    "```python",
    "def count_todos(minutes: str) -> int:",
    '    return sum(1 for line in minutes.splitlines() if line.startswith("- [ ]"))',
    "```",
    "",
    '<img src=x onerror=alert(1)>',
  ].join("\n");
}

/** 驱动一段模拟事件流；事件经 onStream 信封推给 listener。 */
function runReplyScript(session: StubSession, clientMessageId: string, promptText: string): void {
  finalizeStream(session.id, "interrupted"); // 单活动槽：上一轮未收口先收
  const replyId = `reply-${session.id}-${session.seq + 1}`;
  const stream: StubStream = {
    session, replyId, clientMessageId,
    blockId: `blk-${replyId}`, markdown: "", timers: [], finished: false, extraBlocks: [],
  };
  activeStreams.set(session.id, stream);
  session.status = "running";

  const at = (delay: number, frame: Record<string, unknown>, onEmit?: () => void): void => {
    stream.timers.push(window.setTimeout(() => {
      if (stream.finished) return; // 已打断：整段作废
      if (session.streamId === null) {
        // 代际未挂载（重连/重挂窗口）：入 open~attachReady 缓冲，attachReady 时重放
        bufferFrame(session.id, frame, onEmit);
        return;
      }
      emitFrame(session, frame);
      onEmit?.();
    }, delay));
  };

  const markdown = replyMarkdownFor(promptText);
  const thinking = "先识别文种与行文方向，再按政务口径组织结构。";
  let offset = 60;

  // 派发映射建立（占位 assistant 回填 reply_id；ipcSseFetch 终态等待器挂接）
  at(offset, { type: "CUSTOM", name: "chat_dispatch_started", value: { client_message_id: clientMessageId, reply_id: replyId } });
  offset += 60;
  at(offset, { type: "REPLY_START", reply_id: replyId });
  offset += 130;
  // 执行清单实时更新（安全事件形状＝main 投影后的 chat_checklist_updated；空清单不伪造）
  const liveTasks = session.checklist;
  const pendingIndex = liveTasks.findIndex((item) => item.state !== "completed");
  if (pendingIndex !== -1) {
    const nextTasks = liveTasks.map((item, index) => {
      if (index === pendingIndex) return { ...item, state: "completed" };
      if (index === pendingIndex + 1 && item.state === "pending") return { ...item, state: "in_progress" };
      return item;
    });
    at(offset, { type: "CUSTOM", name: "chat_checklist_updated", tasks: nextTasks }, () => {
      session.checklist = nextTasks;
    });
    offset += 180;
  }
  // 思考块
  at(offset, { type: "THINKING_BLOCK_START", reply_id: replyId, block_id: "th" });
  offset += 110;
  at(offset, { type: "THINKING_BLOCK_DELTA", reply_id: replyId, block_id: "th", delta: thinking }, () => {
    stream.extraBlocks.push(thinkingBlock("th", thinking));
  });
  offset += 220;
  at(offset, { type: "THINKING_BLOCK_END", reply_id: replyId, block_id: "th" });
  offset += 200;
  // 工具调用（CUSTOM 摘要事件可选）
  at(offset, { type: "TOOL_CALL_START", reply_id: replyId, tool_call_id: "t1", tool_call_name: "Read" }, () => {
    stream.extraBlocks.push(toolBlock("t1", "Read", ""));
  });
  offset += 200;
  at(offset, {
    type: "CUSTOM", name: "chat_tool_summary", reply_id: replyId, tool_call_id: "t1",
    title: "读取文件", summary: "读取文件 · /公文/会议纪要.md", state: "running",
  }, () => {
    stream.extraBlocks[stream.extraBlocks.length - 1] = toolBlock("t1", "读取文件", "读取文件 · /公文/会议纪要.md");
  });
  offset += 220;
  at(offset, {
    type: "CUSTOM", name: "chat_tool_result_summary", reply_id: replyId, tool_call_id: "t1",
    state: "success", summary: "工具执行成功",
    result_text: "会议纪要（流式示例输出）\n\n- 综合处：周五前完成口径核对。\n- 文档处：更新附件。",
  }, () => {
    stream.extraBlocks[stream.extraBlocks.length - 1] = toolBlock(
      "t1", "读取文件", "读取文件 · /公文/会议纪要.md", "工具执行成功",
      { result_text: "会议纪要（流式示例输出）\n\n- 综合处：周五前完成口径核对。\n- 文档处：更新附件。" },
    );
  });
  offset += 260;
  // 文本块增量流式
  at(offset, { type: "TEXT_BLOCK_START", reply_id: replyId, block_id: stream.blockId });
  offset += 120;
  for (const chunk of chunkMarkdown(markdown)) {
    at(offset, { type: "TEXT_BLOCK_DELTA", reply_id: replyId, block_id: stream.blockId, delta: chunk }, () => {
      stream.markdown += chunk;
    });
    offset += 220;
  }
  at(offset, { type: "TEXT_BLOCK_END", reply_id: replyId, block_id: stream.blockId });
  offset += 120;
  at(offset, { type: "REPLY_END", reply_id: replyId, finished_reason: "completed" }, () => {
    finalizeStream(session.id, "completed");
  });
}

// —— 会话登记（open/attach/close 代际管理；草稿发送建新会话）——
let draftCounter = 0;
let dispatchCounter = 0;

function ensureSession(sessionId: string, agentId: string): StubSession {
  const existing = sessions.get(sessionId);
  if (existing !== undefined) {
    if (agentId !== "") existing.agentId = agentId;
    return existing;
  }
  return seedSession(sessionId, "未命名会话", "idle", []);
}

/** DispatchRecord 形（对齐 ipcSseFetch 消费：status=accepted＋session_id/agent_id）。 */
function dispatchRecord(clientMessageId: string, session: StubSession): Record<string, unknown> {
  dispatchCounter += 1;
  return {
    status: "accepted",
    client_message_id: clientMessageId,
    owner_type: "session",
    owner_id: session.id,
    dispatch_id: `disp-preview-${String(dispatchCounter)}`,
    session_id: session.id,
    agent_id: session.agentId,
    queue_item_id: null,
    error_code: null,
  };
}

// 桩持久化：只记住外观选择（模拟 settings.device.json schema v2；跨文档重载保留）
let appearanceSelection = localStorage.getItem("uw-qa-mode") ?? "light";
const qaFlags = new URLSearchParams(location.search);
const qaState = qaFlags.get("qa");
// recovery：模拟启动恢复失败（502）与重试耗时；recovery-device：带结构化错误码的原因文案
const recovery = qaState === "recovery" || qaState === "recovery-device";
const guest = qaState === "guest" || recovery;
const collapsed = qaState === "collapsed";
const qaResult = (body: unknown, emptyBody: unknown = body) => qaState === "error"
  ? new Promise((_, reject) => setTimeout(() => reject(new Error("界面审计模拟读取失败")), 600))
  : qaState === "empty"
    ? Promise.resolve({ status: 200, body: emptyBody })
    : ok(body);
const qaDelayed = (body: unknown) => qaState === "loading"
  ? new Promise((resolve) => setTimeout(() => resolve({ status: 200, body }), 1200))
  : qaResult(body);

// —— 侧栏会话状态预览种子（D5 走查：不改变团队会话与执行清单种子本身）——
type PreviewSidebarStatus = {
  status: "idle" | "sending" | "running" | "awaiting_confirmation" | "failed";
  phase: "idle" | "sending" | "running" | "failed";
  waiting: boolean;
  unread_position: string | null;
  last_terminal_state: SessionStatusItem["last_terminal_state"];
  status_revision: number;
};
const previewReadPositions: Record<string, string> = {
  "sess-chain": "reply-chain-1",
};
const previewStatusOverlay: Record<string, PreviewSidebarStatus> = {
  "sess-long": {
    status: "running", phase: "running", waiting: false,
    unread_position: null, last_terminal_state: null, status_revision: 2,
  },
  "sess-gw": {
    status: "idle", phase: "idle", waiting: false,
    unread_position: "reply-gw-1", last_terminal_state: "completed", status_revision: 3,
  },
  "sess-notice": {
    status: "failed", phase: "failed", waiting: false,
    unread_position: "reply-notice-1", last_terminal_state: "failed", status_revision: 4,
  },
  "sess-chain": {
    status: "idle", phase: "idle", waiting: false,
    unread_position: "reply-chain-1", last_terminal_state: "completed", status_revision: 5,
  },
};
const previewStatusListeners = new Set<(event: SessionStatusEvent) => void>();
const previewNoticeListeners = new Set<(notice: SessionNotice) => void>();

function previewSidebarStatus(session: StubSession): PreviewSidebarStatus {
  const overlay = previewStatusOverlay[session.id];
  if (overlay !== undefined) return overlay;
  if (session.status === "awaiting_confirmation") {
    return {
      status: "awaiting_confirmation", phase: "running", waiting: true,
      unread_position: null, last_terminal_state: null, status_revision: 1,
    };
  }
  if (session.status === "running") {
    return {
      status: "running", phase: "running", waiting: false,
      unread_position: null, last_terminal_state: null, status_revision: 1,
    };
  }
  return {
    status: "idle", phase: "idle", waiting: false,
    unread_position: null, last_terminal_state: null, status_revision: 1,
  };
}

function previewSessionStatusItems(): SessionStatusItem[] {
  return [...sessions.values()].map((session) => ({
    session_id: session.id,
    agent_id: session.agentId,
    phase: previewSidebarStatus(session).phase,
    waiting: previewSidebarStatus(session).waiting,
    title: session.name,
    updated_at: "2026-11-24T09:30:00Z",
    unread_position: previewSidebarStatus(session).unread_position,
    status_revision: previewSidebarStatus(session).status_revision,
    last_terminal_state: previewSidebarStatus(session).last_terminal_state,
  }));
}

const publicPlans: PublicPlanView[] = [
  {
    plan_id: "plan-personal-monthly", name: "个人月付", audience: "personal", status: "active",
    price: 19.9, currency: "CNY", billing_cycle: "monthly", credits_included: 2000,
    bonus_credits: 200, validity_days: 365, seat_count: null, config_version: 1,
  },
  {
    plan_id: "plan-personal-advanced", name: "个人进阶月付", audience: "personal", status: "active",
    price: 59.9, currency: "CNY", billing_cycle: "monthly", credits_included: 8000,
    bonus_credits: 800, validity_days: 365, seat_count: null, config_version: 1,
  },
  {
    plan_id: "plan-personal-yearly", name: "个人年付", audience: "personal", status: "active",
    price: 199, currency: "CNY", billing_cycle: "yearly", credits_included: 24000,
    bonus_credits: 2400, validity_days: 365, seat_count: null, config_version: 1,
  },
  {
    plan_id: "plan-org-5", name: "组织 5 席", audience: "organization", status: "active",
    price: 499, currency: "CNY", billing_cycle: "monthly", credits_included: 10000,
    bonus_credits: 1000, validity_days: 365, seat_count: 5, config_version: 1,
  },
  {
    plan_id: "plan-org-10", name: "组织 10 席", audience: "organization", status: "active",
    price: 899, currency: "CNY", billing_cycle: "monthly", credits_included: 20000,
    bonus_credits: 2000, validity_days: 365, seat_count: 10, config_version: 1,
  },
];

const subscription: SubscriptionView = {
  id: "sub-preview", status: "active", plan_snapshot_id: "snap-current",
  plan_id: "plan-personal-monthly", code: "personal-monthly", name: "个人月付",
  billing_cycle: "monthly", price: 19.9, currency: "CNY", credits_included: 2000,
  bonus_credits: 200, validity_days: 365, seat_count: null,
  period_start: "2026-11-01T00:00:00Z", period_end: "2026-12-01T00:00:00Z",
  auto_renew: true, revision: 1,
};
const installedCapabilitySeed = {
  capability_id: "skillaaaa222", kind: "skill", display_name: "公文整理", version: "1.2.0",
  origin: "marketplace", status: "installed", directory: "stub/skillaaaa222",
};
const installedExpertSeed = {
  expert_id: "expertaaaa222", name: "公文专家", summary: "政务公文口径", definition_version: 3,
  status: "enabled", authorization_statuses: [{ state: "authorized" }],
  bindings: [{ capability_id: "skillaaaa222" }],
};
const orders = new Map<string, OrderView>();
let closeAction: "background" | "quit" = "background";
let expandRunningDetail = false;
let sendModeValue: "enter" | "modifier_enter" = "enter";
let notificationsEnabled = true;
let previewPersonalPreference = {
  enabled: true,
  content: "回答使用简体中文，先给结论再列依据。\n公文改写保留原文的发文对象与时限表述，不确定处标记“待确认”。\n涉及数字、日期与机构名称时逐项核对原文，不自行补全。",
  max_chars: 2000,
  updated_at: "2026-12-26 10:00:00",
};

type PreviewMemoryCategory = "personal" | "procedure" | "wiki" | "daily";
interface PreviewMemoryEntry {
  id: string;
  category: PreviewMemoryCategory;
  title: string;
  description: string;
  date: string | null;
  updated_at: string;
  content: string;
  mtime: string;
}
const previewMemoryEntry = (
  id: string,
  category: PreviewMemoryCategory,
  title: string,
  description: string,
  updated_at: string,
  body: string,
  date: string | null = null,
): PreviewMemoryEntry => ({
  id,
  category,
  title,
  description,
  date,
  updated_at,
  mtime: `${updated_at.replace(" ", "T")}Z`,
  content: `---\nname: ${title}\ndescription: ${description}\n---\n\n${body}`,
});
const previewMemories: Record<string, PreviewMemoryEntry[]> = {
  default: [
    previewMemoryEntry(
      "digest/personal/reply-tone",
      "personal",
      "回复口径约定",
      "公文改写保持正式书面口径，保留发文对象与时限",
      "2026-12-24 10:20:00",
      "- 通知、通报类材料默认使用正式书面口径，保留发文对象、完成时限等要素。\n- 原文没有写明责任处室或时限时标记“待确认”，不自行补写。\n",
    ),
    previewMemoryEntry(
      "digest/procedure/minutes-flow",
      "procedure",
      "会议纪要整理流程",
      "读取原文、提取待办、按处室归类并标注时限",
      "2026-12-23 16:05:00",
      "1. 通读原文，识别会议主题、参会范围与时间要求。\n2. 按责任处室提取待办事项，保留原文表述。\n3. 核对附件与引用出处，缺失项列为待确认。\n",
    ),
    previewMemoryEntry(
      "digest/wiki/doc-format",
      "wiki",
      "公文格式要点",
      "发文字号、标题、主送机关与落款的基本口径",
      "2026-12-22 09:40:00",
      "- 标题采用「发文机关＋事由＋文种」结构。\n- 正文层次序数依次为「一、」「（一）」「1.」「（1）」。\n- 成文日期用阿拉伯数字标注年月日。\n",
    ),
    previewMemoryEntry(
      "daily/2026-12-24/minutes",
      "daily",
      "会议纪要要点整理",
      "整理季度工作会议纪要，提取待办 3 项",
      "2026-12-24 17:51:00",
      "本次会话整理了季度工作会议纪要，提取待办事项 3 项并标注责任处室与完成时限。\n",
      "2026-12-24",
    ),
  ],
  "sp-normal-1": [
    previewMemoryEntry(
      "digest/personal/space-style",
      "personal",
      "空间约定",
      "此工作空间内的整理稿保留原文标题层级",
      "2026-12-24 11:15:00",
      "- 整理稿保留原文标题层级与序号，不合并相邻条目。\n- 引用附件时在句末标注文件名。\n",
    ),
  ],
  "sp-normal-2": [],
};
const orderPolls = new Map<string, number>();

// 定时任务执行记录走查：执行会话（occurrences 种子以 sess-preview 回指，供「标题直达原会话」核对）
seedSession("sess-preview", "每日 AI 新闻推送", "idle", [
  userMessage("pv1", "请汇总过去 24 小时内人工智能行业的重要新闻，整理成 5 条要点。"),
  assistantMessage("pv2", [textBlock("pv2-text", "已汇总 5 条要点：模型发布、开源进展、算力供给、政策动向与行业应用。")]),
]);

function createPreviewOrder(body: CreateOrderInput) {
  const plan = publicPlans.find((item) => item.plan_id === body.plan_id);
  if (plan === undefined) {
    return Promise.resolve({ status: 404, body: { code: "ORDER_INVALID_STATE" } });
  }
  if (plan.config_version !== body.config_version) {
    return Promise.resolve({ status: 409, body: { code: "PLAN_CONFIG_CHANGED" } });
  }
  const id = `ord-preview-${orders.size + 1}`;
  const order: OrderView = {
    id,
    order_type: plan.billing_cycle === subscription.billing_cycle && plan.price > subscription.price
      ? "upgrade" : "first",
    status: "created",
    amount: plan.price.toFixed(2),
    out_trade_no: `preview-${id}`,
    code_url: `https://pay.example/qr?order=${id}`,
  };
  orders.set(id, order);
  return Promise.resolve({ status: 201, body: order });
}

function getPreviewOrder(orderId: string) {
  const order = orders.get(orderId);
  if (order === undefined) {
    return Promise.resolve({ status: 404, body: { code: "ORDER_NOT_FOUND" } });
  }
  const polls = (orderPolls.get(orderId) ?? 0) + 1;
  orderPolls.set(orderId, polls);
  const current = polls >= 2 ? { ...order, status: "paid" as const } : order;
  orders.set(orderId, current);
  return Promise.resolve({ status: 200, body: current });
}

const stub = {
  auth: {
    getAuthConfig: () =>
      ok({
        version: 1,
        login_methods: { email_password: true, phone_password: false, wechat: false },
        registration: { email: true, open_registration: true, email_domain_allowlist: [], human_verification: "none" },
        login_page: { default_method: "email_password", method_order: ["email_password"] },
      }),
    requestCode: () => ok({}),
    register: () => ok({}),
    login: () => ok({ account_id: "rz5smlrf7xcn" }),
    restore: () => recovery
      ? new Promise((resolve) => setTimeout(() => resolve({
          account: null, restore_status: "unavailable",
          ...(qaState === "recovery-device"
            ? { code: "DEVICE_REGISTRATION_FAILED", detail: "设备身份登记失败" }
            : { detail: "刷新失败（502），持久会话已保留" }),
        }), 2200))
      : Promise.resolve(guest
        ? { account: null, restore_status: "logged_out", session_persistence: "none" }
        : { account: { account_id: "rz5smlrf7xcn", email: "preview@example.com" }, restore_status: "restored", session_persistence: "persistent" }),
    getLastAccount: () => Promise.resolve({ email: "preview@example.com" }),
    logout: () => Promise.resolve({ logged_out: true, remote_confirmed: true }),
    reset: () => ok({}),
    resetConfirm: () => ok({}),
  },
  app: { dataRoot: () => Promise.resolve("/tmp/uwork-preview") },
  invite: { registerInvited: () => ok({}), accept: () => ok({}), onToken: (listener: (token: string) => void) => {
    if (location.pathname === "/invite") setTimeout(() => listener("preview-invite-token"), 0);
    return () => {};
  } },
  org: {
    me: () => ok({
      organization: { id: "org1", name: "省办公厅文档处", status: "active" },
      role: "admin", organization_id: "org1", allowed_model_ids: ["model-a", "model-b"],
      quota: { period: "2026-11", quota_credits: "10000", used_credits: "3200", remaining_credits: "6800" },
    }),
    detail: () => ok({ organization: { name: "省办公厅文档处" }, seats: { total: 10, active_used: 3, pending_invitations: 1 }, quota: { used: 3200, limit: 10000 }, models: ["glm-5.2", "kimi-k3"], spaces: [] }),
    spaces: () => ok({ spaces: [
      { id: "org-sp-1", name: "政务材料整理", status: "active", version: 1 },
      { id: "org-sp-2", name: "历史档案数字化", status: "active", version: 2 },
    ] }),
    createSpace: () => ok({}),
    leave: () => ok({}),
  },
  billing: {
    balance: () => ok({ account_id: "rz5smlrf7xcn", balance: 128.5, lots: [
      { lot_id: "lot-trial", source: "trial", amount: 40, remaining: 28.5, expires_at: "2026-12-31", plan_snapshot_id: "snap-trial", source_group: "trial" },
      { lot_id: "lot-renewal", source: "purchase", amount: 100, remaining: 50, expires_at: "2027-01-01", plan_snapshot_id: "snap-old", source_group: "plan_purchase" },
      { lot_id: "lot-resource", source: "purchase", amount: 50, remaining: 50, expires_at: "2027-11-24", plan_snapshot_id: null, source_group: "other" },
    ], source_groups: [
      { source_group: "plan_purchase", amount: 100, remaining: 50, lot_count: 1 },
      { source_group: "trial", amount: 40, remaining: 28.5, lot_count: 1 },
      { source_group: "other", amount: 50, remaining: 50, lot_count: 1 },
    ] }),
    pricing: () => ok({
      rate_version: 3, generated_at: "2026-11-24T00:00:00Z",
      models: [
        { model_id: "model-a", provider: "gateway", rate_version: 3, effective_from: "2026-11-01T00:00:00Z", effective_to: null,
          input_uncached_credits_per_mtok: "110", cache_read_credits_per_mtok: "2.2", cache_write_credits_per_mtok: "0", output_credits_per_mtok: "440",
          thinking_output_credits_per_mtok: null, min_charge_credits: "0", reference_multiplier: 0.3, tiers: [],
          time_bands: [{ band_name: "idle", band_start: "00:00", band_end: "08:00", weekdays: [1,2,3,4,5,6,7],
            input_uncached_credits_per_mtok: "55", cache_read_credits_per_mtok: "1.1", cache_write_credits_per_mtok: "0", output_credits_per_mtok: "220", thinking_output_credits_per_mtok: null }] },
        { model_id: "model-b", provider: "gateway", rate_version: 3, effective_from: "2026-11-01T00:00:00Z", effective_to: null,
          input_uncached_credits_per_mtok: "100", cache_read_credits_per_mtok: "10", cache_write_credits_per_mtok: "20", output_credits_per_mtok: "50",
          thinking_output_credits_per_mtok: null, min_charge_credits: "0", reference_multiplier: 0.28, tiers: [], time_bands: [] },
      ],
      upcoming: [{ model_id: "model-a", rate_version: 4, effective_from: "2026-12-01T00:00:00Z",
        old_price: { input_uncached_credits_per_mtok: "110", cache_read_credits_per_mtok: "2.2", cache_write_credits_per_mtok: "0", output_credits_per_mtok: "440", thinking_output_credits_per_mtok: null, min_charge_credits: "0" },
        new_price: { input_uncached_credits_per_mtok: "130", cache_read_credits_per_mtok: "2.6", cache_write_credits_per_mtok: "0", output_credits_per_mtok: "520", thinking_output_credits_per_mtok: null, min_charge_credits: "0" } }],
    }),
    plans: () => qaDelayed(qaState === "empty" ? [] : publicPlans),
    createOrder: createPreviewOrder,
    getOrder: getPreviewOrder,
    subscription: () => qaDelayed(qaState === "empty" ? null : subscription),
    setAutoRenew: () => ok({}),
    cancelSubscription: () => ok({}),
    ledger: (params?: { page?: number; size?: number; from?: string; to?: string; type?: string }) => {
      const page = params?.page ?? 0;
      const size = params?.size ?? 20;
      const all = Array.from({ length: 45 }, (_, index) => ({
        row_key: index % 5 === 0 ? `ledger:${index + 1}` : `platform:reply-${index}`,
        occurred_at: `2026-11-${String(24 - Math.floor(index / 2)).padStart(2, "0")}T${String(13 - index % 6).padStart(2, "0")}:40:00Z`,
        type: index % 5 === 0 ? "grant" : index % 7 === 0 ? "expire" : "consume",
        credits: index % 5 === 0 ? "2000.0000" : `${(12.51 + index).toFixed(4)}`,
        lot_id: index % 5 === 0 ? "lot-trial" : null,
        ref_type: index % 5 === 0 ? "order" : index % 7 === 0 ? "lot" : "session",
        ref_id: index % 5 === 0 ? `order-${index}` : index % 7 === 0 ? "lot-trial" : `sess-${index}`,
        precision: index % 3 === 0 ? "estimated" : "final",
      }));
      const filtered = all.filter((item) =>
        (params?.type === undefined || params.type === "" || item.type === params.type)
        && (params?.from === undefined || item.occurred_at >= params.from)
        && (params?.to === undefined || item.occurred_at < params.to));
      return ok({ page, size, total: filtered.length, items: filtered.slice(page * size, (page + 1) * size) });
    },
    rounds: (params?: { page?: number; size?: number; from?: string; to?: string; model_id?: string; kind?: string }) => {
      const page = params?.page ?? 0;
      const size = params?.size ?? 20;
      const all = Array.from({ length: 26 }, (_, index) => ({
        reply_id: `reply-preview-${index + 1}`,
        session_id: index % 3 === 2 ? "sess-missing" : "sess-gw",
        round_kind: index % 4 === 0 ? "auxiliary" : "chat",
        status: "closed",
        execution_state: "terminal",
        occurred_at: `2026-11-${String(24 - Math.floor(index / 3)).padStart(2, "0")}T${String(13 - index % 6).padStart(2, "0")}:10:00Z`,
        opened_at: `2026-11-${String(24 - Math.floor(index / 3)).padStart(2, "0")}T${String(13 - index % 6).padStart(2, "0")}:00:00Z`,
        settled_at: `2026-11-${String(24 - Math.floor(index / 3)).padStart(2, "0")}T${String(13 - index % 6).padStart(2, "0")}:10:00Z`,
        finished_reason: "completed",
        stop_reason: null,
        settled_credits: `${(8.4 + index).toFixed(4)}`,
        platform_covered_credits: index % 3 === 0 ? "0.5000" : "0",
        models: index % 4 === 0 ? [] : index % 2 === 0 ? ["model-a", "model-b"] : ["model-a"],
        precision_summary: index % 4 === 0 ? "unknown" : index % 3 === 0 ? "mixed" : "final",
      }));
      const filtered = all.filter((item) =>
        (params?.kind === undefined || params.kind === "" || item.round_kind === params.kind)
        && (params?.model_id === undefined || params.model_id === "" || item.models.includes(params.model_id))
        && (params?.from === undefined || item.occurred_at >= params.from)
        && (params?.to === undefined || item.occurred_at < params.to));
      return ok({ page, size, total: filtered.length, items: filtered.slice(page * size, (page + 1) * size) });
    },
    orders: (params?: { page?: number; size?: number; status?: string }) => {
      const page = params?.page ?? 0;
      const size = params?.size ?? 20;
      const all = [...orders.values()].map((item, index) => ({
        id: item.id, plan_snapshot_id: "snap-preview",
        plan_name: index % 2 === 0 ? "个人月付" : "个人进阶月付",
        billing_cycle: "monthly", amount: item.amount, currency: "CNY", status: item.status,
        order_type: item.order_type, created_at: "2026-12-01T00:00:00Z",
        paid_at: item.status === "paid" ? "2026-12-01T00:05:00Z" : null, conflict_reason: null,
      }));
      const filtered = all.filter((item) => params?.status === undefined || params.status === "" || item.status === params.status);
      return ok({ page, size, total: filtered.length, items: filtered.slice(page * size, (page + 1) * size) });
    },
    recreatePayment: (orderId: string) => {
      const order = orders.get(orderId);
      if (order === undefined) return Promise.resolve({ status: 404, body: { detail: "订单不存在" } });
      if (order.status !== "created") return Promise.resolve({ status: 409, body: { code: "ORDER_INVALID_STATE", detail: "订单状态不可继续支付" } });
      return ok({ ...order, code_url: `https://pay.example/qr?order=${order.id}` });
    },
  },
  settings: {
    getAppearance: () => Promise.resolve({ selection: appearanceSelection }),
    setAppearance: (selection: string) => {
      appearanceSelection = selection;
      localStorage.setItem("uw-qa-mode", selection);
      return Promise.resolve({ selection });
    },
    getChatDisplay: () => Promise.resolve({ expand_running_detail: expandRunningDetail }),
    setChatDisplay: (payload: { expand_running_detail: boolean }) => {
      expandRunningDetail = payload.expand_running_detail;
      return Promise.resolve(payload);
    },
    models: () => Promise.resolve({ overlay_available: true, models: [
      { model_id: "model-a", model_class: "openai_chat", label: "公文模型 A", provider: "gateway", status: "active", context_size: 128000, output_size: 8192, supports_thinking: false, thinking_forced: false, is_available: true, unavailable_reason: null, display_group: "推荐", sort_order: 0, default_level: null, thinking_levels: null, default_window_tokens: 102400, level_map: {}, price: null, slider_bounds: [38400, 115200], has_official_card: true, model_purpose: "chat" },
      { model_id: "model-b", model_class: "openai_chat", label: "长文模型 B", provider: "gateway", status: "active", context_size: 200000, output_size: 8192, supports_thinking: true, thinking_forced: false, is_available: true, unavailable_reason: null, display_group: "推荐", sort_order: 1, default_level: "xhigh", thinking_levels: ["low", "medium", "high", "xhigh", "max"], default_window_tokens: 102400, level_map: { low: {}, medium: {}, high: {}, xhigh: {}, max: {} }, price: null, slider_bounds: [60000, 180000], has_official_card: true, model_purpose: "chat" },
    ] }),
    preferences: () => Promise.resolve({ status: 200, pref_version: 1, defaults: {}, overrides: {} }),
    savePreferences: () => Promise.resolve({ status: 200, body: {} }),
    getLastModel: () => Promise.resolve({ model_id: "model-a" }),
    setLastModel: () => Promise.resolve({ ok: true }),
    getLastPermissionMode: () => Promise.resolve({ permission_mode: "accept_edits" }),
    setLastPermissionMode: () => Promise.resolve({ ok: true }),
    getSidebarCollapsed: () => Promise.resolve({ collapsed }),
    setSidebarCollapsed: (value: boolean) => Promise.resolve({ collapsed: value }),
  },
  customModels: {
    list: () => Promise.resolve({ status: 200, body: { custom_models: [
      { model_id: "byok-deepseek-chat", id: "cm-1", label: "DeepSeek V4", provider: "deepseek", protocol: "openai", base_url: "https://api.deepseek.com", upstream_model: "deepseek-chat", context_size: 128000, supports_thinking: true, purpose: "chat", dimensions: null, enabled: true, credential_id: "cred-1", credential_type: "api_key" },
      { model_id: "byok-bge-m3", id: "cm-2", label: "本地向量 bge-m3", provider: "custom", protocol: "openai", base_url: "http://127.0.0.1:11434/v1", upstream_model: "bge-m3", context_size: 8192, supports_thinking: false, purpose: "embedding", dimensions: 1024, enabled: true, credential_id: "cred-2", credential_type: "api_key" },
    ] } }),
    providers: () => Promise.resolve({ status: 200, body: { providers: [
      { provider: "deepseek", label: "DeepSeek", protocol: "openai", base_url: "https://api.deepseek.com", key_url: "https://platform.deepseek.com/api_keys", icon_url: null },
    ] } }),
    probe: () => Promise.resolve({ status: 200, body: { models: [] } }),
    create: () => Promise.resolve({ status: 201, body: {} }),
    update: () => Promise.resolve({ status: 200, body: {} }),
    remove: () => Promise.resolve({ status: 204, body: {} }),
  },
  basic: {
    getGeneral: () => Promise.resolve({ close_action: closeAction, close_hint_seen: false, open_at_login: { enabled: false, supported: false, requires_approval: false }, app_version: "0.1.0" }),
    setCloseAction: (action: "background" | "quit") => { closeAction = action; return Promise.resolve({ close_action: action }); },
    setOpenAtLogin: () => Promise.resolve({ open_at_login: { enabled: false, supported: false, requires_approval: false } }),
    dismissCloseHint: () => Promise.resolve({ close_hint_seen: true }),
    getStorage: () => Promise.resolve({
      default_base_path: "/Users/preview/Documents/UWork", is_default: true,
      application_data_path: "/Users/preview/Library/Application Support/uwork-client",
      data_root: "/Users/preview/.uwork-dev", config_corrupt: false,
      usage: { path: "/Users/preview/Documents/UWork", bytes: 2048, files: 3, directories: 1, exists: true },
      application_usage: { path: "/Users/preview/Library/Application Support/uwork-client", bytes: 4096, files: 6, directories: 2, exists: true },
    }),
    chooseDefaultDirectory: () => Promise.resolve({ path: null, canceled: true }),
    resetDefaultDirectory: () => Promise.resolve({ default_base_path: "/Users/preview/Documents/UWork", is_default: true }),
    openDirectory: (kind: string) => Promise.resolve({ opened: true, path: kind === "application" ? "/Users/preview/Library/Application Support/uwork-client" : "/Users/preview/Documents/UWork" }),
    getShortcuts: () => Promise.resolve({ commands: [
      { id: "settings.open", label: "打开设置", scope: "global", defaultKeys: "Mod+,", keys: "Mod+,", enabled: true, customized: false },
      { id: "task.new", label: "新建任务", scope: "global", defaultKeys: "Mod+N", keys: "Mod+N", enabled: true, customized: false },
      { id: "file.save", label: "保存文件", scope: "editor", defaultKeys: "Mod+S", keys: "Mod+S", enabled: true, customized: false },
    ], send_mode: sendModeValue, conflicts: [] }),
    setShortcuts: (payload: { overrides: Record<string, string | null>; send_mode: "enter" | "modifier_enter" }) => { sendModeValue = payload.send_mode; return Promise.resolve({ commands: [], send_mode: sendModeValue, conflicts: [] }); },
    resetShortcuts: () => Promise.resolve({ commands: [], send_mode: "enter", conflicts: [] }),
    resetShortcut: () => Promise.resolve({ commands: [], conflicts: [] }),
    getNotifications: () => Promise.resolve({ enabled: notificationsEnabled, enabled_types: ["task_completed", "task_failed", "capability_update", "expert_changed", "billing"], dnd_window: null, supported: true }),
    setNotifications: (payload: { enabled?: boolean }) => { if (payload.enabled !== undefined) notificationsEnabled = payload.enabled; return Promise.resolve({ enabled: notificationsEnabled, enabled_types: ["task_completed", "task_failed", "capability_update", "expert_changed", "billing"], dnd_window: null, supported: true }); },
    testNotification: () => Promise.resolve({ delivered: notificationsEnabled, ...(notificationsEnabled ? {} : { reason: "disabled" }) }),
  },
  localData: {
    get: () => Promise.resolve({
      categories: [
        { kind: "cache", label: "应用缓存（能力下载与导入暂存）", bytes: 5120, files: 2, directories: 1, clearable: true, skipped: 0 },
        { kind: "temporary", label: "临时文件（安装暂存与锁）", bytes: 1024, files: 1, directories: 0, clearable: true, skipped: 0 },
        { kind: "history_logs", label: "历史日志（已关闭的滚动日志）", bytes: 2048, files: 2, directories: 0, clearable: true, skipped: 1 },
        { kind: "account", label: "当前账号本地数据", bytes: 0, files: 0, directories: 0, clearable: true, skipped: 0 },
      ],
      account: { account_id: "rz5smlrf7xcn", active: true },
    }),
    clear: (payload: { kind: string }) => Promise.resolve({ kind: payload.kind, cleared_bytes: 1024, cleared_files: 1, skipped: 0, failed: 0 }),
    getClear: () => Promise.resolve(null),
    continueClear: () => Promise.resolve({ kind: "account", cleared_bytes: 0, cleared_files: 0, skipped: 0, failed: 0 }),
    stopClear: () => Promise.resolve({ status: "stopped", remaining: ["account"] }),
  },
  updater: {
    status: () => Promise.resolve({ version: "0.1.0", channel: "stable" }),
    checkNow: () => Promise.resolve({ status: "up-to-date" }),
    download: () => Promise.resolve({ status: "rejected", reason: "无更新源" }),
    installConfirmed: () => Promise.resolve({ status: "no-pending" }),
    onEvent: () => () => {},
  },
  workspace: {
    list: () =>
      ok({
        spaces: [
          { id: "sp-default-1", name: "默认会话空间", kind: "default", status: "active", default_session_id: "sess-gw", icon: null, color: null, updated_at: "2026-11-24T09:30:00Z" },
          { id: "sp-normal-1", name: "公文整理", kind: "normal", status: "active", default_session_id: null, icon: "doc", color: "seal", updated_at: "2026-11-24T09:30:00Z" },
          { id: "sp-normal-2", name: "会议纪要专项", kind: "normal", status: "active", default_session_id: null, icon: "table", color: "blue", updated_at: "2026-11-23T09:30:00Z" },
        ],
      }),
    pickFolder: () => Promise.resolve({ canceled: true, path: null }),
    create: () => ok({}),
    update: () => ok({}),
    convertDefault: () => ok({}),
    archive: () => ok({}),
    folders: () =>
      ok({
        folders: [
          { id: "f1", real_path: "/tmp/uwork-preview/公文", alias: "公文夹", mode: "readwrite", is_primary: true, available: true },
        ],
      }),
    bindFolder: () => ok({}),
    setPrimary: () => ok({}),
    unbind: () => ok({}),
    listKbs: () => ok({ kbs: [] }),
    bindKb: () => ok({}),
    unbindKb: () => ok({}),
    memories: (scope: string) =>
      ok({
        memories: (previewMemories[scope] ?? []).map((entry) => ({
          id: entry.id,
          category: entry.category,
          title: entry.title,
          description: entry.description,
          date: entry.date,
          updated_at: entry.updated_at,
        })),
      }),
    memoryEntry: (scope: string, entryId: string) => {
      const entry = (previewMemories[scope] ?? []).find((item) => item.id === entryId);
      return entry === undefined
        ? Promise.resolve({ status: 404, body: { detail: "记忆条目不存在" } })
        : ok({
            id: entry.id,
            category: entry.category,
            title: entry.title,
            description: entry.description,
            date: entry.date,
            updated_at: entry.updated_at,
            content: entry.content,
            mtime: entry.mtime,
          });
    },
    createMemory: (
      scope: string,
      payload: { category: PreviewMemoryCategory; title: string; description?: string; content: string },
    ) => {
      const title = payload.title.trim();
      const entry = previewMemoryEntry(
        `digest/${payload.category}/${title}`,
        payload.category,
        title,
        payload.description ?? "",
        "2026-12-26 10:00:00",
        payload.content,
      );
      previewMemories[scope] = [entry, ...(previewMemories[scope] ?? [])];
      return ok({ ok: true, indexUpdated: true });
    },
    saveMemory: (scope: string, payload: { id: string; content: string }) => {
      const list = previewMemories[scope] ?? [];
      const index = list.findIndex((item) => item.id === payload.id);
      if (index < 0) return Promise.resolve({ status: 404, body: { detail: "记忆条目不存在" } });
      list[index] = {
        ...list[index],
        content: payload.content,
        updated_at: "2026-12-26 11:00:00",
        mtime: "2026-12-26T11:00:00Z",
      };
      return ok({ ok: true, indexUpdated: true });
    },
    deleteMemory: (scope: string, entryId: string) => {
      previewMemories[scope] = (previewMemories[scope] ?? []).filter((item) => item.id !== entryId);
      return ok({ ok: true, indexUpdated: true });
    },
    clearMemories: (scope: string) => {
      previewMemories[scope] = [];
      return ok({ ok: true, indexUpdated: true });
    },
    dream: () => ok({ ran: true }),
  },
  personalPreference: {
    get: () => ok(previewPersonalPreference),
    save: (payload: { enabled: boolean; content: string }) => {
      previewPersonalPreference = {
        ...previewPersonalPreference,
        enabled: payload.enabled,
        content: payload.content,
        updated_at: "2026-12-26 10:00:00",
      };
      return ok(previewPersonalPreference);
    },
  },
  // —— chat 域（T10~T12 新桥形状；成员与签名对齐 src/preload/index.ts）——
  chat: {
    /** 单次幂等发送：新载荷（client_message_id/owner/payload）→ DispatchRecord，随后驱动模拟流。 */
    send: (input: unknown): Promise<StubResult> => {
      const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
      const payload = (typeof source.payload === "object" && source.payload !== null ? source.payload : {}) as Record<string, unknown>;
      const clientMessageId = typeof source.client_message_id === "string" ? source.client_message_id : "";
      const ownerType = source.owner_type === "session" ? "session" : "draft";
      const ownerId = typeof source.owner_id === "string" ? source.owner_id : "";
      const text = typeof payload.text === "string" ? payload.text : "";
      if (clientMessageId === "" || text === "") {
        return Promise.resolve({ status: 422, body: { detail: "send 载荷需含 UUID client_message_id、owner 与 payload(text/model_id)" } });
      }
      const session = ownerType === "session" && ownerId !== ""
        ? ensureSession(ownerId, "")
        : seedSession(
            `sess-preview-${String(draftCounter + 1)}`,
            text.length > 18 ? `${text.slice(0, 18)}…` : text,
            "idle", [],
          );
      if (ownerType === "draft") draftCounter += 1;
      runReplyScript(session, clientMessageId, text);
      return Promise.resolve({ status: 200, body: dispatchRecord(clientMessageId, session) });
    },
    /** 快照安全投影（SafeSnapshot 形：messages 块数组/event_cursor/status/current_round 等；
     * 在途轮按内核语义投出部分消息（§5.4），供重挂/切换对账后继续渲染）。 */
    snapshot: (sessionId: string): Promise<StubResult> => {
      const session = sessions.get(sessionId);
      if (session === undefined) {
        return Promise.resolve({ status: 404, body: { detail: "会话不存在" } });
      }
      const messages = [...session.messages];
      const live = activeStreams.get(session.id);
      if (live !== undefined && !live.finished) {
        // 在途轮：无条件投出部分消息（含 client_message_id，重放 dispatch_started 可归并）
        const liveBlocks = [...live.extraBlocks];
        if (live.markdown !== "") {
          liveBlocks.push({ type: "text", id: live.blockId, markdown: live.markdown, stream_state: "streaming" });
        }
        messages.push({
          message_id: live.replyId,
          role: "assistant",
          blocks: liveBlocks,
          client_message_id: live.clientMessageId,
          lifecycle: "running",
        });
      }
      const lifecycle = session.status === "running"
        ? "running"
        : session.status === "awaiting_confirmation" ? "awaiting_permission" : "completed";
      return Promise.resolve({
        status: 200,
        body: {
          session_id: session.id,
          agent_id: session.agentId,
          editing: false,
          active_edit: null,
          event_cursor: `cur-${session.id}`,
          model_id: session.modelId,
          permission_mode: session.permissionMode,
          reply_id: null,
          lifecycle,
          status: lifecycle,
          current_round: null,
          messages,
          attachments: [],
          checklist: session.checklist,
        },
      });
    },
    /** 历史分页（同安全投影形状；sess-long 走更早池分页供 U-1 走查，其余会话分页返回空页）。 */
    history: (input: { sessionId: string; before?: string; limit?: number }): Promise<StubResult> => {
      if (input.sessionId !== "sess-long") {
        return Promise.resolve({ status: 200, body: { messages: [], event_cursor: null, has_more: false } });
      }
      const before = typeof input.before === "string" ? input.before : null;
      const index = before === null
        ? sessLongHistoryPool.length
        : sessLongHistoryPool.findIndex((message) => message.message_id === before);
      const end = index < 0 ? sessLongHistoryPool.length : index;
      const start = Math.max(0, end - 4);
      return Promise.resolve({ status: 200, body: {
        messages: sessLongHistoryPool.slice(start, end),
        event_cursor: null,
        has_more: start > 0,
      } });
    },
    /** 轮次聚合读：桩返回 404（页面按离线不推断处理，不轮询上抛）。 */
    getRound: (_sessionId: string, _replyId: string): Promise<StubResult> =>
      Promise.resolve({ status: 404, body: { detail: "轮次不存在或已收口" } }),
    /** 权限决定提交（一次提交；桩恒受理——内核 resume 体态六态，用 dispatched）。 */
    resume: (input: { session_id: string; agent_id: string; reply_id: string; decisions: unknown[] }): Promise<StubResult> => {
      if (input.reply_id === "r-writer-perm") {
        previewPermissionAllowed = true;
        // 模拟官方子 Agent 人机回环结果事件：清除 Leader 侧待决卡
        window.setTimeout(() => {
          const leader = sessions.get("sess-team");
          if (leader !== undefined) {
            emitFrame(leader, {
              type: "CUSTOM", name: "chat_subagent_hitl_cleared",
              worker_session_id: "s-writer", reply_id: "r-writer-perm",
            });
          }
        }, 500);
      }
      return Promise.resolve({ status: 200, body: { ok: true, dispatch_id: `disp-resume-${String(input.reply_id)}`, status: "dispatched" } });
    },
    /** AskUser 原子回投（桩恒受理 dispatched；子 Agent 问答走同一桥）。 */
    answer: (input: { reply_id: string; results: unknown[] }): Promise<StubResult> =>
      Promise.resolve({ status: 200, body: { ok: true, dispatch_id: `disp-answer-${String(input.reply_id)}`, status: "dispatched" } }),
    /** 内核打断：在途模拟流按 interrupted 收口。 */
    interrupt: (sessionId: string, _agentId: string): Promise<StubResult> => {
      finalizeStream(sessionId, "interrupted");
      return Promise.resolve({ status: 200, body: { settled: true } });
    },
    /** unknown 显式对账（页面当前未消费；桩返回既有受理记录形）。 */
    reconcile: (clientMessageId: string): Promise<StubResult> => {
      const session = sessions.get("sess-gw") ?? ensureSession("sess-gw", "");
      return Promise.resolve({ status: 200, body: { ...dispatchRecord(clientMessageId, session), status: "accepted" } });
    },
    /** 重启后未完成发送核对：桩无待核对发送。 */
    pendingDispatches: (_ownerType: "draft" | "session", _ownerId: string): Promise<StubResult> =>
      Promise.resolve({ status: 200, body: { dispatches: [] } }),
    /** 模型切换：只回 applied＋effective（凭据配置留在内核）。 */
    setModel: (input: { sessionId: string; model_id: string }): Promise<StubResult> => {
      const session = sessions.get(input.sessionId);
      if (session !== undefined) session.modelId = input.model_id;
      return Promise.resolve({
        status: 200,
        body: { status: "applied", message: "切换成功，下一轮开始生效", effective: { model: input.model_id } },
      });
    },
    /** 权限档切换（2026-12-01 整改轮）：桩恒受理并落会话档；运行中会话模拟 409。 */
    setPermissionMode: (input: {
      sessionId: string; permission_mode: "default" | "accept_edits" | "bypass";
    }): Promise<StubResult> => {
      const session = sessions.get(input.sessionId);
      if (session === undefined) {
        return Promise.resolve({ status: 404, body: { detail: { code: "CHAT_NOT_FOUND", message: "会话不存在" } } });
      }
      if (session.status === "running") {
        return Promise.resolve({
          status: 409,
          body: { detail: { code: "CHAT_PERMISSION_MODE_CONFLICT", message: "轮次运行中，暂不能切换权限模式，轮次结束后再试" } },
        });
      }
      session.permissionMode = input.permission_mode;
      return Promise.resolve({ status: 200, body: { permission_mode: session.permissionMode } });
    },
    /** 后台官方 SSE 代际：响应头后返回 {ok, stream_id}（每次 open 新 stream_id，seq 重置）。 */
    open: (input: { session_id: string; agent_id: string; after?: string | null }) => {
      const session = ensureSession(input.session_id, input.agent_id);
      streamCounter += 1;
      session.streamId = `stream-${String(streamCounter)}`;
      session.seq = 0;
      return Promise.resolve({ ok: true, stream_id: session.streamId });
    },
    /** 登记 attach：冲刷 open~attachReady 缓冲（缓冲帧按新代际重放，页面代际门已放行）。 */
    attachReady: (streamId: string) => {
      const session = [...sessions.values()].find((item) => item.streamId === streamId);
      const buffered = session !== undefined ? pendingFrames.get(session.id) : undefined;
      if (session !== undefined && buffered !== undefined) {
        pendingFrames.delete(session.id);
        for (const item of buffered) {
          emitFrame(session, item.frame);
          item.onEmit?.();
        }
      }
      if (session !== undefined && session.id === "sess-team") scheduleTeamPreview(session);
      return Promise.resolve({ ok: true, count: buffered?.length ?? 0 });
    },
    /** 关闭当前会话 relay：置空代际＝后续事件进入缓冲（重开后重放）。 */
    close: (input: { sessionId: string }) => {
      const session = sessions.get(input.sessionId);
      if (session !== undefined) session.streamId = null;
      return Promise.resolve({ ok: true });
    },
    /** 外链白名单（仅 http/https/mailto 由页面预检；桩直接确认）。 */
    openExternal: (_url: string): Promise<StubResult> => Promise.resolve({ status: 200, body: { ok: true } }),
    /** 侧栏两组列表（US-CLI-16）：main 返回 {status, ...view}（by_session/spaces 在顶层）。 */
    lookupSessions: (ids: string[]) => Promise.resolve({ status: 200, body: { sessions: ids.filter((id) => id === "sess-gw").map((id) => ({ session_id: id, agent_id: "agent-1", title: "季度会议纪要" })) } }),
    listSessions: () => {
      if (qaState === "empty") return Promise.resolve({ status: 200, by_session: [], spaces: [] });
      const bySession = [...sessions.values()]
        .filter((session) => session.id !== "sess-perm")
        .map((session) => ({
          session_id: session.id, agent_id: session.agentId, name: session.name,
          updated_at: "2026-11-24T09:30:00Z", ...previewSidebarStatus(session),
          model: session.modelId,
        }));
      const spaces = [{
        space_id: "sp-normal-1", name: "公文整理", icon: "doc", color: "seal",
        sessions: [...sessions.values()]
          .filter((session) => session.id === "sess-perm")
          .map((session) => ({
            session_id: session.id, agent_id: session.agentId, name: session.name,
            updated_at: "2026-11-24T09:10:00Z", ...previewSidebarStatus(session), model: session.modelId,
          })),
      }];
      return Promise.resolve({ status: 200, by_session: bySession, spaces });
    },
    /** 会话状态通道桩（D5 走查）：订阅后立即下发一次全量快照。 */
    startSessionStatus: (_accountId: string) => {
      setTimeout(() => {
        const event: SessionStatusEvent = {
          type: "sessions_snapshot",
          sessions: previewSessionStatusItems(),
        };
        previewStatusListeners.forEach((listener) => listener(event));
      }, 0);
      return Promise.resolve({ ok: true });
    },
    stopSessionStatus: (_accountId: string) => Promise.resolve({ ok: true }),
    onSessionStatus: (listener: (event: SessionStatusEvent) => void) => {
      previewStatusListeners.add(listener);
      return () => previewStatusListeners.delete(listener);
    },
    onSessionNotice: (listener: (notice: SessionNotice) => void) => {
      previewNoticeListeners.add(listener);
      return () => previewNoticeListeners.delete(listener);
    },
    onSessionOpen: () => () => {},
    getSessionRead: (_accountId: string) => Promise.resolve({
      ok: true, read_positions: { ...previewReadPositions },
    }),
    markSessionRead: (_accountId: string, sessionId: string, replyId: string) => {
      previewReadPositions[sessionId] = replyId;
      return Promise.resolve({ ok: true });
    },
    /** 安全事件订阅：注册 listener 返回退订函数（信封＝StreamEnvelope）。 */
    onStream: (listener: StreamListener) => {
      chatListeners.add(listener);
      return () => chatListeners.delete(listener);
    },
    /** 当前会话官方团队详情（阶段 C6 走查；无团队返回 team:null）。 */
    team: (sessionId: string): Promise<StubResult> =>
      Promise.resolve({ status: 200, body: { team: previewTeams.get(sessionId) ?? null } }),
    /** 附属订阅事件（成员历史种子与实时安全事件）。 */
    onSubagentEvent: (listener: SubagentListener) => {
      subagentListeners.add(listener);
      return () => subagentListeners.delete(listener);
    },
  },
  // —— 附件域（Task 9 形制；页面全为可选链调用，桩给空安全面）——
  attachments: {
    setOwner: () => Promise.resolve({ status: 200, body: { ok: true } }),
    clearOwner: () => Promise.resolve({ status: 200, body: { ok: true } }),
    pick: () => Promise.resolve({ status: 200, body: { canceled: true, attachment: null } }),
    list: () => Promise.resolve({ status: 200, body: { attachments: [] } }),
    validate: (attachmentId: string) => Promise.resolve({ status: 404, body: { attachment: null, detail: `附件不存在：${attachmentId}` } }),
    remove: () => Promise.resolve({ status: 200, body: { ok: true, attachments: [] } }),
    cleanupOwner: () => Promise.resolve({ status: 200, body: { ok: true } }),
    confirmAdd: () => Promise.resolve({ status: 200, body: { ok: true, attachments: [] } }),
    preview: () => Promise.resolve({ status: 404, body: { detail: "附件不存在" } }),
    confirmPreview: () => Promise.resolve({ status: 404, body: { detail: "附件不存在" } }),
    closePreview: () => Promise.resolve({ status: 200, body: { ok: true } }),
    openSystem: () => Promise.resolve({ status: 404, body: { detail: "附件不存在" } }),
    confirmSystemOpen: () => Promise.resolve({ status: 404, body: { detail: "附件不存在" } }),
    grantPreviewNetwork: () => Promise.resolve({ status: 200, body: { ok: false, code: "ATTACHMENT_PREVIEW_DENIED" } }),
    onChanged: () => () => {},
  },
  capabilities: {
    market: () =>
      qaDelayed(qaState === "empty" ? { items: [] } : {
        items: [
          {
            capability_id: "skillaaaa222",
            kind: "skill",
            display_name: "公文整理",
            summary: "会议纪要待办提取与通知口径改写",
            publisher: "政务整理组",
            category_code: "product-design",
            versions: [{ version: "1.2.0", archive_sha256: "stub" }],
          },
          {
            capability_id: "pluginbbbb333",
            kind: "plugin",
            display_name: "档案材料批量预检工具",
            summary: "对批量档案材料进行结构检查、缺失项提示与版本比对，适用于集中整理前的质量复核。",
            publisher: "文档工程组",
            category_code: "engineering",
            versions: [{ version: "2.0.1", archive_sha256: "stub" }],
          },
        ],
      }),
    marketCategories: (kind: string) =>
      ok({
        categories: kind === "connector" ? [] : [
          { code: "product-design", label: "产品设计", sort_order: 1 },
          { code: "engineering", label: "技术工程", sort_order: 2 },
          { code: "gaming", label: "游戏空间", sort_order: 3 },
          { code: "data-ai", label: "数据智能", sort_order: 4 },
          { code: "marketing", label: "营销增长", sort_order: 5 },
          { code: "content", label: "内容创作", sort_order: 6 },
          { code: "sales", label: "销售商务", sort_order: 7 },
          { code: "finance", label: "金融投资", sort_order: 8 },
          { code: "operations", label: "运营人力", sort_order: 9 },
          { code: "quality", label: "项目质量", sort_order: 10 },
          { code: "legal", label: "法务安全", sort_order: 11 },
          { code: "education", label: "教育学习", sort_order: 12 },
          { code: "other", label: "其他", sort_order: 13 },
        ],
      }),
    installed: () => qaDelayed(qaState === "empty"
      ? { capabilities: [] }
      : { capabilities: [installedCapabilitySeed] }),
    install: () => ok({}),
    uninstall: () => ok({}),
    setEnabled: () => ok({}),
    iconDataUrl: () => Promise.resolve(null),
    secrets: {
      list: () => ok({ connectors: [] }),
      set: () => ok({ status: "configured" }),
      revoke: () => ok({ status: "missing" }),
    },
  },
  experts: {
    market: () =>
      qaDelayed(qaState === "empty" ? { items: [] } : {
        items: [
          { expert_id: "expertaaaa222", name: "公文专家", definition_version: 3, summary: "政务公文口径", capability_ids: ["skillaaaa222"], authorization_statuses: [{ state: "authorized" }] },
          { expert_id: "expertaaaa333", name: "会议纪要专家", definition_version: 2, summary: "会议纪要与待办整理", capability_ids: ["skillaaaa222"], authorization_statuses: [{ state: "authorized" }] },
        ],
      }),
    installed: () => qaDelayed(qaState === "empty"
      ? { experts: [] }
      : { experts: [installedExpertSeed] }),
    install: () => ok({}),
    uninstall: () => ok({}),
    versionCheck: () => ok({ changes: [] }),
  },
  kb: {
    list: () => qaDelayed(qaState === "empty" ? { kbs: [] } : { kbs: [
      { kb_id: "kb1", name: "公文模板库", description: "整理常用公文模板与写作口径，方便随时查阅", doc_count: 2, created_at: "2026-12-20T09:00:00Z", updated_at: "2026-12-24T09:30:00Z", state: "idle" },
    ] }),
    create: () => ok({ kb_id: "kb-new", name: "新建知识库", description: "" }),
    createReadiness: () => Promise.resolve({ ready: true }),
    update: () => ok({ kb_id: "kb1", name: "公文模板库", description: "整理常用公文模板与写作口径，方便随时查阅", created_at: "2026-12-20T09:00:00Z" }),
    docs: () => ok({ docs: [
      { doc_id: "doc-1", filename: "政务公文写作规范.md", size: 2048, content_type: "text/markdown", state: "ready", error_code: null, error_detail: null, summary: "汇总公文标题、正文层次与落款格式的写作规范，便于整理时对照口径。", created_at: "2026-12-24T09:00:00Z", updated_at: "2026-12-24T09:00:00Z" },
      { doc_id: "doc-2", filename: "历史档案扫描样本.pdf", size: 4096, content_type: "application/pdf", state: "failed", error_code: "unreadable", error_detail: "扫描件缺少可读取的文字层", summary: "", created_at: "2026-12-24T09:10:00Z", updated_at: "2026-12-24T09:10:00Z" },
    ] }),
    listSpaces: () => ok({ spaces: [
      { space_id: "sp-normal-1", name: "公文整理" },
    ] }),
    disclosure: () => ok({ outbound: "文档中的文字片段和文档名，以及你在对话中提出的问题", target_service: "平台的文档处理服务", cost: "按用量计费，从积分中扣除", file_count: 1, requires_confirmation: true }),
    importDocs: () => ok({ runs: [] }),
    remove: () => ok({ kb_id: "kb1", removed_docs: 0 }),
    removeDoc: () => ok({ doc_id: "doc-1" }),
    docText: () => ok({
      text: [
        "政务公文写作规范（节选）",
        "",
        "一、标题",
        "标题应当准确概括公文主要内容，采用「发文机关＋事由＋文种」结构，不加标点。",
        "",
        "二、正文",
        "1. 正文层次序数依次为「一、」「（一）」「1.」「（1）」。",
        "2. 涉及数字、日期、机构名称时与来文保持一致。",
        "3. 引用附件时在句末注明附件名称与序号。",
        "",
        "三、落款",
        "成文日期用阿拉伯数字标注年月日，加盖发文机关印章。",
      ].join("\n"),
      text_size: 204,
    }),
    retryDoc: () => ok({ doc_id: "doc-retry", state: "processing" }),
    supportedTypes: () => ok({ media_types: ["text/markdown", "text/plain", "application/pdf"], extensions: [".md", ".txt", ".pdf"] }),
    download: () => Promise.resolve({ saved: true, path: "/tmp/preview-doc.md", canceled: false }),
    previewDoc: () => Promise.resolve({ url: "uwork-kb-doc://doc/kb1/doc-1?session=preview", expires_at: "2030-01-01T00:00:00Z" }),
    openDocExternally: () => ok({ ok: true }),
  },
  // 定时任务域（内核 /v1/automation 面；走查种子数据）
  automation: {
    list: (includeDeleted?: boolean) => ok({
      tasks: includeDeleted === true
        ? [{
          id: "task-deleted", name: "已删除的周报", prompt: "请整理本周完成事项与下周计划。",
          schedule: { type: "calendar", cron: "0 17 * * 5" }, schedule_text: "每周周五 17:00",
          space_id: "sp-normal-1", enabled: false, revision: 2, next_due_at: null,
          model_id: null, expires_at: null, output_mode: "new_session", unattended: true,
          created_at: "2026-12-20T09:00:00Z", updated_at: "2026-12-28T09:00:00Z",
        }]
        : [{
          id: "task-news", name: "每日 AI 新闻推送", prompt: "请汇总过去 24 小时内人工智能行业的重要新闻，整理成 5 条要点。",
          schedule: { type: "calendar", cron: "0 9 * * *" }, schedule_text: "每天 09:00",
          space_id: "sp-normal-1", enabled: true, revision: 1, next_due_at: "2026-12-31T01:00:00Z",
          model_id: null, expires_at: null, output_mode: "new_session", unattended: true,
          created_at: "2026-12-24T09:00:00Z", updated_at: "2026-12-24T09:00:00Z",
        }, {
          id: "task-report", name: "每周工作周报", prompt: "请根据我本周在工作空间里的文档和记录整理一份工作周报。",
          schedule: { type: "calendar", cron: "0 17 * * 5" }, schedule_text: "每周周五 17:00",
          space_id: "sp-normal-1", enabled: false, revision: 1, next_due_at: null,
          model_id: null, expires_at: "2026-12-29T16:00:00Z", output_mode: "new_session", unattended: true,
          created_at: "2026-12-25T09:00:00Z", updated_at: "2026-12-25T09:00:00Z",
        }],
    }),
    create: () => ok({}),
    update: () => ok({}),
    remove: () => Promise.resolve({ status: 204, body: {} }),
    occurrences: () => ok({
      occurrences: [
        {
          id: "occ-1", task_id: "task-news", task_name: "每日 AI 新闻推送", task_deleted: false,
          trigger_type: "scheduled", planned_at: "2026-12-30T01:00:00Z",
          started_at: "2026-12-30T01:00:05Z", finished_at: "2026-12-30T01:01:25Z",
          status: "done", session_id: "sess-preview", rerun_of: null, missed_count: 0,
          covered_from: null, covered_through: null,
          report: { status: "done", queued_ms: 5000, credits_consumed: 12, summary: "已汇总 5 条要点" },
        },
        {
          id: "occ-2", task_id: "task-news", task_name: "每日 AI 新闻推送", task_deleted: false,
          trigger_type: "reconciliation", planned_at: "2026-12-29T01:00:00Z",
          started_at: null, finished_at: null, status: "missed", session_id: null,
          rerun_of: null, missed_count: 2, covered_from: "2026-12-28T01:00:00Z",
          covered_through: "2026-12-29T01:00:00Z", report: null,
        },
      ],
      total: 2,
      next_cursor: null,
    }),
    rerun: () => ok({}),
    getKeepAwake: () => ok({ keep_awake: true }),
    setKeepAwake: (enabled: boolean) => ok({ keep_awake: enabled }),
    templates: () => ok({
      templates: [
        { id: "daily-ai-news", title: "每日 AI 新闻推送", description: "每天早上汇总人工智能行业要闻", icon: "news", default_schedule: { type: "calendar", cron: "0 9 * * *" }, default_schedule_text: "每天 09:00", default_prompt: "请汇总过去 24 小时内人工智能行业的重要新闻。" },
        { id: "weekly-work-report", title: "每周工作周报", description: "每周五整理本周工作周报", icon: "doc", default_schedule: { type: "calendar", cron: "0 17 * * 5" }, default_schedule_text: "每周周五 17:00", default_prompt: "请整理一份本周工作周报。" },
        { id: "health-checkup", title: "体检预约提醒", description: "提醒我预约年度体检", icon: "hospital", default_schedule: null, default_schedule_text: "", default_prompt: "请提醒我预约年度体检。" },
      ],
    }),
  },
};

(window as unknown as { uwork: unknown }).uwork = stub;
authStore.set(guest ? null : { accountId: "rz5smlrf7xcn", email: "preview@example.com", sessionPersistence: "encrypted" });
// recovery 走真实启动顺序（idle→restoring→unavailable），避免先落路由把 ?qa 查询串冲掉
authStore.setRestoreStatus(recovery ? "idle" : guest ? "logged_out" : "restored");

await import("../src/renderer/src/main.tsx");

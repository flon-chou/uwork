import type { CreateOrderInput, OrderView, PublicPlanView } from "../src/renderer/src/api";
import { authStore } from "../src/renderer/src/authStore";
import { normalizeStreamEvent, type StreamEvent } from "../src/shared/chat-events";
import type { SubscriptionView } from "../src/renderer/src/subscription";

// 视觉走查桩桥：种子数据驱动真实页面渲染（dev 专用，不进产品构建）
const ok = (body: unknown) => Promise.resolve({ status: 200, body });

type Listener = (sessionId: string, event: StreamEvent) => void;
const listeners = new Set<Listener>();
const emit = (sessionId: string, frame: Record<string, unknown>) => {
  const event = normalizeStreamEvent(frame);
  if (event !== null) listeners.forEach((fn) => fn(sessionId, event));
};

// 桩持久化：只记住明度选择（模拟 settings.device.json；跨文档重载保留）
let appearanceMode = localStorage.getItem("uw-qa-mode") ?? "light";
const qaFlags = new URLSearchParams(location.search);
const qaState = qaFlags.get("qa");
const guest = qaState === "guest";
const collapsed = qaState === "collapsed";
const qaResult = (body: unknown, emptyBody: unknown = body) => qaState === "error"
  ? new Promise((_, reject) => setTimeout(() => reject(new Error("界面审计模拟读取失败")), 600))
  : qaState === "empty"
    ? Promise.resolve({ status: 200, body: emptyBody })
    : ok(body);
const qaDelayed = (body: unknown) => qaState === "loading"
  ? new Promise((resolve) => setTimeout(() => resolve({ status: 200, body }), 1200))
  : qaResult(body);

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
const orderPolls = new Map<string, number>();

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

function replyScript(sessionId: string, agentId = "agent-stub") {
  const replyId = `reply-${sessionId}`;
  const steps: Array<[number, Record<string, unknown>]> = [
    [50, { type: "REPLY_START", reply_id: replyId, name: agentId }],
    [300, { type: "THINKING_BLOCK_DELTA", reply_id: replyId, block_id: "th1", delta: "先识别文种与行文方向。" }],
    [700, { type: "TOOL_CALL_START", reply_id: replyId, tool_call_id: "t1", tool_call_name: "Read" }],
    [900, { type: "TOOL_CALL_END", reply_id: replyId, tool_call_id: "t1" }],
    [1100, { type: "TEXT_BLOCK_START", reply_id: replyId, block_id: "b1" }],
    [1200, { type: "TEXT_BLOCK_DELTA", reply_id: replyId, block_id: "b1", delta: "已按公文口径整理完成：" }],
    [1500, { type: "TEXT_BLOCK_DELTA", reply_id: replyId, block_id: "b1", delta: "一、待办事项共 3 项；二、通知正文已改写为正式口径。" }],
    [1900, { type: "REPLY_END", reply_id: replyId, finished_reason: "completed" }],
  ];
  steps.forEach(([delay, event]) => setTimeout(() => emit(sessionId, event), delay));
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
    restore: () => Promise.resolve(guest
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
      { lot_id: "lot-trial", source: "trial", remaining: 28.5, expires_at: "2026-12-31", plan_snapshot_id: "snap-trial" },
      { lot_id: "lot-renewal", source: "renewal", remaining: 50, expires_at: "2027-01-01", plan_snapshot_id: "snap-old" },
      { lot_id: "lot-resource", source: "purchase", remaining: 50, expires_at: "2027-11-24", plan_snapshot_id: null },
    ] }),
    pricing: () => ok({
      rate_version: 3, generated_at: "2026-11-24T00:00:00Z",
      models: [
        { model_id: "model-a", provider: "gateway", rate_version: 3, effective_from: "2026-11-01T00:00:00Z", effective_to: null,
          input_credits_per_ktok: "2.1", output_credits_per_ktok: "8.4", cache_read_credits_per_ktok: "0.21", cache_write_credits_per_ktok: "0.42",
          min_charge_credits: "0.1", cache_in_prompt_tokens: true, reference_price_credits_per_ktok: 3.675,
          time_bands: [{ id: "band-1", band_start: "00:00", band_end: "08:00", weekdays: [0,1,2,3,4,5,6], pricing_mode: "multiplier", multiplier: 0.5, input_credits_per_ktok: null, output_credits_per_ktok: null, cache_read_credits_per_ktok: null, cache_write_credits_per_ktok: null, rate_version: 3, effective_from: "2026-11-01T00:00:00Z", effective_to: null }] },
        { model_id: "model-b", provider: "gateway", rate_version: 3, effective_from: "2026-11-01T00:00:00Z", effective_to: null,
          input_credits_per_ktok: "0.21", output_credits_per_ktok: "0.84", cache_read_credits_per_ktok: "0.021", cache_write_credits_per_ktok: "0.042",
          min_charge_credits: "0.05", cache_in_prompt_tokens: false, reference_price_credits_per_ktok: 0.3675, time_bands: [] },
      ],
      upcoming: [{ model_id: "model-a", rate_version: 4, effective_from: "2026-12-01T00:00:00Z",
        old_price: { input_credits_per_ktok: "2.1", output_credits_per_ktok: "8.4", cache_read_credits_per_ktok: "0.21", cache_write_credits_per_ktok: "0.42", min_charge_credits: "0.1" },
        new_price: { input_credits_per_ktok: "2.5", output_credits_per_ktok: "9.0", cache_read_credits_per_ktok: "0.25", cache_write_credits_per_ktok: "0.5", min_charge_credits: "0.1" } }],
    }),
    plans: () => qaDelayed(qaState === "empty" ? [] : publicPlans),
    createOrder: createPreviewOrder,
    getOrder: getPreviewOrder,
    subscription: () => qaDelayed(qaState === "empty" ? null : subscription),
    setAutoRenew: () => ok({}),
    cancelSubscription: () => ok({}),
    ledger: (page: number, size: number) => {
      const items = Array.from({ length: 45 }, (_, index) => ({
        occurred_at: `2026-11-${String(24 - Math.floor(index / 2)).padStart(2, "0")}T${String(13 - index % 6).padStart(2, "0")}:40:00Z`,
        type: index % 5 === 0 ? "grant" : index % 7 === 0 ? "expire" : "consume",
        credits: index % 5 === 0 ? "2000.0000" : `${(12.51 + index).toFixed(4)}`,
        lot_id: index % 5 === 0 ? "lot-trial" : null,
        ref_type: index % 5 === 0 ? "order" : index % 7 === 0 ? "lot" : "session",
        ref_id: index % 5 === 0 ? `order-${index}` : index % 7 === 0 ? "lot-trial" : `sess-${index}`,
        precision: index % 3 === 0 ? "estimated" : "final",
      }));
      return ok({ page, size, total: items.length, items: items.slice(page * size, (page + 1) * size) });
    },
  },
  settings: {
    getAppearance: () => Promise.resolve({ mode: appearanceMode }),
    setAppearance: (mode: string) => {
      appearanceMode = mode;
      localStorage.setItem("uw-qa-mode", mode);
      return Promise.resolve({ mode });
    },
    models: () => Promise.resolve({ overlay_available: true, models: [
      { model_id: "model-a", model_class: "openai_chat", label: "公文模型 A", status: "active", context_size: 128000, output_size: 8192, supports_thinking: false, thinking_forced: false, budget_only: false, is_available: true, unavailable_reason: null, display_group: "推荐", sort_order: 0, default_level: "off", default_window_tokens: 102400, level_map: {}, thinking_ineffective_risk: false, price: { rate_version: 3, input_credits_per_ktok: "2.1", output_credits_per_ktok: "8.4" }, slider_bounds: [38400, 115200], level_labels: {}, has_official_card: true },
      { model_id: "model-b", model_class: "openai_chat", label: "长文模型 B", status: "active", context_size: 200000, output_size: 8192, supports_thinking: true, thinking_forced: false, budget_only: false, is_available: true, unavailable_reason: null, display_group: "推荐", sort_order: 1, default_level: "medium", default_window_tokens: 102400, level_map: {}, thinking_ineffective_risk: false, price: { rate_version: 3, input_credits_per_ktok: "0.21", output_credits_per_ktok: "0.84" }, slider_bounds: [50000, 160000], level_labels: { off: "关", low: "低 · 4K", medium: "中 · 8K", high: "高 · 16K", max: "最高 · 32K" }, has_official_card: true },
    ] }),
    preferences: () => Promise.resolve({ status: 200, pref_version: 1, defaults: {}, overrides: {} }),
    savePreferences: () => Promise.resolve({ status: 200, body: {} }),
    getLastModel: () => Promise.resolve({ model_id: "model-a" }),
    setLastModel: () => Promise.resolve({ ok: true }),
    getSidebarCollapsed: () => Promise.resolve({ collapsed }),
    setSidebarCollapsed: (value: boolean) => Promise.resolve({ collapsed: value }),
  },
  updater: {
    status: () => Promise.resolve({ version: "0.1.0", channel: "stable" }),
    checkNow: () => Promise.resolve({ status: "up-to-date" }),
    download: () => Promise.resolve({ status: "rejected", reason: "无更新源" }),
    installConfirmed: () => Promise.resolve({ status: "no-pending" }),
    onEvent: () => () => {},
  },
  migration: {
    hint: () => Promise.resolve({ legacy_detected: true, hint_dismissed: false }),
    dismissHint: () => Promise.resolve({ dismissed: true }),
    scan: () => ok({ items: [
      { id: "legacy-skill-1", kind: "skill", legacy_path: "~/.workdeck/skills/公文整理", display_name: "公文整理", compatible: true, reason: "", market_hint: "" },
      { id: "legacy-connector-1", kind: "connector", legacy_path: "~/.workdeck/connectors/文档连接器", display_name: "文档连接器", compatible: true, reason: "", market_hint: "" },
    ], reinstall: [{ legacy_path: "~/.workdeck/skills/旧检索", reason: "接口已变更", market_hint: "能力市场" }], skipped_residue: [] }),
    import: () => ok({ imported: [{ capability_id: "migrated-1", legacy_path: "~/.workdeck/skills/公文整理", display_name: "公文整理", badge: "自旧版本导入" }], reinstall: [], skipped: [], failed: [] }),
  },
  workspace: {
    list: () =>
      ok({
        spaces: [
          { id: "sp-default-1", name: "默认会话空间", kind: "default", status: "active", default_session_id: "sess-stub", icon: null, color: null, updated_at: "2026-11-24T09:30:00Z" },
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
    memories: () =>
      ok({
        memories: [
          { id: "m1", kind: "digest", title: "会议纪要要点", content: "待办 3 项；责任处室已标注；期限本周五。", updated_at: "2026-11-23 09:30:00" },
        ],
      }),
    deleteMemory: () => ok({}),
    dream: () => ok({ ran: true }),
  },
  chat: {
    prepareDraft: (options?: { spaceId?: string; modelId?: string }) =>
      Promise.resolve({ status: 200, ...options }),
    ensureSession: (input: { draftId: string; spaceId?: string; modelId: string }) =>
      Promise.resolve({ status: 200, session_id: "sess-stub", agent_id: "agent-stub" }),
    modelConfig: (modelId: string) => Promise.resolve({ status: 200, body: {
      config: { type: "uwork_gateway_credential", credential_id: "cred-stub", model: modelId, parameters: {} },
    } }),
    setModel: () => Promise.resolve({ status: 200, body: {
      status: "applied", message: "切换成功，下一轮开始生效", effective: { model: "model-a" },
    } }),
    open: () => Promise.resolve({ ok: true }),
    close: () => Promise.resolve({ ok: true }),
    history: () => Promise.resolve({ status: 200, body: {
      messages: [
        { id: "m1", role: "user", content: "请整理这份会议纪要，并列出待办事项与责任处室。" },
        { id: "m2", role: "assistant", content: [
          { type: "thinking", thinking: "先识别文种、责任主体与时间要求，再按公文口径改写。", finished_at: "2026-11-24T09:31:00Z" },
          { type: "tool_call", id: "t1", name: "Read", input: "{\"file_path\":\"/公文/会议纪要.md\"}", state: "success" },
          { type: "tool_result", id: "t1", name: "Read", output: [{ type: "text", text: "已读取会议纪要，共 3 项待办。" }], state: "success" },
          { type: "text", text: "## 会议纪要整理结果\n\n1. **政策口径核对**：综合处本周五前完成。\n2. **材料修订**：文档处同步更新附件。\n3. **归档入库**：办公室下周完成归档。\n\n> 本回复仅用于界面走查，不代表真实模型输出。" },
        ] },
        ...Array.from({ length: 10 }, (_, index) => [
          { id: `u-${index}`, role: "user", content: `请补充第 ${index + 1} 条材料的整理口径。` },
          { id: `a-${index}`, role: "assistant", content: [
            { type: "text", text: `### 材料 ${index + 1}\n\n已按政务文档结构整理为“基本情况—主要问题—下一步安排”三段式。\n\n- 责任主体：综合处\n- 完成时限：本周五前\n- 需补充附件：原始记录与 revised 稿\n\n${"长文本用于验证阅读区滚动跟随与上翻不被拽回。".repeat(6)}` },
          ] },
        ]).flat(),
      ],
      event_cursor: null, is_running: false, has_more: false, model_id: "model-a",
    } }),
    send: (input: { sessionId?: string; draftId?: string }) => {
      replyScript(input.sessionId ?? input.draftId ?? "sess-stub", "agent-stub");
      return ok({ session_id: input.sessionId ?? "sess-stub", agent_id: "agent-stub", bind_status: 200 });
    },
    interrupt: () => ok({ settled: true }),
    onEvent: (fn: Listener) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    listSessions: () =>
      Promise.resolve({
        status: 200,
        by_session: [
          { session_id: "sess-stub", agent_id: "agent-stub", name: "省厅季度工作会议材料整理与待办跟踪", updated_at: "2026-11-24T09:30:00Z", status: "idle", model: "model-a" },
          { session_id: "sess-d2", agent_id: "agent-stub", name: "通知口径改写", updated_at: "2026-11-24T09:20:00Z", status: "running", model: "model-a" },
        ],
        spaces: [{
          space_id: "sp-normal-1", name: "公文整理", icon: "doc", color: "seal", sessions: [
            { session_id: "sess-w1", agent_id: "agent-stub", name: "等待工具确认", updated_at: "2026-11-24T09:10:00Z", status: "awaiting_confirmation", model: "model-a" },
            { session_id: "sess-w2", agent_id: "agent-stub", name: "处室周报合并", updated_at: "2026-11-24T09:00:00Z", status: "idle", model: "model-a" },
          ],
        }],
      }),
  },
  capabilities: {
    market: () =>
      ok({
        items: [
          {
            capability_id: "skillaaaa222",
            kind: "skill",
            display_name: "公文整理",
            summary: "会议纪要待办提取与通知口径改写",
            publisher: "政务整理组",
            versions: [{ version: "1.2.0", archive_sha256: "stub" }],
          },
          {
            capability_id: "pluginbbbb333",
            kind: "plugin",
            display_name: "档案材料批量预检工具",
            summary: "对批量档案材料进行结构检查、缺失项提示与版本比对，适用于集中整理前的质量复核。",
            publisher: "文档工程组",
            versions: [{ version: "2.0.1", archive_sha256: "stub" }],
          },
        ],
      }),
    installed: () => qaDelayed(qaState === "empty"
      ? { capabilities: [] }
      : { capabilities: [installedCapabilitySeed] }),
    install: () => ok({}),
    uninstall: () => ok({}),
  },
  experts: {
    market: () =>
      ok({
        items: [
          { expert_id: "expertaaaa222", name: "公文专家", definition_version: 3, summary: "政务公文口径", capability_ids: ["skillaaaa222"], authorization_statuses: [{ state: "authorized" }] },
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
    list: () => ok({ kbs: [
      { kb_id: "kb1", name: "公文模板库", embedding_model: "text-embedding-3-small", dimensions: 1536, collection: "kb1", doc_count: 2, index_status: "ready" },
    ] }),
    docs: () => ok({ docs: [
      { doc_id: "doc-1", filename: "政务公文写作规范.md", status: "ready", error: null, chunks: 18 },
      { doc_id: "doc-2", filename: "历史档案扫描样本.pdf", status: "error", error: "文档解析服务暂不可用", chunks: 0 },
    ] }),
    create: () => ok({}),
    disclosure: () => ok({ outbound: "文档分块文本片段与后续检索查询文本", target_service: "云嵌入服务", cost: "嵌入调用按 token 计费", file_count: 0, requires_confirmation: true }),
    importDocs: () => ok({ runs: [] }),
    remove: () => ok({}),
    rebuild: () => ok({ runs: [] }),
  },
};

(window as unknown as { uwork: unknown }).uwork = stub;
authStore.set(guest ? null : { accountId: "rz5smlrf7xcn", email: "preview@example.com", sessionPersistence: "encrypted" });
authStore.setRestoreStatus(guest ? "logged_out" : "restored");

await import("../src/renderer/src/main.tsx");
import type { CreateOrderInput, OrderView, PublicPlanView } from "../src/renderer/src/api";
import type { SubscriptionView } from "../src/renderer/src/subscription";

// 视觉走查桩桥：种子数据驱动真实页面渲染（dev 专用，不进产品构建）
const ok = (body: unknown) => Promise.resolve({ status: 200, body });

type Listener = (sessionId: string, event: Record<string, unknown>) => void;
const listeners = new Set<Listener>();
const emit = (sessionId: string, event: Record<string, unknown>) => {
  listeners.forEach((fn) => fn(sessionId, event));
};

// 桩持久化：只记住明度选择（模拟 settings.device.json；跨文档重载保留）
let appearanceMode = localStorage.getItem("uw-qa-mode") ?? "light";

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
    [700, { type: "TOOL_CALL_START", reply_id: replyId, tool_call_id: "t1", raw: { name: "Read" } }],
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
    restore: () => Promise.resolve({ account: { account_id: "rz5smlrf7xcn", email: "flonchou@163.com" }, restore_status: "restored" }),
    getLastAccount: () => Promise.resolve({ email: "flonchou@163.com" }),
    logout: () => Promise.resolve({ logged_out: true, remote_confirmed: true }),
    reset: () => ok({}),
    resetConfirm: () => ok({}),
  },
  app: { dataRoot: () => Promise.resolve("/Users/flonchou/.uwork-dev") },
  invite: { registerInvited: () => ok({}), accept: () => ok({}), onToken: () => () => {} },
  org: {
    me: () => ok({ organization: { id: "org1", name: "省办公厅文档处", status: "active" }, role: "admin", organization_id: "org1" }),
    detail: () => ok({ organization: { name: "省办公厅文档处" }, seats: { total: 10, active_used: 3, pending_invitations: 1 }, quota: { used: 3200, limit: 10000 }, models: ["glm-5.2", "kimi-k3"], spaces: [] }),
    spaces: () => ok({ spaces: [] }),
    createSpace: () => ok({}),
    leave: () => ok({}),
  },
  billing: {
    balance: () => ok({ account_id: "rz5smlrf7xcn", balance: 128.5, lots: [
      { lot_id: "lot-trial", source: "trial", remaining: 28.5, expires_at: "2026-12-31", plan_snapshot_id: "snap-trial" },
      { lot_id: "lot-renewal", source: "renewal", remaining: 50, expires_at: "2027-01-01", plan_snapshot_id: "snap-old" },
      { lot_id: "lot-resource", source: "purchase", remaining: 50, expires_at: "2027-11-24", plan_snapshot_id: null },
    ] }),
    pricing: () => ok({ models: [], upcoming: [] }),
    plans: () => ok(publicPlans),
    createOrder: createPreviewOrder,
    getOrder: getPreviewOrder,
    subscription: () => ok(subscription),
    setAutoRenew: () => ok({}),
    cancelSubscription: () => ok({}),
    ledger: () => ok({ page: 0, size: 20, total: 1, items: [{ occurred_at: "2026-11-23T13:40:00", type: "consume", credits: "12.51", lot_id: null, ref_type: "session", ref_id: "sess-stub", precision: "final" }] }),
  },
  settings: {
    getAppearance: () => Promise.resolve({ mode: appearanceMode }),
    setAppearance: (mode: string) => {
      appearanceMode = mode;
      localStorage.setItem("uw-qa-mode", mode);
      return Promise.resolve({ mode });
    },
    models: () => Promise.resolve({ overlay_available: true, models: [
      { model_id: "model-a", model_class: "openai_chat", label: "公文模型 A", status: "active", context_size: 128000, output_size: 8192, supports_thinking: false, thinking_forced: false, budget_only: false, is_available: true, unavailable_reason: null, display_group: "推荐", sort_order: 0, default_level: "off", default_window_ratio: 0.8, level_map: {}, thinking_ineffective_risk: false, price: null, slider_bounds: null, level_labels: {}, has_official_card: true },
      { model_id: "model-b", model_class: "openai_chat", label: "长文模型 B", status: "active", context_size: 200000, output_size: 8192, supports_thinking: true, thinking_forced: false, budget_only: false, is_available: true, unavailable_reason: null, display_group: "推荐", sort_order: 1, default_level: "medium", default_window_ratio: 0.8, level_map: {}, thinking_ineffective_risk: false, price: null, slider_bounds: null, level_labels: {}, has_official_card: true },
    ] }),
    getLastModel: () => Promise.resolve({ model_id: "model-a" }),
    setLastModel: () => Promise.resolve({ ok: true }),
    getSidebarCollapsed: () => Promise.resolve({ collapsed: false }),
    setSidebarCollapsed: () => Promise.resolve({ collapsed: false }),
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
    scan: () => ok({ items: [] }),
    import: () => ok({ imported: 0 }),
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
          { id: "f1", real_path: "/Users/flonchou/Documents/公文", alias: "公文夹", mode: "readwrite", is_primary: true, available: true },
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
    migrate: () => ok({}),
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
    open: (sessionId: string, agentId: string) => {
      replyScript(sessionId, agentId);
      return Promise.resolve({ ok: true });
    },
    close: () => Promise.resolve({ ok: true }),
    history: () => Promise.resolve({ status: 200, body: {
      messages: [], event_cursor: null, is_running: false, has_more: false, model_id: "model-a",
    } }),
    send: (input: { sessionId?: string; draftId?: string }) => {
      replyScript(input.sessionId ?? input.draftId ?? "sess-stub", "agent-stub");
      return ok({});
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
          { session_id: "sess-stub", agent_id: "agent-stub", name: "新会话草稿", updated_at: "2026-11-24T09:30:00Z", status: "idle", model: "model-a" },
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
        ],
      }),
    installed: () =>
      ok({ capabilities: [{ capability_id: "skillaaaa222", kind: "skill", display_name: "公文整理", version: "1.2.0", origin: "marketplace", status: "installed", directory: "stub/skillaaaa222" }] }),
    install: () => ok({}),
    uninstall: () => ok({}),
  },
  experts: {
    market: () =>
      ok({
        items: [
          { expert_id: "expertaaaa222", name: "公文专家", definition_version: "3", summary: "政务公文口径", capability_ids: ["skillaaaa222"], authorization_statuses: [{ state: "authorized" }] },
        ],
      }),
    installed: () =>
      ok({
        experts: [
          { expert_id: "expertaaaa222", name: "公文专家", definition_version: "3", status: "enabled", authorization_statuses: [{ state: "authorized" }], capability_ids: ["skillaaaa222"], bindings: [{ capability_id: "skillaaaa222" }] },
        ],
      }),
    install: () => ok({}),
    uninstall: () => ok({}),
    versionCheck: () => ok({ changes: [] }),
  },
  kb: {
    list: () =>
      Promise.resolve({
        kbs: [
          { kb_id: "kb1", name: "公文模板库", embedding_model: "text-embedding-3-small", dimensions: 1536, collection: "kb1", doc_count: 2, index_status: "ready" },
        ],
      }),
    docs: () => Promise.resolve({ docs: [] }),
    create: () => ok({}),
    disclosure: () => Promise.resolve({ outbound: "文档分块文本片段与后续检索查询文本", target_service: "云嵌入服务", cost: "嵌入调用按 token 计费", file_count: 0, requires_confirmation: true }),
    importDocs: () => ok({ runs: [] }),
    remove: () => ok({}),
    rebuild: () => Promise.resolve({ runs: [] }),
  },
};

(window as unknown as { uwork: unknown }).uwork = stub;

await import("../src/renderer/src/main.tsx");
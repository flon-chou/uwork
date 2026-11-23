// 视觉走查桩桥：种子数据驱动真实页面渲染（dev 专用，不进产品构建）
const ok = (body: unknown) => Promise.resolve({ status: 200, body });

type Listener = (sessionId: string, event: Record<string, unknown>) => void;
const listeners = new Set<Listener>();
const emit = (sessionId: string, event: Record<string, unknown>) => {
  listeners.forEach((fn) => fn(sessionId, event));
};

// 桩持久化：记住外观/皮肤选择（模拟 settings.device.json；跨文档重载保留）
let appearanceMode = localStorage.getItem("uw-qa-mode") ?? "light";
let skinId = localStorage.getItem("uw-qa-skin") ?? "default";

function replyScript(sessionId: string) {
  const steps: Array<[number, Record<string, unknown>]> = [
    [50, { kind: "reply_started" }],
    [300, { kind: "thinking", payload: { text: "先识别文种与行文方向，再套用对应模板。" } }],
    [700, { kind: "tool_call", payload: { name: "文档检索" } }],
    [1100, { kind: "text", payload: { text: "已按公文口径整理完成：" } }],
    [1500, { kind: "text", payload: { text: "一、待办事项共 3 项，责任处室与期限已标注；二、通知正文已改写为正式口径。" } }],
    [1900, { kind: "reply_finished" }],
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
    restore: () => Promise.resolve({ account: { account_id: "rz5smlrf7xcn", email: "flonchou@163.com" } }),
    logout: () => Promise.resolve({ logged_out: true, remote_confirmed: true }),
    reset: () => ok({}),
    resetConfirm: () => ok({}),
  },
  app: { dataRoot: () => Promise.resolve("/Users/flonchou/.uwork-dev") },
  invite: { registerInvited: () => ok({}), accept: () => ok({}), onToken: () => () => {} },
  org: {
    me: () => ok({ organization: { organization_id: "org1", name: "省办公厅文档处" }, role: "admin", organization_id: "org1" }),
    detail: () => ok({ organization: { name: "省办公厅文档处" }, quota: { used: 3200, limit: 10000 }, models: ["glm-5.2", "kimi-k3"], spaces: [] }),
    spaces: () => ok({ spaces: [] }),
    createSpace: () => ok({}),
    leave: () => ok({}),
  },
  billing: {
    balance: () => ok({ balance: "128.50", lots: [] }),
    pricing: () => ok({ models: [], upcoming: [] }),
    plans: () => Promise.resolve({ status: 200, body: [] }),
    createOrder: () => ok({}),
    getOrder: () => ok({}),
    subscription: () => Promise.resolve({ status: 404, body: { code: "SUBSCRIPTION_NOT_FOUND" } }),
    setAutoRenew: () => ok({}),
    cancelSubscription: () => ok({}),
    ledger: () => ok({ page: 0, size: 20, total: 1, items: [{ occurred_at: "2026-11-23T13:40:00", type: "consume", credits: "12.51", lot_id: null, ref_type: "session", ref_id: "sess-stub", precision: "final" }] }),
  },
  settings: {
    getAppearance: () => Promise.resolve({ mode: appearanceMode, theme: skinId }),
    setAppearance: (mode: string) => {
      appearanceMode = mode;
      localStorage.setItem("uw-qa-mode", mode);
      return Promise.resolve({ mode });
    },
    getTheme: () => Promise.resolve({ theme: skinId }),
    setTheme: (theme: string) => {
      skinId = theme;
      localStorage.setItem("uw-qa-skin", theme);
      return Promise.resolve({ theme });
    },
  },
  updater: {
    status: () => Promise.resolve({ version: "0.1.0", channel: "stable" }),
    checkNow: () => Promise.resolve({ status: "up-to-date" }),
    download: () => Promise.resolve({ status: "rejected", reason: "无更新源" }),
    installConfirmed: () => Promise.resolve({ status: "no-pending" }),
    onEvent: () => () => {},
  },
  migration: {
    hint: () => Promise.resolve({ legacy_detected: true }),
    scan: () => ok({ items: [] }),
    import: () => ok({ imported: 0 }),
  },
  workspace: {
    list: () =>
      ok({
        spaces: [
          { id: "sp-default-1", name: "默认会话空间", kind: "default", status: "active", default_session_id: "sess-stub" },
          { id: "sp-normal-1", name: "公文整理", kind: "normal", status: "active", default_session_id: null },
          { id: "sp-normal-2", name: "会议纪要专项", kind: "normal", status: "active", default_session_id: null },
        ],
      }),
    create: () => ok({}),
    rename: () => ok({}),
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
    enter: () => Promise.resolve({ status: 200, session_id: "sess-stub", agent_id: "agent-stub", created: false }),
    open: (sessionId: string) => {
      replyScript(sessionId);
      return Promise.resolve({ ok: true });
    },
    close: () => Promise.resolve({ ok: true }),
    send: (sessionId: string) => {
      replyScript(sessionId);
      return ok({});
    },
    interrupt: () => ok({ settled: true }),
    onEvent: (fn: Listener) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    // US-CLI-16 侧栏两组列表（走查种子：上组两个默认会话＋下组一个空间两会话）
    listSessions: () =>
      Promise.resolve({
        status: 200,
        by_session: [
          { session_id: "sess-stub", agent_id: "agent-stub", name: "默认空间 · 1（会话一）" },
          { session_id: "sess-d2", agent_id: "agent-stub", name: "通知口径改写" },
        ],
        spaces: [
          {
            space_id: "sp-normal-1",
            name: "公文整理",
            sessions: [
              { session_id: "sess-w1", agent_id: "agent-stub", name: "季度总结素材汇编" },
              { session_id: "sess-w2", agent_id: "agent-stub", name: "处室周报合并" },
            ],
          },
        ],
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
      ok({ capabilities: [{ capability_id: "skillaaaa222", display_name: "公文整理", version: "1.2.0", source: "market", enabled: true }] }),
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
    import: () => ok({}),
    delete: () => ok({}),
    reindex: () => ok({}),
    disclosure: () => ok({}),
  },
};

(window as unknown as { uwork: unknown }).uwork = stub;

await import("../src/renderer/src/main.tsx");
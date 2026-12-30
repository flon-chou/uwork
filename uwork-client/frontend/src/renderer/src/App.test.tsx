// Q-4 测试基建冒烟：App 真渲染进 jsdom——preload 桥（window.uwork）打桩，
// restore 无持久会话 → 路由落登录页，antd 登录卡与邮箱密码表单真实渲染。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { authStore } from "./authStore";
import type { AuthCallResult } from "./api";

const ok = (body: AuthCallResult["body"]): Promise<AuthCallResult> => Promise.resolve({ status: 200, body });

/** jsdom 默认窗口宽 1024：停靠拖宽上限按 1440 口径验证（与 .uw-dock-surface max-width 同源）。 */
const setWindowWidth = (width: number): void => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
};

// 桩体按 api.ts 的 UworkBridge 全量签名构造（Window["uwork"]，ADR-022 消费方自持类型），防接口漂移
const uworkStub: Window["uwork"] = {
  auth: {
    getAuthConfig: () =>
      ok({
        version: 1,
        login_methods: { email_password: true, phone_password: false, wechat: false },
        registration: {
          email: true,
          open_registration: true,
          email_domain_allowlist: [],
          human_verification: "none",
        },
        login_page: { default_method: "email_password", method_order: ["email_password"] },
      }),
    requestCode: () => ok({}),
    register: () => ok({}),
    login: () => ok({}),
    restore: () => Promise.resolve({ account: null, restore_status: "logged_out" as const }),
    getLastAccount: () => Promise.resolve({ email: null }),
    logout: () => Promise.resolve({ logged_out: true, remote_confirmed: true }),
    reset: () => ok({}),
    resetConfirm: () => ok({}),
  },
  app: { dataRoot: () => Promise.resolve("/tmp/uwork") },
  invite: {
    registerInvited: () => ok({}),
    accept: () => ok({}),
    onToken: () => () => {},
  },
  org: {
    me: () => ok({}),
    detail: () => ok({}),
    spaces: () => ok({}),
    createSpace: () => ok({}),
    leave: () => ok({}),
  },
  billing: {
    balance: () => ok({ account_id: "account-a", balance: "0", lots: [] }),
    pricing: () => ok({ rate_version: 1, generated_at: "2026-11-24T00:00:00Z", models: [], upcoming: [] }),
    plans: () => Promise.resolve({ status: 200, body: [] as unknown as AuthCallResult["body"] }),
    createOrder: () => ok({}),
    getOrder: () => ok({}),
    // T-d02：个人订阅（空态 404 透传；开关/退订桩）
    subscription: () =>
      Promise.resolve({ status: 404, body: { code: "SUBSCRIPTION_NOT_FOUND" } } as AuthCallResult),
    setAutoRenew: () => ok({}),
    cancelSubscription: () => ok({}),
    ledger: () => ok({ page: 0, size: 20, total: 0, items: [] }),
  },
  settings: {
    getAppearance: () => Promise.resolve({ selection: "system" as const }),
    setAppearance: () => Promise.resolve({ selection: "system" as const, recovered: false }),
    models: () => Promise.resolve({ overlay_available: true, models: [] }),
    getLastModel: () => Promise.resolve({ model_id: null }),
    setLastModel: () => Promise.resolve({ ok: true }),
  },
  personalPreference: {
    get: () => ok({ enabled: true, content: "", max_chars: 2000, updated_at: null }),
    save: () => ok({ enabled: true, content: "", max_chars: 2000, updated_at: null }),
  },
  customModels: {
    list: () => Promise.resolve({ status: 200, body: { custom_models: [] } }),
    providers: () => Promise.resolve({ status: 200, body: { providers: [] } }),
    probe: () => Promise.resolve({ status: 200, body: { models: [] } }),
    create: () => ok({}),
    update: () => ok({}),
    remove: () => ok({}),
  },
  updater: {
    status: () => Promise.resolve({ version: "0.1.0", channel: "stable" }),
    checkNow: () => Promise.resolve({ status: "up-to-date" }),
    download: () => Promise.resolve({ status: "rejected", reason: "无更新源" }),
    installConfirmed: () => Promise.resolve({ status: "no-pending" }),
    onEvent: () => () => {},
  },
  // 阶段 5 T-a02/T-a03/T-a06：workspace 段加入桥签名（追加；类型完整性防接口漂移）
  workspace: {
    list: () => ok({ spaces: [] }),
    pickFolder: () => Promise.resolve({ canceled: true, path: null }),
    create: () => ok({}),
    update: () => ok({}),
    convertDefault: () => ok({}),
    archive: () => ok({}),
    listArchived: () => ok({ spaces: [] }),
    restore: () => ok({}),
    listArchivedSessions: () => ok({ archived: [] }),
    archiveSession: () => ok({}),
    restoreSession: () => ok({}),
    // Task 18：永久删除桥成员（新面必选，空态 stub 补形）
    deleteSession: () => ok({}),
    deleteSpace: () => ok({}),
    folders: () => ok({ folders: [] }),
    bindFolder: () => ok({}),
    setPrimary: () => ok({}),
    unbind: () => ok({}),
    listKbs: () => ok({ kbs: [] }),
    bindKb: () => ok({}),
    unbindKb: () => ok({}),
    memories: () => ok({ memories: [] }),
    memoryEntry: () => ok({}),
    createMemory: () => ok({ ok: true, indexUpdated: true }),
    saveMemory: () => ok({ ok: true, indexUpdated: true }),
    deleteMemory: () => ok({ ok: true, indexUpdated: true }),
    clearMemories: () => ok({ ok: true, indexUpdated: true }),
    dream: () => ok({ ran: false, reason: "stub" }),
  },
  // 阶段 5 T-a07 → 聊天窗口重设计 Task 12：chat 桥新面（AppShell/ChatWorkspace 消费；空态即可）
  chat: {
    open: () => Promise.resolve({ ok: true }),
    close: () => Promise.resolve({ ok: true }),
    history: () => ok({ messages: [], event_cursor: null, has_more: false }),
    setModel: () => ok({ status: "applied" }),
    renameSession: () => ok({ title: "标题", title_source: "manual" }),
    setPermissionMode: () => ok({ permission_mode: "accept_edits" }),
    send: () => ok({ status: "prepared" }),
    interrupt: () => ok({ settled: true }),
    snapshot: () => Promise.resolve({ status: 404, body: { detail: "none" } }),
    getRound: () => ok({ detail: "none" }),
    resume: () => ok({}),
    answer: () => ok({}),
    reconcile: () => ok({}),
    // Task 16：编辑截断重发桥成员（新面必选，空态 stub 补形）
    editAndResend: () => ok({ status: "accepted" }),
    // US-CLI-215：消息级分支任务桥成员（新面必选，空态 stub 补形）
    branch: () => ok({ session_id: "s-new", agent_id: "agent-1", title: "分支" }),
    pendingDispatches: () => ok({ dispatches: [] }),
    getDispatch: () => ok({ status: "accepted" }),
    attachReady: () => Promise.resolve({ ok: true, count: 0 }),
    onStream: () => () => {},
    team: () => Promise.resolve({ status: 200, body: { team: null } }),
    onSubagentEvent: () => () => {},
    startSessionStatus: () => Promise.resolve({ ok: true }),
    stopSessionStatus: () => Promise.resolve({ ok: true }),
    getSessionRead: () => Promise.resolve({ ok: true, read_positions: {} }),
    markSessionRead: () => Promise.resolve({ ok: true }),
    onSessionStatus: () => () => {},
    onSessionNotice: () => () => {},
    onSessionOpen: () => () => {},
    // US-CLI-16 侧栏两组列表（AppShell/SessionTree 消费；空态即可）
    listSessions: () => Promise.resolve({ status: 200, by_session: [], spaces: [] }),
    listKbs: () => Promise.resolve({ status: 200, body: { kb_ids: [] } }),
    setKbs: () => Promise.resolve({ status: 200, body: { kb_ids: [] } }),
  },
  capabilities: {
    market: () => ok({}),
    marketCategories: () => ok({ categories: [] }),
    installed: () => ok({}),
    hooks: () => ok({ hooks: [], skipped: [] }),
    hooksUser: () => ok({ hooks: {}, state: {} }),
    hooksUserSave: () => ok({ hooks: {}, state: {} }),
    hooksPluginBody: () => ok({ events: [], skipped: [] }),
    references: () => ok({ capabilities: [] }),
    detail: () => ok({}),
    versionContent: () => ok({}),
    install: () => ok({}),
    // F：导入面（空态 stub：预览视为用户取消）
    importPreview: () => ok({ canceled: true }),
    import: () => ok({}),
    custom: () => ok({}),
    uninstall: () => ok({}),
    orphans: () => ok({ orphans: [] }),
    cleanupOrphans: () => ok({ cleaned: [] }),
    rollback: () => ok({}),
    setEnabled: () => ok({}),
    // D10a：能力资产图标（无资产＝回退类型默认）
    iconDataUrl: () => Promise.resolve(null),
    secrets: {
      list: () => ok({ connectors: [] }),
      set: () => ok({ status: "configured" }),
      revoke: () => ok({ status: "missing" }),
    },
  },
  experts: {
    market: () => ok({}),
    installed: () => ok({}),
    install: () => ok({}),
    uninstall: () => ok({}),
    versionCheck: () => ok({}),
  },
  // 定时任务域（内核 /v1/automation 面；空态 stub 补形）
  automation: {
    list: () => ok({ tasks: [] }),
    create: () => ok({}),
    update: () => ok({}),
    remove: () => ok({}),
    occurrences: () => ok({ occurrences: [], total: 0, next_cursor: null }),
    rerun: () => ok({}),
    templates: () => ok({ templates: [] }),
    getKeepAwake: () => ok({ keep_awake: true }),
    setKeepAwake: () => ok({ keep_awake: true }),
  },
};

describe("App 冒烟", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setWindowWidth(1024);
    authStore.set(null);
    authStore.setRestoreStatus("idle");
  });

  it("restore 无持久会话时渲染登录页", async () => {
    vi.stubGlobal("uwork", uworkStub);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <App />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("登录 UWork", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByLabelText("邮箱")).toBeInTheDocument();
    // antd 对两字中文按钮自动插入空格（可访问名「登 录」），用正则兼容
    expect(screen.getByRole("button", { name: /登\s*录/ })).toBeInTheDocument();
  });

  it("外壳不使用品牌标识，认证页保留品牌标识", async () => {
    vi.stubGlobal("uwork", {
      ...uworkStub,
      auth: {
        ...uworkStub.auth,
        restore: () => Promise.resolve({
          account: { account_id: "account-a", email: "a@example.com", display_name: "冯工" },
          restore_status: "restored" as const,
        }),
      },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const seal = "svg.uw-brand-logo";
    const shell = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/settings/billing"]}><App /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("navigation", { name: "设置导航" })).toBeInTheDocument();
    expect(await screen.findByRole("tab", { name: "积分概览" })).toBeInTheDocument();
    expect(document.querySelector(seal)).toBeNull();
    shell.unmount();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/login"]}><App /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("登录 UWork", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(document.querySelector(seal)).not.toBeNull();
  });

  it("设备身份登记失败显式呈现错误码文案并可重试恢复", async () => {
    const restore = vi.fn()
      .mockResolvedValueOnce({
        account: null, restore_status: "unavailable",
        code: "DEVICE_REGISTRATION_FAILED", detail: "设备身份登记失败",
      })
      .mockResolvedValueOnce({
        account: { account_id: "account-a", email: "a@example.com" }, restore_status: "restored",
      });
    vi.stubGlobal("uwork", { ...uworkStub, auth: { ...uworkStub.auth, restore } });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><MemoryRouter><App /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText("设备身份初始化或登记失败，请重试。")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "再试一次" }));
    expect(await screen.findByLabelText("新会话空态")).toBeInTheDocument();
    expect(restore).toHaveBeenCalledTimes(2);
  });

  it("恢复不可达时保留会话提示并允许重试", async () => {
    const restore = vi.fn()
      .mockResolvedValueOnce({ account: null, restore_status: "unavailable", detail: "offline" })
      .mockResolvedValueOnce({ account: { account_id: "account-a", email: "a@example.com" }, restore_status: "restored" });
    vi.stubGlobal("uwork", { ...uworkStub, auth: { ...uworkStub.auth, restore } });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><MemoryRouter><App /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText("暂时没能恢复登录")).toBeInTheDocument();
    // 技术性 detail 不作主文案：默认收起，展开诊断信息才可见
    expect(screen.queryByText("offline")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "诊断信息" }));
    expect(screen.getByText("offline")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "再试一次" }));
    expect(await screen.findByLabelText("新会话空态")).toBeInTheDocument();
    expect(restore).toHaveBeenCalledTimes(2);
  });

  it("附件面板停靠窗口右槽，不嵌入聊天区", async () => {
    vi.stubGlobal("uwork", {
      ...uworkStub,
      auth: {
        ...uworkStub.auth,
        restore: () => Promise.resolve({
          account: { account_id: "account-a", email: "a@example.com", display_name: "冯工" },
          restore_status: "restored" as const,
        }),
      },
      chat: {
        ...uworkStub.chat,
        snapshot: () => Promise.resolve({
          status: 200,
          body: {
            session_id: "s-chat-1", agent_id: "agent-1", editing: false, active_edit: null,
            lifecycle: "completed", event_cursor: "cursor-1", model_id: "m-a",
            permission_mode: "accept_edits",
            messages: [{
              message_id: "u-1", role: "user", client_message_id: "cmid-1",
              blocks: [
                { type: "attachment", id: "att-1", attachment_id: "att-1", name: "纪要.docx", size: 2048, mime: "text/markdown", status: "attached" },
                { type: "text", id: "b-1", markdown: "请看纪要", stream_state: "done" },
              ],
            }],
          },
        }),
      },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/chat/s-chat-1/agent-1"]}><App /></MemoryRouter>
      </QueryClientProvider>,
    );
    // 右槽为路由内容的平级 sibling；初始无面板
    const dock = await waitFor(() => {
      const node = document.querySelector<HTMLElement>(".uw-app-dock");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(document.querySelector(".uw-shell > .uw-app-dock")).not.toBeNull();
    expect(dock.querySelector(".uw-attachment-pane")).toBeNull();
    expect(dock.getAttribute("data-dock")).toBe("closed");
    // 点击消息条附件卡：面板渲染在窗口右槽，聊天区内不出现面板
    const card = await waitFor(() => {
      const node = [...document.querySelectorAll<HTMLElement>(".uw-chat-user-attachments .ant-file-card-file")]
        .find((el) => el.textContent?.includes("纪要.docx"));
      expect(node).toBeDefined();
      return node!;
    });
    fireEvent.click(card);
    await waitFor(() => {
      expect(document.querySelector(".uw-app-dock .uw-dock-surface .uw-workspace-panel")).not.toBeNull();
      expect(document.querySelector(".uw-app-dock .uw-dock-surface .uw-attachment-pane")).not.toBeNull();
    });
    expect(document.querySelector(".uw-app-dock")?.getAttribute("data-dock")).toBe("open");
    expect(document.querySelector(".uw-chat-body .uw-attachment-pane")).toBeNull();
  });

  it("dock 顶层 tab：展开缺省 home、拖宽、收起/展开、全屏遮罩 overlay", async () => {
    setWindowWidth(1440);
    vi.stubGlobal("uwork", {
      ...uworkStub,
      auth: {
        ...uworkStub.auth,
        restore: () => Promise.resolve({
          account: { account_id: "account-a", email: "a@example.com", display_name: "冯工" },
          restore_status: "restored" as const,
        }),
      },
      chat: {
        ...uworkStub.chat,
        snapshot: () => Promise.resolve({
          status: 200,
          body: {
            session_id: "s-chat-1", agent_id: "agent-1", editing: false, active_edit: null,
            lifecycle: "completed", event_cursor: "cursor-1", model_id: "m-a",
            permission_mode: "accept_edits", messages: [],
          },
        }),
      },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/chat/s-chat-1/agent-1"]}><App /></MemoryRouter>
      </QueryClientProvider>,
    );
    // 缺省收起：经聊天顶栏开关展开后缺省 home tab（文件树两来源）
    expect(document.querySelector(".uw-dock-surface")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "展开工作面" }));
    await screen.findByRole("tab", { name: "工作区文件" });
    expect(document.querySelector(".uw-dock-surface")).not.toBeNull();
    expect(screen.getByRole("tablist", { name: "已打开标签" })).toBeInTheDocument();
    expect(await screen.findByText("未选择空间")).toBeInTheDocument();
    expect(screen.getByText("本会话附件")).toBeInTheDocument();
    // 展开态聊天顶栏无 dock 开关（收起钮在面板右上且选中）
    expect(screen.queryByRole("button", { name: "展开工作面" })).toBeNull();
    // 拖宽：手柄上报期望宽度，store 收口后表面宽度随动
    const surface = document.querySelector<HTMLElement>(".uw-dock-surface")!;
    // 默认与聊天面板平分主内容区（1440 − 232 侧栏 − 16 卡缘）/2 = 596
    expect(surface.style.width).toBe("596px");
    const handle = within(surface).getByRole("separator", { name: "调整停靠区宽度" });
    fireEvent.pointerDown(handle, { clientX: 800 });
    fireEvent.pointerMove(handle, { clientX: 750 });
    expect(document.querySelector<HTMLElement>(".uw-dock-surface")?.style.width).toBe("646px");
    fireEvent.pointerUp(handle, { clientX: 750 });
    // 头行收起：dock 不渲染，聊天主区保留；顶栏开关复原 home 内容
    fireEvent.click(within(surface).getByRole("button", { name: "收起工作面" }));
    await waitFor(() => { expect(document.querySelector(".uw-dock-surface")).toBeNull(); });
    expect(document.querySelector(".uw-app-dock-main")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开工作面" }));
    await waitFor(() => {
      expect(document.querySelector(".uw-workspace-panel")).not.toBeNull();
    });
    // 全屏：overlay 卡＋遮罩，聊天不卸载；退出后恢复
    const restored = document.querySelector<HTMLElement>(".uw-dock-surface")!;
    fireEvent.click(within(restored).getByRole("button", { name: "全屏" }));
    expect(document.querySelector(".uw-app-dock")?.classList.contains("is-fullscreen")).toBe(true);
    expect(document.querySelector<HTMLElement>(".uw-dock-surface")?.classList.contains("is-fullscreen")).toBe(true);
    expect(document.querySelector(".uw-app-dock-main .uw-chat")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "退出全屏" }));
    expect(document.querySelector(".uw-app-dock")?.classList.contains("is-fullscreen")).toBe(false);
  });

  it("「+」开内置浏览器：网页 tab 与关闭最后一个网页保留顶层 tab", async () => {
    vi.stubGlobal("uwork", {
      ...uworkStub,
      auth: {
        ...uworkStub.auth,
        restore: () => Promise.resolve({
          account: { account_id: "account-a", email: "a@example.com", display_name: "冯工" },
          restore_status: "restored" as const,
        }),
      },
      chat: {
        ...uworkStub.chat,
        snapshot: () => Promise.resolve({
          status: 200,
          body: {
            session_id: "s-chat-1", agent_id: "agent-1", editing: false, active_edit: null,
            lifecycle: "completed", event_cursor: "cursor-1", model_id: "m-a",
            permission_mode: "accept_edits", messages: [],
          },
        }),
      },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/chat/s-chat-1/agent-1"]}><App /></MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "展开工作面" }));
    fireEvent.click(screen.getByRole("button", { name: "新建标签" }));
    fireEvent.click(await screen.findByText("打开内置浏览器"));
    await waitFor(() => {
      expect(document.querySelector(".uw-browser-root")).not.toBeNull();
    });
    expect(screen.getByRole("tab", { name: "新标签页" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("地址栏")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭新标签页" }));
    // 关掉最后一个网页保留浏览器顶层 tab（内部空态）
    expect(screen.getByRole("tab", { name: "内置浏览器" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("输入网址开始浏览")).toBeInTheDocument();
  });

  it.each(["/", "/chat"])("登录后 %s 直接渲染新会话空态", async (route) => {
    vi.stubGlobal("uwork", {
      ...uworkStub,
      auth: {
        ...uworkStub.auth,
        restore: () => Promise.resolve({
          account: { account_id: "account-a", email: "a@example.com", display_name: "冯工" },
          restore_status: "restored" as const,
        }),
      },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[route]}><App /></MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByLabelText("新会话空态")).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toBeEnabled();
    expect(await screen.findByText("冯工")).toBeInTheDocument();
    // 新建任务页：无停靠区开关、不渲染停靠区（停靠区仅任务路由挂载）
    expect(screen.queryByRole("button", { name: "展开工作面" })).toBeNull();
    expect(document.querySelector(".uw-dock-surface")).toBeNull();
  });
});

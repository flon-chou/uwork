// 定时任务界面判据（client-ui §128–§130、§192）：三页签、列表卡与搜索筛选、
// 创建/编辑弹窗（两栏、模型设置/到期日期/任务输出/执行授权）、执行记录时间轴与「补跑一次」、
// 「在会话中创建」预填不自动发送、界面零技术词。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AutomationOccurrenceView,
  AutomationTaskView,
  AutomationTemplateView,
} from "../../../api";
import { AUTOMATION_GUIDE_TEXT, expiryInstantOf } from "../../../copy/automation";
import AutomationListPage from "../AutomationListPage";
import AutomationRunsPage from "../AutomationRunsPage";
import AutomationTemplatePage from "../AutomationTemplatePage";

const ok = (body: Record<string, unknown>) => Promise.resolve({ status: 200, body });

// antd 对两字中文按钮插入空格（创 建／保 存／取 消／重 试），可访问名按正则匹配
const button = (label: string) => new RegExp(label.split("").join("\\s*"));

async function fillPicker(input: HTMLElement, value: string) {
  await userEvent.clear(input);
  await userEvent.type(input, value);
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(input).toHaveValue(value));
}

const task = (overrides: Partial<AutomationTaskView> = {}): AutomationTaskView => ({
  id: "task-1",
  name: "每日公文摘要",
  prompt: "请汇总今天的公文要点，整理成三条。",
  schedule: { type: "calendar", cron: "30 12 * * 1-5" },
  schedule_text: "工作日 12:30",
  space_id: "sp-default",
  enabled: true,
  revision: 1,
  next_due_at: "2026-12-31T04:30:00Z",
  model_id: null,
  expires_at: null,
  output_mode: "new_session",
  unattended: true,
  created_at: "2026-12-30T00:00:00Z",
  updated_at: "2026-12-30T00:00:00Z",
  ...overrides,
});

const occurrence = (overrides: Partial<AutomationOccurrenceView> = {}): AutomationOccurrenceView => ({
  id: "occ-1",
  task_id: "task-1",
  task_name: "每日公文摘要",
  task_deleted: false,
  trigger_type: "scheduled",
  planned_at: "2026-12-30T04:30:00Z",
  started_at: "2026-12-30T04:30:05Z",
  finished_at: "2026-12-30T04:31:25Z",
  status: "done",
  session_id: "sess-1",
  rerun_of: null,
  missed_count: 0,
  covered_from: null,
  covered_through: null,
  report: { status: "done", queued_ms: 5000, credits_consumed: 12, summary: "已汇总三条要点" },
  ...overrides,
});

const template = (overrides: Partial<AutomationTemplateView> = {}): AutomationTemplateView => ({
  id: "daily-ai-news",
  title: "每日 AI 新闻推送",
  description: "每天早上汇总人工智能行业要闻",
  icon: "news",
  default_schedule: { type: "calendar", cron: "0 9 * * *" },
  default_schedule_text: "每天 09:00",
  default_prompt: "请汇总过去 24 小时的重要新闻。",
  ...overrides,
});

function stubBridge(options: {
  tasks?: AutomationTaskView[];
  deleted?: AutomationTaskView[];
  occurrences?: AutomationOccurrenceView[];
  archivedSpaces?: Array<{ id: string; name: string }>;
  templates?: AutomationTemplateView[];
  listStatus?: number;
  keepAwake?: boolean;
} = {}) {
  const calls = {
    list: vi.fn(async (includeDeleted?: boolean) => {
      if (options.listStatus !== undefined && options.listStatus !== 200) {
        return { status: options.listStatus, body: { detail: "内核未启动或不可达" } };
      }
      return ok({ tasks: includeDeleted === true ? options.deleted ?? [] : options.tasks ?? [task()] });
    }),
    create: vi.fn(async (_input: Record<string, unknown>) => ({
      status: 201,
      body: task() as unknown as Record<string, unknown>,
    })),
    update: vi.fn(async (_input: Record<string, unknown>) => ok(task() as unknown as Record<string, unknown>)),
    remove: vi.fn(async (_taskId: string) => ({ status: 204, body: {} })),
    occurrences: vi.fn(async (input: {
      limit?: number;
      before?: string;
      task_id?: string;
      status?: string;
    }) => {
      let all = options.occurrences ?? [];
      if (input.task_id !== undefined) all = all.filter((item) => item.task_id === input.task_id);
      if (input.status !== undefined) all = all.filter((item) => item.status === input.status);
      const start = input.before === undefined ? 0 : Number(input.before);
      const limit = input.limit ?? 50;
      const page = all.slice(start, start + limit);
      const next = start + limit < all.length ? String(start + limit) : null;
      return ok({ occurrences: page, total: all.length, next_cursor: next });
    }),
    rerun: vi.fn(async (_input: {
      task_id: string;
      occurrence_id: string;
      idempotency_id: string;
    }) => ok(occurrence({ id: "occ-2", trigger_type: "manual" }) as unknown as Record<string, unknown>)),
    templates: vi.fn(async () => ok({ templates: options.templates ?? [template()] })),
    getKeepAwake: vi.fn(async () => ok({ keep_awake: options.keepAwake ?? true })),
    setKeepAwake: vi.fn(async (enabled: boolean) => ok({ keep_awake: enabled })),
  };
  const workspace = {
    list: vi.fn(async () => ok({
      spaces: [
        { id: "sp-default", name: "默认空间", kind: "default", status: "active", updated_at: "2026-12-30T00:00:00Z" },
        { id: "sp-work", name: "公文整理", kind: "normal", status: "active", updated_at: "2026-12-30T00:00:00Z" },
      ],
    })),
    listArchived: vi.fn(async () => ok({
      spaces: (options.archivedSpaces ?? []).map((space) => ({
        id: space.id,
        name: space.name,
        kind: "normal",
        status: "archived",
        updated_at: "2026-12-30T00:00:00Z",
      })),
    })),
    folders: vi.fn(async () => ok({
      folders: [{
        id: "folder-1",
        real_path: "/Users/u/work",
        alias: null,
        mode: "readwrite",
        is_primary: true,
        available: true,
      }],
    })),
  };
  const chat = {
    listSessions: vi.fn(async () => ({
      status: 200,
      by_session: [{ session_id: "sess-1", agent_id: "agent-1", name: "执行会话", updated_at: "2026-12-30T04:31:00Z", status: "idle", model: "m-a" }],
      spaces: [],
    })),
    send: vi.fn(async () => ok({ status: "prepared" })),
  };
  const settings = {
    models: vi.fn(async () => ({
      overlay_available: true,
      models: [
        { model_id: "minimax/MiniMax-M4", label: "MiniMax-M4", is_available: true, model_purpose: "chat" },
        { model_id: "minimax/DeepSeek-Flash", label: "DeepSeek-Flash", is_available: true, model_purpose: "chat" },
      ],
    })),
    preferences: vi.fn(async () => ({
      status: 200, pref_version: 1, defaults: {}, overrides: {},
    })),
  };
  const billing = {
    pricing: vi.fn(async () => ok({
      rate_version: 1,
      generated_at: "2026-11-01T00:00:00Z",
      models: [],
      upcoming: [],
    })),
  };
  const org = {
    me: vi.fn(async () => ok({ organization: null })),
  };
  vi.stubGlobal("uwork", { automation: calls, workspace, chat, settings, billing, org });
  return { calls, workspace, chat, settings };
}

function ChatProbe() {
  const location = useLocation();
  const state = location.state as { newDraft?: boolean; draftText?: string } | null;
  return (
    <div data-testid="chat-probe">
      {location.pathname}
      {JSON.stringify(state ?? null)}
    </div>
  );
}

function renderPages(route = "/automations") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <MemoryRouter initialEntries={[route]}>
          <Routes>
            <Route path="/automations" element={<AutomationListPage />} />
            <Route path="/automations/templates" element={<AutomationTemplatePage />} />
            <Route path="/automations/runs" element={<AutomationRunsPage />} />
            <Route path="/chat" element={<ChatProbe />} />
            <Route path="/chat/:sessionId/:agentId" element={<ChatProbe />} />
          </Routes>
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
}

async function openCreateDialog() {
  await userEvent.click(await screen.findByRole("button", { name: /新建定时任务/ }));
  await userEvent.click(await screen.findByRole("menuitem", { name: /空白创建/ }));
  return screen.findByRole("dialog");
}

async function openEditDialog() {
  await userEvent.click(await screen.findByLabelText("更多操作 每日公文摘要"));
  await userEvent.click(await screen.findByRole("menuitem", { name: /编辑/ }));
  return screen.findByRole("dialog");
}

const FORBIDDEN = /cron|表达式|调度器|触发器|提示词|occurrence|来源|维度|索引|集合|块数|分块|解析|嵌入|向量/i;

beforeEach(() => {
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation(() => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("定时任务页签与列表（client-ui §128）", () => {
  it("页头有刷新与三项下拉，三页签可切换", async () => {
    stubBridge();
    renderPages();
    expect(await screen.findByRole("heading", { name: "定时任务" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "定时任务" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "模板" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "执行记录" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /新建定时任务/ }));
    expect(await screen.findByRole("menuitem", { name: /空白创建/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /从模板创建/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /在会话中创建/ })).toBeInTheDocument();
  });

  it("卡片展示名称、启用开关、指令摘要、人读计划与状态行，界面零技术词", async () => {
    stubBridge();
    renderPages();
    const card = await screen.findByTestId("automation-card");
    expect(within(card).getByText("每日公文摘要")).toBeInTheDocument();
    expect(within(card).getByText("请汇总今天的公文要点，整理成三条。")).toBeInTheDocument();
    expect(within(card).getByText("工作日 12:30")).toBeInTheDocument();
    expect(within(card).getByText(/已启用 · 下次执行 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/)).toBeInTheDocument();
    expect(within(card).getByLabelText("启用定时任务 每日公文摘要")).toBeInTheDocument();
    expect(within(card).getByLabelText("更多操作 每日公文摘要")).toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toMatch(FORBIDDEN);
  });

  it("停用显示已暂停，过期显示已到期", async () => {
    stubBridge({
      tasks: [
        task({ id: "task-paused", name: "已暂停任务", enabled: false, next_due_at: null }),
        task({ id: "task-expired", name: "到期任务", expires_at: "2026-01-01T00:00:00Z" }),
      ],
    });
    renderPages();
    const cards = await screen.findAllByTestId("automation-card");
    expect(within(cards[0]).getByText("已暂停")).toBeInTheDocument();
    expect(within(cards[1]).getByText(/已到期 · .+ 后不再执行/)).toBeInTheDocument();
  });

  it("搜索与状态筛选可过滤，空结果给清除筛选", async () => {
    stubBridge();
    renderPages();
    await screen.findByTestId("automation-card");
    await userEvent.type(screen.getByLabelText("搜索定时任务"), "不存在的关键词");
    expect(await screen.findByText("没有匹配的定时任务")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /清除筛选/ }));
    expect(await screen.findByTestId("automation-card")).toBeInTheDocument();
    await userEvent.click(screen.getByText("已暂停"));
    expect(await screen.findByText("没有匹配的定时任务")).toBeInTheDocument();
  });

  it("空态只给安静文字，创建入口不重复页头", async () => {
    stubBridge({ tasks: [] });
    renderPages();
    expect(await screen.findByText("还没有定时任务")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /空白创建/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /从模板创建/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /在会话中创建/ })).not.toBeInTheDocument();
  });

  it("读取失败给行内错误与重试，不伪装成空态", async () => {
    const { calls } = stubBridge({ listStatus: 503 });
    renderPages();
    expect(await screen.findByRole("alert")).toHaveTextContent("读取失败");
    await userEvent.click(screen.getByRole("button", { name: button("重试") }));
    await waitFor(() => expect(calls.list.mock.calls.length).toBeGreaterThan(1));
  });

  it("「在会话中创建」进入新建会话草稿并预填引导语，不自动发送", async () => {
    const { chat } = stubBridge();
    renderPages();
    await userEvent.click(await screen.findByRole("button", { name: /新建定时任务/ }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /在会话中创建/ }));
    const probe = await screen.findByTestId("chat-probe");
    expect(probe).toHaveTextContent("/chat");
    expect(probe.textContent).toContain("newDraft");
    expect(probe.textContent).toContain(AUTOMATION_GUIDE_TEXT);
    expect(chat.send).not.toHaveBeenCalled();
  });

  it("删除二次确认默认焦点在取消，确认后墓碑化", async () => {
    const { calls } = stubBridge();
    renderPages();
    await userEvent.click(await screen.findByLabelText("更多操作 每日公文摘要"));
    await userEvent.click(await screen.findByRole("menuitem", { name: /删除/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/历史执行记录与会话仍保留/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: button("取消") })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole("button", { name: button("删除") }));
    await waitFor(() => expect(calls.remove).toHaveBeenCalledWith("task-1"));
  });

  it("保持本机唤醒开关读写设备设置", async () => {
    const { calls } = stubBridge({ keepAwake: true });
    renderPages();
    const toggle = await screen.findByRole("switch", { name: "保持本机唤醒" });
    await userEvent.click(toggle);
    await waitFor(() => expect(calls.setKeepAwake).toHaveBeenCalledWith(false));
  });
});

describe("创建/编辑弹窗（client-ui §128）", () => {
  it("空白创建默认提交缺省字段，工作日＋时间映射为日历计划", async () => {
    const { calls } = stubBridge();
    renderPages();
    const dialog = await openCreateDialog();
    await userEvent.type(within(dialog).getByLabelText("任务名称"), "每周复盘");
    await userEvent.type(within(dialog).getByLabelText("任务指令"), "请整理本周完成事项。");
    await userEvent.click(within(dialog).getByLabelText("计划时间"));
    await userEvent.click(await screen.findByTitle("工作日"));
    await fillPicker(within(dialog).getByLabelText("时间"), "12:30");
    await userEvent.click(within(dialog).getByRole("button", { name: button("创建") }));
    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(1));
    const payload = calls.create.mock.calls[0][0];
    expect(payload).toMatchObject({
      name: "每周复盘",
      prompt: "请整理本周完成事项。",
      schedule: { type: "calendar", cron: "30 12 * * 1-5" },
      space_id: "sp-default",
      enabled: true,
      source: "blank",
      model_id: null,
      expires_at: null,
      output_mode: "new_session",
      unattended: true,
    });
    expect(typeof (payload.schedule as { timezone?: string }).timezone).toBe("string");
    expect(document.body.textContent ?? "").not.toMatch(FORBIDDEN);
  });

  it("每隔 N 小时映射为间隔计划；缺项给用户语言提示且不提交", async () => {
    const { calls } = stubBridge();
    renderPages();
    const dialog = await openCreateDialog();
    await userEvent.type(within(dialog).getByLabelText("任务名称"), "巡检");
    await userEvent.type(within(dialog).getByLabelText("任务指令"), "请检查待办。");
    await userEvent.click(within(dialog).getByLabelText("计划时间"));
    await userEvent.click(await screen.findByTitle("每隔 N 小时"));
    fireEvent.change(within(dialog).getByLabelText("间隔小时数"), { target: { value: "" } });
    await userEvent.click(within(dialog).getByRole("button", { name: button("创建") }));
    expect(calls.create).not.toHaveBeenCalled();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("请填写大于 0 的整数小时数。");
    fireEvent.change(within(dialog).getByLabelText("间隔小时数"), { target: { value: "3" } });
    await userEvent.click(within(dialog).getByRole("button", { name: button("创建") }));
    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(1));
    expect(calls.create.mock.calls[0][0]).toMatchObject({
      schedule: { type: "interval", every_seconds: 10800 },
    });
  });

  it("模型设置、到期日期、任务输出与执行授权随创建提交", async () => {
    const { calls, settings } = stubBridge();
    renderPages();
    const dialog = await openCreateDialog();
    await waitFor(() => expect(settings.models).toHaveBeenCalled());
    await userEvent.type(within(dialog).getByLabelText("任务名称"), "选型任务");
    await userEvent.type(within(dialog).getByLabelText("任务指令"), "请对比三个方案。");
    await userEvent.click(within(dialog).getByRole("button", { name: "模型" }));
    await userEvent.click(await screen.findByRole("option", { name: "DeepSeek-Flash" }));
    await userEvent.click(within(dialog).getByRole("switch", { name: "设置到期日期" }));
    await fillPicker(within(dialog).getByLabelText("到期日期"), "2027-01-31");
    await userEvent.click(within(dialog).getByRole("radio", { name: /合并任务输出/ }));
    await userEvent.click(within(dialog).getByRole("switch", { name: "执行授权" }));
    await userEvent.click(within(dialog).getByRole("button", { name: button("创建") }));
    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(1));
    expect(calls.create.mock.calls[0][0]).toMatchObject({
      model_id: "minimax/DeepSeek-Flash",
      expires_at: expiryInstantOf("2027-01-31"),
      output_mode: "merged",
      unattended: false,
    });
  });

  it("弹窗居中、不显示执行位置；计划时间单行且时区独立成行，左侧必填标识与提示图标", async () => {
    stubBridge();
    renderPages();
    const dialog = await openCreateDialog();
    expect(document.querySelector(".ant-modal-centered")).not.toBeNull();
    expect(within(dialog).queryByText("执行位置")).toBeNull();
    expect(within(dialog).queryByText("本地运行")).toBeNull();
    const mainLabels = Array.from(dialog.querySelectorAll(".uw-automation-main-label"))
      .map((node) => node.textContent);
    expect(mainLabels).toEqual(["任务名称*", "任务指令*"]);
    expect(within(dialog).getByLabelText("任务名称")).toHaveAttribute("aria-required", "true");
    expect(within(dialog).getByLabelText("任务指令")).toHaveAttribute("aria-required", "true");
    const row = dialog.querySelector(".uw-automation-plan-row");
    expect(row).not.toBeNull();
    expect(row).toContainElement(within(dialog).getByLabelText("计划时间"));
    const time = within(dialog).getByLabelText("时间");
    expect(row).toContainElement(time);
    expect(time.closest(".ant-picker")).not.toBeNull();
    const zone = within(dialog).getByLabelText("时区");
    expect(row).not.toContainElement(zone);
    const zoneRow = dialog.querySelector(".uw-automation-plan-zone-row");
    expect(zoneRow).not.toBeNull();
    expect(zoneRow).toContainElement(zone);
    expect(within(zoneRow as HTMLElement).getByText("时区")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByLabelText("计划时间"));
    await userEvent.click(await screen.findByTitle("每周某天"));
    expect(row).toContainElement(within(dialog).getByLabelText("星期"));
    expect(within(dialog).queryByText("到期后自动暂停，不再创建新的执行")).toBeNull();
    expect(within(dialog).queryByText(/无人值守运行/)).toBeNull();
    expect(within(dialog).queryByText("关闭后任务保留，但不会执行")).toBeNull();
    expect(within(dialog).queryByText(/每次执行新建独立会话/)).toBeNull();
    await userEvent.hover(within(dialog).getByRole("button", { name: "设置到期日期说明" }));
    expect(await screen.findByText("到期后自动暂停，不再创建新的执行")).toBeInTheDocument();
  });

  it("工作空间选择器复用发送框交互：不提供不指定项，所选空间随创建提交", async () => {
    const { calls } = stubBridge();
    renderPages();
    const dialog = await openCreateDialog();
    await userEvent.type(within(dialog).getByLabelText("任务名称"), "空间任务");
    await userEvent.type(within(dialog).getByLabelText("任务指令"), "请整理。");
    const trigger = within(dialog).getByRole("button", { name: "工作空间" });
    await waitFor(() => expect(trigger).toHaveTextContent("默认空间"));
    await userEvent.click(trigger);
    const picker = await screen.findByRole("dialog", { name: "选择工作空间" });
    expect(within(picker).queryByRole("option", { name: /不指定工作空间/ })).toBeNull();
    const option = within(picker).getByRole("option", { name: /公文整理/ });
    await waitFor(() => expect(option).toHaveAttribute("aria-disabled", "false"));
    await userEvent.click(option);
    expect(trigger).toHaveTextContent("公文整理");
    await userEvent.click(within(dialog).getByRole("button", { name: button("创建") }));
    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(1));
    expect(calls.create.mock.calls[0][0]).toMatchObject({ space_id: "sp-work" });
  });

  it("模型选择器与发送框同源并支持回选账号默认模型", async () => {
    const { calls } = stubBridge();
    renderPages();
    const dialog = await openCreateDialog();
    await userEvent.type(within(dialog).getByLabelText("任务名称"), "默认模型任务");
    await userEvent.type(within(dialog).getByLabelText("任务指令"), "请总结。");
    const trigger = within(dialog).getByRole("button", { name: "模型" });
    expect(trigger).toHaveTextContent("账号默认模型");
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole("option", { name: "DeepSeek-Flash" }));
    expect(trigger).toHaveTextContent("DeepSeek-Flash");
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole("option", { name: "账号默认模型" }));
    expect(trigger).toHaveTextContent("账号默认模型");
    await userEvent.click(within(dialog).getByRole("button", { name: button("创建") }));
    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(1));
    expect(calls.create.mock.calls[0][0]).toMatchObject({ model_id: null });
  });

  it("编辑无改动时禁用保存；只改名称不提交计划与其他字段", async () => {
    const { calls } = stubBridge();
    renderPages();
    const dialog = await openEditDialog();
    expect(within(dialog).getByRole("button", { name: button("保存") })).toBeDisabled();
    const name = within(dialog).getByLabelText("任务名称");
    await userEvent.clear(name);
    await userEvent.type(name, "每日公文摘要（改）");
    const save = within(dialog).getByRole("button", { name: button("保存") });
    expect(save).toBeEnabled();
    await userEvent.click(save);
    await waitFor(() => expect(calls.update).toHaveBeenCalledTimes(1));
    const payload = calls.update.mock.calls[0][0];
    expect(payload).toEqual({ task_id: "task-1", name: "每日公文摘要（改）" });
  });

  it("编辑日历任务改时间沿用原时区，改回同名不提交计划", async () => {
    const { calls } = stubBridge({
      tasks: [task({
        schedule: { type: "calendar", cron: "0 9 * * *", timezone: "Asia/Tokyo" },
        schedule_text: "每天 09:00",
      })],
    });
    renderPages();
    const dialog = await openEditDialog();
    await fillPicker(within(dialog).getByLabelText("时间"), "10:30");
    await userEvent.click(within(dialog).getByRole("button", { name: button("保存") }));
    await waitFor(() => expect(calls.update).toHaveBeenCalledTimes(1));
    expect(calls.update.mock.calls[0][0]).toMatchObject({
      task_id: "task-1",
      schedule: { type: "calendar", cron: "30 10 * * *", timezone: "Asia/Tokyo" },
    });
  });

  it("编辑已过点的单次任务只改名称时不提交运行时间", async () => {
    const { calls } = stubBridge({
      tasks: [task({
        schedule: { type: "once", at: "2020-01-01T00:00:00Z" },
        schedule_text: "2020年1月1日 08:00（仅一次）",
        next_due_at: null,
      })],
    });
    renderPages();
    const dialog = await openEditDialog();
    const name = within(dialog).getByLabelText("任务名称");
    await userEvent.clear(name);
    await userEvent.type(name, "过期提醒");
    await userEvent.click(within(dialog).getByRole("button", { name: button("保存") }));
    await waitFor(() => expect(calls.update).toHaveBeenCalledTimes(1));
    const payload = calls.update.mock.calls[0][0];
    expect(payload).toMatchObject({ task_id: "task-1", name: "过期提醒" });
    expect(payload).not.toHaveProperty("schedule");
  });

  it("编辑绑定已归档工作空间的任务时保留原绑定并给出提示", async () => {
    const { calls } = stubBridge({
      tasks: [task({ space_id: "sp-archived" })],
      archivedSpaces: [{ id: "sp-archived", name: "旧项目" }],
    });
    renderPages();
    const dialog = await openEditDialog();
    expect(await within(dialog).findByText("原工作空间已归档，保存保持不变")).toBeInTheDocument();
    expect(await within(dialog).findByText("旧项目（已归档）")).toBeInTheDocument();
    const name = within(dialog).getByLabelText("任务名称");
    await userEvent.clear(name);
    await userEvent.type(name, "归档改名");
    await userEvent.click(within(dialog).getByRole("button", { name: button("保存") }));
    await waitFor(() => expect(calls.update).toHaveBeenCalledTimes(1));
    expect(calls.update.mock.calls[0][0]).toMatchObject({
      task_id: "task-1",
      name: "归档改名",
    });
  });
});

describe("模板页签（client-ui §129）", () => {
  it("点选模板回到列表并打开同一创建弹窗预填名称、指令与计划", async () => {
    stubBridge({ templates: [template()] });
    renderPages("/automations/templates");
    const card = await screen.findByRole("button", { name: /每日 AI 新闻推送/ });
    await userEvent.click(card);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("任务名称")).toHaveValue("每日 AI 新闻推送");
    expect(within(dialog).getByLabelText("任务指令")).toHaveValue("请汇总过去 24 小时的重要新闻。");
    expect(within(dialog).getByLabelText("时间")).toHaveValue("09:00");
  });

  it("单次模板不预填时间，须用户选择日期时间", async () => {
    const { calls } = stubBridge({
      templates: [template({
        id: "health-checkup",
        title: "体检预约提醒",
        description: "提醒我预约年度体检",
        icon: "hospital",
        default_schedule: null,
        default_schedule_text: "",
        default_prompt: "请提醒我预约年度体检。",
      })],
    });
    renderPages("/automations/templates");
    await userEvent.click(await screen.findByRole("button", { name: /体检预约提醒/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("日期")).toHaveValue("");
    expect(within(dialog).getByLabelText("时间")).toHaveValue("");
    await userEvent.click(within(dialog).getByRole("button", { name: button("创建") }));
    expect(calls.create).not.toHaveBeenCalled();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("请选择有效的日期和时间。");
  });
});

describe("执行记录页签（client-ui §128）", () => {
  it("按天分组展示状态、耗时、积分、结论，点记录标题直达原会话", async () => {
    stubBridge({ occurrences: [occurrence()] });
    renderPages("/automations/runs");
    const row = await screen.findByTestId("automation-run");
    expect(screen.getByText(/12月30日/)).toBeInTheDocument();
    expect(within(row).getByText("已完成")).toBeInTheDocument();
    expect(within(row).getByText(/耗时 1 分 20 秒/)).toBeInTheDocument();
    expect(within(row).getByText(/消耗积分 12/)).toBeInTheDocument();
    expect(within(row).getByText(/已汇总三条要点/)).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "打开原会话" })).toBeNull();
    await userEvent.click(within(row).getByRole("button", { name: /每日公文摘要/ }));
    expect(await screen.findByTestId("chat-probe")).toHaveTextContent("/chat/sess-1/agent-1");
    expect(document.body.textContent ?? "").not.toMatch(FORBIDDEN);
  });

  it("任务卡片「执行记录」跳到执行记录页签并带上任务筛选", async () => {
    const { calls } = stubBridge({ occurrences: [occurrence()] });
    renderPages();
    await userEvent.click(await screen.findByLabelText("更多操作 每日公文摘要"));
    await userEvent.click(await screen.findByRole("menuitem", { name: /执行记录/ }));
    expect(await screen.findByTestId("automation-run")).toBeInTheDocument();
    expect(calls.occurrences.mock.calls.some((call) => call[0].task_id === "task-1")).toBe(true);
  });

  it("超过一页时显示总数并用游标加载更早记录", async () => {
    const many = Array.from({ length: 51 }, (_, index) => occurrence({ id: `occ-${index + 1}` }));
    const { calls } = stubBridge({ occurrences: many });
    renderPages("/automations/runs");
    expect(await screen.findByText("共 51 条")).toBeInTheDocument();
    expect(screen.getAllByTestId("automation-run")).toHaveLength(50);
    await userEvent.click(screen.getByRole("button", { name: button("加载更多") }));
    await waitFor(() => expect(calls.occurrences).toHaveBeenCalledTimes(2));
    expect(calls.occurrences.mock.calls[1][0]).toMatchObject({ limit: 50, before: "50" });
    await waitFor(() => expect(screen.getAllByTestId("automation-run")).toHaveLength(51));
    expect(screen.queryByRole("button", { name: button("加载更多") })).toBeNull();
    expect(screen.queryByText("没有更多了")).toBeNull();
  });

  it("单次错过只留状态与触发方式，不重复时刻也不写区间", async () => {
    stubBridge({
      occurrences: [occurrence({
        id: "occ-missed-one", status: "missed", trigger_type: "reconciliation",
        session_id: null, started_at: null, finished_at: null, report: null,
        missed_count: 1,
        covered_from: "2026-12-30T04:30:00Z", covered_through: "2026-12-30T04:30:00Z",
      })],
    });
    renderPages("/automations/runs");
    const row = await screen.findByTestId("automation-run");
    expect(within(row).getByText("错过补记")).toBeInTheDocument();
    expect(within(row).queryByText(/至/)).toBeNull();
    expect(within(row).queryByText(/错过 1 次/)).toBeNull();
    expect(within(row).queryByText(/\d{2}:\d{2}:\d{2}/)).toBeNull();
    // 未执行（无会话）的记录标题不可点，仅留待补跑动作
    expect(within(row).queryByRole("button", { name: /每日天气与出行提醒/ })).toBeNull();
  });

  it("日期分组是标题、记录行在其下，两级各归其位", async () => {
    stubBridge({ occurrences: [occurrence()] });
    renderPages("/automations/runs");
    const heading = await screen.findByRole("heading", { level: 2, name: /12月30日/ });
    const rows = heading.parentElement?.querySelector(".uw-automation-rows");
    expect(rows).not.toBeNull();
    expect(rows?.querySelector("[data-testid='automation-run']")).not.toBeNull();
    expect(heading.parentElement?.querySelector(".uw-automation-group-dot")).toBeNull();
    expect(screen.queryByText("按天分组")).toBeNull();
  });

  it("已错过记录补跑一次：成功后禁用，重复点击只创建一次", async () => {
    const { calls } = stubBridge({
      occurrences: [occurrence({
        id: "occ-missed", status: "missed", session_id: null,
        started_at: null, finished_at: null, report: null, missed_count: 3,
        covered_from: "2026-12-28T04:30:00Z", covered_through: "2026-12-30T04:30:00Z",
      })],
    });
    renderPages("/automations/runs");
    const row = await screen.findByTestId("automation-run");
    expect(within(row).getByText("已错过")).toBeInTheDocument();
    expect(within(row).getByText(/错过 3 次/)).toBeInTheDocument();
    await userEvent.click(within(row).getByRole("button", { name: "补跑一次" }));
    await waitFor(() => expect(calls.rerun).toHaveBeenCalledTimes(1));
    const payload = calls.rerun.mock.calls[0][0];
    expect(payload.task_id).toBe("task-1");
    expect(payload.occurrence_id).toBe("occ-missed");
    expect(payload.idempotency_id.length).toBeGreaterThan(0);
    const done = await within(row).findByRole("button", { name: "已补跑一次" });
    expect(done).toBeDisabled();
    expect(calls.rerun).toHaveBeenCalledTimes(1);
  });

  it("补跑失败时按钮恢复可点", async () => {
    const { calls } = stubBridge({
      occurrences: [occurrence({
        id: "occ-missed", status: "missed", session_id: null,
        started_at: null, finished_at: null, report: null,
      })],
    });
    calls.rerun.mockResolvedValue({
      status: 409,
      body: { detail: { code: "AUTOMATION_RERUN_CONFLICT", message: "只有已错过的执行记录可以补跑" } },
    });
    renderPages("/automations/runs");
    const row = await screen.findByTestId("automation-run");
    await userEvent.click(within(row).getByRole("button", { name: "补跑一次" }));
    await waitFor(() => expect(calls.rerun).toHaveBeenCalledTimes(1));
    expect(await within(row).findByRole("button", { name: "补跑一次" })).toBeEnabled();
  });

  it("已删除任务的执行记录保留只读，不提供补跑", async () => {
    stubBridge({
      tasks: [],
      deleted: [task({ id: "task-old", name: "已删除的周报" })],
      occurrences: [occurrence({
        id: "occ-missed", task_id: "task-old", task_name: "已删除的周报", task_deleted: true,
        status: "missed", session_id: null, started_at: null, finished_at: null, report: null,
      })],
    });
    renderPages("/automations/runs");
    const row = await screen.findByTestId("automation-run");
    expect(within(row).getByText("已错过")).toBeInTheDocument();
    expect(within(row).getByText("已删除任务")).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "补跑一次" })).toBeNull();
  });
});

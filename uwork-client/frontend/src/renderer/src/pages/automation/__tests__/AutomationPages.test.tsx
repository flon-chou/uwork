// 定时任务界面判据（client-ui §128–§130、§192）：列表卡、空态三入口、模板画廊、
// 创建/编辑弹窗计划选择器、删除二次确认、执行记录抽屉与「补跑一次」、已删除只读分区、
// 「在对话中创建」预填不自动发送、界面零技术词。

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
import { AUTOMATION_GUIDE_TEXT } from "../../../copy/automation";
import AutomationListPage from "../AutomationListPage";
import AutomationTemplatePage from "../AutomationTemplatePage";

const ok = (body: Record<string, unknown>) => Promise.resolve({ status: 200, body });

// antd 对两字中文按钮插入空格（重 试／取 消／保 存／删 除），可访问名按正则匹配
const button = (label: string) => new RegExp(label.split("").join("\\s*"));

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
  created_at: "2026-12-30T00:00:00Z",
  updated_at: "2026-12-30T00:00:00Z",
  ...overrides,
});

const occurrence = (overrides: Partial<AutomationOccurrenceView> = {}): AutomationOccurrenceView => ({
  id: "occ-1",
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
  occurrenceTotal?: number;
  archivedSpaces?: Array<{ id: string; name: string }>;
  templates?: AutomationTemplateView[];
  listStatus?: number;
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
    occurrences: vi.fn(async (input: { task_id: string; limit?: number; offset?: number }) => {
      const all = options.occurrences ?? [];
      const offset = input.offset ?? 0;
      const limit = input.limit ?? 50;
      return ok({
        occurrences: all.slice(offset, offset + limit),
        total: options.occurrenceTotal ?? all.length,
      });
    }),
    rerun: vi.fn(async (_input: {
      task_id: string;
      occurrence_id: string;
      idempotency_id: string;
    }) => ok(occurrence({ id: "occ-2", trigger_type: "manual" }) as unknown as Record<string, unknown>)),
    templates: vi.fn(async () => ok({ templates: options.templates ?? [template()] })),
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
  };
  const chat = {
    listSessions: vi.fn(async () => ({
      status: 200,
      by_session: [{ session_id: "sess-1", agent_id: "agent-1", name: "执行会话", updated_at: "2026-12-30T04:31:00Z", status: "idle", model: "m-a" }],
      spaces: [],
    })),
    send: vi.fn(async () => ok({ status: "prepared" })),
  };
  vi.stubGlobal("uwork", { automation: calls, workspace, chat });
  return { calls, workspace, chat };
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
            <Route path="/chat" element={<ChatProbe />} />
          </Routes>
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
}

async function openCreateDialog(entry: "blank" | "template" = "blank") {
  await userEvent.click(await screen.findByRole("button", { name: "新建定时任务" }));
  await userEvent.click(await screen.findByRole("menuitem", {
    name: entry === "blank" ? "空白创建" : "从模板创建",
  }));
  return screen.findByRole("dialog");
}

const FORBIDDEN = /cron|表达式|调度器|触发器|模型|提示词|occurrence|来源|维度|索引|集合|块数|分块|解析|嵌入|向量/i;

beforeEach(() => {
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation(() => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("定时任务列表（client-ui §128）", () => {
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

  it("停用任务的状态行只显示已暂停", async () => {
    stubBridge({ tasks: [task({ enabled: false, next_due_at: null })] });
    renderPages();
    const card = await screen.findByTestId("automation-card");
    expect(within(card).getByText("已暂停")).toBeInTheDocument();
  });

  it("空态给安静文字与三入口", async () => {
    stubBridge({ tasks: [] });
    renderPages();
    expect(await screen.findByText("还没有定时任务")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "空白创建" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "从模板创建" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "在对话中创建" })).toBeInTheDocument();
  });

  it("读取失败给行内错误与重试，不伪装成空态", async () => {
    const { calls } = stubBridge({ listStatus: 503 });
    renderPages();
    expect(await screen.findByRole("alert")).toHaveTextContent("读取失败");
    await userEvent.click(screen.getByRole("button", { name: button("重试") }));
    await waitFor(() => expect(calls.list.mock.calls.length).toBeGreaterThan(1));
  });

  it("页头唯一动作展开三项入口", async () => {
    stubBridge();
    renderPages();
    await userEvent.click(await screen.findByRole("button", { name: "新建定时任务" }));
    expect(await screen.findByRole("menuitem", { name: "空白创建" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "从模板创建" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "在对话中创建" })).toBeInTheDocument();
  });

  it("「在对话中创建」进入新建会话草稿并预填引导语，不自动发送", async () => {
    const { chat } = stubBridge();
    renderPages();
    await userEvent.click(await screen.findByRole("button", { name: "新建定时任务" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "在对话中创建" }));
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
    await userEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/历史执行记录与会话仍保留/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: button("取消") })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole("button", { name: button("删除") }));
    await waitFor(() => expect(calls.remove).toHaveBeenCalledWith("task-1"));
  });
});

describe("创建/编辑弹窗计划选择器（client-ui §128）", () => {
  it("空白创建把「工作日＋时间」映射为日历计划并标注来源", async () => {
    const { calls } = stubBridge();
    renderPages();
    const dialog = await openCreateDialog();
    await userEvent.type(within(dialog).getByLabelText("任务名称"), "每周复盘");
    await userEvent.type(within(dialog).getByLabelText("任务指令"), "请整理本周完成事项。");
    await userEvent.click(within(dialog).getByLabelText("运行时间"));
    await userEvent.click(await screen.findByRole("option", { name: "工作日" }));
    fireEvent.change(within(dialog).getByLabelText("时间"), { target: { value: "12:30" } });
    await userEvent.click(within(dialog).getByRole("button", { name: button("保存") }));
    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(1));
    expect(calls.create.mock.calls[0][0]).toMatchObject({
      name: "每周复盘",
      prompt: "请整理本周完成事项。",
      schedule: { type: "calendar", cron: "30 12 * * 1-5" },
      space_id: "sp-default",
      enabled: true,
      source: "blank",
    });
  });

  it("每隔 N 小时映射为间隔计划", async () => {
    const { calls } = stubBridge();
    renderPages();
    const dialog = await openCreateDialog();
    await userEvent.type(within(dialog).getByLabelText("任务名称"), "巡检");
    await userEvent.type(within(dialog).getByLabelText("任务指令"), "请检查待办。");
    await userEvent.click(within(dialog).getByLabelText("运行时间"));
    await userEvent.click(await screen.findByRole("option", { name: "每隔 N 小时" }));
    fireEvent.change(within(dialog).getByLabelText("间隔小时数"), { target: { value: "3" } });
    await userEvent.click(within(dialog).getByRole("button", { name: button("保存") }));
    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(1));
    expect(calls.create.mock.calls[0][0]).toMatchObject({
      schedule: { type: "interval", every_seconds: 10800 },
    });
  });

  it("间隔小时数缺项时给用户语言提示且不提交", async () => {
    const { calls } = stubBridge();
    renderPages();
    const dialog = await openCreateDialog();
    await userEvent.type(within(dialog).getByLabelText("任务名称"), "巡检");
    await userEvent.type(within(dialog).getByLabelText("任务指令"), "请检查待办。");
    await userEvent.click(within(dialog).getByLabelText("运行时间"));
    await userEvent.click(await screen.findByRole("option", { name: "每隔 N 小时" }));
    fireEvent.change(within(dialog).getByLabelText("间隔小时数"), { target: { value: "" } });
    await userEvent.click(within(dialog).getByRole("button", { name: button("保存") }));
    expect(calls.create).not.toHaveBeenCalled();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("请填写大于 0 的整数小时数。");
  });

  it("编辑弹窗预填现有名称与指令，保存按任务标识提交", async () => {
    const { calls } = stubBridge();
    renderPages();
    await userEvent.click(await screen.findByLabelText("更多操作 每日公文摘要"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("任务名称")).toHaveValue("每日公文摘要");
    expect(within(dialog).getByLabelText("任务指令")).toHaveValue("请汇总今天的公文要点，整理成三条。");
    await userEvent.click(within(dialog).getByRole("button", { name: button("保存") }));
    await waitFor(() => expect(calls.update).toHaveBeenCalledTimes(1));
    const payload = calls.update.mock.calls[0][0];
    expect(payload).toMatchObject({
      task_id: "task-1",
      name: "每日公文摘要",
      space_id: "sp-default",
    });
    expect(payload).not.toHaveProperty("schedule");
  });

  it("编辑日历任务只改名称不提交计划，保留非本机时区", async () => {
    const { calls } = stubBridge({
      tasks: [task({
        schedule: { type: "calendar", cron: "0 9 * * *", timezone: "Asia/Tokyo" },
        schedule_text: "每天 09:00",
      })],
    });
    renderPages();
    await userEvent.click(await screen.findByLabelText("更多操作 每日公文摘要"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByLabelText("任务名称");
    await userEvent.clear(name);
    await userEvent.type(name, "东京早报");
    await userEvent.click(within(dialog).getByRole("button", { name: button("保存") }));
    await waitFor(() => expect(calls.update).toHaveBeenCalledTimes(1));
    const payload = calls.update.mock.calls[0][0];
    expect(payload).toMatchObject({ task_id: "task-1", name: "东京早报" });
    expect(payload).not.toHaveProperty("schedule");
  });

  it("编辑改动运行时间时提交新计划并沿用原时区", async () => {
    const { calls } = stubBridge({
      tasks: [task({
        schedule: { type: "calendar", cron: "0 9 * * *", timezone: "Asia/Tokyo" },
        schedule_text: "每天 09:00",
      })],
    });
    renderPages();
    await userEvent.click(await screen.findByLabelText("更多操作 每日公文摘要"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("时间"), { target: { value: "10:30" } });
    await userEvent.click(within(dialog).getByRole("button", { name: button("保存") }));
    await waitFor(() => expect(calls.update).toHaveBeenCalledTimes(1));
    expect(calls.update.mock.calls[0][0]).toMatchObject({
      task_id: "task-1",
      schedule: { type: "calendar", cron: "30 10 * * *", timezone: "Asia/Tokyo" },
    });
  });

  it("编辑绑定已归档工作空间的任务时保留原绑定并给出提示", async () => {
    const { calls } = stubBridge({
      tasks: [task({ space_id: "sp-archived" })],
      archivedSpaces: [{ id: "sp-archived", name: "旧项目" }],
    });
    renderPages();
    await userEvent.click(await screen.findByLabelText("更多操作 每日公文摘要"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("原工作空间已归档，保存时保持不变；如需更换请选择其他工作空间。")).toBeInTheDocument();
    expect(await within(dialog).findByText("旧项目（已归档）")).toBeInTheDocument();
    const name = within(dialog).getByLabelText("任务名称");
    await userEvent.clear(name);
    await userEvent.type(name, "归档改名");
    await userEvent.click(within(dialog).getByRole("button", { name: button("保存") }));
    await waitFor(() => expect(calls.update).toHaveBeenCalledTimes(1));
    expect(calls.update.mock.calls[0][0]).toMatchObject({
      task_id: "task-1",
      name: "归档改名",
      space_id: "sp-archived",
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
    await userEvent.click(await screen.findByLabelText("更多操作 每日公文摘要"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByLabelText("任务名称");
    await userEvent.clear(name);
    await userEvent.type(name, "过期提醒");
    await userEvent.click(within(dialog).getByRole("button", { name: button("保存") }));
    await waitFor(() => expect(calls.update).toHaveBeenCalledTimes(1));
    const payload = calls.update.mock.calls[0][0];
    expect(payload).toMatchObject({ task_id: "task-1", name: "过期提醒" });
    expect(payload).not.toHaveProperty("schedule");
  });
});

describe("模板画廊（client-ui §129）", () => {
  it("点选模板返回列表并打开同一创建弹窗预填名称、指令与计划", async () => {
    stubBridge({ templates: [template()] });
    renderPages("/automations/templates");
    expect(await screen.findByText("从模板添加")).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: /每日 AI 新闻推送/ }));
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
    await userEvent.click(within(dialog).getByRole("button", { name: button("保存") }));
    expect(calls.create).not.toHaveBeenCalled();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("请选择有效的日期和时间。");
  });
});

describe("执行记录抽屉（client-ui §128）", () => {
  it("展示状态词、计划时间、耗时、排队、消耗积分与结论，并可打开原会话", async () => {
    stubBridge({ occurrences: [occurrence()] });
    renderPages();
    await userEvent.click(await screen.findByLabelText("更多操作 每日公文摘要"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "执行记录" }));
    const row = await screen.findByTestId("automation-occurrence");
    expect(within(row).getByText("已完成")).toBeInTheDocument();
    expect(within(row).getByText(/耗时/)).toBeInTheDocument();
    expect(within(row).getByText("排队 5 秒")).toBeInTheDocument();
    expect(within(row).getByText("消耗积分 12")).toBeInTheDocument();
    expect(within(row).getByText(/已汇总三条要点/)).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "打开原会话" })).toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toMatch(FORBIDDEN);
  });

  it("执行记录超过一页时显示总数并可加载更早记录", async () => {
    const many = Array.from({ length: 51 }, (_, index) => occurrence({ id: `occ-${index + 1}` }));
    const { calls } = stubBridge({ occurrences: many });
    renderPages();
    await userEvent.click(await screen.findByLabelText("更多操作 每日公文摘要"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "执行记录" }));
    expect(await screen.findByText("共 51 条记录")).toBeInTheDocument();
    expect(screen.getAllByTestId("automation-occurrence")).toHaveLength(50);
    await userEvent.click(screen.getByRole("button", { name: button("加载更多") }));
    await waitFor(() => expect(calls.occurrences).toHaveBeenCalledTimes(2));
    expect(calls.occurrences.mock.calls[1][0]).toMatchObject({ limit: 50, offset: 50 });
    await waitFor(() => expect(screen.getAllByTestId("automation-occurrence")).toHaveLength(51));
    expect(screen.queryByRole("button", { name: button("加载更多") })).toBeNull();
  });

  it("已错过记录补跑一次：在途与成功后禁用，重复点击只创建一次", async () => {
    const { calls } = stubBridge({
      occurrences: [occurrence({
        id: "occ-missed", status: "missed", session_id: null,
        started_at: null, finished_at: null, report: null, missed_count: 3,
      })],
    });
    renderPages();
    await userEvent.click(await screen.findByLabelText("更多操作 每日公文摘要"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "执行记录" }));
    const row = await screen.findByTestId("automation-occurrence");
    expect(within(row).getByText("已错过")).toBeInTheDocument();
    expect(within(row).getByText("合并了 3 次错过")).toBeInTheDocument();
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

  it("补跑失败时给出可重试原因，按钮恢复可点", async () => {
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
    renderPages();
    await userEvent.click(await screen.findByLabelText("更多操作 每日公文摘要"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "执行记录" }));
    const row = await screen.findByTestId("automation-occurrence");
    await userEvent.click(within(row).getByRole("button", { name: "补跑一次" }));
    await waitFor(() => expect(calls.rerun).toHaveBeenCalledTimes(1));
    expect(await within(row).findByRole("button", { name: "补跑一次" })).toBeEnabled();
  });

  it("已删除分区只读查看执行记录，不提供补跑", async () => {
    stubBridge({
      tasks: [],
      deleted: [task({ id: "task-old", name: "已删除的周报" })],
      occurrences: [occurrence({
        id: "occ-missed", status: "missed", session_id: null,
        started_at: null, finished_at: null, report: null,
      })],
    });
    renderPages();
    await userEvent.click(await screen.findByRole("button", { name: /已删除（1）/ }));
    await userEvent.click(await screen.findByRole("button", { name: "执行记录" }));
    const row = await screen.findByTestId("automation-occurrence");
    expect(within(row).getByText("已错过")).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "补跑一次" })).toBeNull();
  });
});

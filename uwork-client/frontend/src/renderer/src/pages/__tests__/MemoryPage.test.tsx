import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthCallResult } from "../../api";
import { MemoryPage } from "../settings/MemoryPage";

const ok = (body: AuthCallResult["body"]): AuthCallResult => ({ status: 200, body });

const spaces = [
  { id: "sp-default", name: "默认空间 · 1", kind: "default", status: "active", icon: null, color: null, updated_at: "2026-11-24T09:30:00Z" },
  { id: "sp-work", name: "公文整理", kind: "normal", status: "active", icon: "doc", color: "seal", updated_at: "2026-11-24T09:30:00Z" },
];

interface EntryRow {
  id: string;
  category: "personal" | "procedure" | "wiki" | "daily";
  title: string;
  description: string;
  date: string | null;
  updated_at: string;
}

interface EntryDetailPayload extends EntryRow {
  content: string;
  mtime: string;
}

const pref1: EntryRow = {
  id: "digest/personal/pref-1.md", category: "personal", title: "简洁文风",
  description: "输出偏好", date: null, updated_at: "2026-11-23T09:30:00Z",
};
const pref2: EntryRow = {
  id: "digest/personal/pref-2.md", category: "personal", title: "排版偏好",
  description: "", date: null, updated_at: "2026-11-22T09:30:00Z",
};
const run1: EntryRow = {
  id: "digest/procedure/run-1.md", category: "procedure", title: "公文流程",
  description: "", date: null, updated_at: "2026-11-21T09:30:00Z",
};
const know1: EntryRow = {
  id: "digest/wiki/know-1.md", category: "wiki", title: "术语口径",
  description: "", date: null, updated_at: "2026-11-20T09:30:00Z",
};
const daily1: EntryRow = {
  id: "daily/2026-11-20/session-a.md", category: "daily", title: "会话要点",
  description: "", date: "2026-11-20", updated_at: "2026-11-20T09:30:00Z",
};

const defaultRows: EntryRow[] = [pref1, run1, know1, daily1];

const detail = (row: EntryRow, content: string, mtime: string): EntryDetailPayload => ({
  ...row,
  content,
  mtime,
});

const pref1Detail = detail(pref1, "---\nname: 简洁文风\ndescription: 输出偏好\n---\n\n- 回复简洁\n- 少用术语\n", "2026-11-23T09:30:00.123456+00:00");
const pref2Detail = detail(pref2, "---\nname: 排版偏好\n---\n\n- 标题分点\n", "2026-11-22T09:30:00.123456+00:00");
const run1Detail = detail(run1, "---\nname: 公文流程\n---\n\n- 公文流程正文\n", "2026-11-21T09:30:00.123456+00:00");
const know1Detail = detail(know1, "---\nname: 术语口径\n---\n\n- 术语正文\n", "2026-11-20T09:30:00.123456+00:00");
const daily1Detail = detail(daily1, "---\nname: 会话要点\n---\n\n- 会话记忆正文\n", "2026-11-20T09:30:00.123456+00:00");

const detailMap: Record<string, EntryDetailPayload> = {
  [pref1.id]: pref1Detail,
  [pref2.id]: pref2Detail,
  [run1.id]: run1Detail,
  [know1.id]: know1Detail,
  [daily1.id]: daily1Detail,
};

interface SetupOptions {
  list?: AuthCallResult;
  memories?: AuthCallResult;
  rows?: EntryRow[];
}

function setup(options: SetupOptions = {}) {
  const memories = vi.fn().mockResolvedValue(options.memories ?? ok({ memories: options.rows ?? defaultRows }));
  const memoryEntry = vi.fn().mockImplementation(async (_spaceId: string, entryId: string) => {
    const item = detailMap[entryId];
    if (item === undefined) return { status: 404, body: { detail: { message: "记忆条目不存在" } } };
    return ok(item as unknown as AuthCallResult["body"]);
  });
  const createMemory = vi.fn().mockResolvedValue(ok({ ok: true, indexUpdated: true }));
  const saveMemory = vi.fn().mockResolvedValue(ok({ ok: true, indexUpdated: true }));
  const deleteMemory = vi.fn().mockResolvedValue(ok({ ok: true, indexUpdated: true }));
  const dream = vi.fn().mockResolvedValue(ok({ ran: true }));
  const list = vi.fn().mockResolvedValue(options.list ?? ok({ spaces }));
  vi.stubGlobal("uwork", {
    workspace: {
      list, memories, memoryEntry, createMemory, saveMemory, deleteMemory, dream,
      create: vi.fn().mockResolvedValue(ok({ id: "sp-new" })),
      pickFolder: vi.fn().mockResolvedValue({ canceled: true, path: null }),
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <MemoryRouter><MemoryPage /></MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
  return { ...view, list, memories, memoryEntry, createMemory, saveMemory, deleteMemory, dream };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MemoryPage", () => {
  it("只列自定义工作空间，不展示任务默认空间；左侧四分类树个人偏好默认展开", async () => {
    const { memories } = setup();
    expect(await screen.findByRole("button", { name: "公文整理" })).toBeInTheDocument();
    expect(screen.queryByText("默认空间 · 1")).toBeNull();
    expect(screen.queryByText("任务默认空间")).toBeNull();
    expect(await screen.findByRole("button", { name: "简洁文风" })).toBeInTheDocument();
    expect(memories).not.toHaveBeenCalledWith("sp-default");
    expect(memories).toHaveBeenCalledWith("sp-work");

    expect(screen.getByRole("button", { name: /个人偏好/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /流程手册/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: /知识/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: /会话记忆/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "公文流程" })).toBeNull();
    expect(screen.queryByRole("button", { name: "展开" })).toBeNull();
  });

  it("默认选中个人偏好首条，详情剥离 frontmatter 并渲染正文与更新时间", async () => {
    const { memories } = setup();
    expect(await screen.findByText("回复简洁")).toBeInTheDocument();
    expect(screen.getByText("少用术语")).toBeInTheDocument();
    const region = screen.getByRole("region", { name: "记忆详情" });
    expect(within(region).getByText("简洁文风")).toBeInTheDocument();
    expect(within(region).getByText("个人偏好")).toBeInTheDocument();
    expect(within(region).getByText(/更新于 2026-11-23/)).toBeInTheDocument();
    expect(region.textContent).not.toContain("name:");
    expect(region.textContent).not.toContain("description:");
    expect(region.textContent).not.toContain("---");
    expect(memories).toHaveBeenCalledWith("sp-work");
  });

  it("个人偏好为空时默认选中该空间最新一条", async () => {
    const { memoryEntry } = setup({
      rows: [run1, know1, daily1],
      memories: ok({ memories: [run1, know1, daily1] }),
    });
    expect(await screen.findByText("公文流程正文")).toBeInTheDocument();
    expect(memoryEntry).toHaveBeenCalledWith("sp-work", "digest/procedure/run-1.md");
    expect(screen.getByRole("button", { name: /个人偏好/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("展开流程手册/知识/会话记忆并按日期分组选择条目", async () => {
    setup();
    await screen.findByRole("button", { name: "简洁文风" });
    await userEvent.click(screen.getByRole("button", { name: /流程手册/ }));
    const procedure = await screen.findByRole("button", { name: "公文流程" });
    await userEvent.click(procedure);
    expect(await screen.findByText("公文流程正文")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "记忆详情" })).getByText("流程手册")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /知识/ }));
    expect(await screen.findByRole("button", { name: "术语口径" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /会话记忆/ }));
    expect(await screen.findByText("2026-11-20")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "会话要点" })).toBeInTheDocument();
  });

  it("无自定义工作空间时整页空态并可新建工作空间", async () => {
    setup({ list: ok({ spaces: [spaces[0]] }) });
    expect(await screen.findByText("还没有自定义工作空间")).toBeInTheDocument();
    expect(screen.queryByText("默认空间 · 1")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "新建工作空间" }));
    expect(await screen.findByRole("dialog", { name: "新建工作空间" })).toBeInTheDocument();
  });

  it("空间无记忆时右栏空态且个人偏好组内提示", async () => {
    const { memories } = setup({ memories: ok({ memories: [] }) });
    expect(await screen.findByText("该空间暂无记忆")).toBeInTheDocument();
    expect(screen.getByText("暂无个人偏好记忆，整理后可生成")).toBeInTheDocument();
    await waitFor(() => expect(memories).toHaveBeenCalledWith("sp-work"));
  });

  it("详情复制正文并排除物理路径与原始相对路径", async () => {
    const { container } = setup();
    await screen.findByText("回复简洁");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await userEvent.click(screen.getByRole("button", { name: /复\s*制/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("- 回复简洁\n- 少用术语\n"));
    expect(container.innerHTML).not.toContain(".reme");
    expect(container.innerHTML).not.toMatch(/\/(Users|home|memory)\//);
    expect(container.innerHTML).not.toContain("digest/personal");
  });

  it("编辑保存提交整文件原文与基准 mtime，索引失败行内提示", async () => {
    const { saveMemory } = setup();
    await screen.findByText("回复简洁");
    await userEvent.click(screen.getByRole("button", { name: /编\s*辑/ }));
    const editor = await screen.findByRole("textbox", { name: "记忆原文" });
    expect((editor as HTMLTextAreaElement).value).toContain("---\nname: 简洁文风");
    expect((editor as HTMLTextAreaElement).value).toContain("- 回复简洁");
    saveMemory.mockResolvedValue(ok({
      ok: true, indexUpdated: false, indexError: "检索索引更新暂时不可用，请稍后重试",
    }));
    fireEvent.change(editor, { target: { value: "---\nname: 新标题\n---\n\n- 新正文\n" } });
    await userEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(saveMemory).toHaveBeenCalledWith("sp-work", {
      id: "digest/personal/pref-1.md",
      content: "---\nname: 新标题\n---\n\n- 新正文\n",
      baseMtime: "2026-11-23T09:30:00.123456+00:00",
    }));
    expect(await screen.findByText(/已保存，但检索索引更新未完成/)).toBeInTheDocument();
    expect(screen.getByText(/检索索引更新暂时不可用，请稍后重试/)).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "记忆原文" })).toBeNull();
  });

  it("409 冲突提示重新加载并保留编辑内容", async () => {
    const { saveMemory } = setup();
    await screen.findByText("回复简洁");
    await userEvent.click(screen.getByRole("button", { name: /编\s*辑/ }));
    const editor = await screen.findByRole("textbox", { name: "记忆原文" });
    fireEvent.change(editor, { target: { value: "尚未保存的草稿" } });
    saveMemory.mockResolvedValue({
      status: 409,
      body: { detail: { message: "该记忆已被更新，请重新加载" } },
    });
    await userEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("该记忆已被更新，请重新加载");
    expect((screen.getByRole("textbox", { name: "记忆原文" }) as HTMLTextAreaElement).value)
      .toBe("尚未保存的草稿");
  });

  it("未保存修改切换条目前确认，确认后丢弃修改并切换", async () => {
    const { memoryEntry, saveMemory } = setup({
      rows: [pref1, pref2, run1, know1, daily1],
      memories: ok({ memories: [pref1, pref2, run1, know1, daily1] }),
    });
    await screen.findByText("回复简洁");
    await userEvent.click(screen.getByRole("button", { name: /编\s*辑/ }));
    const editor = await screen.findByRole("textbox", { name: "记忆原文" });
    fireEvent.change(editor, { target: { value: "有未保存修改" } });
    await userEvent.click(screen.getByRole("button", { name: "排版偏好" }));
    expect(await screen.findByText("放弃未保存的修改？")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(await screen.findByText("标题分点")).toBeInTheDocument();
    await waitFor(() => expect(memoryEntry).toHaveBeenCalledWith("sp-work", "digest/personal/pref-2.md"));
    expect(saveMemory).not.toHaveBeenCalled();
  });

  it("新建记忆默认个人偏好，可选择分类并提交后刷新选中新条目", async () => {
    const { createMemory, memories, memoryEntry } = setup();
    await screen.findByText("回复简洁");
    await userEvent.click(screen.getByRole("button", { name: "新建记忆" }));
    expect(screen.getByRole("radio", { name: "个人偏好" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "流程手册" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "知识" })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "标题" }), { target: { value: " 新流程 " } });
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "审批步骤" } });
    fireEvent.change(screen.getByRole("textbox", { name: "正文" }), { target: { value: "- 新正文\n" } });
    fireEvent.click(screen.getByRole("radio", { name: "流程手册" }));

    const createdRow: EntryRow = {
      id: "digest/procedure/新流程.md", category: "procedure", title: "新流程",
      description: "审批步骤", date: null, updated_at: "2026-11-24T10:00:00Z",
    };
    const createdDetail = detail(createdRow, "---\nname: 新流程\n---\n\n- 新正文\n", "2026-11-24T10:00:00+00:00");
    createMemory.mockImplementation(async () => {
      memories.mockResolvedValue(ok({ memories: [createdRow, ...defaultRows] }));
      return ok({ ok: true, indexUpdated: true });
    });
    memoryEntry.mockImplementation(async (_spaceId: string, entryId: string) => {
      if (entryId === createdRow.id) return ok(createdDetail as unknown as AuthCallResult["body"]);
      const item = detailMap[entryId];
      return ok(item as unknown as AuthCallResult["body"]);
    });
    await userEvent.click(screen.getByRole("button", { name: /创\s*建/ }));
    await waitFor(() => expect(createMemory).toHaveBeenCalledWith("sp-work", {
      category: "procedure",
      title: "新流程",
      description: "审批步骤",
      content: "- 新正文\n",
    }));
    await waitFor(() => expect(memoryEntry).toHaveBeenCalledWith("sp-work", createdRow.id));
    expect(await screen.findByText("新正文")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /流程手册/ }));
    expect(await screen.findByRole("button", { name: "新流程" })).toBeInTheDocument();
  });

  it("删除需二次确认，索引失败行内提示并刷新列表", async () => {
    const { deleteMemory, memories } = setup();
    await screen.findByText("回复简洁");
    await userEvent.click(screen.getByRole("button", { name: /删\s*除/ }));
    expect(await screen.findByText("确认删除记忆条目")).toBeInTheDocument();
    expect(deleteMemory).not.toHaveBeenCalled();
    deleteMemory.mockImplementation(async () => {
      memories.mockResolvedValue(ok({ memories: [run1, know1, daily1] }));
      return ok({ ok: true, indexUpdated: false, indexError: "检索索引更新暂时不可用，请稍后重试" });
    });
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: /删\s*除/ }),
    );
    await waitFor(() => expect(deleteMemory).toHaveBeenCalledWith("sp-work", "digest/personal/pref-1.md"));
    expect(await screen.findByText(/已删除，但检索索引更新未完成/)).toBeInTheDocument();
    expect(screen.getByText(/检索索引更新暂时不可用，请稍后重试/)).toBeInTheDocument();
    expect(await screen.findByText("公文流程正文")).toBeInTheDocument();
  });

  it("立即整理记忆调用 spaceId 并刷新列表", async () => {
    const { dream, memories } = setup();
    await screen.findByText("回复简洁");
    const callsBefore = memories.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: /立即整理记忆/ }));
    await waitFor(() => expect(dream).toHaveBeenCalledWith("sp-work"));
    await waitFor(() => expect(memories.mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it("空间查询失败显示错误和重试，不伪装成空态", async () => {
    setup({ list: { status: 503, body: { detail: "空间查询失败" } } });
    expect(await screen.findByText("工作空间加载失败")).toBeInTheDocument();
    expect(screen.queryByText("还没有自定义工作空间")).toBeNull();
    expect(screen.queryByText("该空间暂无记忆")).toBeNull();
    expect(screen.getByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
  });

  it("记忆查询失败显示错误和重试，不伪装成空态", async () => {
    setup({ memories: { status: 503, body: { detail: "记忆查询失败" } } });
    expect(await screen.findByText("记忆加载失败")).toBeInTheDocument();
    expect(screen.queryByText("该空间暂无记忆")).toBeNull();
    expect(screen.getByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
  });

  it("不展示当前生效模型提示区", async () => {
    setup();
    await screen.findByText("回复简洁");
    expect(screen.queryByRole("region", { name: "当前生效模型" })).toBeNull();
    expect(screen.queryByText("向量模型")).toBeNull();
    expect(screen.queryByText(/由平台统一配置/)).toBeNull();
  });
});

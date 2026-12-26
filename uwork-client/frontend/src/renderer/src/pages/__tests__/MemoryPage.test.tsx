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
const daily2: EntryRow = {
  id: "daily/2026-11-21/session-b.md", category: "daily", title: "较新会话",
  description: "", date: "2026-11-21", updated_at: "2026-11-21T09:30:00Z",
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
const daily2Detail = detail(daily2, "---\nname: 较新会话\n---\n\n- 较新会话正文\n", "2026-11-21T09:30:00.123456+00:00");

const detailMap: Record<string, EntryDetailPayload> = {
  [pref1.id]: pref1Detail,
  [pref2.id]: pref2Detail,
  [run1.id]: run1Detail,
  [know1.id]: know1Detail,
  [daily1.id]: daily1Detail,
  [daily2.id]: daily2Detail,
};

interface SetupOptions {
  list?: AuthCallResult;
  memories?: AuthCallResult;
  rows?: EntryRow[];
  rowsByScope?: Record<string, EntryRow[]>;
}

function setup(options: SetupOptions = {}) {
  const memories = vi.fn().mockImplementation(async (scope: string) => {
    if (options.memories !== undefined) return options.memories;
    if (options.rowsByScope !== undefined) {
      return ok({ memories: options.rowsByScope[scope] ?? [] });
    }
    return ok({ memories: options.rows ?? defaultRows });
  });
  const memoryEntry = vi.fn().mockImplementation(async (_scope: string, entryId: string) => {
    const item = detailMap[entryId];
    if (item === undefined) return { status: 404, body: { detail: { message: "记忆条目不存在" } } };
    return ok(item as unknown as AuthCallResult["body"]);
  });
  const createMemory = vi.fn().mockResolvedValue(ok({ ok: true, indexUpdated: true }));
  const saveMemory = vi.fn().mockResolvedValue(ok({ ok: true, indexUpdated: true }));
  const deleteMemory = vi.fn().mockResolvedValue(ok({ ok: true, indexUpdated: true }));
  const clearMemories = vi.fn().mockResolvedValue(ok({ ok: true, indexUpdated: true }));
  const dream = vi.fn().mockResolvedValue(ok({ ran: true }));
  const list = vi.fn().mockResolvedValue(options.list ?? ok({ spaces }));
  vi.stubGlobal("uwork", {
    workspace: {
      list, memories, memoryEntry, createMemory, saveMemory, deleteMemory, clearMemories, dream,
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
  return {
    ...view, list, memories, memoryEntry, createMemory, saveMemory,
    deleteMemory, clearMemories, dream,
  };
}

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MemoryPage", () => {
  it("默认对话固定首位并默认选中，不展示任务默认空间；分类改名且会话记录默认折叠", async () => {
    const { memories } = setup();
    const defaultButton = await screen.findByRole("button", { name: "默认对话" });
    const spaceButton = screen.getByRole("button", { name: "公文整理" });
    expect(
      defaultButton.compareDocumentPosition(spaceButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText("工作空间")).toBeInTheDocument();
    expect(screen.queryByText("默认空间 · 1")).toBeNull();
    expect(await screen.findByRole("button", { name: "简洁文风" })).toBeInTheDocument();
    expect(memories).toHaveBeenCalledWith("default");
    expect(memories).not.toHaveBeenCalledWith("sp-default");
    expect(screen.getByRole("button", { name: "操作 默认对话" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "操作 公文整理" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "新建记忆" })).toBeNull();
    expect(screen.queryByRole("button", { name: "立即整理记忆" })).toBeNull();
    expect(screen.queryByRole("button", { name: "清空默认对话记忆" })).toBeNull();

    expect(screen.getByRole("button", { name: /对话约定/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /操作流程/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /知识摘录/ })).toHaveAttribute("aria-expanded", "true");
    const dailyToggle = screen.getByRole("button", { name: /会话记录/ });
    expect(dailyToggle).toHaveAttribute("aria-expanded", "false");
    expect(dailyToggle.textContent).toContain("整理原料");
    expect(screen.queryByRole("button", { name: /个人偏好/ })).toBeNull();
    expect(
      within(screen.getByRole("button", { name: /对话约定/ })).getByText("1"),
    ).toBeInTheDocument();  });

  it("默认选中约定首条，详情剥离 frontmatter 并渲染正文与分类标签", async () => {
    const { memories, memoryEntry } = setup();
    expect(await screen.findByText("回复简洁")).toBeInTheDocument();
    expect(screen.getByText("少用术语")).toBeInTheDocument();
    const region = screen.getByRole("region", { name: "记忆详情" });
    expect(within(region).getByText("简洁文风")).toBeInTheDocument();
    expect(within(region).getByText("对话约定")).toBeInTheDocument();
    expect(within(region).getByText(/更新于 2026-11-23/)).toBeInTheDocument();
    expect(region.textContent).not.toContain("name:");
    expect(region.textContent).not.toContain("description:");
    expect(region.textContent).not.toContain("---");
    expect(memories).toHaveBeenCalledWith("default");
    await waitFor(() =>
      expect(memoryEntry).toHaveBeenCalledWith("default", "digest/personal/pref-1.md"),
    );
  });

  it("无约定时按 操作流程→知识摘录 选首条；仅会话记录时选最新一条", async () => {
    const { memoryEntry, unmount } = setup({
      rows: [run1, know1, daily1],
    });
    expect(await screen.findByText("公文流程正文")).toBeInTheDocument();
    await waitFor(() =>
      expect(memoryEntry).toHaveBeenCalledWith("default", "digest/procedure/run-1.md"),
    );
    unmount();

    setup({ rows: [daily1, daily2] });
    expect(await screen.findByText("较新会话正文")).toBeInTheDocument();
  });

  it("作用域行「···」菜单收拢操作：默认对话含清空，工作空间不含清空", async () => {
    const first = setup();
    await screen.findByText("回复简洁");
    await userEvent.click(screen.getByRole("button", { name: "操作 默认对话" }));
    expect(screen.getByRole("menuitem", { name: "新建记忆" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "立即整理记忆" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "清空默认对话记忆" })).toBeInTheDocument();
    first.unmount();

    setup();
    await screen.findByText("回复简洁");
    await userEvent.click(screen.getByRole("button", { name: "操作 公文整理" }));
    expect(screen.getByRole("menuitem", { name: "新建记忆" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "立即整理记忆" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "清空默认对话记忆" })).toBeNull();
  });

  it("切换到自定义空间：分类名为空间约定，通道传空间 id", async () => {
    const { memories, memoryEntry } = setup({
      rowsByScope: { default: [pref1], "sp-work": [pref2, know1] },
    });
    await screen.findByText("回复简洁");
    await userEvent.click(screen.getByRole("button", { name: "公文整理" }));
    await waitFor(() => expect(memories).toHaveBeenCalledWith("sp-work"));
    expect(await screen.findByText("标题分点")).toBeInTheDocument();
    await waitFor(() =>
      expect(memoryEntry).toHaveBeenCalledWith("sp-work", "digest/personal/pref-2.md"),
    );
    expect(screen.getByRole("button", { name: /空间约定/ })).toHaveAttribute("aria-expanded", "true");
    expect(within(screen.getByRole("region", { name: "记忆详情" })).getByText("空间约定"))
      .toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /对话约定/ })).toBeNull();
    expect(screen.getByRole("button", { name: "默认对话" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "清空默认对话记忆" })).toBeNull();
  });

  it("无自定义空间时不再整页空态，默认对话域照常可用", async () => {
    const { memories } = setup({ list: ok({ spaces: [spaces[0]] }) });
    expect(await screen.findByText("回复简洁")).toBeInTheDocument();
    expect(memories).toHaveBeenCalledWith("default");
    expect(screen.queryByText("还没有自定义工作空间")).toBeNull();
    expect(screen.queryByRole("button", { name: "公文整理" })).toBeNull();
    expect(screen.getByText("工作空间")).toBeInTheDocument();
  });

  it("空分类隐藏；作用域无任何记忆时右栏空态", async () => {
    setup({ rows: [pref1, daily1] });
    expect(await screen.findByRole("button", { name: "简洁文风" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /对话约定/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /会话记录/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /操作流程/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /知识摘录/ })).toBeNull();
  });

  it("作用域无记忆时右栏空态且不显示分类与个人偏好", async () => {
    setup({ memories: ok({ memories: [] }) });
    expect(await screen.findByText("该作用域暂无记忆")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /对话约定/ })).toBeNull();
    expect(screen.queryByText("个人偏好")).toBeNull();
  });

  it("展开会话记录按日期分组并选择条目；长期分类条目可直接选择", async () => {
    setup();
    await screen.findByRole("button", { name: "简洁文风" });
    await userEvent.click(screen.getByRole("button", { name: "公文流程" }));
    expect(await screen.findByText("公文流程正文")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "记忆详情" })).getByText("操作流程"))
      .toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "术语口径" }));
    expect(await screen.findByText("术语正文")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /会话记录/ }));
    expect(await screen.findByText("2026-11-20")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "会话要点" }));
    expect(await screen.findByText("会话记忆正文")).toBeInTheDocument();
  });

  it("详情复制正文并排除物理路径与原始相对路径", async () => {
    const { container } = setup();
    await screen.findByText("回复简洁");
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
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
    await waitFor(() => expect(saveMemory).toHaveBeenCalledWith("default", {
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
    });
    await screen.findByText("回复简洁");
    await userEvent.click(screen.getByRole("button", { name: /编\s*辑/ }));
    const editor = await screen.findByRole("textbox", { name: "记忆原文" });
    fireEvent.change(editor, { target: { value: "有未保存修改" } });
    await userEvent.click(screen.getByRole("button", { name: "排版偏好" }));
    expect(await screen.findByText("放弃未保存的修改？")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(await screen.findByText("标题分点")).toBeInTheDocument();
    await waitFor(() =>
      expect(memoryEntry).toHaveBeenCalledWith("default", "digest/personal/pref-2.md"),
    );
    expect(saveMemory).not.toHaveBeenCalled();
  });

  it("新建记忆：默认对话域分类为对话约定/操作流程/知识摘录，不含个人偏好", async () => {
    const { createMemory, memories, memoryEntry } = setup();
    await screen.findByText("回复简洁");
    await userEvent.click(screen.getByRole("button", { name: "操作 默认对话" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "新建记忆" }));
    expect(screen.getByRole("radio", { name: "对话约定" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "操作流程" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "知识摘录" })).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "个人偏好" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "标题" }), { target: { value: " 新流程 " } });
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "审批步骤" } });
    fireEvent.change(screen.getByRole("textbox", { name: "正文" }), { target: { value: "- 新正文\n" } });
    fireEvent.click(screen.getByRole("radio", { name: "操作流程" }));

    const createdRow: EntryRow = {
      id: "digest/procedure/新流程.md", category: "procedure", title: "新流程",
      description: "审批步骤", date: null, updated_at: "2026-11-24T10:00:00Z",
    };
    const createdDetail = detail(createdRow, "---\nname: 新流程\n---\n\n- 新正文\n", "2026-11-24T10:00:00+00:00");
    createMemory.mockImplementation(async () => {
      memories.mockResolvedValue(ok({ memories: [createdRow, ...defaultRows] }));
      return ok({ ok: true, indexUpdated: true });
    });
    memoryEntry.mockImplementation(async (_scope: string, entryId: string) => {
      if (entryId === createdRow.id) return ok(createdDetail as unknown as AuthCallResult["body"]);
      const item = detailMap[entryId];
      return ok(item as unknown as AuthCallResult["body"]);
    });
    await userEvent.click(screen.getByRole("button", { name: /创\s*建/ }));
    await waitFor(() => expect(createMemory).toHaveBeenCalledWith("default", {
      category: "procedure",
      title: "新流程",
      description: "审批步骤",
      content: "- 新正文\n",
    }));
    await waitFor(() => expect(memoryEntry).toHaveBeenCalledWith("default", createdRow.id));
    expect(await screen.findByText("新正文")).toBeInTheDocument();
  });

  it("新建记忆：自定义空间域分类默认空间约定", async () => {
    const { memories } = setup();
    await screen.findByText("回复简洁");
    await userEvent.click(screen.getByRole("button", { name: "操作 公文整理" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "新建记忆" }));
    await waitFor(() => expect(memories).toHaveBeenCalledWith("sp-work"));
    expect(await screen.findByRole("radio", { name: "空间约定" })).toBeChecked();
    expect(screen.queryByRole("radio", { name: "对话约定" })).toBeNull();
  });

  it("清空默认对话记忆：危险二次确认后调用通道、刷清选中并提示索引未更新", async () => {
    const { clearMemories, memories } = setup();
    await screen.findByText("回复简洁");
    await userEvent.click(screen.getByRole("button", { name: "操作 默认对话" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "清空默认对话记忆" }));
    expect(await screen.findByRole("dialog", { name: "确认清空默认对话记忆" })).toBeInTheDocument();
    expect(clearMemories).not.toHaveBeenCalled();
    clearMemories.mockImplementation(async () => {
      memories.mockResolvedValue(ok({ memories: [] }));
      return ok({
        ok: true, indexUpdated: false, indexError: "检索索引更新暂时不可用，请稍后重试",
      });
    });
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: /清\s*空/ }),
    );
    await waitFor(() => expect(clearMemories).toHaveBeenCalledWith("default"));
    expect(await screen.findByText(/已清空，但检索索引更新未完成/)).toBeInTheDocument();
    expect(screen.getByText(/检索索引更新暂时不可用，请稍后重试/)).toBeInTheDocument();
    expect(await screen.findByText("该作用域暂无记忆")).toBeInTheDocument();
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
    await waitFor(() => expect(deleteMemory).toHaveBeenCalledWith("default", "digest/personal/pref-1.md"));
    expect(await screen.findByText(/已删除，但检索索引更新未完成/)).toBeInTheDocument();
    expect(screen.getByText(/检索索引更新暂时不可用，请稍后重试/)).toBeInTheDocument();
    expect(await screen.findByText("公文流程正文")).toBeInTheDocument();
  });

  it("立即整理记忆按作用域调用并刷新列表", async () => {
    const { dream, memories } = setup();
    await screen.findByText("回复简洁");
    const callsBefore = memories.mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "操作 默认对话" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "立即整理记忆" }));
    await waitFor(() => expect(dream).toHaveBeenCalledWith("default"));
    await waitFor(() => expect(memories.mock.calls.length).toBeGreaterThan(callsBefore));

    await userEvent.click(screen.getByRole("button", { name: "公文整理" }));
    await waitFor(() => expect(memories).toHaveBeenCalledWith("sp-work"));
    await userEvent.click(screen.getByRole("button", { name: "操作 公文整理" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "立即整理记忆" }));
    await waitFor(() => expect(dream).toHaveBeenCalledWith("sp-work"));
  });

  it("空间查询失败显示错误和重试，不伪装成空态", async () => {
    setup({ list: { status: 503, body: { detail: "空间查询失败" } } });
    expect(await screen.findByText("工作空间加载失败")).toBeInTheDocument();
    expect(screen.queryByText("还没有自定义工作空间")).toBeNull();
    expect(screen.queryByText("该作用域暂无记忆")).toBeNull();
    expect(screen.getByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
  });

  it("记忆查询失败显示错误和重试，不伪装成空态", async () => {
    setup({ memories: { status: 503, body: { detail: "记忆查询失败" } } });
    expect(await screen.findByText("记忆加载失败")).toBeInTheDocument();
    expect(screen.queryByText("该作用域暂无记忆")).toBeNull();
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

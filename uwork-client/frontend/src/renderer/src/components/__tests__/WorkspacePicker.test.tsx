import { App as AntdApp } from "antd";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WorkspacePicker,
  type PickerSpace,
  type WorkspacePickerProps,
} from "../WorkspacePicker";

const spaces: PickerSpace[] = [
  {
    id: "sp-1", name: "公文整理", icon: "doc", color: "seal",
    updated_at: "2026-11-24T09:30:00Z", folderPath: "/Users/u/minutes", folderAvailable: true,
  },
  {
    id: "sp-2", name: "会议纪要", icon: "table", color: "blue",
    updated_at: "2026-11-23T09:30:00Z", folderPath: "/Users/u/meetings", folderAvailable: false,
  },
  {
    id: "sp-3", name: "状态未知", icon: "folder", color: "teal",
    updated_at: "2026-11-22T09:30:00Z", folderPath: null, folderAvailable: null,
  },
];

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}{location.search}</div>;
}

function renderPicker(overrides: Partial<WorkspacePickerProps> = {}) {
  const onChange = vi.fn();
  const onRenamed = vi.fn();
  const onCreated = vi.fn();
  const update = vi.fn().mockResolvedValue({ status: 200, body: { id: "sp-1" } });
  const create = vi.fn().mockResolvedValue({ status: 200, body: { id: "sp-new" } });
  vi.stubGlobal("uwork", {
    workspace: {
      update,
      create,
      pickFolder: vi.fn().mockResolvedValue({ canceled: false, path: "/Users/u/新材料" }),
    },
  });
  const view = render(
    <AntdApp>
      <MemoryRouter>
        <WorkspacePicker
          spaces={spaces}
          value={null}
          onChange={onChange}
          onRenamed={onRenamed}
          onCreated={onCreated}
          {...overrides}
        />
        <LocationProbe />
      </MemoryRouter>
    </AntdApp>,
  );
  return { onChange, onRenamed, onCreated, update, create, unmount: view.unmount };
}

async function openPicker() {
  await userEvent.click(screen.getByRole("button", { name: "工作空间" }));
  return screen.getByRole("dialog", { name: "选择工作空间" });
}

afterEach(() => vi.unstubAllGlobals());

describe("WorkspacePicker", () => {
  it("未选时显示选择工作空间，展开首项选中并可点选", async () => {
    const { onChange } = renderPicker();
    expect(screen.getByRole("button", { name: "工作空间" })).toHaveTextContent("选择工作空间");
    const dialog = await openPicker();
    expect(within(dialog).getByRole("option", { name: /不指定工作空间/ }))
      .toHaveAttribute("aria-selected", "true");
    await userEvent.click(within(dialog).getByRole("option", { name: /公文整理/ }));
    expect(onChange).toHaveBeenCalledWith("sp-1");
  });

  it("按名称与本机路径搜索，无结果显示空态", async () => {
    renderPicker();
    const dialog = await openPicker();
    const search = within(dialog).getByRole("textbox", { name: "搜索工作空间" });
    await userEvent.type(search, "minutes");
    expect(within(dialog).getByRole("option", { name: /公文整理/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole("option", { name: /会议纪要/ })).toBeNull();
    await userEvent.clear(search);
    await userEvent.type(search, "不存在");
    expect(within(dialog).getByText("没有匹配的工作空间")).toBeInTheDocument();
  });

  it("真实失效与状态未知都禁用，但提示不同", async () => {
    const { onChange } = renderPicker();
    const dialog = await openPicker();
    const broken = within(dialog).getByRole("option", { name: /会议纪要/ });
    const unknown = within(dialog).getByRole("option", { name: /状态未知/ });
    expect(broken).toHaveAttribute("aria-disabled", "true");
    expect(broken).toHaveAttribute("title", "文件夹不可用");
    expect(unknown).toHaveAttribute("aria-disabled", "true");
    expect(unknown).toHaveAttribute("title", "文件夹状态暂不可用");
    await userEvent.click(broken);
    await userEvent.click(unknown);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("加载与失败分支不伪装成空列表，并提供重试", async () => {
    const onRetry = vi.fn();
    const first = renderPicker({ loading: true, onRetry });
    let dialog = await openPicker();
    expect(within(dialog).getByText("工作空间加载中…")).toBeInTheDocument();
    expect(within(dialog).queryByText("没有匹配的工作空间")).toBeNull();
    first.unmount();
    renderPicker({ loadError: true, onRetry });
    dialog = await openPicker();
    expect(within(dialog).getByText("工作空间加载失败")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: /重\s*试/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("行内重命名提交 update 并刷新一次", async () => {
    const { update, onRenamed } = renderPicker();
    const dialog = await openPicker();
    await userEvent.click(within(dialog).getByRole("button", { name: "工作空间操作 公文整理" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "重命名" }));
    const input = within(dialog).getByRole("textbox", { name: "重命名工作空间" });
    await userEvent.clear(input);
    await userEvent.type(input, "公文整理二");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(update).toHaveBeenCalledWith("sp-1", { name: "公文整理二" }));
    expect(onRenamed).toHaveBeenCalledTimes(1);
  });

  it("行内菜单不再提供在设置中管理", async () => {
    renderPicker();
    const dialog = await openPicker();
    await userEvent.click(within(dialog).getByRole("button", { name: "工作空间操作 公文整理" }));
    expect(within(dialog).queryByRole("button", { name: "在设置中管理" })).toBeNull();
  });

  it("禁用时 chip 不可展开并说明锁定原因", () => {
    renderPicker({ disabled: true });
    const chip = screen.getByRole("button", { name: "工作空间" });
    expect(chip).toBeDisabled();
    expect(chip).toHaveAttribute("title", "会话建立后不可更改");
  });

  it("键盘可打开并选择工作空间，方向键/Home/End 在选项间移动并同步 roving tabindex", async () => {
    const { onChange } = renderPicker();
    const chip = screen.getByRole("button", { name: "工作空间" });
    chip.focus();
    await userEvent.keyboard("{Enter}");
    const dialog = screen.getByRole("dialog", { name: "选择工作空间" });
    const none = within(dialog).getByRole("option", { name: /不指定工作空间/ });
    expect(none).toHaveAttribute("tabindex", "0");
    none.focus();
    await userEvent.keyboard("{ArrowDown}");
    const first = within(dialog).getByRole("option", { name: /公文整理/ });
    expect(first).toHaveFocus();
    expect(first).toHaveAttribute("tabindex", "0");
    expect(none).toHaveAttribute("tabindex", "-1");
    await userEvent.keyboard("{End}");
    const last = within(dialog).getByRole("option", { name: /状态未知/ });
    expect(last).toHaveFocus();
    expect(last).toHaveAttribute("tabindex", "0");
    expect(first).toHaveAttribute("tabindex", "-1");
    await userEvent.keyboard("{Home}");
    expect(none).toHaveFocus();
    expect(none).toHaveAttribute("tabindex", "0");
    await userEvent.keyboard("{ArrowUp}");
    expect(last).toHaveFocus();

    first.focus();
    await userEvent.keyboard(" ");
    expect(onChange).toHaveBeenCalledWith("sp-1");
  });

  it("搜索框与行内重命名输入期间方向键不劫持选项焦点", async () => {
    renderPicker();
    const dialog = await openPicker();
    const search = within(dialog).getByRole("textbox", { name: "搜索工作空间" });
    search.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(search).toHaveFocus();

    await userEvent.click(within(dialog).getByRole("button", { name: "工作空间操作 公文整理" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "重命名" }));
    const rename = within(dialog).getByRole("textbox", { name: "重命名工作空间" });
    rename.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(rename).toHaveFocus();
  });

  it("allowNone=false 时不提供不指定项，禁用原因作为悬停说明", async () => {
    renderPicker({
      allowNone: false,
      spaces: [
        ...spaces,
        {
          id: "sp-archived", name: "旧项目（已归档）", icon: null, color: null,
          updated_at: "", folderPath: null, folderAvailable: false,
          disabledReason: "原工作空间已归档，保存保持不变",
        },
      ],
    });
    const dialog = await openPicker();
    expect(within(dialog).queryByRole("option", { name: /不指定工作空间/ })).toBeNull();
    expect(within(dialog).getByRole("option", { name: /旧项目（已归档）/ }))
      .toHaveAttribute("title", "原工作空间已归档，保存保持不变");
  });

  it("新建成功后刷新并选中新空间", async () => {
    const { onCreated, onChange } = renderPicker();
    const dialog = await openPicker();
    await userEvent.click(within(dialog).getByRole("button", { name: "＋ 新建工作空间" }));
    await userEvent.click(screen.getByRole("button", { name: /点击添加可读写文件夹/ }));
    await userEvent.click(screen.getByRole("button", { name: /创\s*建/ }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onChange).toHaveBeenCalledWith("sp-new");
  });
});

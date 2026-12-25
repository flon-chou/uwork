import { App as AntdApp } from "antd";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthCallResult } from "../../api";
import { CreateWorkspaceModal } from "../CreateWorkspaceModal";

const ok = (body: AuthCallResult["body"]): AuthCallResult => ({ status: 200, body });

function setup(create = vi.fn().mockResolvedValue(ok({ id: "sp-new" }))) {
  const pickFolder = vi.fn().mockResolvedValue({ canceled: false, path: "/Users/u/政务材料" });
  vi.stubGlobal("uwork", { workspace: { pickFolder, create } });
  return { pickFolder, create };
}

function renderModal(onCreated = vi.fn()) {
  const onCancel = vi.fn();
  render(
    <AntdApp>
      <CreateWorkspaceModal open onCancel={onCancel} onCreated={onCreated} />
    </AntdApp>,
  );
  return { onCancel, onCreated };
}

async function chooseFolder() {
  await userEvent.click(screen.getByRole("button", { name: /点击添加可读写文件夹/ }));
  await waitFor(() => expect(screen.getByLabelText("名称")).toHaveValue("政务材料"));
}

afterEach(() => vi.unstubAllGlobals());

describe("CreateWorkspaceModal", () => {
  it("未选目录不可创建，选目录后回填末级名称", async () => {
    const { pickFolder } = setup();
    renderModal();
    expect(screen.getByRole("button", { name: /创\s*建/ })).toBeDisabled();
    await chooseFolder();
    expect(pickFolder).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /创\s*建/ })).toBeEnabled();
  });

  it("提交名称、图标、颜色与首文件夹并回调新空间", async () => {
    const { create } = setup();
    const { onCreated } = renderModal();
    await chooseFolder();
    await userEvent.click(screen.getByRole("radio", { name: "图标：文档" }));
    await userEvent.click(screen.getByRole("radio", { name: "颜色：印章红" }));
    await userEvent.click(screen.getByRole("button", { name: /创\s*建/ }));
    await waitFor(() => expect(create).toHaveBeenCalledWith("政务材料", {
      icon: "doc",
      color: "seal",
      folder: { real_path: "/Users/u/政务材料", confirmed: false },
    }));
    expect(onCreated).toHaveBeenCalledWith("sp-new");
  });

  it("可移动盘确认错误码显示确认框，勾选后携带 confirmed 重试", async () => {
    const create = vi.fn()
      .mockResolvedValueOnce({
        status: 422,
        body: { detail: { code: "SPACE_FOLDER_CONFIRM_REQUIRED", message: "请确认网络盘" } },
      })
      .mockResolvedValueOnce(ok({ id: "sp-new" }));
    setup(create);
    const { onCreated } = renderModal();
    await chooseFolder();
    await userEvent.click(screen.getByRole("button", { name: /创\s*建/ }));
    expect(await screen.findByRole("checkbox")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /创\s*建/ })).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: /创\s*建/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1][1].folder.confirmed).toBe(true);
    expect(onCreated).toHaveBeenCalledWith("sp-new");
  });

  it("选目录后可清空名称并重输自定义名；空名不可创建", async () => {
    const { create } = setup();
    renderModal();
    await chooseFolder();
    const input = screen.getByLabelText("名称");
    expect(input).toHaveValue("政务材料");
    await userEvent.clear(input);
    expect(input).toHaveValue("");
    expect(screen.getByRole("button", { name: /创\s*建/ })).toBeDisabled();
    await userEvent.type(input, "自定义空间");
    expect(input).toHaveValue("自定义空间");
    expect(screen.getByRole("button", { name: /创\s*建/ })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: /创\s*建/ }));
    await waitFor(() => expect(create).toHaveBeenCalledWith("自定义空间", {
      icon: "folder",
      color: "teal",
      folder: { real_path: "/Users/u/政务材料", confirmed: false },
    }));
  });

  it("重名显示真实消息并保留弹窗与已填内容", async () => {
    const create = vi.fn().mockResolvedValue({
      status: 409,
      body: { detail: { code: "SPACE_NAME_TAKEN", message: "已存在同名活跃空间：政务材料" } },
    });
    setup(create);
    const { onCreated } = renderModal();
    await chooseFolder();
    await userEvent.click(screen.getByRole("button", { name: /创\s*建/ }));
    expect(await screen.findByText("工作空间名称已存在，请换一个名称。")).toBeInTheDocument();
    expect(screen.getByLabelText("名称")).toHaveValue("政务材料");
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("IPC 拒绝显示固定失败提示", async () => {
    setup(vi.fn().mockRejectedValue(new Error("ipc down")));
    renderModal();
    await chooseFolder();
    await userEvent.click(screen.getByRole("button", { name: /创\s*建/ }));
    expect(await screen.findByText("工作空间创建失败，请重试")).toBeInTheDocument();
  });
});

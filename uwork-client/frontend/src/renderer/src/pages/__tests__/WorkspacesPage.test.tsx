import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthCallResult } from "../../api";
import { WorkspacesPage } from "../settings/WorkspacesPage";

const ok = (body: AuthCallResult["body"]): AuthCallResult => ({ status: 200, body });
const spaces = [
  { id: "sp-default", name: "默认空间 · 1", kind: "default", status: "active", icon: null, color: null, updated_at: "2026-11-24T09:30:00Z" },
  { id: "sp-work", name: "公文整理", kind: "normal", status: "active", icon: "doc", color: "seal", updated_at: "2026-11-24T09:30:00Z" },
];

function setup(listResult: AuthCallResult = ok({ spaces })) {
  const list = vi.fn().mockResolvedValue(listResult);
  const update = vi.fn().mockResolvedValue(ok({ id: "sp-work" }));
  const folders = vi.fn().mockResolvedValue(ok({ folders: [
    { id: "f1", real_path: "/Users/u/公文", is_primary: true, available: true },
    { id: "f2", real_path: "/Users/u/附件", is_primary: false, available: true },
  ] }));
  const pickFolder = vi.fn().mockResolvedValue({ canceled: false, path: "/Users/u/新材料" });
  const bindFolder = vi.fn().mockResolvedValue(ok({}));
  const setPrimary = vi.fn().mockResolvedValue(ok({}));
  const unbind = vi.fn().mockResolvedValue(ok({}));
  const archive = vi.fn().mockResolvedValue(ok({}));
  const convertDefault = vi.fn().mockResolvedValue(ok({}));
  const create = vi.fn().mockResolvedValue(ok({ id: "sp-new" }));
  vi.stubGlobal("uwork", { workspace: { list, update, folders, pickFolder, bindFolder, setPrimary, unbind, archive, convertDefault, create } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/settings/workspaces?space=sp-work"]}><WorkspacesPage /></MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, list, update, folders, pickFolder, bindFolder, setPrimary, unbind, archive, convertDefault, create };
}

afterEach(() => vi.unstubAllGlobals());

describe("WorkspacesPage", () => {
  it("空间查询失败显示错误和重试，不伪装成空态", async () => {
    setup({ status: 503, body: { detail: "空间查询失败" } });
    expect(await screen.findByText("工作空间加载失败")).toBeInTheDocument();
    expect(screen.queryByText("暂无自定义空间")).toBeNull();
    expect(screen.queryByText("选择左侧工作空间进行维护")).toBeNull();
    expect(screen.getByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
  });

  it("同时列出普通与默认空间，名称/图标/颜色一次保存", async () => {
    const { update } = setup();
    expect(await screen.findByRole("button", { name: "公文整理" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "默认空间 · 1" })).toBeInTheDocument();
    const name = screen.getByLabelText("名称");
    await userEvent.clear(name);
    await userEvent.type(name, "公文整理二");
    await userEvent.click(screen.getByRole("radio", { name: "图标：表格" }));
    await userEvent.click(screen.getByRole("radio", { name: "颜色：蓝色" }));
    await userEvent.click(screen.getByRole("button", { name: "保存更改" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("sp-work", {
      name: "公文整理二", icon: "table", color: "blue",
    }));
  });

  it("直接进入默认选中第一项，默认空间可转普通且无删除入口", async () => {
    const { convertDefault } = setup(ok({ spaces }));
    await userEvent.click(await screen.findByRole("button", { name: "默认空间 · 1" }));
    expect(screen.getByLabelText("名称")).toHaveValue("默认空间 · 1");
    expect(screen.queryByRole("button", { name: "删除空间" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "转为普通空间" }));
    await waitFor(() => expect(convertDefault).toHaveBeenCalledWith("sp-default"));
  });

  it("有未保存改动时切换空间先确认", async () => {
    setup();
    const name = await screen.findByLabelText("名称");
    await userEvent.type(name, "修改");
    await userEvent.click(screen.getByRole("button", { name: "默认空间 · 1" }));
    expect(await screen.findByText("有未保存的更改")).toBeInTheDocument();
    expect(screen.getByLabelText("名称")).toHaveValue("公文整理修改");
  });

  it("添加文件夹走系统选择器，不提供手输路径", async () => {
    const { pickFolder, bindFolder } = setup();
    await screen.findByRole("button", { name: "公文整理" });
    await userEvent.click(await screen.findByRole("button", { name: /添加文件夹/ }));
    await waitFor(() => expect(pickFolder).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(bindFolder).toHaveBeenCalledWith("sp-work", "/Users/u/新材料", false));
    expect(screen.queryByLabelText("绑定目录路径")).toBeNull();
    await waitFor(() => expect(screen.queryAllByText("/Users/u/新材料")).toHaveLength(0));
  });

  it("确认错误码显示内联确认，勾选后携带 true 重试", async () => {
    const { bindFolder } = setup();
    bindFolder.mockResolvedValueOnce({
      status: 422,
      body: { detail: { code: "SPACE_FOLDER_CONFIRM_REQUIRED", message: "请确认网络盘" } },
    });
    await screen.findByRole("button", { name: "公文整理" });
    await userEvent.click(await screen.findByRole("button", { name: /添加文件夹/ }));
    expect(await screen.findByRole("checkbox")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: "确认绑定" }));
    await waitFor(() => expect(bindFolder).toHaveBeenCalledTimes(2));
    expect(bindFolder.mock.calls[1][2]).toBe(true);
  });

  it("设为主需二次确认", async () => {
    const { setPrimary } = setup();
    await screen.findByRole("button", { name: "公文整理" });
    await userEvent.click(await screen.findByRole("button", { name: "设为主" }));
    expect(await screen.findByText("确认设为主文件夹")).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认设主" }));
    await waitFor(() => expect(setPrimary).toHaveBeenCalledWith("sp-work", "f2"));
  });

  it("解绑需二次确认", async () => {
    const { unbind } = setup();
    await screen.findByRole("button", { name: "公文整理" });
    await userEvent.click((await screen.findAllByRole("button", { name: "解绑" }))[0]);
    const title = await screen.findByText("确认解绑文件夹");
    const dialog = title.closest('[role="dialog"]') as HTMLElement;
    await userEvent.click(within(dialog).getByRole("button", { name: "确认解绑" }));
    await waitFor(() => expect(unbind).toHaveBeenCalledWith("sp-work", "f1"));
  });

  it("归档需二次确认且不删除磁盘文件", async () => {
    const { archive } = setup();
    await screen.findByRole("button", { name: "公文整理" });
    await userEvent.click(screen.getByRole("button", { name: "归档空间" }));
    expect(await screen.findByText("只归档空间，不删除磁盘文件。")).toBeInTheDocument();
    const dialog = screen.getByText("只归档空间，不删除磁盘文件。").closest('[role="dialog"]') as HTMLElement;
    await userEvent.click(within(dialog).getByRole("button", { name: "确认归档" }));
    await waitFor(() => expect(archive).toHaveBeenCalledWith("sp-work"));
  });
});

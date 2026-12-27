import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthCallResult } from "../../api";
import { accountKey } from "../../queries/keys";
import { KbSpaceBindingDialog } from "../knowledge/KbSpaceBindingDialog";

const ok = (body: object = {}): AuthCallResult => ({ status: 200, body: body as Record<string, unknown> });

function spaceRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "sp1",
    name: "政务空间",
    kind: "normal",
    status: "active",
    default_session_id: null,
    owner_type: "account",
    owner_id: "acc-1",
    icon: "doc",
    color: "seal",
    updated_at: "",
    ...overrides,
  };
}

function renderDialog(options: {
  spaces?: Record<string, unknown>[];
  bound?: { space_id: string; name: string }[];
  bindKb?: (spaceId: string, kbId: string) => Promise<AuthCallResult>;
  unbindKb?: (spaceId: string, kbId: string) => Promise<AuthCallResult>;
} = {}) {
  const workspace = {
    list: vi.fn(async () => ok({
      spaces: options.spaces ?? [
        spaceRow(),
        spaceRow({ id: "sp2", name: "项目空间", icon: "folder", color: "blue" }),
      ],
    })),
    listKbs: vi.fn(async () => ok({ kbs: [] })),
    bindKb: vi.fn(options.bindKb ?? (async () => ok({ space_id: "sp2", kb_id: "kb-1" }))),
    unbindKb: vi.fn(options.unbindKb ?? (async () => ok({ space_id: "sp1", kb_id: "kb-1" }))),
  };
  const kb = {
    listSpaces: vi.fn(async () => ok({ spaces: options.bound ?? [{ space_id: "sp1", name: "政务空间" }] })),
  };
  vi.stubGlobal("uwork", { workspace, kb });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <KbSpaceBindingDialog open kbId="kb-1" kbName="甲库" onClose={onClose} />
      </AntdApp>
    </QueryClientProvider>,
  );
  return { workspace, kb, client, onClose };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("KbSpaceBindingDialog（US-CLI-206）", () => {
  it("仅列出自定义活跃工作空间，已绑空间回显勾选", async () => {
    renderDialog({
      spaces: [
        spaceRow(),
        spaceRow({ id: "sp2", name: "项目空间", icon: "folder", color: "blue" }),
        spaceRow({ id: "def", name: "默认空间", kind: "default" }),
        spaceRow({ id: "org", name: "组织空间", owner_type: "organization", owner_id: "org-1" }),
        spaceRow({ id: "arch", name: "归档空间", status: "archived" }),
      ],
    });
    expect(await screen.findByRole("dialog", { name: "绑定工作空间 · 甲库" })).toBeInTheDocument();
    expect(await screen.findByRole("checkbox", { name: /政务空间/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /项目空间/ })).not.toBeChecked();
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.queryByText("默认空间")).toBeNull();
    expect(screen.queryByText("组织空间")).toBeNull();
    expect(screen.queryByText("归档空间")).toBeNull();
  });

  it("确定按勾选差异提交：新增调 bindKb、取消勾选调 unbindKb", async () => {
    const { workspace, onClose } = renderDialog({ bound: [{ space_id: "sp1", name: "政务空间" }] });
    const first = await screen.findByRole("checkbox", { name: /政务空间/ });
    expect(first).toBeChecked();
    fireEvent.click(first);
    fireEvent.click(screen.getByRole("checkbox", { name: /项目空间/ }));
    const dialog = screen.getByRole("dialog", { name: "绑定工作空间 · 甲库" });
    fireEvent.click(within(dialog).getByRole("button", { name: /确\s*定/ }));
    await waitFor(() => expect(workspace.bindKb).toHaveBeenCalledWith("sp2", "kb-1"));
    await waitFor(() => expect(workspace.unbindKb).toHaveBeenCalledWith("sp1", "kb-1"));
    expect(onClose).toHaveBeenCalled();
    expect(await screen.findByText("已保存")).toBeInTheDocument();
  });

  it("支持按名称搜索工作空间", async () => {
    renderDialog();
    await screen.findByRole("checkbox", { name: /政务空间/ });
    fireEvent.change(screen.getByLabelText("搜索工作空间"), { target: { value: "项目" } });
    expect(screen.getByRole("checkbox", { name: /项目空间/ })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /政务空间/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("搜索工作空间"), { target: { value: "不存在" } });
    expect(screen.getByText("没有找到匹配的工作空间")).toBeInTheDocument();
  });

  it("绑定失败给用户语言提示且保持弹窗", async () => {
    const { onClose } = renderDialog({
      bound: [],
      bindKb: () => Promise.reject(new Error("ipc failed")),
    });
    expect(await screen.findByRole("dialog", { name: "绑定工作空间 · 甲库" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("checkbox", { name: /政务空间/ }));
    fireEvent.click(screen.getByRole("button", { name: /确\s*定/ }));
    expect(await screen.findByText("操作未完成，请稍后重试")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("绑定失败按内核错误码提示用户语言原因", async () => {
    const { onClose } = renderDialog({
      bound: [],
      bindKb: async () => ({
        status: 409,
        body: { detail: { code: "SPACE_KB_DEFAULT_SPACE_FORBIDDEN", message: "x" } },
      }),
    });
    expect(await screen.findByRole("dialog", { name: "绑定工作空间 · 甲库" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("checkbox", { name: /政务空间/ }));
    fireEvent.click(screen.getByRole("button", { name: /确\s*定/ }));
    expect(await screen.findByText("默认工作空间不支持绑定知识库")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("打开期间后台 refetch 不覆盖未保存勾选", async () => {
    const { kb, client } = renderDialog({ bound: [{ space_id: "sp1", name: "政务空间" }] });
    const first = await screen.findByRole("checkbox", { name: /政务空间/ });
    expect(first).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: /项目空间/ }));
    kb.listSpaces.mockImplementation(async () => ok({ spaces: [] }));
    await act(async () => {
      await client.refetchQueries({ queryKey: accountKey(null, "kb-spaces", "kb-1") });
    });
    expect(screen.getByRole("checkbox", { name: /政务空间/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /项目空间/ })).toBeChecked();
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderPanel } from "../settings/FolderPanel";
import type { AuthCallResult, SpaceRowView } from "../../api";

const ok = (body: Record<string, unknown>): Promise<AuthCallResult> => Promise.resolve({ status: 200, body });
const space: SpaceRowView = {
  id: "space-1",
  name: "政务空间",
  kind: "normal",
  status: "active",
  default_session_id: null,
  owner_type: "account",
  icon: null,
  color: null,
  updated_at: "",
};

function renderPanel(folders: Record<string, unknown>[], setPrimary = vi.fn(() => ok({}))) {
  vi.stubGlobal("uwork", {
    workspace: {
      folders: () => ok({ folders }),
      setPrimary,
      bindFolder: () => ok({}),
      unbind: () => ok({}),
      pickFolder: () => Promise.resolve({ canceled: true, path: null }),
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <FolderPanel space={space} />
      </AntdApp>
    </QueryClientProvider>,
  );
  return { setPrimary };
}

afterEach(() => vi.unstubAllGlobals());

describe("FolderPanel 用户文案", () => {
  it("空态说明默认目录，不暴露内部章节号", async () => {
    renderPanel([]);
    expect(await screen.findByText("暂无绑定文件夹；新会话会使用空间默认目录。")).toBeInTheDocument();
    expect(screen.queryByText(/§8\.2/)).not.toBeInTheDocument();
  });

  it("设主成功提示不暴露内部章节号", async () => {
    const { setPrimary } = renderPanel([
      { id: "folder-1", real_path: "/tmp/workspace", is_primary: false, available: true },
    ]);
    await userEvent.click(await screen.findByRole("button", { name: /设\s*为\s*主/ }));
    await userEvent.click(await screen.findByRole("button", { name: /确认设主/ }));
    await waitFor(() => expect(setPrimary).toHaveBeenCalledWith("space-1", "folder-1"));
    expect(await screen.findByText(/已设为主文件夹/)).not.toHaveTextContent("§8.3");
  });

  it("解绑按钮位于行尾操作区，不占行首 leading", async () => {
    renderPanel([
      { id: "folder-1", real_path: "/tmp/workspace", is_primary: true, available: true },
    ]);
    const row = (await screen.findByText("/tmp/workspace")).closest(".uw-data-row") as HTMLElement;
    expect(row.querySelector(".uw-data-row-leading")).toBeNull();
    const actions = row.querySelector(".uw-data-row-actions") as HTMLElement;
    expect(within(actions).getByText("主文件夹")).toBeInTheDocument();
    expect(within(actions).getByRole("button", { name: /解\s*绑/ })).toBeInTheDocument();
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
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
      <FolderPanel space={space} />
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
});

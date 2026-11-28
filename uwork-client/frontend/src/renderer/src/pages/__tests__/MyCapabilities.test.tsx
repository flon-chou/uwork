import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import MyCapabilities from "../MyCapabilities";
import type { AuthCallResult } from "../../api";

const ok = (body: Record<string, unknown>): Promise<AuthCallResult> => Promise.resolve({ status: 200, body });
const uninstallExpert = vi.fn(() => ok({}));
const uninstallCapability = vi.fn(() => ok({}));
const versionCheck = vi.fn(() => ok({ changes: [{ changed: true }] }));
const installedExpert = {
  expert_id: "expertaaaa222",
  name: "公文专家",
  summary: "整理公文",
  definition_version: 3,
  status: "installed",
  bindings: [{ kind: "skill", capability_id: "skillaaaa222" }],
  authorization_statuses: [{ capability_id: "connaaaaa222", state: "pending" }],
};
const installedCapability = {
  capability_id: "skillaaaa222",
  kind: "skill",
  version: "1.2.0",
  origin: "marketplace",
  status: "installed",
  directory: "/data/capabilities/skills/skillaaaa222",
  display_name: "公文著录技能",
};

const uworkStub = {
  experts: {
    installed: () => ok({ experts: [installedExpert] }),
    uninstall: uninstallExpert,
    versionCheck,
  },
  capabilities: {
    installed: () => ok({ capabilities: [installedCapability] }),
    uninstall: uninstallCapability,
  },
} as unknown as Window["uwork"];

function CurrentPath() {
  const location = useLocation();
  return <output data-testid="current-path">{location.pathname}{location.search}</output>;
}

function renderLibrary(path = "/library") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <CurrentPath />
        <Routes>
          <Route path="/library" element={<MyCapabilities />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("MyCapabilities", () => {
  it("默认激活专家页内 Tab，只渲染选中面板", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderLibrary();
    expect(await screen.findByRole("heading", { name: "我的能力" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "专家" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "专家" })).toHaveTextContent("已安装专家");
    expect(await screen.findByText("公文专家")).toBeInTheDocument();
    expect(screen.queryByRole("tabpanel", { name: "能力" })).not.toBeInTheDocument();
    expect(screen.queryByText("公文著录技能")).not.toBeInTheDocument();
  });

  it("能力深链恢复选中面板，不加载专家面板", async () => {
    const installed = vi.fn(() => ok({ experts: [installedExpert] }));
    vi.stubGlobal("uwork", { ...uworkStub, experts: { ...uworkStub.experts, installed } });
    renderLibrary("/library?type=capability");
    expect(await screen.findByText("公文著录技能")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "能力" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "能力" })).toHaveTextContent("已安装能力");
    expect(screen.queryByText("公文专家")).not.toBeInTheDocument();
    expect(installed).not.toHaveBeenCalled();
  });

  it("非法 type 回退专家并规范化 URL", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderLibrary("/library?type=unknown");
    expect(await screen.findByText("公文专家")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "专家" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.getByTestId("current-path")).toHaveTextContent("/library?type=expert"));
  });

  it("方向键只移动焦点，Enter 激活后才写 URL", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderLibrary();
    const expertTab = await screen.findByRole("tab", { name: "专家" });
    const capabilityTab = screen.getByRole("tab", { name: "能力" });
    await userEvent.click(expertTab);
    await userEvent.keyboard("{ArrowRight}");
    expect(capabilityTab).toHaveFocus();
    expect(expertTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("current-path")).toHaveTextContent("/library");
    await userEvent.keyboard("{Enter}");
    expect(capabilityTab).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("公文著录技能")).toBeInTheDocument();
    expect(screen.getByTestId("current-path")).toHaveTextContent("/library?type=capability");
  });

  it("专家停用与移除只存在于我的能力", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderLibrary();
    await screen.findByText("公文专家");
    expect(screen.getByTestId("card-title-button")).toHaveClass("uw-card-title-button");
    expect(screen.getByRole("button", { name: /停\s*用/ })).toHaveClass("ant-btn-default");
    expect(screen.getByRole("button", { name: /移\s*除/ })).toHaveClass("ant-btn-dangerous");
    expect(screen.getByRole("button", { name: "检查定义更新" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /停\s*用/ }));
    await userEvent.click(await screen.findByRole("button", { name: /确\s*认/ }));
    await waitFor(() => expect(uninstallExpert).toHaveBeenCalledWith("expertaaaa222", false));
  });

  it("能力卸载只存在于我的能力", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderLibrary("/library?type=capability");
    await screen.findByText("公文著录技能");
    expect(screen.getByRole("button", { name: /卸\s*载/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /卸\s*载/ }));
    await userEvent.click(await screen.findByRole("button", { name: /确\s*认/ }));
    await waitFor(() => expect(uninstallCapability).toHaveBeenCalledWith("skillaaaa222"));
  });

  it("已安装查询失败显示错误与重试，不伪装成空态", async () => {
    vi.stubGlobal("uwork", {
      ...uworkStub,
      experts: {
        ...uworkStub.experts,
        installed: () => Promise.resolve({ status: 503, body: { detail: "内核不可达" } }),
      },
    });
    renderLibrary();
    expect(await screen.findByText("专家清单读取失败")).toBeInTheDocument();
    expect(screen.getByText("专家清单读取失败").closest('[role="alert"]')).not.toBeNull();
    expect(screen.getByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
    expect(screen.queryByText("暂无内容")).not.toBeInTheDocument();
  });

  it("详情抽屉保留安装信息", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderLibrary("/library?type=capability");
    const title = await screen.findByRole("button", { name: "公文著录技能" });
    await userEvent.click(title);
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText("版本：1.2.0")).toBeInTheDocument();
    expect(within(drawer).getByText("来源：能力市场")).toBeInTheDocument();
  });
});

// T-b08 专家页组件测试：授权三态「缺授权」徽标、安装动作经 IPC、
// 版本探测变更提示（下一轮生效）、卸载二次确认文案（disabled 留绑定）。

import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {fireEvent, render, screen, waitFor} from "@testing-library/react";
import {MemoryRouter} from "react-router";
import {afterEach, describe, expect, it, vi} from "vitest";
import Experts from "../pages/Experts";
import type {AuthCallResult} from "../api";

const ok = (body: Record<string, unknown>): Promise<AuthCallResult> =>
  Promise.resolve({status: 200, body});

const installCalls: string[] = [];
let versionChanges: {changed: boolean}[] = [{changed: true}];

const uworkStub = {
  auth: {
    getAuthConfig: () => ok({}),
    requestCode: () => ok({}),
    register: () => ok({}),
    login: () => ok({}),
    restore: () => Promise.resolve({account: null}),
    logout: () => Promise.resolve({logged_out: true, remote_confirmed: true}),
    reset: () => ok({}),
    resetConfirm: () => ok({}),
  },
  app: {dataRoot: () => Promise.resolve("/tmp/uwork")},
  invite: {
    registerInvited: () => ok({}),
    accept: () => ok({}),
    onToken: () => () => {},
  },
  migration: {
    scan: () => ok({}),
    import: () => ok({}),
  },
  org: {
    me: () => ok({}),
    detail: () => ok({}),
    spaces: () => ok({}),
    createSpace: () => ok({}),
    leave: () => ok({}),
  },
  capabilities: {
    market: () => ok({}),
    installed: () => ok({}),
    install: () => ok({}),
    uninstall: () => ok({}),
  },
  experts: {
    market: () =>
      ok({items: [{expert_id: "expertbbbb333", name: "会议纪要专家",
                   summary: "整理纪要", definition_version: 2}]}),
    installed: () =>
      ok({experts: [{
        expert_id: "expertaaaa222", name: "公文专家", summary: "整理公文",
        definition_version: 3, status: "installed",
        bindings: [{kind: "skill", capability_id: "skillaaaa222"}],
        authorization_statuses: [
          {capability_id: "connaaaaa222", state: "pending"}],  // 缺授权
      }]}),
    install: (expertId: string) => {
      installCalls.push(expertId);
      return ok({expert_id: expertId, status: "installed",
                 authorization_statuses: [], backfilled: []});
    },
    uninstall: () => ok({}),
    versionCheck: () => ok({changes: versionChanges}),
  },
} as unknown as Window["uwork"];

function renderPage(): void {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Experts />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Experts 专家页", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    installCalls.length = 0;
    versionChanges = [{changed: true}];
  });

  it("已安装清单渲染＋缺授权徽标（SCENARIO-04 界面面）", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderPage();
    expect(await screen.findByText("公文专家")).toBeInTheDocument();
    expect(screen.getByTestId("auth-expertaaaa222")).toBeInTheDocument();
    expect(screen.getByText("绑定 1 项能力")).toBeInTheDocument();
  });

  it("已安装专家清单读取失败时显示失败与重试，不伪装成空态", async () => {
    vi.stubGlobal("uwork", {
      ...uworkStub,
      experts: {
        ...uworkStub.experts,
        installed: () => Promise.resolve({ status: 503, body: { detail: "内核不可达" } }),
      },
    });
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("专家清单读取失败");
    expect(screen.queryByText("暂无内容")).not.toBeInTheDocument();
  });

  it("市场安装动作经 IPC；人设不落渲染层说明", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderPage();
    expect(
      await screen.findByText(/人设存储在云端并实时下发/),
    ).toBeInTheDocument();
    expect(await screen.findByText("会议纪要专家")).toBeInTheDocument();
    const button = screen.getByRole("button", {name: /安\s*装/});
    fireEvent.click(button);
    await waitFor(() => expect(installCalls).toEqual(["expertbbbb333"]));
  });

  it("版本探测变更提示下一轮生效", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderPage();
    await screen.findByText("公文专家");
    fireEvent.click(screen.getByRole("button", {name: "检查定义更新"}));
    await waitFor(() =>
      expect(screen.getByText("专家定义已更新，下一轮对话生效")).toBeInTheDocument());
  });
});

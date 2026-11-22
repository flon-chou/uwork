// T-b09 迁移向导组件测试：检测→预览→报告三步、兼容项选择导入、
// 不兼容重装清单提示、范围红线说明文案、可跳过。

import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {fireEvent, render, screen, waitFor} from "@testing-library/react";
import {MemoryRouter} from "react-router";
import {afterEach, describe, expect, it, vi} from "vitest";
import MigrationWizard from "../pages/MigrationWizard";
import type {AuthCallResult} from "../api";

const ok = (body: Record<string, unknown>): Promise<AuthCallResult> =>
  Promise.resolve({status: 200, body});

const importCalls: string[][] = [];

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
    market: () => ok({}),
    installed: () => ok({}),
    install: () => ok({}),
    uninstall: () => ok({}),
    versionCheck: () => ok({}),
  },
  migration: {
    scan: () =>
      ok({
        items: [
          {id: "item000000001", kind: "skill", legacy_path: "skills/gongwen",
           display_name: "公文整理", compatible: true, reason: "",
           market_hint: ""},
          {id: "item000000002", kind: "connector", legacy_path: "connectors/old",
           display_name: "旧连接器", compatible: false,
           reason: "connector.json 不可解析", market_hint: "market:redo"},
        ],
        reinstall: [{legacy_path: "connectors/old", reason: "不可解析",
                     market_hint: "market:redo"}],
        skipped_residue: ["skills-cache"],
      }),
    import: (ids: string[]) => {
      importCalls.push(ids);
      return ok({
        imported: [{capability_id: "migraaaaa2223", legacy_path: "skills/gongwen",
                    display_name: "公文整理", badge: "自旧版本导入"}],
        reinstall: [{legacy_path: "connectors/old", market_hint: "market:redo"}],
        skipped: [], failed: [],
      });
    },
  },
} as unknown as Window["uwork"];

function renderPage(): ReturnType<typeof render> {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <MigrationWizard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("MigrationWizard 迁移向导", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    importCalls.length = 0;
  });

  it("检测→预览：兼容项渲染＋不兼容重装清单＋红线说明", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderPage();
    expect(screen.getByText(/账号凭证、会话历史、空间绑定与记忆不会被读取/))
      .toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name: "开始检测"}));
    expect(await screen.findByText("公文整理（技能）")).toBeInTheDocument();
    expect(screen.getByText(/1 项不兼容，已列入重装清单/)).toBeInTheDocument();
    expect(screen.getByText(/connectors\/old/)).toBeInTheDocument();
  });

  it("执行→报告：导入所选并显示来源徽标与重装指引", async () => {
    vi.stubGlobal("uwork", uworkStub);
    renderPage();
    fireEvent.click(screen.getByRole("button", {name: "开始检测"}));
    await screen.findByText("公文整理（技能）");
    fireEvent.click(screen.getByRole("button", {name: /导入所选/}));
    await waitFor(() => expect(importCalls).toEqual([["item000000001"]]));
    expect(await screen.findByText(/成功导入 1 项/)).toBeInTheDocument();
    expect(screen.getByText(/重装清单/)).toBeInTheDocument();
  });
});

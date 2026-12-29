// G3 内置技能行（§3.12.4）：能力页可见并给简短引导，无启停/卸载/详情动作，不设独立创建器按钮。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { MemoryRouter } from "react-router";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "../../../authStore";
import { CapabilitiesPage, builtinSkillGuide } from "../CapabilitiesPage";

const builtinCreator = {
  capability_id: "623julb6ndal",
  kind: "skill",
  version: "11c3116e6a60",
  origin: "builtin",
  status: "installed",
  directory: "",
  name: "plugin-creator",
  display_name: "plugin-creator",
  summary: "当用户想创建、新建或做一个插件、技能或连接器组合时使用",
  enabled: true,
  references: [],
};

function stubBridge(): void {
  vi.stubGlobal("uwork", {
    auth: { getLastAccount: vi.fn(async () => ({ email: null })) },
    capabilities: {
      market: vi.fn(async () => ({ status: 200, body: { items: [] } })),
      marketCategories: vi.fn(async () => ({ status: 200, body: { categories: [] } })),
      installed: vi.fn(async () => ({ status: 200, body: { capabilities: [builtinCreator] } })),
      hooks: vi.fn(async () => ({ status: 200, body: { hooks: [], skipped: [] } })),
      install: vi.fn(async () => ({ status: 200, body: {} })),
      uninstall: vi.fn(async () => ({ status: 200, body: {} })),
      setEnabled: vi.fn(async () => ({ status: 200, body: {} })),
      iconDataUrl: vi.fn(async () => null),
      secrets: {
        list: vi.fn(async () => ({ status: 200, body: { connectors: [] } })),
        set: vi.fn(async () => ({ status: 200, body: {} })),
        revoke: vi.fn(async () => ({ status: 200, body: {} })),
      },
    },
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AntdApp>
          <CapabilitiesPage />
        </AntdApp>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  authStore.set({ accountId: "acct-1", email: "user@example.com" });
});

afterEach(() => {
  authStore.set(null);
  vi.unstubAllGlobals();
});

describe("我的能力 · 内置技能行（G3）", () => {
  it("plugin-creator 可见并给简短引导文案，无启停/操作入口与独立创建按钮", async () => {
    stubBridge();
    renderPage();
    expect(await screen.findByText("plugin-creator")).toBeInTheDocument();
    expect(screen.getByText(/在对话中描述想创建的插件即可启动创建器/)).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", { name: "操作 plugin-creator" })).toBeNull();
    expect(screen.queryByRole("button", { name: /创建/ })).toBeNull();
  });

  it("引导文案按内置声明名区分创建器与其他内置技能", () => {
    expect(builtinSkillGuide({
      capability_id: "aaaaaaaaaaaa",
      name: "plugin-creator",
      display_name: "plugin-creator",
    })).toBe("在对话中描述想创建的插件即可启动创建器");
    expect(builtinSkillGuide({
      capability_id: "bbbbbbbbbbbb",
      name: "other-skill",
      display_name: "其他技能",
    })).toBe("在对话中直接描述需求即可使用");
  });
});

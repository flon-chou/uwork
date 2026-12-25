// G1（§2/D1 三端一致）：我的能力列表消费 icon_key 资产图标——能力级 icon_key →
// 版本 capability_json.icon_key → 类型默认；资产经 D10a 桥 capabilities:iconDataUrl 读取，
// 无图标/取图失败回退类型默认（禁文字图标）。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { MemoryRouter } from "react-router";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CapabilitiesPage } from "../CapabilitiesPage";
import { capabilityIconKey } from "../../../components/CapabilityIcon";

const PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

const installedRows = [
  {
    capability_id: "capicon00001",
    kind: "plugin",
    version: "1.0.0",
    origin: "marketplace",
    status: "installed",
    directory: "/tmp/capicon00001",
    display_name: "带资产图标的插件",
    enabled: true,
  },
  {
    capability_id: "capicon00002",
    kind: "plugin",
    version: "1.0.0",
    origin: "manual",
    status: "installed",
    directory: "/tmp/capicon00002",
    display_name: "无图标插件",
    enabled: false,
  },
];

/** 市场行（键后缀区分用例：渲染层按键缓存资产，跨用例不复用）。 */
function marketItems(suffix: string) {
  return [
    {
      capability_id: "capicon00001",
      kind: "plugin",
      publisher: "发布者",
      display_name: "带资产图标的插件",
      summary: null,
      icon_key: `icon-level-${suffix}`,
      versions: [{ version: "1.0.0", archive_sha256: "sha" }],
    },
  ];
}

function stubBridge(
    iconDataUrl: (iconKey: string) => Promise<string | null>,
    suffix = "a",
): void {
  vi.stubGlobal("uwork", {
    auth: { getLastAccount: vi.fn(async () => ({ email: null })) },
    capabilities: {
      market: vi.fn(async () => ({ status: 200, body: { items: marketItems(suffix) } })),
      installed: vi.fn(async () => ({ status: 200, body: { capabilities: installedRows } })),
      install: vi.fn(async () => ({ status: 200, body: {} })),
      uninstall: vi.fn(async () => ({ status: 200, body: {} })),
      setEnabled: vi.fn(async () => ({ status: 200, body: {} })),
      iconDataUrl: vi.fn(iconDataUrl),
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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("我的能力资产图标（G1）", () => {
  it("图标键解析：能力级 icon_key → 版本 capability_json.icon_key → 无", () => {
    const base = { capability_id: "x", kind: "plugin", publisher: "p", display_name: "x", summary: null };
    expect(capabilityIconKey({
      ...base, icon_key: "icon-level",
      versions: [{ version: "1.0.0", archive_sha256: "s" }],
    })).toBe("icon-level");
    expect(capabilityIconKey({
      ...base, icon_key: null,
      versions: [{ version: "1.0.0", archive_sha256: "s", capability_json: { icon_key: "icon-version" } }],
    })).toBe("icon-version");
    expect(capabilityIconKey({
      ...base, icon_key: null,
      versions: [{ version: "1.0.0", archive_sha256: "s" }],
    })).toBeNull();
  });

  it("有 icon_key 走桥渲染资产；无图标回退类型默认；均无文字图标", async () => {
    const requested: string[] = [];
    stubBridge(async (iconKey: string) => {
      requested.push(iconKey);
      return iconKey === "icon-level-a" ? PNG_DATA_URL : null;
    });
    renderPage();
    await screen.findByText("带资产图标的插件");

    await waitFor(() => {
      expect(document.querySelectorAll(
        ".uw-cap-row-icon img:not([data-capability-icon])")).toHaveLength(1);
    });
    const image = document.querySelector(
      ".uw-cap-row-icon img:not([data-capability-icon])") as HTMLImageElement;
    expect(image.getAttribute("src")).toBe(PNG_DATA_URL);
    expect(requested).toContain("icon-level-a");

    const tiles = [...document.querySelectorAll(".uw-cap-row-icon")];
    expect(tiles).toHaveLength(2);
    expect(tiles[1].querySelector("img:not([data-capability-icon])")).toBeNull();
    expect(tiles[1].querySelector('img[data-capability-icon="plugin"]')).not.toBeNull();
    expect(tiles[0].textContent).toBe("");
    expect(tiles[1].textContent).toBe("");
  });

  it("取图失败不抛：回退类型默认图标", async () => {
    stubBridge(async () => {
      throw new Error("桥不可用");
    }, "b");
    renderPage();
    await screen.findByText("带资产图标的插件");
    await waitFor(() => {
      expect(document.querySelectorAll(
        ".uw-cap-row-icon img:not([data-capability-icon])")).toHaveLength(0);
    });
    expect(document.querySelectorAll(
      ".uw-cap-row-icon img[data-capability-icon]").length).toBe(2);
  });
});
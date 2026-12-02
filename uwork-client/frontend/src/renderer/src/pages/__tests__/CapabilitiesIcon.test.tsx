// D10a：市场资产图标渲染（与管理端同源口径：能力级 icon_key → 版本 capability_json.icon_key
// → 类型默认；资产读取经主进程桥，失败/无图标回退类型默认，禁文字图标）。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import Capabilities, { capabilityIconKey } from "../Capabilities";

const PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

/** 三类市场行（键后缀区分用例：渲染层按键缓存资产，跨用例不复用）。 */
function makeItems(suffix: string) {
  return [
    {
      capability_id: "capicon00001",
      kind: "plugin",
      display_name: "能力级图标能力",
      summary: null,
      publisher: "发布者",
      icon_key: `icon-level-${suffix}`,
      versions: [{ version: "1.0.0", archive_sha256: "sha-1" }],
    },
    {
      capability_id: "capicon00002",
      kind: "skill",
      display_name: "版本级图标能力",
      summary: null,
      publisher: "发布者",
      icon_key: null,
      versions: [{
        version: "1.0.0",
        archive_sha256: "sha-2",
        capability_json: { icon_key: `icon-version-${suffix}` },
      }],
    },
    {
      capability_id: "capicon00003",
      kind: "connector",
      display_name: "无图标能力",
      summary: null,
      publisher: "发布者",
      icon_key: null,
      versions: [{ version: "1.0.0", archive_sha256: "sha-3" }],
    },
  ];
}

function stubBridge(
    iconDataUrl: (iconKey: string) => Promise<string | null>,
    items = makeItems("a"),
): void {
  vi.stubGlobal("uwork", {
    capabilities: {
      market: vi.fn(async () => ({ status: 200, body: { items } })),
      installed: vi.fn(async () => ({ status: 200, body: { capabilities: [] } })),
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
    org: { me: vi.fn(async () => ({ status: 200, body: {} })) },
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Capabilities />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function iconTiles(): HTMLElement[] {
  return [...document.querySelectorAll(".uw-market-card-icon")] as HTMLElement[];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("市场资产图标（D10a）", () => {
  it("图标键解析：能力级 icon_key → 版本 capability_json.icon_key → 无", () => {
    const items = makeItems("parse");
    expect(capabilityIconKey(items[0] as never)).toBe("icon-level-parse");
    expect(capabilityIconKey(items[1] as never)).toBe("icon-version-parse");
    expect(capabilityIconKey(items[2] as never)).toBeNull();
  });

  it("能力级图标取资产渲染；版本级图标失败与无图标均回退类型默认（禁文字图标）", async () => {
    const requested: string[] = [];
    stubBridge(async (iconKey: string) => {
      requested.push(iconKey);
      return iconKey === "icon-level-a" ? PNG_DATA_URL : null;
    });
    renderPage();
    await screen.findByText("能力级图标能力");

    await waitFor(() => {
      const images = document.querySelectorAll(".uw-market-card-icon img");
      expect(images).toHaveLength(1);
    });
    const image = document.querySelector(".uw-market-card-icon img") as HTMLImageElement;
    expect(image.getAttribute("src")).toBe(PNG_DATA_URL);
    expect(requested).toContain("icon-level-a");
    expect(requested).toContain("icon-version-a");

    // 版本级取图失败 → 类型默认图标；无图标能力 → 类型默认图标（均非文字图标）
    const tiles = iconTiles();
    expect(tiles).toHaveLength(3);
    expect(tiles[1].querySelector("img")).toBeNull();
    expect(tiles[1].querySelector("svg")).not.toBeNull();
    expect(tiles[2].querySelector("img")).toBeNull();
    expect(tiles[2].querySelector("svg")).not.toBeNull();
    expect(tiles[2].textContent).toBe("");
  });

  it("图标资产桥失败不抛：整体回退类型默认图标", async () => {
    stubBridge(async () => {
      throw new Error("桥不可用");
    }, makeItems("b"));
    renderPage();
    await screen.findByText("能力级图标能力");
    await waitFor(() => {
      expect(document.querySelectorAll(".uw-market-card-icon img")).toHaveLength(0);
    });
    expect(document.querySelectorAll(".uw-market-card-icon svg").length).toBe(3);
  });
});

// 我的能力·导入弹窗（F 泳道；§3.12.1）：单一 zip/目录来源＋主操作「预览」＋
// 预览主次分区（授权常显、方言/跳过/文件清单折叠）；多值授权要素逐项披露对齐内核
// values 多值形状（空 values 项只渲染标签，无冒号尾巴）。

import { App as AntdApp } from "antd";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import ImportCapabilityModal from "../ImportCapabilityModal";

function stubPreview(body: Record<string, unknown>): void {
  vi.stubGlobal("uwork", {
    capabilities: {
      importPreview: vi.fn(async () => ({ status: 200, body })),
      import: vi.fn(async () => ({ status: 200, body: {} })),
    },
  });
}

function renderModal(kind: "plugin" | "skill" | "connector" | null = null) {
  return render(
    <AntdApp>
      <ImportCapabilityModal
        open
        kind={kind}
        onClose={() => {}}
        onImported={() => {}}
      />
    </AntdApp>,
  );
}

describe("我的能力 · 导入预览披露（F）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("连接器多值授权要素逐项披露（凭证键两键均在，空 values 无冒号尾巴）", async () => {
    stubPreview({
      kind: "connector",
      display_name: "演示连接器",
      entries: ["connector.json"],
      authorization: [
        { label: "命令", values: ["npx"] },
        { label: "参数", values: ["-y", "@demo/server"] },
        { label: "URL", values: [] },
        { label: "凭证键", values: ["API_KEY", "BASE_URL"] },
      ],
      archive_path: "/data/cache/import-staging/aa/demo.zip",
    });
    renderModal();
    await userEvent.click(screen.getByRole("button", { name: /预\s*览/ }));
    expect(await screen.findByText("演示连接器")).toBeInTheDocument();
    // 多值项：凭证键两键均在场
    expect(screen.getByText(/API_KEY/)).toBeInTheDocument();
    expect(screen.getByText(/BASE_URL/)).toBeInTheDocument();
    // 空 values 项只渲染标签，不渲染冒号尾巴
    const urlItem = screen.getByText("URL").closest("li");
    expect(urlItem?.textContent).toBe("URL");
  });

  it("导入预览披露方言识别与跳过组件分区（次区默认折叠，展开可见）", async () => {
    stubPreview({
      kind: "plugin",
      display_name: "方言插件",
      entries: ["plugin.json", "commands/review.md"],
      authorization: [{ label: "组件绑定", values: ["skill:review"] }],
      dialect: "claude-code",
      skipped: ["output-styles:compact", "lsp:server-x"],
      archive_path: "/data/cache/import-staging/bb/demo.zip",
    });
    renderModal();
    await userEvent.click(screen.getByRole("button", { name: /预\s*览/ }));

    // 主区：授权要素常显
    expect(await screen.findByText("授权要素")).toBeInTheDocument();
    expect(screen.getByText("组件绑定")).toBeInTheDocument();

    // 次区：方言/跳过/文件清单默认折叠，点击后可见
    expect(screen.queryByText("Claude Code 方言")).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("方言识别"));
    expect(await screen.findByText("Claude Code 方言")).toBeInTheDocument();

    expect(screen.getByText("跳过组件（2）")).toBeInTheDocument();
    expect(screen.queryByText("output-styles:compact")).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("跳过组件（2）"));
    expect(await screen.findByText("output-styles:compact")).toBeInTheDocument();
    expect(screen.getByText("lsp:server-x")).toBeInTheDocument();

    expect(screen.getByText("文件清单（2）")).toBeInTheDocument();
    expect(screen.queryByText("plugin.json")).not.toBeInTheDocument();
    await userEvent.click(screen.getByText("文件清单（2）"));
    expect(await screen.findByText("plugin.json")).toBeInTheDocument();
    expect(screen.getByText("commands/review.md")).toBeInTheDocument();
  });

  it("导入成功提示如实已导入并启用，预披露说明自动启用", async () => {
    stubPreview({
      kind: "skill",
      display_name: "演示技能",
      entries: ["SKILL.md"],
      authorization: [],
      archive_path: "/data/cache/import-staging/dd/skill.zip",
    });
    renderModal();
    await userEvent.click(screen.getByRole("button", { name: /预\s*览/ }));
    expect(await screen.findByText("演示技能")).toBeInTheDocument();
    expect(screen.getByText(/导入后自动启用/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "确认导入" }));
    expect(await screen.findByText("已导入并启用")).toBeInTheDocument();
  });

  it("导入弹窗仅本地 zip/目录来源，主操作为预览，无网络来源入口", () => {
    stubPreview({ kind: "skill", display_name: "演示技能", entries: ["SKILL.md"], authorization: [] });
    renderModal();
    expect(screen.getByRole("radio", { name: "zip 文件" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "目录" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /预\s*览/ })).toBeInTheDocument();
    expect(screen.queryByText("从网络来源导入")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("导入来源类型")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Git 仓库地址")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("压缩包地址")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/marketplace\.json/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "预览网络来源" })).not.toBeInTheDocument();
  });

  it.each([
    ["skill", "导入技能", /SKILL\.md/],
    ["plugin", "导入插件", /方言/],
    ["connector", "导入连接器", /connector\.json/],
  ] as const)("kind 预选（%s）：标题与说明按类型展示", (kind, title, hint) => {
    stubPreview({ kind, display_name: "x", entries: [], authorization: [] });
    renderModal(kind);
    const dialog = screen.getByRole("dialog", { name: title });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText(hint)).toBeInTheDocument();
  });

  it("切换来源重置错误并按新来源预览", async () => {
    const importPreview = vi.fn()
      .mockRejectedValueOnce(new Error("zip 预览失败"))
      .mockResolvedValueOnce({
        status: 200,
        body: {
          kind: "skill",
          display_name: "目录技能",
          entries: ["SKILL.md"],
          authorization: [],
          archive_path: "/data/cache/import-staging/ee/dir",
        },
      });
    vi.stubGlobal("uwork", {
      capabilities: {
        importPreview,
        import: vi.fn(async () => ({ status: 200, body: {} })),
      },
    });
    renderModal();
    await userEvent.click(screen.getByRole("button", { name: /预\s*览/ }));
    expect(await screen.findByText(/zip 预览失败/)).toBeInTheDocument();
    expect(importPreview).toHaveBeenLastCalledWith("zip");

    const directoryLabel = screen.getByRole("radio", { name: "目录" }).closest("label");
    if (directoryLabel === null) throw new Error("导入来源分段缺少可见标签");
    await userEvent.click(directoryLabel);
    expect(screen.queryByText(/zip 预览失败/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /预\s*览/ }));
    expect(await screen.findByText("目录技能")).toBeInTheDocument();
    expect(importPreview).toHaveBeenLastCalledWith("directory");
  });
});

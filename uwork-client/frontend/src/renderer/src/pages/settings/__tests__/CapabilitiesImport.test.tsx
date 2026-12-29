// 我的能力·导入弹窗（F 泳道；§3.12.1）：预览逐项披露对齐内核 values 多值形状——
// 多值授权要素（如凭证键）全部披露在案，空 values 项只渲染标签（无冒号尾巴）。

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

function renderModal() {
  return render(
    <AntdApp>
      <ImportCapabilityModal open onClose={() => {}} onImported={() => {}} />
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
    await userEvent.click(screen.getByRole("button", { name: "选择 zip 文件" }));
    expect(await screen.findByText("演示连接器")).toBeInTheDocument();
    // 多值项：凭证键两键均在场
    expect(screen.getByText(/API_KEY/)).toBeInTheDocument();
    expect(screen.getByText(/BASE_URL/)).toBeInTheDocument();
    // 空 values 项只渲染标签，不渲染冒号尾巴
    const urlItem = screen.getByText("URL").closest("li");
    expect(urlItem?.textContent).toBe("URL");
  });

  it("导入预览披露方言识别与跳过组件分区（skipped/dialect）", async () => {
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
    await userEvent.click(screen.getByRole("button", { name: "选择 zip 文件" }));

    expect(await screen.findByText("方言识别")).toBeInTheDocument();
    expect(screen.getByText(/Claude Code/)).toBeInTheDocument();
    expect(screen.getByText("跳过组件（2）")).toBeInTheDocument();
    expect(screen.getByText("output-styles:compact")).toBeInTheDocument();
    expect(screen.getByText("lsp:server-x")).toBeInTheDocument();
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
    await userEvent.click(screen.getByRole("button", { name: "选择 zip 文件" }));
    expect(await screen.findByText("演示技能")).toBeInTheDocument();
    expect(screen.getByText(/导入后自动启用/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "确认导入" }));
    expect(await screen.findByText("已导入并启用")).toBeInTheDocument();
  });

  it("导入弹窗仅本地 zip/目录来源，无网络来源入口", () => {
    stubPreview({ kind: "skill", display_name: "演示技能", entries: ["SKILL.md"], authorization: [] });
    renderModal();
    expect(screen.queryByText("从网络来源导入")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("导入来源类型")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Git 仓库地址")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("压缩包地址")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/marketplace\.json/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "预览网络来源" })).not.toBeInTheDocument();
  });
});

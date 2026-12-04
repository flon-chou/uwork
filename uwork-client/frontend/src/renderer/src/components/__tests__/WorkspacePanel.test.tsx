// 附件整改 R5：单工作区面板——文件文档 tab 开/关/切换/状态保留、两来源树、
// 预览/编辑工具行与「与聊天主卡融合」样式契约。

import { readFileSync } from "node:fs";
import path from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspacePanel } from "../WorkspacePanel";
import { AttachmentPanelProvider, useAttachmentPanel } from "../attachmentPanelStore";
import type { AttachmentView } from "../../api";

const ATTACHMENTS: AttachmentView[] = [
  { attachment_id: "att-1", name: "纪要.docx", size: 2048, mime: "text/markdown", status: "ready" },
  { attachment_id: "att-2", name: "通知.pdf", size: 512, mime: "application/pdf", status: "ready" },
];

const SPACE_ROOT = [
  { name: "材料", rel_path: "材料", is_dir: true, size: 0, mime: "" },
  { name: "报告.txt", rel_path: "报告.txt", is_dir: false, size: 12, mime: "text/plain" },
];

function stubBridge(overrides: Record<string, unknown> = {}) {
  const bridge = {
    list: vi.fn().mockResolvedValue({ status: 200, body: { attachments: ATTACHMENTS } }),
    onChanged: vi.fn(() => () => {}),
    listSpaceFiles: vi.fn().mockResolvedValue({ status: 200, body: { path: "", entries: SPACE_ROOT } }),
    openSpaceFile: vi.fn().mockResolvedValue({
      status: 200,
      body: {
        attachment: {
          attachment_id: "att-space", name: "报告.txt", size: 12, mime: "text/plain", status: "ready",
        },
      },
    }),
    preview: vi.fn((id: string) => Promise.resolve({
      status: 200,
      body: {
        ok: true, preview_session_id: `s-${id}`,
        preview_url: `uwork-preview://attachment/${id}?session=s-${id}`,
      },
    })),
    closePreview: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
    openSystem: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
    showInFolder: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
    editContent: vi.fn().mockResolvedValue({ status: 200, body: { content: "# 标题", file_identity: "i1" } }),
    saveContent: vi.fn().mockResolvedValue({ status: 200, body: { ok: true, size: 8, file_identity: "i2" } }),
    ...overrides,
  };
  vi.stubGlobal("uwork", { attachments: bridge });
  return bridge;
}

function Probe() {
  const store = useAttachmentPanel();
  return (
    <div>
      <output data-testid="hidden">{String(store.dockHidden)}</output>
      <output data-testid="fullscreen">{String(store.fullscreen)}</output>
      <output data-testid="files">{store.workspace.openFiles.map((file) => file.key).join(",") || "none"}</output>
    </div>
  );
}

function Harness() {
  const { setSpaceId } = useAttachmentPanel();
  useEffect(() => { setSpaceId("space-1"); }, [setSpaceId]);
  return <WorkspacePanel />;
}

function renderPanel() {
  render(
    <AttachmentPanelProvider>
      <Harness />
      <Probe />
    </AttachmentPanelProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("WorkspacePanel", () => {
  it("空态：头行 tab 栏为空，正文让位两来源文件树", async () => {
    stubBridge();
    renderPanel();
    expect(screen.getByRole("tablist", { name: "已打开文件" })).toBeInTheDocument();
    expect(screen.getByText("选择文件以打开预览")).toBeInTheDocument();
    expect(await screen.findByText("本会话附件")).toBeInTheDocument();
    expect(screen.getByText("工作区文件")).toBeInTheDocument();
    expect(await screen.findByText("纪要.docx")).toBeInTheDocument();
    expect(await screen.findByText("报告.txt")).toBeInTheDocument();
  });

  it("点附件行开文件 tab：预览 iframe＋面包屑来源", async () => {
    const bridge = stubBridge();
    renderPanel();
    fireEvent.click(await screen.findByText("纪要.docx"));
    expect(await screen.findByRole("tab", { name: "纪要.docx" }))
      .toHaveAttribute("aria-selected", "true");
    const frame = await waitFor(() => {
      const node = document.querySelector<HTMLIFrameElement>("iframe.uw-attachment-panel-frame");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(frame.getAttribute("src")).toBe("uwork-preview://attachment/att-1?session=s-att-1");
    expect(screen.getByText("本会话附件")).toBeInTheDocument();
    expect(bridge.preview).toHaveBeenCalledWith("att-1");
  });

  it("空间文件行经桥登记后开 space tab，面包屑按相对路径展开", async () => {
    const bridge = stubBridge();
    renderPanel();
    fireEvent.click(await screen.findByText("报告.txt"));
    expect(await screen.findByRole("tab", { name: "报告.txt" })).toHaveAttribute("aria-selected", "true");
    expect(bridge.openSpaceFile).toHaveBeenCalledWith("space-1", "报告.txt");
    expect(screen.getByText("工作区文件")).toBeInTheDocument();
    expect(await waitFor(() => {
      const node = document.querySelector<HTMLIFrameElement>("iframe.uw-attachment-panel-frame");
      expect(node).not.toBeNull();
      return node!;
    })).toBeTruthy();
  });

  it("切换文件 tab 保留各 pane 状态（预览 iframe 常驻）", async () => {
    stubBridge();
    renderPanel();
    fireEvent.click(await screen.findByText("纪要.docx"));
    await waitFor(() => {
      expect(document.querySelectorAll("iframe.uw-attachment-panel-frame")).toHaveLength(1);
    });
    fireEvent.click(screen.getByRole("button", { name: "文件列表" }));
    fireEvent.click(await screen.findByText("通知.pdf"));
    await waitFor(() => {
      expect(document.querySelectorAll("iframe.uw-attachment-panel-frame")).toHaveLength(2);
    });
    expect(screen.getByRole("tab", { name: "通知.pdf" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "纪要.docx" }));
    expect(screen.getByRole("tab", { name: "纪要.docx" })).toHaveAttribute("aria-selected", "true");
    // 两个 pane 都常驻，非激活 pane 仅隐藏
    const panes = [...document.querySelectorAll<HTMLElement>(".uw-doc-pane")];
    expect(panes).toHaveLength(2);
    expect(panes.filter((pane) => pane.hidden)).toHaveLength(1);
    expect(document.querySelectorAll("iframe.uw-attachment-panel-frame")).toHaveLength(2);
  });

  it("关 tab：移除文档；关尽回空态文件树", async () => {
    stubBridge();
    renderPanel();
    fireEvent.click(await screen.findByText("纪要.docx"));
    await screen.findByRole("tab", { name: "纪要.docx" });
    fireEvent.click(screen.getByRole("button", { name: "关闭纪要.docx" }));
    expect(screen.queryByRole("tab", { name: "纪要.docx" })).toBeNull();
    expect(screen.getByText("选择文件以打开预览")).toBeInTheDocument();
    expect(await screen.findByText("本会话附件")).toBeInTheDocument();
  });

  it("工具行：系统打开下拉两项（系统默认应用/在访达中显示）", async () => {
    const bridge = stubBridge();
    renderPanel();
    fireEvent.click(await screen.findByText("纪要.docx"));
    await screen.findByRole("tab", { name: "纪要.docx" });
    fireEvent.click(screen.getByRole("button", { name: "系统打开" }));
    expect(await screen.findByText("系统默认应用")).toBeInTheDocument();
    expect(screen.getByText("在访达中显示")).toBeInTheDocument();
    fireEvent.click(screen.getByText("在访达中显示"));
    expect(bridge.showInFolder).toHaveBeenCalledWith("att-1");
  });

  it("头行1：全屏切换与收起工作区", async () => {
    stubBridge();
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "全屏" }));
    expect(screen.getByTestId("fullscreen").textContent).toBe("true");
    expect(screen.getByRole("button", { name: "退出全屏" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "退出全屏" }));
    expect(screen.getByTestId("fullscreen").textContent).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "收起工作面" }));
    expect(screen.getByTestId("hidden").textContent).toBe("true");
  });
});

describe("停靠区与聊天主卡融合（样式契约）", () => {
  const css = readFileSync(path.resolve(__dirname, "../../pages/chat.css"), "utf8");

  it("展开态主卡让出右缘，停靠区贴边并以 1px 分割线分界（全屏恢复独立圆角卡）", () => {
    expect(css).toMatch(
      /\.uw-app-dock\[data-dock="open"\]:not\(\.is-fullscreen\) \.uw-main \{[^}]*margin-right: 0[^}]*border-right: none[^}]*border-top-right-radius: 0[^}]*border-bottom-right-radius: 0/s,
    );
    const block = css.match(/\.uw-dock-surface \{[^}]*\}/s)?.[0] ?? "";
    expect(block).toContain("margin: var(--uw-space-1);");
    expect(block).toContain("margin-left: 0;");
    expect(block).toContain("border-left: 1px solid var(--uw-border-divider)");
    expect(block).toContain("border-radius: 0 var(--uw-radius-xl) var(--uw-radius-xl) 0");
    expect(block).toContain("background: var(--uw-ambient-field) var(--uw-bg-container) fixed");
    const full = css.match(/\.uw-dock-surface\.is-fullscreen \{[^}]*\}/s)?.[0] ?? "";
    expect(full).toContain("border-radius: var(--uw-radius-xl)");
    expect(full).toContain("box-shadow: var(--uw-shadow-md)");
  });

  it("最小宽与监控形态契约：聊天卡 520／内容列 480／停靠上限留足保底；监控贴边融合＋停靠展开浮窗", () => {
    expect(css).toMatch(/\.uw-chat-col \{[^}]*min-width: 480px/s);
    expect(css).toMatch(/\.uw-dock-surface \{[^}]*max-width: min\(70vw, calc\(100vw - 232px - 520px - 16px\)\)/s);
    const monitor = css.match(/\.uw-monitor \{[^}]*\}/s)?.[0] ?? "";
    expect(monitor).toContain("width: 300px");
    expect(monitor).toContain("align-self: stretch");
    expect(monitor).not.toContain("border-radius");
    expect(monitor).not.toContain("box-shadow");
    // 停靠区展开：浮窗变体（absolute、不收窄对话列、高度上限一半）
    const float = css.match(/\.uw-app-dock\[data-dock="open"\] \.uw-monitor \{[^}]*\}/s)?.[0] ?? "";
    expect(float).toContain("position: absolute");
    expect(float).toContain("max-height: 50%");
    // 同卡融合时两侧同无投影
    expect(css).toMatch(
      /\.uw-app-dock\[data-dock="open"\]:not\(\.is-fullscreen\) \.uw-main \{[^}]*box-shadow: none/s,
    );
    // 任务监控开关不自带 auto 外边距（与停靠开关成组靠右）
    expect(css).not.toMatch(/\.uw-monitor-toggle \{[^}]*margin-left: auto/s);
    expect(css).toMatch(/\.uw-monitor-toggle\.is-active[^{]*\{[^}]*background: var\(--uw-selected-bg\)/s);
    expect(css).toMatch(/\.uw-app-dock\.is-fullscreen \.uw-app-dock-main \{[^}]*flex: none/s);
    expect(css).toMatch(/\.uw-app-dock\.is-fullscreen \.uw-main \{[^}]*display: none/s);
    const shell = readFileSync(path.resolve(__dirname, "../shell.css"), "utf8");
    expect(shell).toMatch(/\.uw-main \{[^}]*min-width: 520px/s);
  });
});
// 附件整改 R5＋2026-12-05 Qoder 同款裁定：顶层 tab（home/文件/浏览器）开/关/切换/状态保留、
// 两来源树、预览/编辑工具行与「与聊天主卡融合」样式契约。

import { readFileSync } from "node:fs";
import path from "node:path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
    download: vi.fn().mockResolvedValue({ saved: true, path: "/tmp/a", canceled: false }),
    showInFolder: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
    copyPath: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
    openInTerminal: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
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
      <output data-testid="content">{store.activeKey ?? "none"}</output>
      <output data-testid="hidden">{String(store.dockHidden)}</output>
      <output data-testid="fullscreen">{String(store.fullscreen)}</output>
      <output data-testid="files">{store.workspace.openFiles.map((file) => file.key).join(",") || "none"}</output>
      <button type="button" onClick={() => store.openKbDocTab({
        kbId: "kb-1", documentId: "doc-1", filename: "通知.md",
      })}>
        打开知识库来源
      </button>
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
  it("默认 home tab：两来源文件树；home 可关，关尽缺省页两入口可重开", async () => {
    stubBridge();
    renderPanel();
    expect(screen.getByRole("tablist", { name: "已打开标签" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "工作区文件" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("选择一个文件")).toBeInTheDocument();
    expect(await screen.findByText("本会话附件")).toBeInTheDocument();
    expect(await screen.findByText("纪要.docx")).toBeInTheDocument();
    expect(await screen.findByText("报告.txt")).toBeInTheDocument();
    // home tab 悬停可关：关尽顶层 tab 缺省页保留两快捷入口
    fireEvent.click(screen.getByRole("button", { name: "关闭工作区文件" }));
    expect(screen.getByTestId("content").textContent).toBe("none");
    expect(screen.getByRole("button", { name: "打开内置浏览器" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开工作区文件" }));
    expect(screen.getByTestId("content").textContent).toBe("home");
  });

  it("点附件行开文件 tab：统一预览组件＋面包屑来源", async () => {
    const bridge = stubBridge();
    renderPanel();
    fireEvent.click(await screen.findByText("纪要.docx"));
    expect(await screen.findByRole("tab", { name: "纪要.docx" }))
      .toHaveAttribute("aria-selected", "true");
    await waitFor(() => {
      expect(document.querySelector(".uw-preview")).not.toBeNull();
    });
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.getByText("本会话附件")).toBeInTheDocument();
    expect(bridge.preview).toHaveBeenCalledWith("att-1");
  });

  it("知识库来源按文档标识开 tab 并展开停靠区，重复打开激活既有 tab", () => {
    const attachments = stubBridge();
    vi.stubGlobal("uwork", {
      attachments,
      kb: { previewDoc: vi.fn(async () => ({ url: "uwork-preview://kb/kb-1/doc-1?session=s1" })) },
    });
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "打开知识库来源" }));
    expect(screen.getByTestId("content").textContent).toBe("kb:kb-1:doc-1");
    expect(screen.getByTestId("hidden").textContent).toBe("false");
    expect(screen.getByTestId("files").textContent).toContain("kb:kb-1:doc-1");
    expect(screen.getByRole("tab", { name: "通知.md" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("button", { name: "打开知识库来源" }));
    expect(screen.getByTestId("files").textContent?.split(",")).toEqual(["kb:kb-1:doc-1"]);
  });

  it("本会话附件不重复展示工作区已列出的同名同大小文件（历史遗留 upload 登记兜底）", async () => {
    stubBridge({
      list: vi.fn().mockResolvedValue({
        status: 200,
        body: {
          attachments: [
            { attachment_id: "att-space", name: "报告.txt", size: 12, mime: "text/plain", status: "ready" },
            { attachment_id: "att-1", name: "纪要.docx", size: 2048, mime: "text/markdown", status: "ready" },
          ],
        },
      }),
    });
    renderPanel();
    const sessionSection = await screen.findByRole("region", { name: "本会话附件" });
    await waitFor(() => expect(within(sessionSection).getByText("纪要.docx")).toBeInTheDocument());
    expect(within(sessionSection).queryByText("报告.txt")).toBeNull();
    const workspaceSection = screen.getByRole("region", { name: "工作区文件" });
    expect(within(workspaceSection).getByText("报告.txt")).toBeInTheDocument();
  });

  it("空间文件行经桥登记后开 space tab，面包屑按相对路径展开", async () => {
    const bridge = stubBridge();
    renderPanel();
    fireEvent.click(await screen.findByText("报告.txt"));
    expect(await screen.findByRole("tab", { name: "报告.txt" })).toHaveAttribute("aria-selected", "true");
    expect(bridge.openSpaceFile).toHaveBeenCalledWith("space-1", "报告.txt");
    expect(screen.getAllByText("工作区文件").length).toBeGreaterThan(0);
    await waitFor(() => {
      expect(document.querySelector(".uw-preview")).not.toBeNull();
    });
  });

  it("切换文件 tab 保留各 pane 状态（统一预览常驻）", async () => {
    stubBridge();
    renderPanel();
    fireEvent.click(await screen.findByText("纪要.docx"));
    await waitFor(() => {
      expect(document.querySelectorAll(".uw-preview")).toHaveLength(1);
    });
    fireEvent.click(screen.getByRole("button", { name: "显示文件树" }));
    fireEvent.click(await screen.findByText("通知.pdf"));
    await waitFor(() => {
      expect(document.querySelectorAll(".uw-preview")).toHaveLength(2);
    });
    expect(screen.getByRole("tab", { name: "通知.pdf" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "纪要.docx" }));
    expect(screen.getByRole("tab", { name: "纪要.docx" })).toHaveAttribute("aria-selected", "true");
    // 两个 pane 都常驻，非激活 pane 仅隐藏
    const panes = [...document.querySelectorAll<HTMLElement>(".uw-doc-pane")];
    expect(panes).toHaveLength(2);
    expect(panes.filter((pane) => pane.hidden)).toHaveLength(1);
    expect(document.querySelectorAll(".uw-preview")).toHaveLength(2);
  });

  it("关 tab：移除文档；关最后一个文件回 home tab", async () => {
    stubBridge();
    renderPanel();
    fireEvent.click(await screen.findByText("纪要.docx"));
    await screen.findByRole("tab", { name: "纪要.docx" });
    fireEvent.click(screen.getByRole("button", { name: "关闭纪要.docx" }));
    expect(screen.queryByRole("tab", { name: "纪要.docx" })).toBeNull();
    expect(screen.getByTestId("content").textContent).toBe("home");
    expect(screen.getByRole("tab", { name: "工作区文件" })).toHaveAttribute("aria-selected", "true");
  });

  it("「+」开内置浏览器：顶层 tab＋内部网页 tab；关最后网页保留顶层 tab", async () => {
    stubBridge();
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "新建标签" }));
    fireEvent.click(await screen.findByText("打开内置浏览器"));
    expect(screen.getByRole("tab", { name: "内置浏览器" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "新标签页" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭新标签页" }));
    expect(screen.getByRole("tab", { name: "内置浏览器" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("输入网址开始浏览")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭内置浏览器" }));
    expect(screen.getByTestId("content").textContent).toBe("home");
  });

  it("工具行：工作区文件不显示知识库工具组；打开方式下拉含系统默认应用/在访达中显示/在终端中打开目录", async () => {
    const bridge = stubBridge();
    renderPanel();
    fireEvent.click(await screen.findByText("纪要.docx"));
    await screen.findByRole("tab", { name: "纪要.docx" });
    await waitFor(() => expect(document.querySelector(".uw-preview")).not.toBeNull());
    expect(document.querySelector(".uw-preview-toolbar")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "打开方式" }));
    fireEvent.click(await screen.findByText("系统默认应用"));
    await waitFor(() => expect(bridge.openSystem).toHaveBeenCalledWith("att-1"));
    fireEvent.click(screen.getByRole("button", { name: "打开方式" }));
    fireEvent.click(await screen.findByText("在访达中显示"));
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

  it("展开态整体一张卡：外轮廓承载边框/圆角/投影，内部仅 1px 分割线（全屏恢复 overlay 独立卡）", () => {
    expect(css).toMatch(
      /\.uw-app-dock\[data-dock="open"\]:not\(\.is-fullscreen\) \{[^}]*border: 1px solid var\(--uw-border-subtle\)[^}]*border-radius: var\(--uw-radius-xl\)[^}]*box-shadow: none/s,
    );
    expect(css).toMatch(
      /\.uw-app-dock\[data-dock="open"\]:not\(\.is-fullscreen\) \.uw-main \{[^}]*margin: 0[^}]*border: none[^}]*border-radius: 0[^}]*box-shadow: none/s,
    );
    expect(css).toMatch(
      /\.uw-app-dock\[data-dock="open"\]:not\(\.is-fullscreen\) \.uw-dock-surface \{[^}]*margin: 0[^}]*border: none[^}]*border-left: 1px solid var\(--uw-border-divider\)[^}]*box-shadow: none/s,
    );
    const block = css.match(/^\.uw-dock-surface \{[^}]*\}/ms)?.[0] ?? "";
    expect(block).toContain("margin: var(--uw-space-1);");
    expect(block).toContain("margin-left: 0;");
    expect(block).toContain("border-left: 1px solid var(--uw-border-divider)");
    expect(block).toContain("border-radius: 0 var(--uw-radius-xl) var(--uw-radius-xl) 0");
    // 停靠区与聊天卡同一平铺底色（禁氛围渐变）
    expect(block).toContain("background: var(--uw-bg-container)");
    const full = css.match(/\.uw-dock-surface\.is-fullscreen \{[^}]*\}/s)?.[0] ?? "";
    expect(full).toContain("border-radius: var(--uw-radius-xl)");
    // 内容区多层结构统一无阴影（2026-12-05 裁定）
    expect(full).toContain("box-shadow: none");
  });

  it("最小宽与监控形态契约：聊天卡 520／内容列 480／停靠上限留足保底；监控收起右栏／展开浮卡两态", () => {
    expect(css).toMatch(/\.uw-chat-col \{[^}]*min-width: min\(480px, 100%\)/s);
    expect(css).toMatch(/\.uw-dock-surface \{[^}]*max-width: min\(70vw, calc\(100vw - 232px - 520px - 16px\)\)/s);
    // 收起态＝右栏（不浮）：窄栏 260、满高、与输入卡留 16 间距、无浮卡描边/实底
    const monitor = css.match(/\.uw-monitor \{[^}]*\}/s)?.[0] ?? "";
    expect(monitor).toContain("width: 260px");
    expect(monitor).toContain("align-self: stretch");
    expect(monitor).toContain("margin-left: var(--uw-space-4)");
    expect(monitor).not.toContain("position: absolute");
    expect(monitor).not.toContain("border-radius");
    expect(monitor).not.toContain("background:");
    // 展开态＝右上浮卡：absolute 不占布局列、靠右留距、窄卡、高上限一半；
    // 底色与聊天卡/停靠区同一平铺 Token，浮空感只靠投影
    const float = css.match(/\.uw-app-dock\[data-dock="open"\] \.uw-monitor \{[^}]*\}/s)?.[0] ?? "";
    expect(float).toContain("position: absolute");
    expect(float).toContain("right: 16px");
    expect(float).toContain("width: min(260px, calc(100% - 32px))");
    expect(float).toContain("max-height: 50%");
    expect(float).toContain("border-radius: var(--uw-radius-xl)");
    expect(float).toContain("background: var(--uw-bg-container)");
    expect(float).toContain("box-shadow: var(--uw-shadow-md)");
    // 同卡融合时两侧同无投影
    expect(css).toMatch(
      /\.uw-app-dock\[data-dock="open"\]:not\(\.is-fullscreen\) \.uw-main \{[^}]*box-shadow: none/s,
    );
    // 会话顶栏右侧成组：任务监控开关推右，停靠开关紧随其后（两者间无 auto 空隙）
    expect(css).toMatch(/\.uw-chat-head \.uw-monitor-toggle \{[^}]*margin-left: auto/s);
    expect(css).toMatch(/\.uw-chat-head \.uw-chat-dock-toggle \{[^}]*margin-left: 0/s);
    expect(css).toMatch(/\.uw-monitor-toggle\.is-active[^{]*\{[^}]*background: var\(--uw-selected-bg\)/s);
    // 全屏＝遮罩 overlay：聊天不卸载，遮罩只盖内容区（侧栏保留），overlay 卡侧栏右留 48px 条带
    expect(css).toMatch(
      /\.uw-app-dock\.is-fullscreen \.uw-app-dock-main::before \{[^}]*position: absolute[^}]*background: color-mix\(in srgb, var\(--uw-bg-layout\) 60%, transparent\)/s,
    );
    expect(css).toMatch(
      /\.uw-dock-surface\.is-fullscreen \{[^}]*position: absolute[^}]*left: calc\(48px \+ var\(--uw-space-1\)\)/s,
    );
    expect(css).not.toMatch(/\.uw-app-dock\.is-fullscreen \.uw-main \{[^}]*display: none/s);
    // overlay 叠聊天顶栏 drag 区：显式 no-drag 保按钮点击；tab 栏下缘分隔线且行高 42 与聊天顶栏对齐
    expect(css).toMatch(/\.uw-dock-surface \{[^}]*-webkit-app-region: no-drag/s);
    expect(css).toMatch(/\.uw-doc-tabbar \{[^}]*min-height: 42px[^}]*border-bottom: 1px solid var\(--uw-border-divider\)/s);
    // 字号档与对话区共享重映射（dock 同内容区统一 token）
    expect(css).toMatch(/html\[data-uw-font-size="small"\] \.uw-app-dock/s);
    expect(css).toMatch(/html\[data-uw-font-size="large"\] \.uw-app-dock/s);
    // 展开态收起钮选中面染
    expect(css).toMatch(/\.uw-doc-tab-actions \.ant-btn\.is-active \{[^}]*background: var\(--uw-selected-bg\)/s);
    // 文件树挂在头行下方：内容右侧留 260，头行保持全宽不被树挤压
    expect(css).toMatch(/\.uw-doc-body\.is-tree-visible \.uw-attachment-panel-body \{[^}]*padding-right: 260px/s);
    expect(css).toMatch(/\.uw-doc-body\.is-tree-visible \.uw-attachment-tree \{[^}]*position: absolute[^}]*top: 37px/s);
    // 多标签不挤压：定宽上限＋标题省略，溢出横向滚动并隐藏滚动条
    expect(css).toMatch(/\.uw-doc-tab \{[^}]*flex: 0 0 auto[^}]*max-width: 200px/s);
    expect(css).toMatch(/\.uw-doc-tab-list \{[^}]*overflow-x: auto[^}]*scrollbar-width: none/s);
    const shell = readFileSync(path.resolve(__dirname, "../shell.css"), "utf8");
    expect(shell).toMatch(/\.uw-main \{[^}]*min-width: 520px/s);
  });
});
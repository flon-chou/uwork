// 附件整改 R5：消息区纯卡点击开右侧文档面板（无问询动作）；工作区面板经 preview
// 桥取统一预览组件，关闭 tab 撤销预览会话；动作只传 attachment_id，不传路径。

import { useEffect, useRef } from "react";
import { App as AntdApp } from "antd";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComposerAttachments, MessageAttachmentList } from "../AttachmentList";
import { WorkspacePanel } from "../../../components/WorkspacePanel";
import {
  AttachmentPanelProvider, useAttachmentPanel,
} from "../../../components/attachmentPanelStore";
import type { AttachmentView } from "../../../api";

interface MockMonacoAction {
  id: string;
  label: string;
  keybindings?: number[];
  run: () => void;
}

function MonacoMock({
  value, onChange, onMount,
}: {
  value?: string;
  onChange?: (next?: string) => void;
  onMount?: (editor: unknown, monaco: unknown) => void;
}) {
  const actionRef = useRef<MockMonacoAction | null>(null);
  useEffect(() => {
    onMount?.(
      {
        addAction: (action: MockMonacoAction) => {
          actionRef.current = action;
          return { dispose: () => { if (actionRef.current === action) actionRef.current = null; } };
        },
      },
      {
        KeyMod: { CtrlCmd: 2048, Alt: 512, Shift: 1024 },
        KeyCode: { KeyS: 49 },
      },
    );
  }, [onMount]);
  return (
    <div>
      <textarea data-testid="monaco" value={value ?? ""}
        onChange={(event) => onChange?.(event.target.value)} />
      <button type="button" data-testid="monaco-save" onClick={() => actionRef.current?.run()}>
        执行编辑器动作
      </button>
    </div>
  );
}

vi.mock("@monaco-editor/react", () => ({ default: MonacoMock }));

const view = (overrides: Partial<AttachmentView> = {}): AttachmentView => ({
  attachment_id: "att-1", name: "纪要.docx", size: 2048, mime: "docx", status: "ready",
  ...overrides,
});
/** FileCard 文件名按扩展名拆 span、点击面在内层 file 节点；按整名定位（点击＝开面板）。 */
function fileCardOf(container: HTMLElement, name: string): HTMLElement {
  const node = [...container.querySelectorAll<HTMLElement>(".ant-file-card-file")]
    .find((el) => el.textContent?.includes(name));
  expect(node).toBeDefined();
  return node!;
}

const actionsOf = () => ({
  onOpenPanel: vi.fn(),
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ComposerAttachments", () => {
  it("官方 FileCard.List 渲染卡清单；卡内右上角移除 icon 触发 onRemove（五轮反馈 header 化）", () => {
    const onRemove = vi.fn();
    const { container } = render(
      <ComposerAttachments attachments={[view(), view({
        attachment_id: "att-2", name: "通知.pdf", mime: "pdf", status: "stale",
      })]} onRemove={onRemove} />,
    );
    expect(fileCardOf(container, "纪要.docx")).toBeInTheDocument();
    expect(fileCardOf(container, "通知.pdf")).toBeInTheDocument();
    expect(screen.getByText("附件已失效，请移除后重选")).toBeInTheDocument();
    const removeIcons = container.querySelectorAll('[class*="file-card-list-remove"]');
    expect(removeIcons).toHaveLength(2);
    fireEvent.click(removeIcons[0]);
    expect(onRemove).toHaveBeenCalledWith("att-1");
  });

  it("无外置「移除」文字按钮行（.uw-attachment-composer-actions 废除，五轮反馈）", () => {
    const { container } = render(
      <ComposerAttachments attachments={[view()]} onRemove={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: /移除/ })).toBeNull();
    expect(container.querySelector(".uw-attachment-composer-actions")).toBeNull();
  });

  it("容器带 data-chat-dropzone（drop/paste 只标在聊天输入区）", () => {
    const { container } = render(
      <ComposerAttachments attachments={[view()]} onRemove={vi.fn()} />,
    );
    expect(container.querySelector("[data-chat-dropzone]")).not.toBeNull();
  });
});

describe("MessageAttachmentList", () => {
  it("ready 卡点击开面板且无允许添加按钮", () => {
    const actions = actionsOf();
    const { container } = render(
      <MessageAttachmentList attachments={[view()]} actions={actions} />,
    );
    expect(screen.queryByRole("button", { name: /允许添加/ })).toBeNull();
    fireEvent.click(fileCardOf(container, "纪要.docx"));
    expect(actions.onOpenPanel).toHaveBeenCalledWith("att-1");
  });

  it("attached/checking 态同样纯卡点击开面板", () => {
    const actions = actionsOf();
    const { container, rerender } = render(
      <MessageAttachmentList attachments={[view({ status: "attached" })]} actions={actions} />,
    );
    fireEvent.click(fileCardOf(container, "纪要.docx"));
    expect(actions.onOpenPanel).toHaveBeenCalledTimes(1);

    rerender(<MessageAttachmentList attachments={[view({ status: "checking" })]} actions={actions} />);
    fireEvent.click(fileCardOf(container, "纪要.docx"));
    expect(actions.onOpenPanel).toHaveBeenCalledTimes(2);
  });

  it("stale/denied 恒纯卡：只有弱警示文案，无移除/重选动作，卡点击不开面板", () => {
    const actions = actionsOf();
    const { container, rerender } = render(
      <MessageAttachmentList attachments={[view({ status: "stale" })]} actions={actions} />,
    );
    expect(screen.getByText("附件已失效")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /移除|重选/ })).toBeNull();
    fireEvent.click(fileCardOf(container, "纪要.docx"));
    expect(actions.onOpenPanel).not.toHaveBeenCalled();

    rerender(<MessageAttachmentList attachments={[view({ status: "denied" })]} actions={actions} />);
    expect(screen.getByText("附件被策略拒绝")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /移除|重选/ })).toBeNull();
    fireEvent.click(fileCardOf(container, "纪要.docx"));
    expect(actions.onOpenPanel).not.toHaveBeenCalled();
  });

  it("ready 态不渲染路径", () => {
    render(<MessageAttachmentList attachments={[view()]} actions={actionsOf()} />);
    expect(document.body.textContent).not.toContain("/Users/");
  });
});

describe("WorkspacePanel 文档面板", () => {
  /** 挂具：模拟聊天页经 store 打开附件文档 tab，再渲染工作区面板。 */
  function PanelHarness({ initial, source }: {
    initial: AttachmentView;
    source?: "attachment" | "workspace";
  }) {
    const { openAttachmentTab } = useAttachmentPanel();
    useEffect(() => { openAttachmentTab(initial, source); }, [initial.attachment_id, source]);
    return <WorkspacePanel />;
  }

  function renderPanel(initial: AttachmentView, source?: "attachment" | "workspace") {
    return render(
      <AntdApp>
        <AttachmentPanelProvider>
          <PanelHarness initial={initial} source={source} />
        </AttachmentPanelProvider>
      </AntdApp>,
    );
  }

  function stubBridge(overrides: Record<string, unknown> = {}) {
    const bridge = {
      preview: vi.fn((id: string) => Promise.resolve({
        status: 200,
        body: {
          ok: true, preview_kind: "markdown", preview_session_id: `s-${id}`,
          preview_url: `uwork-preview://attachment/${id}?session=s-${id}`,
        },
      })),
      closePreview: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
      openSystem: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
      download: vi.fn().mockResolvedValue({ saved: true, path: "/tmp/att-1", canceled: false }),
      showInFolder: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
      copyPath: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
      openInTerminal: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
      editContent: vi.fn().mockResolvedValue({ status: 200, body: { content: "# 标题", file_identity: "i1" } }),
      saveContent: vi.fn().mockResolvedValue({ status: 200, body: { ok: true, size: 8, file_identity: "i2" } }),
      list: vi.fn().mockResolvedValue({ status: 200, body: { attachments: [] } }),
      onChanged: vi.fn(() => () => {}),
      ...overrides,
    };
    vi.stubGlobal("uwork", { attachments: bridge });
    return bridge;
  }

  it("打开经 preview 桥取统一预览组件；面板卸载（关尽 tab）撤销预览会话", async () => {
    const bridge = stubBridge();
    const { unmount } = renderPanel(view());
    await waitFor(() => {
      expect(document.querySelector(".uw-preview")).not.toBeNull();
    });
    expect(document.querySelector("iframe")).toBeNull();
    expect(bridge.preview).toHaveBeenCalledWith("att-1");
    unmount();
    expect(bridge.closePreview).toHaveBeenCalledWith("s-att-1");
  });

  it("工作区文件：不显示知识库工具组；打开方式下拉含系统默认应用、在访达中显示、在终端中打开目录", async () => {
    const bridge = stubBridge();
    renderPanel(view());
    await waitFor(() => expect(document.querySelector(".uw-preview")).not.toBeNull());
    expect(document.querySelector(".uw-preview-toolbar")).toBeNull();
    expect(screen.queryByRole("button", { name: "复制" })).toBeNull();
    expect(screen.queryByRole("button", { name: "文本视图" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "打开方式" }));
    expect(await screen.findByText("系统默认应用")).toBeInTheDocument();
    fireEvent.click(screen.getByText("系统默认应用"));
    expect(bridge.openSystem).toHaveBeenCalledWith("att-1");
    fireEvent.click(screen.getByRole("button", { name: "打开方式" }));
    fireEvent.click(await screen.findByText("在访达中显示"));
    expect(bridge.showInFolder).toHaveBeenCalledWith("att-1");
    fireEvent.click(screen.getByRole("button", { name: "打开方式" }));
    fireEvent.click(await screen.findByText("在终端中打开目录"));
    expect(bridge.openInTerminal).toHaveBeenCalledWith("att-1");
  });

  it("工作区文件更多菜单简化为复制路径/复制文件内容，不堆叠文件管理动作", async () => {
    const bridge = stubBridge();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderPanel(view({ name: "纪要.md", mime: "text/markdown" }));
    await waitFor(() => expect(document.querySelector(".uw-preview")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    expect(await screen.findByText("复制路径")).toBeInTheDocument();
    expect(screen.getByText("复制文件内容")).toBeInTheDocument();
    expect(screen.queryByText("下载")).toBeNull();
    expect(screen.queryByText("用系统应用打开")).toBeNull();
    expect(screen.queryByText("刷新预览")).toBeNull();
    expect(screen.queryByText("在访达中显示")).toBeNull();
    fireEvent.click(await screen.findByText("复制路径"));
    await waitFor(() => expect(bridge.copyPath).toHaveBeenCalledWith("att-1"));
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    fireEvent.click(await screen.findByText("复制文件内容"));
    await waitFor(() => expect(bridge.editContent).toHaveBeenCalledWith("att-1"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("# 标题"));
  });

  it("任务监控产物/文件来源打开的文件面包屑标记为「工作区文件」而非本会话附件", async () => {
    stubBridge();
    renderPanel(view({ name: "2026-12-28-日记.md", mime: "text/markdown" }), "workspace");
    await waitFor(() => expect(document.querySelector(".uw-preview")).not.toBeNull());
    expect(document.querySelector(".uw-attachment-panel-crumb")?.textContent).toBe("工作区文件");
    expect(screen.queryByText("本会话附件")).toBeNull();
  });

  it("工具行：面包屑（本会话附件 › 文件名）＋工具组；面板名与全屏/关闭归头行1", async () => {
    stubBridge();
    renderPanel(view({ name: "纪要.md", mime: "text/markdown" }));
    expect(screen.getByRole("tab", { name: "纪要.md" })).toBeInTheDocument();
    expect(screen.getByText("本会话附件")).toBeInTheDocument();
    expect(document.querySelector(".uw-attachment-panel-crumb.is-current")?.textContent).toBe("纪要.md");
    expect(document.querySelector(".uw-attachment-panel-head-row.is-tools")).not.toBeNull();
    expect(document.querySelector(".uw-attachment-panel-head-row.is-title")).toBeNull();
    expect(screen.queryByRole("button", { name: "关闭预览" })).toBeNull();
  });

  it("工作区文本文件用视图分段切换源码/预览；源码可编辑并写回身份基线", async () => {
    const bridge = stubBridge();
    renderPanel(view({ name: "纪要.md", mime: "text/markdown" }));
    await waitFor(() => {
      expect(document.querySelector(".uw-preview")).not.toBeNull();
    });
    expect(document.querySelector(".uw-preview-workspace-doc")).not.toBeNull();
    expect(document.querySelector(".uw-preview-toolbar")).toBeNull();
    expect(screen.getByRole("group", { name: "视图切换" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "预览" })).toHaveAttribute("aria-pressed", "true");
    const sourceButton = screen.getByRole("button", { name: "源码" });
    fireEvent.click(sourceButton);
    await waitFor(() => expect(bridge.editContent).toHaveBeenCalledWith("att-1"));
    const editor = await screen.findByTestId("monaco");
    expect(editor).toHaveValue("# 标题");
    expect(screen.getByRole("button", { name: "源码" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    fireEvent.click(await screen.findByText("启用自动换行"));
    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    expect(await screen.findByText("关闭自动换行")).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("button", { name: /保\s*存/ })).toBeNull();
    fireEvent.change(editor, { target: { value: "# 新标题" } });
    fireEvent.click(await screen.findByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(bridge.saveContent).toHaveBeenCalledWith("att-1", "# 新标题", "i1"));
    fireEvent.click(screen.getByRole("button", { name: "预览" }));
    await waitFor(() => {
      expect(document.querySelector(".uw-preview")).not.toBeNull();
    });
  });

  it("工作区代码文件默认以 Monaco 源码编辑器呈现，不显示视图分段与知识库工具组", async () => {
    const bridge = stubBridge();
    renderPanel(view({ name: "main.py", mime: "text/x-python" }));
    const editor = await screen.findByTestId("monaco");
    expect(editor).toHaveValue("# 标题");
    expect(bridge.editContent).toHaveBeenCalledWith("att-1");
    expect(screen.queryByRole("group", { name: "视图切换" })).toBeNull();
    expect(document.querySelector(".uw-preview-toolbar")).toBeNull();
    expect(document.querySelector(".uw-preview")).toBeNull();
  });

  it("源码态保存经 Monaco 公开 addAction 执行（旧窗口监听已删）", async () => {
    const bridge = stubBridge();
    renderPanel(view({ name: "纪要.md", mime: "text/markdown" }));
    fireEvent.click(await screen.findByRole("button", { name: "源码" }));
    const editor = await screen.findByTestId("monaco");
    fireEvent.change(editor, { target: { value: "改动" } });
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    expect(bridge.saveContent).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId("monaco-save"));
    await waitFor(() => expect(bridge.saveContent).toHaveBeenCalledWith("att-1", "改动", "i1"));
  });

  it("保存冲突：不覆盖、保留编辑内容并可重新加载", async () => {
    const bridge = stubBridge();
    bridge.saveContent.mockResolvedValue({ status: 409, body: { code: "ATTACHMENT_EDIT_CONFLICT" } });
    renderPanel(view({ name: "纪要.md", mime: "text/markdown" }));
    fireEvent.click(await screen.findByRole("button", { name: "源码" }));
    const editor = await screen.findByTestId("monaco");
    fireEvent.change(editor, { target: { value: "改动" } });
    fireEvent.click(await screen.findByRole("button", { name: /保\s*存/ }));
    expect(await screen.findByText(/外部改动/)).toBeInTheDocument();
    expect(editor).toHaveValue("改动");
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(bridge.editContent).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId("monaco")).toHaveValue("# 标题"));
  });

  it("文件列表内栏：两来源渲染、筛选与点击开对应文档 tab", async () => {
    const bridge = stubBridge({
      list: vi.fn().mockResolvedValue({
        status: 200,
        body: {
          attachments: [
            view({ name: "纪要.md", mime: "text/markdown" }),
            view({ attachment_id: "att-2", name: "通知.pdf", mime: "application/pdf" }),
            view({ attachment_id: "att-3", name: "旧稿.md", mime: "text/markdown", status: "removed" }),
          ],
        },
      }),
    });
    renderPanel(view({ name: "纪要.md", mime: "text/markdown" }));
    await waitFor(() => {
      expect(document.querySelector(".uw-preview")).not.toBeNull();
    });
    fireEvent.click(screen.getByRole("button", { name: "显示文件树" }));
    await waitFor(() => expect(bridge.list).toHaveBeenCalled());
    const tree = await screen.findByRole("complementary", { name: "文件列表" });
    expect(within(tree).getByText("通知.pdf")).toBeInTheDocument();
    expect(within(tree).queryByText("旧稿.md")).toBeNull(); // removed 过滤
    fireEvent.change(screen.getByPlaceholderText("筛选文件…"), { target: { value: "通知" } });
    expect(within(tree).queryByText("纪要.md")).toBeNull();
    fireEvent.click(within(tree).getByText("通知.pdf"));
    await waitFor(() => expect(bridge.preview).toHaveBeenCalledWith("att-2"));
    expect(screen.getByRole("tab", { name: "通知.pdf" })).toHaveAttribute("aria-selected", "true");
  });

  it("切换文件 tab：新文档激活，旧 pane 常驻不撤销会话", async () => {
    const bridge = stubBridge({
      list: vi.fn().mockResolvedValue({
        status: 200,
        body: {
          attachments: [
            view(),
            view({ attachment_id: "att-2", name: "通知.pdf", mime: "application/pdf" }),
          ],
        },
      }),
    });
    renderPanel(view());
    await waitFor(() => {
      expect(document.querySelector(".uw-preview")).not.toBeNull();
    });
    fireEvent.click(screen.getByRole("button", { name: "显示文件树" }));
    fireEvent.click(await screen.findByText("通知.pdf"));
    await waitFor(() => {
      expect(document.querySelector(".uw-preview")).not.toBeNull();
    });
    expect(bridge.preview).toHaveBeenCalledWith("att-2");
    expect(bridge.closePreview).not.toHaveBeenCalledWith("s-att-1");
  });

  it("工作区二进制附件不显示源码入口与知识库工具组（预览/文本视图/复制/下载）", async () => {
    stubBridge();
    renderPanel(view({ mime: "application/pdf" }));
    await waitFor(() => {
      expect(document.querySelector(".uw-preview")).not.toBeNull();
    });
    expect(screen.queryByRole("group", { name: "视图切换" })).toBeNull();
    expect(screen.queryByRole("button", { name: "源码" })).toBeNull();
    expect(screen.queryByRole("button", { name: "预览" })).toBeNull();
    expect(screen.queryByRole("button", { name: "文本视图" })).toBeNull();
    expect(screen.queryByRole("button", { name: "复制" })).toBeNull();
    expect(screen.queryByRole("button", { name: "下载" })).toBeNull();
    expect(document.querySelector(".uw-preview-toolbar")).toBeNull();
  });

  it("预览会话签发失败展示错误文案且不渲染统一预览", async () => {
    stubBridge({
      preview: vi.fn().mockResolvedValue({
        status: 422,
        body: { detail: { code: "ATTACHMENT_PREVIEW_UNSUPPORTED", message: "仅图片/文本/Markdown/PDF/HTML 支持预览" } },
      }),
    });
    renderPanel(view({ mime: "application/msword" }));
    expect(await screen.findByText("仅图片/文本/Markdown/PDF/HTML 支持预览")).toBeInTheDocument();
    expect(document.querySelector(".uw-preview")).toBeNull();
  });

  /** 知识库来源文档打开挂具：模拟监控「来源」区经 store 开 kb tab。 */
  function KbPanelHarness() {
    const { openKbDocTab } = useAttachmentPanel();
    useEffect(() => {
      openKbDocTab({ kbId: "kb-1", documentId: "doc-1", filename: "通知.md" });
    }, [openKbDocTab]);
    return <WorkspacePanel />;
  }

  it("知识库来源文档在停靠区 tab 用统一预览打开（不弹窗），工具组走 kb 桥", async () => {
    const kb = {
      previewDoc: vi.fn(async () => ({
        url: "uwork-preview://kb/kb-1/doc-1?session=s1",
        expires_at: "2030-01-01T00:00:00Z",
      })),
      docText: vi.fn(async () => ({ status: 200, body: { text: "全文" } })),
      download: vi.fn(async () => ({ saved: true, path: "/tmp/a", canceled: false })),
      openDocExternally: vi.fn(async () => ({ status: 200, body: { ok: true } })),
    };
    vi.stubGlobal("uwork", { kb });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      new TextEncoder().encode("# 通知标题"),
      { status: 200 },
    )));
    render(
      <AntdApp>
        <AttachmentPanelProvider>
          <KbPanelHarness />
        </AttachmentPanelProvider>
      </AntdApp>,
    );
    expect(await screen.findByRole("tab", { name: "通知.md" }))
      .toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(document.querySelector(".uw-preview")).not.toBeNull());
    await waitFor(() => expect(
      document.querySelector(".uw-attachment-panel-head .uw-preview-toolbar"),
    ).not.toBeNull());
    expect(document.querySelector(".uw-attachment-panel-content .uw-preview-toolbar")).toBeNull();
    expect(document.querySelector(".ant-modal")).toBeNull();
    expect(kb.previewDoc).toHaveBeenCalledWith({ kb_id: "kb-1", doc_id: "doc-1" });
    expect(screen.getByText("知识库文档")).toBeInTheDocument();
    await screen.findByText("通知标题");
    fireEvent.click(screen.getByRole("button", { name: "下载" }));
    await waitFor(() => expect(kb.download).toHaveBeenCalledWith({ kb_id: "kb-1", doc_id: "doc-1" }));
    fireEvent.click(screen.getByRole("button", { name: "用系统应用打开" }));
    await waitFor(() => expect(kb.openDocExternally)
      .toHaveBeenCalledWith({ kb_id: "kb-1", doc_id: "doc-1" }));
  });

  it("知识库来源预览签发失败展示错误文案且不渲染统一预览", async () => {
    vi.stubGlobal("uwork", {
      kb: { previewDoc: vi.fn(async () => { throw new Error("preview unavailable"); }) },
    });
    render(
      <AntdApp>
        <AttachmentPanelProvider>
          <KbPanelHarness />
        </AttachmentPanelProvider>
      </AntdApp>,
    );
    expect(await screen.findByText("读取失败，请稍后重试")).toBeInTheDocument();
    expect(document.querySelector(".uw-preview")).toBeNull();
  });
});
// 附件整改 R 泳道：消息区纯卡点击开右侧预览面板（无问询动作）；面板经 preview 桥取
// 沙箱 iframe，关闭/切换撤销预览会话；动作只传 attachment_id，不传路径。

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComposerAttachments, MessageAttachmentList } from "../AttachmentList";
import { AttachmentPanel } from "../../../components/AttachmentPanel";
import type { AttachmentView } from "../../../api";

vi.mock("@monaco-editor/react", () => ({
  default: ({ value }: { value?: string }) => (
    <textarea data-testid="monaco" value={value ?? ""} readOnly />
  ),
}));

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
  onOpenPanel: vi.fn(), onRemove: vi.fn(), onReselect: vi.fn(),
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

  it("stale 提供移除＋重选；denied 仅移除；二者卡点击不开面板", () => {
    const actions = actionsOf();
    const { container, rerender } = render(
      <MessageAttachmentList attachments={[view({ status: "stale" })]} actions={actions} />,
    );
    expect(screen.getByText("附件已失效")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "移除 纪要.docx" }));
    expect(actions.onRemove).toHaveBeenCalledWith("att-1");
    fireEvent.click(screen.getByRole("button", { name: "重选 纪要.docx" }));
    expect(actions.onReselect).toHaveBeenCalledTimes(1);
    fireEvent.click(fileCardOf(container, "纪要.docx"));
    expect(actions.onOpenPanel).not.toHaveBeenCalled();

    rerender(<MessageAttachmentList attachments={[view({ status: "denied" })]} actions={actions} />);
    expect(screen.getByText("附件被策略拒绝")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /重选/ })).toBeNull();
    fireEvent.click(fileCardOf(container, "纪要.docx"));
    expect(actions.onOpenPanel).not.toHaveBeenCalled();
  });

  it("ready 态不渲染路径", () => {
    render(<MessageAttachmentList attachments={[view()]} actions={actionsOf()} />);
    expect(document.body.textContent).not.toContain("/Users/");
  });
});

describe("AttachmentPanel", () => {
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
      editContent: vi.fn().mockResolvedValue({ status: 200, body: { content: "# 标题", file_identity: "i1" } }),
      saveContent: vi.fn().mockResolvedValue({ status: 200, body: { ok: true, size: 8, file_identity: "i2" } }),
      ...overrides,
    };
    vi.stubGlobal("uwork", { attachments: bridge });
    return bridge;
  }

  it("打开经 preview 桥取沙箱 iframe；关闭撤销预览会话并回调 onClose", async () => {
    const bridge = stubBridge();
    const onClose = vi.fn();
    render(<AttachmentPanel attachment={view()} onClose={onClose} width={520} onWidthChange={vi.fn()} />);
    const frame = await waitFor(() => {
      const node = document.querySelector<HTMLIFrameElement>("iframe.uw-attachment-panel-frame");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("src")).toBe("uwork-preview://attachment/att-1?session=s-att-1");
    expect(bridge.preview).toHaveBeenCalledWith("att-1");
    fireEvent.click(screen.getByRole("button", { name: "关闭预览" }));
    expect(bridge.closePreview).toHaveBeenCalledWith("s-att-1");
    expect(onClose).toHaveBeenCalled();
  });

  it("系统打开图标走 openSystem 桥", async () => {
    const bridge = stubBridge();
    render(<AttachmentPanel attachment={view()} onClose={vi.fn()} width={520} onWidthChange={vi.fn()} />);
    await waitFor(() => {
      expect(document.querySelector("iframe.uw-attachment-panel-frame")).not.toBeNull();
    });
    fireEvent.click(screen.getByRole("button", { name: "系统打开" }));
    expect(bridge.openSystem).toHaveBeenCalledWith("att-1");
  });

  it("切换附件撤销旧预览会话并重开", async () => {
    const bridge = stubBridge();
    const { rerender } = render(<AttachmentPanel attachment={view()} onClose={vi.fn()} width={520} onWidthChange={vi.fn()} />);
    await screen.findByTitle("纪要.docx");
    rerender(
      <AttachmentPanel
        attachment={view({ attachment_id: "att-2", name: "通知.pdf", mime: "application/pdf" })}
        onClose={vi.fn()} width={520} onWidthChange={vi.fn()} />,
    );
    await waitFor(() => {
      const node = document.querySelector<HTMLIFrameElement>("iframe.uw-attachment-panel-frame");
      expect(node?.getAttribute("src")).toBe("uwork-preview://attachment/att-2?session=s-att-2");
    });
    expect(bridge.closePreview).toHaveBeenCalledWith("s-att-1");
    expect(bridge.preview).toHaveBeenCalledWith("att-2");
  });

  it("text/* 附件提供编辑入口，切入编辑态经 editContent 取全文", async () => {
    const bridge = stubBridge();
    render(
      <AttachmentPanel
        attachment={view({ name: "纪要.md", mime: "text/markdown" })}
        onClose={vi.fn()} width={520} onWidthChange={vi.fn()} />,
    );
    const editButton = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(editButton).toBeEnabled());
    fireEvent.click(editButton);
    await waitFor(() => expect(bridge.editContent).toHaveBeenCalledWith("att-1"));
    expect(await screen.findByTestId("monaco")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /取\s*消/ }));
    await waitFor(() => {
      expect(document.querySelector("iframe.uw-attachment-panel-frame")).not.toBeNull();
    });
  });

  it("二进制附件不提供编辑入口", async () => {
    stubBridge();
    render(<AttachmentPanel attachment={view({ mime: "application/pdf" })} onClose={vi.fn()} width={520} onWidthChange={vi.fn()} />);
    await waitFor(() => {
      expect(document.querySelector("iframe.uw-attachment-panel-frame")).not.toBeNull();
    });
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
  });

  it("宽度受控：拖拽手柄只上报期望宽度", async () => {
    stubBridge();
    const onWidthChange = vi.fn();
    render(
      <AttachmentPanel attachment={view()} onClose={vi.fn()} width={520} onWidthChange={onWidthChange} />,
    );
    await waitFor(() => {
      expect(document.querySelector("iframe.uw-attachment-panel-frame")).not.toBeNull();
    });
    const panel = document.querySelector<HTMLElement>(".uw-attachment-panel");
    expect(panel?.style.width).toBe("520px");
    const handle = screen.getByRole("separator", { name: "调整预览宽度" });
    fireEvent.pointerDown(handle, { clientX: 800 });
    fireEvent.pointerMove(handle, { clientX: 700 });
    expect(onWidthChange).toHaveBeenCalledWith(620);
    fireEvent.pointerUp(handle, { clientX: 700 });
    fireEvent.pointerMove(handle, { clientX: 600 });
    expect(onWidthChange).toHaveBeenCalledTimes(1); // 松手后不再上报
  });

  it("预览失败展示错误文案且不渲染 iframe", async () => {
    stubBridge({
      preview: vi.fn().mockResolvedValue({
        status: 422,
        body: { detail: { code: "ATTACHMENT_PREVIEW_UNSUPPORTED", message: "仅图片/文本/Markdown/PDF/HTML 支持预览" } },
      }),
    });
    render(<AttachmentPanel attachment={view({ mime: "application/msword" })} onClose={vi.fn()} width={520} onWidthChange={vi.fn()} />);
    expect(await screen.findByText("仅图片/文本/Markdown/PDF/HTML 支持预览")).toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();
  });
});
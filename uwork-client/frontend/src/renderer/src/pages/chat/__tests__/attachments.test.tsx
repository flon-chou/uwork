// Task 12 红测：附件列表——输入区 X Attachments＋消息区 FileCard；ask_required 三动作；
// stale/denied 动作；任何动作只传 attachment_id，不传路径。

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ComposerAttachments, MessageAttachmentList } from "../AttachmentList";
import type { AttachmentView } from "../../../api";

const view = (overrides: Partial<AttachmentView> = {}): AttachmentView => ({
  attachment_id: "att-1", name: "纪要.docx", size: 2048, mime: "docx", status: "ready",
  ...overrides,
});
/** FileCard 文件名按扩展名拆 span、点击面在内层 file 节点；按整名定位（点击＝预览）。 */
function fileCardOf(container: HTMLElement, name: string): HTMLElement {
  const node = [...container.querySelectorAll<HTMLElement>(".ant-file-card-file")]
    .find((el) => el.textContent?.includes(name));
  expect(node).toBeDefined();
  return node!;
}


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
  it("ask_required 提供允许添加/预览/系统打开三动作", () => {
    const actions = {
      onConfirmAdd: vi.fn(), onPreview: vi.fn(), onSystemOpen: vi.fn(),
      onRemove: vi.fn(), onReselect: vi.fn(),
    };
    render(<MessageAttachmentList attachments={[view({ status: "ask_required" })]} actions={actions} />);
    fireEvent.click(screen.getByRole("button", { name: "允许添加 纪要.docx" }));
    fireEvent.click(screen.getByRole("button", { name: "预览 纪要.docx" }));
    fireEvent.click(screen.getByRole("button", { name: "系统打开 纪要.docx" }));
    expect(actions.onConfirmAdd).toHaveBeenCalledWith("att-1");
    expect(actions.onPreview).toHaveBeenCalledWith("att-1");
    expect(actions.onSystemOpen).toHaveBeenCalledWith("att-1");
    expect(actions.onRemove).not.toHaveBeenCalled();
  });

  it("stale 提供移除＋重选；denied 仅移除", () => {
    const actions = {
      onConfirmAdd: vi.fn(), onPreview: vi.fn(), onSystemOpen: vi.fn(),
      onRemove: vi.fn(), onReselect: vi.fn(),
    };
    const { rerender } = render(
      <MessageAttachmentList attachments={[view({ status: "stale" })]} actions={actions} />,
    );
    expect(screen.getByText("附件已失效")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "移除 纪要.docx" }));
    expect(actions.onRemove).toHaveBeenCalledWith("att-1");
    fireEvent.click(screen.getByRole("button", { name: "重选 纪要.docx" }));
    expect(actions.onReselect).toHaveBeenCalledTimes(1);

    rerender(<MessageAttachmentList attachments={[view({ status: "denied" })]} actions={actions} />);
    expect(screen.getByText("附件被策略拒绝")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /重选/ })).toBeNull();
  });

  it("ready 态无动作按钮且不渲染路径；卡点击触发 preview 桥（五轮反馈纯卡语义）", () => {
    const actions = {
      onConfirmAdd: vi.fn(), onPreview: vi.fn(), onSystemOpen: vi.fn(),
      onRemove: vi.fn(), onReselect: vi.fn(),
    };
    const { container } = render(<MessageAttachmentList attachments={[view()]} actions={actions} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.body.textContent).not.toContain("/Users/");
    fireEvent.click(fileCardOf(container, "纪要.docx"));
    expect(actions.onPreview).toHaveBeenCalledWith("att-1");
  });

  it("attached/checking 态同样纯卡可点预览；ask_required 卡点击不触发预览（动作按钮承担）", () => {
    const actions = {
      onConfirmAdd: vi.fn(), onPreview: vi.fn(), onSystemOpen: vi.fn(),
      onRemove: vi.fn(), onReselect: vi.fn(),
    };
    const { container, rerender } = render(
      <MessageAttachmentList attachments={[view({ status: "attached" })]} actions={actions} />,
    );
    fireEvent.click(fileCardOf(container, "纪要.docx"));
    expect(actions.onPreview).toHaveBeenCalledTimes(1);

    rerender(<MessageAttachmentList attachments={[view({ status: "checking" })]} actions={actions} />);
    fireEvent.click(fileCardOf(container, "纪要.docx"));
    expect(actions.onPreview).toHaveBeenCalledTimes(2);

    rerender(<MessageAttachmentList attachments={[view({ status: "ask_required" })]} actions={actions} />);
    fireEvent.click(fileCardOf(container, "纪要.docx"));
    expect(actions.onPreview).toHaveBeenCalledTimes(2); // ask 态不因卡点击预览
  });
});

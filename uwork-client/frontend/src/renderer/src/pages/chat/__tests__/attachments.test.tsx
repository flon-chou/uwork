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

describe("ComposerAttachments", () => {
  it("输入区清单逐项可移除且只传 attachment_id；添加入口由底部工具行提供", () => {
    const onRemove = vi.fn();
    const { rerender } = render(
      <ComposerAttachments attachments={[]} onRemove={onRemove} />,
    );
    expect(screen.queryByRole("button", { name: "添加附件" })).toBeNull(); // 添加入口已移底部工具行（U-2）

    rerender(<ComposerAttachments attachments={[view(), view({
      attachment_id: "att-2", name: "通知.pdf", mime: "pdf", status: "stale",
    })]} onRemove={onRemove} />);
    fireEvent.click(screen.getByRole("button", { name: "移除 纪要.docx" }));
    expect(onRemove).toHaveBeenCalledWith("att-1");
    expect(screen.getByText("附件已失效，请移除后重选")).toBeInTheDocument();
  });

  it("容器带 data-chat-dropzone（drop/paste 只标在聊天输入区）", () => {
    const { container } = render(
      <ComposerAttachments attachments={[]} onRemove={vi.fn()} />,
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

  it("ready 态无动作按钮且不渲染路径", () => {
    const actions = {
      onConfirmAdd: vi.fn(), onPreview: vi.fn(), onSystemOpen: vi.fn(),
      onRemove: vi.fn(), onReselect: vi.fn(),
    };
    render(<MessageAttachmentList attachments={[view()]} actions={actions} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.body.textContent).not.toContain("/Users/");
  });
});

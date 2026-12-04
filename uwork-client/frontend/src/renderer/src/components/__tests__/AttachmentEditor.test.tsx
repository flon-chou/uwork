// 附件编辑流（设计 §13.8）：挂载经 editContent 取全文；保存透传文件身份基线；
// 外部改动 409 冲突不覆盖、内容保留。

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AttachmentEditor } from "../AttachmentEditor";

vi.mock("@monaco-editor/react", () => ({
  default: ({ value }: { value?: string }) => (
    <textarea data-testid="monaco" value={value ?? ""} readOnly />
  ),
}));

const editBridge = (content = "old", fileIdentity?: string) => ({
  editContent: vi.fn().mockResolvedValue({
    status: 200,
    body: { content, ...(fileIdentity !== undefined ? { file_identity: fileIdentity } : {}) },
  }),
  saveContent: vi.fn().mockResolvedValue({ status: 200, body: { ok: true, size: 3, file_identity: "i2" } }),
});

describe("AttachmentEditor", () => {
  it("保存调用 saveContent 并透传 baseIdentity", async () => {
    const bridge = editBridge();
    render(
      <AttachmentEditor attachmentId="a1" mime="text/plain" baseIdentity="i1"
        bridge={bridge} onSaved={vi.fn()} onCancel={vi.fn()} />,
    );
    const saveButton = await screen.findByRole("button", { name: /保\s*存/ });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);
    await waitFor(() => expect(bridge.saveContent).toHaveBeenCalledWith("a1", "old", "i1"));
  });

  it("编辑通道返回的 file_identity 优先于外部基线", async () => {
    const bridge = editBridge("正文内容", "i9");
    render(
      <AttachmentEditor attachmentId="a1" mime="text/plain" baseIdentity="i1"
        bridge={bridge} onSaved={vi.fn()} onCancel={vi.fn()} />,
    );
    const saveButton = await screen.findByRole("button", { name: /保\s*存/ });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);
    await waitFor(() => expect(bridge.saveContent).toHaveBeenCalledWith("a1", "正文内容", "i9"));
  });

  it("外部改动 409 冲突：不覆盖、内容保留并给出重新加载动作", async () => {
    const bridge = editBridge();
    bridge.saveContent.mockResolvedValue({
      status: 409, body: { code: "ATTACHMENT_EDIT_CONFLICT", detail: "ATTACHMENT_EDIT_CONFLICT" },
    });
    const onSaved = vi.fn();
    render(
      <AttachmentEditor attachmentId="a1" mime="text/plain"
        bridge={bridge} onSaved={onSaved} onCancel={vi.fn()} />,
    );
    const saveButton = await screen.findByRole("button", { name: /保\s*存/ });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);
    expect(await screen.findByText(/外部改动/)).toBeInTheDocument();
    expect(screen.getByText(/可复制编辑内容或重新加载/)).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByTestId("monaco")).toHaveValue("old"); // 内容不清空
    expect(screen.getByRole("button", { name: /重新加载/ })).toBeEnabled();
  });

  it("冲突后重新加载：刷新盘上内容与身份基线，再保存透传新基线", async () => {
    const bridge = editBridge();
    bridge.editContent
      .mockResolvedValueOnce({ status: 200, body: { content: "old", file_identity: "i1" } })
      .mockResolvedValueOnce({ status: 200, body: { content: "外部新内容", file_identity: "i9" } });
    bridge.saveContent
      .mockResolvedValueOnce({ status: 409, body: { code: "ATTACHMENT_EDIT_CONFLICT" } })
      .mockResolvedValueOnce({ status: 200, body: { ok: true, size: 5, file_identity: "i10" } });
    const onSaved = vi.fn();
    render(
      <AttachmentEditor attachmentId="a1" mime="text/plain"
        bridge={bridge} onSaved={onSaved} onCancel={vi.fn()} />,
    );
    const saveButton = await screen.findByRole("button", { name: /保\s*存/ });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);
    const reloadButton = await screen.findByRole("button", { name: /重新加载/ });
    fireEvent.click(reloadButton);
    await waitFor(() => expect(bridge.editContent).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId("monaco")).toHaveValue("外部新内容"));
    expect(bridge.saveContent).toHaveBeenLastCalledWith("a1", "old", "i1");
    fireEvent.click(saveButton);
    await waitFor(() => expect(bridge.saveContent).toHaveBeenLastCalledWith("a1", "外部新内容", "i9"));
    expect(onSaved).toHaveBeenCalled();
  });

  it("取全文失败展示错误且保存不可用", async () => {
    const bridge = editBridge();
    bridge.editContent.mockResolvedValue({ status: 422, body: { detail: "仅文本类附件支持编辑" } });
    render(
      <AttachmentEditor attachmentId="a1" mime="text/plain"
        bridge={bridge} onSaved={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(await screen.findByText("仅文本类附件支持编辑")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /保\s*存/ })).toBeDisabled();
  });

  it("Markdown 提供源码/预览切换，预览复用面板 iframe", async () => {
    const bridge = editBridge("# 标题");
    render(
      <AttachmentEditor attachmentId="a1" mime="text/markdown"
        bridge={bridge} previewUrl="uwork-preview://attachment/a1?session=s1"
        onSaved={vi.fn()} onCancel={vi.fn()} />,
    );
    await waitFor(() => expect(screen.getByTestId("monaco")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /预\s*览/ }));
    const frame = document.querySelector<HTMLIFrameElement>("iframe.uw-attachment-panel-frame");
    expect(frame?.getAttribute("src")).toBe("uwork-preview://attachment/a1?session=s1");
    fireEvent.click(screen.getByRole("button", { name: /源\s*码/ }));
    expect(screen.getByTestId("monaco")).toBeInTheDocument();
  });
});
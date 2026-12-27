/** 知识库文档统一预览弹窗（US-CLI-76/207）：对话内检索来源与当前任务来源区共用。 */

import { App, Modal } from "antd";
import { UnifiedPreview, type PreviewSource } from "../../../components/preview/UnifiedPreview";
import { KB_COPY, kbErrorMessage } from "../../../copy/knowledge";
import "../../../components/preview/preview.css";

export interface KbDocRef {
  kb_id: string;
  document_id: string;
  filename: string;
  kb_name?: string;
}

export function kbDocTitle(doc: KbDocRef): string {
  return doc.kb_name !== undefined && doc.kb_name !== ""
    ? `${doc.kb_name} · ${doc.filename}`
    : doc.filename;
}

/** 统一预览签发：经主进程校验归属后取受限协议 URL 与文字视图地址。 */
export async function issueKbDocPreview(doc: KbDocRef): Promise<PreviewSource> {
  const bridge = window.uwork.kb;
  if (bridge?.previewDoc === undefined) throw new Error("preview unavailable");
  const result = await bridge.previewDoc({ kb_id: doc.kb_id, doc_id: doc.document_id });
  const url = result.url;
  if (typeof url !== "string" || url === "") throw new Error("preview unavailable");
  return {
    filename: doc.filename,
    mime: "",
    previewUrl: url,
    textUrl: `${url}&view=text`,
    copyText: async () => {
      const text = await bridge.docText({ kb_id: doc.kb_id, doc_id: doc.document_id });
      return text.status === 200 && typeof text.body.text === "string" ? text.body.text : null;
    },
  };
}

export function showKbDocPreviewError(
  error: unknown,
  notify: (text: string) => void,
): void {
  const failure = error as { body?: Record<string, unknown> };
  if (failure.body !== undefined) {
    notify(kbErrorMessage({ status: 0, body: failure.body }));
  } else {
    notify(KB_COPY.readFail);
  }
}

export function KbDocPreviewModal({ doc, source, onClose, onRetry }: {
  doc: KbDocRef | null;
  source: PreviewSource | null;
  onClose: () => void;
  onRetry: () => void;
}) {
  const { message } = App.useApp();

  const download = async () => {
    if (doc === null) return;
    const result = await window.uwork.kb?.download({
      kb_id: doc.kb_id,
      doc_id: doc.document_id,
    });
    if (result === undefined) {
      message.error("保存失败，请重试");
      return;
    }
    if (result.canceled) return;
    if (result.saved) message.success(KB_COPY.saveSuccess);
    else message.error(result.detail ?? "保存失败，请重试");
  };

  const openExternal = async () => {
    if (doc === null) return;
    const bridge = window.uwork.kb;
    if (bridge?.openDocExternally === undefined) {
      message.error(KB_COPY.openExternalFailed);
      return;
    }
    const result = await bridge.openDocExternally({
      kb_id: doc.kb_id,
      doc_id: doc.document_id,
    });
    if (result.status !== 200) message.error(kbErrorMessage(result));
  };

  return (
    <Modal
      open={doc !== null}
      title={doc === null ? "" : kbDocTitle(doc)}
      width={960}
      footer={null}
      onCancel={onClose}
      destroyOnHidden
    >
      {source !== null && (
        <UnifiedPreview
          source={source}
          className="uw-chat-preview-modal"
          onDownload={() => void download()}
          onOpenExternal={() => void openExternal()}
          onRetry={onRetry}
        />
      )}
    </Modal>
  );
}

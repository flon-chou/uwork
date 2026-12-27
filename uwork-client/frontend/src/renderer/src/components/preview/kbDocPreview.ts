/** 知识库文档统一预览签发（US-CLI-207）：经主进程校验归属后取受限协议 URL 与文字视图地址。 */

import { KB_COPY, kbErrorMessage } from "../../copy/knowledge";
import type { PreviewSource } from "./UnifiedPreview";

export interface KbDocPreviewRef {
  kb_id: string;
  document_id: string;
  filename: string;
}

export async function issueKbDocPreview(doc: KbDocPreviewRef): Promise<PreviewSource> {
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

export function kbPreviewErrorMessage(error: unknown): string {
  const failure = error as { body?: Record<string, unknown> } | null;
  if (failure !== null && typeof failure === "object" && failure.body !== undefined) {
    return kbErrorMessage({ status: 0, body: failure.body });
  }
  return KB_COPY.readFail;
}
